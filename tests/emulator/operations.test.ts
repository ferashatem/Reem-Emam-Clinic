import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { collection, doc, getDocs, setDoc, updateDoc } from 'firebase/firestore'
import { signInWithEmailAndPassword } from 'firebase/auth'
import { auth, db } from '../../src/services/firebase'
import { addDeviceLog, deleteDevice, getDeviceLogs, saveDevice, setDeviceCounter } from '../../src/services/devices'
import type { DeviceInput } from '../../src/services/devices'
import { deleteItem, getMovements, moveStock, saveItem } from '../../src/services/inventory'
import type { ItemInput } from '../../src/services/inventory'
import {
  createTeamMember, DeletedMemberError, deleteTeamMember, hasRealEmail, restoreTeamMember,
  sendTeamPasswordReset, setTeamMemberActive, updateTeamMember,
} from '../../src/services/auth'
import { deleteService, saveService, serviceUsage, setServiceVisible } from '../../src/services/catalogue'
import { getAuditPage } from '../../src/services/audit'
import { getAnalyticsData, getDueFollowUps, getExpiringPackages } from '../../src/services/insights'
import { getServices, invalidateServices } from '../../src/services/firestore'
import { monthKey, todayISO } from '../../src/utils/formatters'
import { inDays, login, peek, reset, seed, seedBooking, startEnv, testEnv, uids } from './helpers'

beforeAll(startEnv)
beforeEach(async () => { await reset(); await login('doctor') })

const DENIED = { code: 'permission-denied' }
async function all(name: string) {
  let rows: Record<string, unknown>[] = []
  await testEnv().withSecurityRulesDisabled(async ctx => {
    rows = (await getDocs(collection(ctx.firestore() as never, name))).docs.map(d => ({ id: d.id, ...d.data() }))
  })
  return rows
}

