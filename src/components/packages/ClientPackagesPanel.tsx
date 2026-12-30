import { useState } from 'react'
import { getClientPackages } from '../../services/packages'
import { useAuth } from '../../context/AuthContext'
import { useLoader } from '../../hooks/useLoader'
import DataTable, { type Column } from '../ui/DataTable'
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
  const { role, can } = useAuth()
  const canCancel = role === 'admin' || role === 'super_admin'
  const { data, loading, error, reload } = useLoader(() => getClientPackages(client.id), [client.id])
  const [selling, setSelling] = useState(false)
  const [collecting, setCollecting] = useState<ClientPackage | null>(null)
  const [cancelling, setCancelling] = useState<ClientPackage | null>(null)

  const sell = can('packages') ? <Button type="button" size="sm" onClick={() => setSelling(true)}>+ بيع باكدچ</Button> : undefined

  const columns: Column<ClientPackage>[] = [
    {
      id: 'name', label: 'الباكدچ',
      render: p => (
        <>
          <p className="font-semibold">{p.name}</p>
          <BranchPill branch={asBranch(p.branch)} className="mt-1" />
        </>
      ),
    },
    { id: 'sessions', label: 'الجلسات', width: 180, render: p => <SessionsProgress pkg={p} /> },
    {
      id: 'dates', label: 'المدة', width: 170,
      render: p => (
        <span className="text-xs text-gray-600">
          اتباعت {formatDateShort(p.sold_at)}
          <span className="block">{p.expires_at ? `لحد ${formatDateShort(p.expires_at)}` : 'من غير مدة'}</span>
        </span>
      ),
    },
    {
      id: 'money', label: 'الفلوس', width: 140,
      render: p => (
        <>
          <p className="whitespace-nowrap" style={{ color: C.green }}>اتدفع {formatMoney(p.paid_amount)}</p>
          {packageDue(p) > 0 && <p className="font-bold whitespace-nowrap" style={{ color: '#B45309' }}>فاضل {formatMoney(packageDue(p))}</p>}
        </>
      ),
    },
    {
      id: 'state', label: 'الحالة', width: 150,
      render: p => (
        <>
          <PackageStateBadge pkg={p} />
          {p.cancel_reason && <p className="text-xs text-gray-500 mt-1">السبب: {p.cancel_reason}</p>}
        </>
      ),
    },
    {
      id: 'actions', label: '', align: 'left', width: 160,
      render: p => (
        <div className="flex gap-2 sm:justify-end">
          {packageDue(p) > 0 && can('collect') && <Button type="button" size="sm" onClick={() => setCollecting(p)}>تحصيل</Button>}
          {canCancel && p.status !== 'cancelled' && (
            <Button type="button" size="sm" variant="outline" onClick={() => setCancelling(p)} style={{ borderColor: '#FECACA', color: C.red }}>
              إلغاء
            </Button>
          )}
        </div>
      ),
    },
  ]

  return (
    <div dir="rtl">
      {loading ? <LoadingBlock />
        : error || !data ? <ErrorState message={error ?? ''} onRetry={reload} />
        : data.length === 0 ? (
          <EmptyState icon="🎁" title="مالهاش باكدجات" description="لما تشتري باكدچ، جلساتها ومدتها هيظهروا هنا" action={sell} />
        ) : (
          <div className="space-y-3">
            <div className="flex justify-end">{sell}</div>
            <DataTable columns={columns} rows={data} getRowId={p => p.id} minWidth={760} rowsPerPageOptions={[5, 10, 25]} />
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
