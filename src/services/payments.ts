import { collection, doc } from 'firebase/firestore'
import type { DocumentReference, Transaction } from 'firebase/firestore'
import { db } from './firebase'
import { ClinicError, auditTx, ensure, must, now, requireActor, runTransaction } from './core'
import type { Actor } from './core'
import { asBranch, branchOfReservation } from '../utils/branches'
import { formatMoney, monthKey, toNumber, todayISO } from '../utils/formatters'
import { isPriced, paymentStatusFor } from '../utils/pricing'
import { packageBlocker } from '../utils/packages'
import { isISODate, parseAmount, parseNumber, roundMoney } from '../utils/validators'
import type {
  Branch, ClientPackage, MonthlyClosing, Payment, PaymentMethod, Reservation, Service,
} from '../types'

/**
 * Every write that moves money, and nothing else.
 *
 * The invariant they all keep: a booking's (or package's) `paid_amount` equals
 * the sum of its live payments, and once it is priced it never exceeds the
 * total. Each function re-reads what it is about to change inside its own
 * transaction, so two people at two desks can't both take the last 500.
 * `firestore.rules` checks the same invariant on the server.
 */

const METHODS: PaymentMethod[] = ['cash', 'instapay', 'wallet', 'card']

export interface MoneyIn {
  amount: number | string
  method: PaymentMethod
  note?: string
}

/** Where a month's closing lives: the laser centre keeps the bare month. */
export function closingId(month: string, branch: Branch): string {
  return branch === 'laser' ? month : `${month}_${branch}`
}

function checkMethod(method: PaymentMethod) {
  ensure(METHODS.includes(method), 'اختاري طريقة الدفع')
}

function checkDate(date: string) {
  ensure(isISODate(date), 'التاريخ مش صحيح')
  ensure(date <= todayISO(), 'مينفعش تسجلي دفعة بتاريخ لسه مجاش')
}

/** The assistant can't read closings, so this only runs where it's readable. */
export async function assertMonthOpen(tx: Transaction, date: string, branch: Branch) {
  let locked = false
  try {
    const snap = await tx.get(doc(db, 'monthly_closings', closingId(monthKey(date), branch)))
    locked = (snap.data() as MonthlyClosing | undefined)?.locked === true
  } catch (err) {
    if ((err as { code?: string }).code !== 'permission-denied') throw err
    // Not hers to read — the rules still refuse the write if it's locked.
  }
  ensure(!locked, `حسابات شهر ${monthKey(date)} اتقفلت — المدير العام يقدر يفتحها`)
}

interface PaymentDoc {
  kind: 'payment' | 'refund'
  branch: Branch
  client_id: string
  client_name: string
  reservation_id: string | null
  package_id: string | null
  amount: number
  method: PaymentMethod
  note: string
  date: string
}

function writePayment(tx: Transaction, ref: DocumentReference, actor: Actor, p: PaymentDoc) {
  tx.set(ref, {
    ...p,
    note: p.note.trim().slice(0, 500),
    month: monthKey(p.date),
    staff_id: actor.uid,
    staff_name: actor.name,
    created_at: now(),
    deleted_at: null,
  })
}

async function readReservation(tx: Transaction, id: string) {
  const ref = doc(db, 'reservations', id)
  const snap = await tx.get(ref)
  ensure(snap.exists() && snap.data().deleted_at == null, 'الحجز ده مش موجود أو اتمسح')
  return { ref, data: { id: snap.id, ...snap.data() } as Reservation }
}

async function readPackage(tx: Transaction, id: string) {
  const ref = doc(db, 'client_packages', id)
  const snap = await tx.get(ref)
  ensure(snap.exists() && snap.data().deleted_at == null, 'الباكدچ دي مش موجودة')
  return { ref, data: { id: snap.id, ...snap.data() } as ClientPackage }
}