describe('stock', () => {
  const GEL: ItemInput = { name: 'جل', unit: 'علبة', branch: 'laser', quantity: '٥', min_quantity: 1, unit_cost: 20 }

  it('opens with a movement behind its starting quantity', async () => {
    const id = await saveItem(null, GEL)
    expect(await getMovements(id)).toMatchObject([{ kind: 'in', delta: 5, quantity_after: 5 }])
    expect(await peek(`inventory/${id}`)).toMatchObject({ quantity: 5 })
  })

  it('refuses a twin in the same branch, and bad numbers', async () => {
    await saveItem(null, GEL)
    await expect(saveItem(null, { ...GEL, name: ' جل ' })).rejects.toThrow(/بنفس الاسم/)
    await saveItem(null, { ...GEL, branch: 'consult' })
    await expect(saveItem(null, { ...GEL, name: 'كريم', quantity: -1 })).rejects.toThrow(/بالسالب/)
    await expect(saveItem(null, { ...GEL, name: 'كريم', expires_at: '2026-02-31' })).rejects.toThrow(/الصلاحية/)
  })

  it('the assistant moves stock but never corrects, adds or edits it', async () => {
    const id = await saveItem(null, GEL)
    await login('desk')
    await moveStock({ itemId: id, kind: 'out', amount: 2 })
    await moveStock({ itemId: id, kind: 'in', amount: 1 })
    expect(await peek(`inventory/${id}`)).toMatchObject({ quantity: 4 })
    await expect(moveStock({ itemId: id, kind: 'adjust', amount: 9, reason: 'عد تاني' })).rejects.toMatchObject(DENIED)
    await expect(saveItem(null, { ...GEL, name: 'تاني' })).rejects.toMatchObject(DENIED)
    await expect(saveItem(id, { ...GEL, unit_cost: 1 })).rejects.toMatchObject(DENIED)
    await expect(deleteItem(id)).rejects.toMatchObject(DENIED)
    await expect(updateDoc(doc(db, 'inventory', id), { quantity: 100 })).rejects.toMatchObject(DENIED)
  })

  it('two people taking the last ones: one gets them, stock never goes under zero', async () => {
    const id = await saveItem(null, GEL)
    const both = await Promise.allSettled([
      moveStock({ itemId: id, kind: 'out', amount: 4 }), moveStock({ itemId: id, kind: 'out', amount: 4 }),
    ])
    expect(both.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(await peek(`inventory/${id}`)).toMatchObject({ quantity: 1 })
    expect(await getMovements(id)).toHaveLength(2)
  })

  it('movements always add up to what is on the shelf', async () => {
    const id = await saveItem(null, GEL)
    await Promise.all([1, 1, 1].map(n => moveStock({ itemId: id, kind: 'out', amount: n })))
    await moveStock({ itemId: id, kind: 'adjust', amount: 7.5, reason: 'جرد' })
    const sum = (await getMovements(id)).reduce((t, m) => t + m.delta, 0)
    expect(sum).toBe(7.5)
    expect(await peek(`inventory/${id}`)).toMatchObject({ quantity: 7.5 })
  })

  it.each([[0], [-3], ['abc'], [6]])('refuses taking %s out of 5', async bad => {
    const id = await saveItem(null, GEL)
    await expect(moveStock({ itemId: id, kind: 'out', amount: bad })).rejects.toThrow()
    expect(await peek(`inventory/${id}`)).toMatchObject({ quantity: 5 })
  })

  it('a correction needs a reason and an actual change', async () => {
    const id = await saveItem(null, GEL)
    await expect(moveStock({ itemId: id, kind: 'adjust', amount: 3 })).rejects.toThrow(/سبب/)
    await expect(moveStock({ itemId: id, kind: 'adjust', amount: 5, reason: 'جرد' })).rejects.toThrow(/زي ما هي/)
  })

  it('a purchase goes to the books, unless the month is locked — then nothing moves', async () => {
    const id = await saveItem(null, GEL)
    expect(await moveStock({ itemId: id, kind: 'in', amount: 10, expense: { amount: 200 } })).toBeNull()
    expect(await all('expenses')).toMatchObject([{ category: 'supplies', amount: 200, branch: 'laser' }])
    await seed(`monthly_closings/${monthKey()}`, { month: monthKey(), branch: 'laser', locked: true })
    await expect(moveStock({ itemId: id, kind: 'in', amount: 1, expense: { amount: 20 } })).rejects.toThrow(/مقفولة/)
    expect(await peek(`inventory/${id}`)).toMatchObject({ quantity: 15 })
  })

  it('a deleted item takes no more movements', async () => {
    const id = await saveItem(null, GEL)
    await deleteItem(id)
    await expect(moveStock({ itemId: id, kind: 'in', amount: 1 })).rejects.toThrow(/اتمسح/)
  })
})

describe('devices', () => {
  const CANDELA: DeviceInput = {
    name: 'كانديلا', branch: 'laser', status: 'active', shots_count: 1000,
    lamp_started_at_shots: 200, lamp_life_shots: 5000,
  }

  it('the counter only climbs, and an edit leaves it alone', async () => {
    const id = await saveDevice(null, CANDELA)
    await setDeviceCounter(id, '١٥٠٠')
    await expect(setDeviceCounter(id, 1499)).rejects.toThrow(/مينفعش يقل/)
    await saveDevice(id, { ...CANDELA, name: 'كانديلا ٢', shots_count: 5 })
    expect(await peek(`devices/${id}`)).toMatchObject({ shots_count: 1500, name: 'كانديلا ٢' })
    await expect(updateDoc(doc(db, 'devices', id), { shots_count: 1 })).rejects.toMatchObject(DENIED)
  })

  it('refuses a lamp fitted in the future of the counter, and upside-down dates', async () => {
    await expect(saveDevice(null, { ...CANDELA, lamp_started_at_shots: 1001 })).rejects.toThrow(/أكبر من عداد/)
    await expect(saveDevice(null, { ...CANDELA, last_maintenance: inDays(1) })).rejects.toThrow(/لسه مجاش/)
    await expect(saveDevice(null, { ...CANDELA, last_maintenance: inDays(-2), next_maintenance: inDays(-5) })).rejects.toThrow(/بعد آخر/)
  })

  it('a new lamp starts from the counter, a fault stops the machine, a service brings it back', async () => {
    const id = await saveDevice(null, CANDELA)
    await addDeviceLog({ deviceId: id, kind: 'lamp_change', date: todayISO(), description: 'لمبة جديدة' })
    expect(await peek(`devices/${id}`)).toMatchObject({ lamp_started_at_shots: 1000 })
    await addDeviceLog({ deviceId: id, kind: 'fault', date: todayISO(), description: 'مش بيبرد', changeStatus: true })
    expect(await peek(`devices/${id}`)).toMatchObject({ status: 'maintenance' })
    await addDeviceLog({
      deviceId: id, kind: 'maintenance', date: todayISO(), description: 'اتصلّح', changeStatus: true, nextMaintenance: inDays(90),
    })
    expect(await peek(`devices/${id}`)).toMatchObject({ status: 'active', last_maintenance: todayISO(), next_maintenance: inDays(90) })
    const logs = await getDeviceLogs(id)
    expect(logs).toHaveLength(3)
    expect(logs.every(l => l.shots_at === 1000)).toBe(true)
  })

  it('an old visit entered late does not overwrite a newer one', async () => {
    const id = await saveDevice(null, { ...CANDELA, last_maintenance: inDays(-1), next_maintenance: inDays(60) })
    await addDeviceLog({ deviceId: id, kind: 'maintenance', date: inDays(-30), description: 'زيارة قديمة' })
    expect(await peek(`devices/${id}`)).toMatchObject({ last_maintenance: inDays(-1), next_maintenance: inDays(60) })
  })

  it('the repair bill goes to expenses; a locked month stops the lot', async () => {
    const id = await saveDevice(null, CANDELA)
    const log = { deviceId: id, kind: 'maintenance' as const, date: todayISO(), description: 'صيانة دورية', cost: 750, asExpense: true }
    expect(await addDeviceLog(log)).toBeNull()
    expect(await all('expenses')).toMatchObject([{ category: 'maintenance', amount: 750 }])
    await seed(`monthly_closings/${monthKey()}`, { month: monthKey(), branch: 'laser', locked: true })
    await expect(addDeviceLog(log)).rejects.toThrow(/مقفولة/)
    await expect(addDeviceLog({ ...log, cost: 0 })).rejects.toThrow(/أكبر من صفر/)
    expect(await getDeviceLogs(id)).toHaveLength(1)
    expect(await addDeviceLog({ ...log, asExpense: false })).toBeNull()
  })

  it('refuses future dates and empty descriptions; the assistant can not manage devices', async () => {
    const id = await saveDevice(null, CANDELA)
    await expect(addDeviceLog({ deviceId: id, kind: 'note', date: inDays(1), description: 'حاجة' })).rejects.toThrow(/مجاش/)
    await expect(addDeviceLog({ deviceId: id, kind: 'note', date: todayISO(), description: ' ' })).rejects.toThrow(/وصف/)
    await login('desk')
    await expect(saveDevice(null, CANDELA)).rejects.toMatchObject(DENIED)
    await expect(deleteDevice(id)).rejects.toMatchObject(DENIED)
    await expect(addDeviceLog({ deviceId: id, kind: 'lamp_change', date: todayISO(), description: 'لمبة' })).rejects.toMatchObject(DENIED)
  })
})

describe('the team', () => {
  const NEW = { name: 'هنا', phone: '01012345678', role: 'staff' as const, password: 'secret-123' }
  const freshEmail = () => `m${Date.now()}${Math.floor(Math.random() * 1e6)}@test.local`
  beforeEach(() => login('owner'))

  it('opens a working login without moving the owner off her session', async () => {
    const email = freshEmail()
    const uid = await createTeamMember({ ...NEW, email })
    expect(auth.currentUser?.uid).toBe(uids.owner)
    expect(await peek(`users/${uid}`)).toMatchObject({ role: 'staff', phone: '+201012345678', is_active: true, email })
    expect(await all('audit_log')).toMatchObject([{ action: 'member.create', actor_id: uids.owner }])
    await expect(createTeamMember({ ...NEW, email: email.toUpperCase() })).rejects.toThrow(/متسجّل/)
  })

  it.each([
    [{ password: '1234567' }, /8/], [{ email: 'nope' }, /إيميل/], [{ phone: '123' }, /التليفون/], [{ name: ' ' }, /الاسم/],
  ])('refuses %o', async (bad, why) => {
    await expect(createTeamMember({ ...NEW, email: freshEmail(), ...bad })).rejects.toThrow(why)
  })

  it('takes the login back when the profile can not be written', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const email = freshEmail()
    await login('doctor') // may not write profiles
    await expect(createTeamMember({ ...NEW, email })).rejects.toThrow(/المدير العام/)
    await expect(signInWithEmailAndPassword(auth, email, NEW.password)).rejects.toMatchObject({ code: /user-not-found|invalid-credential/ })
    await login('owner')
    await createTeamMember({ ...NEW, email }) // the email is free again
    vi.restoreAllMocks()
  })

  it('the owner can not demote, disable or delete herself — in the service or past it', async () => {
    await expect(updateTeamMember(uids.owner, { name: 'أنا', role: 'admin' })).rejects.toThrow(/صلاحيتك/)
    await expect(setTeamMemberActive(uids.owner, false)).rejects.toThrow(/حسابك/)
    await expect(deleteTeamMember(uids.owner)).rejects.toThrow(/حسابك/)
    await expect(updateDoc(doc(db, 'users', uids.owner), { role: 'admin' })).rejects.toMatchObject(DENIED)
    await updateTeamMember(uids.owner, { name: 'اسم جديد', role: 'super_admin' })
  })

  it('a disabled owner has no say left, so one always remains', async () => {
    await seed(`users/${uids.doctor}`, { uid: uids.doctor, name: 'doctor', role: 'super_admin', is_active: true, deleted_at: null })
    await setTeamMemberActive(uids.doctor, false)
    await login('doctor')
    await expect(setTeamMemberActive(uids.owner, false)).rejects.toThrow()
    expect(await peek(`users/${uids.owner}`)).toMatchObject({ is_active: true })
  })

  it('a partner can not touch the team', async () => {
    await login('doctor')
    await expect(updateTeamMember(uids.desk, { name: 'desk', role: 'super_admin' })).rejects.toThrow(/المدير العام/)
  })

  it('a deleted account is offered back instead of blocking the email', async () => {
    const email = freshEmail()
    const uid = await createTeamMember({ ...NEW, email })
    await deleteTeamMember(uid)
    await expect(createTeamMember({ ...NEW, email })).rejects.toBeInstanceOf(DeletedMemberError)
    await restoreTeamMember(uid, { ...NEW, role: 'admin' })
    expect(await peek(`users/${uid}`)).toMatchObject({ role: 'admin', is_active: true, deleted_at: null })
  })

  it('sends reset links to real mailboxes only', async () => {
    expect(hasRealEmail({ email: 'a@team.reem-emam.app' })).toBe(false)
    expect(hasRealEmail({})).toBe(false)
    await expect(sendTeamPasswordReset({ email: undefined })).rejects.toThrow(/إيميل حقيقي/)
    await sendTeamPasswordReset({ email: 'desk@test.local' })
  })
})

