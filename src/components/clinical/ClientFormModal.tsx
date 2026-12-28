import { useState } from 'react'
import { useForm } from 'react-hook-form'
import toast from 'react-hot-toast'
import { createClient, updateClient } from '../../services/firestore'
import { messageFor } from '../../hooks/useLoader'
import Modal from '../ui/Modal'
import { Button, Field, Input, Select, Textarea } from '../ui/Form'
import { SKIN_TYPES, SOURCE_LABELS } from './sources'
import { useGuardedClose } from './useGuardedClose'
import { parseNumber, validateEgyptianPhone } from '../../utils/validators'
import type { Client } from '../../types'

interface FormValues {
  name: string
  phone: string
  age: string
  skin_type: string
  source: string
  notes: string
}

interface Props {
  /** Absent = a new file. */
  client?: Client | null
  onClose: () => void
  onSaved: (id: string) => void
}

const parseAge = (v: string) => parseNumber(v, { label: 'السن', min: 1, max: 120, integer: true })

/** Opens a patient file, or corrects one. Mount it to open it. */
export default function ClientFormModal({ client, onClose, onSaved }: Props) {
  const [saving, setSaving] = useState(false)
  const { register, handleSubmit, formState: { errors, isDirty } } = useForm<FormValues>({
    defaultValues: {
      name: client?.name ?? '', phone: client?.phone ?? '', age: client?.age != null ? String(client.age) : '',
      skin_type: client?.skin_type ?? '', source: client?.source ?? '', notes: client?.notes ?? '',
    },
  })
  const { close, dialog } = useGuardedClose(isDirty, saving, onClose)

  async function onSubmit(v: FormValues) {
    const age = v.age.trim() ? parseAge(v.age) : null
    setSaving(true)
    try {
      const data = {
        name: v.name, phone: v.phone, age: age?.ok ? age.value : null,
        skin_type: v.skin_type || null, source: v.source || null, notes: v.notes.trim(),
      }
      let id = client?.id ?? ''
      let missed = 0
      if (client) missed = await updateClient(client.id, data)
      else id = (await createClient({ ...data, uid: null })).id
      toast.success(client ? 'تم حفظ بيانات العميلة ✅' : 'تم فتح الملف ✅')
      if (missed > 0) toast.error(`البيانات اتحفظت، بس فيه ${missed} حجز لسه عليه الاسم أو الرقم القديم`, { duration: 7000 })
      onSaved(id)
    } catch (err) {
      toast.error(messageFor(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <Modal open onClose={close} title={client ? 'تعديل بيانات العميلة' : 'عميلة جديدة'}>
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
          <Field label="الاسم" required error={errors.name?.message}>
            <Input
              {...register('name', { validate: v => v.trim().length >= 2 || 'اكتبي الاسم' })}
              aria-label="الاسم" maxLength={80} invalid={!!errors.name}
            />
          </Field>
          <Field label="رقم التليفون" required error={errors.phone?.message}>
            <Input
              {...register('phone', {
                required: 'اكتبي الرقم', validate: v => validateEgyptianPhone(v) || 'الرقم مش صحيح',
              })}
              aria-label="رقم التليفون" invalid={!!errors.phone} dir="ltr" inputMode="tel" placeholder="01xxxxxxxxx"
            />
          </Field>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Field label="السن" error={errors.age?.message}>
              <Input
                {...register('age', {
                  validate: v => {
                    if (!v.trim()) return true
                    const r = parseAge(v)
                    return r.ok || r.error
                  },
                })}
                aria-label="السن" inputMode="numeric" invalid={!!errors.age}
              />
            </Field>
            <Field label="نوع البشرة">
              <Select {...register('skin_type')} aria-label="نوع البشرة">
                <option value="">—</option>
                {SKIN_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
              </Select>
            </Field>
            <Field label="عرفت عننا من">
              <Select {...register('source')} aria-label="عرفت عننا من">
                <option value="">—</option>
                {Object.entries(SOURCE_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </Select>
            </Field>
          </div>
          <Field label="ملاحظات عامة" hint="الأمراض والأدوية والحساسية مكانهم «الملف الطبي»">
            <Textarea {...register('notes')} aria-label="ملاحظات عامة" rows={3} maxLength={2000} />
          </Field>
          <div className="flex gap-3 pt-1">
            <Button type="submit" loading={saving} className="flex-1">{client ? 'حفظ' : 'افتحي الملف'}</Button>
            <Button type="button" variant="outline" className="flex-1" disabled={saving} onClick={close}>رجوع</Button>
          </div>
        </form>
      </Modal>
      {dialog}
    </>
  )
}
