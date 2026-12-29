import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { collection, doc, getDocs, updateDoc, writeBatch } from 'firebase/firestore'
import { db } from '../../src/services/firebase'
import { getExpenses, softDeleteExpense, updateExpense } from '../../src/services/firestore'
import { cashClosingId, getCashDay, getRecentCashClosings, saveCashClosing } from '../../src/services/cash'
import { closeSession, createPayment, refundReservation, voidPayment } from '../../src/services/payments'
import { cancelPackage, sellPackage } from '../../src/services/packages'
import { loadReceipt } from '../../src/services/receipts'
import { daysAgo, todayISO } from '../../src/utils/formatters'
import type { PackageTemplate } from '../../src/types'
import { SARA, inDays, login, peek, reset, seed, seedBooking, startEnv, uids } from './helpers'

beforeAll(startEnv)
beforeEach(async () => { await reset(); await login('desk') })

const today = todayISO()
const cash = (amount: number) => ({ amount, method: 'cash' as const })
const count = (extra: Partial<Parameters<typeof saveCashClosing>[0]> = {}) =>
  saveCashClosing({ date: today, branch: 'laser', opening: 200, counted: 700, ...extra })

/** 500 in cash on the laser side, plus things that must not count. */
async function aDay() {
  await seedBooking('r1')
  await closeSession({ reservationId: 'r1', total: 800, payment: cash(500) })
  await createPayment({ reservation_id: 'r1', amount: 100, method: 'card' })
  await seedBooking('k1', { service_id: 'consult', branch: 'consult', time: '11:00' })
  await closeSession({ reservationId: 'k1', total: 300, payment: cash(300) })
}

describe('closing the drawer', () => {
  beforeEach(aDay)

  it('records the count against what the system took in cash', async () => {
    expect(await count()).toEqual({ difference: 0 })
    expect(await peek(`cash_closings/${today}`)).toMatchObject({
      branch: 'laser', opening_cash: 200, system_cash: 500, cash_out: 0, counted_cash: 700, difference: 0,
    })
    await count({ branch: 'consult', opening: 0, counted: 300 })
    expect(await peek(`cash_closings/${today}_consult`)).toMatchObject({ system_cash: 300 })
  })

  it('needs a reason for a difference, and keeps its sign', async () => {
    await expect(count({ counted: 650 })).rejects.toThrow(/في فرق/)
    expect(await peek(`cash_closings/${today}`)).toBeUndefined()
    expect(await count({ counted: '٦٥٠', note: 'فكة ناقصة' })).toEqual({ difference: -50 })
  })

  it('takes a refund and a voided payment off', async () => {
    await login('doctor')
    await refundReservation({ reservationId: 'r1', ...cash(120), reason: 'مش راضية' })
    expect((await getCashDay(today, 'laser')).system).toBe(380)
    const k = (await peek('reservations/k1'))!.last_payment_id as string
    await voidPayment(k, 'اتسجلت غلط')
    expect((await getCashDay(today, 'consult')).system).toBe(0)
  })

  it('refuses a second count from the desk, and an accidental one from a partner', async () => {
    await count()
    await expect(count()).rejects.toThrow(/اتقفل خلاص/)
    await expect(count({ correct: { reason: 'غلطت في العد' } })).rejects.toThrow(/الشريكة/)
    await login('doctor')
    await expect(count()).rejects.toThrow(/اتقفل خلاص/)
  })

  it('the rules refuse the desk even past the service', async () => {
    await count()
    await expect(updateDoc(doc(db, 'cash_closings', today), { counted_cash: 1 }))
      .rejects.toMatchObject({ code: 'permission-denied' })
  })

  it('lets one of two desks close at the same moment', async () => {
    const both = await Promise.allSettled([count(), count()])
    expect(both.filter(r => r.status === 'fulfilled')).toHaveLength(1)
  })

  it('a partner corrects it, with a reason and a trace', async () => {
    await count()
    const before = await peek(`cash_closings/${today}`)
    await login('doctor')
    await expect(count({ counted: 690, note: 'عجز', correct: { reason: '' } })).rejects.toThrow(/سبب التصحيح/)
    await count({ counted: 690, note: 'عجز', correct: { reason: 'اتعدت غلط' }, actor: { uid: 'x', name: 'رانيا' } })
    expect(await peek(`cash_closings/${today}`)).toMatchObject({
      counted_cash: 690, difference: -10, closed_by: before!.closed_by, corrected_by_name: 'رانيا',
    })
    const log = (await getDocs(collection(db, 'audit_log'))).docs.map(d => d.data())
    expect(log.filter(l => l.action === 'cash.correct')).toHaveLength(1)
  })

  it('has nothing to correct before it is closed', async () => {
    await login('doctor')
    await expect(count({ correct: { reason: 'اتعدت غلط' } })).rejects.toThrow(/لسه متقفلش/)
  })

  it('makes her look again when cash moved while she was counting', async () => {
    await expect(count({ seenSystem: 400 })).rejects.toThrow(/حركة كاش/)
    await count({ seenSystem: 500 })
  })

  it.each([
    [{ date: inDays(1) }], [{ date: '2026-02-31' }], [{ opening: '' }], [{ counted: '' }],
    [{ counted: -1 }], [{ counted: 'abc' }], [{ handedOut: -5 }], [{ expenseOut: -5, expenseNote: 'مياه' }], [{ expenseOut: 50 }], [{ opening: 2_000_000 }], [{ branch: 'x' as 'laser' }],
  ])('refuses %j', async bad => { await expect(count(bad)).rejects.toThrow(/[\u0600-\u06FF]/) })
})

