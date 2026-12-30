import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { doc, updateDoc, writeBatch } from 'firebase/firestore'
import type { Firestore } from 'firebase/firestore'
import { updateTeamMember } from '../../src/services/auth'
import { confirmReservation, saveBooking, setArrived, setReservationStatus } from '../../src/services/booking'
import { saveCashClosing } from '../../src/services/cash'
import { saveConsent, saveMedicalProfile, saveTreatment } from '../../src/services/clinical'
import { createClient, updateClient } from '../../src/services/firestore'
import { createFollowUp, markReminded } from '../../src/services/followups'
import { moveStock } from '../../src/services/inventory'
import { sellPackage } from '../../src/services/packages'
import { closeSession, createPayment } from '../../src/services/payments'
import { todayISO } from '../../src/utils/formatters'
import { safetyAlerts, stopAlerts } from '../../src/utils/clinical'
import { PERMISSIONS } from '../../src/utils/permissions'
import type { Client, PackageTemplate, Permission, Reservation } from '../../src/types'
import { inDays, login, MONA, peek, reset, SARA, seed, seedBooking, SERVICES, startEnv, testEnv, uids } from './helpers'

beforeAll(startEnv)
beforeEach(async () => {
  await reset()
  await seed('packages/offer', TEMPLATE)
  await seed('inventory/gel', { name: 'جل', unit: 'علبة', branch: 'laser', quantity: 5, min_quantity: 1, deleted_at: null })
  await seed('devices/d', { name: 'Candela', status: 'active', shots_count: 100, deleted_at: null })
})

const TEMPLATE = {
  name: 'ست جلسات', branch: 'laser', service_ids: ['laser'], sessions: 6, price: 2400,
  validity_days: 0, is_active: true, deleted_at: null,
}
const offer = { id: 'offer', ...TEMPLATE } as unknown as PackageTemplate

const desk = (permissions: Partial<Record<Permission, boolean>> | undefined) =>
  seed(`users/${uids.desk}`, {
    uid: uids.desk, name: 'desk', role: 'staff', is_active: true, deleted_at: null,
    ...(permissions && { permissions }),
  })
const only = (...on: Permission[]) =>
  desk(Object.fromEntries(PERMISSIONS.map(p => [p.key, on.includes(p.key)])))
const without = (...off: Permission[]) =>
  desk(Object.fromEntries(PERMISSIONS.map(p => [p.key, !off.includes(p.key)])))

const book = (client: Pick<Client, 'id' | 'name' | 'phone'> = SARA) =>
  saveBooking({ client, serviceId: 'candela', date: inDays(1), time: '12:00', services: SERVICES })
const close = (over = {}) => closeSession({
  reservationId: 'r1', total: 500, performedBy: { uid: uids.doctor, name: 'doctor' }, services: SERVICES, ...over,
})
const sell = (price = 2400) => sellPackage({ client: SARA, template: offer, price })
const laserSheet = () => saveTreatment({
  clientId: 'sara', reservationId: 'r1', date: todayISO(), device_id: 'd',
  areas: [{ area: 'الساق', fluence: '12', spot_size: '15', pulse_width: '3', shots: '50' }] as never,
  reaction: 'none', next_session_days: 30,
  acknowledged: stopAlerts(safetyAlerts(null)).map(a => a.key),
})

