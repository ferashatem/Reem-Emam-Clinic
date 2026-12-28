import { CLINIC_SLOTS } from '../../utils/slots'
import { isISODate } from '../../utils/validators'
import type { Branch } from '../../types'

/** What the booking form opens with when another screen sends her there. */
export interface BookingPrefill {
  clientId: string
  date: string
  time: string
  branch: Branch | null
  /** A caller with no file yet. Travels in router state, never in the address. */
  name: string
  phone: string
}

export function bookingLink(
  base: string,
  p: { clientId?: string; date?: string; time?: string; branch?: Branch } = {}
): string {
  const q = new URLSearchParams({ new: '1' })
  if (p.clientId) q.set('client', p.clientId)
  if (p.date) q.set('date', p.date)
  if (p.time) q.set('time', p.time)
  if (p.branch) q.set('branch', p.branch)
  return `${base}/reservations?${q}`
}

/** Null when the address doesn't ask for the form. Bad values are dropped, not trusted. */
export function readBookingLink(params: URLSearchParams, state?: unknown): BookingPrefill | null {
  if (params.get('new') !== '1') return null
  const date = params.get('date') ?? ''
  const time = params.get('time') ?? ''
  const branch = params.get('branch')
  const visitor = (state ?? {}) as { visitorName?: unknown; visitorPhone?: unknown }
  return {
    clientId: (params.get('client') ?? '').slice(0, 128),
    date: isISODate(date) ? date : '',
    time: CLINIC_SLOTS.includes(time) ? time : '',
    branch: branch === 'laser' || branch === 'consult' ? branch : null,
    name: typeof visitor.visitorName === 'string' ? visitor.visitorName.slice(0, 80) : '',
    phone: typeof visitor.visitorPhone === 'string' ? visitor.visitorPhone.slice(0, 20) : '',
  }
}
