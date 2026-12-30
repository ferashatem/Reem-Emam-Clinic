import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bookingLink, readBookingLink } from '../../src/components/desk/bookingLink'
import { bookingWarnings, checkBookingForm, lastBookedService, offeredServices, visitsAhead } from '../../src/components/desk/bookingRules'
import { helpFor } from '../../src/components/layout/help'
import type { BookingValues } from '../../src/components/desk/bookingRules'
import {
  maxPublicDate, publicDateProblem, publicNameProblem, publicPhoneProblem,
} from '../../src/components/desk/publicBooking'
import {
  addDaysISO, missedWithoutReturn, nextBookings, remindersFor, reviewCandidates, splitDue, wasReminded,
} from '../../src/utils/deskQueues'
import type { DeskReservation } from '../../src/utils/deskQueues'
import {
  DEFAULT_REVIEW_LINK, asMessageClinic, buildAfterCareMessage, buildConfirmationMessage, buildNoShowMessage,
  buildRecallMessage, buildReminderMessage, buildReviewMessage, buildWhatsAppLink,
} from '../../src/utils/whatsapp'
import { fitsAt, hoursHeld, slotUsage } from '../../src/utils/slots'
import type { FollowUp, Service } from '../../src/types'

const TODAY = '2026-08-12'
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 7, 12, 13, 30)) })
afterEach(() => { vi.useRealTimers() })

const stamp = { seconds: 1 } as never
const row = (id: string, over: Partial<DeskReservation> = {}): DeskReservation => ({
  id, client_id: 'sara', client_name: 'سارة', client_phone: '+201012345678', service_id: 's',
  price_at_booking: 0, date: TODAY, time: '10:00', status: 'confirmed', ...over,
})

describe('sessions longer than an hour', () => {
  const usage = (...rows: DeskReservation[]) => {
    const used = slotUsage(rows, TODAY)
    return (slot: string) => used.get(slot)
  }

  it('hold one place in every hour they reach into', () => {
    expect(hoursHeld('10:00', 15)).toEqual([{ slot: '10:00', minutes: 30 }])
    expect(hoursHeld('10:00', 60)).toEqual([{ slot: '10:00', minutes: 30 }])
    expect(hoursHeld('09:00', 90).map(h => h.slot)).toEqual(['09:00', '10:00'])
    expect(hoursHeld('10:00', 180).map(h => h.minutes)).toEqual([30, 30, 30])
    expect([...slotUsage([row('a', { duration_minutes: 90 })], TODAY)]).toEqual([['10:00', 30], ['11:00', 30]])
  })

  it('need every one of those hours free, and an end before closing', () => {
    const one = row('a', { time: '11:00', duration_minutes: 60 })
    expect(fitsAt(usage(one), '10:00', 90)).toBe(true)
    expect(fitsAt(usage(one), '11:00', 60)).toBe(true)
    const busy = usage(one, row('b', { time: '11:00', duration_minutes: 15 }))
    expect(fitsAt(busy, '10:00', 60)).toBe(true)
    expect(fitsAt(busy, '10:00', 90)).toBe(false)
    expect(fitsAt(busy, '11:00', 15)).toBe(false)
    expect(fitsAt(busy, '12:00', 90)).toBe(true)
    expect(fitsAt(usage(), '19:00', 120)).toBe(true)
    expect(fitsAt(usage(), '20:00', 60)).toBe(true)
    expect(fitsAt(usage(), '20:00', 90)).toBe(false)
  })
})

