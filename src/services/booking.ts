import { collection, doc, getDoc, getDocs, query, where } from 'firebase/firestore'
import type { DocumentData } from 'firebase/firestore'
import { db } from './firebase'
import { ClinicError, auditTx, ensure, live, now, requireActor, runTransaction } from './core'
import type { Actor } from './core'
import { dayKey, dayPayload, syncBusySlots } from './availability'
import { createClient, getClientByPhone, getServices } from './firestore'
import { getPublicSettings } from './settings'
import { branchOf, branchOfReservation, reservationsOfBranch } from '../utils/branches'
import { closedReason } from '../utils/closedDays'
import { formatDateShort, formatMoney, formatTime, toNumber, todayISO } from '../utils/formatters'
import { fixedPrice, serviceLabel, sessionMinutes } from '../utils/services'
import {
  CLINIC_SLOTS, SLOT_MINUTES, fitsAt, fitsInSlot, hoursHeld, minutesOf, isSlotPast, slotOf, slotUsage, takenSlots,
} from '../utils/slots'
import { canMoveTo } from '../utils/status'
import {
  isISODate, isTimeHM, normalizePhone, validateEgyptianPhone,
} from '../utils/validators'
import type { Branch, Client, Reservation, ReservationStatus, Service } from '../types'

/**
 * Everything that claims, moves or frees an hour.
 *
 * Firestore can't query inside a transaction, so "is there room in this hour?"
 * can't be asked and answered atomically on its own. The day's availability doc
 * is used as the tie-breaker: it is read before the bookings and again inside
 * the transaction, and every write to the day changes it. If it moved in
 * between, somebody else booked — so the check is run again from the top.
 */

const RETRIES = 5
class DayMoved extends Error {}

/** Firestore doesn't promise map order, so two reads are compared sorted. */
function fingerprint(data: DocumentData | undefined): string {
  if (!data) return ''
  const used = Object.entries((data.used ?? {}) as Record<string, number>).sort()
  return JSON.stringify([used, [...((data.taken ?? []) as string[])].sort(), data.rev ?? null])
}

async function dayBookings(date: string): Promise<Reservation[]> {
  const snap = await getDocs(query(collection(db, 'reservations'), where('date', '==', date)))
  return live<Reservation>(snap.docs)
}

/**
 * Runs `write` only if there is a place in every hour the session needs, with
 * the day locked against anyone else booking it meanwhile. The hours in `keeps`
 * are hers already: correcting a note must not cost her a place in a full one.
 */
async function claimHour(
  want: { id: string; date: string; time: string; branch: Branch; minutes: number; keeps?: string[] },
  services: Service[],
  write: (tx: Parameters<Parameters<typeof runTransaction>[1]>[0]) => Promise<DocumentData>
) {
  const dayRef = doc(db, 'availability', dayKey(want.date, want.branch))
  const byId = new Map(services.map(s => [s.id, s]))
  const lengthOf = (r: Reservation) => sessionMinutes(byId.get(r.service_id), services)

  for (let attempt = 0; attempt < RETRIES; attempt++) {
    // The lock first, the bookings second: a booking landing in between moves
    // the lock and is caught below.
    const before = fingerprint((await getDoc(dayRef)).data())
    const mine = reservationsOfBranch(await dayBookings(want.date), want.branch, services)
    const slot = slotOf(want.time)
    const usage = slotUsage(mine, want.date, want.id, lengthOf)
    const usedIn = (s: string) => (want.keeps?.includes(s) ? 0 : usage.get(s) ?? 0)
    if (!fitsAt(usedIn, slot, want.minutes)) {
      const full = hoursHeld(slot, want.minutes).find(h => !fitsInSlot(usedIn(h.slot), h.minutes))
      if (!full) throw new ClinicError(`الجلسة دي ${want.minutes} دقيقة وهتعدّي ميعاد قفل العيادة — اختاري معاد بدري`)
      const who = (takenSlots(mine, want.date, want.id, lengthOf).get(full.slot) ?? [])
        .map(r => r.client_name || 'بدون اسم')
      throw new ClinicError(
        `الساعة ${formatTime(full.slot)} كاملة (${who.join('، ')}) — اختاري معاد تاني`
      )
    }
    try {
      await runTransaction(db, async tx => {
        const day = await tx.get(dayRef)
        if (fingerprint(day.data()) !== before) throw new DayMoved()
        const saved = await write(tx)
        const others = mine.filter(r => r.id !== want.id)
        const next = [...others, { ...saved, id: want.id } as Reservation]
        tx.set(dayRef, dayPayload(slotUsage(next, want.date, null, lengthOf)))
      })
      return
    } catch (err) {
      if (!(err instanceof DayMoved)) throw err
    }
  }
  throw new ClinicError('في حد بيحجز في نفس اليوم دلوقتي — حاولي تاني')
}

