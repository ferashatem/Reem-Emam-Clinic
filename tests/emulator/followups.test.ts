import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { getDocs, collection } from 'firebase/firestore'
import { db } from '../../src/services/firebase'
import { setReservationStatus } from '../../src/services/booking'
import {
  createFollowUp, createNoShowFollowUp, markFollowUpContacted, markReminded, markReviewAsked,
  noShowFollowUpId, settleFollowUp, watchFollowedNoShows, watchOpenFollowUps,
} from '../../src/services/followups'
import { inDays, login, peek, reset, seed, seedBooking, startEnv, uids } from './helpers'

beforeAll(startEnv)
beforeEach(async () => { await reset(); await login('desk') })

const add = (over: Partial<Parameters<typeof createFollowUp>[0]> = {}) =>
  createFollowUp({ clientId: 'sara', dueDate: inDays(3), reason: 'معاد الجلسة الجاية', ...over })
const all = async () => (await getDocs(collection(db, 'follow_ups'))).docs.map(d => d.data())

describe('a follow-up by hand', () => {
  it('takes her name and number from the file', async () => {
    const id = await add()
    expect(await peek(`follow_ups/${id}`)).toMatchObject({
      client_name: 'سارة', client_phone: '+201012345678', source: 'manual', status: 'open',
      contacted_at: null, created_by: uids.desk,
    })
  })

  it('refuses nonsense, and anyone signed out', async () => {
    await expect(add({ clientId: '' })).rejects.toThrow(/اختاري العميلة/)
    await expect(add({ clientId: 'ghost' })).rejects.toThrow(/ملف العميلة/)
    await seed('clients/gone', { name: 'قديمة', phone: '+201212345678', deleted_at: new Date() })
    await expect(add({ clientId: 'gone' })).rejects.toThrow(/ملف العميلة/)
    await expect(add({ dueDate: '2027-02-31' })).rejects.toThrow(/تاريخ/)
    await expect(add({ dueDate: inDays(-1) })).rejects.toThrow(/النهاردة أو بعده/)
    await expect(add({ dueDate: inDays(900) })).rejects.toThrow(/بعيد/)
    await expect(add({ reason: ' ' })).rejects.toThrow(/سبب/)
    await expect(add({ reason: 'س'.repeat(201) })).rejects.toThrow(/طويل/)
    expect(await all()).toHaveLength(0)
    await login(null)
    await expect(add()).rejects.toThrow(/تسجلي الدخول/)
  })

  it("isn't opened twice for one day, until the first is settled", async () => {
    const id = await add()
    await expect(add()).rejects.toThrow(/بالفعل/)
    await settleFollowUp({ id, to: 'done' })
    await add()
  })
})

describe('a missed visit', () => {
  it('gets one follow-up, however many desks press the button', async () => {
    await seedBooking('r1', { status: 'no_show', date: inDays(-2) })
    const tries = await Promise.allSettled(Array.from({ length: 4 }, () => createNoShowFollowUp({ reservationId: 'r1' })))
    expect(tries.filter(t => t.status === 'fulfilled')).toHaveLength(1)
    expect(await all()).toHaveLength(1)
    await settleFollowUp({ id: noShowFollowUpId('r1'), to: 'dismissed', note: 'مش بترد' })
    await expect(createNoShowFollowUp({ reservationId: 'r1' })).rejects.toThrow(/قبل كده/)
  })

  it('has to have been missed', async () => {
    await seedBooking('r1')
    await expect(createNoShowFollowUp({ reservationId: 'r1' })).rejects.toThrow(/محضرتش/)
    await expect(createNoShowFollowUp({ reservationId: 'nope' })).rejects.toThrow(/مش موجود/)
    await setReservationStatus({ id: 'r1', to: 'no_show' })
    await createNoShowFollowUp({ reservationId: 'r1' })
  })

  it('shows up in the live lists', async () => {
    await seedBooking('r1', { status: 'no_show', date: inDays(-2) })
    await createNoShowFollowUp({ reservationId: 'r1' })
    const open = await new Promise((ok, no) => { const stop = watchOpenFollowUps(r => { setTimeout(() => stop()); ok(r) }, no) })
    expect(open).toMatchObject([{ id: 'noshow_r1', source: 'no_show', client_id: 'sara' }])
    const ids = await new Promise((ok, no) => { const stop = watchFollowedNoShows(inDays(-30), r => { setTimeout(() => stop()); ok(r) }, no) })
    expect(ids).toEqual(new Set(['r1']))
  })
})

describe('settling', () => {
  it('needs a reason to let her go, and happens once', async () => {
    const id = await add({ note: 'بتفضل بالليل' })
    await expect(settleFollowUp({ id, to: 'dismissed' })).rejects.toThrow(/سبب/)
    await settleFollowUp({ id, to: 'done' })
    expect(await peek(`follow_ups/${id}`)).toMatchObject({ status: 'done', note: 'بتفضل بالليل', closed_by: uids.desk })
    await expect(settleFollowUp({ id, to: 'dismissed', note: 'مش عايزة' })).rejects.toThrow(/اتقفلت/)
    await expect(markFollowUpContacted(id)).rejects.toThrow(/اتقفلت/)
  })
})

describe('a message that was opened', () => {
  it('is claimed by one desk only, unless she means to repeat it', async () => {
    const id = await add()
    const both = await Promise.allSettled([markFollowUpContacted(id), markFollowUpContacted(id)])
    expect(both.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    await markFollowUpContacted(id, true)
    expect((await peek(`follow_ups/${id}`))?.contacted_at).toBeTruthy()
  })

  it('reminds again once the booking moves', async () => {
    await seedBooking('r1', { date: inDays(1) })
    await markReminded('r1')
    await expect(markReminded('r1')).rejects.toThrow(/قبل كده/)
    await seedBooking('r1', { ...(await peek('reservations/r1')), date: inDays(2) })
    await markReminded('r1')
    await seedBooking('r2', { status: 'cancelled' })
    await expect(markReminded('r2')).rejects.toThrow(/مبقاش قايم/)
  })

  it('asks for a review only after a session, from any role', async () => {
    await seedBooking('r1')
    await expect(markReviewAsked('r1')).rejects.toThrow(/متقفلتش/)
    // The desk may not touch a closed session's money, but may note this.
    await seedBooking('r2', { status: 'completed', priced_at: new Date(), price_at_booking: 500, paid_amount: 500, payment_status: 'paid' })
    await markReviewAsked('r2')
    await expect(markReviewAsked('r2')).rejects.toThrow(/قبل كده/)
    await login(null)
    await expect(markReviewAsked('r2', true)).rejects.toThrow(/تسجلي الدخول/)
  })
})