describe('whatsapp', () => {
  it('opens only a number that can be real', () => {
    for (const phone of ['01012345678', '+201012345678', '٠١٠١٢٣٤٥٦٧٨', '010 1234-5678', '00201012345678']) {
      expect(buildWhatsAppLink(phone, '')).toBe('https://wa.me/201012345678')
    }
    for (const phone of ['', '123', 'sara', '0221234567', null, undefined]) {
      expect(buildWhatsAppLink(phone, 'x')).toBe('')
    }
    expect(buildWhatsAppLink('01012345678', 'أهلاً & بيكِ?')).toBe(
      `https://wa.me/201012345678?text=${encodeURIComponent('أهلاً & بيكِ?')}`)
  })

  it('never writes undefined, or a price, to a patient', () => {
    const visit = { clientName: '', date: TODAY, time: '14:00' }
    const all = [
      buildConfirmationMessage(visit), buildReminderMessage(visit), buildRecallMessage({ clientName: ' ' }),
      buildNoShowMessage({ clientName: '' }), buildReviewMessage(), buildAfterCareMessage({ clientName: '' }),
    ]
    for (const text of all) {
      expect(text).not.toMatch(/undefined|null|جنيه|NaN/)
      expect(text).toContain('ريم غلو هاوس')
    }
    expect(all[0]).toContain('2:00 م')
  })

  it('takes the clinic details from settings, and falls back on a bad review link', () => {
    const clinic = asMessageClinic({ name: ' عيادة ', address: 'التجمع', phone: 5, review_link: 'https://g.page/r/x' })
    expect(clinic).toEqual({ name: 'عيادة', address: 'التجمع', phone: undefined, review_link: 'https://g.page/r/x' })
    expect(buildReviewMessage({ clinic })).toContain('https://g.page/r/x')
    expect(buildConfirmationMessage({ clientName: 'سارة', date: TODAY, time: '10:00', clinic })).toContain('📍 التجمع')
    expect(buildReviewMessage({ clinic: { review_link: 'javascript:alert(1)' } })).toContain(DEFAULT_REVIEW_LINK)
    expect(asMessageClinic(null).name).toBeUndefined()
  })
})

describe('the queues', () => {
  it('counts days across a month end', () => {
    expect(addDaysISO('2026-08-31', 1)).toBe('2026-09-01')
    expect(addDaysISO('2026-03-01', -1)).toBe('2026-02-28')
  })

  it('reminds who is still expected, in order', () => {
    const rows = [row('b', { time: '12:00' }), row('a', { status: 'pending' }), row('c', { status: 'cancelled' }), row('d', { date: '2026-08-13' })]
    expect(remindersFor(rows, TODAY).map(r => r.id)).toEqual(['a', 'b'])
  })

  it('asks for a new reminder once the booking moves', () => {
    const r = row('a', { reminded_at: stamp, reminded_for: `${TODAY} 10:00` })
    expect(wasReminded(r)).toBe(true)
    expect(wasReminded({ ...r, time: '11:00' })).toBe(false)
  })

  it('lists a no-show once, until she books again or is followed up', () => {
    const miss = row('m', { status: 'no_show', date: '2026-08-05' })
    const older = row('o', { status: 'no_show', date: '2026-08-01' })
    const list = (rows: DeskReservation[], followed: string[] = []) =>
      missedWithoutReturn(rows, new Set(followed), '2026-07-13').map(r => r.id)
    expect(list([older, miss])).toEqual(['m'])
    expect(list([older, miss], ['m'])).toEqual([])
    expect(list([miss, row('later', { date: '2026-08-20' })])).toEqual([])
    expect(list([miss, row('before', { date: '2026-08-02', status: 'completed' })])).toEqual(['m'])
    expect(list([miss, row('dead', { date: '2026-08-20', status: 'cancelled' })])).toEqual(['m'])
    expect(list([miss, row('other', { date: '2026-08-20', client_id: 'mona' })])).toEqual(['m'])
    expect(list([row('old', { status: 'no_show', date: '2026-07-01' })])).toEqual([])
  })

  it("doesn't ask a regular for a review after every session", () => {
    const done = (id: string, date: string, over = {}) => row(id, { status: 'completed', date, ...over })
    const [first] = reviewCandidates([done('new', '2026-08-11'), done('old', '2026-07-20', { review_asked_at: stamp })], '2026-08-05')
    expect(first.id).toBe('new')
    expect(first.review_asked_at).toBe(stamp)
    expect(reviewCandidates([done('x', '2026-08-01'), row('y'), done('z', TODAY, { reviewed: true })], '2026-08-05')).toEqual([])
  })

  it('finds the next booking and splits what is due', () => {
    const next = nextBookings([row('b', { date: '2026-08-20' }), row('a', { date: '2026-08-15' }), row('p', { date: '2026-08-01' })], TODAY)
    expect(next.get('sara')?.id).toBe('a')
    const f = (id: string, due_date: string) => ({ id, due_date }) as FollowUp
    const { due, later } = splitDue([f('c', '2026-08-20'), f('b', '2026-08-19'), f('a', '2026-08-01')], '2026-08-19')
    expect(due.map(x => x.id)).toEqual(['a', 'b'])
    expect(later.map(x => x.id)).toEqual(['c'])
  })
})