/**
 * Republishes the name-free mirror the public form reads. Best-effort on
 * purpose: a failure here must never lose a booking that was already written.
 */
async function refreshDay(services: Service[], ...dates: (string | null | undefined)[]) {
  for (const date of new Set(dates.filter((d): d is string => !!d))) {
    try {
      await syncBusySlots(date, await dayBookings(date), services)
    } catch (err) {
      console.warn('[availability] refresh failed', err)
    }
  }
}

function checkWhen(date: string, time: string, keepTime?: string) {
  ensure(isISODate(date), 'اختاري تاريخ صحيح')
  ensure(isTimeHM(time), 'اختاري المعاد')
  // Old bookings can sit on an off-grid time; editing one mustn't force a move.
  ensure(CLINIC_SLOTS.includes(time) || time === keepTime, 'المعاد ده بره مواعيد العيادة')
}

function resolveService(services: Service[], id: string): Service {
  const service = services.find(s => s.id === id)
  ensure(service, 'اختاري الخدمة')
  ensure(
    !services.some(s => s.parent_id === id),
    'الخدمة دي جواها أنواع — اختاري النوع'
  )
  return service
}

export interface BookingInput {
  /** Set when editing. */
  id?: string
  /** Null only while editing a website request that isn't confirmed yet. */
  client: Pick<Client, 'id' | 'name' | 'phone'> | null
  /** The visitor's details, when there is no file yet. */
  visitor?: { name: string; phone: string }
  serviceId: string
  date: string
  time: string
  notes?: string
  services: Service[]
  actor?: Actor | null
}

