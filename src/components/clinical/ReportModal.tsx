import { useMemo, useState, type FormEvent } from 'react'
import toast from 'react-hot-toast'
import { saveSessionReport } from '../../services/clinical'
import { uploadSessionPhotos } from '../../services/storage'
import { useAuth } from '../../context/AuthContext'
import { messageFor } from '../../hooks/useLoader'
import Modal from '../ui/Modal'
import { Button, Field, Input, Select, Textarea } from '../ui/Form'
import PhotoPicker, { type PhotoSet } from './PhotoPicker'
import { useGuardedClose } from './useGuardedClose'
import { matchesPerson } from '../../utils/clinical'
import { formatDateAr, formatDateShort, formatTime } from '../../utils/formatters'
import { C } from '../../theme'
import type { Reservation } from '../../types'

interface Props {
  /** The session being written up, when it's already known. */
  reservation?: Reservation | null
  /** Otherwise the ones to choose from. */
  choices?: Reservation[]
  onClose: () => void
  onSaved: () => void
}

const FIELDS = [
  { key: 'diagnosis', label: 'التشخيص', hint: 'حالة البشرة في الجلسة', rows: 3 },
  { key: 'treatment', label: 'العلاج المستخدم', hint: undefined, rows: 2 },
  { key: 'products_used', label: 'المنتجات المستخدمة', hint: undefined, rows: 2 },
  { key: 'next_steps', label: 'الخطوات الجاية', hint: 'موعد الجلسة الجاية أو المتابعة', rows: 2 },
] as const

/** Writes a session report. It never closes the session — money does that. */
export default function ReportModal({ reservation, choices = [], onClose, onSaved }: Props) {
  const { userProfile } = useAuth()
  const [search, setSearch] = useState('')
  const [pickedId, setPickedId] = useState('')
  const [values, setValues] = useState({ diagnosis: '', treatment: '', products_used: '', next_steps: '' })
  const [photos, setPhotos] = useState<PhotoSet>({ urls: [], files: [] })
  const [tried, setTried] = useState(false)
  const [saving, setSaving] = useState(false)
  const dirty = Object.values(values).some(v => v.trim()) || photos.files.length > 0
  const { close, dialog } = useGuardedClose(dirty, saving, onClose)

  const picked = reservation ?? choices.find(r => r.id === pickedId) ?? null
  const options = useMemo(() => {
    const found = choices.filter(r => matchesPerson(search, { name: r.client_name, phone: r.client_phone }))
    // The chosen one stays listed, or the select would show something else.
    const chosen = choices.find(r => r.id === pickedId)
    return chosen && !found.includes(chosen) ? [chosen, ...found] : found
  }, [choices, search, pickedId])

  const sessionError = picked ? undefined : 'اختاري الجلسة'
  const diagnosisError = values.diagnosis.trim().length < 2 ? 'اكتبي التشخيص' : undefined

  async function submit(e: FormEvent) {
    e.preventDefault()
    setTried(true)
    if (!picked || diagnosisError) return
    setSaving(true)
    try {
      const urls = await uploadSessionPhotos(photos.files, picked.id)
      await saveSessionReport({ ...values, reservationId: picked.id, photos: urls }, userProfile)
      toast.success('تم حفظ تقرير الجلسة ✅')
      onSaved()
    } catch (err) {
      toast.error(messageFor(err), { duration: 6000 })
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <Modal open onClose={close} title={reservation ? `تقرير جلسة — ${reservation.client_name || 'المريضة'}` : 'تقرير جلسة جديد'} width="max-w-2xl">
        <form onSubmit={submit} className="space-y-4">
          {reservation ? (
            <p className="text-xs text-gray-500 rounded-xl p-3" style={{ backgroundColor: C.bg }}>
              {formatDateAr(reservation.date)} · {formatTime(reservation.time)} · {reservation.service_name || 'خدمة'}
            </p>
          ) : (
            <Field label="الجلسة" required error={tried ? sessionError : undefined} hint="الجلسات اللي خلصت في آخر 4 شهور">
              <div className="space-y-2">
                <Input aria-label="دوري على العميلة" value={search} placeholder="دوري بالاسم أو التليفون" onChange={e => setSearch(e.target.value)} />
                <Select aria-label="الجلسة" value={pickedId} invalid={tried && !!sessionError} onChange={e => setPickedId(e.target.value)}>
                  <option value="">{options.length ? 'اختاري الجلسة...' : 'مفيش جلسات مطابقة'}</option>
                  {options.map(r => (
                    <option key={r.id} value={r.id}>
                      {r.client_name || 'بدون اسم'} — {formatDateShort(r.date)} {formatTime(r.time)} — {r.service_name || 'خدمة'}
                    </option>
                  ))}
                </Select>
              </div>
            </Field>
          )}

          {FIELDS.map(({ key, label, hint, rows }) => {
            const error = key === 'diagnosis' && tried ? diagnosisError : undefined
            return (
              <Field key={key} label={label} hint={hint} required={key === 'diagnosis'} error={error}>
                <Textarea
                  aria-label={label} rows={rows} maxLength={3000} invalid={!!error} value={values[key]}
                  onChange={e => setValues(v => ({ ...v, [key]: e.target.value }))}
                />
              </Field>
            )
          })}
          <PhotoPicker label="صور الجلسة" value={photos} onChange={setPhotos} disabled={saving} />

          <div className="flex gap-3 pt-1">
            <Button type="submit" loading={saving} className="flex-1">حفظ التقرير</Button>
            <Button type="button" variant="outline" className="flex-1" disabled={saving} onClick={close}>رجوع</Button>
          </div>
        </form>
      </Modal>
      {dialog}
    </>
  )
}
