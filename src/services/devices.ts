import { collection, doc, getDocs, query, where } from 'firebase/firestore'
import { db } from './firebase'
import { auditTx, ensure, live, must, now, requireActor, runTransaction } from './core'
import type { Actor } from './core'
import { assertCanExpense, recordExpense } from './opsExpense'
import { asBranch } from '../utils/branches'
import { formatMoney, toNumber, todayISO } from '../utils/formatters'
import { isISODate, parseNumber } from '../utils/validators'
import type { Branch, Device, DeviceLog, DeviceStatus } from '../types'

const MAX_SHOTS = 1_000_000_000
const STATUSES: DeviceStatus[] = ['active', 'maintenance', 'retired']
const KINDS: DeviceLog['kind'][] = ['maintenance', 'lamp_change', 'fault', 'note']

export const DEVICE_STATUS: Record<DeviceStatus, string> = {
  active: 'شغال', maintenance: 'في الصيانة', retired: 'خارج الخدمة',
}
export const LOG_KIND: Record<DeviceLog['kind'], string> = {
  maintenance: 'صيانة', lamp_change: 'تغيير لمبة', fault: 'عطل', note: 'ملاحظة',
}

export async function getDevices(): Promise<Device[]> {
  const snap = await getDocs(collection(db, 'devices'))
  return live<Device>(snap.docs).sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '', 'ar'))
}

/** Newest first. Sorted here so the query needs no composite index. */
export async function getDeviceLogs(deviceId: string): Promise<DeviceLog[]> {
  const snap = await getDocs(query(collection(db, 'device_logs'), where('device_id', '==', deviceId)))
  return live<DeviceLog>(snap.docs).sort((a, b) =>
    b.date.localeCompare(a.date) || (b.created_at?.seconds ?? 0) - (a.created_at?.seconds ?? 0))
}

const parseShots = (raw: unknown, label: string) =>
  must(parseNumber(raw, { label, max: MAX_SHOTS, integer: true }))

function optionalDate(value: string | null | undefined, label: string): string | null {
  if (!value) return null
  ensure(isISODate(value), `${label} مش صحيح`)
  return value
}

export interface DeviceInput {
  name: string
  model?: string
  serial?: string
  branch: Branch
  status: DeviceStatus
  /** Only read when the device is added — afterwards see `setDeviceCounter`. */
  shots_count?: number | string
  lamp_started_at_shots: number | string
  lamp_life_shots: number | string
  last_maintenance?: string | null
  next_maintenance?: string | null
  notes?: string
}

export async function saveDevice(id: string | null, input: DeviceInput, actorIn?: Actor | null): Promise<string> {
  const actor = requireActor(actorIn)
  const name = input.name.trim()
  ensure(name.length >= 2, 'اكتبي اسم الجهاز')
  ensure(STATUSES.includes(input.status), 'اختاري حالة الجهاز')
  const last = optionalDate(input.last_maintenance, 'تاريخ آخر صيانة')
  const next = optionalDate(input.next_maintenance, 'تاريخ الصيانة الجاية')
  ensure(!last || last <= todayISO(), 'تاريخ آخر صيانة لسه مجاش')
  ensure(!last || !next || next > last, 'الصيانة الجاية لازم تكون بعد آخر صيانة')
  const lampStart = parseShots(input.lamp_started_at_shots || 0, 'عداد تركيب اللمبة')
  const data = {
    name: name.slice(0, 80),
    model: (input.model ?? '').trim().slice(0, 80),
    serial: (input.serial ?? '').trim().slice(0, 80),
    branch: asBranch(input.branch),
    status: input.status,
    lamp_started_at_shots: lampStart,
    lamp_life_shots: parseShots(input.lamp_life_shots || 0, 'عمر اللمبة'),
    last_maintenance: last,
    next_maintenance: next,
    notes: (input.notes ?? '').trim().slice(0, 1000),
  }

  const ref = id ? doc(db, 'devices', id) : doc(collection(db, 'devices'))
  await runTransaction(db, async tx => {
    let counter: number
    if (id) {
      const snap = await tx.get(ref)
      ensure(snap.exists() && snap.data().deleted_at == null, 'الجهاز ده مش موجود أو اتمسح')
      counter = toNumber(snap.data().shots_count)
    } else {
      counter = parseShots(input.shots_count || 0, 'عداد الضربات')
    }
    ensure(lampStart <= counter, `عداد تركيب اللمبة أكبر من عداد الجهاز (${counter})`)
    // The counter isn't part of an edit: laser sheets move it while the form is open.
    if (id) tx.update(ref, data)
    else tx.set(ref, { ...data, shots_count: counter, last_treatment_id: null, created_at: now(), deleted_at: null })
    auditTx(tx, actor, {
      action: id ? 'device.update' : 'device.create', entity: 'device', entity_id: ref.id,
      summary: `${id ? 'تعديل بيانات' : 'إضافة'} جهاز «${data.name}» — ${DEVICE_STATUS[data.status]}`,
    })
  })
  return ref.id
}