/** Books, or edits a booking, from the desk. Returns the booking's id. */
export async function saveBooking(input: BookingInput): Promise<string> {
  const actor = requireActor(input.actor)
  const { services } = input
  const ref = input.id ? doc(db, 'reservations', input.id) : doc(collection(db, 'reservations'))
  const existing = input.id
    ? ((await getDoc(ref)).data() as Reservation | undefined)
    : undefined
  ensure(!input.id || (existing && !existing.deleted_at), 'الحجز ده مش موجود أو اتمسح')

  checkWhen(input.date, input.time, existing?.time)
  if (!input.client) {
    ensure(existing && !existing.client_id, 'اختاري العميلة')
    ensure((input.visitor?.name.trim().length ?? 0) >= 2, 'اكتبي اسم العميلة')
    ensure(validateEgyptianPhone(input.visitor!.phone), 'رقم التليفون مش صحيح')
  }

  // A closed or cancelled booking is history: only its note may still change.
  const settled = !!existing && existing.status !== 'pending' && existing.status !== 'confirmed'
  ensure(!settled, 'الحجز ده اتقفل — مينفعش يتعدل. افتحيه تاني الأول')

  const service = resolveService(services, input.serviceId)
  const minutes = sessionMinutes(service, services)
  const branch = branchOf(service, services)
  ensure(
    !existing || toNumber(existing.paid_amount) === 0 || branchOfReservation(existing, services) === branch,
    'مدفوع على الحجز ده عربون في الفرع التاني — مينفعش يتنقل'
  )
  // The same ceiling a deposit is taken under: past it the session can't be closed.
  const price = fixedPrice(service, services)
  ensure(
    !existing || existing.service_id === service.id || price <= 0 || toNumber(existing.paid_amount) <= price,
    `مدفوع عربون ${formatMoney(existing?.paid_amount)} وده أكبر من سعر الخدمة دي (${formatMoney(price)}) — الشريكة ترجّع الفرق الأول`
  )

  const fields = {
    ...(input.client
      ? { client_id: input.client.id, client_name: input.client.name ?? '', client_phone: input.client.phone ?? '' }
      : { client_name: input.visitor!.name.trim(), client_phone: normalizePhone(input.visitor!.phone) }),
    service_id: service.id,
    service_name: serviceLabel(service, services),
    branch,
    duration_minutes: minutes,
    date: input.date,
    time: input.time,
    notes: (input.notes ?? '').trim().slice(0, 1000),
  }

  const sameDay = existing?.date === input.date && branchOfReservation(existing, services) === branch
  const keeps = sameDay
    ? hoursHeld(slotOf(existing.time), minutesOf(existing, minutes)).map(h => h.slot) : []

  await claimHour({ id: ref.id, date: input.date, time: input.time, branch, minutes, keeps }, services, async tx => {
    // Archived from another screen while this one was open.
    if (input.client && input.client.id !== existing?.client_id) {
      const file = (await tx.get(doc(db, 'clients', input.client.id))).data()
      ensure(file && !file.deleted_at, 'ملف العميلة ده مش موجود أو اتأرشف — اختاريها تاني')
    }
    if (input.id) {
      const moved = existing?.date !== input.date || existing?.time !== input.time
      const fresh = (await tx.get(ref)).data() as Reservation | undefined
      ensure(fresh && !fresh.deleted_at, 'الحجز ده اتمسح')
      ensure(
        fresh.status === 'pending' || fresh.status === 'confirmed',
        'حالة الحجز اتغيرت من شاشة تانية — حدّثي الصفحة'
      )
      // «وصلت» was about the hour she had, not the one she's moved to
      tx.update(ref, moved && fresh.arrived_at ? { ...fields, arrived_at: null } : fields)
      return { ...fresh, ...fields }
    }
    const data = {
      ...fields,
      status: 'confirmed',
      booked_by: 'staff',
      admin_id: actor.uid,
      price_at_booking: 0,
      priced_at: null,
      paid_amount: 0,
      payment_status: 'unpaid',
      created_at: now(),
      deleted_at: null,
    }
    tx.set(ref, data)
    return data
  })

  // The hour it left behind — another day, or the other room.
  if (existing) await refreshDay(services, existing.date)
  return ref.id
}

