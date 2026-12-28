import { useRef, useState, type FormEvent } from 'react'
import toast from 'react-hot-toast'
import { getClientById } from '../../services/firestore'
import {
  cleanTreatment, getTreatmentDevices, getTreatmentsByClient, saveTreatment,
  type TreatmentInput,
} from '../../services/clinical'
import { uploadTreatmentPhotos } from '../../services/storage'
import { useAuth } from '../../context/AuthContext'
import { messageFor, useLoader } from '../../hooks/useLoader'
import Modal from '../ui/Modal'
import { ErrorState, LoadingBlock } from '../ui/Feedback'
import { Button, Field, Input, Select, Textarea } from '../ui/Form'
import MedicalProfileForm from './MedicalProfileForm'
import PhotoPicker, { type PhotoSet } from './PhotoPicker'
import SafetyAlerts from './SafetyAlerts'
import TreatmentCard from './TreatmentCard'
import { useGuardedClose } from './useGuardedClose'
import {
  AREA_PARAMS, COMMON_AREAS, MAX_AREAS, REACTIONS, checkArea, safetyAlerts, settingsOf, stopAlerts, totalShots,
  type AreaErrors, type AreaInput, type TreatmentSheet,
} from '../../utils/clinical'
import { formatDateAr, formatDateShort, todayISO } from '../../utils/formatters'
import { isISODate, parseNumber } from '../../utils/validators'
import { C } from '../../theme'
import type { Client, Device, Reservation, SkinReaction } from '../../types'

interface Props {
  clientId: string
  clientName: string
  /** The visit this sheet is for. Its existing sheet opens instead of a new one. */
  reservation?: Pick<Reservation, 'id' | 'date'> | null
  /** A sheet to edit. */
  record?: TreatmentSheet | null
  onClose: () => void
  onSaved: () => void
}

/** The laser sheet. Mount it to open it. */
export default function TreatmentForm(props: Props) {
  const { clientId, clientName, reservation, record, onClose } = props
  const { firebaseUser, role } = useAuth()
  // What the form lost if it closed now; the form itself keeps it current.
  const [state, setState] = useState({ dirty: false, busy: false })
  const { close, dialog } = useGuardedClose(state.dirty, state.busy, onClose)

  const { data, loading, error, reload } = useLoader(async () => {
    const [client, sheets, devices] = await Promise.all([
      getClientById(clientId) as Promise<Client | null>, getTreatmentsByClient(clientId), getTreatmentDevices(),
    ])
    if (!client || client.deleted_at) throw new Error('ملف العميلة مش موجود')
    return { client, sheets, devices }
  }, [clientId])

  const existing = data
    ? data.sheets.find(s => (record ? s.id === record.id : !!reservation && s.reservation_id === reservation.id)) ?? null
    : null
  const readOnly = !!existing && role === 'staff' && existing.operator_id !== firebaseUser?.uid

  return (
    <>
      <Modal open onClose={close} title={`شيت الليزر — ${clientName}`} width="max-w-3xl">
        {error ? <ErrorState message={error} onRetry={reload} />
          : !data || loading ? <LoadingBlock />
          : readOnly ? (
            <div className="space-y-3">
              <p className="text-sm text-gray-500">الشيت ده سجّلته {existing.operator_name || 'زميلة تانية'} — هي أو الدكتورة بس اللي يقدروا يعدّلوه.</p>
              <TreatmentCard sheet={existing} />
            </div>
          ) : (
            <SheetForm {...props} {...data} existing={existing} onState={setState} onClose={close} />
          )}
      </Modal>
      {dialog}
    </>
  )
}

const LIMITS = {
  session: { label: 'رقم الجلسة', min: 1, max: 500, integer: true },
  days: { label: 'عدد الأيام', min: 1, max: 730, integer: true },
}
/** «جهاز مش متسجل» — said on purpose, so a forgotten device isn't mistaken for it. */
const NO_DEVICE = 'none'

let rowId = 0
const row = (a: AreaInput = { area: '' }) => ({
  id: ++rowId,
  area: a.area,
  ...Object.fromEntries(AREA_PARAMS.map(p => [p.key, a[p.key] == null ? '' : String(a[p.key])])),
}) as AreaInput & { id: number }

interface Errors {
  date?: string
  device?: string
  areas: AreaErrors[]
  session?: string
  days?: string
  reaction?: string
  ack?: string
}