/** The list price a booking's service goes by — its own, or its parent's. 0 = none set. */
async function listPrice(tx: Transaction, serviceId: string | undefined): Promise<number> {
  if (!serviceId) return 0
  const own = (await tx.get(doc(db, 'services', serviceId))).data() as Service | undefined
  if (toNumber(own?.price) > 0 || !own?.parent_id) return toNumber(own?.price)
  return toNumber((await tx.get(doc(db, 'services', own.parent_id))).data()?.price)
}

// ─── Taking money ────────────────────────────────────────────────────────────

/**
 * Takes money against a booking or a package. A deposit on a booking that isn't
 * priced yet is fine; anything past what a priced one owes is refused.
 */
export async function createPayment(input: MoneyIn & {
  reservation_id?: string | null
  package_id?: string | null
  date?: string
  actor?: Actor | null
}): Promise<string> {
  const actor = requireActor(input.actor)
  const amount = must(parseAmount(input.amount))
  const date = input.date || todayISO()
  checkMethod(input.method)
  checkDate(date)
  ensure(
    !!input.reservation_id !== !!input.package_id,
    'الدفعة لازم تكون على حجز أو على باكدچ'
  )

  const ref = doc(collection(db, 'payments'))
  await runTransaction(db, async tx => {
    if (input.package_id) {
      const pkg = await readPackage(tx, input.package_id)
      const branch = asBranch(pkg.data.branch)
      await assertMonthOpen(tx, date, branch)
      ensure(pkg.data.status !== 'cancelled', 'الباكدچ دي ملغية')
      const due = roundMoney(pkg.data.price - pkg.data.paid_amount)
      ensure(amount <= due, `المبلغ أكبر من المتبقي على الباكدچ (${formatMoney(due)})`)
      const paid = roundMoney(pkg.data.paid_amount + amount)
      writePayment(tx, ref, actor, {
        kind: 'payment', branch, client_id: pkg.data.client_id, client_name: pkg.data.client_name,
        reservation_id: null, package_id: pkg.data.id, amount, method: input.method,
        note: input.note ?? '', date,
      })
      tx.update(pkg.ref, {
        paid_amount: paid,
        payment_status: paymentStatusFor(paid, pkg.data.price),
        last_payment_id: ref.id,
      })
      return
    }

    const res = await readReservation(tx, input.reservation_id!)
    const r = res.data
    const branch = branchOfReservation(r)
    await assertMonthOpen(tx, date, branch)
    ensure(r.status !== 'cancelled', 'الحجز ده ملغي — مينفعش يتسجل عليه دفع')
    ensure(!!r.client_id, 'أكدي الحجز الأول عشان الدفعة تتسجل على ملف العميلة')
    const priced = isPriced(r)
    const total = toNumber(r.price_at_booking)
    const before = toNumber(r.paid_amount)
    if (priced) {
      const due = roundMoney(Math.max(0, total - before))
      ensure(amount <= due, due > 0
        ? `المبلغ أكبر من المتبقي (${formatMoney(due)})`
        : 'الحجز ده مدفوع بالكامل')
    } else {
      // A slipped zero here would leave a session that can never be closed.
      const price = await listPrice(tx, r.service_id)
      ensure(
        price <= 0 || roundMoney(before + amount) <= price,
        `العربون مينفعش يعدّي سعر الخدمة (${formatMoney(price)})${before > 0 ? ` — مدفوع قبل كده ${formatMoney(before)}` : ''}`
      )
    }
    const paid = roundMoney(before + amount)
    writePayment(tx, ref, actor, {
      kind: 'payment', branch, client_id: r.client_id, client_name: r.client_name ?? '',
      reservation_id: r.id, package_id: null, amount, method: input.method,
      note: input.note ?? '', date,
    })
    tx.update(res.ref, {
      paid_amount: paid,
      payment_status: paymentStatusFor(paid, total, priced),
      last_payment_id: ref.id,
    })
  })
  return ref.id
}

