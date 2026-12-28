import { formatDateShort, formatMonthAr, monthKey, toISODate, toNumber, todayISO } from './formatters'
import { WEEKDAYS } from './closedDays'
import { addDays, daysBetween } from './ops'
import { dueOf, isPriced, signedAmount, sumPayments } from './pricing'
import { isLive } from './status'
import { isISODate, roundMoney } from './validators'
import type { ClientPackage, Payment, PaymentMethod, Reservation } from '../types'

/**
 * Every figure on «التقارير والأداء», as plain functions over rows that already
 * belong to one branch and one period. Nothing here reads or filters by branch.
 */

export interface DateRange { from: string; to: string }
export type Preset = 'this_month' | 'last_month' | 'three_months' | 'this_year' | 'custom'

export const MAX_RANGE_DAYS = 366

export function presetRange(preset: Exclude<Preset, 'custom'>, today = todayISO()): DateRange {
  const [y, m] = today.split('-').map(Number)
  const first = (monthsBack: number) => toISODate(new Date(y, m - 1 - monthsBack, 1))
  switch (preset) {
    case 'this_month': return { from: first(0), to: today }
    case 'last_month': return { from: first(1), to: addDays(first(0), -1) }
    // This month and the two before it, so every bar but the last is a full month.
    case 'three_months': return { from: first(2), to: today }
    case 'this_year': return { from: `${y}-01-01`, to: today }
  }
}

/** Why a range can't be used, or null. */
export function rangeError({ from, to }: DateRange, today = todayISO()): string | null {
  if (!isISODate(from) || !isISODate(to)) return 'اختاري تاريخ البداية والنهاية'
  if (from > to) return 'تاريخ البداية بعد تاريخ النهاية'
  if (to > today) return 'تاريخ النهاية لسه مجاش'
  if (daysBetween(from, to) + 1 > MAX_RANGE_DAYS) return 'أطول فترة للتقرير سنة واحدة'
  return null
}

/** Null when there is nothing to divide by — "no data" is not the same as 0%. */
export function ratio(part: number, whole: number): number | null {
  return whole > 0 ? part / whole : null
}

// ─── Money over time ─────────────────────────────────────────────────────────

export type Bucket = 'day' | 'week' | 'month'
export interface Point { key: string; label: string; value: number }

/** The Saturday the week opened on — the clinic's week runs Saturday to Friday. */
export function weekStart(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number)
  const day = new Date(y, m - 1, d).getDay()
  return addDays(iso, -((day + 1) % 7))
}

/** The finest grain that still leaves bars wide enough to read. */
export function defaultBucket(r: DateRange): Bucket {
  const days = daysBetween(r.from, r.to) + 1
  return days <= 31 ? 'day' : days <= 120 ? 'week' : 'month'
}

function bucketKey(date: string, bucket: Bucket): string {
  return bucket === 'day' ? date : bucket === 'week' ? weekStart(date) : monthKey(date)
}

/** Net collections per bucket. Empty buckets are kept, so gaps show as gaps. */
export function revenueSeries(payments: Payment[], range: DateRange, bucket: Bucket): Point[] {
  const sums = new Map<string, number>()
  for (let d = range.from; d <= range.to; d = addDays(d, 1)) sums.set(bucketKey(d, bucket), 0)
  for (const p of payments) {
    const key = bucketKey(p.date, bucket)
    if (p.date < range.from || p.date > range.to || !sums.has(key)) continue
    sums.set(key, sums.get(key)! + signedAmount(p))
  }
  return [...sums].map(([key, value]) => ({
    key,
    value: roundMoney(value),
    label: bucket === 'month' ? formatMonthAr(key)
      : bucket === 'week' ? `أسبوع ${formatDateShort(key)}` : formatDateShort(key),
  }))
}

const METHOD_ORDER: PaymentMethod[] = ['cash', 'instapay', 'wallet', 'card']

/** Net per method: a cash refund comes off cash, whatever she paid with. */
export function revenueByMethod(payments: Payment[]): { method: PaymentMethod; value: number }[] {
  return METHOD_ORDER.map(method => ({
    method, value: sumPayments(payments.filter(p => p.method === method)),
  }))
}

// ─── Sessions ────────────────────────────────────────────────────────────────

export const doneSessions = (rows: Reservation[]) => rows.filter(r => r.status === 'completed')

/**
 * What one session was worth. A session out of a package is charged at 0, so it
 * counts for its share of the package — otherwise whoever does the package
 * sessions would look idle. A cancelled package is worth what was kept, over
 * the sessions actually used.
 */
export function sessionValue(r: Reservation, packages: Map<string, ClientPackage>): number {
  if (!r.package_id) return toNumber(r.price_at_booking)
  const p = packages.get(r.package_id)
  if (!p) return 0
  const over = p.status === 'cancelled' ? toNumber(p.sessions_used) : toNumber(p.sessions_total)
  return over > 0 ? roundMoney(toNumber(p.price) / over) : 0
}

