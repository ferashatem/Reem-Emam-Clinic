import { useRef, useState, type FormEvent } from 'react'
import toast from 'react-hot-toast'
import { getClients } from '../../services/firestore'
import { createFollowUp } from '../../services/followups'
import { useAuth } from '../../context/AuthContext'
import { messageFor, useLoader } from '../../hooks/useLoader'
import Modal from '../ui/Modal'
import { Button, Field, Input, Textarea } from '../ui/Form'
import ClientPicker from './ClientPicker'
import { addDaysISO } from '../../utils/deskQueues'
import { todayISO } from '../../utils/formatters'
import { isISODate } from '../../utils/validators'
import { C } from '../../theme'

const QUICK = [['بعد أسبوع', 7], ['بعد شهر', 30], ['بعد ٦ أسابيع', 42]] as const

/** Mount it fresh for every opening. */
export default function FollowUpFormModal({ onClose }: { onClose: () => void }) {
  const { userProfile } = useAuth()
  const clients = useLoader(getClients)
  const [clientId, setClientId] = useState('')
  const [dueDate, setDueDate] = useState(todayISO())
  const [reason, setReason] = useState('')
  const [note, setNote] = useState('')
  const [errors, setErrors] = useState<{ client?: string; date?: string; reason?: string }>({})
  const [saving, setSaving] = useState(false)
  const busy = useRef(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy.current) return
    const next: typeof errors = {}
    if (!clientId) next.client = 'اختاري العميلة'
    if (!isISODate(dueDate)) next.date = 'اختاري تاريخ صحيح'
    else if (dueDate < todayISO()) next.date = 'التاريخ لازم يكون النهاردة أو بعده'
    if (reason.trim().length < 2) next.reason = 'اكتبي سبب المتابعة'
    setErrors(next)
    if (Object.keys(next).length > 0) return

    busy.current = true
    setSaving(true)
    try {
      await createFollowUp({ clientId, dueDate, reason, note, actor: userProfile })
      toast.success('المتابعة اتسجلت ✅')
      onClose()
    } catch (err) {
      toast.error(messageFor(err))
    } finally {
      busy.current = false
      setSaving(false)
    }
  }

  return (
    <Modal open onClose={() => { if (!saving) onClose() }} title="متابعة جديدة">
      <form onSubmit={submit} className="space-y-5" noValidate>
        <Field label="العميلة" required error={errors.client}>
          <ClientPicker
            clients={clients.data} loading={clients.loading} error={clients.error} onRetry={clients.reload}
            selected={clients.data?.find(c => c.id === clientId) ?? null}
            onSelect={id => { setClientId(id); setErrors(e => ({ ...e, client: undefined })) }}
            invalid={!!errors.client}
          />
        </Field>
        <Field label="نتابع معاها يوم" required error={errors.date}>
          <Input
            type="date" min={todayISO()} value={dueDate} invalid={!!errors.date}
            onChange={e => { setDueDate(e.target.value); setErrors(x => ({ ...x, date: undefined })) }}
          />
          <div className="flex flex-wrap gap-2 mt-2">
            {QUICK.map(([label, days]) => (
              <button
                key={days} type="button"
                onClick={() => { setDueDate(addDaysISO(todayISO(), days)); setErrors(x => ({ ...x, date: undefined })) }}
                className="px-3 py-1.5 rounded-full text-xs border"
                style={{ borderColor: C.primarySoft, color: C.primary }}
              >
                {label}
              </button>
            ))}
          </div>
        </Field>
        <Field label="السبب" required error={errors.reason} hint="للفريق بس — مش بيتبعت للعميلة">
          <Input
            value={reason} maxLength={200} invalid={!!errors.reason}
            onChange={e => { setReason(e.target.value); setErrors(x => ({ ...x, reason: undefined })) }}
            placeholder="مثال: معاد الجلسة الجاية"
          />
        </Field>
        <Field label="ملاحظات">
          <Textarea value={note} rows={2} maxLength={500} onChange={e => setNote(e.target.value)} />
        </Field>
        <div className="flex gap-3">
          <Button type="submit" loading={saving} className="flex-1">حفظ المتابعة</Button>
          <Button type="button" variant="outline" className="flex-1" disabled={saving} onClick={onClose}>رجوع</Button>
        </div>
      </form>
    </Modal>
  )
}
