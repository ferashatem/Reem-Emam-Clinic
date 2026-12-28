import { collection, doc, getDocs, query, where } from 'firebase/firestore'
import type { DocumentData } from 'firebase/firestore'
import { db } from './firebase'
import { auditTx, ensure, live, requireActor, runTransaction } from './core'
import type { Actor } from './core'
import { BRANCHES, DEFAULT_BRANCH, branchName } from '../utils/branches'
import { closedReason } from '../utils/closedDays'
import { todayISO } from '../utils/formatters'
import { isLive } from '../utils/status'
import { isISODate, normalizeDigits } from '../utils/validators'
import { DEFAULT_NAME, isWebLink } from '../utils/whatsapp'
import type { Branch, PublicSettings, Reservation } from '../types'

export interface ClinicInfo {
  name: string
  phone: string
  address: string
  review_link: string
}

export type Partners = Record<Branch, string[]>

const DEFAULT_PARTNERS = ['ريم', 'رانيا']
export const MAX_PARTNERS = 10

export function readClinicInfo(data: DocumentData | null): ClinicInfo {
  const text = (key: string) => (typeof data?.[key] === 'string' ? data[key] as string : '')
  return { name: text('name') || DEFAULT_NAME, phone: text('phone'), address: text('address'), review_link: text('review_link') }
}

/** Falls back exactly as the accounting screen does, so the form shows who is really paid. */
export function readPartners(data: DocumentData | null): Partners {
  const names = (value: unknown) =>
    Array.isArray(value) ? value.filter((n): n is string => typeof n === 'string') : []
  const of = (branch: Branch) => {
    const own = names(data?.partners_by_branch?.[branch])
    if (own.length > 0) return own
    const legacy = branch === DEFAULT_BRANCH ? names(data?.partners) : []
    return legacy.length > 0 ? legacy : [...DEFAULT_PARTNERS]
  }
  return { laser: of('laser'), consult: of('consult') }
}

export function clinicInfoErrors(info: ClinicInfo): Partial<Record<keyof ClinicInfo, string>> {
  const errors: Partial<Record<keyof ClinicInfo, string>> = {}
  const name = info.name.trim()
  if (name.length < 2 || name.length > 80) errors.name = 'اكتبي اسم العيادة (من ٢ لـ ٨٠ حرف)'
  const phone = cleanPhone(info.phone)
  // A landline or a short hotline is as good as a mobile here.
  if (phone && !/^\+?\d{5,15}$/.test(phone)) errors.phone = 'رقم التليفون مش صحيح'
  if (info.address.trim().length > 200) errors.address = 'العنوان طويل — اختصريه'
  const link = info.review_link.trim()
  if (link && !isWebLink(link)) errors.review_link = 'اللينك لازم يبدأ بـ https:// ويكون كامل'
  return errors
}

const cleanPhone = (phone: string) => normalizeDigits(phone).replace(/[\s\-().]/g, '')
const cleanName = (name: string) => name.trim().replace(/\s+/g, ' ')

/** Why this list of partners can't be used, or null when it can. */
export function partnersError(names: string[]): string | null {
  const clean = names.map(cleanName)
  if (clean.length === 0) return 'لازم يكون في شريكة واحدة على الأقل'
  if (clean.length > MAX_PARTNERS) return `أقصى عدد ${MAX_PARTNERS} شركاء`
  if (clean.some(n => n.length < 2 || n.length > 60)) return 'اكتبي اسم كل شريكة (حرفين على الأقل)'
  if (new Set(clean.map(n => n.toLowerCase())).size !== clean.length) return 'في اسم متكرر'
  return null
}

async function write(
  docId: 'clinic' | 'public', data: DocumentData, summary: string, actor: Actor
) {
  await runTransaction(db, async tx => {
    tx.set(doc(db, 'settings', docId), data, { merge: true })
    auditTx(tx, actor, { action: 'settings.update', entity: 'settings', entity_id: docId, summary })
  })
}

export async function saveClinicInfo(info: ClinicInfo, actorIn?: Actor | null) {
  const actor = requireActor(actorIn)
  const problem = Object.values(clinicInfoErrors(info))[0]
  ensure(!problem, problem ?? '')
  await write('clinic', {
    name: info.name.trim(),
    phone: cleanPhone(info.phone),
    address: info.address.trim(),
    review_link: info.review_link.trim(),
  }, 'تعديل بيانات العيادة', actor)
}

export async function savePartners(partners: Partners, actorIn?: Actor | null) {
  const actor = requireActor(actorIn)
  for (const branch of BRANCHES) {
    const problem = partnersError(partners[branch])
    ensure(!problem, `${branchName(branch)}: ${problem}`)
  }
  const clean = { laser: partners.laser.map(cleanName), consult: partners.consult.map(cleanName) }
  await write('clinic', { partners_by_branch: clean },
    `تعديل الشركاء — ليزر: ${clean.laser.join('، ')} / كشف: ${clean.consult.join('، ')}`, actor)
}

export async function saveBookingSettings(s: PublicSettings, actorIn?: Actor | null) {
  const actor = requireActor(actorIn)
  ensure(typeof s.booking_enabled === 'boolean', 'حددي الحجز من الموقع شغال ولا لأ')
  ensure(s.closed_dates.every(isISODate), 'في تاريخ إجازة مش صحيح')
  ensure(s.closed_dates.length <= 366, 'أيام الإجازة كتير أوي — امسحي القديم')
  ensure(s.closed_weekdays.every(n => Number.isInteger(n) && n >= 0 && n <= 6), 'في يوم إجازة مش صحيح')
  const weekdays = [...new Set(s.closed_weekdays)].sort()
  ensure(weekdays.length < 7, 'مينفعش الأسبوع كله إجازة — وقّفي الحجز من الموقع بدل كده')
  await write('public', {
    booking_enabled: s.booking_enabled,
    closed_dates: [...new Set(s.closed_dates)].sort(),
    closed_weekdays: weekdays,
  }, `الحجز من الموقع ${s.booking_enabled ? 'شغال' : 'واقف'} — ${weekdays.length} يوم أسبوعي و${s.closed_dates.length} تاريخ إجازة`, actor)
}

/** Live bookings that would land on a day off the new settings add. */
export async function bookingsOnNewDaysOff(
  before: PublicSettings, after: PublicSettings
): Promise<Reservation[]> {
  const snap = await getDocs(
    query(collection(db, 'reservations'), where('date', '>=', todayISO()))
  )
  return live<Reservation>(snap.docs).filter(r =>
    isLive(r) && r.status !== 'completed' &&
    closedReason(r.date, after) !== null && closedReason(r.date, before) === null
  )
}
