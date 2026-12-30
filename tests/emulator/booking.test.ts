import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  confirmReservation, deleteReservation, requestBooking, saveBooking, setArrived, setReservationStatus,
} from '../../src/services/booking'
import { getReservations } from '../../src/services/firestore'
import type { Reservation } from '../../src/types'
import { MONA, SARA, SERVICES, inDays, login, peek, reset, seed, seedBooking, startEnv } from './helpers'

beforeAll(startEnv)
beforeEach(async () => { await reset(); await login('desk') })

const DAY = inDays(3)
const book = (over: Partial<Parameters<typeof saveBooking>[0]> = {}) => saveBooking({
  client: SARA, serviceId: 'candela', date: DAY, time: '10:00', services: SERVICES, ...over,
})
const ask = (over: Partial<Parameters<typeof requestBooking>[0]> = {}) => requestBooking({
  name: 'زائرة', phone: '01223456789', serviceId: 'candela', date: DAY, time: '10:00', services: SERVICES, ...over,
})

describe('the desk', () => {
  it.each(['candela', 'hour'])('takes two clients in an hour, and no third — %s', async serviceId => {
    await book({ serviceId })
    await book({ serviceId, client: MONA })
    await expect(book({ serviceId })).rejects.toThrow(/كاملة.*منى/)
    expect((await peek(`availability/${DAY}`))?.used).toEqual({ '10:00': 60 })
  })

  it('an hour overfull from before still lets its own bookings be corrected', async () => {
    for (const id of ['a', 'b', 'c']) await seedBooking(id, { date: DAY, duration_minutes: 20 })
    await book({ id: 'a', notes: 'اتأكدت' })
    await expect(book({ client: MONA })).rejects.toThrow(/كاملة/)
    await book({ id: 'a', time: '11:00' })
    await expect(book({ id: 'a', time: '10:00' })).rejects.toThrow(/كاملة/)
  })

  it('never lets a third in when several people press save together', async () => {
    const all = await Promise.allSettled(
      Array.from({ length: 4 }, () => book({ serviceId: 'hour' }))
    )
    expect(all.filter(r => r.status === 'fulfilled')).toHaveLength(2)
    expect(await getReservations({ date: DAY })).toHaveLength(2)
  })

  it('keeps the two rooms apart', async () => {
    await book({ serviceId: 'hour' })
    await book({ serviceId: 'consult' })
    expect((await peek(`availability/${DAY}_consult`))?.used).toEqual({ '10:00': 30 })
  })

  it('frees the old hour when a booking moves', async () => {
    const id = await book({ serviceId: 'hour' })
    await book({ id, serviceId: 'hour', date: inDays(4), time: '12:00' })
    expect((await peek(`availability/${DAY}`))?.used).toEqual({})
    await book({ serviceId: 'hour' })
  })

  it('a cancelled booking has to win its hour back', async () => {
    const id = await book({ serviceId: 'hour' })
    await setReservationStatus({ id, to: 'cancelled', reason: 'اعتذرت' })
    await book({ serviceId: 'hour', client: MONA })
    await book({ client: MONA })
    await expect(setReservationStatus({ id, to: 'confirmed' })).rejects.toThrow(/كاملة/)
  })

  it('a 90-minute session holds both its hours, and needs both', async () => {
    const id = await book({ serviceId: 'long' })
    expect((await peek(`availability/${DAY}`))?.used).toEqual({ '10:00': 30, '11:00': 30 })
    await book({ client: MONA, time: '11:00' })
    await expect(book({ client: MONA, time: '11:00' })).rejects.toThrow(/كاملة/)
    await expect(book({ serviceId: 'long' })).rejects.toThrow(/11:00.*منى/)
    await expect(book({ serviceId: 'long', time: '20:00' })).rejects.toThrow(/قفل العيادة/)
    await setReservationStatus({ id, to: 'cancelled' })
    expect((await peek(`availability/${DAY}`))?.used).toEqual({ '11:00': 30 })
  })

  it('marks an arrival on the day only, once, and forgets it when the booking moves', async () => {
    const id = await book({ date: inDays(0) })
    await setArrived(id, true)
    const first = (await peek(`reservations/${id}`))?.arrived_at
    expect(first).toBeTruthy()
    await setArrived(id, true)
    expect((await peek(`reservations/${id}`))?.arrived_at).toEqual(first)
    await setArrived(id, false)
    expect((await peek(`reservations/${id}`))?.arrived_at).toBeNull()
    await setArrived(id, true)
    await book({ id })
    expect((await peek(`reservations/${id}`))?.arrived_at).toBeNull()
    await expect(setArrived(id, true)).rejects.toThrow(/يوم الحجز/)
  })

  it('refuses nonsense', async () => {
    await expect(book({ date: '2027-02-31' })).rejects.toThrow(/تاريخ/)
    await expect(book({ time: '03:00' })).rejects.toThrow(/مواعيد العيادة/)
    await expect(book({ serviceId: 'laser' })).rejects.toThrow(/النوع/)
    await expect(book({ serviceId: 'nope' })).rejects.toThrow(/الخدمة/)
    await expect(book({ client: null })).rejects.toThrow(/العميلة/)
  })

  it("won't cancel or delete a booking holding money, or edit a closed one", async () => {
    await seedBooking('r1', { paid_amount: 100, payment_status: 'partial' })
    await expect(setReservationStatus({ id: 'r1', to: 'cancelled' })).rejects.toThrow(/رجّعي الفلوس/)
    await login('owner')
    await expect(deleteReservation('r1')).rejects.toThrow(/فلوس/)
    await seedBooking('r2', { status: 'completed' })
    await expect(book({ id: 'r2' })).rejects.toThrow(/اتقفل/)
  })
})