describe('money taken out of the drawer', () => {
  beforeEach(aDay)
  const id = `expenses/cash_${today}`
  const spent = (expenseOut: number | string, expenseNote: string, extra = {}) =>
    count({ expenseOut, expenseNote, counted: 700 - Number(expenseOut || 0), ...extra })

  it('puts what was spent in the expenses, and what a partner took nowhere', async () => {
    expect(await count({ expenseOut: '٥٠', expenseNote: ' مياه ومناديل ', handedOut: 400, counted: 250 })).toEqual({ difference: 0 })
    expect(await peek(`cash_closings/${today}`)).toMatchObject({ cash_out: 450, expense_out: 50, expense_note: 'مياه ومناديل' })
    expect(await peek(id)).toMatchObject({
      title: 'من الدرج: مياه ومناديل', amount: 50, branch: 'laser', date: today, month: today.slice(0, 7),
      cash_closing_id: today, created_by: uids.desk, deleted_at: null,
    })
    await login('doctor')
    expect((await getExpenses({ branch: 'laser' })).map(e => e.amount)).toEqual([50])
  })

  it('books nothing when nothing was spent, and wants to know what it was', async () => {
    await expect(spent(50, ' ')).rejects.toThrow(/اتصرفت في إيه/)
    expect(await peek(`cash_closings/${today}`)).toBeUndefined()
    await count({ handedOut: 700, counted: 0 })
    expect(await peek(id)).toBeUndefined()
  })

  it('keeps each line in its own books', async () => {
    await count({ branch: 'consult', opening: 0, expenseOut: 100, expenseNote: 'قهوة', counted: 200 })
    expect(await peek(`${id}_consult`)).toMatchObject({ branch: 'consult', amount: 100 })
  })

  it('a correction moves the same expense, removes it, and brings it back', async () => {
    await spent(50, 'مياه')
    await login('doctor')
    const correct = { reason: 'رقم غلط' }
    await updateExpense(`cash_${today}`, { title: 'مياه للعيادة', category: 'supplies' })
    await spent(80, 'مياه', { correct })
    expect(await peek(id)).toMatchObject({ amount: 80, title: 'مياه للعيادة', category: 'supplies' })
    await spent('', '', { correct })
    expect(await getExpenses()).toEqual([])
    await spent(30, 'مناديل', { correct })
    expect((await getExpenses()).map(e => [e.title, e.amount])).toEqual([['من الدرج: مناديل', 30]])
  })

  it('leaves an old count alone until somebody splits it', async () => {
    await seed(`cash_closings/${today}`, {
      date: today, branch: 'laser', opening_cash: 200, system_cash: 500, cash_out: 100, counted_cash: 600, difference: 0, closed_by: 'x',
    })
    await login('doctor')
    await count({ handedOut: 100, counted: 600, correct: { reason: 'مراجعة' } })
    expect(await getExpenses()).toEqual([])
  })

  it('the amount is only changed from the drawer', async () => {
    await spent(50, 'مياه')
    await login('doctor')
    await expect(updateExpense(`cash_${today}`, { amount: 60 })).rejects.toThrow(/تقفيل الدرج/)
    await expect(updateExpense(`cash_${today}`, { date: daysAgo(1) })).rejects.toThrow(/تقفيل الدرج/)
    await updateExpense(`cash_${today}`, { title: 'مياه', amount: '50', date: today, branch: 'laser' })
  })

  it('is not deleted from the books behind the count, and an old deleted one comes back', async () => {
    await spent(50, 'مياه')
    await login('doctor')
    await expect(softDeleteExpense(`cash_${today}`)).rejects.toThrow(/تقفيل الدرج/)
    // Struck out before that was refused: the next correction must not lose the money.
    await updateDoc(doc(db, id), { deleted_at: new Date() })
    await spent(80, 'مياه', { correct: { reason: 'مراجعة' } })
    expect((await getExpenses()).map(e => e.amount)).toEqual([80])
  })

  it('a signed-off month takes no more spending, but its drawer still closes', async () => {
    const d = new Date(); d.setDate(0)
    const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    await seed(`monthly_closings/${date.slice(0, 7)}`, { month: date.slice(0, 7), branch: 'laser', locked: true })
    const last = { date, opening: 100, counted: 50 }
    await expect(count({ ...last, expenseOut: 50, expenseNote: 'مياه' })).rejects.toThrow(/اتقفلت/)
    expect(await peek(`cash_closings/${date}`)).toBeUndefined()
    await count({ ...last, handedOut: 50 })
  })

  it('the rules let the desk write that one expense and no other', async () => {
    const expense = (over = {}) => ({
      title: 'مياه', category: 'other', amount: 50, branch: 'laser', date: today, month: today.slice(0, 7),
      cash_closing_id: today, created_by: uids.desk, deleted_at: null, ...over,
    })
    const closing = (over = {}) => ({
      date: today, branch: 'laser', opening_cash: 200, system_cash: 500, cash_out: 50, expense_out: 50,
      counted_cash: 650, difference: 0, closed_by: uids.desk, ...over,
    })
    const write = (e: object | null, c: object | null, expenseId = `cash_${today}`) => {
      const b = writeBatch(db)
      if (e) b.set(doc(db, 'expenses', expenseId), e)
      if (c) b.set(doc(db, 'cash_closings', today), c)
      return b.commit()
    }
    const denied = { code: 'permission-denied' }
    await expect(write(expense(), null)).rejects.toMatchObject(denied)
    await expect(write(null, closing())).rejects.toMatchObject(denied)
    await expect(write(expense({ amount: 90 }), closing())).rejects.toMatchObject(denied)
    await expect(write(expense(), closing(), 'other')).rejects.toMatchObject(denied)
    await expect(write(expense({ created_by: uids.doctor }), closing())).rejects.toMatchObject(denied)
    await expect(write(expense({ amount: 90 }), closing({ expense_out: 90 }))).rejects.toMatchObject(denied)
    await write(expense(), closing())
    await expect(write(expense({ amount: 10 }), null)).rejects.toMatchObject(denied)
    await expect(getExpenses()).rejects.toMatchObject(denied)
  })
})