/** One real job per permission, done through the app's own code. */
const JOBS: Record<Exclude<Permission, 'discount'>, { name: string; run: () => Promise<unknown> }[]> = {
  booking: [
    { name: 'books', run: () => book() },
    { name: 'moves a visit', run: () => saveBooking({ id: 'r1', client: SARA, serviceId: 'candela', date: inDays(2), time: '13:00', services: SERVICES }) },
  ],
  confirm: [{
    name: 'confirms a stranger from the website',
    run: async () => {
      await seedBooking('web', { client_id: null, client_name: 'زائرة', client_phone: '+201223456789', status: 'pending', booked_by: 'client', admin_id: null })
      return confirmReservation({ id: 'web', ...(await peek('reservations/web')) } as Reservation)
    },
  }],
  cancel: [
    { name: 'cancels', run: () => setReservationStatus({ id: 'r1', to: 'cancelled', reason: 'اعتذرت' }) },
    { name: 'marks a no-show', run: () => setReservationStatus({ id: 'r1', to: 'no_show' }) },
    {
      name: 'brings one back',
      run: async () => {
        await seedBooking('r2', { status: 'cancelled', time: '15:00' })
        return setReservationStatus({ id: 'r2', to: 'confirmed' })
      },
    },
  ],
  close: [{ name: 'closes at the listed price', run: () => close() }],
  collect: [{ name: 'takes a deposit', run: () => createPayment({ reservation_id: 'r1', amount: 100, method: 'cash' }) }],
  packages: [{ name: 'sells at the offer price', run: () => sell() }],
  cash: [{
    name: 'counts the drawer, with an expense out of it',
    run: () => saveCashClosing({ date: todayISO(), branch: 'laser', opening: 500, expenseOut: 50, expenseNote: 'مناديل', counted: 450 }),
  }],
  clients: [
    {
      name: 'corrects a name everywhere it is copied',
      run: async () => {
        await seed('follow_ups/f', { client_id: 'sara', client_name: 'سارة', client_phone: SARA.phone, status: 'open', due_date: todayISO(), source: 'manual' })
        const missed = await updateClient('sara', { name: 'سارة علي', phone: SARA.phone })
        expect(missed).toBe(0)
      },
    },
  ],
  clinical: [
    { name: 'updates the medical file', run: () => saveMedicalProfile('sara', { fitzpatrick: 3 }) },
    { name: 'takes a consent', run: () => saveConsent({ clientId: 'sara', title: 'موافقة ليزر', body: 'أوافق على عمل جلسة الليزر بالكامل', signerName: 'سارة', signature: 'data:image/png;base64,AAAA' }) },
    { name: 'writes the laser sheet and its reminder', run: laserSheet },
  ],
  follow_ups: [
    { name: 'opens a follow-up', run: () => createFollowUp({ clientId: 'sara', dueDate: inDays(3), reason: 'تكلمني' }) },
    { name: 'reminds about a visit', run: () => markReminded('r1') },
  ],
  inventory: [{ name: 'takes from the shelf', run: () => moveStock({ itemId: 'gel', kind: 'out', amount: 1, reason: 'استخدام' }) }],
}

describe.each(Object.entries(JOBS))('%s', (key, jobs) => {
  it.each(jobs)('$name — only with it', async ({ run }) => {
    const permission = key as Permission
    await seedBooking('r1')
    await login('desk')
    await without(permission)
    await expect(run()).rejects.toMatchObject({ code: 'permission-denied' })
    // Alone is enough: no job leans on a permission the owner wasn't told about.
    await only(permission)
    await expect(run()).resolves.not.toThrow()
  })
})

describe('discount', () => {
  beforeEach(async () => { await seedBooking('r1'); await login('desk') })

  it('closes under the listed price only with it', async () => {
    await without('discount')
    await expect(close({ total: 400, discount: 100, discountReason: 'قريبة' })).rejects.toThrow()
    // A lower total with no word about a discount is one all the same.
    await expect(close({ total: 400 })).rejects.toThrow()
    await without()
    await close({ total: 400, discount: 100, discountReason: 'قريبة' })
  })
  it('sells a package under its price only with it', async () => {
    await without('discount')
    await expect(sell(2000)).rejects.toThrow()
    await sell(2400)
    await without()
    await sell(2000)
  })
  it('a service with no price of its own is still hers to price', async () => {
    await seed('services/free', { name: 'خدمة', branch: 'laser', parent_id: null, price: null, is_active: true, deleted_at: null })
    await seedBooking('r1', { service_id: 'free' })
    await without('discount')
    await close({ total: 150 })
  })
  it('a package session needs no discount', async () => {
    await seed('client_packages/k', {
      client_id: 'sara', client_name: 'سارة', template_id: 'offer', name: 'ست جلسات', branch: 'laser', service_ids: ['laser'],
      sessions_total: 6, sessions_used: 0, price: 2400, paid_amount: 0, status: 'active', expires_at: null,
      last_reservation_id: null, last_payment_id: null, deleted_at: null,
    })
    await only('close')
    await close({ packageId: 'k' })
    expect((await peek('client_packages/k'))?.sessions_used).toBe(1)
  })
})