function SheetForm({
  client: loaded, sheets, devices, existing, reservation, onState, onClose, onSaved,
}: Omit<Props, 'record'> & {
  client: Client
  sheets: TreatmentSheet[]
  devices: Device[]
  existing: TreatmentSheet | null
  onState: (s: { dirty: boolean; busy: boolean }) => void
}) {
  const { userProfile } = useAuth()
  const top = useRef<HTMLFormElement>(null)
  const last = sheets.find(s => s.id !== existing?.id) ?? null

  const [client, setClient] = useState(loaded)
  const [date, setDate] = useState(existing?.date ?? reservation?.date ?? todayISO())
  const [session, setSession] = useState(String(existing ? existing.session_number ?? '' : sheets.length + 1))
  const [deviceId, setDeviceId] = useState(existing ? existing.device_id ?? NO_DEVICE : '')
  const [areas, setAreas] = useState(() => existing?.areas.map(a => row(a)) ?? [row()])
  const [cooling, setCooling] = useState(existing?.cooling ?? '')
  const [reaction, setReaction] = useState<SkinReaction>(existing?.reaction ?? 'none')
  const [reactionNotes, setReactionNotes] = useState(existing?.reaction_notes ?? '')
  const [notes, setNotes] = useState(existing?.notes ?? '')
  const [days, setDays] = useState(existing?.next_session_days ? String(existing.next_session_days) : '')
  const [before, setBefore] = useState<PhotoSet>({ urls: existing?.photos_before ?? [], files: [] })
  const [after, setAfter] = useState<PhotoSet>({ urls: existing?.photos_after ?? [], files: [] })
  const [acked, setAcked] = useState<string[]>([])
  const [copied, setCopied] = useState<string | null>(null)
  const [medicalOpen, setMedicalOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [errors, setErrors] = useState<Errors>({ areas: [] })

  const touch = () => onState({ dirty: true, busy: false })
  /** Every field edit goes through this, so closing knows there's work to lose. */
  const edit = <T,>(set: (v: T) => void) => (v: T) => { set(v); touch() }

  const already = existing?.safety_ack?.alerts.map(a => a.key) ?? []
  const checked = areas.map(checkArea)
  const shots = totalShots(checked.map(c => c.area))
  const device = devices.find(d => d.id === deviceId)
  const offered = devices.filter(d => d.status === 'active' || d.id === existing?.device_id)
  const counted = existing?.counted_shots?.[deviceId] ?? 0

  function setArea(id: number, patch: Partial<AreaInput>) {
    setAreas(list => list.map(a => (a.id === id ? { ...a, ...patch } : a)))
    touch()
  }

  function copyLast() {
    if (!last) return
    setAreas(settingsOf(last.areas).map(a => row(a)))
    const same = devices.find(d => d.id === last.device_id && d.status === 'active')
    if (same) setDeviceId(same.id)
    setCopied(
      `الأرقام دي بتاعة جلسة ${formatDateShort(last.date)}${last.device_name ? ` على جهاز «${last.device_name}»` : ''}` +
      `${same ? '' : ' — والجهاز ده مش متاح دلوقتي، فالإعدادات ممكن متنفعش على غيره'}. راجعيها قبل الجلسة، وعدد الضربات سيبناه فاضي.`
    )
    touch()
  }

  async function refreshMedical() {
    setMedicalOpen(false)
    touch()
    try {
      const fresh = await getClientById(client.id) as Client | null
      if (fresh) setClient(fresh)
    } catch (err) {
      toast.error(messageFor(err))
    }
  }

  function validate(): Errors {
    const number = (raw: string, limits: typeof LIMITS.days) => {
      if (!raw.trim()) return undefined
      const r = parseNumber(raw, limits)
      return r.ok ? undefined : r.error
    }
    const missing = stopAlerts(safetyAlerts(client.medical))
      .filter(a => !already.includes(a.key) && !acked.includes(a.key))
    return {
      date: !isISODate(date) ? 'اختاري التاريخ' : date > todayISO() ? 'التاريخ لسه مجاش' : undefined,
      device: deviceId ? undefined : 'اختاري الجهاز',
      areas: checked.map(c => c.errors),
      session: number(session, LIMITS.session),
      days: number(days, LIMITS.days),
      reaction: reaction === 'other' && !reactionNotes.trim() ? 'اكتبي رد فعل الجلد كان إيه' : undefined,
      ack: missing.length > 0 ? 'راجعي التحذيرات وعلّمي عليها قبل الحفظ' : undefined,
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    const found = validate()
    setErrors(found)
    const { areas: areaErrors, ...rest } = found
    if (Object.values(rest).some(Boolean) || areaErrors.some(a => Object.keys(a).length > 0)) {
      toast.error('راجعي الخانات اللي عليها ملاحظات')
      if (found.ack) top.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })
      return
    }

    setSaving(true)
    onState({ dirty: true, busy: true })
    let photosUp = false
    try {
      const input: TreatmentInput = {
        id: existing?.id,
        clientId: client.id,
        reservationId: existing ? existing.reservation_id : reservation?.id ?? null,
        date, session_number: session,
        device_id: deviceId === NO_DEVICE ? null : deviceId,
        areas, cooling, reaction, reaction_notes: reactionNotes, notes, next_session_days: days,
        acknowledged: acked,
        basedOn: existing ? existing.updated_at ?? null : undefined,
        actor: userProfile,
      }
      // Checked before the photos go up, so a refused form uploads nothing.
      cleanTreatment(input)
      const [photos_before, photos_after] = await Promise.all([
        uploadTreatmentPhotos(before.files, client.id), uploadTreatmentPhotos(after.files, client.id),
      ])
      photosUp = photos_before.length + photos_after.length > 0
      const { counterKept } = await saveTreatment({
        ...input,
        photos_before: [...before.urls, ...photos_before],
        photos_after: [...after.urls, ...photos_after],
      })
      toast.success('تم حفظ شيت الليزر ✅')
      if (counterKept) {
        toast('الشيت اتعدّل، بس عداد الجهاز مبيرجعش لورا — الضربات اللي اتحسبت قبل كده فضلت عليه', { icon: 'ℹ️', duration: 7000 })
      }
      onSaved()
    } catch (err) {
      toast.error(
        photosUp ? `الصور اترفعت بس الشيت نفسه ما اتحفظش: ${messageFor(err)}` : messageFor(err),
        { duration: 7000 }
      )
      setSaving(false)
      onState({ dirty: true, busy: false })
    }
  }

  return (
    <>
    <form ref={top} onSubmit={submit} className="space-y-5" noValidate>
      <SafetyAlerts
        medical={client.medical}
        onEdit={() => { setMedicalOpen(true); onState({ dirty: true, busy: true }) }}
        ack={{ checked: acked, onChange: edit(setAcked), already, error: errors.ack }}
      />

      {last && !existing && (
        <div className="rounded-xl border p-3 flex flex-wrap items-center gap-3" style={{ borderColor: C.primarySoft, backgroundColor: C.bg }}>
          <p className="text-xs text-gray-600 flex-1 min-w-44">
            آخر جلسة: {formatDateShort(last.date)} · {last.areas.map(a => a.area).join('، ')}
          </p>
          <Button type="button" size="sm" variant="outline" onClick={copyLast}>انسخي إعدادات آخر جلسة</Button>
          {copied && <p role="status" className="w-full text-xs font-semibold" style={{ color: '#92400E' }}>⚠️ {copied}</p>}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Field label="التاريخ" required error={errors.date}>
          {(existing ? existing.reservation_id : reservation)
            ? <p className="text-sm py-3">{formatDateAr(date)}</p>
            : <Input type="date" aria-label="التاريخ" max={todayISO()} value={date} invalid={!!errors.date} onChange={e => edit(setDate)(e.target.value)} />}
        </Field>
        <Field label="رقم الجلسة" error={errors.session}>
          <Input inputMode="numeric" aria-label="رقم الجلسة" value={session} invalid={!!errors.session} onChange={e => edit(setSession)(e.target.value)} />
        </Field>
        <Field label="الجهاز" required error={errors.device} hint={device ? `العداد دلوقتي ${device.shots_count.toLocaleString('ar-EG-u-nu-latn')} ضربة` : undefined}>
          <Select aria-label="الجهاز" value={deviceId} invalid={!!errors.device} onChange={e => edit(setDeviceId)(e.target.value)}>
            <option value="">اختاري الجهاز...</option>
            {offered.map(d => (
              <option key={d.id} value={d.id}>{d.name}{d.status !== 'active' ? ' — مش شغال دلوقتي' : ''}</option>
            ))}
            <option value={NO_DEVICE}>جهاز مش متسجل في السيستم</option>
          </Select>
        </Field>
      </div>

      <section>
        <div className="flex items-center justify-between mb-2">
          <h4 className="text-sm font-bold" style={{ color: C.primary }}>المناطق والإعدادات</h4>
          <p className="text-sm">إجمالي الضربات: <b className="tabular-nums">{shots.toLocaleString('ar-EG-u-nu-latn')}</b></p>
        </div>
        <datalist id="laser-areas">{COMMON_AREAS.map(a => <option key={a} value={a} />)}</datalist>
        <div className="space-y-3">
          {areas.map((a, i) => {
            const err = errors.areas[i] ?? {}
            return (
              <div key={a.id} className="rounded-xl border p-3 space-y-3" style={{ borderColor: C.primarySoft }}>
                <div className="flex items-start gap-2">
                  <Field label={`المنطقة ${i + 1}`} required error={err.area} className="flex-1">
                    <Input
                      list="laser-areas" aria-label={`المنطقة ${i + 1}`} value={a.area} maxLength={60}
                      invalid={!!err.area} placeholder="الإبط، الوش..." onChange={e => setArea(a.id, { area: e.target.value })}
                    />
                  </Field>
                  {areas.length > 1 && (
                    <button
                      type="button" aria-label={`شيلي المنطقة ${i + 1}`} className="mt-7 w-11 h-11 rounded-xl text-red-600 shrink-0"
                      onClick={() => { setAreas(l => l.filter(x => x.id !== a.id)); setErrors(p => ({ ...p, areas: [] })); touch() }}
                    >
                      ✕
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                  {AREA_PARAMS.map(p => (
                    <Field key={p.key} label={p.label} hint={p.unit || undefined} error={err[p.key]}>
                      <Input
                        type="text" inputMode={p.integer ? 'numeric' : 'decimal'} dir="ltr"
                        aria-label={`${p.label} — المنطقة ${i + 1}`} value={a[p.key] ?? ''} invalid={!!err[p.key]}
                        onChange={e => setArea(a.id, { [p.key]: e.target.value })}
                      />
                    </Field>
                  ))}
                </div>
              </div>
            )
          })}
        </div>
        <div className="flex flex-wrap items-center gap-3 mt-3">
          <Button type="button" size="sm" variant="outline" disabled={areas.length >= MAX_AREAS} onClick={() => { setAreas(l => [...l, row()]); touch() }}>
            + منطقة تانية
          </Button>
          {device && shots < counted ? (
            <p className="text-xs" style={{ color: '#92400E' }}>
              اتحسب على العداد {counted.toLocaleString('ar-EG-u-nu-latn')} ضربة من الشيت ده قبل كده — العداد مبيرجعش لورا.
            </p>
          ) : device && shots === 0 ? (
            <p className="text-xs text-gray-400">من غير عدد ضربات، عداد الجهاز مش هيتحرك.</p>
          ) : null}
        </div>
      </section>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field label="التبريد">
          <Input aria-label="التبريد" value={cooling} maxLength={200} placeholder="هوا بارد، جل، كرايو..." onChange={e => edit(setCooling)(e.target.value)} />
        </Field>
        <Field label="رد فعل الجلد" required>
          <Select aria-label="رد فعل الجلد" value={reaction} onChange={e => edit(setReaction)(e.target.value as SkinReaction)}>
            {REACTIONS.map(r => <option key={r.value} value={r.value}>{r.label}</option>)}
          </Select>
        </Field>
      </div>
      {reaction !== 'none' && (
        <Field label="وصف رد الفعل" required={reaction === 'other'} error={errors.reaction}>
          <Textarea aria-label="وصف رد الفعل" rows={2} maxLength={1000} value={reactionNotes} invalid={!!errors.reaction} onChange={e => edit(setReactionNotes)(e.target.value)} />
        </Field>
      )}
      <Field label="ملاحظات">
        <Textarea aria-label="ملاحظات" rows={2} maxLength={2000} value={notes} onChange={e => edit(setNotes)(e.target.value)} />
      </Field>
      <Field label="الجلسة الجاية بعد كام يوم؟" error={errors.days} hint="هيتعمل لها متابعة في الميعاد ده عشان نكلمها">
        <Input inputMode="numeric" aria-label="الجلسة الجاية بعد كام يوم" className="sm:max-w-40" value={days} invalid={!!errors.days} placeholder="30" onChange={e => edit(setDays)(e.target.value)} />
      </Field>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <PhotoPicker label="صور قبل" value={before} onChange={edit(setBefore)} disabled={saving} />
        <PhotoPicker label="صور بعد" value={after} onChange={edit(setAfter)} disabled={saving} />
      </div>

      <div className="flex gap-3 pt-1">
        <Button type="submit" loading={saving} className="flex-1">{existing ? 'حفظ التعديل' : 'حفظ الشيت'}</Button>
        <Button type="button" variant="outline" className="flex-1" disabled={saving} onClick={onClose}>رجوع</Button>
      </div>

    </form>
    {/* Outside the form: a form inside a form would submit both. */}
    {medicalOpen && (
      <MedicalProfileForm client={client} onClose={() => { setMedicalOpen(false); touch() }} onSaved={refreshMedical} />
    )}
    </>
  )
}
