import { useState, type FormEvent } from 'react'
import toast from 'react-hot-toast'
import { saveMedicalProfile, type MedicalInput } from '../../services/clinical'
import { useAuth } from '../../context/AuthContext'
import { messageFor } from '../../hooks/useLoader'
import Modal from '../ui/Modal'
import { Button, Field, Select, Textarea } from '../ui/Form'
import { useGuardedClose } from './useGuardedClose'
import { FITZPATRICK, MEDICAL_FLAGS } from '../../utils/clinical'
import { toDate } from '../../utils/formatters'
import { C } from '../../theme'
import type { Client } from '../../types'

interface Props {
  client: Pick<Client, 'id' | 'name' | 'medical'>
  onClose: () => void
  onSaved: () => void
}

/** Her answers to what must be asked before a laser. Mount it to open it. */
export default function MedicalProfileForm({ client, onClose, onSaved }: Props) {
  const { userProfile } = useAuth()
  const medical = client.medical
  const [form, setForm] = useState<MedicalInput>(() => ({
    ...Object.fromEntries(MEDICAL_FLAGS.map(f => [f.key, medical?.[f.key] === true])),
    fitzpatrick: medical?.fitzpatrick ?? '',
    allergies: medical?.allergies ?? '',
    current_medications: medical?.current_medications ?? '',
    chronic_conditions: medical?.chronic_conditions ?? '',
  }))
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const { close, dialog } = useGuardedClose(dirty, saving, onClose)

  function set(patch: MedicalInput) {
    setForm(f => ({ ...f, ...patch }))
    setDirty(true)
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setSaving(true)
    try {
      await saveMedicalProfile(client.id, form, userProfile, medical?.updated_at ?? null)
      toast.success('تم حفظ الملف الطبي ✅')
      onSaved()
    } catch (err) {
      toast.error(messageFor(err))
    } finally {
      setSaving(false)
    }
  }

  const updated = toDate(medical?.updated_at)
  const skin = FITZPATRICK.find(f => f.value === Number(form.fitzpatrick))

  return (
    <>
      <Modal open onClose={close} title={`الملف الطبي — ${client.name}`} width="max-w-2xl">
        <form onSubmit={submit} className="space-y-5">
          {updated && (
            <p className="text-xs text-gray-500">
              آخر تحديث {updated.toLocaleDateString('ar-EG-u-nu-latn')}
              {medical?.updated_by_name && ` · ${medical.updated_by_name}`}
            </p>
          )}

          <Field label="نوع البشرة (فيتزباتريك)" hint={skin?.description ?? 'بيتحدد من رد فعل بشرتها للشمس'}>
            <Select
              aria-label="نوع البشرة (فيتزباتريك)"
              value={form.fitzpatrick ?? ''}
              onChange={e => set({ fitzpatrick: e.target.value })}
            >
              <option value="">لسه متحددش</option>
              {FITZPATRICK.map(f => (
                <option key={f.value} value={f.value}>{f.label} — {f.description}</option>
              ))}
            </Select>
          </Field>

          <fieldset>
            <legend className="text-sm font-medium" style={{ color: C.text }}>اسأليها وعلّمي على اللي ينطبق عليها</legend>
            <p className="text-xs text-gray-400 mb-2">اللي مش متعلّم معناه إنها اتسألت وقالت لأ</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {MEDICAL_FLAGS.map(f => (
                <label
                  key={f.key}
                  className="flex items-start gap-2.5 rounded-xl border px-3 py-2.5 text-sm cursor-pointer"
                  style={form[f.key]
                    ? { borderColor: '#FCA5A5', backgroundColor: '#FEF2F2' }
                    : { borderColor: C.primarySoft }}
                >
                  <input
                    type="checkbox"
                    className="mt-1 w-4 h-4 shrink-0 accent-[#8B3A52]"
                    checked={form[f.key] === true}
                    onChange={e => set({ [f.key]: e.target.checked })}
                  />
                  <span>{f.label}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <Field label="حساسية من حاجة؟">
            <Textarea
              aria-label="حساسية" rows={2} maxLength={500} value={form.allergies}
              onChange={e => set({ allergies: e.target.value })} placeholder="بنج موضعي، كريمات، أدوية..."
            />
          </Field>
          <Field label="أدوية بتاخدها دلوقتي">
            <Textarea
              aria-label="أدوية بتاخدها دلوقتي" rows={2} maxLength={500} value={form.current_medications}
              onChange={e => set({ current_medications: e.target.value })}
            />
          </Field>
          <Field label="أمراض مزمنة">
            <Textarea
              aria-label="أمراض مزمنة" rows={2} maxLength={500} value={form.chronic_conditions}
              onChange={e => set({ chronic_conditions: e.target.value })}
            />
          </Field>

          <div className="flex gap-3 pt-1">
            <Button type="submit" loading={saving} className="flex-1">حفظ الملف الطبي</Button>
            <Button type="button" variant="outline" className="flex-1" disabled={saving} onClick={close}>رجوع</Button>
          </div>
        </form>
      </Modal>
      {dialog}
    </>
  )
}
