import { collection, doc, getDocs, query, where } from 'firebase/firestore'
import type { Timestamp } from 'firebase/firestore'
import { db } from './firebase'
import { auditTx, bySeconds, ensure, live, must, now, requireActor, runTransaction } from './core'
import type { Actor } from './core'
import { getReservationsByClient } from './firestore'
import { getClientPackages } from './packages'
import {
  MAX_AREAS, MAX_PHOTOS, MEDICAL_FLAGS, REACTIONS, balanceOwed, checkArea, safetyAlerts,
  stopAlerts, totalShots,
} from '../utils/clinical'
import type { AreaInput, TreatmentSheet } from '../utils/clinical'
import { formatDateShort, formatMoney, toISODate, toNumber, todayISO } from '../utils/formatters'
import { isExpired, sessionsLeft } from '../utils/packages'
import { isISODate, parseNumber } from '../utils/validators'
import type {
  Client, Consent, Device, FollowUp, MedicalProfile, Reservation, SkinReaction,
} from '../types'

const text = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max)

/** Two people had the same page open: whoever saves second would erase the first. */
function sameStamp(a?: Timestamp | null, b?: Timestamp | null): boolean {
  return (a?.toMillis() ?? 0) === (b?.toMillis() ?? 0)
}

const CHANGED = 'البيانات اتعدلت من شاشة تانية — حدّثي الصفحة وراجعيها الأول'

// ─── Medical profile ─────────────────────────────────────────────────────────

export type MedicalInput = Omit<
  MedicalProfile, 'fitzpatrick' | 'updated_at' | 'updated_by' | 'updated_by_name'
> & { fitzpatrick?: number | string | null }

/**
 * Replaces her answers. `basedOn` is the `updated_at` the form was opened on —
 * a profile someone else has changed since is not overwritten.
 */
export async function saveMedicalProfile(
  clientId: string, input: MedicalInput, actorIn?: Actor | null, basedOn?: Timestamp | null
) {
  const actor = requireActor(actorIn)
  const type = input.fitzpatrick
  const profile: MedicalProfile = {
    fitzpatrick: type == null || type === ''
      ? null
      : must(parseNumber(type, { label: 'نوع البشرة', min: 1, max: 6, integer: true })),
    allergies: text(input.allergies, 500),
    current_medications: text(input.current_medications, 500),
    chronic_conditions: text(input.chronic_conditions, 500),
  }
  for (const f of MEDICAL_FLAGS) profile[f.key] = input[f.key] === true

  const ref = doc(db, 'clients', clientId)
  await runTransaction(db, async tx => {
    const client = (await tx.get(ref)).data() as Client | undefined
    ensure(client && client.deleted_at == null, 'ملف العميلة مش موجود')
    ensure(basedOn === undefined || sameStamp(client.medical?.updated_at, basedOn), CHANGED)
    tx.update(ref, {
      medical: { ...profile, updated_at: now(), updated_by: actor.uid, updated_by_name: actor.name },
    })
    auditTx(tx, actor, {
      action: 'medical.update', entity: 'client', entity_id: clientId,
      summary: `تحديث الملف الطبي لـ ${client.name}`,
    })
  })
}

// ─── Laser sheets ────────────────────────────────────────────────────────────

export async function getTreatmentsByClient(clientId: string): Promise<TreatmentSheet[]> {
  const snap = await getDocs(query(collection(db, 'treatments'), where('client_id', '==', clientId)))
  return live<TreatmentSheet>(snap.docs)
    .sort((a, b) => b.date.localeCompare(a.date) || bySeconds('created_at')(a, b))
}

export async function getTreatmentByReservation(reservationId: string): Promise<TreatmentSheet | null> {
  const snap = await getDocs(query(collection(db, 'treatments'), where('reservation_id', '==', reservationId)))
  return live<TreatmentSheet>(snap.docs)[0] ?? null
}

/** Every machine on the books; the form offers only the working ones. */
export async function getTreatmentDevices(): Promise<Device[]> {
  const snap = await getDocs(collection(db, 'devices'))
  return live<Device>(snap.docs).sort((a, b) => a.name.localeCompare(b.name, 'ar'))
}

export interface TreatmentInput {
  /** Set when editing. */
  id?: string | null
  clientId: string
  reservationId: string | null
  date: string
  session_number?: number | string | null
  device_id: string | null
  areas: AreaInput[]
  cooling?: string
  reaction: SkinReaction
  reaction_notes?: string
  notes?: string
  next_session_days?: number | string | null
  photos_before?: string[]
  photos_after?: string[]
  /** Keys of the stop alerts she ticked as read. */
  acknowledged: string[]
  /** The record's `updated_at` when the form opened. */
  basedOn?: Timestamp | null
  actor?: Actor | null
}

