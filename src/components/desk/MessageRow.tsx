import type { ReactNode } from 'react'
import { buildWhatsAppLink } from '../../utils/whatsapp'
import { C } from '../../theme'

interface Props {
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
  busy: boolean
  onOpened: () => void
  children?: ReactNode
}

/** One patient the desk has to reach: who, why, the message, and what's next. */
export default function MessageRow({
  title, phone, lines, badge, late, message, opened, busy, onOpened, children,
}: Props) {
  const link = message === null ? '' : buildWhatsAppLink(phone, message)
  return (
    <li
      className="bg-white rounded-2xl border p-4 flex flex-col sm:flex-row sm:items-center gap-3"
      style={{ borderColor: late ? '#FDBA74' : C.primarySoft, backgroundColor: late ? '#FFF7ED' : '#fff' }}
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <p className="font-semibold text-sm" style={{ color: C.text }}>{title}</p>
          {badge}
        </div>
        {lines.filter(Boolean).map((line, i) => (
          <p key={i} className="text-xs text-gray-500 mt-1">{line}</p>
        ))}
        {phone
          ? <a href={`tel:${phone}`} dir="ltr" className="inline-block text-xs text-gray-500 mt-1 underline">{phone}</a>
          : <p className="text-xs text-gray-400 mt-1">مفيش رقم تليفون</p>}
        {message !== null && !!phone && !link && (
          <p className="text-xs text-red-500 mt-1">الرقم ده مش رقم موبايل صحيح — مينفعش يتفتح على واتساب</p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2 shrink-0">
        {link && (
          <a
            href={link}
            target="_blank"
            rel="noopener noreferrer"
            aria-disabled={busy}
            onClick={e => { if (busy) e.preventDefault(); else onOpened() }}
            className="inline-flex items-center px-3 py-2 rounded-xl text-xs font-medium border"
            style={opened
              ? { borderColor: '#25D36680', color: '#128C4A' }
              : { backgroundColor: '#128C4A', borderColor: '#128C4A', color: '#fff' }}
          >
            {opened ? 'افتحي الرسالة تاني' : '💬 افتحي الرسالة'}
          </a>
        )}
        {children}
      </div>
    </li>
  )
}