describe('the catalogue', () => {
  const NEW = { name: 'بيكو', duration_minutes: 30, price: 800, branch: 'laser' as const }
  beforeEach(() => login('owner'))

  it.each([[4], [181], [12.5], ['abc']])('refuses %s minutes', async bad => {
    await expect(saveService(null, { ...NEW, duration_minutes: bad })).rejects.toThrow(/مدة/)
  })

  it('refuses a twin where it counts, and a zero price', async () => {
    await expect(saveService(null, { ...NEW, name: ' ليزر ' })).rejects.toThrow(/بنفس الاسم/)
    await saveService(null, { ...NEW, name: 'ليزر', branch: 'consult' })
    await expect(saveService(null, { ...NEW, name: 'كانديلا', parent_id: 'laser' })).rejects.toThrow(/بنفس الاسم/)
    await expect(saveService(null, { ...NEW, price: 0 })).rejects.toThrow(/صفر/)
    await expect(saveService(null, { ...NEW, parent_id: 'candela' })).rejects.toThrow(/رئيسية/)
  })

  it('hides, moves and deletes a service with its types', async () => {
    await setServiceVisible('laser', false)
    expect([await peek('services/laser'), await peek('services/candela')]).toMatchObject([{ is_active: false }, { is_active: false }])
    await saveService('laser', { name: 'ليزر', duration_minutes: 30, price: 500, branch: 'consult' })
    expect(await peek('services/candela')).toMatchObject({ branch: 'consult' })
    await deleteService('laser')
    expect((await getServices()).map(s => s.id).sort()).toEqual(['consult', 'hour', 'long'])
  })

  it('will not delete what is in use without the numbers being seen, or if they grew', async () => {
    await seedBooking('r1', { date: inDays(3) })
    await seedBooking('r2', { date: inDays(3), status: 'cancelled' })
    await seedBooking('r3', { date: inDays(-3) })
    await seed('packages/t', { name: 'باكدچ', branch: 'laser', service_ids: ['laser'], sessions: 3, price: 900, is_active: true, deleted_at: null })
    const seen = await serviceUsage('laser')
    expect(seen).toEqual({ bookings: 1, packages: 0, templates: 1 })
    await expect(deleteService('laser')).rejects.toThrow(/مستخدمة/)
    await seedBooking('r4', { date: inDays(4) })
    await expect(deleteService('laser', seen)).rejects.toThrow(/2 حجز/)
    await expect(saveService('laser', { ...NEW, name: 'ليزر', branch: 'consult' })).rejects.toThrow(/تتنقل/)
    await deleteService('laser', await serviceUsage('laser'))
    expect(await peek('services/candela')).toMatchObject({ is_active: false })
  })

  it('a partner can not edit it, and nothing is left half-changed', async () => {
    await login('doctor')
    await expect(setServiceVisible('laser', false)).rejects.toMatchObject(DENIED)
    invalidateServices()
    expect((await getServices()).every(s => s.is_active)).toBe(true)
  })
})