describe('a deposit already paid', () => {
  it('keeps the booking off a service cheaper than it', async () => {
    await seedBooking('b', { service_id: 'hour', duration_minutes: 60, date: DAY, paid_amount: 900, payment_status: 'partial' })
    await expect(book({ id: 'b' })).rejects.toThrow(/أكبر من سعر الخدمة/)
    // Moving the same one, or going to a dearer one, is nobody's problem.
    await book({ id: 'b', serviceId: 'hour', time: '13:00' })
    await book({ id: 'b', serviceId: 'long', time: '13:00' })
  })
})

describe('the website', () => {
  it('sends a request that claims its hour, and the desk confirms it into a file', async () => {
    await login(null)
    await ask()
    await login('desk')
    const [r] = await getReservations({ date: DAY })
    expect(r).toMatchObject({ status: 'pending', client_id: null, branch: 'laser', client_phone: '+201223456789' })
    expect((await peek(`availability/${DAY}`))?.used).toEqual({ '10:00': 30 })
    const { reused, client } = await confirmReservation(r)
    expect(reused).toBe(false)
    expect(await peek(`reservations/${r.id}`)).toMatchObject({ status: 'confirmed', client_id: client!.id })
    await expect(confirmReservation(r)).rejects.toThrow()
  })

  it('links a known phone to the file it already has', async () => {
    await login(null)
    await ask({ phone: '٠١٠١٢٣٤٥٦٧٨' })
    await login('desk')
    const [r] = await getReservations({ date: DAY })
    expect(await confirmReservation(r as Reservation)).toMatchObject({ reused: true, client: { id: 'sara' } })
  })

  it('books a long session over two hours, and not over somebody else', async () => {
    await login(null)
    await ask({ serviceId: 'long' })
    expect((await peek(`availability/${DAY}`))?.used).toEqual({ '10:00': 30, '11:00': 30 })
    await ask({ time: '10:00' })
    await expect(ask({ time: '10:00' })).rejects.toThrow(/اتحجز/)
    await expect(ask({ serviceId: 'long', time: '09:00' })).rejects.toThrow(/اتحجز/)
    await ask({ serviceId: 'long', time: '19:00' })
    await expect(ask({ serviceId: 'long', time: '20:00' })).rejects.toThrow()
  })

  it("can't overfill an hour, book the past, or a day off", async () => {
    await login(null)
    await ask({ serviceId: 'hour' })
    await ask()
    await expect(ask()).rejects.toThrow(/اتحجز/)
    await expect(ask({ date: inDays(-1) })).rejects.toThrow(/النهاردة أو بعده/)
    await seed('settings/public', { booking_enabled: true, closed_dates: [inDays(5)], closed_weekdays: [] })
    await expect(ask({ date: inDays(5) })).rejects.toThrow(/إجازة/)
    await seed('settings/public', { booking_enabled: false, closed_dates: [], closed_weekdays: [] })
    await expect(ask({ date: inDays(6) })).rejects.toThrow(/واقف/)
  })

  it('and the desk racing for one hour leave two winners', async () => {
    await login('desk')
    const all = await Promise.allSettled([
      ask({ serviceId: 'hour' }), book({ serviceId: 'hour' }), ask({ serviceId: 'hour' }), book({ serviceId: 'hour' }),
    ])
    expect(all.filter(r => r.status === 'fulfilled')).toHaveLength(2)
    expect((await peek(`availability/${DAY}`))?.used).toEqual({ '10:00': 60 })
  })
})
