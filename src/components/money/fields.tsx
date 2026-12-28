import type { ReactNode } from 'react'
import { Input } from '../ui/Form'
import { C } from '../../theme'
import { PAYMENT_METHODS } from '../../utils/pricing'
import type { PaymentMethod } from '../../types'

interface MoneyInputProps {
  label: string
  value: string
  onChange: (value: string) => void
  invalid?: boolean
  disabled?: boolean
  autoFocus?: boolean
  className?: string
}

/** Text rather than `type="number"`, which silently drops Arabic digits. */
export function MoneyInput({ label, value, onChange, className = '', ...props }: MoneyInputProps) {
  return (
    <Input
      {...props}
      aria-label={label}
      value={value}
      onChange={e => onChange(e.target.value)}
      type="text"
      inputMode="decimal"
      autoComplete="off"
      dir="ltr"
      placeholder="0"
      className={`font-semibold tabular-nums ${className}`}
    />
  )
}

export const PICK_METHOD = 'اختاري طريقة الدفع'

/** Opens on nothing chosen: a card payment left on «كاش» is a short drawer that evening. */
export function MethodPicker({ value, onChange, disabled, error }: {
  value: PaymentMethod | null
  error?: string
  onChange: (method: PaymentMethod) => void
  disabled?: boolean
}) {
  return (
    <div role="group" aria-label="طريقة الدفع">
    <p className="text-sm font-medium mb-2" style={{ color: C.text }}>
      طريقة الدفع <span className="text-red-500">*</span>
    </p>
    <div className="flex flex-wrap gap-2">
      {PAYMENT_METHODS.map(m => (
        <button
          key={m.value}
          type="button"
          disabled={disabled}
          aria-pressed={value === m.value}
          onClick={() => onChange(m.value)}
          className="px-4 py-2 rounded-full text-sm font-medium border transition-colors disabled:opacity-50"
          style={value === m.value
            ? { backgroundColor: C.primary, color: '#fff', borderColor: C.primary }
            : { backgroundColor: '#fff', color: C.text, borderColor: C.primarySoft }}
        >
          {m.label}
        </button>
      ))}
    </div>
    {error && <p role="alert" className="text-xs text-red-600 mt-1.5">{error}</p>}
    </div>
  )
}

const tones = {
  info: { backgroundColor: '#EFF6FF', color: '#1E40AF' },
  warn: { backgroundColor: '#FEF3C7', color: '#92400E' },
  error: { backgroundColor: '#FEE2E2', color: '#991B1B' },
  ok: { backgroundColor: '#D1FAE5', color: '#065F46' },
}

export function Notice({ tone = 'info', children }: { tone?: keyof typeof tones; children: ReactNode }) {
  return (
    <div
      role={tone === 'error' ? 'alert' : undefined}
      className="text-xs sm:text-sm rounded-xl p-3 leading-relaxed"
      style={tones[tone]}
    >
      {children}
    </div>
  )
}

/** The figures being agreed to, one under the other. */
export function Summary({ rows }: {
  rows: { label: string; value: string; color?: string; strong?: boolean }[]
}) {
  return (
    <dl className="rounded-2xl px-4 py-3 space-y-1.5" style={{ backgroundColor: C.bg }}>
      {rows.map(r => (
        <div key={r.label} className="flex items-baseline justify-between gap-3">
          <dt className="text-sm text-gray-500">{r.label}</dt>
          <dd
            className={`tabular-nums font-bold ${r.strong ? 'text-xl' : 'text-sm'}`}
            style={{ color: r.color ?? C.text }}
          >
            {r.value}
          </dd>
        </div>
      ))}
    </dl>
  )
}

/** One of several choices, laid out as cards. */
export function ChoiceCard({ active, onClick, title, hint, disabled }: {
  active: boolean
  onClick: () => void
  title: string
  hint?: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className="w-full text-start rounded-xl px-4 py-3 border-2 transition-colors disabled:opacity-50"
      style={{
        borderColor: active ? C.primary : C.primarySoft,
        backgroundColor: active ? `${C.primary}0D` : '#fff',
      }}
    >
      <span className="block text-sm font-semibold" style={{ color: active ? C.primary : C.text }}>{title}</span>
      {hint && <span className="block text-xs text-gray-500 mt-0.5">{hint}</span>}
    </button>
  )
}