// ─── Closing a session ───────────────────────────────────────────────────────

/**
 * Ends a session: the agreed total, what covered it, and the money taken on the
 * spot — one transaction, so a session is never priced without its payment or a
 * package session spent without the visit it paid for.
 *
 * Calling it on a session that's already closed re-prices it (partners only).
 */
export async function closeSession(input: {
  reservationId: string
  /** Final agreed total after any discount. Ignored when a package covers it. */
  total: number | string
  discount?: number | string
  discountReason?: string
  /** Take the session out of this package instead of charging for it. */
  packageId?: string | null
  /** Needed with `packageId`, to know which types a package covers. */
  services?: Service[]
  payment?: MoneyIn | null
  performedBy?: { uid: string; name: string } | null
  actor?: Actor | null
}) {
  const actor = requireActor(input.actor)
  const viaPackage = !!input.packageId
  const total = viaPackage ? 0 : must(parseNumber(input.total, { label: 'إجمالي الجلسة' }))
  const discount = viaPackage ? 0 : must(parseNumber(input.discount || 0, { label: 'الخصم' }))
  const payAmount = input.payment ? must(parseAmount(input.payment.amount, 'المبلغ المدفوع')) : 0
  ensure(discount === 0 || !!input.discountReason?.trim(), 'اكتبي سبب الخصم')
  if (input.payment) checkMethod(input.payment.method)
  ensure(!(viaPackage && input.payment), 'الجلسة دي محسوبة من الباكدچ — مفيش دفع عليها')

  const date = todayISO()
  const paymentRef = doc(collection(db, 'payments'))

  await runTransaction(db, async tx => {
    const res = await readReservation(tx, input.reservationId)
    const r = res.data
    ensure(!!r.client_id, 'أكدي الحجز الأول عشان يتفتح للعميلة ملف')
    ensure(r.status !== 'cancelled', 'الحجز ده ملغي — رجّعيه الأول')
    ensure(r.status !== 'no_show', 'الحجز ده متسجل إنها محضرتش — رجّعيه الأول')
    ensure((r.date ?? '') <= date, 'مينفعش تقفلي جلسة معادها لسه مجاش')

    const reprice = r.status === 'completed' && isPriced(r)
    ensure(!(reprice && r.package_id), 'الجلسة دي اتحسبت من باكدچ — افتحيها تاني الأول')
    ensure(!(reprice && viaPackage), 'الجلسة دي اتقفلت خلاص — افتحيها تاني الأول')

    const before = toNumber(r.paid_amount)
    ensure(!viaPackage || before === 0, 'في عربون مدفوع على الحجز — رجّعيه قبل ما تحسبيها من الباكدچ')
    ensure(
      before <= total || viaPackage,
      `اتدفع ${formatMoney(before)} وده أكبر من الإجمالي — رجّعي الفرق الأول`
    )
    const due = roundMoney(total - before)
    ensure(payAmount <= due, `المبلغ أكبر من المطلوب (${formatMoney(due)})`)

    const branch = branchOfReservation(r)
    if (payAmount > 0) await assertMonthOpen(tx, date, branch)

    let pkg: Awaited<ReturnType<typeof readPackage>> | null = null
    if (viaPackage) {
      pkg = await readPackage(tx, input.packageId!)
      ensure(pkg.data.client_id === r.client_id, 'الباكدچ دي بتاعة عميلة تانية')
      ensure(asBranch(pkg.data.branch) === branch, 'الباكدچ دي بتاعة الفرع التاني')
      const why = packageBlocker(pkg.data, r.service_id, input.services ?? [], r.date)
      ensure(!why, why ?? '')
    }

    // ── writes ──
    const paid = roundMoney(before + payAmount)
    if (payAmount > 0) {
      writePayment(tx, paymentRef, actor, {
        kind: 'payment', branch, client_id: r.client_id, client_name: r.client_name ?? '',
        reservation_id: r.id, package_id: null, amount: payAmount,
        method: input.payment!.method, note: input.payment!.note ?? '', date,
      })
    }
    if (pkg) {
      const used = pkg.data.sessions_used + 1
      tx.update(pkg.ref, {
        sessions_used: used,
        status: used >= pkg.data.sessions_total ? 'finished' : 'active',
        last_reservation_id: r.id,
      })
    }
    tx.update(res.ref, {
      price_at_booking: total,
      priced_at: now(),
      status: 'completed',
      completed_at: r.completed_at ?? now(),
      paid_amount: paid,
      payment_status: paymentStatusFor(paid, total),
      discount,
      discount_reason: discount > 0 ? input.discountReason!.trim().slice(0, 200) : '',
      package_id: pkg?.data.id ?? null,
      package_name: pkg?.data.name ?? null,
      performed_by: input.performedBy?.uid ?? r.performed_by ?? actor.uid,
      performed_by_name: input.performedBy?.name ?? r.performed_by_name ?? actor.name,
      ...(payAmount > 0 ? { last_payment_id: paymentRef.id } : null),
    })
    auditTx(tx, actor, {
      action: reprice ? 'session.reprice' : 'session.close',
      entity: 'reservation',
      entity_id: r.id,
      summary: pkg
        ? `قفل جلسة ${r.client_name ?? ''} من باكدچ «${pkg.data.name}»`
        : `${reprice ? `تعديل سعر جلسة ${r.client_name ?? ''} من ${formatMoney(r.price_at_booking)} إلى` : `قفل جلسة ${r.client_name ?? ''} بإجمالي`} ${formatMoney(total)}${discount ? ` (خصم ${formatMoney(discount)}: ${input.discountReason})` : ''}`,
    })
  })
}

