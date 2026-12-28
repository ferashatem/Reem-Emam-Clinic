import { useMemo, useState } from 'react'
import { Button, Input } from '../ui/Form'
import { normalizeDigits } from '../../utils/validators'
import { C } from '../../theme'
import type { Client } from '../../types'

const SHOWN = 30

interface Props {
  clients: Client[] | null
  loading: boolean
  error: string | null
  onRetry: () => void
  /** Who is chosen — drawn from here, so a file that isn't in the list still shows. */
  selected: Pick<Client, 'id' | 'name' | 'phone'> | null
  onSelect: (id: string) => void
  invalid?: boolean
  /** Offers to open a file for whoever was typed and not found. */
  onCreate?: (typed: string) => void
}

/** Finds a patient by name or number. Once chosen she stays put until changed. */
export default function ClientPicker({
  clients, loading, error, onRetry, selected, onSelect, invalid, onCreate,
}: Props) {
  const [search, setSearch] = useState('')

  const found = useMemo(() => {
    const all = clients ?? []
    const text = search.trim().toLowerCase()
    if (!text) return all
    const digits = normalizeDigits(text).replace(/[\s-]/g, '')
    return all.filter(c =>
      (c.name ?? '').toLowerCase().includes(text) ||
      (/^\+?\d+$/.test(digits) && (c.phone ?? '').includes(digits)))
  }, [clients, search])

  if (selected) {
    return (
      <div
        className="flex items-center justify-between gap-3 rounded-xl border px-4 py-3"
        style={{ borderColor: C.primary, backgroundColor: C.bg }}
      >
        <div className="min-w-0">
          <p className="text-sm font-semibold truncate" style={{ color: C.text }}>{selected.name || 'بدون اسم'}</p>
          <p className="text-xs text-gray-500" dir="ltr" style={{ textAlign: 'right' }}>{selected.phone || '—'}</p>
        </div>
        <Button type="button" size="sm" variant="outline" onClick={() => onSelect('')}>تغيير</Button>
      </div>
    )
  }

  return (
    <div className="space-y-2">
      <Input
        value={search}
        onChange={e => setSearch(e.target.value)}
        placeholder="ابحثي بالاسم أو الرقم..."
        aria-label="بحث عن العميلة"
        invalid={invalid}
      />
      <div
        className="max-h-52 overflow-y-auto rounded-xl border"
        style={{ borderColor: invalid ? '#ef4444' : C.primarySoft }}
      >
        {error ? (
          <div className="text-center py-5 px-3 space-y-2">
            <p className="text-sm text-gray-500">{error}</p>
            <Button type="button" size="sm" variant="outline" onClick={onRetry}>حاولي تاني</Button>
          </div>
        ) : loading || !clients ? (
          <p className="text-sm text-gray-400 text-center py-6">بنجيب ملفات العميلات...</p>
        ) : found.length === 0 ? (
          <div className="text-center py-5 px-3 space-y-3">
            <p className="text-sm text-gray-500">مفيش عميلة بالاسم أو الرقم ده</p>
            {onCreate && search.trim() && (
              <Button type="button" size="sm" onClick={() => onCreate(search.trim())}>
                + افتحي ملف جديد لـ «{search.trim()}»
              </Button>
            )}
          </div>
        ) : (
          <>
            {found.slice(0, SHOWN).map(c => (
              <button
                key={c.id}
                type="button"
                onClick={() => onSelect(c.id)}
                className="w-full text-start px-4 py-3 bg-white hover:bg-[#FDF6F0] transition-colors border-b"
                style={{ borderColor: C.primarySoft }}
              >
                <span className="text-sm font-medium block">{c.name}</span>
                <span className="text-xs text-gray-500 block" dir="ltr" style={{ textAlign: 'right' }}>{c.phone}</span>
              </button>
            ))}
            {found.length > SHOWN && (
              <p className="text-xs text-gray-400 text-center py-2.5">
                و{found.length - SHOWN} كمان — اكتبي جزء من الاسم أو الرقم
              </p>
            )}
          </>
        )}
      </div>
    </div>
  )
}
