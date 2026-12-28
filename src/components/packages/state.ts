import { toISODate, todayISO } from '../../utils/formatters'
import { isExpired, sessionsLeft } from '../../utils/packages'
import { roundMoney } from '../../utils/validators'
import type { ClientPackage } from '../../types'

/** What the desk needs to know about a package, which is more than its stored status. */
export type PackageState = 'active' | 'expiring' | 'expired' | 'finished' | 'cancelled'

export const EXPIRING_DAYS = 14

export const STATE_LABEL: Record<PackageState, { label: string; bg: string; color: string }> = {
  active: { label: 'شغالة', bg: '#D1FAE5', color: '#065F46' },
  expiring: { label: 'قربت تخلص مدتها', bg: '#FEF3C7', color: '#92400E' },
  expired: { label: 'انتهت مدتها', bg: '#FEE2E2', color: '#991B1B' },
  finished: { label: 'جلساتها خلصت', bg: '#DBEAFE', color: '#1E40AF' },
  cancelled: { label: 'ملغية', bg: '#F3F4F6', color: '#6B7280' },
}

export function packageState(
  p: Pick<ClientPackage, 'status' | 'sessions_total' | 'sessions_used' | 'expires_at'>,
  today = todayISO()
): PackageState {
  if (p.status === 'cancelled') return 'cancelled'
  if (sessionsLeft(p) <= 0) return 'finished'
  if (isExpired(p, today)) return 'expired'
  if (!p.expires_at) return 'active'
  const [y, m, d] = today.split('-').map(Number)
  return p.expires_at <= toISODate(new Date(y, m - 1, d + EXPIRING_DAYS)) ? 'expiring' : 'active'
}

/** A cancelled package owes nothing: its price settled at what was kept. */
export const packageDue = (p: Pick<ClientPackage, 'status' | 'price' | 'paid_amount'>): number =>
  p.status === 'cancelled' ? 0 : Math.max(0, roundMoney(p.price - p.paid_amount))

/** What's left of her money once the sessions she had are paid for. */
export function unusedValue(
  p: Pick<ClientPackage, 'price' | 'paid_amount' | 'sessions_total' | 'sessions_used'>
): number {
  const spent = (p.price / p.sessions_total) * p.sessions_used
  return Math.max(0, roundMoney(p.paid_amount - spent))
}