const optionalInt = (v: unknown, label: string, max: number) =>
  v == null || String(v).trim() === ''
    ? null
    : must(parseNumber(v, { label, min: 1, max, integer: true }))

/** Throws on anything unusable. Run before uploading photos as well as before saving. */
export function cleanTreatment(input: TreatmentInput) {
  ensure(input.clientId, 'اختاري العميلة')
  ensure(isISODate(input.date), 'تاريخ الجلسة مش صحيح')
  ensure(input.date <= todayISO(), 'مينفعش تسجلي جلسة لسه مجاش معادها')
  ensure(input.areas.length > 0, 'ضيفي منطقة واحدة على الأقل')
  ensure(input.areas.length <= MAX_AREAS, `أقصى عدد ${MAX_AREAS} منطقة`)
  const areas = input.areas.map((a, i) => {
    const { area, errors } = checkArea(a)
    const first = Object.values(errors)[0]
    ensure(!first, `المنطقة ${i + 1}: ${first}`)
    return area
  })
  ensure(REACTIONS.some(r => r.value === input.reaction), 'اختاري رد فعل الجلد')
  const reactionNotes = text(input.reaction_notes, 1000)
  ensure(input.reaction !== 'other' || reactionNotes, 'اكتبي رد فعل الجلد كان إيه')
  const photos = [input.photos_before ?? [], input.photos_after ?? []]
  ensure(photos.every(p => p.length <= MAX_PHOTOS), `أقصى عدد ${MAX_PHOTOS} صور`)
  return {
    date: input.date,
    session_number: optionalInt(input.session_number, 'رقم الجلسة', 500),
    device_id: input.device_id || null,
    areas,
    total_shots: totalShots(areas),
    cooling: text(input.cooling, 200),
    reaction: input.reaction,
    reaction_notes: reactionNotes,
    notes: text(input.notes, 2000),
    next_session_days: optionalInt(input.next_session_days, 'عدد الأيام', 730),
    photos_before: photos[0],
    photos_after: photos[1],
  }
}

function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number)
  return toISODate(new Date(y, m - 1, d + days))
}

/** Named after its sheet, so an edit moves the reminder instead of adding one. */
const followUpRef = (treatmentId: string) => doc(db, 'follow_ups', `treatment_${treatmentId}`)

/**
 * Earlier sheets' «call her for the next session» that this session is the
 * answer to. Only when it treated every area the old one did: a face done today
 * says nothing about the legs still due.
 */
async function remindersAnswered(clientId: string, now: { date: string; areas: { area: string }[] }) {
  const done = new Set(now.areas.map(a => a.area.trim()))
  return (await getTreatmentsByClient(clientId))
    .filter(t => t.date < now.date && !!t.next_session_days && t.areas.every(a => done.has(a.area.trim())))
    .map(t => followUpRef(t.id))
}

/**
 * Saves the laser sheet with everything that hangs on it: the device's counter
 * and the reminder to call her back land in the same transaction or not at all.
 *
 * A visit has one sheet. Firestore can't query inside a transaction, so the
 * sheet is stored under the booking's own id — two people saving at once meet
 * on the same document, and the second is refused.
 */
