import { appendFileSync } from 'node:fs'
import { beforeAll, beforeEach, it } from 'vitest'
import * as h from './helpers'
import { closeSession, createPayment, reopenSession, refundReservation, voidPayment } from '../../src/services/payments'
import { sellPackage, cancelPackage, getPackageTemplates } from '../../src/services/packages'
import { saveBooking, confirmReservation, setReservationStatus, requestBooking } from '../../src/services/booking'
import { saveCashClosing, getCashDay } from '../../src/services/cash'
import { getExpenses, softDeleteExpense, updateClient, getServices, getPayments } from '../../src/services/firestore'
import { getSlotUsage } from '../../src/services/availability'
import { getClientPackages } from '../../src/services/packages'
import { saveTreatment } from '../../src/services/clinical'
import { missedWithoutReturn } from '../../src/utils/deskQueues'
import { todayISO } from '../../src/utils/formatters'
beforeAll(h.startEnv); beforeEach(async () => { await h.reset(); await h.login('doctor') })
const A = (w: h.Who) => ({ uid: h.uids[w], name: w }) as never
const say = (...x: unknown[]) => appendFileSync('C:/Users/feras/AppData/Local/Temp/claude/s/490740901629/scratchpad/probe.txt', x.map(v => typeof v === 'string' ? v : JSON.stringify(v)).join(' ') + '\n')
const tr = async (n: string, f: () => Promise<unknown>) => { try { const r = await f(); say(n, 'ALLOWED', r ?? '') ; return r } catch (e) { say(n, 'REFUSED', (e as Error).message.slice(0, 200)) } }
const tpl = (x = {}) => h.seed('packages/six', { name: 'ست', branch: 'laser', service_ids: ['laser'], sessions: 2, price: 1000, validity_days: 30, is_active: true, deleted_at: null, ...x })
const sell = async (pay = 1000) => sellPackage({ client: h.SARA, template: (await getPackageTemplates())[0], price: 1000, payment: pay ? { amount: pay, method: 'cash' } : null, actor: A('doctor') })
const day = todayISO()