/** Undoes a close: the price comes off and a package gets its session back. */
export async function reopenSession(id: string, reason: string, actorIn?: Actor | null) {
  const actor = requireActor(actorIn)
  ensure(reason.trim().length >= 3, 'اكتبي سبب إعادة فتح الجلسة')
  await runTransaction(db, async tx => {
    const res = await readReservation(tx, id)
    const r = res.data
    ensure(r.status === 'completed', 'الجلسة دي مش مقفولة أصلاً')
    const pkg = r.package_id ? await readPackage(tx, r.package_id) : null
    const paid = toNumber(r.paid_amount)

    if (pkg) {
      tx.update(pkg.ref, {
        sessions_used: Math.max(0, pkg.data.sessions_used - 1),
        status: pkg.data.status === 'cancelled' ? 'cancelled' : 'active',
        last_reservation_id: r.id,
      })
    }
    tx.update(res.ref, {
      status: 'confirmed',
      price_at_booking: 0,
      priced_at: null,
      completed_at: null,
      discount: 0,
      discount_reason: '',
      package_id: null,
      package_name: null,
      // What she already paid stays on the booking as a deposit.
      payment_status: paymentStatusFor(paid, 0, false),
    })
    auditTx(tx, actor, {
      action: 'session.reopen', entity: 'reservation', entity_id: id,
      summary: `إعادة فتح جلسة ${r.client_name ?? ''} (كانت ${formatMoney(r.price_at_booking)}) — ${reason.trim()}`,
    })
  })
}

// ─── Giving money back ───────────────────────────────────────────────────────

/**
 * Hands money back on a booking. On a priced session the total drops with it —
 * otherwise the refund would come straight back as a debt she owes.
 */
