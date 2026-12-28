import { describe, expect, it } from 'vitest'
import {
  attendance, averageTicket, byHour, byPerformer, byWeekday, defaultBucket, discountsGiven,
  newVsReturning, outstandingDebt, packagesSold, presetRange, rangeError, ratio,
  revenueByMethod, revenueSeries, sessionValue, topServices, weekStart,
} from '../../src/utils/analytics'
import type { ClientPackage, Payment, Reservation } from '../../src/types'

const pay = (date: string, amount: number, extra: Partial<Payment> = {}): Payment => ({
  id: date + amount, client_id: 'c', amount, method: 'cash', date, month: date.slice(0, 7), ...extra,
})
const book = (extra: Partial<Reservation> = {}): Reservation => ({
  id: 'r', client_id: 'c', service_id: 's', service_name: 'ليزر', price_at_booking: 500,
  date: '2026-03-07', time: '10:00', status: 'completed', ...extra,
})
const pkg = (extra: Partial<ClientPackage> = {}): ClientPackage => ({
  id: 'p', client_id: 'c', client_name: 'سارة', template_id: 't', name: 'باكدچ', branch: 'laser',
  service_ids: ['s'], sessions_total: 6, sessions_used: 1, price: 3000, paid_amount: 1000,
  payment_status: 'partial', sold_at: '2026-03-01', expires_at: null, status: 'active', ...extra,
})
const none = new Map<string, ClientPackage>()

describe('ranges', () => {
  it('presets', () => {
    expect(presetRange('this_month', '2026-03-10')).toEqual({ from: '2026-03-01', to: '2026-03-10' })
    expect(presetRange('last_month', '2026-03-31')).toEqual({ from: '2026-02-01', to: '2026-02-28' })
    expect(presetRange('last_month', '2026-01-15')).toEqual({ from: '2025-12-01', to: '2025-12-31' })
    expect(presetRange('three_months', '2026-01-15')).toEqual({ from: '2025-11-01', to: '2026-01-15' })
    expect(presetRange('this_year', '2024-12-31')).toEqual({ from: '2024-01-01', to: '2024-12-31' })
    expect(rangeError(presetRange('this_year', '2024-12-31'), '2024-12-31')).toBeNull()
  })
  it('refuses backwards, future, missing, impossible and over-long ones', () => {
    const t = '2026-06-01'
    expect(rangeError({ from: '2026-05-02', to: '2026-05-01' }, t)).toMatch(/بعد/)
    expect(rangeError({ from: '2026-05-01', to: '2026-06-02' }, t)).toMatch(/مجاش/)
    expect(rangeError({ from: '', to: t }, t)).toBeTruthy()
    expect(rangeError({ from: '2026-02-31', to: t }, t)).toBeTruthy()
    expect(rangeError({ from: '2025-05-30', to: t }, t)).toMatch(/سنة/)
    expect(rangeError({ from: t, to: t }, t)).toBeNull()
  })
  it('picks a readable grain', () => {
    expect(defaultBucket({ from: '2026-03-01', to: '2026-03-31' })).toBe('day')
    expect(defaultBucket({ from: '2026-01-01', to: '2026-03-31' })).toBe('week')
    expect(defaultBucket({ from: '2026-01-01', to: '2026-12-31' })).toBe('month')
  })
})

describe('money', () => {
  const range = { from: '2026-03-06', to: '2026-03-08' }
  it('nets refunds, keeps empty days, ignores what is outside', () => {
    const s = revenueSeries([
      pay('2026-03-06', 500), pay('2026-03-08', 200, { kind: 'refund' }), pay('2026-03-09', 999), pay('2026-03-05', 999),
    ], range, 'day')
    expect(s.map(p => p.value)).toEqual([500, 0, -200])
  })
  it('weeks open on Saturday', () => {
    expect(weekStart('2026-03-07')).toBe('2026-03-07') // a Saturday
    expect(weekStart('2026-03-06')).toBe('2026-02-28')
    const s = revenueSeries([pay('2026-03-06', 1), pay('2026-03-07', 2), pay('2026-03-08', 3)], range, 'week')
    expect(s.map(p => [p.key, p.value])).toEqual([['2026-02-28', 1], ['2026-03-07', 5]])
  })
  it('every grain adds up to the same total', () => {
    const rows = [pay('2026-01-31', 0.1), pay('2026-02-01', 0.2), pay('2026-03-15', 700), pay('2026-03-16', 50, { kind: 'refund' })]
    for (const b of ['day', 'week', 'month'] as const) {
      const total = revenueSeries(rows, { from: '2026-01-01', to: '2026-03-31' }, b).reduce((t, p) => t + p.value, 0)
      expect(total).toBeCloseTo(650.3)
    }
  })
  it('takes a refund off the method it went back by', () => {
    const m = revenueByMethod([pay('2026-03-06', 500, { method: 'card' }), pay('2026-03-06', 100, { kind: 'refund' })])
    expect(Object.fromEntries(m.map(x => [x.method, x.value]))).toEqual({ cash: -100, instapay: 0, wallet: 0, card: 500 })
  })
})

