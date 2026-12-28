import { useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { getClients } from '../../services/firestore'
import { useBasePath } from '../../hooks/useBasePath'
import { useLoader } from '../../hooks/useLoader'
import ClientFormModal from '../../components/clinical/ClientFormModal'
import EmptyState from '../../components/ui/EmptyState'
import { ErrorState, LoadingBlock } from '../../components/ui/Feedback'
import { Button, Input } from '../../components/ui/Form'
import PageHeader from '../../components/ui/PageHeader'
import { matchesPerson } from '../../utils/clinical'
import { C } from '../../theme'

const SHOWN = 30

/**
 * «عميلة على التليفون»: the desk types a name or a number and opens her file.
 * The partners' list counts a year of visits and money; none of that is needed
 * to answer a call, so this one loads the files and nothing else.
 */
export default function DeskClients() {
  const base = useBasePath()
  const navigate = useNavigate()
  const [search, setSearch] = useState('')
  const [adding, setAdding] = useState(false)
  const { data, loading, error, reload } = useLoader(getClients, [])

  const found = useMemo(() => (data ?? []).filter(c => matchesPerson(search, c)), [data, search])

  return (
    <div dir="rtl">
      <PageHeader
        title="العميلات"
        subtitle="دوّري على أي عميلة بالاسم أو رقم التليفون"
        action={<Button onClick={() => setAdding(true)}>+ عميلة جديدة</Button>}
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
          <>
            <ul className="bg-white rounded-2xl border shadow-sm overflow-hidden" style={{ borderColor: C.primarySoft }}>
              {found.slice(0, SHOWN).map(c => (
                <li key={c.id} className="flex items-center border-b last:border-b-0" style={{ borderColor: C.primarySoft }}>
                  <Link to={`${base}/patients/${c.id}`} className="flex-1 min-w-0 px-4 py-3 hover:bg-[#FDF6F0]">
                    <span className="block text-sm font-semibold truncate" style={{ color: C.text }}>{c.name || 'بدون اسم'}</span>
                    <span className="block text-xs text-gray-500" dir="ltr" style={{ textAlign: 'right' }}>{c.phone}</span>
                  </Link>
                  {c.phone && (
                    <a
                      href={`tel:${c.phone}`} aria-label={`اتصال بـ ${c.name}`}
                      className="shrink-0 px-4 py-3 text-sm font-semibold" style={{ color: C.primary }}
                    >
                      📞 اتصال
                    </a>
                  )}
                </li>
              ))}
            </ul>
            {found.length > SHOWN && (
              <p className="text-xs text-gray-500 text-center py-3">
                و{found.length - SHOWN} كمان — اكتبي جزء من الاسم أو الرقم
              </p>
            )}
          </>
        )}

      {adding && (
        <ClientFormModal onClose={() => setAdding(false)} onSaved={id => navigate(`${base}/patients/${id}`)} />
      )}
    </div>
  )
}
