import { describe, expect, it } from 'vitest'
import { dueOf, paymentStatusFor, sumPayments } from '../../src/utils/pricing'
import { isExpired, packageBlocker } from '../../src/utils/packages'
import { canMoveTo } from '../../src/utils/status'
import { closedReason } from '../../src/utils/closedDays'
import type { ClientPackage, Service } from '../../src/types'

describe('money', () => {
  it('counts refunds against payments, with no floating dust', () => {
    expect(sumPayments([{ amount: 0.1 }, { amount: 0.2 }, { amount: 0.3, kind: 'refund' }])).toBe(0)
  })
  it('tells deposit, free and settled apart', () => {
    expect(paymentStatusFor(100, 0, false)).toBe('partial')
    expect(paymentStatusFor(0, 0)).toBe('paid')
    expect(paymentStatusFor(0, 500)).toBe('unpaid')
    expect(paymentStatusFor(499, 500)).toBe('partial')
    expect(dueOf({ priced_at: null, price_at_booking: 0, paid_amount: 50 })).toBe(0)
  })
})

describe('packages', () => {
  const services = [{ id: 'laser', name: '' }, { id: 'c', name: '', parent_id: 'laser' }] as Service[]
  const p = {
    status: 'active', service_ids: ['laser'], sessions_total: 2, sessions_used: 1, expires_at: '2026-05-10',
  } as ClientPackage
  it('covers types under its service, through its last day', () => {
    expect(packageBlocker(p, 'c', services, '2026-05-10')).toBeNull()
    expect(packageBlocker(p, 'c', services, '2026-05-11')).toMatch(/صلاحيتها/)
    expect(packageBlocker(p, 'x', services, '2026-05-10')).toMatch(/مش بتغطي/)
    expect(isExpired({ expires_at: null }, '2099-01-01')).toBe(false)
  })
})

it('a closed session only moves through closing and reopening', () => {
  expect(canMoveTo('completed', 'cancelled')).toBe(false)
  expect(canMoveTo('confirmed', 'completed')).toBe(false)
  expect(canMoveTo('no_show', 'confirmed')).toBe(true)
})

it('knows days off by date and by weekday', () => {
  const s = { closed_dates: ['2026-05-10'], closed_weekdays: [5] }
  expect(closedReason('2026-05-10', s)).toBeTruthy()
  expect(closedReason('2026-05-15', s)).toMatch(/الجمعة/)
  expect(closedReason('2026-05-16', s)).toBeNull()
})