export async function refundReservation(input: MoneyIn & {
  reservationId: string
  reason: string
  actor?: Actor | null
}) {
  const actor = requireActor(input.actor)
  const amount = must(parseAmount(input.amount, 'مبلغ الاسترداد'))
  checkMethod(input.method)
  ensure(input.reason.trim().length >= 3, 'اكتبي سبب الاسترداد')
  const date = todayISO()
  const ref = doc(collection(db, 'payments'))

  await runTransaction(db, async tx => {
    const res = await readReservation(tx, input.reservationId)
    const r = res.data
    const branch = branchOfReservation(r)
    await assertMonthOpen(tx, date, branch)
    const before = toNumber(r.paid_amount)
    ensure(amount <= before, `مينفعش ترجّعي أكتر من اللي اتدفع (${formatMoney(before)})`)
    const paid = roundMoney(before - amount)
    const priced = isPriced(r)
    const total = priced ? roundMoney(Math.max(0, toNumber(r.price_at_booking) - amount)) : 0
    writePayment(tx, ref, actor, {
      kind: 'refund', branch, client_id: r.client_id, client_name: r.client_name ?? '',
      reservation_id: r.id, package_id: null, amount, method: input.method,
      note: input.reason, date,
    })
    tx.update(res.ref, {
      paid_amount: paid,
      ...(priced ? { price_at_booking: total } : null),
      payment_status: paymentStatusFor(paid, total, priced),
      last_payment_id: ref.id,
    })
    auditTx(tx, actor, {
      action: 'payment.refund', entity: 'reservation', entity_id: r.id,
      summary: `استرداد ${formatMoney(amount)} لـ ${r.client_name ?? ''} — ${input.reason.trim()}`,
    })
  })
}

/**
 * Voids a payment that was entered by mistake. This corrects the record — when
 * cash is actually handed back, that is a refund, not a void.
 */
export async function voidPayment(id: string, reason: string, actorIn?: Actor | null) {
  const actor = requireActor(actorIn)
  ensure(reason.trim().length >= 3, 'اكتبي سبب المسح')
  const paymentRef = doc(db, 'payments', id)

  await runTransaction(db, async tx => {
    const snap = await tx.get(paymentRef)
    ensure(snap.exists(), 'الدفعة دي مش موجودة')
    const p = { id: snap.id, ...snap.data() } as Payment
    if (p.deleted_at) return // already voided — nothing to roll back
    await assertMonthOpen(tx, p.date, asBranch(p.branch))
    // A refund lowered the total along with the money; undoing one half of that
    // would leave the other wrong, so refunds are final.
    ensure(p.kind !== 'refund', 'الاسترداد مينفعش يتمسح — سجّلي دفعة جديدة بدل منه')

    const amount = toNumber(p.amount)
    if (p.package_id) {
      const pkg = await readPackage(tx, p.package_id)
      ensure(pkg.data.status !== 'cancelled', 'الباكدچ دي اتلغت — مينفعش تمسحي دفعة منها')
      const paid = roundMoney(Math.max(0, pkg.data.paid_amount - amount))
      tx.update(pkg.ref, {
        paid_amount: paid,
        payment_status: paymentStatusFor(paid, pkg.data.price),
        last_payment_id: id,
      })
    } else if (p.reservation_id) {
      const ref = doc(db, 'reservations', p.reservation_id)
      const resSnap = await tx.get(ref)
      if (resSnap.exists()) {
        const r = resSnap.data() as Reservation
        const before = toNumber(r.paid_amount)
        ensure(before >= amount, 'في استرداد اتسجل بعد الدفعة دي — مينفعش تتمسح')
        const paid = roundMoney(before - amount)
        tx.update(ref, {
          paid_amount: paid,
          payment_status: paymentStatusFor(paid, toNumber(r.price_at_booking), isPriced(r)),
          last_payment_id: id,
        })
      }
    }
    tx.update(paymentRef, {
      deleted_at: now(),
      deleted_by: actor.uid,
      deleted_by_name: actor.name,
      delete_reason: reason.trim().slice(0, 200),
    })
    auditTx(tx, actor, {
      action: 'payment.void', entity: 'payment', entity_id: id,
      summary: `مسح دفعة ${formatMoney(amount)} من ${p.client_name ?? ''} — ${reason.trim()}`,
    })
  })
}

export { ClinicError }
