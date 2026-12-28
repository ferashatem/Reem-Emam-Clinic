import type { Timestamp } from 'firebase/firestore'
import { toISODate } from './formatters'
import { isLive } from './status'
import { normalizePhone } from './validators'
import type { FollowUp, Reservation } from '../types'

/** `days` after (or before) a calendar day, counted in local time. */
export function addDaysISO(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number)
  return toISODate(new Date(y, m - 1, d + days))
}

/** The desk's own marks on a booking: which message was opened, and when. */
export type DeskReservation = Reservation & {
  reminded_at?: Timestamp | null
  /** The slot the reminder was about — a moved booking needs a new one. */
  reminded_for?: string
  review_asked_at?: Timestamp | null
}

export const slotKey = (r: Pick<Reservation, 'date' | 'time'>) => `${r.date} ${r.time}`

export function wasReminded(r: DeskReservation): boolean {
  return !!r.reminded_at && r.reminded_for === slotKey(r)
}

/** The same woman across bookings — by file, or by phone while she has none. */
function personKey(r: Pick<Reservation, 'client_id' | 'client_phone' | 'id'>): string {
  if (r.client_id) return `c:${r.client_id}`
  return r.client_phone ? `p:${normalizePhone(r.client_phone)}` : `r:${r.id}`
}

const bySlot = (a: Reservation, b: Reservation) => slotKey(a).localeCompare(slotKey(b))

/** Everyone still expected on `date`, in the order they come in. */
export function remindersFor(rows: DeskReservation[], date: string): DeskReservation[] {
  return rows
    .filter(r => r.date === date && (r.status === 'confirmed' || r.status === 'pending'))
    .sort(bySlot)
}

/**
 * No-shows nobody has won back: her latest one since `since`, unless she has a
 * later booking or somebody already opened a follow-up for it.
 */
export function missedWithoutReturn(
  rows: DeskReservation[], followed: ReadonlySet<string>, since: string
): DeskReservation[] {
  const latest = new Map<string, DeskReservation>()
  const lastLive = new Map<string, string>()
  for (const r of rows) {
    const who = personKey(r)
    if (isLive(r)) {
      if (slotKey(r) > (lastLive.get(who) ?? '')) lastLive.set(who, slotKey(r))
    } else if (r.status === 'no_show' && r.date >= since) {
      const seen = latest.get(who)
      if (!seen || slotKey(r) > slotKey(seen)) latest.set(who, r)
    }
  }
  return [...latest.entries()]
    .filter(([who, r]) => (lastLive.get(who) ?? '') <= slotKey(r) && !followed.has(r.id))
    .map(([, r]) => r)
    .sort((a, b) => bySlot(b, a))
}

/**
 * Who to ask for a review: her latest session finished since `since`. A regular
 * who was asked after any session still on hand isn't asked again every visit.
 */
export function reviewCandidates(rows: DeskReservation[], since: string): DeskReservation[] {
  const asked = new Map<string, DeskReservation>()
  const latest = new Map<string, DeskReservation>()
  for (const r of rows) {
    if (r.status !== 'completed') continue
    const who = personKey(r)
    if (r.review_asked_at) asked.set(who, r)
    if (r.date < since || r.reviewed) continue
    const seen = latest.get(who)
    if (!seen || slotKey(r) > slotKey(seen)) latest.set(who, r)
  }
  return [...latest.entries()]
    .map(([who, r]) => {
      const before = asked.get(who)
      return before && !r.review_asked_at ? { ...r, review_asked_at: before.review_asked_at } : r
    })
    .sort((a, b) => bySlot(b, a))
}

/** Her next live booking from `from` on — the sign a follow-up has already worked. */
export function nextBookings(rows: Reservation[], from: string): Map<string, Reservation> {
  const next = new Map<string, Reservation>()
  for (const r of rows) {
    if (!r.client_id || r.date < from) continue
    if (r.status !== 'confirmed' && r.status !== 'pending') continue
    const seen = next.get(r.client_id)
    if (!seen || slotKey(r) < slotKey(seen)) next.set(r.client_id, r)
  }
  return next
}

/** Open follow-ups split by when they matter. `horizon` is the last day of "due". */
export function splitDue(rows: FollowUp[], horizon: string) {
  const sorted = [...rows].sort((a, b) => a.due_date.localeCompare(b.due_date))
  return {
    due: sorted.filter(f => f.due_date <= horizon),
    later: sorted.filter(f => f.due_date > horizon),
  }
}
