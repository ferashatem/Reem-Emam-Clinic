import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { collection, doc, getDocs, setDoc, updateDoc, writeBatch } from 'firebase/firestore'
import { db } from '../../src/services/firebase'
import {
  createExpense, getExpenses, reopenMonth, saveMonthlyClosing, softDeleteExpense, updateExpense,
} from '../../src/services/firestore'
import { deletePackageTemplate, getPackageTemplates, savePackageTemplate } from '../../src/services/packages'
import { todayISO } from '../../src/utils/formatters'
import { login, peek, reset, seed, startEnv, uids } from './helpers'

beforeAll(startEnv)
beforeEach(async () => { await reset(); await login('owner') })

const LAST = (() => { const d = new Date(); d.setDate(0); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` })()
const today = todayISO()
const actions = async () =>
  (await getDocs(collection(db, 'audit_log'))).docs.map(d => d.data().action as string).sort()
const rent = (date = `${LAST}-05`) =>
  createExpense({ title: 'إيجار', amount: '5000', category: 'rent', date, branch: 'laser' })

describe('the monthly books', () => {
  it('locks a month once, blocks its expenses, and only the owner reopens it', async () => {
    const e = await rent()
    const both = await Promise.allSettled([saveMonthlyClosing(LAST, 'laser', {}), saveMonthlyClosing(LAST, 'laser', {})])
    expect(both.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    await expect(rent()).rejects.toThrow(/اتقفلت/)
    await expect(updateExpense(e.id, { amount: 1 })).rejects.toThrow(/اتقفلت/)
    await expect(softDeleteExpense(e.id)).rejects.toThrow(/اتقفلت/)

    await login('doctor')
    await expect(reopenMonth(LAST, 'laser')).rejects.toMatchObject({ code: 'permission-denied' })
    await login('owner')
    await reopenMonth(LAST, 'laser')
    await updateExpense(e.id, { amount: '٤٥٠٠' })
    await softDeleteExpense(e.id)
    expect(await getExpenses({ month: LAST })).toEqual([])
    expect(await actions()).toEqual(['expense.delete', 'expense.update', 'month.close', 'month.reopen'])
  })

  it('refuses a month that has not ended', async () => {
    await expect(saveMonthlyClosing(today.slice(0, 7), 'laser', {})).rejects.toThrow(/لسه مخلصش/)
  })
})

describe('package offers', () => {
  const offer = { name: 'ست جلسات', branch: 'laser' as const, service_ids: ['laser'], sessions: 6, price: 2400, validity_days: 180 }
  it('adds, edits and removes one, leaving a trail', async () => {
    await savePackageTemplate(null, offer)
    const [t] = await getPackageTemplates()
    await savePackageTemplate(t.id, { ...offer, price: 2600 })
    expect(await peek(`packages/${t.id}`)).toMatchObject({ price: 2600 })
    await deletePackageTemplate(t.id)
    await expect(savePackageTemplate(t.id, offer)).rejects.toThrow(/اتمسح/)
    expect(await getPackageTemplates()).toEqual([])
    expect(await actions()).toEqual(['package.template_create', 'package.template_delete', 'package.template_update'])
  })
  it('is not for the desk to change', async () => {
    await login('desk')
    await expect(savePackageTemplate(null, offer)).rejects.toMatchObject({ code: 'permission-denied' })
  })
})

describe('a drawer count written around the app', () => {
  const row = () => ({
    date: today, branch: 'laser', opening_cash: 100, system_cash: 500, cash_out: 50,
    counted_cash: 550, difference: 0, closed_by: uids.desk, closed_by_name: 'desk',
  })
  beforeEach(() => login('desk'))
  it('must add up and sit under its own day and line', async () => {
    await expect(setDoc(doc(db, 'cash_closings', today), { ...row(), counted_cash: 400 })).rejects.toThrow()
    await expect(setDoc(doc(db, 'cash_closings', 'other'), row())).rejects.toThrow()
    await setDoc(doc(db, 'cash_closings', today), row())
  })
  it('keeps the first signature when a partner corrects it', async () => {
    await setDoc(doc(db, 'cash_closings', today), row())
    await login('doctor')
    await expect(updateDoc(doc(db, 'cash_closings', today), { closed_by: uids.doctor, corrected_by: uids.doctor })).rejects.toThrow()
    await updateDoc(doc(db, 'cash_closings', today), { counted_cash: 540, difference: -10, corrected_by: uids.doctor })
  })
})

describe('a stock movement written around the app', () => {
  const move = (id: string, delta: number, after: number, quantity = after, kind = 'out') => {
    const b = writeBatch(db)
    b.update(doc(db, 'inventory/gel'), { quantity, last_movement_id: id })
    b.set(doc(db, 'stock_movements', id), {
      item_id: 'gel', item_name: 'جل', kind, delta, quantity_after: after, reason: 'x', created_by: uids.desk,
    })
    return b.commit()
  }
  beforeEach(async () => {
    await seed('inventory/gel', { name: 'جل', quantity: 5, last_movement_id: null, deleted_at: null })
    await login('desk')
  })
  it('has to match what left the shelf', async () => {
    await expect(move('m1', -3, 2, 5)).rejects.toThrow()
    await expect(move('m2', 3, 8)).rejects.toThrow()
    await expect(updateDoc(doc(db, 'inventory/gel'), { quantity: 1 })).rejects.toThrow()
    await move('m3', -3, 2)
    expect(await peek('inventory/gel')).toMatchObject({ quantity: 2 })
  })
})