/** Average agreed price of a session sold on its own (packages left out). */
export function averageTicket(rows: Reservation[]): number | null {
  const single = doneSessions(rows).filter(r => !r.package_id && isPriced(r))
  const avg = ratio(single.reduce((s, r) => s + toNumber(r.price_at_booking), 0), single.length)
  return avg === null ? null : roundMoney(avg)
}

/**
 * Both rates look only at bookings whose fate is known; ones still to come
 * would water them down in the middle of a month.
 */
export function attendance(rows: Reservation[]) {
  const count = (s: Reservation['status']) => rows.filter(r => r.status === s).length
  const done = count('completed')
  const noShow = count('no_show')
  const cancelled = count('cancelled')
  return {
    done, noShow, cancelled,
    noShowRate: ratio(noShow, done + noShow),
    cancelRate: ratio(cancelled, done + noShow + cancelled),
  }
}

export interface Tally { key: string; label: string; count: number; value: number }

function tally(rows: Reservation[], packages: Map<string, ClientPackage>, of: (r: Reservation) => [string, string]) {
  const out = new Map<string, Tally>()
  for (const r of doneSessions(rows)) {
    const [key, label] = of(r)
    const t = out.get(key) ?? { key, label, count: 0, value: 0 }
    t.count++
    t.value = roundMoney(t.value + sessionValue(r, packages))
    out.set(key, t)
  }
  return [...out.values()].sort((a, b) => b.count - a.count || b.value - a.value)
}

export const topServices = (rows: Reservation[], packages: Map<string, ClientPackage>): Tally[] =>
  tally(rows, packages, r => [r.service_id || r.service_name || '', r.service_name || 'خدمة غير معروفة'])

/** By account when there is one, so two spellings of a name stay one person. */
export const byPerformer = (rows: Reservation[], packages: Map<string, ClientPackage>): Tally[] =>
  tally(rows, packages, r => [r.performed_by || r.performed_by_name || '', r.performed_by_name || 'غير مسجّل'])

/** Bookings that were actually on the schedule: confirmed or done. */
const scheduled = (rows: Reservation[]) => rows.filter(r => isLive(r) && r.status !== 'pending')

export function byHour(rows: Reservation[]): { hour: string; count: number }[] {
  const counts = new Map<string, number>()
  for (const r of scheduled(rows)) {
    if (!r.time) continue
    const hour = `${r.time.slice(0, 2)}:00`
    counts.set(hour, (counts.get(hour) ?? 0) + 1)
  }
  return [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([hour, count]) => ({ hour, count }))
}

/** Saturday first, the way the clinic's week runs. */
export function byWeekday(rows: Reservation[]): { day: string; count: number }[] {
  const counts = Array<number>(7).fill(0)
  for (const r of scheduled(rows)) {
    const [y, m, d] = r.date.split('-').map(Number)
    counts[new Date(y, m - 1, d).getDay()]++
  }
  return [6, 0, 1, 2, 3, 4, 5].map(i => ({ day: WEEKDAYS[i], count: counts[i] }))
}

/** Clients who had a session, split by whether their file was opened in the period. */
export function newVsReturning(rows: Reservation[], openedInPeriod: Set<string>) {
  const ids = new Set(doneSessions(rows).map(r => r.client_id).filter(Boolean))
  const fresh = [...ids].filter(id => openedInPeriod.has(id)).length
  return { total: ids.size, fresh, returning: ids.size - fresh }
}

export function discountsGiven(rows: Reservation[]) {
  const off = doneSessions(rows).filter(r => toNumber(r.discount) > 0)
  return { count: off.length, value: roundMoney(off.reduce((s, r) => s + toNumber(r.discount), 0)) }
}

// ─── Packages and debt ───────────────────────────────────────────────────────

export function packagesSold(sold: ClientPackage[]) {
  const kept = sold.filter(p => p.status !== 'cancelled')
  return {
    count: kept.length,
    value: roundMoney(kept.reduce((s, p) => s + toNumber(p.price), 0)),
    cancelled: sold.length - kept.length,
  }
}

export const packageDue = (p: ClientPackage): number =>
  p.status === 'cancelled' ? 0 : Math.max(0, roundMoney(toNumber(p.price) - toNumber(p.paid_amount)))

/** As of now, whatever period is on screen: a debt has no date range. */
export function outstandingDebt(reservations: Reservation[], packages: ClientPackage[]) {
  const sessions = reservations.filter(r => isLive(r) && r.status !== 'pending' && dueOf(r) > 0)
  const owing = packages.filter(p => packageDue(p) > 0)
  const fromSessions = roundMoney(sessions.reduce((s, r) => s + dueOf(r), 0))
  const fromPackages = roundMoney(owing.reduce((s, p) => s + packageDue(p), 0))
  return {
    count: sessions.length + owing.length,
    fromSessions, fromPackages, total: roundMoney(fromSessions + fromPackages),
  }
}