describe('the deep link', () => {
  it('survives the round trip', () => {
    const url = new URL(bookingLink('/staff', { clientId: 'c 1', date: TODAY, time: '14:00', branch: 'consult' }), 'http://x')
    expect(url.pathname).toBe('/staff/reservations')
    expect(readBookingLink(url.searchParams)).toMatchObject({ clientId: 'c 1', date: TODAY, time: '14:00', branch: 'consult' })
  })

  it('drops what makes no sense', () => {
    expect(readBookingLink(new URLSearchParams('client=x'))).toBeNull()
    expect(readBookingLink(new URLSearchParams('new=1&date=2026-02-31&time=03:00&branch=spa'), { visitorName: 5 }))
      .toEqual({ clientId: '', date: '', time: '', branch: null, serviceId: '', name: '', phone: '' })
  })
})

describe('the booking form', () => {
  const values: BookingValues = {
    mode: 'picker', clientId: 'sara', name: '', phone: '', mainId: 'laser', optionId: '', date: TODAY, time: '15:00', notes: '',
  }
  const ctx = { needsOption: false, clientKnown: true, clientsLoading: false, slotFull: false }

  it('names every field that is wrong', () => {
    expect(checkBookingForm(values, ctx)).toEqual({})
    expect(Object.keys(checkBookingForm({ ...values, clientId: '', mainId: '', date: '', time: '' }, ctx)).sort())
      .toEqual(['clientId', 'date', 'mainId', 'time'])
    expect(Object.keys(checkBookingForm({ ...values, mode: 'new', phone: '123' }, ctx)).sort()).toEqual(['name', 'phone'])
    expect(checkBookingForm(values, { ...ctx, needsOption: true }).optionId).toBeTruthy()
    expect(checkBookingForm(values, { ...ctx, slotFull: true }).time).toBeTruthy()
    expect(checkBookingForm(values, { ...ctx, clientKnown: false }).clientId).toBeTruthy()
  })

  it('refuses a year typed wrong, but leaves an old booking where it is', () => {
    expect(checkBookingForm({ ...values, date: '2062-08-12' }, ctx).date).toBeTruthy()
    expect(checkBookingForm({ ...values, date: '2025-08-12' }, ctx).date).toBeTruthy()
    expect(checkBookingForm({ ...values, date: '2025-08-12' }, { ...ctx, keepDate: '2025-08-12' }).date).toBeUndefined()
  })

  it('warns about a day off, a past slot, and a second booking the same day', () => {
    const settings = { booking_enabled: true, closed_dates: [], closed_weekdays: [3] } // a Wednesday
    const warn = (over: Partial<BookingValues>, target: DeskReservation | null = null, rows: DeskReservation[] = []) =>
      bookingWarnings({ values: { ...values, ...over }, target, reservations: rows, settings })
    expect(warn({})).toEqual([expect.stringContaining('الأربع')])
    expect(warn({ date: '2026-08-13' })).toEqual([])
    expect(warn({ date: '2026-08-11' })).toEqual([expect.stringContaining('فات')])
    expect(warn({ time: '13:00' })).toHaveLength(2)
    const other = row('r', { date: '2026-08-13' })
    expect(warn({ date: '2026-08-13' }, null, [other])).toEqual([expect.stringContaining('حجز تاني')])
    expect(warn({ date: '2026-08-13', mode: 'new', clientId: '', phone: '01012345678' }, null, [other])).toHaveLength(1)
    expect(warn({ date: '2026-08-13' }, null, [{ ...other, status: 'no_show' }])).toEqual([])
    // Fixing a note on a booking that already sits there asks nothing.
    expect(warn({ time: '10:00' }, row('t'), [row('t'), row('u')])).toEqual([])
  })

  it('still offers the hidden service a booking already uses', () => {
    const all = [
      { id: 'laser', is_active: false }, { id: 'candela', parent_id: 'laser', is_active: false },
      { id: 'alex', parent_id: 'laser', is_active: false }, { id: 'consult', is_active: true },
    ] as Service[]
    expect(offeredServices(all).map(s => s.id)).toEqual(['consult'])
    expect(offeredServices(all, 'candela').map(s => s.id)).toEqual(['laser', 'candela', 'consult'])
  })
})