/** Catches the system up with the machine's own display. It only goes up. */
export async function setDeviceCounter(id: string, reading: number | string, actorIn?: Actor | null) {
  const actor = requireActor(actorIn)
  const value = parseShots(reading, 'قراءة العداد')
  const ref = doc(db, 'devices', id)
  await runTransaction(db, async tx => {
    const snap = await tx.get(ref)
    ensure(snap.exists() && snap.data().deleted_at == null, 'الجهاز ده مش موجود أو اتمسح')
    const before = toNumber(snap.data().shots_count)
    ensure(value >= before, `العداد مينفعش يقل — القراءة الحالية ${before}`)
    ensure(value !== before, 'دي نفس القراءة المسجلة')
    tx.update(ref, { shots_count: value })
    auditTx(tx, actor, {
      action: 'device.counter', entity: 'device', entity_id: id,
      summary: `تحديث عداد «${snap.data().name}» من ${before} إلى ${value}`,
    })
  })
}

export async function deleteDevice(id: string, actorIn?: Actor | null) {
  const actor = requireActor(actorIn)
  const ref = doc(db, 'devices', id)
  await runTransaction(db, async tx => {
    const snap = await tx.get(ref)
    ensure(snap.exists() && snap.data().deleted_at == null, 'الجهاز ده اتمسح بالفعل')
    tx.update(ref, { deleted_at: now() })
    auditTx(tx, actor, {
      action: 'device.delete', entity: 'device', entity_id: id, summary: `مسح جهاز «${snap.data().name}»`,
    })
  })
}

export interface DeviceLogInput {
  deviceId: string
  kind: DeviceLog['kind']
  date: string
  description: string
  cost?: number | string
  /** `maintenance` only: when it is due again. */
  nextMaintenance?: string | null
  /** `fault` puts it in the workshop, `maintenance` / `lamp_change` brings it back. */
  changeStatus?: boolean
  asExpense?: boolean
  actor?: Actor | null
}

/**
 * Writes the log line and what it changes on the device together. Returns a
 * warning when the bill couldn't follow it into the expenses, else null.
 */
export async function addDeviceLog(input: DeviceLogInput): Promise<string | null> {
  const actor = requireActor(input.actor)
  const today = todayISO()
  ensure(KINDS.includes(input.kind), 'اختاري نوع التسجيل')
  ensure(isISODate(input.date), 'التاريخ مش صحيح')
  ensure(input.date <= today, 'التاريخ لسه مجاش')
  const description = input.description.trim().slice(0, 500)
  ensure(description.length >= 3, 'اكتبي وصف للي حصل')
  const cost = must(parseNumber(input.cost || 0, { label: 'التكلفة' }))
  const next = input.kind === 'maintenance'
    ? optionalDate(input.nextMaintenance, 'تاريخ الصيانة الجاية') : null
  ensure(!next || next > input.date, 'الصيانة الجاية لازم تكون بعد تاريخ الصيانة دي')

  const ref = doc(db, 'devices', input.deviceId)
  const logRef = doc(collection(db, 'device_logs'))

  let branch: Branch = 'laser'
  let name = ''
  const write = () => runTransaction(db, async tx => {
    const snap = await tx.get(ref)
    ensure(snap.exists() && snap.data().deleted_at == null, 'الجهاز ده مش موجود أو اتمسح')
    const d = { id: snap.id, ...snap.data() } as Device
    branch = asBranch(d.branch)
    name = d.name
    const counter = toNumber(d.shots_count)
    const patch: Partial<Device> = {}

    if (input.kind === 'lamp_change') patch.lamp_started_at_shots = counter
    if (input.kind === 'maintenance') {
      // A visit entered late must not overwrite a more recent one.
      if (!d.last_maintenance || input.date >= d.last_maintenance) {
        patch.last_maintenance = input.date
        patch.next_maintenance = next
      }
    }
    if (input.changeStatus && d.status !== 'retired') {
      if (input.kind === 'fault') patch.status = 'maintenance'
      else if (input.kind !== 'note' && d.status === 'maintenance') patch.status = 'active'
    }

    tx.set(logRef, {
      device_id: d.id, kind: input.kind, date: input.date, description, cost,
      shots_at: counter, created_by: actor.uid, created_by_name: actor.name, created_at: now(),
    })
    if (Object.keys(patch).length) tx.update(ref, patch)
    auditTx(tx, actor, {
      action: `device.${input.kind}`, entity: 'device', entity_id: d.id,
      summary: `${LOG_KIND[input.kind]} لجهاز «${d.name}»${cost > 0 ? ` بتكلفة ${formatMoney(cost)}` : ''} — ${description}`,
    })
  })

  if (!input.asExpense) {
    await write()
    return null
  }
  const device = (await getDevices()).find(d => d.id === input.deviceId)
  ensure(device, 'الجهاز ده مش موجود أو اتمسح')
  await assertCanExpense({ amount: cost, date: input.date, branch: asBranch(device.branch) })
  await write()
  return recordExpense({
    title: `${LOG_KIND[input.kind]} ${name}`.slice(0, 120), category: 'maintenance',
    amount: cost, date: input.date, branch, note: description,
  }, actor)
}
