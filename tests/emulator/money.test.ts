import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { collection, getDocs, query, where } from 'firebase/firestore'
import { db } from '../../src/services/firebase'
import {
  closeSession, createPayment, refundReservation, reopenSession, voidPayment,
} from '../../src/services/payments'
import { cancelPackage, sellPackage } from '../../src/services/packages'
import { sumPayments } from '../../src/utils/pricing'
import { monthKey, todayISO } from '../../src/utils/formatters'
import type { PackageTemplate, Payment } from '../../src/types'
import { SARA, MONA, SERVICES, login, peek, reset, seed, seedBooking, startEnv } from './helpers'

beforeAll(startEnv)
beforeEach(async () => { await reset(); await login('desk') })

const cash = (amount: number) => ({ amount, method: 'cash' as const })

async function paymentsFor(field: string, id: string): Promise<Payment[]> {
  const snap = await getDocs(query(collection(db, 'payments'), where(field, '==', id)))
  return snap.docs.map(d => ({ id: d.id, ...d.data() }) as Payment).filter(p => !p.deleted_at)
}

const TEMPLATE: PackageTemplate = {
  id: 't1', name: '٣ جلسات', branch: 'laser', service_ids: ['laser'], sessions: 3,
  price: 1200, validity_days: 90, is_active: true,
}
async function sell(paid = 1200) {
  const { id, ...t } = TEMPLATE
  await seed(`packages/${id}`, { ...t, deleted_at: null })
  return sellPackage({ client: SARA, template: TEMPLATE, price: 1200, payment: paid ? cash(paid) : null })
}

