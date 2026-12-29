import { useMemo, useState, type ReactNode } from 'react'
import { Controller, useForm } from 'react-hook-form'
import toast from 'react-hot-toast'
import {
  getPayments, getExpenses, getReservations, getMonthlyClosings,
  createExpense, updateExpense, softDeleteExpense, saveMonthlyClosing, reopenMonth,
  getClinicSettings, monthOf,
} from '../../services/firestore'
import { useAuth } from '../../context/AuthContext'
import { useLoader, messageFor } from '../../hooks/useLoader'
import { useConfirm } from '../../components/ui/ConfirmDialog'
import Modal from '../../components/ui/Modal'
import PageHeader from '../../components/ui/PageHeader'
import StatCard from '../../components/ui/StatCard'
import EmptyState from '../../components/ui/EmptyState'
import Tabs from '../../components/ui/Tabs'
import { LoadingBlock, ErrorState } from '../../components/ui/Feedback'
import { Field, Input, Select, Textarea, Button } from '../../components/ui/Form'
import {
  formatDateShort, formatMoney, formatMonthAr, monthKey, recentMonths, toNumber, todayISO,
} from '../../utils/formatters'
import { C } from '../../theme'
import { MoneyInput, Notice } from '../../components/money/fields'
import { splitEvenly, totalsByMethod } from '../../components/money/ledger'
import {
  BRANCHES, BRANCH_INFO, DEFAULT_BRANCH, asBranch, branchOfReservation,
} from '../../utils/branches'
import { downloadCsv } from '../../utils/csv'
import { dueOf, isPriced, methodLabel, sumPayments } from '../../utils/pricing'
import { isISODate, parseAmount, roundMoney } from '../../utils/validators'
import type {
  Branch, Expense, ExpenseCategory, MonthlyClosing, Payment, Reservation,
} from '../../types'

const DEFAULT_PARTNERS = ['ريم', 'رانيا']

/**
 * Whose partners a line's profit is split between. The two lines keep separate
 * books, so they may not be owned in the same shares — `settings/clinic` holds
 * a list per line, and falls back to the pair who have always run the laser
 * centre when a line has never been configured.
 */
function partnersFor(settings: Record<string, unknown> | null, branch: Branch): string[] {
  const perBranch = settings?.partners_by_branch as Record<string, unknown> | undefined
  const own = perBranch?.[branch]
  if (Array.isArray(own) && own.length > 0) return own as string[]
  // The old single list is the laser centre's — it predates the split.
  const legacy = settings?.partners
  if (branch === DEFAULT_BRANCH && Array.isArray(legacy) && legacy.length > 0) {
    return legacy as string[]
  }
  return DEFAULT_PARTNERS
}

const categories: { value: ExpenseCategory; label: string; icon: string }[] = [
  { value: 'electricity', label: 'كهربا', icon: '💡' },
  { value: 'water', label: 'مياه', icon: '💧' },
  { value: 'rent', label: 'إيجار', icon: '🏠' },
  { value: 'salaries', label: 'مرتبات', icon: '👥' },
  { value: 'supplies', label: 'مستلزمات وخامات', icon: '🧴' },
  { value: 'maintenance', label: 'صيانة', icon: '🔧' },
  { value: 'marketing', label: 'دعاية وتسويق', icon: '📣' },
  { value: 'other', label: 'أخرى', icon: '📌' },
]

const categoryOf = (value?: string) => categories.find(c => c.value === value) ?? categories[7]

/** Bills that land every single month — worth showing on their own so the fixed nut is visible. */
const RECURRING: ExpenseCategory[] = ['rent', 'salaries', 'electricity', 'water']

interface ExpenseForm {
  title: string
  category: ExpenseCategory
  amount: string
  date: string
  note: string
}

interface BookData {
  payments: Payment[]
  expenses: Expense[]
  reservations: Reservation[]
}
const EMPTY_BOOK: BookData = { payments: [], expenses: [], reservations: [] }

const sumExpenses = (rows: Expense[]) => roundMoney(rows.reduce((s, e) => s + toNumber(e.amount), 0))

/**
 * One line's month: money in, money out, and the sessions behind it. The two
 * lines are never mixed here — that would be mixing two sets of owners.
 */