describe('reading it back', () => {
  it('pages the trail newest first, with filters, and never repeats a line', async () => {
    for (let i = 0; i < 120; i++) {
      await seed(`audit_log/a${i}`, {
        action: i % 40 === 0 ? 'payment.void' : 'session.close', entity: 'x', entity_id: 'x', summary: `س${i}`,
        actor_id: i % 2 ? 'u1' : 'u2', actor_name: 'م', at: new Date(2026, 0, 1, 0, i),
      })
    }
    const seen: string[] = []
    let page = await getAuditPage()
    expect(page.rows[0].id).toBe('a119')
    seen.push(...page.rows.map(r => r.id))
    while (!page.done) { page = await getAuditPage({}, page.cursor); seen.push(...page.rows.map(r => r.id)) }
    expect(new Set(seen).size).toBe(120)
    expect(seen).toHaveLength(120)
    expect((await getAuditPage({ action: 'payment.void' })).rows.map(r => r.id)).toEqual(['a80', 'a40', 'a0'])
    expect((await getAuditPage({ action: 'payment.void', actorId: 'u1' })).rows).toEqual([])
    await login('desk')
    await expect(getAuditPage()).rejects.toMatchObject(DENIED)
  })

  it('gathers a period with packages sold before it, and only what is due', async () => {
    const pkg = {
      client_id: 'sara', client_name: 'سارة', template_id: 't', name: 'ب', branch: 'laser', service_ids: ['laser'],
      sessions_total: 6, sessions_used: 1, price: 3000, paid_amount: 1000, payment_status: 'partial',
      sold_at: inDays(-100), expires_at: inDays(5), status: 'active', deleted_at: null,
    }
    await seed('client_packages/p1', pkg)
    await seed('client_packages/p2', { ...pkg, sessions_used: 6, status: 'finished', payment_status: 'paid' })
    await seedBooking('r1', { status: 'completed', package_id: 'p1' })
    await seed('clients/new', { name: 'جديدة', phone: '+201212345678', created_at: new Date(), deleted_at: null })
    await seed('follow_ups/f1', { status: 'open', due_date: todayISO() })
    await seed('follow_ups/f2', { status: 'open', due_date: inDays(1) })
    await seed('follow_ups/f3', { status: 'done', due_date: todayISO() })
    const d = await getAnalyticsData({ from: inDays(-7), to: todayISO() })
    expect(d.sold).toEqual([])
    expect([...d.packages.keys()]).toEqual(['p1'])
    expect(d.unsettledPackages.map(p => p.id)).toEqual(['p1'])
    expect(d.newClients).toEqual(new Set(['new']))
    expect((await getExpiringPackages()).map(p => p.id)).toEqual(['p1'])
    expect((await getDueFollowUps()).map(f => f.id)).toEqual(['f1'])
  })

  it('the trail can not be forged under someone else\'s name', async () => {
    await expect(setDoc(doc(db, 'audit_log/x'), { action: 'a', summary: 's', actor_id: uids.owner })).rejects.toMatchObject(DENIED)
  })
})
