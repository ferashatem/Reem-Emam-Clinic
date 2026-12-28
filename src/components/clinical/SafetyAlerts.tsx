import { safetyAlerts } from '../../utils/clinical'
import type { MedicalProfile } from '../../types'

interface Props {
  medical?: MedicalProfile | null
  /** Opens the medical file for updating. */
  onEdit?: () => void
  /** Turns each stop alert into something to tick before going on. */
  ack?: {
    checked: string[]
    onChange: (keys: string[]) => void
    /** Accepted on an earlier save — shown, not asked again. */
    already?: string[]
    error?: string
  }
  className?: string
}

/** What to read before a laser is pointed at her. Silent when there's nothing. */
export default function SafetyAlerts({ medical, onEdit, ack, className = '' }: Props) {
  const alerts = safetyAlerts(medical)
  if (alerts.length === 0) return null
  const hasStop = alerts.some(a => a.level === 'stop')
  const tone = hasStop
    ? { bg: '#FEF2F2', border: '#FCA5A5', color: '#991B1B' }
    : { bg: '#FFFBEB', border: '#FCD34D', color: '#92400E' }

  return (
    <section
      role={hasStop ? 'alert' : 'note'}
      aria-label="تنبيهات قبل الجلسة"
      className={`rounded-2xl border p-3 sm:p-4 ${className}`}
      style={{ backgroundColor: tone.bg, borderColor: tone.border, color: tone.color }}
    >
      <div className="flex items-center justify-between gap-2 mb-2">
        <p className="text-sm font-bold">{hasStop ? '⛔ راجعي قبل الجلسة' : '⚠️ خدي بالك'}</p>
        {onEdit && (
          <button type="button" onClick={onEdit} className="text-xs font-semibold underline shrink-0 py-1">
            تحديث الملف الطبي
          </button>
        )}
      </div>
      <ul className="space-y-1.5 text-sm leading-relaxed">
        {alerts.map(a => {
          const asks = ack && a.level === 'stop'
          const done = ack?.already?.includes(a.key)
          return (
            <li key={a.key} className={a.level === 'stop' ? 'font-semibold' : ''}>
              {asks && !done ? (
                <label className="flex items-start gap-2.5 cursor-pointer py-1">
                  <input
                    type="checkbox"
                    className="mt-1 w-4 h-4 shrink-0 accent-[#991B1B]"
                    checked={ack.checked.includes(a.key)}
                    onChange={e => ack.onChange(e.target.checked
                      ? [...ack.checked, a.key]
                      : ack.checked.filter(k => k !== a.key))}
                  />
                  <span>{a.text}</span>
                </label>
              ) : (
                <span>{a.level === 'stop' ? '⛔' : '•'} {a.text}{asks && ' — اتراجعت قبل كده ✓'}</span>
              )}
            </li>
          )
        })}
      </ul>
      {ack && hasStop && (
        <p className="text-xs mt-2">
          علّمي على كل تحذير بعد ما الدكتورة تراجعه — القرار ليها، والمراجعة بتتسجل باسمك على الشيت.
        </p>
      )}
      {ack?.error && <p className="text-xs font-bold text-red-600 mt-1">{ack.error}</p>}
    </section>
  )
}
