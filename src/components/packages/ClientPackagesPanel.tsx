import { useState } from 'react'
import { getClientPackages } from '../../services/packages'
import { useAuth } from '../../context/AuthContext'
import { useLoader } from '../../hooks/useLoader'
import EmptyState from '../ui/EmptyState'
import { ErrorState, LoadingBlock } from '../ui/Feedback'
import { Button } from '../ui/Form'
import { BranchPill } from '../ui/Pills'
import SellPackageSheet from './SellPackageSheet'
import { CancelPackageSheet, CollectPackageSheet } from './PackageSheets'
import { PackageStateBadge, SessionsProgress } from './PackageBits'
import { packageDue } from './state'
import { asBranch } from '../../utils/branches'
import { formatDateShort, formatMoney } from '../../utils/formatters'
import { C } from '../../theme'
import type { Client, ClientPackage } from '../../types'

/** One client's packages, for her file. */
export default function ClientPackagesPanel({ client }: { client: Client }) {
  const { role } = useAuth()
  const canCancel = role === 'admin' || role === 'super_admin'
  const { data, loading, error, reload } = useLoader(() => getClientPackages(client.id), [client.id])
  const [selling, setSelling] = useState(false)
  const [collecting, setCollecting] = useState<ClientPackage | null>(null)
  const [cancelling, setCancelling] = useState<ClientPackage | null>(null)

  const sell = <Button type="button" size="sm" onClick={() => setSelling(true)}>+ بيع باكدچ</Button>

  return (
    <div dir="rtl">
      {loading ? <LoadingBlock />
        : error || !data ? <ErrorState message={error ?? ''} onRetry={reload} />
        : data.length === 0 ? (
          <EmptyState icon="🎁" title="مالهاش باكدجات" description="لما تشتري باكدچ، جلساتها ومدتها هيظهروا هنا" action={sell} />
        ) : (
          <div className="space-y-3">
            <div className="flex justify-end">{sell}</div>
            {data.map(p => {
              const due = packageDue(p)
              return (
                <div key={p.id} className="bg-white rounded-2xl border p-4 space-y-3" style={{ borderColor: C.primarySoft }}>
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-semibold text-sm">{p.name}</p>
                    <BranchPill branch={asBranch(p.branch)} />
                    <span className="ms-auto"><PackageStateBadge pkg={p} /></span>
                  </div>
                  <SessionsProgress pkg={p} />
                  <p className="text-xs text-gray-500">
                    اتباعت {formatDateShort(p.sold_at)}
                    {p.expires_at ? ` · لحد ${formatDateShort(p.expires_at)}` : ' · من غير مدة'}
                    {p.cancel_reason && ` · سبب الإلغاء: ${p.cancel_reason}`}
                  </p>
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span style={{ color: C.green }}>اتدفع {formatMoney(p.paid_amount)}</span>
                    {due > 0 && <span className="font-bold" style={{ color: '#B45309' }}>فاضل {formatMoney(due)}</span>}
                    <span className="ms-auto flex gap-2">
                      {due > 0 && <Button type="button" size="sm" onClick={() => setCollecting(p)}>تحصيل</Button>}
                      {canCancel && p.status !== 'cancelled' && (
                        <Button
                          type="button" size="sm" variant="outline" onClick={() => setCancelling(p)}
                          style={{ borderColor: '#FECACA', color: C.red }}
                        >
                          إلغاء
                        </Button>
                      )}
                    </span>
                  </div>
                </div>
              )
            })}
          </div>
        )}

      <SellPackageSheet
        open={selling} client={client} onClose={() => setSelling(false)}
        onSold={() => { setSelling(false); reload() }}
      />
      <CollectPackageSheet
        pkg={collecting} onClose={() => setCollecting(null)}
        onSaved={() => { setCollecting(null); reload() }}
      />
      <CancelPackageSheet
        pkg={cancelling} onClose={() => setCancelling(null)}
        onSaved={() => { setCancelling(null); reload() }}
      />
    </div>
  )
}