export async function saveTreatment(
  input: TreatmentInput
): Promise<{ id: string; counterKept: boolean }> {
  const actor = requireActor(input.actor)
  const data = cleanTreatment(input)
  const treatments = collection(db, 'treatments')
  const answered = input.id ? [] : await remindersAnswered(input.clientId, data)
  let id = input.id || input.reservationId || doc(treatments).id
  let counterKept = false

  await runTransaction(db, async tx => {
    counterKept = false
    const clientSnap = await tx.get(doc(db, 'clients', input.clientId))
    const client = clientSnap.data() as Client | undefined
    ensure(client && client.deleted_at == null, 'ملف العميلة مش موجود')

    // ── the sheet itself ──
    let before: TreatmentSheet | null = null
    if (input.id) {
      const snap = await tx.get(doc(treatments, input.id))
      ensure(snap.exists() && snap.data().deleted_at == null, 'الشيت ده مش موجود أو اتمسح')
      before = { id: snap.id, ...snap.data() } as TreatmentSheet
      ensure(before.client_id === input.clientId, 'الشيت ده بتاع عميلة تانية')
      ensure(input.basedOn === undefined || sameStamp(before.updated_at, input.basedOn), CHANGED)
    } else if (input.reservationId) {
      // A deleted sheet keeps its document, so its replacement takes the next name.
      for (let n = 1; ; n++) {
        id = n === 1 ? input.reservationId : `${input.reservationId}_${n}`
        const snap = await tx.get(doc(treatments, id))
        if (!snap.exists()) break
        ensure(snap.data().deleted_at != null, 'الجلسة دي متسجل لها شيت ليزر قبل كده — افتحيه وعدّليه')
      }
    }

    const reservationId = before ? before.reservation_id : input.reservationId
    if (reservationId) {
      const r = (await tx.get(doc(db, 'reservations', reservationId))).data() as Reservation | undefined
      ensure(r && r.deleted_at == null, 'الحجز ده مش موجود أو اتمسح')
      ensure(r.client_id === input.clientId, 'الحجز ده بتاع عميلة تانية')
      if (!before) {
        ensure(r.status !== 'pending', 'أكدي الحجز الأول')
        ensure(r.status !== 'cancelled' && r.status !== 'no_show', 'الحجز ده ملغي أو محضرتش — مينفعش يتسجل عليه شيت')
      }
      ensure(data.date === r.date || data.date === before?.date, `تاريخ الشيت لازم يكون نفس تاريخ الحجز (${formatDateShort(r.date)})`)
    }

    // ── what she had to read first ──
    const stops = stopAlerts(safetyAlerts(client.medical))
    const already = before?.safety_ack?.alerts ?? []
    const fresh = stops.filter(a => !already.some(x => x.key === a.key))
    ensure(
      fresh.every(a => input.acknowledged.includes(a.key)),
      `لازم تأكدي إنك راجعتي: ${fresh.find(a => !input.acknowledged.includes(a.key))?.text ?? ''}`
    )

    // ── the machine ──
    let device: Device | null = null
    if (data.device_id) {
      const snap = await tx.get(doc(db, 'devices', data.device_id))
      ensure(snap.exists(), 'الجهاز ده مش موجود')
      device = { id: snap.id, ...snap.data() } as Device
      // A machine that went to maintenance afterwards doesn't freeze old sheets.
      ensure(
        data.device_id === before?.device_id || (device.deleted_at == null && device.status === 'active'),
        `جهاز «${device.name}» مش شغال دلوقتي — اختاري جهاز تاني`
      )
    }
    const reminderRef = followUpRef(id)
    const reminder = (await tx.get(reminderRef)).data() as FollowUp | undefined
    const settled = (await Promise.all(answered.map(ref => tx.get(ref))))
      .filter(s => s.data()?.status === 'open' && s.id !== reminderRef.id)

    // ── writes ──
    for (const s of settled) {
      tx.update(s.ref, { status: 'done', closed_at: now(), closed_by: actor.uid })
    }
    const counted: Record<string, number> = {
      ...(before?.counted_shots ??
        (before?.device_id ? { [before.device_id]: toNumber(before.total_shots) } : {})),
    }
    if (device) {
      const had = counted[device.id] ?? 0
      const add = Math.max(0, data.total_shots - had)
      counted[device.id] = had + add
      if (!before || add > 0) {
        tx.update(doc(db, 'devices', device.id), {
          shots_count: toNumber(device.shots_count) + add, last_treatment_id: id,
        })
      }
    }
    counterKept = Object.entries(counted)
      .some(([deviceId, shots]) => shots > (deviceId === device?.id ? data.total_shots : 0))

    const stamp = now()
    const fields = {
      ...data,
      client_name: client.name,
      device_name: device?.name ?? '',
      counted_shots: counted,
      updated_at: stamp,
      ...(fresh.length > 0 && {
        safety_ack: {
          alerts: [...already, ...fresh.map(({ key, text }) => ({ key, text }))],
          by: actor.uid, by_name: actor.name, at: stamp,
        },
      }),
    }
    const ref = doc(treatments, id)
    if (before) {
      tx.update(ref, { ...fields, updated_by: actor.uid, updated_by_name: actor.name })
    } else {
      tx.set(ref, {
        ...fields,
        client_id: input.clientId,
        reservation_id: reservationId,
        // As her skin was on the day, whatever the file says later.
        fitzpatrick: client.medical?.fitzpatrick ?? null,
        operator_id: actor.uid,
        operator_name: actor.name,
        created_at: stamp,
        deleted_at: null,
      })
    }

    const days = data.next_session_days
    const plan = {
      due_date: days ? addDays(data.date, days) : '',
      reason: `ميعاد جلسة الليزر الجاية — ${data.areas.map(a => a.area).join('، ')}`.slice(0, 300),
    }
    const planChanged = days !== (before?.next_session_days ?? null)
    if (days && !reminder) {
      tx.set(reminderRef, {
        ...plan, client_id: input.clientId, client_name: client.name, client_phone: client.phone,
        source: 'treatment', status: 'open', contacted_at: null, note: '',
        created_by: actor.uid, created_at: stamp,
      })
    } else if (days && reminder && (reminder.status === 'open' || (planChanged && reminder.status === 'dismissed'))) {
      tx.update(reminderRef, { ...plan, status: 'open' })
    } else if (!days && reminder?.status === 'open') {
      tx.update(reminderRef, { status: 'dismissed' })
    }

    if (before || fresh.length > 0) {
      auditTx(tx, actor, {
        action: before ? 'treatment.update' : 'treatment.create', entity: 'treatment', entity_id: id,
        summary: `${before ? 'تعديل' : 'تسجيل'} شيت ليزر ${client.name} يوم ${formatDateShort(data.date)}` +
          (before ? ` — الضربات ${toNumber(before.total_shots)} ← ${data.total_shots}` : '') +
          (fresh.length > 0 ? ` — تمت مراجعة: ${fresh.map(a => a.text).join(' / ')}` : ''),
      })
    }
  })
  return { id, counterKept }
}