describe('the website form', () => {
  it('stops at six months, without rolling past a short month', () => {
    expect(maxPublicDate(new Date(2026, 7, 31))).toBe('2027-02-28')
    expect(maxPublicDate(new Date(2026, 0, 15))).toBe('2026-07-15')
  })

  it('says what is wrong with a day, a name and a phone', () => {
    const settings = { booking_enabled: true, closed_dates: ['2026-08-20'], closed_weekdays: [5] }
    expect(publicDateProblem('', settings)).toBe('missing')
    expect(publicDateProblem('2026-08-11', settings)).toBe('past')
    expect(publicDateProblem('2027-08-11', settings)).toBe('far')
    expect(publicDateProblem('2026-08-20', settings)).toBe('closed')
    expect(publicDateProblem('2026-08-14', settings)).toBe('closed')
    expect(publicDateProblem(TODAY, settings)).toBeNull()
    expect(publicDateProblem('2026-08-14', null)).toBeNull()
    expect([publicNameProblem(' س '), publicNameProblem('س'.repeat(81)), publicNameProblem('سارة')]).toEqual(['missing', 'long', null])
    expect([publicPhoneProblem(' '), publicPhoneProblem('12'), publicPhoneProblem('٠١٠١٢٣٤٥٦٧٨')]).toEqual(['missing', 'invalid', null])
  })
})

describe('help for the screen she is on', () => {
  it('tells the desk about her own client search, and shares the rest', () => {
    expect(helpFor('/staff/patients')?.steps[0]).toMatch(/اتصلت/)
    expect(helpFor('/staff/patients/abc')?.title).toBe('العميلات')
    expect(helpFor('/admin/patients')?.steps.join()).toMatch(/الموافقات/)
    expect(helpFor('/staff/cash')).toBe(helpFor('/admin/cash'))
    expect(helpFor('/staff/nowhere')).toBeNull()
  })
})

describe('what the form offers her from her history', () => {
  const service = (id: string, over = {}) => ({ id, name: id, is_active: true, branch: 'laser', parent_id: null, ...over }) as never
  const visit = (id: string, over = {}) =>
    ({ id, service_id: 'laser', status: 'completed', date: '2020-01-01', time: '10:00', ...over }) as never
  const services = [
    service('laser'), service('candela', { parent_id: 'laser' }), service('old', { is_active: false }),
    service('under-old', { parent_id: 'old' }), service('consult', { branch: 'consult' }),
  ]

  it('takes the newest visit that can still be booked', () => {
    const rows = [
      visit('1', { service_id: 'laser', status: 'cancelled' }), visit('2', { service_id: 'old' }),
      visit('3', { service_id: 'under-old' }), visit('4', { service_id: 'candela' }), visit('5'),
    ]
    expect(lastBookedService(rows, services, null)?.id).toBe('candela')
  })
  it('stays inside the line on screen', () => {
    expect(lastBookedService([visit('1', { service_id: 'consult' }), visit('2')], services, 'laser')?.id).toBe('laser')
    expect(lastBookedService([visit('1', { service_id: 'consult' })], services, 'laser')).toBeNull()
  })
  it('lists what is still ahead, soonest first', () => {
    const rows = [
      visit('late', { date: '2999-02-01', status: 'confirmed' }), visit('soon', { date: '2999-01-01', status: 'pending' }),
      visit('gone', { date: '2999-01-01', status: 'cancelled' }), visit('past', { status: 'confirmed' }),
    ]
    expect(visitsAhead(rows).map(r => r.id)).toEqual(['soon', 'late'])
    expect(visitsAhead(rows, 'soon').map(r => r.id)).toEqual(['late'])
  })
})
