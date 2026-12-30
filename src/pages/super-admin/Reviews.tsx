import { useState } from 'react'
import toast from 'react-hot-toast'
import { getClients, getReviews, updateReview } from '../../services/firestore'
import { messageFor, useLoader } from '../../hooks/useLoader'
import PageHeader from '../../components/ui/PageHeader'
import DataTable, { type Column } from '../../components/ui/DataTable'
import EmptyState from '../../components/ui/EmptyState'
import { ErrorState, LoadingBlock } from '../../components/ui/Feedback'
import { Button } from '../../components/ui/Form'
import { Flag } from '../../components/ops/Bits'
import { formatDateShort, toDate, toISODate, toNumber } from '../../utils/formatters'
import { C } from '../../theme'

interface Review {
  id: string
  client_id?: string
  rating?: number
  comment?: string
  is_public?: boolean
  created_at?: unknown
}

export default function Reviews() {
  const { data, loading, error, reload } = useLoader(async () => {
    const [reviews, clients] = await Promise.all([
      getReviews(),
      // Only puts a name on each one; a review still reads without it.
      getClients().catch(() => []),
    ])
    return { reviews: reviews as Review[], names: new Map(clients.map(c => [c.id, c.name])) }
  }, [])
  const [busyId, setBusyId] = useState<string | null>(null)

  async function toggle(r: Review) {
    setBusyId(r.id)
    try {
      await updateReview(r.id, { is_public: !r.is_public })
      toast.success(r.is_public ? 'التقييم اتخفى' : 'التقييم بقى ظاهر')
      reload()
    } catch (err) {
      toast.error(messageFor(err))
    } finally {
      setBusyId(null)
    }
  }

  const starsOf = (r: Review) => Math.min(5, Math.max(0, Math.round(toNumber(r.rating))))
  const columns: Column<Review>[] = [
    {
      id: 'client', label: 'العميلة', width: 190,
      render: r => <span className="font-semibold wrap-break-word">{data?.names.get(r.client_id ?? '') ?? 'عميلة'}</span>,
    },
    {
      id: 'stars', label: 'التقييم', width: 130, sortValue: starsOf,
      render: r => (
        <span role="img" aria-label={`${starsOf(r)} من 5`} className="text-lg whitespace-nowrap" style={{ color: C.amber }}>
          {'★'.repeat(starsOf(r))}{'☆'.repeat(5 - starsOf(r))}
        </span>
      ),
    },
    { id: 'comment', label: 'الرأي', render: r => <span className="text-gray-600 leading-relaxed wrap-break-word">{r.comment || '—'}</span> },
    {
      id: 'date', label: 'التاريخ', width: 130, sortValue: r => toDate(r.created_at)?.getTime() ?? 0,
      render: r => {
        const at = toDate(r.created_at)
        return <span className="text-gray-600 whitespace-nowrap">{at ? formatDateShort(toISODate(at)) : '—'}</span>
      },
    },
    { id: 'state', label: 'الحالة', width: 100, render: r => <Flag tone="plain">{r.is_public ? '👁️ ظاهر' : 'مخفي'}</Flag> },
    {
      id: 'actions', label: '', align: 'left', width: 100,
      render: r => (
        <Button size="sm" variant="outline" loading={busyId === r.id} disabled={busyId !== null} onClick={() => toggle(r)}>
          {r.is_public ? 'إخفاء' : 'إظهار'}
        </Button>
      ),
    },
  ]

  return (
    <div>
      <PageHeader title="التقييمات" subtitle="رأي العميلات في الجلسات" />
      {error ? <ErrorState message={error} onRetry={reload} />
        : loading && !data ? <LoadingBlock />
        : !data?.reviews.length ? <EmptyState icon="⭐" title="مفيش تقييمات لسه" description="أول ما عميلة تقيّم جلستها هتلاقيها هنا" />
        : <DataTable columns={columns} rows={data.reviews} getRowId={r => r.id} />}
    </div>
  )
}
