import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { getClients, getReservations, getSessionReports } from '../../services/firestore'
import { useLoader } from '../../hooks/useLoader'
import { useBasePath } from '../../hooks/useBasePath'
import Modal from '../../components/ui/Modal'
import PageHeader from '../../components/ui/PageHeader'
import DataTable, { type Column } from '../../components/ui/DataTable'
import EmptyState from '../../components/ui/EmptyState'
import { ErrorState, LoadingBlock } from '../../components/ui/Feedback'
import { Button, Input } from '../../components/ui/Form'
import ReportBody from '../../components/clinical/ReportBody'
import ReportModal from '../../components/clinical/ReportModal'
import { matchesPerson } from '../../utils/clinical'
import { daysAgo, toDate } from '../../utils/formatters'
import { C } from '../../theme'
import type { SessionReport } from '../../types'

const dateOf = (r: SessionReport) =>
  toDate(r.session_date)?.toLocaleDateString('ar-EG-u-nu-latn', { day: 'numeric', month: 'long', year: 'numeric' }) ?? '—'

export default function SessionReports() {
  const base = useBasePath()
  const [search, setSearch] = useState('')
  const [adding, setAdding] = useState(false)
  const [selected, setSelected] = useState<SessionReport | null>(null)

  const { data, loading, error, reload } = useLoader(async () => {
    // Both partners share one patient file — neither filters by who wrote what.
    const [reports, clients, reservations] = await Promise.all([
      getSessionReports(), getClients(),
      // Reports get written while the session is fresh, so the picker only
      // needs recent ones — not every session the clinic has ever run.
      getReservations({ from: daysAgo(120) }),
    ])
    return {
      reports,
      clients: new Map(clients.map(c => [c.id, c])),
      sessions: reservations.filter(r => r.status === 'completed' && r.client_id),
    }
  }, [])

  const visible = useMemo(
    () => (data?.reports ?? []).filter(r => matchesPerson(search, data?.clients.get(r.client_id) ?? {})),
    [data, search]
  )
  const nameOf = (r: SessionReport) => data?.clients.get(r.client_id)?.name ?? 'ملف ممسوح'
  const columns: Column<SessionReport>[] = [
    {
      id: 'client', label: 'العميلة', width: 200, sortValue: nameOf,
      render: r => <span className="font-semibold" style={{ color: C.text }}>{nameOf(r)}</span>,
    },
    {
      id: 'date', label: 'تاريخ الجلسة', width: 160, sortValue: r => toDate(r.session_date)?.getTime() ?? 0,
      render: r => <span className="text-gray-600 whitespace-nowrap">{dateOf(r)}</span>,
    },
    { id: 'diagnosis', label: 'التشخيص', render: r => <span className="text-gray-600 line-clamp-2">{r.diagnosis || '—'}</span> },
    {
      id: 'photos', label: 'الصور', width: 170,
      render: r => (r.photos?.length ? (
        <span className="flex gap-1.5 items-center">
          {r.photos.slice(0, 3).map(url => (
            <img key={url} src={url} alt="" loading="lazy" className="w-9 h-9 object-cover rounded-lg" />
          ))}
          {r.photos.length > 3 && <span className="text-xs text-gray-500">+{r.photos.length - 3}</span>}
        </span>
      ) : <span className="text-gray-400">—</span>),
    },
    {
      id: 'open', label: '', align: 'left', width: 80,
      render: r => <Button size="sm" variant="outline" onClick={() => setSelected(r)}>عرض</Button>,
    },
  ]
  const add = <Button onClick={() => setAdding(true)} disabled={!data}>+ تقرير جديد</Button>

  return (
    <div dir="rtl">
      <PageHeader title="تقارير الجلسات" subtitle="اللي حصل في كل جلسة والخطوة اللي بعدها" action={add} />

      {error ? <ErrorState message={error} onRetry={reload} />
        : loading && !data ? <LoadingBlock />
        : !data || data.reports.length === 0 ? (
          <EmptyState icon="📋" title="مفيش تقارير لسه" description="اكتبي تقرير بعد كل جلسة عشان يفضل في ملف العميلة" />
        ) : (
          <>
            <Input
              aria-label="بحث" value={search} className="mb-4 sm:max-w-sm" placeholder="بحث باسم العميلة أو التليفون"
              onChange={e => setSearch(e.target.value)}
            />
            {visible.length === 0 ? (
              <EmptyState icon="🔍" title="مفيش نتائج" description="جربي اسم أو رقم تاني" />
            ) : (
              <DataTable columns={columns} rows={visible} getRowId={r => r.id} resetKey={search} onRowClick={setSelected} />
            )}
          </>
        )}

      {adding && data && (
        <ReportModal choices={data.sessions} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); reload() }} />
      )}

      <Modal open={!!selected} onClose={() => setSelected(null)} title={selected ? `تقرير — ${nameOf(selected)}` : ''} width="max-w-2xl">
        {selected && (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-3 text-xs">
              <span className="text-gray-500">{dateOf(selected)}</span>
              {data?.clients.has(selected.client_id) && (
                <Link to={`${base}/patients/${selected.client_id}`} className="font-semibold" style={{ color: C.primary }}>فتح الملف ←</Link>
              )}
            </div>
            <ReportBody report={selected} />
          </div>
        )}
      </Modal>
    </div>
  )
}