describe('opening balance and history', () => {
  it('opens on the last count of the same branch', async () => {
    const row = (date: string, branch: string, counted_cash: number) => ({
      date, branch, counted_cash, opening_cash: 0, system_cash: 0, cash_out: 0, difference: 0, closed_by: 'x',
    })
    await seed(`cash_closings/${daysAgo(3)}`, row(daysAgo(3), 'laser', 111))
    await seed(`cash_closings/${daysAgo(2)}`, row(daysAgo(2), 'laser', 222))
    await seed(`cash_closings/${cashClosingId(daysAgo(1), 'consult')}`, row(daysAgo(1), 'consult', 999))
    expect((await getCashDay(today, 'laser')).previous?.counted_cash).toBe(222)
    expect((await getCashDay(daysAgo(2), 'laser')).previous?.counted_cash).toBe(111)
    expect((await getRecentCashClosings('laser')).map(c => c.counted_cash)).toEqual([222, 111])
  })
})

describe('days nobody counted', () => {
  it('names each one that took cash, in its own branch, until it is closed', async () => {
    await login('doctor')
    await count({ date: daysAgo(4), opening: 0, counted: 0 })
    await seedBooking('r1', { date: daysAgo(3) })
    await seedBooking('k1', { service_id: 'consult', branch: 'consult', date: daysAgo(2) })
    await createPayment({ reservation_id: 'r1', ...cash(300), date: daysAgo(3) })
    await createPayment({ reservation_id: 'r1', amount: 50, method: 'card', date: daysAgo(2) })
    await createPayment({ reservation_id: 'k1', ...cash(100), date: daysAgo(2) })

    expect((await getCashDay(today, 'laser')).skipped).toEqual([{ date: daysAgo(3), cash: 300 }])
    // Never counted at all: nothing to be behind on.
    expect((await getCashDay(today, 'consult')).skipped).toEqual([])

    await count({ date: daysAgo(3), opening: 0, counted: 300 })
    expect(await getCashDay(today, 'laser')).toMatchObject({ skipped: [], previous: { counted_cash: 300 } })
  })
})

