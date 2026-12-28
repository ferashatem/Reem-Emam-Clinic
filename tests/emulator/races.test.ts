import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { closeSession, createPayment } from '../../src/services/payments'
import { login, peek, reset, seedBooking, startEnv } from './helpers'

beforeAll(startEnv)
beforeEach(async () => { await reset(); await login('desk') })

describe('two desks at the same moment', () => {
  it('payments of different sizes on one session all land', async () => {
    await seedBooking('r1')
    await closeSession({ reservationId: 'r1', total: 1000 })
    await Promise.all([100, 50, 270].map(amount => createPayment({ reservation_id: 'r1', amount, method: 'cash' })))
    expect(await peek('reservations/r1')).toMatchObject({ paid_amount: 420, payment_status: 'partial' })
  })

  it('and together they still cannot pass the total', async () => {
    await seedBooking('r1')
    await closeSession({ reservationId: 'r1', total: 300 })
    const out = await Promise.allSettled([200, 150].map(amount => createPayment({ reservation_id: 'r1', amount, method: 'cash' })))
    const lost = out.find(r => r.status === 'rejected')
    expect(out.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    // Told what is left, not that she lacks permission.
    expect(String(lost && 'reason' in lost && lost.reason.message)).toMatch(/[\u0600-\u06FF]/)
  })
})
