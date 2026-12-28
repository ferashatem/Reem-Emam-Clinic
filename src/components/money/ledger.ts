import { asBranch } from '../../utils/branches'
import { todayISO } from '../../utils/formatters'
import { PAYMENT_METHODS, isPriced, methodLabel, sumPayments } from '../../utils/pricing'
import type { Branch, Payment, Reservation, Role } from '../../types'

/**
 * Splits a sum equally so the shares add back up to it exactly. A thousand over
 * three is 333.34 + 333.33 + 333.33 — the odd piastres go to the first names,
 * and a loss is shared the same way.
 */
export function splitEvenly(total: number, names: string[]): { name: string; amount: number }[] {
  if (names.length === 0) return []
  const cents = Math.round(total * 100)
  const base = Math.trunc(cents / names.length)
  const extra = Math.abs(cents % names.length)
  const step = Math.sign(cents)
  return names.map((name, i) => ({ name, amount: (base + (i < extra ? step : 0)) / 100 }))
}

/** Net money per method — refunds come off the method they were paid out in. */
export function totalsByMethod(payments: Payment[]): { method: string; label: string; total: number }[] {
  const known = PAYMENT_METHODS.map(m => m.value as string)
  const used = new Set(payments.map(p => p.method ?? 'cash'))
  const methods = [...known, ...[...used].filter(m => !known.includes(m))]
  return methods
    .filter(m => used.has(m as Payment['method']))
    .map(method => ({
      method,
      label: methodLabel(method),
      total: sumPayments(payments.filter(p => (p.method ?? 'cash') === method)),
    }))
}

export const ofBranch = <T extends { branch?: Branch }>(rows: T[], branch: Branch | 'all'): T[] =>
  branch === 'all' ? rows : rows.filter(r => asBranch(r.branch) === branch)

/**
 * What can be done to a booking's money right now:
 * - `unconfirmed` — a website request with no patient file yet
 * - `off`         — cancelled or she never came
 * - `settled`     — closed and priced: collect, and for a partner, correct
 * - `locked`      — closed without a price, which only a partner may add
 * - `early`       — still to come: only a deposit makes sense
 * - `open`        — ready to be closed
 */
export type SessionStage = 'unconfirmed' | 'off' | 'settled' | 'locked' | 'early' | 'open'

export function stageOf(r: Reservation, role: Role | null, today = todayISO()): SessionStage {
  if (!r.client_id) return 'unconfirmed'
  if (r.status === 'cancelled' || r.status === 'no_show') return 'off'
  if (r.status === 'completed') {
    if (isPriced(r)) return 'settled'
    return role === 'staff' ? 'locked' : 'open'
  }
  return r.date > today ? 'early' : 'open'
}