describe('receipts', () => {
  it('prints the payment and what is left', async () => {
    await seedBooking('r1')
    await closeSession({ reservationId: 'r1', total: 500, payment: cash(200) })
    expect(await loadReceipt({ reservationId: 'r1', show: 'last' })).toMatchObject({
      kind: 'payment', amount: 200, total: 500, remaining: 300, clientName: 'سارة', method: 'cash',
    })
    const paymentId = await createPayment({ reservation_id: 'r1', ...cash(300) })
    expect(await loadReceipt({ paymentId })).toMatchObject({ amount: 300, remaining: 0 })
  })

  it('a statement never claims money, and a voided payment has no receipt', async () => {
    await seedBooking('r1')
    const paymentId = await createPayment({ reservation_id: 'r1', ...cash(100) })
    expect(await loadReceipt({ reservationId: 'r1', show: 'statement' })).toMatchObject({ kind: 'statement', amount: 0, remaining: null })
    await login('doctor')
    await voidPayment(paymentId, 'اتسجلت غلط')
    await expect(loadReceipt({ paymentId })).rejects.toThrow(/اتمسحت/)
  })

  it('covers a package sale and its refund', async () => {
    const t: PackageTemplate = {
      id: 't1', name: '٣ جلسات', branch: 'laser', service_ids: ['laser'], sessions: 3, price: 1200, validity_days: 0, is_active: true,
    }
    await seed('packages/t1', { ...t, deleted_at: null })
    const packageId = await sellPackage({ client: SARA, template: t, price: 1200, payment: cash(500) })
    expect(await loadReceipt({ packageId, show: 'last' })).toMatchObject({ amount: 500, total: 1200, remaining: 700 })
    await login('doctor')
    await cancelPackage({ id: packageId, reason: 'سافرت', refund: cash(400) })
    expect(await loadReceipt({ packageId, show: 'last' })).toMatchObject({ kind: 'refund', amount: 400, remaining: 0 })
  })
})
