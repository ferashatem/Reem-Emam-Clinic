import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing'
import { beforeAll, beforeEach, describe, it } from 'vitest'
import {
  addDoc, collection, deleteDoc, doc, getDoc, getDocs, serverTimestamp, setDoc, updateDoc, writeBatch,
} from 'firebase/firestore'
import type { Firestore } from 'firebase/firestore'
import { todayISO } from '../../src/utils/formatters'
import { inDays, reset, seed, seedBooking, startEnv, testEnv, uids } from './helpers'
import type { Who } from './helpers'

/**
 * These go straight at the database, the way someone with a browser console
 * would — nothing here passes through the app's own checks.
 */
beforeAll(startEnv)
beforeEach(reset)

const as = (who: Who) => testEnv().authenticatedContext(uids[who]).firestore() as unknown as Firestore
const visitor = () => testEnv().unauthenticatedContext().firestore() as unknown as Firestore

const payment = (over = {}) => ({
  kind: 'payment', amount: 100, method: 'cash', branch: 'laser', date: todayISO(),
  month: todayISO().slice(0, 7), reservation_id: 'r1', package_id: null, client_id: 'sara',
  staff_id: uids.desk, deleted_at: null, ...over,
})

describe('patient privacy', () => {
  it('shows a visitor nothing but the catalogue and the free hours', async () => {
    await seedBooking('r1')
    const db = visitor()
    await assertSucceeds(getDocs(collection(db, 'services')))
    await assertSucceeds(getDoc(doc(db, 'availability/2026-01-01')))
    await assertSucceeds(getDoc(doc(db, 'settings/public')))
    for (const path of ['clients/sara', 'reservations/r1', 'settings/clinic', 'treatments/x', 'consents/x', 'payments/x', 'audit_log/x', `users/${uids.owner}`]) {
      await assertFails(getDoc(doc(db, path)))
    }
  })

  it('shuts out a disabled account', async () => {
    await seed(`users/${uids.desk}`, { role: 'staff', is_active: false })
    await assertFails(getDoc(doc(as('desk'), 'clients/sara')))
  })

  it('keeps the books and the audit trail from the assistant', async () => {
    for (const c of ['expenses', 'monthly_closings', 'audit_log', 'session_reports']) {
      await assertFails(getDocs(collection(as('desk'), c)))
      await assertSucceeds(getDocs(collection(as('doctor'), c)))
    }
  })
})

describe('money', () => {
  beforeEach(() => seedBooking('r1', { status: 'completed', price_at_booking: 500, priced_at: new Date(), payment_status: 'unpaid' }))

  it('refuses marking a booking paid with no payment behind it', async () => {
    await assertFails(updateDoc(doc(as('desk'), 'reservations/r1'), { paid_amount: 500, payment_status: 'paid' }))
    await assertFails(updateDoc(doc(as('owner'), 'reservations/r1'), { paid_amount: 500, last_payment_id: 'ghost' }))
  })

  it('refuses a payment that moves the balance by a different amount', async () => {
    const db = as('desk')
    const batch = writeBatch(db)
    batch.set(doc(db, 'payments/p1'), payment({ amount: 100 }))
    batch.update(doc(db, 'reservations/r1'), { paid_amount: 500, last_payment_id: 'p1' })
    await assertFails(batch.commit())
  })

  it('refuses a payment that lands on nothing', async () => {
    await assertFails(setDoc(doc(as('desk'), 'payments/p1'), payment()))
  })

  it('refuses signing a payment as somebody else, or paying past the total', async () => {
    const db = as('desk')
    for (const [over, paid] of [[{ staff_id: uids.doctor }, 100], [{ amount: 600 }, 600]] as const) {
      const batch = writeBatch(db)
      batch.set(doc(db, 'payments/p1'), payment(over))
      batch.update(doc(db, 'reservations/r1'), { paid_amount: paid, last_payment_id: 'p1' })
      await assertFails(batch.commit())
    }
  })

  it('refuses editing or deleting a payment', async () => {
    await seed('payments/p1', payment())
    await assertFails(updateDoc(doc(as('owner'), 'payments/p1'), { amount: 1 }))
    await assertFails(deleteDoc(doc(as('owner'), 'payments/p1')))
  })

  it('refuses the assistant repricing or reopening a closed session', async () => {
    await assertFails(updateDoc(doc(as('desk'), 'reservations/r1'), { price_at_booking: 100 }))
    await assertFails(updateDoc(doc(as('desk'), 'reservations/r1'), { status: 'confirmed' }))
  })

  it('refuses expenses in a locked month, and the partner unlocking it', async () => {
    await seed('monthly_closings/2026-01_consult', { locked: true })
    const e = { title: 'إيجار', amount: 10, date: '2026-01-05', month: '2026-01', branch: 'consult', deleted_at: null }
    await assertFails(addDoc(collection(as('doctor'), 'expenses'), e))
    await assertSucceeds(addDoc(collection(as('doctor'), 'expenses'), { ...e, branch: 'laser' }))
    await assertFails(updateDoc(doc(as('doctor'), 'monthly_closings/2026-01_consult'), { locked: false }))
    await assertSucceeds(updateDoc(doc(as('owner'), 'monthly_closings/2026-01_consult'), { locked: false }))
  })
})

