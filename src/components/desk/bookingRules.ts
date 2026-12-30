import { branchOf } from '../../utils/branches'
import { closedReason } from '../../utils/closedDays'
import { addDaysISO } from '../../utils/deskQueues'
import { formatTime, todayISO } from '../../utils/formatters'
import { isSlotPast } from '../../utils/slots'
import { isLive } from '../../utils/status'
import { isISODate, isTimeHM, normalizePhone, validateEgyptianPhone } from '../../utils/validators'
import type { Branch, PublicSettings, Reservation, Service } from '../../types'

export interface BookingValues {
  /** A file, a new patient, or a website request that has no file yet. */
  mode: 'picker' | 'new' | 'request'
  clientId: string
  name: string
  phone: string
  mainId: string
  optionId: string
  date: string
  time: string
  notes: string
}

export type FormErrors = Partial<Record<keyof BookingValues, string>>

/** The desk's list only reaches this far back; older would vanish on saving. */
export const ARCHIVE_WINDOW_DAYS = 90
const MAX_AHEAD_DAYS = 365

/** What can be booked: active services, plus the one this booking already uses. */
export function offeredServices(services: Service[], bookedId?: string): Service[] {
  const booked = services.find(s => s.id === bookedId)
  return services.filter(s =>
    s.is_active === true || s.id === booked?.id || (!!booked?.parent_id && s.id === booked.parent_id))
}

export function checkBookingForm(v: BookingValues, ctx: {
  needsOption: boolean
  clientKnown: boolean
  clientsLoading: boolean
  slotFull: boolean
  /** The day a booking already sits on is always allowed to stay. */
  keepDate?: string
}): FormErrors {
  const errors: FormErrors = {}
  if (v.mode === 'picker') {
    if (!v.clientId) errors.clientId = 'اختاري العميلة'
    else if (!ctx.clientKnown) {
      errors.clientId = ctx.clientsLoading ? 'لسه بنجيب ملف العميلة — ثانية واحدة' : 'ملف العميلة مش موجود — اختاري تاني'
    }
  } else {
    if (v.name.trim().length < 2) errors.name = 'اكتبي اسم العميلة'
    if (!validateEgyptianPhone(v.phone)) errors.phone = 'رقم التليفون مش صحيح'
  }
  if (!v.mainId) errors.mainId = 'اختاري الخدمة'
  else if (ctx.needsOption && !v.optionId) errors.optionId = 'اختاري النوع'

  const today = todayISO()
  if (!v.date) errors.date = 'اختاري التاريخ'
  else if (!isISODate(v.date)) errors.date = 'التاريخ مش صحيح'
  else if (v.date !== ctx.keepDate) {
    if (v.date < addDaysISO(today, -ARCHIVE_WINDOW_DAYS)) errors.date = 'التاريخ ده قديم أوي — راجعيه'
    else if (v.date > addDaysISO(today, MAX_AHEAD_DAYS)) errors.date = 'التاريخ ده بعد أكتر من سنة — راجعيه'
  }

  if (!isTimeHM(v.time)) errors.time = 'اختاري المعاد'
  else if (ctx.slotFull) errors.time = 'الساعة دي كاملة، أو الجلسة أطول من المكان الفاضي — اختاري معاد تاني'
  return errors
}

/**
 * Things the desk is allowed to do but should mean to. An edit that leaves the
 * slot alone has already been through this, so it isn't asked again.
 */
export function bookingWarnings({ values: v, target, reservations, settings }: {
  values: BookingValues
  target: Reservation | null
  reservations: Reservation[]
  settings: PublicSettings | null
}): string[] {
  if (!isISODate(v.date)) return []
  const out: string[] = []
  const moved = !target || target.date !== v.date || target.time !== v.time

  if (!target || target.date !== v.date) {
    const closed = settings && closedReason(v.date, settings)
    if (closed) out.push(closed)
  }
  if (moved) {
    if (v.date < todayISO()) out.push('التاريخ ده فات — هتسجلي جلسة حصلت قبل كده')
    else if (v.time && isSlotPast(v.date, v.time)) out.push('الساعة دي بدأت خلاص النهاردة')
  }
  if (moved || target?.client_id !== v.clientId) {
    const phone = v.mode !== 'picker' && validateEgyptianPhone(v.phone) ? normalizePhone(v.phone) : ''
    const same = reservations.filter(r =>
      r.id !== target?.id && r.date === v.date && isLive(r) &&
      (v.mode === 'picker' ? !!v.clientId && r.client_id === v.clientId : !!phone && r.client_phone === phone))
    if (same.length > 0) {
      const list = same.map(r => `${formatTime(r.time)}${r.service_name ? ` (${r.service_name})` : ''}`)
      out.push(`العميلة عندها حجز تاني في نفس اليوم: ${list.join('، ')}`)
    }
  }
  return out
}

/** What she had last, if it can still be booked — newest first is how `rows` arrive. */
export function lastBookedService(rows: Reservation[], services: Service[], branch: Branch | null): Service | null {
  for (const r of rows) {
    if (!isLive(r)) continue
    const service = services.find(s => s.id === r.service_id)
    if (service?.is_active !== true || (branch && branchOf(service, services) !== branch)) continue
    const parent = service.parent_id ? services.find(s => s.id === service.parent_id) : null
    if (service.parent_id && parent?.is_active !== true) continue
    return service
  }
  return null
}

/** Visits still ahead of her, soonest first, so nobody books her twice by mistake. */
export function visitsAhead(rows: Reservation[], exceptId?: string): Reservation[] {
  const today = todayISO()
  return rows
    .filter(r => r.id !== exceptId && r.date >= today && (r.status === 'confirmed' || r.status === 'pending'))
    .sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`))
}
