import { useState } from 'react'
import { ACTION_LABELS, actionLabel, getAuditPage } from '../../services/audit'
import type { AuditCursor } from '../../services/audit'
import { getAdmins } from '../../services/firestore'
import { messageFor, useLoader } from '../../hooks/useLoader'
import toast from 'react-hot-toast'
import PageHeader from '../../components/ui/PageHeader'
import DataTable, { type Column } from '../../components/ui/DataTable'
import EmptyState from '../../components/ui/EmptyState'
import { ErrorState, LoadingBlock } from '../../components/ui/Feedback'
import { Button, Input, Select } from '../../components/ui/Form'
import { formatDateShort, formatTime, toDate, toISODate } from '../../utils/formatters'
import { C } from '../../theme'
import type { AuditEntry } from '../../types'

function when(e: AuditEntry): string {
  const at = toDate(e.at)
  if (!at) return '—'
  return `${formatDateShort(toISODate(at))} — ${formatTime(`${at.getHours()}:${String(at.getMinutes()).padStart(2, '0')}`)}`
}

const columns: Column<AuditEntry>[] = [
  { id: 'at', label: 'إمتى', width: 190, render: e => <span className="text-gray-600 whitespace-nowrap">{when(e)}</span> },
  { id: 'action', label: 'العملية', width: 170, render: e => <strong style={{ color: C.primary }}>{actionLabel(e.action)}</strong> },
  { id: 'summary', label: 'التفاصيل', render: e => <span className="wrap-break-word" style={{ color: C.text }}>{e.summary}</span> },
  { id: 'actor', label: 'مين عملها', width: 150, render: e => <span className="text-gray-600">{e.actor_name || '—'}</span> },
]

export default function AuditLog() {
  const [action, setAction] = useState('')
  const [actorId, setActorId] = useState('')
  const [search, setSearch] = useState('')
  // The names are only for the filter; without them the log still reads.
  const team = useLoader(() => getAdmins().catch(() => []), [])

  return (
    <div>
      <PageHeader title="سجل العمليات" subtitle="كل عملية مهمة، مين عملها وإمتى — ومحدش يقدر يعدّل فيه" />
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-4">
        <Select value={action} onChange={e => setAction(e.target.value)} aria-label="نوع العملية">
          <option value="">كل العمليات</option>
          {Object.entries(ACTION_LABELS).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
        </Select>
        <Select value={actorId} onChange={e => setActorId(e.target.value)} aria-label="مين عملها">
          <option value="">كل الفريق</option>
          {(team.data ?? []).map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
        </Select>
        <Input value={search} onChange={e => setSearch(e.target.value)} placeholder="دوّري في اللي ظاهر" aria-label="بحث في العمليات الظاهرة" />
      </div>
      {/* A new filter starts a new list from the top. */}
      <Entries key={`${action}|${actorId}`} action={action} actorId={actorId} search={search} />
    </div>
  )
}

function Entries({ action, actorId, search }: { action: string; actorId: string; search: string }) {
  const first = useLoader(() => getAuditPage({ action, actorId }), [])
  const [more, setMore] = useState<{ rows: AuditEntry[]; cursor: AuditCursor; done: boolean } | null>(null)
  const [busy, setBusy] = useState(false)

  if (first.error) return <ErrorState message={first.error} onRetry={first.reload} />
  if (first.loading || !first.data) return <LoadingBlock />

  const loaded = [...first.data.rows, ...(more?.rows ?? [])]
  const { cursor, done } = more ?? first.data
  const needle = search.trim().toLowerCase()
  const rows = needle
    ? loaded.filter(e => `${e.summary} ${e.actor_name} ${actionLabel(e.action)}`.toLowerCase().includes(needle))
    : loaded

  async function loadMore() {
    setBusy(true)
    try {
      const page = await getAuditPage({ action, actorId }, cursor)
      setMore(m => ({ ...page, rows: [...(m?.rows ?? []), ...page.rows] }))
    } catch (err) {
      toast.error(messageFor(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      {rows.length === 0 ? (
        <EmptyState
          icon="🔎" title="مفيش عمليات"
          description={done ? 'مفيش حاجة بالاختيارات دي' : 'مفيش حاجة في اللي اتحمّل لحد دلوقتي — حمّلي الأقدم'}
        />
      ) : (
        <DataTable columns={columns} rows={rows} getRowId={e => e.id} resetKey={search} rowsPerPageOptions={[15, 30, 60]} />
      )}
      <div className="text-center mt-5">
        {done
          ? <p className="text-xs text-gray-500">ده كل السجل</p>
          : <Button variant="outline" disabled={busy} onClick={loadMore}>{busy ? 'جارٍ التحميل...' : 'حمّلي الأقدم'}</Button>}
      </div>
    </>
  )
}