/** Partners only (see the rules). The shots were fired, so the counter stays. */
export async function deleteTreatment(id: string, actorIn?: Actor | null) {
  const actor = requireActor(actorIn)
  const ref = doc(db, 'treatments', id)
  await runTransaction(db, async tx => {
    const t = (await tx.get(ref)).data() as TreatmentSheet | undefined
    ensure(t && t.deleted_at == null, 'الشيت ده مش موجود أو اتمسح')
    const reminder = (await tx.get(followUpRef(id))).data() as FollowUp | undefined
    tx.update(ref, { deleted_at: now() })
    if (reminder?.status === 'open') tx.update(followUpRef(id), { status: 'dismissed' })
    auditTx(tx, actor, {
      action: 'treatment.delete', entity: 'treatment', entity_id: id,
      summary: `مسح شيت ليزر ${t.client_name ?? ''} يوم ${formatDateShort(t.date)} (${toNumber(t.total_shots)} ضربة)`,
    })
  })
}

// ─── Consents ────────────────────────────────────────────────────────────────

export async function getConsents(clientId: string): Promise<Consent[]> {
  const snap = await getDocs(query(collection(db, 'consents'), where('client_id', '==', clientId)))
  return snap.docs.map(d => ({ id: d.id, ...d.data() }) as Consent).sort(bySeconds('created_at'))
}

/** The rules' own ceiling on a signature. */
const MAX_SIGNATURE = 300_000

export async function saveConsent(input: {
  clientId: string
  title: string
  body: string
  signerName: string
  /** PNG data URL from the signature pad; null when nothing was drawn. */
  signature: string | null
  actor?: Actor | null
}): Promise<string> {
  const actor = requireActor(input.actor)
  const title = input.title.trim()
  const body = input.body.trim()
  const signer = input.signerName.trim()
  ensure(title.length >= 3 && title.length <= 120, 'اكتبي عنوان الموافقة (لحد 120 حرف)')
  ensure(body.length >= 20, 'نص الموافقة قصير جدًا')
  // Refused, never trimmed: she must not sign words that weren't kept.
  ensure(body.length <= 10_000, 'نص الموافقة طويل جدًا (لحد 10000 حرف)')
  ensure(signer.length >= 2 && signer.length <= 80, 'اكتبي اسم اللي بيوقّع')
  const signature = input.signature ?? ''
  ensure(/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(signature), 'لازم توقّع الأول')
  ensure(signature.length <= MAX_SIGNATURE, 'التوقيع حجمه كبير — امسحيه ووقّعي تاني')

  const ref = doc(collection(db, 'consents'))
  await runTransaction(db, async tx => {
    const client = (await tx.get(doc(db, 'clients', input.clientId))).data() as Client | undefined
    ensure(client && client.deleted_at == null, 'ملف العميلة مش موجود')
    tx.set(ref, {
      client_id: input.clientId, client_name: client.name, title, body,
      signer_name: signer, signature, signed_date: todayISO(),
      created_by: actor.uid, created_by_name: actor.name, created_at: now(), revoked_at: null,
    })
    auditTx(tx, actor, {
      action: 'consent.sign', entity: 'consent', entity_id: ref.id,
      summary: `توقيع «${title}» — ${client.name}${signer === client.name ? '' : ` (وقّع: ${signer})`}`,
    })
  })
  return ref.id
}

