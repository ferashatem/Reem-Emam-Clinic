import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { Timestamp, collection, doc, getDocs, updateDoc } from 'firebase/firestore'
import { db } from '../../src/services/firebase'
import {
  archiveClient, deleteTreatment, getConsents, getTreatmentByReservation, getTreatmentsByClient,
  revokeConsent, saveConsent, saveMedicalProfile, saveSessionReport, saveTreatment,
} from '../../src/services/clinical'
import type { TreatmentInput } from '../../src/services/clinical'
import { todayISO } from '../../src/utils/formatters'
import { inDays, login, peek, reset, seed, seedBooking, startEnv, uids } from './helpers'

const NOW = () => Timestamp.now()
const SAFE = () => ({ fitzpatrick: 3, updated_at: NOW() })

beforeAll(startEnv)
beforeEach(async () => {
  await reset()
  await seed('clients/sara', { name: 'سارة', phone: '+201012345678', deleted_at: null, medical: SAFE() })
  const device = { branch: 'laser', lamp_started_at_shots: 0, lamp_life_shots: 0, deleted_at: null }
  await seed('devices/candela', { ...device, name: 'كانديلا', status: 'active', shots_count: 1000 })
  await seed('devices/alex', { ...device, name: 'أليكس', status: 'active', shots_count: 50 })
  await seed('devices/broken', { ...device, name: 'عطلان', status: 'maintenance', shots_count: 7 })
  await seedBooking('r1')
  await login('desk')
})

const sheet = (extra: Partial<TreatmentInput> = {}): TreatmentInput => ({
  clientId: 'sara', reservationId: 'r1', date: todayISO(), device_id: 'candela',
  areas: [{ area: 'الإبط', fluence: '18', shots: '200' }, { area: 'الشنب', shots: 100 }],
  reaction: 'none', acknowledged: [], ...extra,
})
const counter = async (id = 'candela') => (await peek(`devices/${id}`))?.shots_count

