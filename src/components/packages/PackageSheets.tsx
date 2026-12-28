import { useState } from 'react'
import toast from 'react-hot-toast'
import { cancelPackage } from '../../services/packages'
import { createPayment } from '../../services/payments'
import type { ReceiptSource } from '../../services/receipts'
import { useAuth } from '../../context/AuthContext'
import { messageFor } from '../../hooks/useLoader'
import Modal from '../ui/Modal'
import { Button, Field, Textarea } from '../ui/Form'
import { MethodPicker, MoneyInput, Notice, PICK_METHOD, Summary } from '../money/fields'
import { ReceiptPanel } from '../money/Receipt'
import { packageDue, unusedValue } from './state'
import { formatMoney } from '../../utils/formatters'
import { sessionsLeft } from '../../utils/packages'
import { normalizeDigits, parseAmount, roundMoney } from '../../utils/validators'
import { C } from '../../theme'
import type { ClientPackage, PaymentMethod } from '../../types'

interface Props {
  pkg: ClientPackage | null
  onClose: () => void
  onSaved: () => void
}

/** Takes the rest of what's owed on a package. */
export function CollectPackageSheet({ pkg, ...props }: Props) {
  return pkg ? <Collect key={pkg.id} pkg={pkg} {...props} /> : null
}

function Collect({ pkg, onClose, onSaved }: Props & { pkg: ClientPackage }) {
  const { userProfile } = useAuth()
  const due = packageDue(pkg)
  const [amount, setAmount] = useState(String(due))
  const [method, setMethod] = useState<PaymentMethod | null>(null)
  const [note, setNote] = useState('')
  const [error, setError] = useState<string>()
  const [methodError, setMethodError] = useState<string>()
  const [saving, setSaving] = useState(false)
  const [receipt, setReceipt] = useState<ReceiptSource | null>(null)

  const value = parseAmount(amount)
  const paying = value.ok ? value.value : 0

  async function submit() {
    if (!value.ok) return setError(value.error)
    if (value.value > due) return setError(`المبلغ أكبر من المتبقي (${formatMoney(due)})`)
    if (!method) return setMethodError(PICK_METHOD)
    setSaving(true)
    try {
      const paymentId = await createPayment({
        package_id: pkg.id, amount: value.value, method, note, actor: userProfile,
      })
      setReceipt({ paymentId })
    } catch (err) {
      setError(messageFor(err))
      toast.error(messageFor(err))
    } finally {
      setSaving(false)
    }
  }

  function close() {
    if (saving) return
    if (receipt) onSaved()
    else onClose()
  }

  return (
    <Modal open onClose={close} title={`تحصيل باكدچ — ${pkg.client_name}`}>
      {receipt ? (
        <ReceiptPanel source={receipt} message={`اتسجل ${formatMoney(paying)}`} onDone={close} />
      ) : (
        <div className="space-y-5">
          <p className="text-sm font-semibold">{pkg.name}</p>
          <Summary rows={[
            { label: 'السعر', value: formatMoney(pkg.price) },
            { label: 'اتدفع قبل كده', value: formatMoney(pkg.paid_amount), color: C.green },
            { label: 'المطلوب', value: formatMoney(due), strong: true, color: C.primary },
            { label: 'هيفضل بعد الدفعة', value: formatMoney(Math.max(0, roundMoney(due - paying))) },
          ]} />
          <Field label="المبلغ (جنيه)" required error={error}>
            <MoneyInput
              autoFocus label="المبلغ" value={amount} invalid={!!error}
              onChange={v => { setAmount(v); setError(undefined) }}
            />
          </Field>
          <MethodPicker value={method} error={methodError} onChange={m => { setMethod(m); setMethodError(undefined) }} />
          <Textarea
            value={note} onChange={e => setNote(e.target.value)} rows={2} maxLength={500}
            aria-label="ملاحظة على الدفعة" placeholder="ملاحظة على الدفعة (اختياري)"
          />
          <div className="flex gap-3">
            <Button type="button" className="flex-1" loading={saving} onClick={submit}>تسجيل الدفعة</Button>
            <Button type="button" variant="outline" className="flex-1" disabled={saving} onClick={close}>رجوع</Button>
          </div>
        </div>
      )}
    </Modal>
  )
}

/** Stops a package, with whatever is handed back. Partners only. */
export function CancelPackageSheet({ pkg, ...props }: Props) {
  return pkg ? <Cancel key={pkg.id} pkg={pkg} {...props} /> : null
}