describe('permissions that meet', () => {
  beforeEach(async () => { await seedBooking('r1'); await login('desk') })

  it('closing and being paid at once takes both; closing unpaid takes one', async () => {
    const payment = { amount: 500, method: 'cash' as const }
    await only('close')
    await expect(close({ payment })).rejects.toThrow()
    await close()
    await only('collect')
    await createPayment({ reservation_id: 'r1', ...payment })
    expect(await peek('reservations/r1')).toMatchObject({ paid_amount: 500, status: 'completed' })
  })
  it('a new file is opened by whoever adds clients, books or confirms', async () => {
    const open = () => createClient({ name: 'هدى', phone: '01098765432' })
    await without('clients', 'booking', 'confirm')
    await expect(open()).rejects.toMatchObject({ code: 'permission-denied' })
    await only('clients')
    await open()
    await only('booking')
    await createClient({ name: 'نهى', phone: '01098765433' })
  })
  it('with nothing ticked she still reads the day and marks arrivals', async () => {
    await only()
    await setArrived('r1', true)
    expect((await peek('reservations/r1'))?.arrived_at).toBeTruthy()
  })
  it('one permission is no way around another, from a browser console', async () => {
    await only('booking')
    const db = testEnv().authenticatedContext(uids.desk).firestore() as unknown as Firestore
    await seedBooking('p', { status: 'pending' })
    await expect(updateDoc(doc(db, 'reservations/r1'), { notes: 'x', status: 'cancelled' })).rejects.toThrow()
    await expect(updateDoc(doc(db, 'reservations/p'), { notes: 'x', status: 'confirmed' })).rejects.toThrow()
    await expect(updateDoc(doc(db, 'reservations/r1'), { price_at_booking: 500 })).rejects.toThrow()
    await expect(updateDoc(doc(db, `users/${uids.desk}`), { permissions: {} })).rejects.toThrow()
    const batch = writeBatch(db)
    batch.update(doc(db, 'clients/sara'), { notes: 'x' })
    await expect(batch.commit()).rejects.toThrow()
  })
  it('an account from before permissions keeps all of it', async () => {
    await desk(undefined)
    await book(MONA)
    await close({ total: 400, discount: 100, discountReason: 'قريبة', payment: { amount: 400, method: 'cash' } })
  })
  it('a partner is never held by them', async () => {
    await seed(`users/${uids.doctor}`, { uid: uids.doctor, name: 'doctor', role: 'admin', is_active: true, deleted_at: null, permissions: { close: false, discount: false } })
    await login('doctor')
    await close({ total: 300, discount: 200, discountReason: 'قريبة' })
  })
})

describe('setting them', () => {
  const member = { name: 'منة', role: 'staff' as const }
  it('only the owner can, and the trail says what moved', async () => {
    await login('doctor')
    await expect(updateTeamMember(uids.desk, { ...member, permissions: { cash: false } })).rejects.toThrow()
    await login('owner')
    await updateTeamMember(uids.desk, { ...member, permissions: { cash: false } })
    const saved = await peek(`users/${uids.desk}`)
    expect(saved?.permissions).toMatchObject({ cash: false, booking: true })
    // Saved without them — a phone number corrected — nothing is handed back.
    await updateTeamMember(uids.desk, member)
    expect((await peek(`users/${uids.desk}`))?.permissions.cash).toBe(false)
  })
})