describe('saveTreatment', () => {
  it('the assistant saves a sheet; the counter and the reminder move with it', async () => {
    const { id, counterKept } = await saveTreatment(sheet({ next_session_days: '30' }))
    expect(counterKept).toBe(false)
    expect(await peek(`treatments/${id}`)).toMatchObject({
      total_shots: 300, operator_id: uids.desk, device_name: 'كانديلا', client_name: 'سارة', fitzpatrick: 3,
    })
    expect(await peek('devices/candela')).toMatchObject({ shots_count: 1300, last_treatment_id: id })
    expect(await peek(`follow_ups/treatment_${id}`)).toMatchObject({
      due_date: inDays(30), source: 'treatment', status: 'open', client_phone: '+201012345678',
    })
    expect((await getTreatmentByReservation('r1'))?.id).toBe(id)
  })

  it('makes no reminder when no next session was set', async () => {
    const { id } = await saveTreatment(sheet())
    expect(await peek(`follow_ups/treatment_${id}`)).toBeUndefined()
  })

  it('refuses a machine that is not working, and leaves nothing behind', async () => {
    await expect(saveTreatment(sheet({ device_id: 'broken' }))).rejects.toThrow(/مش شغال/)
    await expect(saveTreatment(sheet({ device_id: 'ghost' }))).rejects.toThrow(/مش موجود/)
    expect(await getTreatmentsByClient('sara')).toEqual([])
    expect(await counter('broken')).toBe(7)
  })

  it('one visit, one sheet — even when two people save at once', async () => {
    const both = await Promise.allSettled([saveTreatment(sheet()), saveTreatment(sheet())])
    expect(both.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    await expect(saveTreatment(sheet())).rejects.toThrow(/قبل كده/)
    expect(await counter()).toBe(1300)
  })

  it('two sheets on the same machine at once both reach the counter', async () => {
    await seedBooking('r2', { time: '11:00' })
    await Promise.all([saveTreatment(sheet()), saveTreatment(sheet({ reservationId: 'r2' }))])
    expect(await counter()).toBe(1600)
  })

  it.each<[string, Partial<TreatmentInput>]>([
    ['no areas', { areas: [] }],
    ['an unnamed area', { areas: [{ area: ' ' }] }],
    ['a slipped decimal', { areas: [{ area: 'x', fluence: 1800 }] }],
    ['a future date', { date: '2099-01-01' }],
    ['a date that is not the visit\'s', { date: inDays(-3) }],
    ['a bad date', { date: '2026-02-31' }],
    ['"other" with no words', { reaction: 'other' }],
    ['zero days', { next_session_days: 0 }],
    ['another patient\'s booking', { clientId: 'mona', acknowledged: ['missing'] }],
    ['no such patient', { clientId: 'ghost' }],
    ['no such booking', { reservationId: 'ghost' }],
  ])('refuses %s', async (_, bad) => {
    await expect(saveTreatment(sheet(bad))).rejects.toThrow(/[\u0600-\u06FF]/)
    expect(await counter()).toBe(1000)
  })

  it.each(['cancelled', 'no_show', 'pending'])('refuses a %s booking', async status => {
    await seedBooking('r1', { status })
    await expect(saveTreatment(sheet())).rejects.toThrow()
  })

  it('needs every stop alert acknowledged, and records who did', async () => {
    await seed('clients/sara', {
      name: 'سارة', phone: '+201012345678', deleted_at: null,
      medical: { ...SAFE(), pregnant: true, epilepsy: true, diabetes: true },
    })
    await expect(saveTreatment(sheet())).rejects.toThrow(/راجعتي/)
    await expect(saveTreatment(sheet({ acknowledged: ['pregnant'] }))).rejects.toThrow(/صرع/)
    const { id } = await saveTreatment(sheet({ acknowledged: ['pregnant', 'epilepsy'] }))
    const ack = (await peek(`treatments/${id}`))?.safety_ack
    expect(ack).toMatchObject({ by: uids.desk })
    expect(ack.alerts.map((a: { key: string }) => a.key).sort()).toEqual(['epilepsy', 'pregnant'])
    // Correcting it later doesn't ask again for what was already read.
    await saveTreatment(sheet({ id, notes: 'x' }))
  })

  it('asks for acknowledgement when nobody filled the medical file', async () => {
    await seedBooking('m1', { client_id: 'mona' })
    const m = { clientId: 'mona', reservationId: 'm1' }
    await expect(saveTreatment(sheet(m))).rejects.toThrow(/الملف الطبي/)
    await saveTreatment(sheet({ ...m, acknowledged: ['missing'] }))
  })
})

describe('the reminder an earlier sheet left', () => {
  const past = inDays(-30)
  const status = async (id: string) => (await peek(`follow_ups/treatment_${id}`))?.status
  beforeEach(async () => {
    await seedBooking('old', { date: past })
    await seedBooking('legs', { date: past, time: '12:00' })
    await saveTreatment(sheet({ reservationId: 'old', date: past, next_session_days: 28 }))
    await saveTreatment(sheet({ reservationId: 'legs', date: past, next_session_days: 28, areas: [{ area: 'الساقين' }] }))
  })

  it('is done once she comes for the same areas, and the others stay open', async () => {
    await saveTreatment(sheet({ next_session_days: 30 }))
    expect([await status('old'), await status('legs'), await status('r1')]).toEqual(['done', 'open', 'open'])
  })

  it('stays when only some of its areas were treated', async () => {
    await saveTreatment(sheet({ areas: [{ area: 'الإبط' }] }))
    expect(await status('old')).toBe('open')
  })
})

describe('editing a sheet', () => {
  const shots = (n: number) => ({ areas: [{ area: 'الإبط', shots: n }] })

  it('adds only the difference, never lowers, never counts a shot twice', async () => {
    const { id } = await saveTreatment(sheet(shots(300)))
    expect(await saveTreatment(sheet({ id, ...shots(450) }))).toMatchObject({ counterKept: false })
    expect(await counter()).toBe(1450)
    expect(await saveTreatment(sheet({ id, ...shots(100) }))).toMatchObject({ counterKept: true })
    expect(await counter()).toBe(1450)
    expect(await peek(`treatments/${id}`)).toMatchObject({ total_shots: 100 })
    // Back up to where it was: those shots are on the counter already.
    await saveTreatment(sheet({ id, ...shots(460) }))
    expect(await counter()).toBe(1460)
  })

  it('moves to another machine: the new one counts, the old one keeps', async () => {
    const { id } = await saveTreatment(sheet(shots(300)))
    expect(await saveTreatment(sheet({ id, device_id: 'alex', ...shots(300) }))).toMatchObject({ counterKept: true })
    expect([await counter(), await counter('alex')]).toEqual([1300, 350])
    await expect(saveTreatment(sheet({ id, device_id: 'broken' }))).rejects.toThrow(/مش شغال/)
  })

  it('still opens after its machine goes to maintenance', async () => {
    const { id } = await saveTreatment(sheet())
    const device = await peek('devices/candela')
    await seed('devices/candela', { ...device, status: 'maintenance' })
    await saveTreatment(sheet({ id, notes: 'بعد يومين' }))
    expect(await peek(`treatments/${id}`)).toMatchObject({ notes: 'بعد يومين' })
  })

  it('moves the reminder, drops it, and leaves a finished one alone', async () => {
    const { id } = await saveTreatment(sheet({ next_session_days: 30 }))
    const path = `follow_ups/treatment_${id}`
    await saveTreatment(sheet({ id, next_session_days: 45 }))
    expect(await peek(path)).toMatchObject({ due_date: inDays(45), status: 'open' })
    await saveTreatment(sheet({ id }))
    expect(await peek(path)).toMatchObject({ status: 'dismissed' })
    await saveTreatment(sheet({ id, next_session_days: 20 }))
    expect(await peek(path)).toMatchObject({ due_date: inDays(20), status: 'open' })
    await updateDoc(doc(db, path), { status: 'done' })
    await saveTreatment(sheet({ id, next_session_days: 60 }))
    expect(await peek(path)).toMatchObject({ due_date: inDays(20), status: 'done' })
  })

  it('refuses to overwrite what someone else changed meanwhile', async () => {
    const { id } = await saveTreatment(sheet())
    const basedOn = (await peek(`treatments/${id}`))?.updated_at
    await saveTreatment(sheet({ id, notes: 'أول', basedOn }))
    await expect(saveTreatment(sheet({ id, notes: 'تاني', basedOn }))).rejects.toThrow(/شاشة تانية/)
  })

  it('the assistant edits her own sheets only; a partner edits any', async () => {
    await login('doctor')
    const { id } = await saveTreatment(sheet())
    await login('desk')
    await expect(saveTreatment(sheet({ id, notes: 'x' }))).rejects.toMatchObject({ code: 'permission-denied' })
    await login('owner')
    await saveTreatment(sheet({ id, notes: 'x' }))
    expect(await peek(`treatments/${id}`)).toMatchObject({ operator_id: uids.doctor, updated_by: uids.owner })
  })
})

describe('deleting a sheet', () => {
  it('is for partners, keeps the counter, and lets the visit have a new one', async () => {
    const { id } = await saveTreatment(sheet({ next_session_days: 30 }))
    await expect(deleteTreatment(id)).rejects.toMatchObject({ code: 'permission-denied' })
    await login('doctor')
    await deleteTreatment(id)
    await expect(deleteTreatment(id)).rejects.toThrow(/اتمسح/)
    expect(await counter()).toBe(1300)
    expect(await peek(`follow_ups/treatment_${id}`)).toMatchObject({ status: 'dismissed' })
    expect(await getTreatmentByReservation('r1')).toBeNull()

    await login('desk')
    const again = await saveTreatment(sheet())
    expect(again.id).not.toBe(id)
    await expect(saveTreatment(sheet())).rejects.toThrow(/قبل كده/)
  })
})

describe('saveMedicalProfile', () => {
  it('the assistant fills it in, signed and dated', async () => {
    await saveMedicalProfile('sara', { fitzpatrick: '4', pregnant: true, allergies: ' بنسلين ' }, { uid: 'x', name: 'هبة' })
    expect((await peek('clients/sara'))?.medical).toMatchObject({
      fitzpatrick: 4, pregnant: true, epilepsy: false, allergies: 'بنسلين',
      updated_by: uids.desk, updated_by_name: 'هبة',
    })
  })

  it('refuses a skin type that does not exist, and a missing file', async () => {
    for (const fitzpatrick of [0, 7, 2.5, 'x']) {
      await expect(saveMedicalProfile('sara', { fitzpatrick })).rejects.toThrow(/نوع البشرة/)
    }
    await expect(saveMedicalProfile('ghost', {})).rejects.toThrow(/مش موجود/)
  })

  it('does not wipe answers saved since the form was opened', async () => {
    const opened = (await peek('clients/sara'))?.medical.updated_at
    await saveMedicalProfile('sara', { pregnant: true }, null, opened)
    await expect(saveMedicalProfile('sara', { pregnant: false }, null, opened)).rejects.toThrow(/شاشة تانية/)
    expect((await peek('clients/sara'))?.medical.pregnant).toBe(true)
  })
})

describe('consents', () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgo='
  const consent = {
    clientId: 'sara', title: 'موافقة ليزر', body: 'أوافق على عمل جلسات الليزر بعد شرح كل المخاطر',
    signerName: 'سارة', signature: PNG as string | null,
  }

  it('keeps the exact text she signed', async () => {
    const id = await saveConsent(consent)
    expect(await getConsents('sara')).toMatchObject([
      { id, body: consent.body, signature: PNG, signed_date: todayISO(), revoked_at: null, created_by: uids.desk },
    ])
  })

  it.each([
    ['no signature', { signature: null }], ['an empty one', { signature: 'data:,' }],
    ['something else', { signature: 'data:image/svg+xml;base64,AAAA' }],
    ['a huge one', { signature: `data:image/png;base64,${'A'.repeat(300_001)}` }],
    ['no signer', { signerName: ' ' }], ['no title', { title: '' }], ['no text', { body: 'ok' }],
    ['text too long to keep', { body: 'ا'.repeat(10_001) }], ['no patient', { clientId: 'ghost' }],
  ])('refuses %s', async (_, bad) => {
    await expect(saveConsent({ ...consent, ...bad })).rejects.toThrow(/[\u0600-\u06FF]/)
    expect(await getConsents('sara')).toEqual([])
  })

  it('is revoked by a partner, once, with a reason, and never edited', async () => {
    const id = await saveConsent(consent)
    await expect(revokeConsent(id, 'طلبت كده')).rejects.toMatchObject({ code: 'permission-denied' })
    await login('doctor')
    await expect(revokeConsent(id, '')).rejects.toThrow(/سبب/)
    await expect(updateDoc(doc(db, 'consents', id), { body: 'غيره' })).rejects.toThrow()
    await revokeConsent(id, 'طلبت كده')
    await expect(revokeConsent(id, 'تاني')).rejects.toThrow(/ملغية/)
    expect((await getConsents('sara'))[0].revoked_at).toBeTruthy()
  })
})