describe('closing and collecting', () => {
  it('prices the session and takes the money in one go', async () => {
    await seedBooking('r1')
    await closeSession({ reservationId: 'r1', total: 500, payment: cash(200) })
    expect(await peek('reservations/r1')).toMatchObject({
      status: 'completed', price_at_booking: 500, paid_amount: 200, payment_status: 'partial',
    })
    await createPayment({ reservation_id: 'r1', ...cash(300) })
    expect(await peek('reservations/r1')).toMatchObject({ paid_amount: 500, payment_status: 'paid' })
    expect(sumPayments(await paymentsFor('reservation_id', 'r1'))).toBe(500)
  })

  it('refuses split payments that add up past the total', async () => {
    await seedBooking('r1')
    await closeSession({ reservationId: 'r1', total: 500, payment: cash(300) })
    await expect(createPayment({ reservation_id: 'r1', ...cash(201) })).rejects.toThrow(/أكبر من المتبقي/)
  })

  it('lets only one of two desks take the last of the money', async () => {
    await seedBooking('r1')
    await closeSession({ reservationId: 'r1', total: 500 })
    const both = await Promise.allSettled([
      createPayment({ reservation_id: 'r1', ...cash(500) }),
      createPayment({ reservation_id: 'r1', ...cash(500) }),
    ])
    expect(both.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(await peek('reservations/r1')).toMatchObject({ paid_amount: 500 })
  })

  it.each([[0], [-5], [NaN], ['abc'], [2_000_000]])('refuses %s as an amount', async bad => {
    await seedBooking('r1')
    await expect(createPayment({ reservation_id: 'r1', amount: bad, method: 'cash' })).rejects.toThrow()
  })

  it('refuses money on a cancelled booking, and a future session being closed', async () => {
    await seedBooking('r1', { status: 'cancelled' })
    await expect(createPayment({ reservation_id: 'r1', ...cash(10) })).rejects.toThrow(/ملغي/)
    await seedBooking('r2', { date: '2099-01-01' })
    await expect(closeSession({ reservationId: 'r2', total: 10 })).rejects.toThrow(/لسه مجاش/)
  })

  it('a deposit is not "paid", and counts toward the total later', async () => {
    await seedBooking('r1')
    await createPayment({ reservation_id: 'r1', ...cash(100) })
    expect(await peek('reservations/r1')).toMatchObject({ payment_status: 'partial' })
    await expect(closeSession({ reservationId: 'r1', total: 50 })).rejects.toThrow(/أكبر من الإجمالي/)
    await closeSession({ reservationId: 'r1', total: 500, payment: cash(400) })
    expect(await peek('reservations/r1')).toMatchObject({ paid_amount: 500, payment_status: 'paid' })
  })

  it('needs a reason for a discount', async () => {
    await seedBooking('r1')
    await expect(closeSession({ reservationId: 'r1', total: 400, discount: 100 })).rejects.toThrow(/سبب/)
  })
})

describe('giving money back', () => {
  beforeEach(async () => {
    await seedBooking('r1')
    await closeSession({ reservationId: 'r1', total: 500, payment: cash(500) })
  })

  it('refunds without leaving a debt behind', async () => {
    await login('doctor')
    await refundReservation({ reservationId: 'r1', ...cash(200), reason: 'مش راضية' })
    expect(await peek('reservations/r1')).toMatchObject({
      paid_amount: 300, price_at_booking: 300, payment_status: 'paid',
    })
    expect(sumPayments(await paymentsFor('reservation_id', 'r1'))).toBe(300)
    await expect(refundReservation({ reservationId: 'r1', ...cash(301), reason: 'تاني' })).rejects.toThrow()
  })

  it('voiding puts the debt back, once', async () => {
    const [p] = await paymentsFor('reservation_id', 'r1')
    await login('doctor')
    await voidPayment(p.id, 'اتسجلت غلط')
    await voidPayment(p.id, 'اتسجلت غلط')
    expect(await peek('reservations/r1')).toMatchObject({ paid_amount: 0, payment_status: 'unpaid' })
  })

  it('the assistant can neither refund, void nor reopen', async () => {
    const [p] = await paymentsFor('reservation_id', 'r1')
    await expect(refundReservation({ reservationId: 'r1', ...cash(10), reason: 'سبب' })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(voidPayment(p.id, 'سبب')).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(reopenSession('r1', 'سبب')).rejects.toMatchObject({ code: 'permission-denied' })
  })
})

describe('packages', () => {
  it('sells, spends each session once, finishes, and gives one back', async () => {
    const id = await sell(1000)
    expect(await peek(`client_packages/${id}`)).toMatchObject({ paid_amount: 1000, payment_status: 'partial', sessions_used: 0 })
    for (const n of [1, 2, 3]) {
      await seedBooking(`r${n}`)
      await closeSession({ reservationId: `r${n}`, total: 0, packageId: id, services: SERVICES })
    }
    expect(await peek(`client_packages/${id}`)).toMatchObject({ sessions_used: 3, status: 'finished' })
    expect(await peek('reservations/r3')).toMatchObject({ price_at_booking: 0, payment_status: 'paid', package_id: id })

    await seedBooking('r4')
    await expect(closeSession({ reservationId: 'r4', total: 0, packageId: id, services: SERVICES })).rejects.toThrow(/خلصت/)
    await expect(closeSession({ reservationId: 'r3', total: 0, packageId: id, services: SERVICES })).rejects.toThrow()

    await login('doctor')
    await reopenSession('r3', 'اتقفلت غلط')
    expect(await peek(`client_packages/${id}`)).toMatchObject({ sessions_used: 2, status: 'active' })
    expect(await peek('reservations/r3')).toMatchObject({ status: 'confirmed', package_id: null })
  })

  it("won't cover another client, another service, or a lapsed date", async () => {
    const id = await sell()
    await seedBooking('r1', { client_id: MONA.id })
    await expect(closeSession({ reservationId: 'r1', total: 0, packageId: id, services: SERVICES })).rejects.toThrow(/عميلة تانية/)
    await seedBooking('r2', { service_id: 'hour' })
    await expect(closeSession({ reservationId: 'r2', total: 0, packageId: id, services: SERVICES })).rejects.toThrow(/مش بتغطي/)
    await seed(`client_packages/${id}`, { ...(await peek(`client_packages/${id}`))!, expires_at: '2020-01-01' })
    await seedBooking('r3')
    await expect(closeSession({ reservationId: 'r3', total: 0, packageId: id, services: SERVICES })).rejects.toThrow(/صلاحيتها/)
  })

  it('collects the rest of its price but never more', async () => {
    const id = await sell(1000)
    await expect(createPayment({ package_id: id, ...cash(201) })).rejects.toThrow(/أكبر من المتبقي/)
    await createPayment({ package_id: id, ...cash(200) })
    expect(await peek(`client_packages/${id}`)).toMatchObject({ paid_amount: 1200, payment_status: 'paid' })
  })

  it('cancels with a partial refund and settles at what was kept', async () => {
    const id = await sell()
    await login('doctor')
    await cancelPackage({ id, reason: 'مسافرة', refund: cash(800) })
    expect(await peek(`client_packages/${id}`)).toMatchObject({ status: 'cancelled', paid_amount: 400, price: 400 })
    expect(sumPayments(await paymentsFor('package_id', id))).toBe(400)
  })
})

describe('a locked month', () => {
  it('takes no money for anyone until it is reopened', async () => {
    await seedBooking('r1')
    await closeSession({ reservationId: 'r1', total: 500 })
    await seed(`monthly_closings/${monthKey(todayISO())}`, { locked: true, branch: 'laser' })
    // The assistant can't read closings, so it's the rules that stop her.
    await expect(createPayment({ reservation_id: 'r1', ...cash(10) })).rejects.toThrow()
    await login('doctor')
    await expect(createPayment({ reservation_id: 'r1', ...cash(10) })).rejects.toThrow(/اتقفلت/)
    await seed(`monthly_closings/${monthKey(todayISO())}`, { locked: false, branch: 'laser' })
    await createPayment({ reservation_id: 'r1', ...cash(10) })
  })
})

describe('a deposit', () => {
  it('stops at the price of the service, its own or its parent’s', async () => {
    await login('desk')
    await seedBooking('d1', { service_id: 'candela' })
    const give = (amount: number) => createPayment({ reservation_id: 'd1', amount, method: 'cash' })
    await expect(give(99999)).rejects.toThrow(/سعر الخدمة/)
    await give(300)
    await expect(give(201)).rejects.toThrow(/سعر الخدمة/)
    await give(200)
    expect(await peek('reservations/d1')).toMatchObject({ paid_amount: 500 })
  })
})
