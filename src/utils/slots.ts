import type { Reservation } from '../types'
import { todayISO } from './formatters'

/**
 * The clinic runs 09:00 → 21:00 and takes two clients per hour, so the working
 * day is a fixed list of hourly slots. A session starting at 20:00 is the last
 * one — it ends exactly at closing.
 */
export const CLINIC_OPEN_HOUR = 9
export const CLINIC_CLOSE_HOUR = 21
export const SLOT_MINUTES = 60
/** How many clients an hour takes, in each room, however long their sessions run. */
export const CLIENTS_PER_HOUR = 2
/**
 * What one client takes out of an hour. The day's load has always been kept in
 * minutes of 60, by the site and by the rules, so a place is written as its share.
 */
export const PLACE_MINUTES = SLOT_MINUTES / CLIENTS_PER_HOUR
/** The longest session that can be booked. The rules allow a visitor the same three hours. */
export const MAX_SESSION_MINUTES = 180

export const CLINIC_SLOTS: string[] = buildSlots()

function buildSlots(): string[] {
  const out: string[] = []
  for (let m = CLINIC_OPEN_HOUR * 60; m + SLOT_MINUTES <= CLINIC_CLOSE_HOUR * 60; m += SLOT_MINUTES) {
    out.push(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`)
  }
  return out
}

/** A cancelled booking, or one she never showed up to, gives its hour back. */
export function holdsSlot(r: Pick<Reservation, 'status'>): boolean {
  return r.status !== 'cancelled' && r.status !== 'no_show'
}

/**
 * Which slot a stored time falls into. Bookings taken before the clinic moved
 * to fixed hours (and website requests) can hold any time, e.g. '14:30' — that
 * client is still in the chair at 14:00, so the whole hour is spoken for.
 */
export function slotOf(time?: string | null): string {
  if (!time) return ''
  const [h, m] = time.split(':')
  const hour = Number(h)
  if (!Number.isFinite(hour)) return ''
  const minutes = hour * 60 + (Number(m) || 0)
  const floored = Math.floor((minutes - CLINIC_OPEN_HOUR * 60) / SLOT_MINUTES) * SLOT_MINUTES + CLINIC_OPEN_HOUR * 60
  const start = Math.max(floored, CLINIC_OPEN_HOUR * 60)
  return `${String(Math.floor(start / 60)).padStart(2, '0')}:${String(start % 60).padStart(2, '0')}`
}

/**
 * How long a booking holds its hour for. A booking taken before sessions had a
 * length carries none of its own; `fallback` is then what its service says
 * today, and only a booking whose service can't be found at all falls back to
 * holding the whole hour.
 */
export function minutesOf(
  r: Pick<Reservation, 'duration_minutes'>,
  fallback = SLOT_MINUTES
): number {
  const n = Number(r.duration_minutes)
  if (Number.isFinite(n) && n > 0) return Math.min(n, MAX_SESSION_MINUTES)
  return Math.min(Math.max(1, fallback), MAX_SESSION_MINUTES)
}

/**
 * The hours a session starting at `slot` holds: one place in each hour it
 * reaches into, so an hour and a half is one of the two clients in both.
 */
export function hoursHeld(slot: string, minutes: number): { slot: string; minutes: number }[] {
  if (minutes <= SLOT_MINUTES) return [{ slot, minutes: PLACE_MINUTES }]
  const first = Number(slot.slice(0, 2))
  return Array.from({ length: Math.ceil(minutes / SLOT_MINUTES) }, (_, i) => ({
    slot: `${String(first + i).padStart(2, '0')}:00`, minutes: PLACE_MINUTES,
  }))
}

/**
 * What is already taken of each hour of `date`: `PLACE_MINUTES` for every client
 * in it. At 60 it is full.
 *
 * `reservations` must already be narrowed to a single line — pass it through
 * `reservationsOfBranch` first. The laser room and the كشف room run side by
 * side, so an hour full in one is untouched in the other; counting both
 * together would turn two free rooms into none.
 *
 * `minutesFor` supplies the length for a booking that never stored one — pass
 * it wherever the services are on hand, so an old long booking holds every hour
 * its service runs into.
 */
export function slotUsage(
  reservations: Reservation[],
  date: string,
  exceptId?: string | null,
  minutesFor?: (r: Reservation) => number
): Map<string, number> {
  const used = new Map<string, number>()
  if (!date) return used
  for (const r of reservations) {
    if (r.date !== date) continue
    if (!holdsSlot(r)) continue
    if (exceptId && r.id === exceptId) continue
    const slot = slotOf(r.time)
    if (!slot) continue
    for (const h of hoursHeld(slot, minutesOf(r, minutesFor?.(r)))) {
      used.set(h.slot, (used.get(h.slot) ?? 0) + h.minutes)
    }
  }
  return used
}

/** Whether `minutes` more still fit in an hour that's `used` deep. */
export function fitsInSlot(used: number, minutes: number): boolean {
  return used + Math.max(0, minutes) <= SLOT_MINUTES
}

/** Whether a session starting at `slot` has room in every hour it needs, before closing. */
export function fitsAt(usedIn: (slot: string) => number | undefined, slot: string, minutes: number): boolean {
  const hours = hoursHeld(slot, minutes)
  return hours.every(h => fitsInSlot(usedIn(h.slot) ?? 0, h.minutes)) &&
    (hours.length === 1 || CLINIC_SLOTS.includes(hours[hours.length - 1].slot))
}

/** How many more clients an hour can take. */
export function freePlaces(used: number): number {
  return Math.max(0, Math.floor((SLOT_MINUTES - used) / PLACE_MINUTES))
}

/**
 * Who's in each hour on `date`, for the desk's own view. A cancelled booking
 * frees its slot; `exceptId` keeps a booking from colliding with itself while
 * being edited. Like `slotUsage`, this expects one line's bookings only.
 */
export function takenSlots(
  reservations: Reservation[],
  date: string,
  exceptId?: string | null,
  minutesFor?: (r: Reservation) => number
): Map<string, Reservation[]> {
  const map = new Map<string, Reservation[]>()
  if (!date) return map
  for (const r of reservations) {
    if (r.date !== date) continue
    if (!holdsSlot(r)) continue
    if (exceptId && r.id === exceptId) continue
    const slot = slotOf(r.time)
    if (!slot) continue
    for (const h of hoursHeld(slot, minutesOf(r, minutesFor?.(r)))) {
      const list = map.get(h.slot)
      if (list) list.push(r)
      else map.set(h.slot, [r])
    }
  }
  return map
}

/**
 * True once a slot on *today* has already started. Earlier dates stay open on
 * purpose — the desk still needs to log a session that already happened.
 */
export function isSlotPast(date: string, slot: string): boolean {
  if (date !== todayISO()) return false
  return slot < new Date().toTimeString().slice(0, 5)
}
