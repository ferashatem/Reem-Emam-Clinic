import { doc, getDoc } from 'firebase/firestore'
import { db } from './firebase'
import { ensure } from './core'
import { getClientPackageById } from './packages'
import { asBranch } from '../utils/branches'
import { formatDateShort, toNumber, todayISO } from '../utils/formatters'
import { dueOf, isPriced } from '../utils/pricing'
import { roundMoney } from '../utils/validators'
import type { Branch, ClientPackage, Payment, PaymentMethod, Reservation } from '../types'

export interface ReceiptData {
  /** Short enough to read out over the phone. */
  number: string
  /** `statement` = nothing was paid: a session off a package, or left owing. */
  kind: 'payment' | 'refund' | 'statement'
  branch: Branch
  clientName: string
  date: string
  item: string
  amount: number
  method: PaymentMethod | null
  /** Null while the booking isn't priced yet. */
  total: number | null
  remaining: number | null
  receivedBy: string
  note: string
}

/**
 * What to print. `last` is the payment that just moved a booking or a package;
 * `statement` describes it without claiming any money changed hands.
 */
export type ReceiptSource =
  | { paymentId: string }
  | { reservationId: string; show: 'last' | 'statement' }
  | { packageId: string; show: 'last' | 'statement' }

export const receiptNumber = (id: string): string => id.slice(0, 8).toUpperCase()

async function readReservation(id: string): Promise<Reservation | null> {
  const snap = await getDoc(doc(db, 'reservations', id))
  return snap.exists() ? ({ id: snap.id, ...snap.data() } as Reservation) : null
}

async function readPayment(id: string): Promise<Payment> {
  const snap = await getDoc(doc(db, 'payments', id))
  ensure(snap.exists(), 'الدفعة دي مش موجودة')
  const p = { id: snap.id, ...snap.data() } as Payment
  ensure(!p.deleted_at, 'الدفعة دي اتمسحت — مالهاش إيصال')
  return p
}

function forReservation(r: Reservation) {
  return {
    branch: asBranch(r.branch),
    clientName: r.client_name ?? '',
    item: `${r.service_name || 'جلسة'} — ${formatDateShort(r.date)}${r.package_name ? ` (من باكدچ «${r.package_name}»)` : ''}`,
    total: isPriced(r) ? toNumber(r.price_at_booking) : null,
    remaining: isPriced(r) ? dueOf(r) : null,
  }
}

function forPackage(p: ClientPackage) {
  return {
    branch: asBranch(p.branch),
    clientName: p.client_name,
    item: `باكدچ «${p.name}» — ${p.sessions_total} جلسات`,
    total: p.price,
    remaining: Math.max(0, roundMoney(p.price - p.paid_amount)),
  }
}

function withPayment(p: Payment, about: ReturnType<typeof forReservation> | null): ReceiptData {
  return {
    item: 'تحصيل',
    total: null,
    remaining: null,
    ...about,
    number: receiptNumber(p.id),
    kind: p.kind === 'refund' ? 'refund' : 'payment',
    branch: asBranch(p.branch),
    clientName: p.client_name || about?.clientName || '',
    date: p.date,
    amount: toNumber(p.amount),
    method: p.method ?? null,
    receivedBy: p.staff_name ?? '',
    note: p.note ?? '',
  }
}

export async function loadReceipt(source: ReceiptSource): Promise<ReceiptData> {
  if ('paymentId' in source) {
    const p = await readPayment(source.paymentId)
    if (p.package_id) {
      const pkg = await getClientPackageById(p.package_id)
      return withPayment(p, pkg && forPackage(pkg))
    }
    const r = p.reservation_id ? await readReservation(p.reservation_id) : null
    return withPayment(p, r && forReservation(r))
  }

  if ('packageId' in source) {
    const pkg = await getClientPackageById(source.packageId)
    ensure(pkg, 'الباكدچ دي مش موجودة')
    if (source.show === 'last' && pkg.last_payment_id) {
      return withPayment(await readPayment(pkg.last_payment_id), forPackage(pkg))
    }
    return {
      ...forPackage(pkg), number: receiptNumber(pkg.id), kind: 'statement', date: pkg.sold_at,
      amount: 0, method: null, receivedBy: pkg.sold_by_name ?? '', note: '',
    }
  }

  const r = await readReservation(source.reservationId)
  ensure(r, 'الحجز ده مش موجود')
  if (source.show === 'last' && r.last_payment_id) {
    return withPayment(await readPayment(r.last_payment_id), forReservation(r))
  }
  return {
    ...forReservation(r), number: receiptNumber(r.id), kind: 'statement', date: r.date || todayISO(),
    amount: 0, method: null, receivedBy: r.performed_by_name ?? '', note: '',
  }
}
