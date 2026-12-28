import type { InputHTMLAttributes, ReactNode, Ref } from 'react'
import { Button } from '../ui/Form'
import { BRANCHES, BRANCH_INFO } from '../../utils/branches'
import { C } from '../../theme'
import type { Branch } from '../../types'

const tones = {
  warn: { backgroundColor: '#FEF3C7', color: '#92400E' },
  alert: { backgroundColor: '#FEE2E2', color: '#991B1B' },
  plain: { backgroundColor: '#F3F4F6', color: '#4B5563' },
}

export function Flag({ tone, children }: { tone: keyof typeof tones; children: ReactNode }) {
  return (
    <span className="inline-block px-2 py-0.5 rounded-lg text-[11px] font-semibold" style={tones[tone]}>
      {children}
    </span>
  )
}

export function BranchPicker({ value, onChange }: { value: Branch; onChange: (b: Branch) => void }) {
  return (
    <div className="grid grid-cols-2 gap-2 p-1 rounded-xl" style={{ backgroundColor: C.bg }}>
      {BRANCHES.map(b => (
        <button
          key={b}
          type="button"
          aria-pressed={value === b}
          onClick={() => onChange(b)}
          className="py-2.5 rounded-lg text-sm font-medium transition-colors"
          style={value === b ? { backgroundColor: BRANCH_INFO[b].color, color: '#fff' } : { color: C.text }}
        >
          {BRANCH_INFO[b].icon} {BRANCH_INFO[b].name}
        </button>
      ))}
    </div>
  )
}

export function Check({
  label, hint, ...props
}: { label: string; hint?: string; ref?: Ref<HTMLInputElement> } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="flex items-start gap-2.5 text-sm cursor-pointer" style={{ color: C.text }}>
      <input {...props} type="checkbox" className="mt-1 w-4 h-4 shrink-0" style={{ accentColor: C.primary }} />
      <span>
        {label}
        {hint && <span className="block text-xs text-gray-500 mt-0.5">{hint}</span>}
      </span>
    </label>
  )
}

export function FormActions({ saving, onClose, label = 'حفظ' }: { saving: boolean; onClose: () => void; label?: string }) {
  return (
    <div className="flex gap-3 pt-1">
      <Button type="submit" loading={saving} className="flex-1">{label}</Button>
      <Button type="button" variant="outline" className="flex-1" disabled={saving} onClick={onClose}>رجوع</Button>
    </div>
  )
}