describe('session reports', () => {
  it('takes the patient from the booking; the assistant cannot write one', async () => {
    const report = { reservationId: 'r1', diagnosis: 'بشرة حساسة' }
    await expect(saveSessionReport(report)).rejects.toMatchObject({ code: 'permission-denied' })
    await login('doctor')
    const id = await saveSessionReport(report)
    expect(await peek(`session_reports/${id}`)).toMatchObject({ client_id: 'sara', admin_id: uids.doctor })
    expect(await peek('reservations/r1')).toMatchObject({ status: 'confirmed' })
    await expect(saveSessionReport({ ...report, diagnosis: ' ' })).rejects.toThrow(/التشخيص/)
    await seedBooking('r2', { status: 'no_show' })
    await expect(saveSessionReport({ ...report, reservationId: 'r2' })).rejects.toThrow(/ما حصلتش/)
  })
})

describe('archiveClient', () => {
  const pkg = (extra: object) => seed('client_packages/p1', {
    client_id: 'sara', client_name: 'سارة', name: 'باكدچ', branch: 'laser', service_ids: ['laser'],
    sessions_total: 6, sessions_used: 2, price: 1000, paid_amount: 1000, status: 'active',
    expires_at: null, deleted_at: null, ...extra,
  })
  const closed = { status: 'completed', price_at_booking: 500, priced_at: null, paid_amount: 500, payment_status: 'paid' }
  beforeEach(async () => { await login('doctor') })

  it('refuses while a booking is still coming', async () => {
    await seedBooking('r1', { date: inDays(3) })
    await expect(archiveClient('sara')).rejects.toThrow(/حجز جاي/)
  })

  it('refuses while a package still has sessions, or was never paid off', async () => {
    await seedBooking('r1', closed)
    await pkg({})
    await expect(archiveClient('sara')).rejects.toThrow(/باكدچ/)
    await pkg({ status: 'finished', sessions_used: 6, paid_amount: 400 })
    await expect(archiveClient('sara')).rejects.toThrow(/متحصلتش/)
  })

  it('refuses while money is owed either way', async () => {
    await seedBooking('r1', { ...closed, paid_amount: 200 })
    await expect(archiveClient('sara')).rejects.toThrow(/متحصلتش/)
    await seedBooking('r1', { date: inDays(-5), paid_amount: 100 })
    await expect(archiveClient('sara')).rejects.toThrow(/عربون/)
  })

  it('archives a settled file, with a trace, once', async () => {
    await seedBooking('r1', closed)
    await pkg({ expires_at: inDays(-1) })
    await archiveClient('sara')
    expect((await peek('clients/sara'))?.deleted_at).toBeTruthy()
    await expect(archiveClient('sara')).rejects.toThrow(/قبل كده/)
    const log = await getDocs(collection(db, 'audit_log'))
    expect(log.docs.map(d => d.data().action)).toEqual(['client.archive'])
  })

  it('is not the assistant\'s to do', async () => {
    await seedBooking('r1', closed)
    await login('desk')
    await expect(archiveClient('sara')).rejects.toMatchObject({ code: 'permission-denied' })
    expect((await peek('clients/sara'))?.deleted_at).toBeNull()
  })
})
