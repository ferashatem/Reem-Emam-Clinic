import type { Reservation, ReservationStatus } from '../types'

/**
 * Where a booking may go from where it is. Closing (`completed`) and reopening
 * are not here on purpose: both move money or package sessions, so they only
 * happen through `closeSession` / `reopenSession`.
 */
const NEXT: Record<ReservationStatus, ReservationStatus[]> = {
  pending: ['confirmed', 'cancelled'],
  confirmed: ['cancelled', 'no_show'],
  no_show: ['confirmed', 'cancelled'],
  cancelled: ['confirmed'],
  completed: [],
}

export function canMoveTo(from: ReservationStatus, to: ReservationStatus): boolean {
  return from === to || (NEXT[from] ?? []).includes(to)
}

/** Still counts as a visit — not cancelled, and she did turn up (or still may). */
export function isLive(r: Pick<Reservation, 'status'>): boolean {
  return r.status !== 'cancelled' && r.status !== 'no_show'
}
