import type { ReactNode } from 'react'
import DataTable, { type Column } from '../ui/DataTable'
import { buildWhatsAppLink } from '../../utils/whatsapp'
import { C } from '../../theme'

/** One patient the desk has to reach: who, why, the message, and what's next. */
export interface Message {
  id: string
  title: string
  phone?: string
  lines: ReactNode[]
  badge?: ReactNode
  /** Marks a row that is already late. */
  late?: boolean
  /** Null when this row has no message to send. */
  message: string | null
  /** Said already — the button stays, quieter, for sending on purpose again. */
  opened: boolean
  onOpened: () => void
  actions?: ReactNode
}

export default function MessageTable({ rows, busy }: { rows: Message[]; busy: boolean }) {
  const columns: Column<Message>[] = [
    {
      id: 'client', label: 'العميلة', width: 200,
      render: m => (
        <>
          <p className="font-semibold" style={{ color: C.text }}>{m.title}</p>
          {m.phone
            ? <a href={`tel:${m.phone}`} className="text-xs text-gray-500 underline"><bdi dir="ltr">{m.phone}</bdi></a>
            : <p className="text-xs text-gray-400">مفيش رقم تليفون</p>}
        </>
      ),
    },
    {
      id: 'why', label: 'التفاصيل',
      render: m => (
        <>
          {m.lines.filter(Boolean).map((line, i) => <p key={i} className="text-xs text-gray-600 mb-1">{line}</p>)}
          {m.badge && <span className="flex flex-wrap gap-1.5">{m.badge}</span>}
          {m.message !== null && !!m.phone && !buildWhatsAppLink(m.phone, m.message) && (
            <p className="text-xs text-red-500 mt-1">الرقم ده مش رقم موبايل صحيح — مينفعش يتفتح على واتساب</p>
          )}
        </>
      ),
    },
    {
      id: 'actions', label: 'الإجراء', width: 400,
      render: m => {
        const link = m.message === null ? '' : buildWhatsAppLink(m.phone, m.message)
        return (
          <div className="flex flex-wrap items-center gap-2">
            {link && (
              <a
                href={link} target="_blank" rel="noopener noreferrer" aria-disabled={busy}
                onClick={e => { if (busy) e.preventDefault(); else m.onOpened() }}
                className="inline-flex items-center px-3 py-2 rounded-xl text-xs font-medium border whitespace-nowrap"
                style={m.opened
                  ? { borderColor: '#25D36680', color: '#128C4A' }
                  : { backgroundColor: '#128C4A', borderColor: '#128C4A', color: '#fff' }}
              >
                {m.opened ? 'افتحي الرسالة تاني' : '💬 افتحي الرسالة'}
              </a>
            )}
            {m.actions}
          </div>
        )
      },
    },
  ]
  return (
    <DataTable
      columns={columns} rows={rows} getRowId={m => m.id} minWidth={720}
      rowSx={m => (m.late ? { backgroundColor: '#FFF7ED' } : undefined)}
    />
  )
}
