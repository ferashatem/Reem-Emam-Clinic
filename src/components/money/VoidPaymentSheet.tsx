import { useState } from 'react'
import toast from 'react-hot-toast'
import { voidPayment } from '../../services/payments'
import { useAuth } from '../../context/AuthContext'
import { messageFor } from '../../hooks/useLoader'
import Modal from '../ui/Modal'
import { Button, Field, Textarea } from '../ui/Form'
import { Notice } from './fields'
import { formatDateShort, formatMoney } from '../../utils/formatters'
import type { Payment } from '../../types'

interface Props {
  payment: Payment | null
  onClose: () => void
  onSaved: () => void
}

/** Strikes out a payment typed by mistake — with the reason, for whoever asks later. */
export default function VoidPaymentSheet({ payment, ...props }: Props) {
  return payment ? <Sheet key={payment.id} payment={payment} {...props} /> : null
}

function Sheet({ payment: p, onClose, onSaved }: Props & { payment: Payment }) {
  const { userProfile } = useAuth()
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string>()
  const [saving, setSaving] = useState(false)
  const close = () => { if (!saving) onClose() }

  async function submit() {
    if (reason.trim().length < 3) return setError('اكتبي سبب المسح')
    setSaving(true)
    try {
      await voidPayment(p.id, reason, userProfile)
      toast.success('الدفعة اتمسحت')
      onSaved()
    } catch (err) {
      setError(messageFor(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal open onClose={close} title="مسح دفعة" width="max-w-md">
      <div className="space-y-5">
        <p className="text-sm">
          {formatMoney(p.amount)} من <b>{p.client_name || 'العميلة'}</b> يوم {formatDateShort(p.date)}
        </p>
        <Notice tone="warn">
          المسح للدفعة اللي اتسجلت بالغلط بس، والمبلغ هيرجع مستحق عليها.
          لو رجّعتي فلوس فعلاً، سجليها «استرداد» من حساب الجلسة أو إلغاء الباكدچ.
        </Notice>
        <Field label="السبب" required error={error}>
          <Textarea
            autoFocus value={reason} rows={2} maxLength={200} invalid={!!error} aria-label="سبب المسح"
            onChange={e => { setReason(e.target.value); setError(undefined) }}
          />
        </Field>
        <div className="flex gap-3">
          <Button type="button" variant="danger" className="flex-1" loading={saving} onClick={submit}>مسح الدفعة</Button>
          <Button type="button" variant="outline" className="flex-1" disabled={saving} onClick={close}>رجوع</Button>
        </div>
      </div>
    </Modal>
  )
}