it('A drawer expense deleted from accounting, then corrected', async () => {
  const base = { date: day, branch: 'laser' as const, opening: 500, counted: 400, expenseOut: 100, expenseNote: 'مياه', actor: A('doctor') }
  await saveCashClosing(base)
  const e = (await getExpenses())[0]
  await tr('A1 delete drawer expense', () => softDeleteExpense(e.id, A('doctor')))
  say('A2 closing still says spent', (await getCashDay(day, 'laser')).closing?.expense_out, 'expenses live', (await getExpenses()).length)
  await tr('A3 correct 100->150', () => saveCashClosing({ ...base, expenseOut: 150, counted: 350, correct: { reason: 'تصحيح' } }))
  say('A4 closing', (await getCashDay(day, 'laser')).closing?.expense_out, 'live expenses', (await getExpenses()).map(x => x.amount))
})
it('B rename client reaches packages', async () => {
  await tpl(); await sell(); await updateClient('sara', { name: 'سارة الجديدة', phone: '01012345678' })
  say('B package name', (await getClientPackages('sara'))[0].client_name)
})
it('C deposit then change to cheaper service', async () => {
  await h.seedBooking('b', { service_id: 'hour', duration_minutes: 60 })
  await createPayment({ reservation_id: 'b', amount: 900, method: 'cash', actor: A('desk') })
  await tr('C1 move to 500 service', async () => saveBooking({ id: 'b', client: h.SARA, serviceId: 'candela', date: day, time: '10:00', services: await getServices(), actor: A('desk') }))
  await tr('C2 close at 500', () => closeSession({ reservationId: 'b', total: 500, actor: A('desk') }))
})
it('D past request confirm', async () => {
  await h.seedBooking('p', { client_id: null, status: 'pending', booked_by: 'client', date: h.inDays(-5) })
  await tr('D confirm request 5 days old', async () => confirmReservation({ id: 'p', ...(await h.peek('reservations/p')) } as never, A('desk')).then(() => ''))
})
it('E skipped drawer day', async () => {
  await saveCashClosing({ date: h.inDays(-2), branch: 'laser', opening: 0, counted: 0, actor: A('doctor') })
  await h.seedBooking('b', { date: h.inDays(-1) }); await createPayment({ reservation_id: 'b', amount: 300, method: 'cash', date: h.inDays(-1), actor: A('doctor') })
  const d = await getCashDay(day, 'laser'); say('E today system', d.system, 'previous', d.previous?.date, d.previous?.counted_cash, 'real drawer holds 300')
  await tr('E close with real 300 no note', () => saveCashClosing({ date: day, branch: 'laser', opening: d.previous!.counted_cash, counted: 300, actor: A('doctor') }))
})
it('F package flows', async () => {
  await tpl(); const id = await sell(300); const services = await getServices()
  for (const b of ['b1', 'b2']) { await h.seedBooking(b, { time: b === 'b1' ? '10:00' : '11:00' }); await closeSession({ reservationId: b, total: 0, packageId: id, services, actor: A('desk') }) }
  say('F after both used, unpaid 700:', (await getClientPackages('sara')).map(p => [p.status, p.sessions_used, p.paid_amount]))
  await tr('F cancel used+unpaid package', () => cancelPackage({ id, reason: 'تجربة', actor: A('doctor') }))
  say('F debt after', (await getClientPackages('sara')).map(p => [p.status, p.price, p.paid_amount]))
  await tr('F reopen session of cancelled package', () => reopenSession('b1', 'غلط', A('doctor')))
  say('F used', (await getClientPackages('sara')).map(p => [p.status, p.sessions_used]))
})
it('G no-show with deposit, returned, refund after noshow, pay on no-show', async () => {
  await h.seedBooking('b'); await createPayment({ reservation_id: 'b', amount: 200, method: 'cash', actor: A('desk') })
  await setReservationStatus({ id: 'b', to: 'no_show', actor: A('desk') })
  await tr('G pay on no_show', () => createPayment({ reservation_id: 'b', amount: 100, method: 'cash', actor: A('desk') }).then(() => ''))
  await tr('G refund', () => refundReservation({ reservationId: 'b', amount: 300, method: 'cash', reason: 'رجوع', actor: A('doctor') }))
})
it('H full refund on closed session', async () => {
  await h.seedBooking('b'); await closeSession({ reservationId: 'b', total: 500, payment: { amount: 200, method: 'cash' }, actor: A('desk') })
  await refundReservation({ reservationId: 'b', amount: 200, method: 'cash', reason: 'مش راضية', actor: A('doctor') })
  const r = await h.peek('reservations/b'); say('H after refunding all she paid (200 of 500):', r?.price_at_booking, r?.paid_amount, r?.payment_status)
})
it('I missed list with sold-later/ cancelled', async () => {
  const mk = (id: string, status: string, date: string) => ({ id, status, date, time: '10:00', client_id: 'sara' }) as never
  say('I', missedWithoutReturn([mk('a', 'no_show', h.inDays(-3)), mk('b', 'cancelled', h.inDays(2))], new Set(), h.inDays(-30)).map(r => r.id))
})
it('J reopen then void, discount, zero price', async () => {
  await h.seedBooking('b'); await closeSession({ reservationId: 'b', total: 500, payment: { amount: 500, method: 'cash' }, actor: A('desk') })
  await reopenSession('b', 'غلط', A('doctor')); await tr('J close at 300 w/500 deposit', () => closeSession({ reservationId: 'b', total: 300, actor: A('doctor') }))
  const p = (await getPayments())[0]; await tr('J void', () => voidPayment(p.id, 'غلطة', A('doctor')))
  await tr('J discount bigger than list, total 0', () => closeSession({ reservationId: 'b', total: 0, discount: 99999, discountReason: 'هدية', actor: A('desk') }))
  say('J', (await h.peek('reservations/b'))?.payment_status)
})
it('K sheet reminder survives a reopened/no-show booking; late sheet', async () => {
  await h.seed('clients/sara', { name: 'سارة', phone: '+201012345678', deleted_at: null, medical: { fitzpatrick: 3, updated_at: new Date() } })
  await h.seedBooking('b', { date: h.inDays(-20) })
  await saveTreatment({ clientId: 'sara', reservationId: 'b', date: h.inDays(-20), device_id: null, areas: [{ area: 'الوش' }], reaction: 'none', next_session_days: 10, acknowledged: [], actor: A('desk') } as never)
  const f = await h.peek('follow_ups/treatment_b'); say('K due', f?.due_date, 'today', day)
  await tr('K no_show on a visit that has a sheet', () => setReservationStatus({ id: 'b', to: 'no_show', actor: A('desk') }))
  await h.seedBooking('c', { time: '12:00' })
  await saveTreatment({ clientId: 'sara', reservationId: 'c', date: day, device_id: null, areas: [{ area: 'الوش' }], reaction: 'none', next_session_days: 30, acknowledged: [], actor: A('desk') } as never)
  say('K after a newer session: old reminder', (await h.peek('follow_ups/treatment_b'))?.status, 'new', (await h.peek('follow_ups/treatment_c'))?.status)
})
it('L cancelled request frees mirror; no-show frees', async () => {
  await h.login(null)
  await requestBooking({ name: 'ندى', phone: '01099999999', serviceId: 'hour', date: h.inDays(3), time: '10:00', services: await getServices() })
  await h.login('desk'); const u = await getSlotUsage(h.inDays(3)); say('L used', u)
})
