import { useState, type FormEvent } from 'react'
import toast from 'react-hot-toast'
import { revokeConsent } from '../../services/clinical'
import { useAuth } from '../../context/AuthContext'
import { messageFor } from '../../hooks/useLoader'
import Modal from '../ui/Modal'
import { Button, Field, Textarea } from '../ui/Form'
import { formatDateShort, toDate } from '../../utils/formatters'
import { C } from '../../theme'
import type { Consent } from '../../types'

/** One signed page. `onRevoked` is given only to those allowed to revoke it. */
export default function ConsentCard({ consent: c, onRevoked }: { consent: Consent; onRevoked?: () => void }) {
  const { userProfile } = useAuth()
  const [open, setOpen] = useState(false)
  const [revoking, setRevoking] = useState(false)
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const revoked = toDate(c.revoked_at)

  async function revoke(e: FormEvent) {
    e.preventDefault()
    if (reason.trim().length < 3) return setError('اكتبي سبب الإلغاء')
    setSaving(true)
    try {
      await revokeConsent(c.id, reason, userProfile)
      toast.success('تم إلغاء الموافقة')
      setRevoking(false)
      onRevoked?.()
    } catch (err) {
      toast.error(messageFor(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className={`bg-white rounded-2xl border p-4 ${revoked ? 'opacity-70' : ''}`} style={{ borderColor: C.primarySoft }}>
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex-1 min-w-40">
          <p className="font-semibold text-sm">{c.title}</p>
          <p className="text-xs text-gray-500 mt-1">
            وقّع: {c.signer_name} · {formatDateShort(c.signed_date)}
            {c.created_by_name && ` · سجّلها ${c.created_by_name}`}
          </p>
          <p className="text-xs font-semibold mt-1" style={{ color: revoked ? C.red : C.green }}>
            {revoked ? `اتلغت ${revoked.toLocaleDateString('ar-EG-u-nu-latn')}` : 'سارية ✓'}
          </p>
        </div>
        <img src={c.signature} alt={`توقيع ${c.signer_name}`} className="h-16 max-w-40 object-contain rounded-lg bg-white border" style={{ borderColor: C.primarySoft }} />
      </div>
      {open && (
        <p className="text-sm leading-loose whitespace-pre-line rounded-xl p-3 mt-3" style={{ backgroundColor: C.bg }}>{c.body}</p>
      )}
      <div className="flex gap-2 mt-3">
        <Button type="button" size="sm" variant="outline" aria-expanded={open} onClick={() => setOpen(v => !v)}>
          {open ? 'إخفاء النص' : 'عرض النص'}
        </Button>
        {onRevoked && !revoked && (
          <Button type="button" size="sm" variant="ghost" style={{ color: C.red }} onClick={() => setRevoking(true)}>إلغاء الموافقة</Button>
        )}
      </div>

      <Modal open={revoking} onClose={() => { if (!saving) setRevoking(false) }} title="إلغاء الموافقة" width="max-w-sm">
        <form onSubmit={revoke} className="space-y-4">
          <p className="text-sm text-gray-600">الورقة الموقعة هتفضل محفوظة في الملف، بس مش هتتحسب سارية.</p>
          <Field label="السبب" required error={error}>
            <Textarea aria-label="السبب" rows={2} maxLength={200} value={reason} invalid={!!error} onChange={e => { setReason(e.target.value); setError('') }} />
          </Field>
          <div className="flex gap-3">
            <Button type="submit" variant="danger" loading={saving} className="flex-1">إلغاء الموافقة</Button>
            <Button type="button" variant="outline" disabled={saving} className="flex-1" onClick={() => setRevoking(false)}>رجوع</Button>
          </div>
        </form>
      </Modal>
    </div>
  )
}
