import { useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import CancelOutlined from '@mui/icons-material/CancelOutlined'
import ReceiptLongOutlined from '@mui/icons-material/ReceiptLongOutlined'
import {
  deletePackageTemplate, getAllClientPackages, getPackageTemplates,
} from '../../services/packages'
import { getServices } from '../../services/firestore'
import type { ReceiptSource } from '../../services/receipts'
import { useAuth } from '../../context/AuthContext'
import { messageFor, useLoader } from '../../hooks/useLoader'
import { useConfirm } from '../../components/ui/ConfirmDialog'
import DataTable, { type Column } from '../../components/ui/DataTable'
import EmptyState from '../../components/ui/EmptyState'
import { ErrorState, LoadingBlock } from '../../components/ui/Feedback'
import { Button, Input, Select } from '../../components/ui/Form'
import PageHeader from '../../components/ui/PageHeader'
import { BranchPill } from '../../components/ui/Pills'
import RowMenu from '../../components/ui/RowMenu'
import StatCard from '../../components/ui/StatCard'
import Tabs from '../../components/ui/Tabs'
import { ReceiptModal } from '../../components/money/Receipt'
import { ofBranch } from '../../components/money/ledger'
import { CancelPackageSheet, CollectPackageSheet } from '../../components/packages/PackageSheets'
import { PackageStateBadge, SessionsProgress } from '../../components/packages/PackageBits'
import SellPackageSheet from '../../components/packages/SellPackageSheet'
import TemplateSheet from '../../components/packages/TemplateSheet'
import { STATE_LABEL, packageDue, packageState, type PackageState } from '../../components/packages/state'
import { BRANCHES, BRANCH_INFO, asBranch } from '../../utils/branches'
import { formatDateShort, formatMoney } from '../../utils/formatters'
import { roundMoney } from '../../utils/validators'
import { serviceLabel } from '../../utils/services'
import { C } from '../../theme'
import type { Branch, ClientPackage, PackageTemplate } from '../../types'

type StateFilter = 'all' | 'owing' | PackageState

export default function Packages() {
  const { role, userProfile } = useAuth()
  const isPartner = role === 'admin' || role === 'super_admin'
  const { confirm, dialog } = useConfirm()
  const { data, loading, error, reload } = useLoader(async () => {
    const [sold, templates, services] = await Promise.all([
      getAllClientPackages(), getPackageTemplates(), getServices(),
    ])
    return { sold, templates, services }
  }, [])

  const [tab, setTab] = useState<'sold' | 'offers'>('sold')
  const [branch, setBranch] = useState<Branch | 'all'>('all')
  const [stateFilter, setStateFilter] = useState<StateFilter>('all')
  const [search, setSearch] = useState('')

  /** `templateId` null = pick the offer in the sheet. */
  const [selling, setSelling] = useState<{ templateId: string | null } | null>(null)
  const [collecting, setCollecting] = useState<ClientPackage | null>(null)
  const [cancelling, setCancelling] = useState<ClientPackage | null>(null)
  const [receipt, setReceipt] = useState<ReceiptSource | null>(null)
  const [editing, setEditing] = useState<{ template: PackageTemplate | null } | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const inBranch = useMemo(() => ofBranch(data?.sold ?? [], branch), [data, branch])
  const rows = useMemo(() => {
    const q = search.trim().toLowerCase()
    return inBranch.filter(p =>
      (stateFilter === 'all' || (stateFilter === 'owing' ? packageDue(p) > 0 : packageState(p) === stateFilter)) &&
      (!q || p.client_name.toLowerCase().includes(q) || p.name.toLowerCase().includes(q)))
  }, [inBranch, stateFilter, search])

  const count = (s: PackageState) => inBranch.filter(p => packageState(p) === s).length
  const dueIn = (b: Branch) => roundMoney(
    ofBranch(data?.sold ?? [], b).reduce((s, p) => s + packageDue(p), 0)
  )
  const offers = ofBranch(data?.templates ?? [], branch).filter(t => isPartner || t.is_active)

  const columns: Column<ClientPackage>[] = [
    {
      id: 'client', label: 'العميلة', sortValue: p => p.client_name,
      render: p => (
        <div>
          <p className="font-semibold">{p.client_name}</p>
          <p className="text-xs text-gray-500">{p.name}</p>
        </div>
      ),
    },
    { id: 'branch', label: 'الفرع', hideBelow: 'md', render: p => <BranchPill branch={asBranch(p.branch)} /> },
    {
      id: 'sessions', label: 'الجلسات', width: 130,
      sortValue: p => p.sessions_total - p.sessions_used,
      render: p => <SessionsProgress pkg={p} />,
    },
    {
      id: 'money', label: 'الفلوس', sortValue: packageDue,
      render: p => (
        <div className="whitespace-nowrap">
          <p style={{ color: C.green }}>{formatMoney(p.paid_amount)}</p>
          {packageDue(p) > 0 && <p className="text-xs font-bold" style={{ color: '#B45309' }}>فاضل {formatMoney(packageDue(p))}</p>}
        </div>
      ),
    },
    {
      id: 'expires', label: 'صالحة لحد', hideBelow: 'sm',
      // No expiry sorts after every date.
      sortValue: p => p.expires_at ?? '9999',
      render: p => <span className="text-gray-600 whitespace-nowrap">{p.expires_at ? formatDateShort(p.expires_at) : 'من غير مدة'}</span>,
    },
    { id: 'state', label: 'الحالة', render: p => <PackageStateBadge pkg={p} /> },
    {
      id: 'actions', label: '', align: 'left',
      render: p => (
        <div className="flex items-center gap-1 justify-end">
          {packageDue(p) > 0 && <Button size="sm" onClick={() => setCollecting(p)}>تحصيل</Button>}
          <RowMenu actions={[
            {
              label: 'إيصال', icon: <ReceiptLongOutlined fontSize="small" />,
              onClick: () => setReceipt({ packageId: p.id, show: 'last' }),
            },
            {
              label: 'إلغاء الباكدچ', icon: <CancelOutlined fontSize="small" />, danger: true,
              hidden: !isPartner || p.status === 'cancelled', onClick: () => setCancelling(p),
            },
          ]} />
        </div>
      ),
    },
  ]

  async function removeTemplate(t: PackageTemplate) {
    const ok = await confirm({
      title: 'مسح العرض', danger: true, confirmLabel: 'مسح',
      message: `هتمسحي «${t.name}»؟ مش هيتباع تاني، والباكدجات اللي اتباعت منه هتفضل شغالة عادي.`,
    })
    if (!ok) return
    setBusyId(t.id)
    try {
      await deletePackageTemplate(t.id, userProfile)
      toast.success('العرض اتمسح')
      reload()
    } catch (err) {
      toast.error(messageFor(err))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div dir="rtl">
      <PageHeader
        title="الباكدجات"
        subtitle="جلسات مدفوعة مقدم — كام جلسة فاضلة، ومين عليها فلوس، ومين مدتها قربت تخلص"
        action={<Button onClick={() => setSelling({ templateId: null })}>+ بيع باكدچ</Button>}
      />

      <div className="flex flex-col sm:flex-row sm:items-center gap-3 mb-5">
        <Tabs
          tabs={[
            { value: 'sold' as const, label: 'الباكدجات المباعة', count: data?.sold.length },
            { value: 'offers' as const, label: 'العروض', count: data?.templates.length },
          ]}
          value={tab} onChange={setTab}
        />
        <Select
          value={branch} aria-label="الفرع" className="sm:w-48 sm:ms-auto"
          onChange={e => setBranch(e.target.value === 'all' ? 'all' : asBranch(e.target.value))}
        >
          <option value="all">الفرعين</option>
          {BRANCHES.map(b => <option key={b} value={b}>{BRANCH_INFO[b].name}</option>)}
        </Select>
      </div>

      {loading ? <LoadingBlock /> : error || !data ? <ErrorState message={error ?? ''} onRetry={reload} /> : tab === 'sold' ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <StatCard label="شغالة" value={count('active') + count('expiring')} icon="🎁" color={C.green} />
            <StatCard label="مدتها هتخلص خلال ١٤ يوم" value={count('expiring')} icon="⏰" color={C.amber} />
            {(branch === 'all' ? BRANCHES : [branch]).map(b => (
              <StatCard
                key={b} label={`متبقي على باكدجات ${BRANCH_INFO[b].name}`}
                value={formatMoney(dueIn(b))} icon="⏳" color={BRANCH_INFO[b].color}
              />
            ))}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-[1fr_14rem] gap-3">
            <Input value={search} onChange={e => setSearch(e.target.value)} aria-label="بحث" placeholder="بحث باسم العميلة أو الباكدچ" />
            <Select value={stateFilter} onChange={e => setStateFilter(e.target.value as StateFilter)} aria-label="الحالة">
              <option value="all">كل الحالات</option>
              <option value="owing">عليها فلوس</option>
              {(Object.keys(STATE_LABEL) as PackageState[]).map(s => (
                <option key={s} value={s}>{STATE_LABEL[s].label}</option>
              ))}
            </Select>
          </div>
          <DataTable
            columns={columns} rows={rows} getRowId={p => p.id}
            empty={
              <EmptyState
                icon="🎁"
                title={inBranch.length === 0 ? 'لسه مفيش باكدجات مباعة' : 'مفيش نتايج بالفلتر ده'}
                description={inBranch.length === 0 ? 'بيعي أول باكدچ من الزرار اللي فوق' : undefined}
              />
            }
          />
        </div>
      ) : (
        <div className="space-y-4">
          {isPartner && <Button size="sm" onClick={() => setEditing({ template: null })}>+ عرض جديد</Button>}
          {offers.length === 0 ? (
            <EmptyState
              icon="🏷️" title="مفيش عروض"
              description={isPartner ? 'ضيفي عرض عشان الاستقبال يقدر يبيعه' : 'الشريكة لسه مضافتش عروض'}
            />
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {offers.map(t => (
                <div
                  key={t.id} className="bg-white rounded-2xl border shadow-sm p-5 flex flex-col gap-3"
                  style={{ borderColor: C.primarySoft, opacity: t.is_active ? 1 : 0.65 }}
                >
                  <div className="flex items-start gap-2">
                    <p className="font-bold flex-1 min-w-0 wrap-anywhere">{t.name}</p>
                    <BranchPill branch={asBranch(t.branch)} />
                  </div>
                  <p className="text-2xl font-bold" style={{ color: C.primary }}>{formatMoney(t.price)}</p>
                  <p className="text-xs text-gray-500">
                    {t.sessions} جلسات · الجلسة بـ {formatMoney(roundMoney(t.price / t.sessions))}
                    {' · '}{t.validity_days > 0 ? `صالحة ${t.validity_days} يوم` : 'من غير مدة'}
                  </p>
                  <p className="text-xs text-gray-600">
                    {t.service_ids
                      .map(id => serviceLabel(data.services.find(s => s.id === id), data.services))
                      .filter(Boolean).join('، ') || 'الخدمات اللي بتغطيها اتمسحت — عدّلي العرض'}
                  </p>
                  {t.description && <p className="text-xs text-gray-400">{t.description}</p>}
                  <div className="flex gap-2 mt-auto pt-1">
                    {t.is_active
                      ? <Button size="sm" className="flex-1" onClick={() => setSelling({ templateId: t.id })}>بيع</Button>
                      : <span className="flex-1 text-xs text-gray-500 self-center">موقوف — مبيتباعش</span>}
                    {isPartner && (
                      <>
                        <Button size="sm" variant="outline" onClick={() => setEditing({ template: t })}>تعديل</Button>
                        <Button
                          size="sm" variant="outline" disabled={busyId === t.id} onClick={() => removeTemplate(t)}
                          style={{ borderColor: '#FECACA', color: C.red }}
                        >
                          مسح
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <SellPackageSheet
        open={!!selling} templateId={selling?.templateId}
        onClose={() => setSelling(null)} onSold={() => { setSelling(null); reload() }}
      />
      <CollectPackageSheet pkg={collecting} onClose={() => setCollecting(null)} onSaved={() => { setCollecting(null); reload() }} />
      <CancelPackageSheet pkg={cancelling} onClose={() => setCancelling(null)} onSaved={() => { setCancelling(null); reload() }} />
      <ReceiptModal source={receipt} onClose={() => setReceipt(null)} />
      {editing && data && (
        <TemplateSheet
          template={editing.template} services={data.services}
          onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload() }}
        />
      )}
      {dialog}
    </div>
  )
}
