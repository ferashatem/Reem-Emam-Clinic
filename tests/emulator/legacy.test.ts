import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { getDocs, collection, doc, getDoc } from 'firebase/firestore'
import { db } from '../../src/services/firebase'
import { closeSession, createPayment, refundReservation, reopenSession, voidPayment } from '../../src/services/payments'
import { confirmReservation, setReservationStatus } from '../../src/services/booking'
import { getPayments, reopenMonth, softDeleteExpense, updateClient, updateExpense } from '../../src/services/firestore'
import { saveMedicalProfile } from '../../src/services/clinical'
import { todayISO } from '../../src/utils/formatters'
import type { Reservation } from '../../src/types'
import { inDays, login, peek, reset, seed, startEnv, uids } from './helpers'

/**
 * The clinic already has bookings and payments written by the previous version,
 * without the fields this one adds. They must keep working the day it ships.
 */
beforeAll(startEnv)
beforeEach(async () => { await reset(); await login('doctor') })

const today = todayISO()
const month = today.slice(0, 7)
/** No branch, no duration, no last_payment_id — as they were first stored. */
const old = (id: string, over = {}) => seed(`reservations/${id}`, {
  client_id: 'sara', client_name: 'سارة', client_phone: '01012345678',
  service_id: 'candela', service_name: 'ليزر', admin_id: uids.doctor,
  date: today, time: '10:00', status: 'confirmed', booked_by: 'staff', price_at_booking: 0, ...over,
})
const oldPayment = (id: string, amount: number, over = {}) => seed(`payments/${id}`, {
  client_id: 'sara', reservation_id: 'r', amount, method: 'cash', date: today, staff_id: uids.desk, ...over,
})

describe('records from before this version', () => {
  it('an old booking can be closed, paid, refunded and reopened', async () => {
    await old('r')
    await login('desk')
    await closeSession({ reservationId: 'r', total: 500, payment: { amount: 200, method: 'cash' } })
    await createPayment({ reservation_id: 'r', amount: 300, method: 'cash' })
    await login('doctor')
    await refundReservation({ reservationId: 'r', amount: 100, method: 'cash', reason: 'سبب ما' })
    await reopenSession('r', 'سبب ما')
    expect(await peek('reservations/r')).toMatchObject({ paid_amount: 400, status: 'confirmed' })
  })

  it('an old closed session still takes what is left, and its payment can be struck out', async () => {
    await old('r', { status: 'completed', price_at_booking: 500, paid_amount: 200, payment_status: 'partial' })
    await oldPayment('p', 200)
    await createPayment({ reservation_id: 'r', amount: 100, method: 'cash' })
    await voidPayment('p', 'اتسجلت غلط')
    expect(await peek('reservations/r')).toMatchObject({ paid_amount: 100, payment_status: 'partial' })
    expect((await getPayments({ month })).map(p => p.amount)).toEqual([100])
  })

  it('an old request is confirmed, missed and brought back', async () => {
    await old('r', { status: 'pending', booked_by: 'client', client_id: null, date: inDays(1) })
    await seed(`availability/${inDays(1)}`, { taken: ['10:00'] })
    await confirmReservation({ id: 'r', ...(await getDoc(doc(db, 'reservations/r'))).data() } as Reservation)
    expect(await peek('reservations/r')).toMatchObject({ status: 'confirmed', client_id: 'sara' })
    await setReservationStatus({ id: 'r', to: 'cancelled', reason: 'اعتذرت' })
    await setReservationStatus({ id: 'r', to: 'confirmed' })
    expect((await getDocs(collection(db, 'availability'))).docs.length).toBeGreaterThan(0)
  })

  it('old expenses, closings and patient files stay editable', async () => {
    await seed('expenses/e', { title: 'مياه', amount: 50, category: 'water', date: today, month })
    await updateExpense('e', { amount: 60 })
    await softDeleteExpense('e')
    await seed('clients/old', { name: 'قديمة', phone: '01512345678', email: '' })
    await updateClient('old', { name: 'قديمة جدا', phone: '01512345678' })
    await saveMedicalProfile('old', { fitzpatrick: '3' })
    expect(await peek('clients/old')).toMatchObject({ medical: { fitzpatrick: 3 } })
    await login('owner')
    await seed('monthly_closings/2026-01', { month: '2026-01', locked: true })
    await reopenMonth('2026-01', 'laser')
  })
})
