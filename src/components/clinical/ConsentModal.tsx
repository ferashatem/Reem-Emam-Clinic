import { useState, type FormEvent } from 'react'
import toast from 'react-hot-toast'
import { saveConsent } from '../../services/clinical'
import { useAuth } from '../../context/AuthContext'
import { messageFor } from '../../hooks/useLoader'
import Modal from '../ui/Modal'
import { Button, Field, Input, Textarea } from '../ui/Form'
import SignaturePad from './SignaturePad'
import { useGuardedClose } from './useGuardedClose'
import { CONSENT_BODY, CONSENT_TITLE } from '../../utils/clinical'
import { formatDateAr, todayISO } from '../../utils/formatters'
import { C } from '../../theme'
import type { Client } from '../../types'

interface Props {
  client: Pick<Client, 'id' | 'name' | 'age'>
  onClose: () => void
  onSaved: () => void
}

/** The page she reads and signs. Mount it to open it. */
export default function ConsentModal({ client, onClose, onSaved }: Props) {
  const { userProfile } = useAuth()
  const [title, setTitle] = useState(CONSENT_TITLE)
  const [body, setBody] = useState(CONSENT_BODY)
  const [editing, setEditing] = useState(false)
  const [signer, setSigner] = useState(client.name)
  const [signature, setSignature] = useState<string | null>(null)
  const [tried, setTried] = useState(false)
  const [saving, setSaving] = useState(false)
  const dirty = !!signature || title !== CONSENT_TITLE || body !== CONSENT_BODY
  const { close, dialog } = useGuardedClose(dirty, saving, onClose)

  // What she signed is what's on the page: once there's ink, the words lock.
  const locked = !!signature
  const errors = {
    title: title.trim().length < 3 ? 'اكتبي عنوان الموافقة' : undefined,
    body: body.trim().length < 20 ? 'نص الموافقة قصير جدًا' : undefined,
    signer: signer.trim().length < 2 ? 'اكتبي اسم اللي بيوقّع' : undefined,
    signature: signature ? undefined : 'لازم توقّع الأول',
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setTried(true)
    if (Object.values(errors).some(Boolean)) return
    setSaving(true)
    try {
      await saveConsent({ clientId: client.id, title, body, signerName: signer, signature, actor: userProfile })
      toast.success('تم حفظ الموافقة ✅')
      onSaved()
    } catch (err) {
      toast.error(messageFor(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <Modal open onClose={close} title={`موافقة — ${client.name}`} width="max-w-2xl">
        <form onSubmit={submit} className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-gray-500">{formatDateAr(todayISO())}</p>
            <button
              type="button" disabled={locked} onClick={() => setEditing(v => !v)}
              className="text-xs font-semibold py-1 disabled:opacity-40" style={{ color: C.primary }}
            >
              {editing && !locked ? 'خلصت تعديل' : 'تعديل النص'}
            </button>
          </div>

          {editing && !locked ? (
            <>
              <Field label="العنوان" required error={errors.title}>
                <Input aria-label="العنوان" value={title} maxLength={120} invalid={!!errors.title} onChange={e => setTitle(e.target.value)} />
              </Field>
              <Field label="نص الموافقة" required error={errors.body}>
                <Textarea aria-label="نص الموافقة" value={body} maxLength={10_000} rows={14} invalid={!!errors.body} onChange={e => setBody(e.target.value)} />
              </Field>
            </>
          ) : (
            <div className="rounded-xl p-4 border" style={{ borderColor: C.primarySoft, backgroundColor: C.bg }}>
              <h4 className="font-bold mb-2" style={{ color: C.primary }}>{title}</h4>
              <p className="text-sm leading-loose whitespace-pre-line">{body}</p>
              {tried && (errors.title ?? errors.body) && (
                <p className="text-xs text-red-500 mt-2">{errors.title ?? errors.body}</p>
              )}
            </div>
          )}
          {locked && <p className="text-xs text-gray-400">النص اتقفل عشان اتوقّع عليه — امسحي التوقيع لو عايزة تعدّلي.</p>}

          <Field
            label="اسم اللي بيوقّع" required error={tried ? errors.signer : undefined}
            hint={client.age && client.age < 18
              ? '⚠️ العميلة أقل من 18 سنة — ولي الأمر هو اللي يوقّع، واكتبي اسمه هنا'
              : 'لو ولي الأمر هو اللي بيوقّع اكتبي اسمه'}
          >
            <Input aria-label="اسم اللي بيوقّع" value={signer} maxLength={80} invalid={tried && !!errors.signer} onChange={e => setSigner(e.target.value)} />
          </Field>

          <Field label="التوقيع" required error={tried ? errors.signature : undefined}>
            <SignaturePad signed={!!signature} onChange={setSignature} disabled={saving} />
          </Field>

          <div className="flex gap-3 pt-1">
            <Button type="submit" loading={saving} className="flex-1">حفظ الموافقة</Button>
            <Button type="button" variant="outline" className="flex-1" disabled={saving} onClick={close}>رجوع</Button>
          </div>
        </form>
      </Modal>
      {dialog}
    </>
  )
}
