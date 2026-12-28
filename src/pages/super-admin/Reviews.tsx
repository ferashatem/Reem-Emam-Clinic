import { useState } from 'react'
import toast from 'react-hot-toast'
import { getClients, getReviews, updateReview } from '../../services/firestore'
import { messageFor, useLoader } from '../../hooks/useLoader'
import PageHeader from '../../components/ui/PageHeader'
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

  return (
    <div>
      <PageHeader title="التقييمات" subtitle="رأي العميلات في الجلسات" />
      {error ? <ErrorState message={error} onRetry={reload} />
        : loading && !data ? <LoadingBlock />
        : !data?.reviews.length ? <EmptyState icon="⭐" title="مفيش تقييمات لسه" description="أول ما عميلة تقيّم جلستها هتلاقيها هنا" />
        : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {data.reviews.map(r => {
              const stars = Math.min(5, Math.max(0, Math.round(toNumber(r.rating))))
              const at = toDate(r.created_at)
              return (
                <article key={r.id} className="bg-white rounded-2xl p-4 sm:p-5 shadow-sm border flex flex-col" style={{ borderColor: C.primarySoft }}>
                  <div className="flex items-start justify-between gap-3 mb-3">
                    <div className="min-w-0">
                      <h2 className="font-medium text-sm wrap-break-word">{data.names.get(r.client_id ?? '') ?? 'عميلة'}</h2>
                      {at && <p className="text-xs text-gray-500 mt-0.5">{formatDateShort(toISODate(at))}</p>}
                    </div>
                    <span role="img" aria-label={`${stars} من 5`} className="shrink-0 text-lg" style={{ color: C.amber }}>
                      {'★'.repeat(stars)}{'☆'.repeat(5 - stars)}
                    </span>
                  </div>
                  {r.comment && <p className="text-sm text-gray-600 mb-4 leading-relaxed wrap-break-word">{r.comment}</p>}
                  <div className="flex items-center justify-between mt-auto">
                    <Flag tone="plain">{r.is_public ? '👁️ ظاهر' : 'مخفي'}</Flag>
                    <Button size="sm" variant="outline" loading={busyId === r.id} disabled={busyId !== null} onClick={() => toggle(r)}>
                      {r.is_public ? 'إخفاء' : 'إظهار'}
                    </Button>
                  </div>
                </article>
              )
            })}
          </div>
        )}
    </div>
  )
}
