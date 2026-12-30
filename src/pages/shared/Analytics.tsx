import { useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import { getAnalyticsData } from '../../services/insights'
import type { AnalyticsData } from '../../services/insights'
import { useLoader } from '../../hooks/useLoader'
import PageHeader from '../../components/ui/PageHeader'
import StatCard from '../../components/ui/StatCard'
import DataTable from '../../components/ui/DataTable'
import Tabs from '../../components/ui/Tabs'
import { ErrorState, LoadingBlock } from '../../components/ui/Feedback'
import { Button, Field, Input } from '../../components/ui/Form'
import { ChartCard, ChartEmpty, Columns, HBars } from '../../components/charts/Bars'
import {
  attendance, averageTicket, byHour, byPerformer, byWeekday, defaultBucket, discountsGiven,
  newVsReturning, outstandingDebt, packagesSold, presetRange, rangeError, ratio,
  revenueByMethod, revenueSeries, topServices,
} from '../../utils/analytics'
import type { Bucket, DateRange, Preset, Tally } from '../../utils/analytics'
import { BRANCHES, BRANCH_INFO, asBranch, branchName, branchOfReservation } from '../../utils/branches'
import { downloadXlsx } from '../../utils/xlsx'
import type { XlsxCell, XlsxTable } from '../../utils/xlsx'
import { formatDateShort, formatMoney, formatTime, todayISO } from '../../utils/formatters'
import { methodLabel, sumPayments } from '../../utils/pricing'
import { C } from '../../theme'
import type { Branch } from '../../types'

const PRESETS: { value: Preset; label: string }[] = [
  { value: 'this_month', label: 'الشهر ده' },
  { value: 'last_month', label: 'الشهر اللي فات' },
  { value: 'three_months', label: 'آخر ٣ شهور' },
  { value: 'this_year', label: 'السنة دي' },
  { value: 'custom', label: 'فترة محددة' },
]
const BUCKETS: { value: Bucket; label: string }[] = [
  { value: 'day', label: 'بالأيام' }, { value: 'week', label: 'بالأسابيع' }, { value: 'month', label: 'بالشهور' },
]

const number = (n: number) => n.toLocaleString('ar-EG-u-nu-latn')
const percent = (r: number | null) =>
  r === null ? 'مفيش بيانات' : r.toLocaleString('ar-EG-u-nu-latn', { style: 'percent', maximumFractionDigits: 1 })

/** Every figure for one branch over one period — the cards and the file read the same. */
function report(d: AnalyticsData, branch: Branch, range: DateRange, bucket: Bucket) {
  const rows = d.reservations.filter(r => branchOfReservation(r) === branch)
  const payments = d.payments.filter(p => asBranch(p.branch) === branch)
  const inBranch = (p: { branch?: Branch }) => asBranch(p.branch) === branch
  return {
    revenue: sumPayments(payments),
    refunds: sumPayments(payments.filter(p => p.kind === 'refund')),
    series: revenueSeries(payments, range, bucket),
    methods: revenueByMethod(payments),
    visits: attendance(rows),
    ticket: averageTicket(rows),
    services: topServices(rows, d.packages),
    performers: byPerformer(rows, d.packages),
    hours: byHour(rows),
    weekdays: byWeekday(rows),
    clients: newVsReturning(rows, d.newClients),
    discounts: discountsGiven(rows),
    sold: packagesSold(d.sold.filter(inBranch)),
    debt: outstandingDebt(
      d.unsettled.filter(r => branchOfReservation(r) === branch), d.unsettledPackages.filter(inBranch)
    ),
  }
}
type Report = ReturnType<typeof report>

function exportTables(r: Report): XlsxTable[] {
  const pct = (v: number | null): XlsxCell => ({ value: v ?? 'مفيش بيانات', kind: 'percent' })
  const count = (value: number): XlsxCell => ({ value, kind: 'count' })
  const pair = (label: string, value: string, kind: 'money' | 'count'): XlsxTable['columns'] =>
    [{ label, kind: 'text' }, { label: value, kind }]
  const tallies = (title: string, label: string, list: Tally[]): XlsxTable => ({
    title, rows: list.map(t => [t.label, t.count, t.value]),
    columns: [{ label, kind: 'text' }, { label: 'عدد الجلسات', kind: 'count' }, { label: 'القيمة (جنيه)', kind: 'money' }],
  })
  return [
    {
      title: 'ملخص', columns: pair('البند', 'القيمة', 'money'),
      rows: [
        ['صافي التحصيل (جنيه)', r.revenue],
        ['منها فلوس اترجعت (جنيه)', Math.abs(r.refunds)],
        ['جلسات خلصت', count(r.visits.done)],
        ['متوسط سعر الجلسة (جنيه)', r.ticket ?? 'مفيش بيانات'],
        ['محضرتش', count(r.visits.noShow)],
        ['نسبة عدم الحضور', pct(r.visits.noShowRate)],
        ['ملغي', count(r.visits.cancelled)],
        ['نسبة الإلغاء', pct(r.visits.cancelRate)],
        ['عميلات جداد', count(r.clients.fresh)],
        ['عميلات رجعوا', count(r.clients.returning)],
        ['باكدجات اتباعت', count(r.sold.count)],
        ['قيمة الباكدجات (جنيه)', r.sold.value],
        ['باكدجات اتلغت من اللي اتباع', count(r.sold.cancelled)],
        ['جلسات عليها خصم', count(r.discounts.count)],
        ['إجمالي الخصومات (جنيه)', r.discounts.value],
        ['مديونيات دلوقتي (جنيه)', r.debt.total],
      ],
    },
    { title: 'صافي التحصيل', columns: pair('الفترة', 'المبلغ (جنيه)', 'money'), rows: r.series.map(p => [p.label, p.value]) },
    {
      title: 'طرق الدفع', columns: pair('الطريقة', 'المبلغ (جنيه)', 'money'),
      rows: r.methods.map(m => [methodLabel(m.method).replace(/\p{Extended_Pictographic}/gu, '').trim(), m.value]),
    },
    tallies('الخدمات', 'الخدمة', r.services),
    tallies('الفريق', 'الاسم', r.performers),
    { title: 'أيام الأسبوع', columns: pair('اليوم', 'عدد الجلسات', 'count'), rows: r.weekdays.map(w => [w.day, w.count]) },
    { title: 'الساعات', columns: pair('الساعة', 'عدد الجلسات', 'count'), rows: r.hours.map(h => [formatTime(h.hour), h.count]) },
  ]
}

export default function Analytics() {
  const [branch, setBranch] = useState<Branch>('laser')
  const [preset, setPreset] = useState<Preset>('this_month')
  const [range, setRange] = useState<DateRange>(() => presetRange('this_month'))
  const [draft, setDraft] = useState<DateRange>(range)
  const [bucket, setBucket] = useState<Bucket>(() => defaultBucket(range))
  const { data, loading, error, reload } = useLoader(
    // Carried with the answer, so old rows are never drawn on a new period's axis.
    async () => ({ range, rows: await getAnalyticsData(range) }), [range.from, range.to]
  )

  function apply(next: DateRange) {
    setRange(next)
    setBucket(defaultBucket(next))
  }

  function pick(p: Preset) {
    setPreset(p)
    if (p === 'custom') setDraft(range)
    else apply(presetRange(p))
  }

  const r = useMemo(() => data && report(data.rows, branch, data.range, bucket), [data, branch, bucket])
  const problem = preset === 'custom' ? rangeError(draft) : null
  const color = BRANCH_INFO[branch].color

  function exportExcel() {
    if (!r || !data) return
    try {
      downloadXlsx(`تقرير-${branchName(branch)}-${data.range.from}-${data.range.to}`, [{
        name: 'التقرير', title: `تقرير ${branchName(branch)}`,
        subtitle: `من ${formatDateShort(data.range.from)} لـ ${formatDateShort(data.range.to)}`,
        widths: [36, 18, 18], tables: exportTables(r),
      }])
    } catch {
      toast.error('مقدرناش ننزّل الملف — حاولي تاني')
    }
  }

  return (
    <div>
      <PageHeader
        title="التقارير والأداء"
        subtitle={`${branchName(branch)} — من ${formatDateShort(range.from)} لـ ${formatDateShort(range.to)}`}
        action={<Button className="w-full sm:w-auto" variant="outline" disabled={!r || loading} onClick={exportExcel}>⬇️ تنزيل Excel</Button>}
      />

      <div className="space-y-3 mb-5">
        <Tabs
          value={branch} onChange={setBranch}
          tabs={BRANCHES.map(b => ({ value: b, label: `${BRANCH_INFO[b].icon} ${BRANCH_INFO[b].name}` }))}
        />
        <Tabs tabs={PRESETS} value={preset} onChange={pick} />
        {preset === 'custom' && (
          <form
            className="grid grid-cols-2 sm:flex sm:items-start gap-3"
            onSubmit={e => { e.preventDefault(); if (!problem) apply(draft) }}
          >
            <Field label="من">
              <Input type="date" max={todayISO()} value={draft.from} invalid={!!problem} onChange={e => setDraft({ ...draft, from: e.target.value })} />
            </Field>
            <Field label="لحد">
              <Input type="date" max={todayISO()} value={draft.to} invalid={!!problem} onChange={e => setDraft({ ...draft, to: e.target.value })} />
            </Field>
            <Button type="submit" className="col-span-2 sm:mt-7" disabled={!!problem}>اعرضي</Button>
            {problem && <p role="alert" className="col-span-2 text-xs text-red-600 sm:mt-10">{problem}</p>}
          </form>
        )}
      </div>

      {error ? <ErrorState message={error} onRetry={reload} /> : !r ? <LoadingBlock /> : (
        <div className="space-y-4 transition-opacity" aria-busy={loading} style={{ opacity: loading ? 0.5 : 1 }}>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <StatCard label="صافي التحصيل" value={formatMoney(r.revenue)} icon="💰" color={color} hint={`كل اللي اتدفع ناقص اللي اترجع (${formatMoney(Math.abs(r.refunds))})`} />
            <StatCard label="جلسات خلصت" value={number(r.visits.done)} icon="✅" color={color} hint="الجلسات اللي اتقفلت" />
            <StatCard label="متوسط سعر الجلسة" value={r.ticket === null ? '—' : formatMoney(r.ticket)} icon="🎟️" color={color} hint="السعر المتفق عليه ÷ عدد الجلسات، من غير جلسات الباكدجات" />
            <StatCard label="مديونيات دلوقتي" value={formatMoney(r.debt.total)} icon="💳" color={r.debt.total > 0 ? C.red : C.green} hint={`كل الفلوس اللي برّه لحد النهاردة، مش الفترة دي بس — جلسات ${formatMoney(r.debt.fromSessions)} وباكدجات ${formatMoney(r.debt.fromPackages)}`} />
            <StatCard label="نسبة عدم الحضور" value={percent(r.visits.noShowRate)} icon="🚫" color={color} hint={`${number(r.visits.noShow)} محضرتش من ${number(r.visits.done + r.visits.noShow)} كان المفروض ييجوا`} />
            <StatCard label="نسبة الإلغاء" value={percent(r.visits.cancelRate)} icon="✖️" color={color} hint={`${number(r.visits.cancelled)} ملغي من ${number(r.visits.done + r.visits.noShow + r.visits.cancelled)} حجز اتحسم`} />
            <StatCard label="باكدجات اتباعت" value={number(r.sold.count)} icon="🎁" color={color} hint={`بقيمة ${formatMoney(r.sold.value)}${r.sold.cancelled ? ` — غير ${number(r.sold.cancelled)} اتلغت` : ''}`} />
            <StatCard label="خصومات" value={formatMoney(r.discounts.value)} icon="🏷️" color={color} hint={`على ${number(r.discounts.count)} جلسة`} />
          </div>

          <ChartCard title="صافي التحصيل" note="بتاريخ الدفع نفسه، مش تاريخ الجلسة، وبعد خصم المرتجعات. الأسبوع بيبدأ السبت.">
            <div className="mb-4"><Tabs tabs={BUCKETS} value={bucket} onChange={setBucket} /></div>
            <Columns name="صافي التحصيل" bars={r.series} format={formatMoney} color={color} />
          </ChartCard>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <ChartCard title="التحصيل حسب طريقة الدفع" note="المرتجع بيتخصم من الطريقة اللي رجع بيها.">
              <HBars color={color} format={formatMoney} bars={r.methods.map(m => ({ key: m.method, label: methodLabel(m.method), value: m.value }))} />
            </ChartCard>
            <ChartCard title="عميلات جداد ولا رجعوا" note="كل عميلة خلصت جلسة في الفترة. «جديدة» يعني ملفها اتفتح في الفترة دي.">
              <HBars
                color={color} format={number}
                bars={[
                  { key: 'new', label: `جداد (${percent(ratio(r.clients.fresh, r.clients.total))})`, value: r.clients.fresh },
                  { key: 'returning', label: `رجعوا (${percent(ratio(r.clients.returning, r.clients.total))})`, value: r.clients.returning },
                ]}
              />
            </ChartCard>
            <ChartCard title="أكتر الخدمات" note="عدد الجلسات اللي خلصت من كل خدمة — أول ١٠.">
              <HBars color={color} format={number} bars={r.services.slice(0, 10).map(t => ({ key: t.key, label: t.label, value: t.count }))} />
            </ChartCard>
            <ChartCard title="أداء الفريق" note="الجلسات اللي كل واحدة عملتها وقيمتها. جلسة الباكدچ بتتحسب بنصيبها من سعر الباكدچ.">
              {r.performers.length === 0 ? <ChartEmpty /> : (
                <DataTable
                  flush paginated="auto" minWidth={0} rows={r.performers} getRowId={p => p.key}
                  columns={[
                    { id: 'name', label: 'الاسم', render: p => <span className="font-medium wrap-break-word">{p.label}</span> },
                    { id: 'count', label: 'جلسات', width: 80, sortValue: p => p.count, render: p => number(p.count) },
                    {
                      id: 'value', label: 'القيمة', width: 120, sortValue: p => p.value,
                      render: p => <span className="font-semibold whitespace-nowrap">{formatMoney(p.value)}</span>,
                    },
                  ]}
                />
              )}
            </ChartCard>
            <ChartCard title="زحمة أيام الأسبوع" note="عدد الحجوزات المؤكدة واللي خلصت في كل يوم — من غير الملغي وعدم الحضور.">
              <HBars color={color} format={number} bars={r.weekdays.map(w => ({ key: w.day, label: w.day, value: w.count }))} />
            </ChartCard>
            <ChartCard title="زحمة الساعات" note="نفس الحجوزات، حسب ساعة بداية الجلسة.">
              <HBars color={color} format={number} bars={r.hours.map(h => ({ key: h.hour, label: formatTime(h.hour), value: h.count }))} />
            </ChartCard>
          </div>
        </div>
      )}
    </div>
  )
}