function Cancel({ pkg, onClose, onSaved }: Props & { pkg: ClientPackage }) {
  const { userProfile } = useAuth()
  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState<PaymentMethod | null>(null)
  const [reason, setReason] = useState('')
  const [errors, setErrors] = useState<{ amount?: string; reason?: string; method?: string; form?: string }>({})
  const [saving, setSaving] = useState(false)
  const [receipt, setReceipt] = useState<ReceiptSource | null>(null)

  const noRefund = amount.trim() === '' || Number(normalizeDigits(amount)) === 0
  const value = noRefund ? null : parseAmount(amount, 'مبلغ الاسترداد')
  const refund = value?.ok ? value.value : 0
  const suggested = unusedValue(pkg)

  async function submit() {
    const next: typeof errors = {}
    if (value && !value.ok) next.amount = value.error
    else if (refund > pkg.paid_amount) next.amount = `مينفعش ترجّعي أكتر من اللي اتدفع (${formatMoney(pkg.paid_amount)})`
    if (reason.trim().length < 3) next.reason = 'اكتبي سبب الإلغاء'
    if (refund > 0 && !method) next.method = PICK_METHOD
    setErrors(next)
    if (Object.keys(next).length > 0) return

    setSaving(true)
    try {
      await cancelPackage({
        id: pkg.id, reason, refund: refund > 0 && method ? { amount: refund, method } : null, actor: userProfile,
      })
      if (refund > 0) setReceipt({ packageId: pkg.id, show: 'last' })
      else {
        toast.success('الباكدچ اتلغت')
        onSaved()
      }
    } catch (err) {
      setErrors({ form: messageFor(err) })
    } finally {
      setSaving(false)
    }
  }

  function close() {
    if (saving) return
    if (receipt) onSaved()
    else onClose()
  }

  return (
    <Modal open onClose={close} title={`إلغاء باكدچ — ${pkg.client_name}`}>
      {receipt ? (
        <ReceiptPanel source={receipt} message={`الباكدچ اتلغت واترجّع ${formatMoney(refund)}`} onDone={close} />
      ) : (
        <div className="space-y-5">
          <Notice tone="warn">
            الإلغاء نهائي: الـ {sessionsLeft(pkg)} جلسات اللي فاضلين مش هينفع تتحسب منها تاني
            {packageDue(pkg) > 0 && `، والمتبقي عليها (${formatMoney(packageDue(pkg))}) هيتشال`}.
          </Notice>
          <Summary rows={[
            { label: 'الباكدچ', value: pkg.name },
            { label: 'الجلسات اللي اتاخدت', value: `${pkg.sessions_used} من ${pkg.sessions_total}` },
            { label: 'اتدفع', value: formatMoney(pkg.paid_amount), color: C.green },
            { label: 'هيفضل للعيادة', value: formatMoney(Math.max(0, roundMoney(pkg.paid_amount - refund))), strong: true },
          ]} />
          {pkg.paid_amount > 0 && (
            <Field
              label="المبلغ اللي هيرجع لها (جنيه)" error={errors.amount}
              hint={`سيبيه فاضي لو مفيش استرداد — قيمة الجلسات اللي متاخدتش ${formatMoney(suggested)}`}
            >
              <div className="flex gap-2">
                <MoneyInput
                  label="مبلغ الاسترداد" value={amount} invalid={!!errors.amount}
                  onChange={v => { setAmount(v); setErrors({}) }}
                />
                {suggested > 0 && (
                  <Button
                    type="button" variant="outline" className="shrink-0"
                    onClick={() => { setAmount(String(suggested)); setErrors({}) }}
                  >
                    قيمة الباقي
                  </Button>
                )}
              </div>
            </Field>
          )}
          {refund > 0 && <MethodPicker value={method} error={errors.method} onChange={m => { setMethod(m); setErrors({}) }} />}
          <Field label="سبب الإلغاء" required error={errors.reason}>
            <Textarea
              value={reason} onChange={e => { setReason(e.target.value); setErrors({}) }}
              rows={2} maxLength={200} invalid={!!errors.reason} aria-label="سبب الإلغاء"
            />
          </Field>
          {errors.form && <Notice tone="error">{errors.form}</Notice>}
          <div className="flex gap-3">
            <Button type="button" variant="danger" className="flex-1" loading={saving} onClick={submit}>
              {refund > 0 ? `إلغاء وترجيع ${formatMoney(refund)}` : 'إلغاء الباكدچ'}
            </Button>
            <Button type="button" variant="outline" className="flex-1" disabled={saving} onClick={close}>رجوع</Button>
          </div>
        </div>
      )}
    </Modal>
  )
}