/** A request from the website: no account, so it can only ever ask. */
export async function requestBooking(input: {
  name: string
  phone: string
  serviceId: string
  date: string
  time: string
  notes?: string
  services: Service[]
}) {
  const { services } = input
  const name = input.name.trim()
  ensure(name.length >= 2 && name.length <= 80, 'من فضلك اكتبي اسمك')
  ensure(validateEgyptianPhone(input.phone), 'رقم التليفون مش صحيح')
  checkWhen(input.date, input.time)
  ensure(input.date >= todayISO(), 'التاريخ لازم يكون النهاردة أو بعده')
  ensure(!isSlotPast(input.date, input.time), 'المعاد ده فات — اختاري معاد تاني')

  const settings = await getPublicSettings()
  ensure(settings.booking_enabled, 'الحجز من الموقع واقف دلوقتي — كلمينا على التليفون')
  const closed = closedReason(input.date, settings)
  ensure(!closed, closed ?? '')

  const service = resolveService(services, input.serviceId)
  const minutes = sessionMinutes(service, services)
  const branch = branchOf(service, services)
  const slot = slotOf(input.time)
  const ref = doc(collection(db, 'reservations'))
  const dayRef = doc(db, 'availability', dayKey(input.date, branch))

  // She can't read the bookings, so the mirror is what she's checked against —
  // and her claim on it lands together with her request, or not at all.
  await runTransaction(db, async tx => {
    const day = (await tx.get(dayRef)).data() ?? {}
    const used: Record<string, number> = { ...((day.used ?? {}) as Record<string, number>) }
    const taken = (day.taken ?? []) as string[]
    const before = (s: string) => used[s] ?? (taken.includes(s) ? SLOT_MINUTES : 0)
    ensure(fitsAt(before, slot, minutes), 'المعاد ده اتحجز للتو — اختاري معاد تاني')
    const held = hoursHeld(slot, minutes)
    for (const h of held) used[h.slot] = before(h.slot) + h.minutes

    tx.set(ref, {
      client_id: null,
      client_name: name,
      client_phone: normalizePhone(input.phone),
      service_id: service.id,
      service_name: serviceLabel(service, services),
      branch,
      duration_minutes: minutes,
      date: input.date,
      time: input.time,
      notes: (input.notes ?? '').trim().slice(0, 500),
      status: 'pending',
      booked_by: 'client',
      admin_id: null,
      price_at_booking: 0,
      priced_at: null,
      paid_amount: 0,
      payment_status: 'unpaid',
      created_at: now(),
      deleted_at: null,
    })
    tx.set(dayRef, {
      used,
      taken: [...new Set([...taken, ...held.map(h => h.slot).filter(s => used[s] >= SLOT_MINUTES)])].sort(),
    })
  })
}

/**
 * Turns a request into a booking. A visitor has no file, so one is found by her
 * phone — or opened — before the booking is linked to it.
 */
export async function confirmReservation(
  r: Reservation, actorIn?: Actor | null
): Promise<{ client: Client | null; reused: boolean }> {
  const actor = requireActor(actorIn)
  let client: Client | null = null
  let reused = false

  if (!r.client_id) {
    ensure(validateEgyptianPhone(r.client_phone ?? ''), 'رقم تليفون الطلب مش صحيح — عدّليه الأول')
    const phone = normalizePhone(r.client_phone!)
    client = await getClientByPhone(phone) as Client | null
    reused = !!client
    if (!client) {
      const created = await createClient({
        name: r.client_name?.trim() || phone, phone, source: 'website', uid: null,
      })
      client = { id: created.id, name: r.client_name?.trim() || phone, phone }
    }
  }

  const ref = doc(db, 'reservations', r.id)
  await runTransaction(db, async tx => {
    const fresh = (await tx.get(ref)).data() as Reservation | undefined
    ensure(fresh && !fresh.deleted_at, 'الطلب ده اتمسح')
    ensure(fresh.status === 'pending', 'الطلب ده اتأكد أو اتلغى من شاشة تانية')
    tx.update(ref, {
      status: 'confirmed',
      admin_id: actor.uid,
      ...(client
        ? { client_id: client.id, client_name: client.name, client_phone: client.phone }
        : null),
    })
  })
  return { client, reused }
}

/**
 * Cancels, marks a no-show, or brings a booking back. Coming back has to win
 * its hour again — somebody else may be sitting in it by now.
 */