function bookOf(data: BookData, month: string, branch: Branch, partners: string[]) {
  const payments = data.payments.filter(p => asBranch(p.branch) === branch && monthOf(p) === month)
  const expenses = data.expenses.filter(e => asBranch(e.branch) === branch && monthOf(e) === month)
  const sessions = data.reservations.filter(r =>
    branchOfReservation(r) === branch && r.date.startsWith(month) &&
    // Older bookings could be priced without ever being marked as done.
    (r.status === 'completed' || (r.status !== 'cancelled' && isPriced(r))))

  const revenue = sumPayments(payments)
  const refunds = payments.filter(p => p.kind === 'refund')
  const packageRevenue = sumPayments(payments.filter(p => p.package_id))
  const totalExpenses = sumExpenses(expenses)
  const netProfit = roundMoney(revenue - totalExpenses)

  const byCategory = categories
    .map(c => ({ ...c, total: sumExpenses(expenses.filter(e => e.category === c.value)) }))
    .filter(c => c.total > 0)
    .sort((a, b) => b.total - a.total)

  return {
    payments, expenses, sessions, revenue, packageRevenue, totalExpenses, netProfit, byCategory,
    sessionRevenue: roundMoney(revenue - packageRevenue),
    refunded: Math.abs(sumPayments(refunds)),
    billed: roundMoney(sessions.reduce((s, r) => s + toNumber(r.price_at_booking), 0)),
    // Each session's own debt: money for a package, or for last month's
    // sessions, came in this month without paying off any of these.
    outstanding: roundMoney(sessions.reduce((s, r) => s + dueOf(r), 0)),
    byMethod: totalsByMethod(payments).sort((a, b) => b.total - a.total),
    shares: splitEvenly(netProfit, partners),
    biggest: byCategory[0] ?? null,
    recurring: sumExpenses(expenses.filter(e => RECURRING.includes(e.category))),
  }
}

/** The method labels carry an emoji the spreadsheet has no use for. */
const plain = (label: string) => label.replace(/\p{Extended_Pictographic}/gu, '').trim()

const signedMoney = (n: number) => `${n < 0 ? '−' : ''}${formatMoney(Math.abs(n))}`

const monthBounds = (month: string) => ({ from: `${month}-01`, to: `${month}-31` })

