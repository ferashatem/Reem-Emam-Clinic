import { useMemo, useState } from 'react'
import DeleteOutlineRounded from '@mui/icons-material/DeleteOutlineRounded'
import ReceiptLongOutlined from '@mui/icons-material/ReceiptLongOutlined'
import { getActiveServices, getPayments, getReservations } from '../../services/firestore'
import { getAllClientPackages } from '../../services/packages'
import type { ReceiptSource } from '../../services/receipts'
import { useAuth } from '../../context/AuthContext'
import { useLoader } from '../../hooks/useLoader'
import PageHeader from '../../components/ui/PageHeader'
import EmptyState from '../../components/ui/EmptyState'
import StatCard from '../../components/ui/StatCard'
import Tabs from '../../components/ui/Tabs'
import CloseSessionSheet from '../../components/session/CloseSessionSheet'
import { LoadingBlock, ErrorState } from '../../components/ui/Feedback'
import { Button, Input, Select } from '../../components/ui/Form'
import DataTable, { type Column } from '../../components/ui/DataTable'
import RowMenu from '../../components/ui/RowMenu'
import { BranchPill } from '../../components/ui/Pills'
import { ReceiptModal } from '../../components/money/Receipt'
import VoidPaymentSheet from '../../components/money/VoidPaymentSheet'
import { ofBranch, totalsByMethod } from '../../components/money/ledger'
import { CollectPackageSheet } from '../../components/packages/PackageSheets'
import { packageDue } from '../../components/packages/state'
import { BRANCHES, BRANCH_INFO, asBranch, branchOfReservation } from '../../utils/branches'
import {
  daysAgo, formatDateShort, formatMoney, formatTime, todayISO, toNumber,
} from '../../utils/formatters'
import {
  PAYMENT_METHODS, dueOf, isPriced, methodLabel, signedAmount, sumPayments,
} from '../../utils/pricing'
import { pricedService } from '../../utils/services'
import { isISODate, roundMoney } from '../../utils/validators'
import { C } from '../../theme'
import type { Branch, ClientPackage, Payment, Reservation } from '../../types'

/** How far back this screen looks — see the loader for why it isn't "forever". */
const COLLECTION_WINDOW_DAYS = 90

const signedMoney = (n: number) => `${n < 0 ? '−' : ''}${formatMoney(Math.abs(n))}`

/** A debt is a debt, whether it's for a session or for a package. */
type Debt =
  | { kind: 'session'; id: string; date: string; branch: Branch; row: Reservation }
  | { kind: 'package'; id: string; date: string; branch: Branch; row: ClientPackage }