describe('packages and stock', () => {
  const pkg = {
    client_id: 'sara', name: 'x', branch: 'laser', service_ids: ['laser'], sessions_total: 3,
    sessions_used: 1, price: 900, paid_amount: 0, status: 'active', last_reservation_id: null,
  }
  it('refuses giving a session back, or topping a package up, by hand', async () => {
    await seed('client_packages/k', pkg)
    await seedBooking('r1')
    await assertFails(updateDoc(doc(as('desk'), 'client_packages/k'), { sessions_used: 0, last_reservation_id: 'r1' }))
    await assertFails(updateDoc(doc(as('owner'), 'client_packages/k'), { sessions_total: 99 }))
    await assertFails(updateDoc(doc(as('desk'), 'client_packages/k'), { sessions_used: 2, last_reservation_id: 'r1' }))
  })

  it('moves stock only with a movement that matches', async () => {
    await seed('inventory/gel', { name: 'جل', quantity: 5 })
    const db = as('desk')
    await assertFails(updateDoc(doc(db, 'inventory/gel'), { quantity: 1 }))
    const move = (delta: number, quantity: number, id: string) => {
      const b = writeBatch(db)
      b.set(doc(db, `stock_movements/${id}`), { item_id: 'gel', delta, quantity_after: quantity, kind: 'out', created_by: uids.desk })
      b.update(doc(db, 'inventory/gel'), { quantity, last_movement_id: id })
      return b.commit()
    }
    await assertFails(move(-1, 1, 'a'))
    await assertFails(move(-6, -1, 'b'))
    await assertSucceeds(move(-2, 3, 'c'))
  })

  it('never winds a device counter back', async () => {
    await seed('devices/d', { name: 'Candela', shots_count: 1000 })
    await assertFails(updateDoc(doc(as('owner'), 'devices/d'), { shots_count: 10 }))
    await assertSucceeds(updateDoc(doc(as('desk'), 'devices/d'), { shots_count: 1200 }))
    await assertFails(updateDoc(doc(as('desk'), 'devices/d'), { name: 'x' }))
    await assertFails(updateDoc(doc(visitor(), 'devices/d'), { shots_count: 5000 }))
    await assertFails(updateDoc(doc(visitor(), 'inventory/none'), { quantity: 1 }))
  })
})