export default function Accounting() {
  const { userProfile, role } = useAuth()
  const { confirm, dialog } = useConfirm()

  const [month, setMonth] = useState(monthKey())
  const [tab, setTab] = useState<'overview' | 'expenses' | 'closings'>('overview')
  /**
   * Which line's books are open. There is deliberately no "both" here: the two
   * lines are closed off and split between their own partners separately, so a
   * combined net profit is a number nobody would ever act on.
   */
  const [branch, setBranch] = useState<Branch>(DEFAULT_BRANCH)

  // Every figure below belongs to the month on screen, so only that month is
  // fetched — and switching months re-fetches instead of holding the archive
  // in memory. The closings collection already carries the older months.
  const { data, loading, error, reload } = useLoader(async () => {
    const [payments, expenses, reservations, closings, settings] = await Promise.all([
      getPayments(monthBounds(month)), getExpenses(), getReservations({ month }),
      getMonthlyClosings(), getClinicSettings(),
    ])
    return { payments, expenses, reservations, closings, settings }
  }, [month])

  const partners = useMemo(
    () => partnersFor(data?.settings ?? null, branch),
    [data, branch]
  )

  const book = useMemo(
    () => bookOf({ ...EMPTY_BOOK, ...data }, month, branch, partners),
    [data, month, partners, branch]
  )

  const closing = useMemo(
    () => (data?.closings ?? []).find(
      c => c.month === month && asBranch(c.branch) === branch
    ) ?? null,
    [data, month, branch]
  )

  /** Signed off: nothing dated in it may change until the owner reopens it. */
  const locked = closing?.locked === true
  const ended = month < monthKey()

  /** This line's closings only — the جرد tab lists one book at a time. */
  const branchClosings = useMemo(
    () => (data?.closings ?? []).filter(c => asBranch(c.branch) === branch),
    [data, branch]
  )

  /** Recent months plus any older month that actually has data to look at. */
  const monthOptions = useMemo(() => {
    const months = new Set(recentMonths(18))
    for (const p of data?.payments ?? []) months.add(monthOf(p))
    for (const e of data?.expenses ?? []) months.add(monthOf(e))
    for (const c of data?.closings ?? []) months.add(c.month)
    months.add(month)
    return [...months].filter(Boolean).sort((a, b) => b.localeCompare(a))
  }, [data, month])

  // ─── Expense form ─────────────────────────────────────────────────────────
  const [expenseModal, setExpenseModal] = useState(false)
  const [editTarget, setEditTarget] = useState<Expense | null>(null)
  const [saving, setSaving] = useState(false)
  const { register, control, handleSubmit, reset, formState: { errors } } = useForm<ExpenseForm>()

  function openExpense(e?: Expense) {
    if (locked) return
    setEditTarget(e ?? null)
    reset({
      title: e?.title ?? '',
      category: e?.category ?? 'other',
      amount: e ? String(toNumber(e.amount)) : '',
      // New expenses default to today when we're on the current month,
      // otherwise to the 1st of the month being reviewed.
      date: e?.date ?? (month === monthKey() ? todayISO() : `${month}-01`),
      note: e?.note ?? '',
    })
    setExpenseModal(true)
  }

  /** An expense dated in another month leaves this screen — say where it went. */
  function savedIn(message: string, date: string) {
    return monthKey(date) === month ? message : `${message} في حسابات ${formatMonthAr(monthKey(date))}`
  }

  async function onSubmitExpense(values: ExpenseForm) {
    setSaving(true)
    try {
      const payload = {
        title: values.title.trim(),
        category: values.category,
        amount: values.amount,
        date: values.date,
        note: values.note?.trim() ?? '',
        // Lands in whichever book is open. A cost the two lines share has to
        // be entered once in each for the share it carries — there's no way to
        // split one expense across two sets of partners after the fact.
        branch,
      }
      if (editTarget) {
        await updateExpense(editTarget.id, payload, userProfile)
        toast.success(savedIn('تم تعديل المصروف', values.date))
      } else {
        await createExpense({
          ...payload,
          created_by: userProfile?.uid ?? '',
          created_by_name: userProfile?.name ?? '',
        })
        toast.success(savedIn('تم إضافة المصروف', values.date))
      }
      setExpenseModal(false)
      reload()
    } catch (err) {
      toast.error(messageFor(err))
    } finally {
      setSaving(false)
    }
  }

  async function handleDeleteExpense(e: Expense) {
    const ok = await confirm({
      title: 'مسح المصروف',
      message: `هتمسحي "${e.title}" بمبلغ ${formatMoney(e.amount)}؟`,
      confirmLabel: 'مسح',
      danger: true,
    })
    if (!ok) return
    try {
      await softDeleteExpense(e.id, userProfile)
      toast.success('تم المسح')
      reload()
    } catch (err) {
      toast.error(messageFor(err))
    }
  }

  // ─── Monthly closing ──────────────────────────────────────────────────────
  const [closingBusy, setClosingBusy] = useState(false)

  async function handleClose() {
    const ok = await confirm({
      title: 'إقفال الشهر',
      message: (
        <div className="space-y-2">
          <p>
            هيتقفل {BRANCH_INFO[branch].name} لشهر {formatMonthAr(month)} بصافي{' '}
            {profitable ? 'ربح' : 'خسارة'} {formatMoney(Math.abs(book.netProfit))}. الفرع التاني بيتقفل لوحده.
          </p>
          {book.shares.map(p => <p key={p.name}>نصيب {p.name}: {signedMoney(p.amount)}</p>)}
          <p className="font-semibold">
            بعد الإقفال مش هينفع يتضاف أو يتعدل أو يتمسح أي دفع أو مصروف في الشهر ده، إلا لو المدير العام فتحه.
          </p>
        </div>
      ),
      confirmLabel: 'إقفال الشهر',
    })
    if (!ok) return

    setClosingBusy(true)
    try {
      // What gets signed off is what's recorded now, not what this tab loaded
      // an hour ago — and if the two differ, she agrees to the new figures first.
      const [payments, expenses, reservations] = await Promise.all([
        getPayments(monthBounds(month)), getExpenses(), getReservations({ month }),
      ])
      const fresh = bookOf({ payments, expenses, reservations }, month, branch, partners)
      if (fresh.revenue !== book.revenue || fresh.totalExpenses !== book.totalExpenses) {
        toast.error('الأرقام اتغيرت من ساعة ما فتحتي الصفحة — راجعيها واقفلي تاني')
        reload()
        return
      }
      await saveMonthlyClosing(month, branch, {
        total_revenue: fresh.revenue,
        total_expenses: fresh.totalExpenses,
        net_profit: fresh.netProfit,
        partners: fresh.shares,
        payments_count: fresh.payments.length,
        sessions_count: fresh.sessions.length,
        closed_by: userProfile?.uid ?? '',
        closed_by_name: userProfile?.name ?? '',
      }, userProfile)
      toast.success('الشهر اتقفل ✅')
      reload()
    } catch (err) {
      toast.error(messageFor(err))
    } finally {
      setClosingBusy(false)
    }
  }

  async function handleReopen() {
    const ok = await confirm({
      title: 'فتح الشهر تاني',
      message: `حسابات ${BRANCH_INFO[branch].name} لشهر ${formatMonthAr(month)} هتتفتح للتعديل. الجرد القديم هيفضل محفوظ لحد ما تقفلي الشهر تاني بالأرقام الجديدة.`,
      confirmLabel: 'فتح الشهر',
      danger: true,
    })
    if (!ok) return
    setClosingBusy(true)
    try {
      await reopenMonth(month, branch, userProfile)
      toast.success('الشهر اتفتح — متنسيش تقفليه تاني')
      reload()
    } catch (err) {
      toast.error(messageFor(err))
    } finally {
      setClosingBusy(false)
    }
  }

  function exportCsv() {
    const incoming = book.payments.map(p => {
      const refund = p.kind === 'refund'
      return [
        p.date, refund ? 'استرداد' : 'تحصيل', p.package_id ? 'باكدچ' : 'جلسة', p.client_name ?? '',
        plain(methodLabel(p.method)), refund ? '' : toNumber(p.amount), refund ? toNumber(p.amount) : '',
        p.note ?? '', p.staff_name ?? '',
      ]
    })
    const outgoing = book.expenses.map(e => [
      e.date, 'مصروف', `${categoryOf(e.category).label} — ${e.title}`, '', '', '', toNumber(e.amount),
      e.note ?? '', e.created_by_name ?? '',
    ])
    const summary = (label: string, value: number) => ['', label, '', '', '', value, '', '', '']
    downloadCsv(
      `حسابات-${branch}-${month}`,
      ['التاريخ', 'النوع', 'البند', 'العميلة', 'طريقة الدفع', 'داخل', 'خارج', 'ملاحظة', 'سجلتها'],
      [
        ...[...incoming, ...outgoing].sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
        [],
        summary('صافي التحصيلات', book.revenue),
        summary('إجمالي المصاريف', book.totalExpenses),
        summary('صافي الربح', book.netProfit),
        ...book.shares.map(p => summary(`نصيب ${p.name}`, p.amount)),
      ]
    )
  }

  const profitable = book.netProfit >= 0

  return (
    <div dir="rtl">
      <PageHeader
        title="الحسابات والجرد الشهري"
        subtitle={`${BRANCH_INFO[branch].name} — التحصيلات والمصاريف وصافي الربح بين الشريكتين`}
        action={
          <Select
            value={month}
            onChange={e => setMonth(e.target.value)}
            aria-label="اختيار الشهر"
            className="w-full sm:w-48"
          >
            {monthOptions.map(m => (
              <option key={m} value={m}>{formatMonthAr(m)}</option>
            ))}
          </Select>
        }
      />

      {/* Two books, never added together — the switcher is the whole page's
          scope, not a filter on one card of it. */}
      <div className="flex gap-2 p-1 rounded-xl mb-5" style={{ backgroundColor: C.bg }}>
        {BRANCHES.map(b => (
          <button
            key={b}
            type="button"
            onClick={() => setBranch(b)}
            className="flex-1 py-2.5 rounded-lg text-sm font-semibold transition-colors"
            style={branch === b
              ? { backgroundColor: BRANCH_INFO[b].color, color: '#fff' }
              : { color: C.text }}
          >
            {BRANCH_INFO[b].icon} {BRANCH_INFO[b].name}
          </button>
        ))}
      </div>

      {loading ? (
        <LoadingBlock />
      ) : error ? (
        <ErrorState message={error} onRetry={reload} />
      ) : (
        <>
          {locked && closing && (
            <div className="mb-5">
              <Notice tone="ok">
                <div className="flex flex-wrap items-center gap-3">
                  <span>
                    🔒 <b>الشهر مقفول</b> — قفلته {closing.closed_by_name || '—'} بصافي {signedMoney(toNumber(closing.net_profit))}.
                    مفيش دفع أو مصروف يتغير فيه.
                  </span>
                  {role === 'super_admin' ? (
                    <Button
                      size="sm" variant="outline" className="ms-auto" loading={closingBusy} onClick={handleReopen}
                    >
                      فتح الشهر
                    </Button>
                  ) : <span className="ms-auto text-xs">المدير العام بس يقدر يفتحه</span>}
                </div>
              </Notice>
            </div>
          )}
          {closing && !locked && (
            <div className="mb-5">
              <Notice tone="warn">
                🔓 الشهر ده اتعمله جرد قبل كده بصافي {signedMoney(toNumber(closing.net_profit))}، وهو دلوقتي مفتوح للتعديل —
                اقفليه تاني عشان الجرد يتحدث.
              </Notice>
            </div>
          )}

          <div className="mb-5">
            <Tabs
              tabs={[
                { value: 'overview' as const, label: 'نظرة عامة' },
                { value: 'expenses' as const, label: 'المصاريف', count: book.expenses.length },
                { value: 'closings' as const, label: 'الجرد المحفوظ', count: branchClosings.length },
              ]}
              value={tab}
              onChange={setTab}
            />
          </div>

          {/* ─── Overview ─────────────────────────────────────────────────── */}
          {tab === 'overview' && (
            <div className="space-y-6">
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
                <StatCard
                  label="صافي التحصيلات"
                  value={signedMoney(book.revenue)}
                  icon="💰" color={C.green}
                  hint={book.refunded > 0
                    ? `بعد خصم استرداد ${formatMoney(book.refunded)}`
                    : `${book.payments.length} عملية دفع`}
                />
                <StatCard
                  label="إجمالي المصاريف"
                  value={formatMoney(book.totalExpenses)}
                  icon="🧾" color={C.red}
                  hint={`${book.expenses.length} مصروف`}
                />
                <StatCard
                  label={profitable ? 'صافي الربح' : 'صافي الخسارة'}
                  value={formatMoney(Math.abs(book.netProfit))}
                  icon={profitable ? '📈' : '📉'}
                  color={profitable ? C.green : C.red}
                />
                <StatCard
                  label="جلسات تمت"
                  value={book.sessions.length}
                  icon="📅"
                  hint={`فواتير بـ ${formatMoney(book.billed)}`}
                />
              </div>

              {/* Partner split */}
              <section>
                <h2 className="text-sm font-bold mb-3" style={{ color: C.primary }}>
                  توزيع {profitable ? 'صافي الربح' : 'الخسارة'} (بالتساوي بين {partners.length} شريكات)
                </h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
                  {book.shares.map(({ name, amount }) => (
                    <div
                      key={name}
                      className="bg-white rounded-2xl p-5 border shadow-sm flex items-center gap-4"
                      style={{ borderColor: C.primarySoft }}
                    >
                      <div
                        className="w-12 h-12 rounded-full flex items-center justify-center text-lg font-bold shrink-0"
                        style={{ backgroundColor: C.primarySoft, color: C.primary }}
                      >
                        {name.trim().charAt(0)}
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm text-gray-500">نصيب {name}</p>
                        <p className="text-xl font-bold" style={{ color: profitable ? C.green : C.red }}>
                          {signedMoney(amount)}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              </section>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <Breakdown
                  title="التحصيلات من إيه"
                  empty="مفيش تحصيلات الشهر ده"
                  total={book.revenue}
                  rows={book.payments.length === 0 ? [] : [
                    { key: 'sessions', label: '✨ جلسات', total: book.sessionRevenue },
                    { key: 'packages', label: '🎁 بيع باكدجات', total: book.packageRevenue },
                  ]}
                  color={C.green}
                />
                <Breakdown
                  title="التحصيلات حسب طريقة الدفع"
                  empty="مفيش تحصيلات الشهر ده"
                  total={book.revenue}
                  rows={book.byMethod.map(m => ({ key: m.method, label: m.label, total: m.total }))}
                  color={C.green}
                />
                <Breakdown
                  title="المصاريف حسب النوع"
                  empty="مفيش مصاريف مسجلة الشهر ده"
                  total={book.totalExpenses}
                  rows={book.byCategory.map(c => ({
                    key: c.value,
                    label: `${c.icon} ${c.label}`,
                    total: c.total,
                  }))}
                  color={C.red}
                />
              </div>

              {book.outstanding > 0 && (
                <p className="text-sm text-gray-500">
                  ملحوظة: في {formatMoney(book.outstanding)} فواتير جلسات الشهر ده لسه متحصلتش —
                  الأرقام فوق محسوبة على الفلوس اللي دخلت فعلاً.
                </p>
              )}

              <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                {!locked && (
                  <Button onClick={handleClose} loading={closingBusy} disabled={!ended}>
                    🔒 إقفال شهر {formatMonthAr(month)}
                  </Button>
                )}
                <Button variant="outline" onClick={exportCsv}>⬇️ تنزيل الشهر Excel (CSV)</Button>
                {!ended && (
                  <p className="text-xs text-gray-500">
                    الشهر لسه شغال — الإقفال بيتفتح بعد آخر يوم فيه، عشان الأرقام متتغيرش بعد ما تتقسم.
                  </p>
                )}
              </div>
            </div>
          )}

          {/* ─── Expenses ─────────────────────────────────────────────────── */}
          {tab === 'expenses' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4">
                <KpiCard
                  label="إجمالي مصاريف الشهر"
                  value={formatMoney(book.totalExpenses)}
                  hint={`${book.expenses.length} بند`}
                  color={C.red}
                />
                <KpiCard
                  label="أكبر بند"
                  value={book.biggest ? `${book.biggest.icon} ${book.biggest.label}` : '—'}
                  hint={book.biggest ? formatMoney(book.biggest.total) : 'مفيش مصاريف'}
                />
                <KpiCard
                  label="مصاريف متكررة شهريًا"
                  value={formatMoney(book.recurring)}
                  hint="إيجار + مرتبات + كهربا ومياه"
                  color={C.gold}
                />
              </div>

              <Panel
                title={`مصاريف ${formatMonthAr(month)}`}
                action={locked
                  ? <span className="text-xs text-gray-500">🔒 الشهر مقفول</span>
                  : <Button size="sm" onClick={() => openExpense()}>+ إضافة مصروف</Button>}
              >
                {book.expenses.length === 0 ? (
                  <EmptyState
                    icon="🧾"
                    title="مفيش مصاريف مسجلة الشهر ده"
                    description="سجّلي الكهربا والمياه والإيجار وأي مصروف عشان الجرد يطلع صح"
                    action={locked ? undefined : <Button onClick={() => openExpense()}>+ إضافة مصروف</Button>}
                  />
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm min-w-140">
                      <thead>
                        <tr className="text-xs text-gray-400">
                          <Th>البند</Th>
                          <Th>النوع</Th>
                          <Th>التاريخ</Th>
                          <Th align="end">المبلغ</Th>
                          <Th align="end"> </Th>
                        </tr>
                      </thead>
                      <tbody>
                        {book.expenses.map(e => {
                          const cat = categoryOf(e.category)
                          return (
                            <tr key={e.id} className="border-t" style={{ borderColor: C.bg }}>
                              <td className="px-3 py-3">
                                <div className="flex items-center gap-2.5 min-w-0">
                                  <span
                                    className="w-9 h-9 rounded-xl flex items-center justify-center text-base shrink-0"
                                    style={{ backgroundColor: C.bg }}
                                  >
                                    {cat.icon}
                                  </span>
                                  <div className="min-w-0">
                                    <p className="font-semibold truncate">{e.title}</p>
                                    {e.note && <p className="text-xs text-gray-400 truncate">{e.note}</p>}
                                  </div>
                                </div>
                              </td>
                              <td className="px-3 py-3">
                                <span
                                  className="text-xs px-2.5 py-1 rounded-full whitespace-nowrap"
                                  style={{ backgroundColor: C.bg, color: C.primary }}
                                >
                                  {cat.label}
                                </span>
                              </td>
                              <td className="px-3 py-3 text-gray-500 whitespace-nowrap">
                                {formatDateShort(e.date)}
                                {e.created_by_name && (
                                  <span className="block text-[11px] text-gray-400">{e.created_by_name}</span>
                                )}
                              </td>
                              <td className="px-3 py-3 text-end font-bold whitespace-nowrap" style={{ color: C.red }}>
                                {formatMoney(e.amount)}
                              </td>
                              <td className="px-3 py-3">
                                {!locked && <div className="flex gap-1.5 justify-end">
                                  <Button size="sm" variant="outline" onClick={() => openExpense(e)}>تعديل</Button>
                                  {/* Paid out of the drawer: it's taken off by correcting that day's count. */}
                                  {!e.cash_closing_id && <Button
                                    size="sm" variant="outline"
                                    onClick={() => handleDeleteExpense(e)}
                                    style={{ borderColor: '#FECACA', color: C.red }}
                                  >
                                    مسح
                                  </Button>}
                                </div>}
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </Panel>
            </div>
          )}

          {/* ─── Saved closings ───────────────────────────────────────────── */}
          {tab === 'closings' && <ClosingsList closings={branchClosings} onPick={setMonth} />}
        </>
      )}

      <Modal
        open={expenseModal}
        onClose={() => { if (!saving) setExpenseModal(false) }}
        title={editTarget ? 'تعديل مصروف' : 'إضافة مصروف'}
      >
        <form onSubmit={handleSubmit(onSubmitExpense)} className="space-y-4">
          <Field label="المصروف إيه؟" required error={errors.title?.message}>
            <Input
              {...register('title', { validate: v => v.trim().length >= 2 || 'اكتبي اسم المصروف' })}
              maxLength={120}
              invalid={!!errors.title}
              placeholder="مثال: فاتورة كهربا شهر يوليو"
            />
          </Field>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="النوع" required>
              <Select {...register('category', { required: true })}>
                {categories.map(c => (
                  <option key={c.value} value={c.value}>{c.icon} {c.label}</option>
                ))}
              </Select>
            </Field>
            <Field
              label="المبلغ (جنيه)" required error={errors.amount?.message}
              hint={editTarget?.cash_closing_id ? 'مدفوع من الدرج — المبلغ والتاريخ بيتصححوا من «تقفيل الدرج»' : undefined}
            >
              <Controller
                control={control}
                name="amount"
                rules={{ validate: v => { const r = parseAmount(v); return r.ok || r.error } }}
                render={({ field }) => (
                  <MoneyInput label="المبلغ" value={field.value ?? ''} onChange={field.onChange} invalid={!!errors.amount} />
                )}
              />
            </Field>
          </div>
          <Field label="التاريخ" required error={errors.date?.message}>
            <Input
              {...register('date', {
                validate: v => !isISODate(v) ? 'اختاري التاريخ'
                  : v <= todayISO() || 'مينفعش تسجلي مصروف بتاريخ لسه مجاش',
              })}
              invalid={!!errors.date} type="date" max={todayISO()}
            />
          </Field>
          <Field label="ملاحظة">
            <Textarea {...register('note')} rows={2} maxLength={500} placeholder="اختياري" />
          </Field>
          <div className="flex gap-3 pt-1">
            <Button type="submit" loading={saving} className="flex-1">حفظ</Button>
            <Button type="button" variant="outline" className="flex-1" disabled={saving} onClick={() => setExpenseModal(false)}>رجوع</Button>
          </div>
        </form>
      </Modal>

      {dialog}
    </div>
  )
}

function Breakdown({
  title, rows, total, empty, color,
}: {
  title: string
  rows: { key: string; label: string; total: number }[]
  total: number
  empty: string
  color: string
}) {
  return (
    <section className="bg-white rounded-2xl p-5 border shadow-sm" style={{ borderColor: C.primarySoft }}>
      <h3 className="text-sm font-bold mb-4" style={{ color: C.primary }}>{title}</h3>
      {rows.length === 0 ? (
        <p className="text-sm text-gray-400 py-4 text-center">{empty}</p>
      ) : (
        <div className="space-y-3">
          {rows.map(row => {
            // Refunds can take one row below zero, or past the net total.
            const pct = total > 0 ? Math.min(100, Math.max(0, Math.round((row.total / total) * 100))) : 0
            return (
              <div key={row.key}>
                <div className="flex justify-between text-sm mb-1.5">
                  <span className="text-gray-600">{row.label}</span>
                  <span className="font-semibold" style={{ color: row.total < 0 ? C.red : color }}>{signedMoney(row.total)}</span>
                </div>
                <div className="h-2 rounded-full overflow-hidden" style={{ backgroundColor: C.bg }}>
                  <div className="h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: color }} />
                </div>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}

function ClosingsList({ closings, onPick }: { closings: MonthlyClosing[]; onPick: (month: string) => void }) {
  // Oldest first reads like a timeline; the bars share one scale so months compare.
  const months = [...closings].sort((a, b) => a.month.localeCompare(b.month))
  const scale = Math.max(1, ...months.map(c => Math.max(toNumber(c.total_revenue), toNumber(c.total_expenses))))

  const totals = months.reduce(
    (s, c) => ({
      revenue: s.revenue + toNumber(c.total_revenue),
      expenses: s.expenses + toNumber(c.total_expenses),
      net: s.net + toNumber(c.net_profit),
      sessions: s.sessions + toNumber(c.sessions_count),
    }),
    { revenue: 0, expenses: 0, net: 0, sessions: 0 }
  )

  if (closings.length === 0) {
    return (
      <EmptyState
        icon="📊"
        title="مفيش جرد محفوظ لسه"
        description="من تبويب «نظرة عامة» اضغطي «إقفال الشهر» عشان تحفظي أرقام الشهر"
      />
    )
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <KpiCard label="شهور اتعملها جرد" value={String(months.length)} hint={`${totals.sessions} جلسة`} />
        <KpiCard label="إجمالي التحصيلات" value={formatMoney(totals.revenue)} color={C.green} />
        <KpiCard label="إجمالي المصاريف" value={formatMoney(totals.expenses)} color={C.red} />
        <KpiCard
          label={totals.net >= 0 ? 'إجمالي صافي الربح' : 'إجمالي الخسارة'}
          value={formatMoney(Math.abs(totals.net))}
          color={totals.net >= 0 ? C.green : C.red}
        />
      </div>

      <Panel
        title="أداء الشهور — تحصيلات مقابل مصاريف"
        action={
          <div className="flex items-center gap-3 text-xs text-gray-500">
            <span className="flex items-center gap-1.5">
              <i className="w-3 h-3 rounded-full" style={{ backgroundColor: C.green }} /> تحصيلات
            </span>
            <span className="flex items-center gap-1.5">
              <i className="w-3 h-3 rounded-full" style={{ backgroundColor: C.primarySoft }} /> مصاريف
            </span>
          </div>
        }
      >
        <div className="space-y-3 px-3 py-1">
          {months.map(c => (
            <div key={c.id} className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-center gap-3">
              <span className="text-xs text-gray-500 truncate">{formatMonthAr(c.month)}</span>
              <div className="space-y-1">
                <Bar value={toNumber(c.total_revenue)} scale={scale} color={C.green} />
                <Bar value={toNumber(c.total_expenses)} scale={scale} color={C.primarySoft} />
              </div>
            </div>
          ))}
        </div>
      </Panel>

      <Panel
        title="أرشيف الشهور"
        action={<span className="text-xs text-gray-400">اضغطي على الشهر لتفاصيله</span>}
      >
        <div className="overflow-x-auto">
          <table className="w-full text-sm min-w-160">
            <thead>
              <tr className="text-xs text-gray-400">
                <Th>الشهر</Th>
                <Th align="end">جلسات</Th>
                <Th align="end">تحصيلات</Th>
                <Th align="end">مصاريف</Th>
                <Th align="end">صافي</Th>
                <Th align="end">نصيب كل شريكة</Th>
              </tr>
            </thead>
            <tbody>
              {[...months].reverse().map(c => {
                const net = toNumber(c.net_profit)
                const profitable = net >= 0
                return (
                  <tr
                    key={c.id}
                    onClick={() => onPick(c.month)}
                    className="border-t cursor-pointer hover:bg-black/2"
                    style={{ borderColor: C.bg }}
                  >
                    <td className="px-3 py-3">
                      <p className="font-semibold whitespace-nowrap" style={{ color: C.primary }}>
                        {c.locked ? '🔒' : '🔓'} {formatMonthAr(c.month)}
                      </p>
                      <p className="text-[11px] text-gray-400">{c.payments_count ?? 0} عملية دفع</p>
                    </td>
                    <td className="px-3 py-3 text-end text-gray-600">{c.sessions_count ?? 0}</td>
                    <td className="px-3 py-3 text-end whitespace-nowrap" style={{ color: C.green }}>
                      {formatMoney(c.total_revenue)}
                    </td>
                    <td className="px-3 py-3 text-end text-gray-500 whitespace-nowrap">
                      {formatMoney(c.total_expenses)}
                    </td>
                    <td
                      className="px-3 py-3 text-end font-bold whitespace-nowrap"
                      style={{ color: profitable ? C.green : C.red }}
                    >
                      {signedMoney(net)}
                    </td>
                    <td className="px-3 py-3 text-end">
                      <div className="flex flex-wrap gap-1.5 justify-end">
                        {c.partners?.length > 0
                          ? c.partners.map(p => (
                              <span
                                key={p.name}
                                className="text-[11px] px-2.5 py-1 rounded-full whitespace-nowrap"
                                style={{ backgroundColor: C.bg, color: C.primary }}
                              >
                                {p.name}: {signedMoney(toNumber(p.amount))}
                              </span>
                            ))
                          : <span className="text-gray-300">—</span>}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  )
}

function Bar({ value, scale, color }: { value: number; scale: number; color: string }) {
  return (
    <div className="h-2.5 rounded-full overflow-hidden" style={{ backgroundColor: C.bg }}>
      <div
        className="h-full rounded-full"
        style={{ width: `${Math.min(100, (value / scale) * 100)}%`, backgroundColor: color }}
      />
    </div>
  )
}

/** A titled white card with an optional action in its header — the page's one container shape. */
function Panel({ title, action, children }: {
  title: string
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="bg-white rounded-2xl border shadow-sm overflow-hidden" style={{ borderColor: C.primarySoft }}>
      <div
        className="flex flex-wrap items-center gap-3 px-4 sm:px-5 py-3.5 border-b"
        style={{ borderColor: C.bg }}
      >
        <h3 className="text-sm font-bold" style={{ color: C.primary }}>{title}</h3>
        <div className="ms-auto">{action}</div>
      </div>
      <div className="p-2 sm:p-3">{children}</div>
    </section>
  )
}

function KpiCard({ label, value, hint, color = C.primary }: {
  label: string
  value: string
  hint?: string
  color?: string
}) {
  return (
    <div className="bg-white rounded-2xl p-4 sm:p-5 border shadow-sm" style={{ borderColor: C.primarySoft }}>
      <p className="text-xs text-gray-500 mb-1.5">{label}</p>
      <p className="text-xl sm:text-2xl font-bold wrap-break-word" style={{ color }}>{value}</p>
      {hint && <p className="text-xs text-gray-400 mt-1">{hint}</p>}
    </div>
  )
}

function Th({ children, align = 'start' }: { children: ReactNode; align?: 'start' | 'end' }) {
  return (
    <th className={`px-3 pb-2 pt-1 font-medium ${align === 'end' ? 'text-end' : 'text-start'}`}>
      {children}
    </th>
  )
}
