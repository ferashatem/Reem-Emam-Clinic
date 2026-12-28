import { useState } from 'react'
import toast from 'react-hot-toast'
import {
  cashDifference, expectedCash, getCashDay, getRecentCashClosings, saveCashClosing,
  type CashClosingRecord, type CashDay,
} from '../../services/cash'
import { useAuth } from '../../context/AuthContext'
import { messageFor, useLoader } from '../../hooks/useLoader'
import DataTable, { type Column } from '../../components/ui/DataTable'
import EmptyState from '../../components/ui/EmptyState'
import { ErrorState, LoadingBlock } from '../../components/ui/Feedback'
import { Button, Field, Input, Textarea } from '../../components/ui/Form'
import PageHeader from '../../components/ui/PageHeader'
import { MoneyInput, Notice, Summary } from '../../components/money/fields'
import { BRANCHES, BRANCH_INFO, DEFAULT_BRANCH } from '../../utils/branches'
import { formatDateAr, formatDateShort, formatMoney, todayISO } from '../../utils/formatters'
import { isISODate, parseNumber } from '../../utils/validators'
import { C } from '../../theme'
import type { Branch } from '../../types'

const signed = (n: number) => `${n < 0 ? '−' : ''}${formatMoney(Math.abs(n))}`

function differenceText(d: number): { text: string; color: string } {
  if (d === 0) return { text: 'مظبوط', color: C.green }
  return d > 0
    ? { text: `زيادة ${formatMoney(d)}`, color: '#B45309' }
    : { text: `عجز ${formatMoney(-d)}`, color: C.red }
}

