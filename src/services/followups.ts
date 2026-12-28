import { collection, doc, getDocs, onSnapshot, query, where } from 'firebase/firestore'
import { db } from './firebase'
import { auditTx, ensure, now, requireActor, runTransaction } from './core'
import type { Actor } from './core'
import { addDaysISO, slotKey, wasReminded } from '../utils/deskQueues'
import type { DeskReservation } from '../utils/deskQueues'
import { formatDateShort, todayISO } from '../utils/formatters'
import { isISODate } from '../utils/validators'
import type { Client, FollowUp } from '../types'

/**
 * Who the desk still has to reach, and who it already did.
 *
 * WhatsApp opens in another app, so nothing here can know a message was really
 * sent. What is recorded is that somebody opened it — enough to keep a second
 * person from writing to the same patient.
 */

const COL = 'follow_ups'
const MAX_AHEAD_DAYS = 730

/** One follow-up per missed visit, whoever presses the button and however often. */
export const noShowFollowUpId = (reservationId: string) => `noshow_${reservationId}`

/** Everything still open, kept live so two desks don't chase the same patient. */
export function watchOpenFollowUps(
  onData: (rows: FollowUp[]) => void, onError: (err: Error) => void
) {
  return onSnapshot(
    query(collection(db, COL), where('status', '==', 'open')),
    snap => onData(snap.docs.map(d => ({ ...d.data(), id: d.id }) as FollowUp)),
    onError
  )
}

/** Bookings whose no-show already has a follow-up, open or settled. */
export function watchFollowedNoShows(
  since: string, onData: (ids: Set<string>) => void, onError: (err: Error) => void
) {
  return onSnapshot(
    query(collection(db, COL), where('missed_date', '>=', since)),
    snap => onData(new Set(snap.docs.map(d => d.id.replace(/^noshow_/, '')))),
    onError
  )
}

function checkDue(date: string) {
  ensure(isISODate(date), 'اختاري تاريخ صحيح للمتابعة')
  ensure(date >= todayISO(), 'تاريخ المتابعة لازم يكون النهاردة أو بعده')
  ensure(date <= addDaysISO(todayISO(), MAX_AHEAD_DAYS), 'تاريخ المتابعة بعيد أوي — راجعيه')
}

/** Written by hand from the desk. Name and phone come from the file, not the form. */
export async function createFollowUp(input: {
  clientId: string
  dueDate: string
  reason: string
  note?: string
  actor?: Actor | null
}): Promise<string> {
  const actor = requireActor(input.actor)
  ensure(input.clientId, 'اختاري العميلة')
  checkDue(input.dueDate)
  const reason = input.reason.trim()
  ensure(reason.length >= 2, 'اكتبي سبب المتابعة')
  ensure(reason.length <= 200, 'سبب المتابعة طويل — اختصريه')

  const same = await getDocs(query(collection(db, COL), where('client_id', '==', input.clientId)))
  ensure(
    !same.docs.some(d => d.data().status === 'open' && d.data().due_date === input.dueDate),
    `العميلة دي عندها متابعة مفتوحة يوم ${formatDateShort(input.dueDate)} بالفعل`
  )

  const ref = doc(collection(db, COL))
  await runTransaction(db, async tx => {
    const client = (await tx.get(doc(db, 'clients', input.clientId))).data() as Client | undefined
    ensure(client && !client.deleted_at, 'ملف العميلة مش موجود')
    tx.set(ref, {
      client_id: input.clientId,
      client_name: client.name ?? '',
      client_phone: client.phone ?? '',
      due_date: input.dueDate,
      reason,
      source: 'manual',
      status: 'open',
      contacted_at: null,
      note: (input.note ?? '').trim().slice(0, 500),
      created_by: actor.uid,
      created_at: now(),
    })
  })
  return ref.id
}