/** Partners only. The signed page stays as evidence; it just stops counting. */
export async function revokeConsent(id: string, reason: string, actorIn?: Actor | null) {
  const actor = requireActor(actorIn)
  ensure(reason.trim().length >= 3, 'اكتبي سبب الإلغاء')
  const ref = doc(db, 'consents', id)
  await runTransaction(db, async tx => {
    const c = (await tx.get(ref)).data() as Consent | undefined
    ensure(c, 'الموافقة دي مش موجودة')
    ensure(!c.revoked_at, 'الموافقة دي ملغية أصلاً')
    tx.update(ref, { revoked_at: now(), revoked_by: actor.uid })
    auditTx(tx, actor, {
      action: 'consent.revoke', entity: 'consent', entity_id: id,
      summary: `إلغاء موافقة «${c.title}» لـ ${c.client_name} — ${reason.trim()}`,
    })
  })
}

// ─── Session reports ─────────────────────────────────────────────────────────

export interface ReportInput {
  reservationId: string
  diagnosis: string
  treatment?: string
  products_used?: string
  next_steps?: string
  photos?: string[]
}

/** The patient comes from the booking, so a report can't land on the wrong file. */
export async function saveSessionReport(input: ReportInput, actorIn?: Actor | null): Promise<string> {
  const actor = requireActor(actorIn)
  ensure(input.reservationId, 'اختاري الجلسة')
  const diagnosis = text(input.diagnosis, 3000)
  ensure(diagnosis.length >= 2, 'اكتبي التشخيص')
  ensure((input.photos ?? []).length <= MAX_PHOTOS, `أقصى عدد ${MAX_PHOTOS} صور`)
  const ref = doc(collection(db, 'session_reports'))
  await runTransaction(db, async tx => {
    const r = (await tx.get(doc(db, 'reservations', input.reservationId))).data() as Reservation | undefined
    ensure(r && r.deleted_at == null, 'الحجز ده مش موجود أو اتمسح')
    ensure(r.client_id, 'أكدي الحجز الأول عشان يتفتح للعميلة ملف')
    ensure(r.status === 'confirmed' || r.status === 'completed', 'الجلسة دي ما حصلتش — مينفعش يتكتب لها تقرير')
    ensure(r.date <= todayISO(), 'مينفعش تكتبي تقرير لجلسة لسه مجاش معادها')
    tx.set(ref, {
      reservation_id: input.reservationId, client_id: r.client_id, admin_id: actor.uid,
      diagnosis, treatment: text(input.treatment, 3000), products_used: text(input.products_used, 3000),
      next_steps: text(input.next_steps, 3000), photos: input.photos ?? [],
      session_date: now(), created_at: now(),
    })
  })
  return ref.id
}

// ─── Archiving a file ────────────────────────────────────────────────────────

/**
 * Hides a patient's file, unless something is still running on it: a coming
 * booking, sessions she has paid for, or money either side owes the other.
 */
export async function archiveClient(id: string, actorIn?: Actor | null) {
  const actor = requireActor(actorIn)
  const [reservations, packages] = await Promise.all([getReservationsByClient(id), getClientPackages(id)])

  const open = reservations.filter(r => r.status === 'pending' || r.status === 'confirmed')
  const coming = open.find(r => r.date >= todayISO())
  ensure(!coming, `عندها حجز جاي يوم ${formatDateShort(coming?.date ?? '')} — الغيه الأول`)

  const pkg = packages.find(p => p.status === 'active' && !isExpired(p) && sessionsLeft(p) > 0)
  ensure(!pkg, `عندها باكدچ «${pkg?.name ?? ''}» فاضل فيها ${pkg ? sessionsLeft(pkg) : 0} جلسة`)

  const owed = balanceOwed(reservations, packages).total
  ensure(owed === 0, `عليها ${formatMoney(owed)} لسه متحصلتش`)

  const deposit = reservations.find(r => r.status !== 'completed' && toNumber(r.paid_amount) > 0)
  ensure(!deposit, `ليها عربون ${formatMoney(deposit?.paid_amount)} على حجز ${formatDateShort(deposit?.date ?? '')} — رجّعيه أو اقفلي الجلسة`)

  const ref = doc(db, 'clients', id)
  await runTransaction(db, async tx => {
    const client = (await tx.get(ref)).data() as Client | undefined
    ensure(client, 'ملف العميلة مش موجود')
    ensure(client.deleted_at == null, 'الملف ده اتمسح قبل كده')
    tx.update(ref, { deleted_at: now() })
    auditTx(tx, actor, {
      action: 'client.archive', entity: 'client', entity_id: id,
      summary: `مسح ملف ${client.name} (${client.phone})`,
    })
  })
}