export default function CashDrawer() {
  const { role } = useAuth()
  const [date, setDate] = useState(todayISO())
  const [branch, setBranch] = useState<Branch>(DEFAULT_BRANCH)
  const validDate = isISODate(date) && date <= todayISO()
  const key = `${date}|${branch}`

  // The answer carries what it was asked, so one day's figures can never be
  // counted against another's while the next ones are still on their way.
  const day = useLoader(async () => {
    if (!validDate) return null
    return { key, day: await getCashDay(date, branch) }
  }, [key])
  const history = useLoader(async () => ({ branch, rows: await getRecentCashClosings(branch) }), [branch])

  const current = day.data?.key === key ? day.data.day : null
  const reload = () => { day.reload(); history.reload() }

  const columns: Column<CashClosingRecord>[] = [
    {
      id: 'date', label: 'اليوم', sortValue: c => c.date,
      render: c => <span className="font-semibold whitespace-nowrap">{formatDateShort(c.date)}</span>,
    },
    { id: 'opening', label: 'أول اليوم', hideBelow: 'md', render: c => formatMoney(c.opening_cash) },
    { id: 'system', label: 'كاش السيستم', hideBelow: 'sm', render: c => signed(c.system_cash) },
    { id: 'out', label: 'المسحوب', hideBelow: 'md', render: c => formatMoney(c.cash_out) },
    {
      id: 'counted', label: 'المعدود', sortValue: c => c.counted_cash,
      render: c => <span className="font-bold whitespace-nowrap">{formatMoney(c.counted_cash)}</span>,
    },
    {
      id: 'difference', label: 'الفرق', sortValue: c => c.difference,
      render: c => {
        const d = differenceText(c.difference)
        return (
          <div>
            <span className="font-semibold whitespace-nowrap" style={{ color: d.color }}>{d.text}</span>
            {c.note && <p className="text-xs text-gray-500">{c.note}</p>}
          </div>
        )
      },
    },
    {
      id: 'by', label: 'قفلته', hideBelow: 'sm',
      render: c => (
        <div className="text-xs text-gray-500">
          {c.closed_by_name || '—'}
          {c.corrected_by_name && <p>صححته {c.corrected_by_name}</p>}
        </div>
      ),
    },
  ]

  return (
    <div dir="rtl">
      <PageHeader
        title="تقفيل الدرج"
        subtitle="عدّي الكاش آخر اليوم وقارنيه باللي السيستم سجله"
        action={
          <Input
            type="date" value={date} max={todayISO()} aria-label="اليوم" className="sm:w-48"
            onChange={e => setDate(e.target.value)}
          />
        }
      />

      <div className="flex gap-2 p-1 rounded-xl mb-5" style={{ backgroundColor: C.primarySoft }}>
        {BRANCHES.map(b => (
          <button
            key={b} type="button" aria-pressed={branch === b} onClick={() => setBranch(b)}
            className="flex-1 py-2.5 rounded-lg text-sm font-semibold transition-colors"
            style={branch === b ? { backgroundColor: BRANCH_INFO[b].color, color: '#fff' } : { color: C.text }}
          >
            {BRANCH_INFO[b].icon} درج {BRANCH_INFO[b].name}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)] gap-5 items-start">
        <section className="bg-white rounded-2xl border shadow-sm p-5" style={{ borderColor: C.primarySoft }}>
          {!validDate ? (
            <Notice tone="warn">اختاري يوم صحيح — النهاردة أو قبله.</Notice>
          ) : !current ? (
            day.error ? <ErrorState message={day.error} onRetry={day.reload} /> : <LoadingBlock />
          ) : (
            // Stays up while it refreshes, so what she counted isn't wiped.
            <DrawerDay
              // A save changes the closing underneath, so the form starts over.
              key={`${key}|${current.closing?.closed_at?.seconds ?? 0}|${current.closing?.corrected_at?.seconds ?? 0}`}
              date={date} branch={branch} day={current} canCorrect={role === 'admin' || role === 'super_admin'}
              onChanged={reload}
            />
          )}
        </section>

        <section>
          <h2 className="text-sm font-bold mb-3" style={{ color: C.primary }}>آخر التقفيلات — {BRANCH_INFO[branch].name}</h2>
          {history.error ? (
            <ErrorState message={history.error} onRetry={history.reload} />
          ) : (
            <DataTable
              columns={columns} rows={history.data?.branch === branch ? history.data.rows : []}
              getRowId={c => c.id} loading={history.loading || history.data?.branch !== branch}
              onRowClick={c => setDate(c.date)}
              empty={<EmptyState icon="🧮" title="لسه مفيش تقفيلات" description="أول تقفيل هيظهر هنا" />}
            />
          )}
        </section>
      </div>
    </div>
  )
}

function DrawerDay({ date, branch, day, canCorrect, onChanged }: {
  date: string
  branch: Branch
  day: CashDay
  canCorrect: boolean
  onChanged: () => void
}) {
  const { closing } = day
  const [correcting, setCorrecting] = useState(false)

  if (closing && !correcting) {
    const d = differenceText(closing.difference)
    return (
      <div className="space-y-4">
        <Notice tone="ok">
          🔒 درج {formatDateAr(date)} اتقفل — {closing.closed_by_name || '—'}
          {closing.corrected_by_name && ` · صححته ${closing.corrected_by_name}`}
        </Notice>
        {day.system !== closing.system_cash && (
          <Notice tone="warn">
            اتسجلت حركة كاش على اليوم ده بعد التقفيل: كاش السيستم بقى {signed(day.system)} وكان وقتها {signed(closing.system_cash)}.
          </Notice>
        )}
        <Summary rows={[
          { label: 'رصيد أول اليوم', value: formatMoney(closing.opening_cash) },
          { label: 'كاش السيستم', value: signed(closing.system_cash) },
          { label: 'المسحوب', value: formatMoney(closing.cash_out) },
          { label: 'المعدود', value: formatMoney(closing.counted_cash), strong: true, color: C.primary },
          { label: 'الفرق', value: d.text, color: d.color },
        ]} />
        {closing.note && <p className="text-sm text-gray-600">ملاحظة: {closing.note}</p>}
        {canCorrect && (
          <Button variant="outline" className="w-full" onClick={() => setCorrecting(true)}>تصحيح التقفيل</Button>
        )}
      </div>
    )
  }

  return (
    <DrawerForm
      date={date} branch={branch} day={day} onChanged={onChanged}
      onBack={closing ? () => setCorrecting(false) : undefined}
    />
  )
}

function DrawerForm({ date, branch, day, onChanged, onBack }: {
  date: string
  branch: Branch
  day: CashDay
  onChanged: () => void
  onBack?: () => void
}) {
  const { userProfile } = useAuth()
  const { closing, previous, system } = day
  const [opening, setOpening] = useState(String(closing?.opening_cash ?? previous?.counted_cash ?? ''))
  const [cashOut, setCashOut] = useState(closing?.cash_out ? String(closing.cash_out) : '')
  const [counted, setCounted] = useState(closing ? String(closing.counted_cash) : '')
  const [note, setNote] = useState(closing?.note ?? '')
  const [reason, setReason] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)

  const o = parseNumber(opening, { label: 'رصيد أول اليوم' })
  const out = parseNumber(cashOut.trim() || 0, { label: 'المسحوب من الدرج' })
  const n = parseNumber(counted, { label: 'المبلغ اللي اتعد' })
  const base = o.ok && out.ok ? { opening: o.value, system, cashOut: out.value } : null
  const difference = base && n.ok ? cashDifference({ ...base, counted: n.value }) : null
  const diff = difference === null ? null : differenceText(difference)

  const edit = (set: (v: string) => void) => (v: string) => { set(v); setErrors({}) }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const next: Record<string, string> = {}
    if (!o.ok) next.opening = o.error
    if (!out.ok) next.cashOut = out.error
    if (!n.ok) next.counted = n.error
    if (difference && note.trim().length < 3) next.note = 'في فرق — اكتبي سببه'
    if (closing && reason.trim().length < 3) next.reason = 'اكتبي سبب التصحيح'
    setErrors(next)
    if (Object.keys(next).length > 0) return

    setSaving(true)
    try {
      await saveCashClosing({
        date, branch, opening, cashOut, counted, note, seenSystem: system,
        correct: closing ? { reason } : null, actor: userProfile,
      })
      toast.success(closing ? 'التقفيل اتصحح' : 'الدرج اتقفل ✅')
    } catch (err) {
      toast.error(messageFor(err))
    } finally {
      setSaving(false)
      // Also after a refusal: it usually means the figures here are out of date.
      onChanged()
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <h2 className="text-sm font-bold" style={{ color: C.primary }}>
        {closing ? 'تصحيح' : 'تقفيل'} درج {BRANCH_INFO[branch].name} — {formatDateAr(date)}
      </h2>
      <Field
        label="رصيد أول اليوم (جنيه)" required error={errors.opening}
        hint={previous ? `آخر تقفيل (${formatDateShort(previous.date)}) كان ${formatMoney(previous.counted_cash)}` : 'الفكة اللي بدأتوا بيها اليوم — اكتبي 0 لو الدرج كان فاضي'}
      >
        <MoneyInput label="رصيد أول اليوم" value={opening} onChange={edit(setOpening)} invalid={!!errors.opening} />
      </Field>
      <Field label="المسحوب من الدرج (جنيه)" error={errors.cashOut} hint="مصاريف صغيرة أو فلوس اتسلمت للمديرة">
        <MoneyInput label="المسحوب من الدرج" value={cashOut} onChange={edit(setCashOut)} invalid={!!errors.cashOut} />
      </Field>
      <Field label="المبلغ اللي في الدرج دلوقتي (جنيه)" required error={errors.counted}>
        <MoneyInput label="المبلغ اللي اتعد" value={counted} onChange={edit(setCounted)} invalid={!!errors.counted} className="text-xl! text-center" />
      </Field>
      <Summary rows={[
        { label: 'كاش السيستم في اليوم ده', value: signed(system), color: system < 0 ? C.red : C.green },
        { label: 'المفروض يكون في الدرج', value: base ? signed(expectedCash(base)) : '—' },
        { label: 'الفرق', value: diff?.text ?? '—', color: diff?.color, strong: true },
      ]} />
      <Field label={difference ? 'سبب الفرق' : 'ملاحظة'} required={!!difference} error={errors.note}>
        <Textarea
          value={note} onChange={e => edit(setNote)(e.target.value)} rows={2} maxLength={500}
          invalid={!!errors.note} aria-label="ملاحظة" placeholder={difference ? undefined : 'اختياري'}
        />
      </Field>
      {closing && (
        <Field label="سبب التصحيح" required error={errors.reason}>
          <Input value={reason} onChange={e => edit(setReason)(e.target.value)} maxLength={200} invalid={!!errors.reason} aria-label="سبب التصحيح" />
        </Field>
      )}
      <div className="flex gap-3">
        <Button type="submit" className="flex-1" loading={saving}>{closing ? 'حفظ التصحيح' : 'تقفيل الدرج'}</Button>
        {onBack && <Button type="button" variant="outline" className="flex-1" disabled={saving} onClick={onBack}>رجوع</Button>}
      </div>
    </form>
  )
}