/** Opens the one follow-up a missed visit gets. A second press is refused. */
export async function createNoShowFollowUp(input: {
  reservationId: string
  dueDate?: string
  actor?: Actor | null
}): Promise<string> {
  const actor = requireActor(input.actor)
  ensure(input.reservationId, 'الحجز ده مش موجود')
  const dueDate = input.dueDate ?? todayISO()
  checkDue(dueDate)
  const ref = doc(db, COL, noShowFollowUpId(input.reservationId))
  await runTransaction(db, async tx => {
    const r = (await tx.get(doc(db, 'reservations', input.reservationId))).data() as DeskReservation | undefined
    const existing = await tx.get(ref)
    ensure(r && !r.deleted_at, 'الحجز ده مش موجود أو اتمسح')
    ensure(r.status === 'no_show', 'الحجز ده مش متسجل إنها محضرتش')
    ensure(r.client_id, 'الحجز ده ملوش ملف عميلة')
    ensure(!existing.exists(), 'المتابعة دي متسجلة قبل كده')
    tx.set(ref, {
      client_id: r.client_id,
      client_name: r.client_name ?? '',
      client_phone: r.client_phone ?? '',
      due_date: dueDate,
      reason: `محضرتش معادها يوم ${formatDateShort(r.date)}`,
      source: 'no_show',
      status: 'open',
      contacted_at: null,
      note: '',
      // Lets the no-show list ask only about the visits it is showing.
      missed_date: r.date,
      created_by: actor.uid,
      created_at: now(),
    })
  })
  return ref.id
}

/** Done, or let go — and letting a patient go has to say why. */
export async function settleFollowUp(input: {
  id: string
  to: 'done' | 'dismissed'
  note?: string
  actor?: Actor | null
}) {
  const actor = requireActor(input.actor)
  const note = (input.note ?? '').trim().slice(0, 500)
  ensure(input.to === 'done' || note.length >= 2, 'اكتبي سبب التجاهل')
  const ref = doc(db, COL, input.id)
  await runTransaction(db, async tx => {
    const f = (await tx.get(ref)).data() as FollowUp | undefined
    ensure(f, 'المتابعة دي مش موجودة')
    ensure(f.status === 'open', 'المتابعة دي اتقفلت من شاشة تانية')
    tx.update(ref, {
      status: input.to,
      closed_at: now(),
      closed_by: actor.uid,
      ...(note ? { note } : null),
    })
    if (input.to === 'dismissed') {
      auditTx(tx, actor, {
        action: 'follow_up.dismissed', entity: 'follow_up', entity_id: input.id,
        summary: `تجاهل متابعة ${f.client_name} — ${note}`,
      })
    }
  })
}

const ALREADY = 'الرسالة دي اتفتحت قبل كده من شاشة تانية — اتأكدي قبل ما تبعتيها تاني'

/**
 * Records that a WhatsApp was opened. Refuses the second time unless `again`,
 * which is how one desk finds out the other got there first.
 */
export async function markFollowUpContacted(id: string, again = false) {
  requireActor()
  const ref = doc(db, COL, id)
  await runTransaction(db, async tx => {
    const f = (await tx.get(ref)).data() as FollowUp | undefined
    ensure(f, 'المتابعة دي مش موجودة')
    ensure(f.status === 'open', 'المتابعة دي اتقفلت من شاشة تانية')
    ensure(again || !f.contacted_at, ALREADY)
    tx.update(ref, { contacted_at: now() })
  })
}

async function markReservation(
  id: string, patch: (r: DeskReservation) => Record<string, unknown>
) {
  requireActor()
  const ref = doc(db, 'reservations', id)
  await runTransaction(db, async tx => {
    const r = (await tx.get(ref)).data() as DeskReservation | undefined
    ensure(r && !r.deleted_at, 'الحجز ده مش موجود أو اتمسح')
    tx.update(ref, patch(r))
  })
}

export function markReminded(id: string, again = false) {
  return markReservation(id, r => {
    ensure(r.status === 'confirmed' || r.status === 'pending', 'الحجز ده مبقاش قايم — حدّثي الصفحة')
    ensure(again || !wasReminded(r), ALREADY)
    return { reminded_at: now(), reminded_for: slotKey(r) }
  })
}

export function markReviewAsked(id: string, again = false) {
  return markReservation(id, r => {
    ensure(r.status === 'completed', 'الجلسة دي لسه متقفلتش')
    ensure(again || !r.review_asked_at, ALREADY)
    return { review_asked_at: now() }
  })
}
