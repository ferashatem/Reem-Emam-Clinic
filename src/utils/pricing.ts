import { formatMoney, isPastSlot, toNumber } from './formatters'
import type { Payment, PaymentStatus, Reservation, Service } from '../types'
import { roundMoney } from './validators'

/**
 * A booking is priced only after its session is closed — that's the moment the
 * figure is actually agreed. Bookings created before `priced_at` existed carry
 * a total instead, so a positive price still counts as priced.
 */
export function isPriced(r: Pick<Reservation, 'priced_at' | 'price_at_booking'>): boolean {
  return r.priced_at != null || toNumber(r.price_at_booking) > 0
}

/** What the client still owes. Meaningless before pricing, so it reads 0. */
export function dueOf(r: Pick<Reservation, 'priced_at' | 'price_at_booking' | 'paid_amount'>): number {
  if (!isPriced(r)) return 0
  return Math.max(0, roundMoney(toNumber(r.price_at_booking) - toNumber(r.paid_amount)))
}

/** What a session of this service is listed at. */
export function priceOf(service?: Service | null): number {
  return Math.max(0, toNumber(service?.price))
}

/**
 * What to put in a price cell. An empty price means two very different things:
 * a session that hasn't happened yet is *supposed* to have no total, while one
 * that's over and still unpriced is a job someone has to finish. Saying
 * "لسه متسعّرتش" for both makes the normal case look like a problem.
 */
export function priceLabel(
  r: Reservation,
  service?: Service | null
): { text: string; pending: boolean } {
  if (isPriced(r)) return { text: formatMoney(r.price_at_booking), pending: false }

  const over = r.status === 'completed' || isPastSlot(r.date, r.time)
  if (over) return { text: 'لسه متسعّرتش', pending: true }

  // Still to come. Every session now has one listed price, so quoting it here
  // is useful — but it stays marked pending: what the client is actually
  // charged is only settled when the session is closed.
  const listed = priceOf(service)
  return listed > 0
    ? { text: `سعر الجلسة ${formatMoney(listed)}`, pending: true }
    : { text: 'السعر بيتحدد بعد الجلسة', pending: true }
}

/** Money in is positive, a refund is negative. The only way to total payments. */
export function signedAmount(p: Pick<Payment, 'kind' | 'amount'>): number {
  const amount = toNumber(p.amount)
  return p.kind === 'refund' ? -amount : amount
}

export function sumPayments(payments: Pick<Payment, 'kind' | 'amount'>[]): number {
  return roundMoney(payments.reduce((s, p) => s + signedAmount(p), 0))
}

/**
 * `priced` matters at both ends: a deposit on a session nobody has priced yet
 * is not "paid", and a session that came to zero (free, or out of a package)
 * is not "unpaid".
 */
export function paymentStatusFor(paid: number, total: number, priced = true): PaymentStatus {
  if (!priced) return paid > 0 ? 'partial' : 'unpaid'
  if (paid >= total) return 'paid'
  return paid > 0 ? 'partial' : 'unpaid'
}

export const PAYMENT_METHODS = [
  { value: 'cash', label: 'كاش 💵' },
  { value: 'instapay', label: 'إنستا باي 📲' },
  { value: 'wallet', label: 'محفظة 📱' },
  { value: 'card', label: 'فيزا 💳' },
] as const

export const methodLabel = (m?: string): string =>
  PAYMENT_METHODS.find(x => x.value === m)?.label ?? m ?? '—'
