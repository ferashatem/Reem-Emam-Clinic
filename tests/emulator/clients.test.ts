import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { updateClient } from '../../src/services/firestore'
import { daysAgo } from '../../src/utils/formatters'
import { SARA, inDays, login, peek, reset, seed, seedBooking, startEnv } from './helpers'

beforeAll(startEnv)
beforeEach(async () => { await reset(); await login('desk') })

const phoneOn = async (path: string) => (await peek(path))?.client_phone

describe('correcting a number', () => {
  it('reaches every booking and follow-up still in use, and nobody else’s', async () => {
    const old = { client_phone: SARA.phone, client_name: SARA.name }
    await seedBooking('next', { date: inDays(3), ...old })
    await seedBooking('recent', { date: daysAgo(5), status: 'completed', ...old })
    await seedBooking('forgotten', { date: daysAgo(200), ...old })
    await seedBooking('archive', { date: daysAgo(200), status: 'completed', ...old })
    await seedBooking('other', { date: inDays(3), client_id: 'mona', client_phone: '+201111111111' })
    const followUp = { client_id: SARA.id, ...old, due_date: inDays(1), created_by: 'x' }
    await seed('follow_ups/open', { ...followUp, status: 'open' })
    await seed('follow_ups/done', { ...followUp, status: 'done' })

    expect(await updateClient(SARA.id, { name: 'سارة علي', phone: '01512345678' })).toBe(0)

    const fixed = '+201512345678'
    expect(await peek(`clients/${SARA.id}`)).toMatchObject({ name: 'سارة علي', phone: fixed })
    for (const path of ['reservations/next', 'reservations/recent', 'reservations/forgotten', 'follow_ups/open']) {
      expect(await peek(path)).toMatchObject({ client_phone: fixed, client_name: 'سارة علي' })
    }
    expect(await phoneOn('reservations/archive')).toBe(SARA.phone)
    expect(await phoneOn('follow_ups/done')).toBe(SARA.phone)
    expect(await phoneOn('reservations/other')).toBe('+201111111111')
  })

  it('puts the new name on her packages, and touches nothing else on them', async () => {
    const pkg = {
      client_id: SARA.id, client_name: SARA.name, name: 'ست جلسات', branch: 'laser', service_ids: ['laser'],
      sessions_total: 6, sessions_used: 2, price: 3000, paid_amount: 1000, status: 'active', deleted_at: null,
    }
    await seed('client_packages/k', pkg)
    expect(await updateClient(SARA.id, { name: 'سارة علي', phone: '01512345678' })).toBe(0)
    expect(await peek('client_packages/k')).toEqual({ ...pkg, client_name: 'سارة علي' })
  })

  it('changes nothing when the number belongs to somebody else', async () => {
    await seed('clients/mona', { name: 'منى', phone: '+201111111111', deleted_at: null })
    await seedBooking('next', { date: inDays(3), client_phone: SARA.phone })
    await expect(updateClient(SARA.id, { phone: '01111111111' })).rejects.toThrow(/متسجل على ملف «منى»/)
    expect(await phoneOn('reservations/next')).toBe(SARA.phone)
  })
})