describe('sessions', () => {
  it('nothing to divide by is "no data", not zero', () => {
    expect(ratio(0, 0)).toBeNull()
    expect(attendance([])).toMatchObject({ noShowRate: null, cancelRate: null })
    expect(averageTicket([])).toBeNull()
    expect(averageTicket([book({ package_id: 'p', price_at_booking: 0 })])).toBeNull()
  })
  it('rates leave out bookings still to come', () => {
    const rows = [book(), book(), book(), book({ status: 'no_show' }), book({ status: 'cancelled' }), book({ status: 'confirmed' }), book({ status: 'pending' })]
    expect(attendance(rows)).toEqual({ done: 3, noShow: 1, cancelled: 1, noShowRate: 0.25, cancelRate: 0.2 })
  })
  it('the average leaves package sessions out and counts free ones', () => {
    const free = book({ price_at_booking: 0, priced_at: { seconds: 1 } as Reservation['priced_at'] })
    expect(averageTicket([book(), free, book({ package_id: 'p', price_at_booking: 0 })])).toBe(250)
  })
  it('a package session is worth its share', () => {
    const s = book({ package_id: 'p', price_at_booking: 0 })
    expect(sessionValue(s, new Map([['p', pkg()]]))).toBe(500)
    expect(sessionValue(s, new Map([['p', pkg({ status: 'cancelled', price: 400, sessions_used: 2 })]]))).toBe(200)
    expect(sessionValue(s, new Map([['p', pkg({ status: 'cancelled', price: 400, sessions_used: 0 })]]))).toBe(0)
    expect(sessionValue(s, none)).toBe(0)
  })
  it('ranks services and performers on finished sessions only', () => {
    const rows = [
      book({ performed_by: 'u1', performed_by_name: 'ريم' }), book({ performed_by: 'u1', performed_by_name: 'د. ريم' }),
      book({ performed_by: 'u2', performed_by_name: 'رانيا', service_id: 'x', service_name: 'كشف', price_at_booking: 9000 }),
      book({ status: 'no_show', performed_by: 'u2' }), book({ performed_by: null }),
    ]
    expect(byPerformer(rows, none).map(t => [t.key, t.count, t.value])).toEqual([['u1', 2, 1000], ['u2', 1, 9000], ['', 1, 500]])
    expect(topServices(rows, none).map(t => [t.label, t.count])).toEqual([['ليزر', 3], ['كشف', 1]])
  })
  it('busy times count the schedule, not the no-shows', () => {
    const rows = [book(), book({ time: '10:30', status: 'confirmed' }), book({ time: '09:00' }), book({ status: 'cancelled' }), book({ status: 'pending' })]
    expect(byHour(rows)).toEqual([{ hour: '09:00', count: 1 }, { hour: '10:00', count: 2 }])
    expect(byWeekday(rows).map(d => d.count)).toEqual([3, 0, 0, 0, 0, 0, 0])
    expect(byWeekday(rows)[0].day).toBe('السبت')
  })
  it('counts each client once', () => {
    const rows = [book({ client_id: 'a' }), book({ client_id: 'a' }), book({ client_id: 'b' }), book({ client_id: 'z', status: 'cancelled' })]
    expect(newVsReturning(rows, new Set(['a', 'z']))).toEqual({ total: 2, fresh: 1, returning: 1 })
  })
  it('discounts on sessions that were closed', () => {
    expect(discountsGiven([book({ discount: 50 }), book({ discount: 0 }), book({ discount: 70, status: 'cancelled' })])).toEqual({ count: 1, value: 50 })
  })
})

describe('packages and debt', () => {
  it('a cancelled package is neither a sale nor a debt', () => {
    expect(packagesSold([pkg(), pkg({ status: 'cancelled' })])).toEqual({ count: 1, value: 3000, cancelled: 1 })
    expect(outstandingDebt(
      [book({ paid_amount: 200 }), book({ status: 'cancelled' }), book({ status: 'no_show' }), book({ price_at_booking: 0, status: 'confirmed' })],
      [pkg(), pkg({ status: 'cancelled' })]
    )).toEqual({ count: 2, fromSessions: 300, fromPackages: 2000, total: 2300 })
  })
})
