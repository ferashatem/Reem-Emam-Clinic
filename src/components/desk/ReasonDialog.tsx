import { useState, type ReactNode } from 'react'
import Modal from '../ui/Modal'
import { Button, Field, Textarea } from '../ui/Form'
import { C } from '../../theme'

interface Props {
  title: string
  message?: ReactNode
  label: string
  /** One-tap answers for the usual reasons. */
  suggestions: string[]
  confirmLabel: string
  onClose: () => void
  /** Resolves true once it's saved; on a failure the text stays put. */
  onSubmit: (reason: string) => Promise<boolean>
}

/** Asks why before something is called off. Mount it fresh for every opening. */
export default function ReasonDialog({
  title, message, label, suggestions, confirmLabel, onClose, onSubmit,
}: Props) {
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  async function submit() {
    if (saving) return
    if (reason.trim().length < 2) return setError('اكتبي السبب')
    setSaving(true)
    if (await onSubmit(reason.trim())) onClose()
    else setSaving(false)
  }

  return (
    <Modal open onClose={() => { if (!saving) onClose() }} title={title} width="max-w-md">
      <div className="space-y-4">
        {message && <div className="text-sm text-gray-600 leading-relaxed">{message}</div>}
        <div className="flex flex-wrap gap-2">
          {suggestions.map(s => (
            <button
              key={s} type="button"
              onClick={() => { setReason(s); setError('') }}
              className="px-3 py-1.5 rounded-full text-xs font-medium border"
              style={reason === s
                ? { backgroundColor: C.primary, color: '#fff', borderColor: C.primary }
                : { borderColor: C.primarySoft, color: C.text }}
            >
              {s}
            </button>
          ))}
        </div>
        <Field label={label} required error={error}>
          <Textarea
            value={reason} rows={2} maxLength={200} invalid={!!error}
            onChange={e => { setReason(e.target.value); setError('') }}
          />
        </Field>
        <div className="flex gap-3">
          <Button variant="danger" className="flex-1" loading={saving} onClick={submit}>{confirmLabel}</Button>
          <Button variant="outline" className="flex-1" disabled={saving} onClick={onClose}>رجوع</Button>
        </div>
      </div>
    </Modal>
  )
}
