import { describe, expect, it } from 'vitest'
import {
  addDays, daysBetween, deviceAlerts, expiryState, isLowStock, lampState, maintenanceState, stockValue,
} from '../../src/utils/ops'
import { attentionItems, isOverdueOpen } from '../../src/utils/attention'
import { actionLabel } from '../../src/services/audit'
import { todayISO } from '../../src/utils/formatters'
import type { Device, InventoryItem, Reservation } from '../../src/types'

const T = '2026-03-10'
const device = (d: Partial<Device> = {}): Device => ({
  id: 'd', name: 'كانديلا', branch: 'laser', status: 'active',
  shots_count: 0, lamp_started_at_shots: 0, lamp_life_shots: 0, ...d,
})

describe('dates', () => {
  it('counts whole days over month, year and clock changes', () => {
    expect(daysBetween('2026-02-28', '2026-03-01')).toBe(1)
    expect(daysBetween('2025-12-31', '2026-01-01')).toBe(1)
    expect(daysBetween('2026-04-01', '2026-05-01')).toBe(30)
    expect(daysBetween(T, '2026-03-08')).toBe(-2)
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
  })
})

describe('lamp', () => {
  it.each([[799, 'ok'], [800, 'warn'], [999, 'warn'], [1000, 'alert'], [1500, 'alert']])('%i of 1000 → %s', (used, level) => {
    expect(lampState(device({ shots_count: 5000 + used, lamp_started_at_shots: 5000, lamp_life_shots: 1000 })).level).toBe(level)
  })
  it('an unrated lamp is untracked, and bad data never goes negative', () => {
    expect(lampState(device({ shots_count: 9999 })).level).toBe('none')
    expect(lampState(device({ shots_count: 5, lamp_started_at_shots: 10, lamp_life_shots: 100 }))).toMatchObject({ used: 0, percent: 0 })
  })
})

describe('maintenance', () => {
  it.each([['2026-03-09', 'alert'], [T, 'warn'], ['2026-03-24', 'warn'], ['2026-03-25', 'ok'], [null, 'none']])('due %s → %s', (next, level) => {
    expect(maintenanceState({ next_maintenance: next }, T).level).toBe(level)
  })
  it('a retired machine never nags', () => {
    const worn = { shots_count: 100, lamp_life_shots: 10, next_maintenance: '2020-01-01' }
    expect(deviceAlerts(device(worn), T)).toHaveLength(2)
    expect(deviceAlerts(device({ ...worn, status: 'retired' }), T)).toEqual([])
  })
})

describe('stock', () => {
  it('flags at the minimum, not only under it', () => {
    expect(isLowStock({ quantity: 5, min_quantity: 5 })).toBe(true)
    expect(isLowStock({ quantity: 6, min_quantity: 5 })).toBe(false)
    expect(isLowStock({ quantity: 0, min_quantity: 0 })).toBe(true)
  })
  it.each([['2026-03-09', 'expired'], [T, 'soon'], ['2026-04-09', 'soon'], ['2026-04-10', 'ok'], [null, 'none']])('expiry %s → %s', (at, state) => {
    expect(expiryState({ expires_at: at, quantity: 1 }, T)).toBe(state)
  })
  it('nothing on the shelf, nothing to expire', () => {
    expect(expiryState({ expires_at: '2020-01-01', quantity: 0 }, T)).toBe('none')
  })
  it('totals the shelf', () => {
    expect(stockValue([{ quantity: 3, unit_cost: 0.1 }, { quantity: 2, unit_cost: 10 }])).toBe(20.3)
    expect(stockValue([])).toBe(0)
  })
})

describe('attention list', () => {
  const booking = (r: Partial<Reservation>): Reservation => ({
    id: 'r', client_id: 'c', service_id: 's', price_at_booking: 0, date: todayISO(), time: '10:00', status: 'confirmed', ...r,
  })
  const at = (h: number) => { const d = new Date(); d.setHours(h, 30); return d }

  it('an hour is overdue only once it is over', () => {
    expect(isOverdueOpen(booking({}), at(10))).toBe(false)
    expect(isOverdueOpen(booking({}), at(11))).toBe(true)
    expect(isOverdueOpen(booking({ duration_minutes: 90 }), at(11))).toBe(false)
    expect(isOverdueOpen(booking({ duration_minutes: 90 }), at(12))).toBe(true)
    expect(isOverdueOpen(booking({ date: '2020-01-01' }), at(0))).toBe(true)
    expect(isOverdueOpen(booking({ date: '2099-01-01' }), at(23))).toBe(false)
    expect(isOverdueOpen(booking({ status: 'cancelled' }), at(23))).toBe(false)
  })

  it('keeps the two branches apart, skips dead bookings, puts alerts first', () => {
    const items = attentionItems({
      unsettled: [
        booking({ status: 'pending', booked_by: 'client', time: '20:00' }),
        booking({ status: 'completed', price_at_booking: 500, paid_amount: 100 }),
        booking({ status: 'completed', price_at_booking: 300, branch: 'consult' }),
        booking({ status: 'no_show', price_at_booking: 900 }),
      ],
    }, at(9))
    expect(items.map(i => i.key)).toEqual(['debt-laser', 'debt-consult', 'requests'])
  })

  it('sources that failed are left out, not thrown on', () => {
    expect(attentionItems({ unsettled: null, devices: null, stock: undefined })).toEqual([])
    const item: InventoryItem = { id: 'i', name: 'جل', unit: 'علبة', branch: 'consult', quantity: 0, min_quantity: 1, unit_cost: 0 }
    expect(attentionItems({ unsettled: null, stock: [item] })).toMatchObject([{ key: 'low-consult', to: '/inventory?branch=consult&filter=low' }])
  })
})

describe('audit labels', () => {
  it('falls back for actions it has never heard of', () => {
    expect(actionLabel('payment.void')).toBe('إلغاء دفعة')
    expect(actionLabel('inventory.teleport')).toBe('عملية في المخزون')
    expect(actionLabel('toString')).toBe('عملية أخرى')
    expect(actionLabel('')).toBe('عملية أخرى')
  })
})
