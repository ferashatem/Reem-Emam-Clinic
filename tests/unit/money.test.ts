import { describe, expect, it } from 'vitest'
import { splitEvenly, stageOf, totalsByMethod } from '../../src/components/money/ledger'
import { packageDue, packageState, unusedValue } from '../../src/components/packages/state'
import { cashDifference, expectedCash, systemCash } from '../../src/services/cash'
import { toCsv } from '../../src/utils/csv'
import type { Payment, Reservation } from '../../src/types'

const pay = (p: Partial<Payment>): Payment => ({
  id: 'p', client_id: 'c', amount: 100, method: 'cash', date: '2026-01-01', month: '2026-01', ...p,
})

describe('partner split', () => {
  it.each([[1000, 3], [0.01, 2], [-1000, 3], [99999.99, 7], [0, 2], [500, 1]])('%s over %s adds back up', (total, n) => {
    const shares = splitEvenly(total, Array.from({ length: n }, (_, i) => `p${i}`))
    const cents = shares.map(s => Math.round(s.amount * 100))
    expect(cents.reduce((a, b) => a + b, 0)).toBe(Math.round(total * 100))
    expect(Math.max(...cents) - Math.min(...cents)).toBeLessThanOrEqual(1)
  })
  it('has nobody to split between', () => expect(splitEvenly(100, [])).toEqual([]))
})

describe('totals', () => {
  it('takes a refund off the method it was paid out in', () => {
    const t = totalsByMethod([pay({ amount: 500 }), pay({ amount: 200, kind: 'refund' }), pay({ amount: 50, method: 'card' })])
    expect(t.map(m => [m.method, m.total])).toEqual([['cash', 300], ['card', 50]])
  })
  it('counts one branch, in cash, still standing', () => {
    expect(systemCash([
      pay({ amount: 500 }), pay({ amount: 120, kind: 'refund' }), pay({ amount: 70, method: 'card' }),
      pay({ amount: 90, branch: 'consult' }), pay({ amount: 40, deleted_at: {} as Payment['deleted_at'] }),
    ], 'laser')).toBe(380)
  })
})

describe('the drawer', () => {
  it('says over, short or right', () => {
    const day = { opening: 200, system: 1000, cashOut: 300 }
    expect(expectedCash(day)).toBe(900)
    expect(cashDifference({ ...day, counted: 900 })).toBe(0)
    expect(cashDifference({ ...day, counted: 850 })).toBe(-50)
    expect(cashDifference({ ...day, counted: 920.5 })).toBe(20.5)
  })
  it('does not drift by a fraction of a piastre', () => {
    expect(Object.is(cashDifference({ opening: 0.1, system: 0.2, cashOut: 0, counted: 0.3 }), 0)).toBe(true)
  })
})

describe('csv', () => {
  it('quotes commas, quotes and new lines', () => {
    expect(toCsv(['أ', 'ب'], [['x,y', 'قالت "تمام"'], ['سطر\nتاني', 5]]))
      .toBe('أ,ب\r\n"x,y","قالت ""تمام"""\r\n"سطر\nتاني",5')
  })
  it.each(['=1+1', '+201012345678', '-2+3', '@SUM(A1)', '\t=1', '  =1', '\r=1'])('defuses %j', bad => {
    expect(toCsv(['h'], [[bad]]).split('\r\n').slice(1).join('\r\n').replace(/^"/, '')).toMatch(/^'/)
  })
  it('leaves real numbers alone', () => {
    expect(toCsv(['h'], [[-5], [NaN], [1.5]])).toBe('h\r\n-5\r\n\r\n1.5')
  })
})

describe('package state', () => {
  const p = { status: 'active' as const, sessions_total: 4, sessions_used: 1, expires_at: '2026-01-15' }
  it.each([
    ['2026-01-01', 'expiring'], ['2025-12-31', 'active'], ['2026-01-15', 'expiring'], ['2026-01-16', 'expired'],
  ])('on %s is %s', (today, state) => expect(packageState(p, today)).toBe(state))
  it('finished and cancelled win over the date', () => {
    expect(packageState({ ...p, sessions_used: 4 }, '2027-01-01')).toBe('finished')
    expect(packageState({ ...p, status: 'cancelled' }, '2026-01-01')).toBe('cancelled')
    expect(packageState({ ...p, expires_at: null }, '2099-01-01')).toBe('active')
  })
  it('works out what is owed and what is unused', () => {
    expect(packageDue({ status: 'cancelled', price: 100, paid_amount: 0 })).toBe(0)
    expect(packageDue({ status: 'finished', price: 100, paid_amount: 30 })).toBe(70)
    expect(unusedValue({ price: 1200, paid_amount: 1200, sessions_total: 4, sessions_used: 1 })).toBe(900)
    expect(unusedValue({ price: 1200, paid_amount: 200, sessions_total: 4, sessions_used: 1 })).toBe(0)
  })
})

describe('what a booking allows', () => {
  const r = (extra: Partial<Reservation>) => ({
    id: 'r', client_id: 'c', service_id: 's', price_at_booking: 0, date: '2026-01-10', time: '10:00', status: 'confirmed', ...extra,
  }) as Reservation
  it.each([
    [r({ client_id: '' }), 'unconfirmed'], [r({ status: 'no_show' }), 'off'], [r({ date: '2026-01-11' }), 'early'],
    [r({}), 'open'], [r({ status: 'completed', price_at_booking: 5 }), 'settled'], [r({ status: 'completed' }), 'locked'],
  ])('%#: %s', (row, stage) => expect(stageOf(row as Reservation, 'staff', '2026-01-10')).toBe(stage))
  it('lets a partner price what was closed without one', () => {
    expect(stageOf(r({ status: 'completed' }), 'admin', '2026-01-10')).toBe('open')
  })
})
