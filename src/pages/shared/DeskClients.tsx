import { useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { getClients } from '../../services/firestore'
import { useAuth } from '../../context/AuthContext'
import { useBasePath } from '../../hooks/useBasePath'
import { useLoader } from '../../hooks/useLoader'
import ClientFormModal from '../../components/clinical/ClientFormModal'
import DataTable, { type Column } from '../../components/ui/DataTable'
import EmptyState from '../../components/ui/EmptyState'
import { ErrorState, LoadingBlock } from '../../components/ui/Feedback'
import { Button, Input } from '../../components/ui/Form'
import PageHeader from '../../components/ui/PageHeader'
import { matchesPerson } from '../../utils/clinical'
import { C } from '../../theme'
import type { Client } from '../../types'

/**
 * «عميلة على التليفون»: the desk types a name or a number and opens her file.
 * The partners' list counts a year of visits and money; none of that is needed
 * to answer a call, so this one loads the files and nothing else.
 */
export default function DeskClients() {
  const base = useBasePath()
  const navigate = useNavigate()
  const { can } = useAuth()
  const [search, setSearch] = useState('')
  const [adding, setAdding] = useState(false)
  const { data, loading, error, reload } = useLoader(getClients, [])

  const found = useMemo(() => (data ?? []).filter(c => matchesPerson(search, c)), [data, search])

  const columns: Column<Client>[] = [
    {
      id: 'name', label: 'العميلة', sortValue: c => c.name ?? '',
      render: c => <Link to={`${base}/patients/${c.id}`} className="font-semibold" style={{ color: C.text }}>{c.name || 'بدون اسم'}</Link>,
    },
    { id: 'phone', label: 'التليفون', width: 180, render: c => <span className="text-gray-500"><bdi dir="ltr">{c.phone || '—'}</bdi></span> },
    {
      id: 'call', label: '', align: 'left', width: 120,
      render: c => c.phone && (
        <a href={`tel:${c.phone}`} aria-label={`اتصال بـ ${c.name}`} className="font-semibold whitespace-nowrap" style={{ color: C.primary }}>
          📞 اتصال
        </a>
      ),
    },
  ]

  return (
    <div dir="rtl">
      <PageHeader
        title="العميلات"
        subtitle="دوّري على أي عميلة بالاسم أو رقم التليفون"
        action={can('clients') && <Button onClick={() => setAdding(true)}>+ عميلة جديدة</Button>}
      />
      <Input
        autoFocus value={search} onChange={e => setSearch(e.target.value)} className="mb-4 sm:max-w-md"
        placeholder="الاسم أو جزء من الرقم..." aria-label="بحث بالاسم أو التليفون"
      />

      {error ? <ErrorState message={error} onRetry={reload} />
        : loading && !data ? <LoadingBlock />
        : found.length === 0 ? (
          <EmptyState
            icon={search.trim() ? '🔍' : '👤'}
            title={search.trim() ? 'مفيش عميلة بالاسم أو الرقم ده' : 'مفيش عميلات مسجلين'}
            description={search.trim() ? 'جربي جزء من الاسم، أو افتحي لها ملف جديد' : 'ضيفي أول عميلة، أو هتتسجل لوحدها لما تأكدي حجز من الموقع'}
          />
        ) : (
          <DataTable
            columns={columns} rows={found} getRowId={c => c.id} resetKey={search}
            onRowClick={c => navigate(`${base}/patients/${c.id}`)}
          />
        )}

      {adding && (
        <ClientFormModal onClose={() => setAdding(false)} onSaved={id => navigate(`${base}/patients/${id}`)} />
      )}
    </div>
  )
}