export async function setReservationStatus(input: {
  id: string
  to: Extract<ReservationStatus, 'confirmed' | 'cancelled' | 'no_show'>
  reason?: string
  actor?: Actor | null
}) {
  const actor = requireActor(input.actor)
  const ref = doc(db, 'reservations', input.id)
  const services = await getServices()

  const check = (r: Reservation | undefined): Reservation => {
    ensure(r && !r.deleted_at, 'الحجز ده مش موجود أو اتمسح')
    ensure(canMoveTo(r.status, input.to), r.status === 'completed'
      ? 'الجلسة دي اتقفلت — لازم تتفتح تاني الأول'
      : 'حالة الحجز اتغيرت من شاشة تانية — حدّثي الصفحة')
    if (input.to === 'cancelled') {
      ensure(
        toNumber(r.paid_amount) === 0,
        `مدفوع على الحجز ده ${formatMoney(r.paid_amount)} — رجّعي الفلوس الأول وبعدين الغيه`
      )
    }
    if (input.to === 'no_show') {
      ensure(r.date <= todayISO(), 'معاد الحجز لسه مجاش')
    }
    return r
  }
  const patch = {
    status: input.to,
    arrived_at: null,
    cancel_reason: input.to === 'cancelled' ? (input.reason ?? '').trim().slice(0, 200) : '',
  }
  const words = { confirmed: 'إرجاع', cancelled: 'إلغاء', no_show: 'تسجيل عدم حضور' }
  const entry = (r: Reservation) => ({
    action: `reservation.${input.to}`, entity: 'reservation', entity_id: input.id,
    summary: `${words[input.to]} حجز ${r.client_name ?? ''} يوم ${formatDateShort(r.date)} ${formatTime(r.time)}${patch.cancel_reason ? ` — ${patch.cancel_reason}` : ''}`,
  })

  const r = check((await getDoc(ref)).data() as Reservation | undefined)
  if (r.status === input.to) return

  if (input.to === 'confirmed' && r.status !== 'pending') {
    ensure(!!r.client_id, 'الطلب ده ملوش ملف عميلة — سجّلي حجز جديد')
    const branch = branchOfReservation(r, services)
    const minutes = toNumber(r.duration_minutes) ||
      sessionMinutes(services.find(s => s.id === r.service_id), services)
    await claimHour({ id: input.id, date: r.date, time: r.time, branch, minutes }, services, async tx => {
      const fresh = check((await tx.get(ref)).data() as Reservation | undefined)
      ensure(fresh.date === r.date && fresh.time === r.time, 'الحجز اتعدل من شاشة تانية — حدّثي الصفحة')
      tx.update(ref, patch)
      auditTx(tx, actor, entry(fresh))
      return { ...fresh, ...patch }
    })
    return
  }

  await runTransaction(db, async tx => {
    const fresh = check((await tx.get(ref)).data() as Reservation | undefined)
    tx.update(ref, patch)
    auditTx(tx, actor, entry(fresh))
  })
  await refreshDay(services, r.date)
}

/** She's in the waiting room — or that was pressed by mistake. */
export async function setArrived(id: string, arrived: boolean, actorIn?: Actor | null) {
  requireActor(actorIn)
  const ref = doc(db, 'reservations', id)
  await runTransaction(db, async tx => {
    const r = (await tx.get(ref)).data() as Reservation | undefined
    ensure(r && !r.deleted_at, 'الحجز ده مش موجود أو اتمسح')
    ensure(r.status === 'confirmed', 'حالة الحجز اتغيرت من شاشة تانية — حدّثي الصفحة')
    ensure(!arrived || r.date === todayISO(), 'الوصول بيتسجل في يوم الحجز بس')
    // Two desks pressing it must not move the time she really came in.
    if (!!r.arrived_at === arrived) return
    tx.update(ref, { arrived_at: arrived ? now() : null })
  })
}

/** Hides a booking for good. Refused while there is money or a session on it. */
export async function deleteReservation(id: string, actorIn?: Actor | null) {
  const actor = requireActor(actorIn)
  const ref = doc(db, 'reservations', id)
  let date = ''
  await runTransaction(db, async tx => {
    const r = (await tx.get(ref)).data() as Reservation | undefined
    ensure(r, 'الحجز ده مش موجود')
    if (r.deleted_at) return
    ensure(toNumber(r.paid_amount) === 0, 'مدفوع على الحجز ده فلوس — مينفعش يتمسح')
    ensure(r.status !== 'completed', 'الجلسة دي اتعملت وليها سجل — مينفعش تتمسح')
    date = r.date
    tx.update(ref, { deleted_at: now() })
    auditTx(tx, actor, {
      action: 'reservation.delete', entity: 'reservation', entity_id: id,
      summary: `مسح حجز ${r.client_name ?? ''} يوم ${formatDateShort(r.date)}`,
    })
  })
  await refreshDay(await getServices().catch(() => []), date)
}