describe('the public form', () => {
  const day = inDays(2)
  const request = (over = {}) => ({
    status: 'pending', booked_by: 'client', client_id: null, admin_id: null, deleted_at: null,
    paid_amount: 0, payment_status: 'unpaid', price_at_booking: 0, priced_at: null, branch: 'laser',
    client_name: 'زائرة', client_phone: '+201223456789', service_id: 'laser', date: day, time: '10:00',
    duration_minutes: 30, notes: '', ...over,
  })
  const send = (over = {}, used: Record<string, number> | null = { '10:00': 30 }, id = 'x') => {
    const db = visitor()
    const b = writeBatch(db)
    b.set(doc(db, `reservations/${id}`), request(over))
    if (used) b.set(doc(db, `availability/${day}`), { used, taken: [] })
    return b.commit()
  }
  it('accepts an honest request and nothing else', async () => {
    await assertSucceeds(send())
    await reset()
    await assertFails(send({}, null))
    await assertFails(send({}, { '10:00': 90 }))
    await assertFails(send({ status: 'confirmed' }))
    await assertFails(send({ client_id: 'sara' }))
    await assertFails(send({ price_at_booking: 1 }))
    await assertFails(send({ time: '03:00' }, { '03:00': 30 }))
    await assertFails(send({ client_name: 'x'.repeat(200) }))
  })
  it('an hour takes two, whatever a visitor writes', async () => {
    await assertFails(send({ duration_minutes: 60 }, { '10:00': 10 }))
    await assertSucceeds(send({ duration_minutes: 60 }, { '10:00': 30 }, 'a'))
    // Claiming nothing on top of whoever is there is no claim.
    await assertFails(send({}, { '10:00': 30 }, 'b'))
    await assertSucceeds(send({}, { '10:00': 60 }, 'b'))
    await assertFails(send({}, { '10:00': 60 }, 'c'))
    await assertFails(send({}, { '10:00': 90 }, 'c'))
  })
  it('a long session must claim a place in each of its hours', async () => {
    const both = { '10:00': 30, '11:00': 30 }
    await assertFails(send({ duration_minutes: 90 }, { '10:00': 30 }))
    await assertFails(send({ duration_minutes: 90 }, { '10:00': 30, '11:00': 10 }))
    await assertFails(send({ duration_minutes: 150 }, both))
    await assertFails(send({ duration_minutes: 240 }, { ...both, '12:00': 30 }))
    await assertFails(send({ duration_minutes: 90, time: '20:00' }, { '20:00': 30 }))
    await assertSucceeds(send({ duration_minutes: 90 }, both))
    await assertFails(send({ duration_minutes: 90, time: '09:00' }, { '09:00': 30, ...both }, 'y'))
    await assertSucceeds(send({ duration_minutes: 90, time: '09:00' }, { '09:00': 30, '10:00': 60, '11:00': 30 }, 'y'))
    await assertSucceeds(send({ duration_minutes: 150, time: '12:00' }, { '09:00': 30, '10:00': 60, '11:00': 30, '12:00': 30, '13:00': 30, '14:00': 30 }, 'z'))
  })
})

describe('accounts and evidence', () => {
  it('stops anyone promoting themselves, and the owner locking themselves out', async () => {
    await assertFails(updateDoc(doc(as('desk'), `users/${uids.desk}`), { role: 'super_admin' }))
    await assertFails(updateDoc(doc(as('doctor'), `users/${uids.doctor}`), { role: 'super_admin' }))
    await assertFails(updateDoc(doc(as('owner'), `users/${uids.owner}`), { is_active: false }))
    await assertSucceeds(updateDoc(doc(as('owner'), `users/${uids.desk}`), { is_active: false }))
  })

  it('keeps the audit trail append-only and honest', async () => {
    const entry = { action: 'x', entity: 'y', entity_id: 'z', summary: 's', actor_name: 'd', at: serverTimestamp() }
    await assertSucceeds(setDoc(doc(as('desk'), 'audit_log/a'), { ...entry, actor_id: uids.desk }))
    await assertFails(setDoc(doc(as('desk'), 'audit_log/b'), { ...entry, actor_id: uids.owner }))
    await assertFails(updateDoc(doc(as('owner'), 'audit_log/a'), { summary: 'other' }))
    await assertFails(deleteDoc(doc(as('owner'), 'audit_log/a')))
  })

  it('keeps a signed consent as it was signed', async () => {
    const c = { client_id: 'sara', signer_name: 'سارة', signature: 'data:', body: 'أوافق', created_by: uids.desk }
    await assertSucceeds(setDoc(doc(as('desk'), 'consents/c'), c))
    await assertFails(updateDoc(doc(as('owner'), 'consents/c'), { body: 'other' }))
    await assertFails(deleteDoc(doc(as('owner'), 'consents/c')))
  })
})
