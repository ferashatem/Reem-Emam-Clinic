import { todayISO } from './formatters'
import type { ClientPackage, Service } from '../types'

export const sessionsLeft = (p: Pick<ClientPackage, 'sessions_total' | 'sessions_used'>): number =>
  Math.max(0, p.sessions_total - p.sessions_used)

/** `expires_at` is the last day it still works. */
export const isExpired = (p: Pick<ClientPackage, 'expires_at'>, on = todayISO()): boolean =>
  !!p.expires_at && p.expires_at < on

/** A package covers a main service and every type booked under it. */
export function coversService(
  p: Pick<ClientPackage, 'service_ids'>, serviceId: string, services: Service[]
): boolean {
  if (p.service_ids.includes(serviceId)) return true
  const parent = services.find(s => s.id === serviceId)?.parent_id
  return !!parent && p.service_ids.includes(parent)
}

/** Null when a session on `date` can be taken out of it; otherwise why not. */
export function packageBlocker(
  p: ClientPackage, serviceId: string, services: Service[], date = todayISO()
): string | null {
  if (p.status === 'cancelled') return 'الباكدچ ملغية'
  if (sessionsLeft(p) <= 0) return 'الباكدچ جلساتها خلصت'
  if (isExpired(p, date)) return 'الباكدچ انتهت صلاحيتها'
  if (!coversService(p, serviceId, services)) return 'الباكدچ دي مش بتغطي الخدمة دي'
  return null
}