export default function Payments() {
  const { role } = useAuth()
  const isPartner = role === 'admin' || role === 'super_admin'

  const { data, loading, error, reload } = useLoader(async () => {
    // Two different questions, so two different queries: the collections list
    // is "what came in lately", while the debt list is "what is still owed" —
    // and that one is asked by payment status, so an old debt can never fall
    // off the end of a date window. The older ledger lives in «الحسابات».
    // No client list: a payment and a booking each carry the name they were
    // made out to, so pulling every patient file to print a name was paying
    // for the whole clinic's history on every visit to this screen.
    const [payments, reservations, services, packages] = await Promise.all([
      getPayments({ from: daysAgo(COLLECTION_WINDOW_DAYS) }),
      getReservations({ unsettled: true }),
      getActiveServices(),
      getAllClientPackages(),
    ])
    return { payments, reservations, services, packages }
  }, [])

  const services = data?.services ?? []

  const today = todayISO()
  const [tab, setTab] = useState<'day' | 'all'>('day')
  const [date, setDate] = useState(today)
  const [branch, setBranch] = useState<Branch | 'all'>('all')
  const [method, setMethod] = useState('all')

  const [closing, setClosing] = useState<Reservation | null>(null)
  const [collecting, setCollecting] = useState<ClientPackage | null>(null)
  const [voiding, setVoiding] = useState<Payment | null>(null)
  const [receipt, setReceipt] = useState<ReceiptSource | null>(null)

  const payments = useMemo(() => ofBranch(data?.payments ?? [], branch), [data, branch])
  const dayPayments = useMemo(() => payments.filter(p => p.date === date), [payments, date])
  const listed = tab === 'day' ? dayPayments : payments
  const visible = useMemo(
    () => listed.filter(p => method === 'all' || (p.method ?? 'cash') === method),
    [listed, method]
  )
  /** The picked method stays on show even with nothing in it, so it can be let go of. */
  const methodTotals = useMemo(() => {
    const totals = totalsByMethod(listed)
    return method === 'all' || totals.some(m => m.method === method)
      ? totals : [...totals, { method, label: methodLabel(method), total: 0 }]
  }, [listed, method])

  /**
   * Sessions that happened (or are confirmed for today) and aren't settled yet,
   * and packages sold on credit. The price is only agreed once a session is
   * over, so a booking often sits here with no total at all — it stays until
   * someone enters what she owes. One she never came to owes nothing.
   */
  const debts = useMemo<Debt[]>(() => {
    const sessions = (data?.reservations ?? [])
      .filter(r => r.status !== 'cancelled' && r.status !== 'pending' && r.date <= today &&
        (isPriced(r) ? dueOf(r) > 0 : r.status !== 'no_show'))
      .map(r => ({ kind: 'session' as const, id: r.id, date: `${r.date} ${r.time}`, branch: branchOfReservation(r), row: r }))
    const packages = (data?.packages ?? [])
      .filter(p => packageDue(p) > 0)
      .map(p => ({ kind: 'package' as const, id: p.id, date: p.sold_at, branch: asBranch(p.branch), row: p }))
    return [...sessions, ...packages]
      .filter(d => branch === 'all' || d.branch === branch)
      .sort((a, b) => b.date.localeCompare(a.date))
  }, [data, today, branch])

  const dueOfDebt = (d: Debt) => (d.kind === 'session' ? dueOf(d.row) : packageDue(d.row))
  const dueTotal = (rows: Debt[]) => roundMoney(rows.reduce((s, d) => s + dueOfDebt(d), 0))
  const unpriced = debts.filter(d => d.kind === 'session' && !isPriced(d.row)).length

  const todayPayments = payments.filter(p => p.date === today)
  const monthPayments = payments.filter(p => p.date.startsWith(today.slice(0, 7)))
  /** The two lines keep separate books, so a joint total always says what's in it. */
  const split = (rows: Payment[]) => (branch === 'all'
    ? BRANCHES.map(b => `${BRANCH_INFO[b].short} ${signedMoney(sumPayments(ofBranch(rows, b)))}`).join(' · ')
    : BRANCH_INFO[branch].name)

  const oldest = daysAgo(COLLECTION_WINDOW_DAYS)
  const dayInRange = isISODate(date) && date >= oldest && date <= today

  const debtColumns: Column<Debt>[] = [
    {
      id: 'client', label: 'العميلة', sortValue: d => d.row.client_name ?? '',
      render: d => <p className="font-semibold" style={{ color: C.text }}>{d.row.client_name || 'عميلة محذوفة'}</p>,
    },
    {
      id: 'what', label: 'على إيه',
      render: d => (
        <span className="text-gray-600">
          {d.kind === 'session' ? d.row.service_name || '—' : `🎁 باكدچ «${d.row.name}»`}
        </span>
      ),
    },
    {
      id: 'date', label: 'التاريخ', sortValue: d => d.date, width: 170,
      render: d => (
        <span className="text-gray-600 whitespace-nowrap">
          {d.kind === 'session' ? `${formatDateShort(d.row.date)} · ${formatTime(d.row.time)}` : formatDateShort(d.row.sold_at)}
        </span>
      ),
    },
    { id: 'branch', label: 'الفرع', width: 90, render: d => <BranchPill branch={d.branch} /> },
    {
      id: 'due', label: 'المستحق', sortValue: dueOfDebt, width: 150,
      render: d => {
        const unpriced = d.kind === 'session' && !isPriced(d.row)
        const paid = toNumber(d.row.paid_amount)
        return (
          <span className="font-bold whitespace-nowrap" style={{ color: unpriced ? C.primary : '#B45309' }}>
            {unpriced ? 'لسه متسعّرتش' : formatMoney(dueOfDebt(d))}
            {paid > 0 && (
              <span className="block text-xs font-normal text-gray-500">{unpriced ? 'عربون' : 'دفعت'} {formatMoney(paid)}</span>
            )}
          </span>
        )
      },
    },
    {
      id: 'actions', label: '', align: 'left', width: 130,
      render: d => (
        <Button size="sm" onClick={() => (d.kind === 'session' ? setClosing(d.row) : setCollecting(d.row))}>
          {d.kind === 'session' && !isPriced(d.row) ? 'إنهاء الجلسة' : 'استلام'}
        </Button>
      ),
    },
  ]

  const columns: Column<Payment>[] = [
    {
      id: 'client',
      label: 'العميلة',
      sortValue: p => p.client_name ?? '',
      render: p => (
        <div>
          <p className="font-semibold" style={{ color: C.text }}>{p.client_name || '—'}</p>
          <p className="text-xs text-gray-500">
            {p.kind === 'refund' && <b style={{ color: C.red }}>استرداد · </b>}
            {p.package_id ? '🎁 باكدچ' : 'جلسة'}
          </p>
        </div>
      ),
    },
    {
      id: 'amount',
      label: 'المبلغ',
      sortValue: signedAmount,
      width: 130,
      render: p => (
        <span className="font-bold whitespace-nowrap" style={{ color: p.kind === 'refund' ? C.red : C.green }}>
          {signedMoney(signedAmount(p))}
        </span>
      ),
    },
    {
      id: 'method',
      label: 'طريقة الدفع',
      sortValue: p => methodLabel(p.method),
      width: 140,
      render: p => <span className="text-gray-600 whitespace-nowrap">{methodLabel(p.method)}</span>,
    },
    {
      id: 'branch',
      label: 'الفرع',
      hideBelow: 'md',
      width: 90,
      render: p => <BranchPill branch={asBranch(p.branch)} />,
    },
    {
      id: 'date',
      label: 'التاريخ',
      sortValue: p => p.date ?? '',
      hideBelow: 'sm',
      width: 130,
      render: p => <span className="text-gray-600 whitespace-nowrap">{formatDateShort(p.date)}</span>,
    },
    {
      id: 'staff',
      label: 'سجلتها',
      sortValue: p => p.staff_name ?? '',
      hideBelow: 'md',
      width: 140,
      render: p => <span className="text-gray-500">{p.staff_name || '—'}</span>,
    },
    {
      id: 'note',
      label: 'ملاحظة',
      hideBelow: 'lg',
      render: p => (
        <span className="text-gray-500 text-xs line-clamp-2">{p.note || '—'}</span>
      ),
    },
    {
      id: 'actions',
      label: '',
      align: 'left',
      width: 60,
      render: p => (
        <RowMenu actions={[
          {
            label: 'إيصال',
            icon: <ReceiptLongOutlined fontSize="small" />,
            onClick: () => setReceipt({ paymentId: p.id }),
          },
          {
            label: 'مسح الدفعة',
            icon: <DeleteOutlineRounded fontSize="small" />,
            onClick: () => setVoiding(p),
            danger: true,
            // A refund is final — it lowered the price along with the money.
            hidden: !isPartner || p.kind === 'refund',
          },
        ]} />
      ),
    },
  ]

  return (
    <div dir="rtl">
      <PageHeader
        title="الدفع والتحصيلات"
        subtitle="اللي اتحصّل، واللي لسه مستحق على جلسات وباكدجات"
        action={
          <Select
            value={branch} aria-label="الفرع" className="sm:w-48"
            onChange={e => setBranch(e.target.value === 'all' ? 'all' : asBranch(e.target.value))}
          >
            <option value="all">الفرعين</option>
            {BRANCHES.map(b => <option key={b} value={b}>{BRANCH_INFO[b].name}</option>)}
          </Select>
        }
      />

      {loading ? (
        <LoadingBlock />
      ) : error ? (
        <ErrorState message={error} onRetry={reload} />
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4 mb-6">
            <StatCard
              label="تحصيل النهاردة" value={signedMoney(sumPayments(todayPayments))}
              icon="💰" color={C.green} hint={split(todayPayments)}
            />
            <StatCard
              label="تحصيل الشهر" value={signedMoney(sumPayments(monthPayments))}
              icon="📆" hint={split(monthPayments)}
            />
            <StatCard
              label="مستحق على العملاء"
              value={formatMoney(dueTotal(debts))}
              icon="⏳"
              color={C.amber}
              hint={[
                ...(branch === 'all'
                  ? BRANCHES.map(b => `${BRANCH_INFO[b].short} ${formatMoney(dueTotal(debts.filter(d => d.branch === b)))}`)
                  : []),
                ...(unpriced > 0 ? [`${unpriced} جلسة لسه متسعّرتش`] : []),
              ].join(' · ') || undefined}
            />
          </div>

          {/* One-tap collection for whatever still owes money */}
          {debts.length > 0 && (
            <section className="mb-8">
              <h2 className="text-sm font-bold mb-3" style={{ color: C.primary }}>
                مستنية الدفع ({debts.length})
              </h2>
              <DataTable
                columns={debtColumns} rows={debts} getRowId={d => `${d.kind}-${d.id}`} resetKey={branch}
                rowsPerPageOptions={[5, 10, 25, 50]}
              />
            </section>
          )}

          <div className="flex flex-col lg:flex-row lg:items-center gap-3 mb-4">
            <Tabs
              tabs={[
                { value: 'day' as const, label: 'تحصيلات يوم', count: dayPayments.length },
                { value: 'all' as const, label: `آخر ${COLLECTION_WINDOW_DAYS} يوم`, count: payments.length },
              ]}
              value={tab}
              onChange={setTab}
            />
            <div className="flex gap-3 lg:ms-auto">
              {tab === 'day' && (
                <Input
                  type="date" value={date} min={oldest} max={today} aria-label="اليوم"
                  onChange={e => setDate(e.target.value)} className="min-w-0 lg:w-44"
                />
              )}
              <Select value={method} onChange={e => setMethod(e.target.value)} aria-label="طريقة الدفع" className="min-w-0 lg:w-44">
                <option value="all">كل الطرق</option>
                {PAYMENT_METHODS.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
              </Select>
            </div>
          </div>

          {methodTotals.length > 0 && (
            <div className="flex flex-wrap gap-2 mb-4" role="group" aria-label="اعرضي حسب طريقة الدفع">
              {methodTotals.map(m => (
                <MethodChip
                  key={m.method} label={m.label} total={m.total} active={method === m.method}
                  onClick={() => setMethod(method === m.method ? 'all' : m.method)}
                />
              ))}
              <MethodChip
                label={`الإجمالي${branch === 'all' ? ' (الفرعين)' : ''}`} total={sumPayments(listed)}
                active={method === 'all'} onClick={() => setMethod('all')}
              />
            </div>
          )}

          <DataTable
            columns={columns}
            rows={visible}
            getRowId={p => p.id}
            resetKey={`${tab}|${date}|${branch}|${method}`}
            empty={
              <EmptyState
                icon="💰"
                title={tab === 'day' && !dayInRange ? 'اليوم ده بره المدة المعروضة' : 'مفيش تحصيلات هنا'}
                description={tab === 'day' && !dayInRange
                  ? `الشاشة دي بتعرض آخر ${COLLECTION_WINDOW_DAYS} يوم — الأقدم في «الحسابات»`
                  : 'اقفلي الجلسة من «مستنية الدفع» فوق — المبلغ بيتسجل مع السعر'}
              />
            }
          />
        </>
      )}

      <CloseSessionSheet
        reservation={closing}
        service={closing
          ? pricedService(services.find(s => s.id === closing.service_id), services) ?? null
          : null}
        onClose={() => setClosing(null)}
        onSaved={() => { setClosing(null); reload() }}
      />
      <CollectPackageSheet
        pkg={collecting} onClose={() => setCollecting(null)}
        onSaved={() => { setCollecting(null); reload() }}
      />
      <VoidPaymentSheet
        payment={voiding} onClose={() => setVoiding(null)}
        onSaved={() => { setVoiding(null); reload() }}
      />
      <ReceiptModal source={receipt} onClose={() => setReceipt(null)} />
    </div>
  )
}

/** A method's total that also narrows the list to its payments. */
function MethodChip({ label, total, active, onClick }: {
  label: string; total: number; active: boolean; onClick: () => void
}) {
  return (
    <button
      type="button" aria-pressed={active} onClick={onClick}
      className="min-h-11 px-3 py-2 rounded-xl text-sm border cursor-pointer transition-shadow hover:shadow-md"
      style={active
        ? { backgroundColor: C.primary, borderColor: C.primary, color: '#fff' }
        : { backgroundColor: '#fff', borderColor: C.primarySoft, color: C.text }}
    >
      {label} <b style={active ? undefined : { color: total < 0 ? C.red : C.green }}>{signedMoney(total)}</b>
    </button>
  )
}
