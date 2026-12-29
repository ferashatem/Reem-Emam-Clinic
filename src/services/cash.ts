import { collection, doc, getDoc, getDocs, limit, orderBy, query, where } from 'firebase/firestore'
import { db } from './firebase'
import { auditTx, ensure, must, now, requireActor, runTransaction } from './core'
import type { Actor } from './core'
import { getPayments } from './firestore'
import { assertMonthOpen } from './payments'
import { BRANCHES, asBranch, branchName } from '../utils/branches'
import { formatMoney, monthKey, todayISO } from '../utils/formatters'
import { sumPayments } from '../utils/pricing'
import { isISODate, parseNumber, roundMoney } from '../utils/validators'
import type { Branch, CashClosing, Payment, Role } from '../types'

export type CashClosingRecord = CashClosing

/** Same shape as a month's closing: the laser centre keeps the bare date. */
export function cashClosingId(date: string, branch: Branch): string {
  return branch === 'laser' ? date : `${date}_${branch}`
}

/** The one expense a day's count can carry. Its id is what stops a second one. */
export function drawerExpenseId(date: string, branch: Branch): string {
  return `cash_${cashClosingId(date, branch)}`
}

/** One line's cash: what came in less what was handed back, in cash only. */
export function systemCash(payments: Payment[], branch: Branch): number {
  return sumPayments(payments.filter(p =>
    p.deleted_at == null && asBranch(p.branch) === branch && (p.method ?? 'cash') === 'cash'))
}

/** What should be in the drawer once `cash_out` has left it. */
export function expectedCash(d: { opening: number; system: number; cashOut: number }): number {
  return roundMoney(d.opening + d.system - d.cashOut)
}

/** Positive = more in the drawer than there should be, negative = short. */
export function cashDifference(d: { opening: number; system: number; cashOut: number; counted: number }): number {
  // `+ 0` turns -0 into 0, which would otherwise read as a shortage of nothing.
  return roundMoney(d.counted - expectedCash(d)) + 0
}

const toRecord = (d: { id: string; data: () => unknown }) =>
  ({ id: d.id, ...(d.data() as object) }) as CashClosingRecord

async function closingsBefore(date: string, branch: Branch, take: number): Promise<CashClosingRecord[]> {
  const snap = await getDocs(query(
    collection(db, 'cash_closings'), where('date', '<', date), orderBy('date', 'desc'), limit(take)
  ))
  return snap.docs.map(toRecord).filter(c => asBranch(c.branch) === branch)
}

export interface CashDay {
  system: number
  closing: CashClosingRecord | null
  /** The last count before this day — what the drawer should have opened with. */
  previous: CashClosingRecord | null
  /** Days since that count whose cash nobody counted. It is in the drawer, but in no opening figure. */
  skipped: { date: string; cash: number }[]
}

/** Net cash per day, leaving out the days that come to nothing. */
export function cashByDay(payments: Payment[], branch: Branch): { date: string; cash: number }[] {
  return [...new Set(payments.map(p => p.date))].sort()
    .map(date => ({ date, cash: systemCash(payments.filter(p => p.date === date), branch) }))
    .filter(d => d.cash !== 0)
}

export async function getCashDay(date: string, branch: Branch): Promise<CashDay> {
  ensure(isISODate(date), 'التاريخ مش صحيح')
  const [payments, snap, before] = await Promise.all([
    getPayments({ date, branch }),
    getDoc(doc(db, 'cash_closings', cashClosingId(date, branch))),
    closingsBefore(date, branch, 60),
  ])
  const previous = before[0] ?? null
  // With no count at all behind it, the drawer is only starting to be used.
  const between = previous
    ? (await getPayments({ from: previous.date, to: date, branch }))
      .filter(p => p.date > previous.date && p.date < date)
    : []
  return {
    system: systemCash(payments, branch),
    closing: snap.exists() ? toRecord(snap) : null,
    previous,
    skipped: cashByDay(between, branch),
  }
}

/** The latest counts of one line, newest first. */
export async function getRecentCashClosings(branch: Branch): Promise<CashClosingRecord[]> {
  return closingsBefore('9999-12-31', branch, 60)
}

/**
 * Hands in the day's count. What was spent out of the drawer goes into the
 * expenses in the same write; what a partner took home is no expense. The system's side is worked out again here rather
 * than taken from the screen, and a second count is refused — only a partner
 * may correct one, on purpose (`correct`) and with a reason.
 */
export async function saveCashClosing(input: {
  date: string
  branch: Branch
  opening: number | string
  /** Spent out of the drawer. Lands in the expenses by itself. */
  expenseOut?: number | string
  /** What it was spent on. */
  expenseNote?: string
  /** Handed to a partner — still the clinic's money, so not an expense. */
  handedOut?: number | string
  counted: number | string
  note?: string
  /** The system figure she was looking at; if it moved since, she looks again. */
  seenSystem?: number
  correct?: { reason: string } | null
  actor?: Actor | null
}): Promise<{ difference: number }> {
  const actor = requireActor(input.actor)
  const { date, branch } = input
  ensure(isISODate(date), 'التاريخ مش صحيح')
  ensure(date <= todayISO(), 'مينفعش تقفلي درج يوم لسه مجاش')
  ensure(BRANCHES.includes(branch), 'اختاري الفرع')
  const opening = must(parseNumber(input.opening, { label: 'رصيد أول اليوم' }))
  const expenseOut = must(parseNumber(String(input.expenseOut ?? '').trim() || 0, { label: 'المصاريف من الدرج' }))
  const handedOut = must(parseNumber(String(input.handedOut ?? '').trim() || 0, { label: 'المبلغ اللي اتسلم للشريكة' }))
  const cashOut = must(parseNumber(roundMoney(expenseOut + handedOut), { label: 'المسحوب من الدرج' }))
  const expenseNote = expenseOut > 0 ? (input.expenseNote ?? '').trim().slice(0, 100) : ''
  ensure(expenseOut === 0 || expenseNote.length >= 2, 'اكتبي المصاريف اتصرفت في إيه')
  const counted = must(parseNumber(input.counted, { label: 'المبلغ اللي اتعد' }))
  const note = (input.note ?? '').trim().slice(0, 500)
  const reason = input.correct?.reason.trim().slice(0, 200) ?? ''
  ensure(!input.correct || reason.length >= 3, 'اكتبي سبب التصحيح')

  // A client transaction can't run a query, so this is read just before it.
  const system = systemCash(await getPayments({ date, branch }), branch)
  ensure(
    input.seenSystem === undefined || roundMoney(input.seenSystem - system) === 0,
    `اتسجلت حركة كاش وإنتِ بتقفلي — كاش السيستم بقى ${formatMoney(system)}، راجعي الأرقام`
  )
  const difference = cashDifference({ opening, system, cashOut, counted })
  ensure(difference === 0 || note.length >= 3, `في فرق ${formatMoney(Math.abs(difference))} — اكتبي سببه`)

  const ref = doc(db, 'cash_closings', cashClosingId(date, branch))
  const expenseRef = doc(db, 'expenses', drawerExpenseId(date, branch))
  const newExpense = {
    title: `من الدرج: ${expenseNote}`, category: 'other', amount: expenseOut, branch,
    date, month: monthKey(date), note: '', cash_closing_id: ref.id,
    created_by: actor.uid, created_by_name: actor.name, created_at: now(), deleted_at: null,
  }
  const spent = expenseOut > 0 ? `، منها مصاريف ${formatMoney(expenseOut)} (${expenseNote})` : ''

  await runTransaction(db, async tx => {
    const role = (await tx.get(doc(db, 'users', actor.uid))).data()?.role as Role | undefined
    const snap = await tx.get(ref)
    const figures = {
      opening_cash: opening, system_cash: system, cash_out: cashOut,
      expense_out: expenseOut, expense_note: expenseNote,
      counted_cash: counted, difference, note,
    }
    const outcome = difference === 0 ? 'مظبوط'
      : `${difference > 0 ? 'زيادة' : 'عجز'} ${formatMoney(Math.abs(difference))}`

    if (snap.exists()) {
      ensure(role !== 'staff', 'الدرج ده اتقفل خلاص — الشريكة بس تقدر تصححه')
      ensure(input.correct, 'الدرج ده اتقفل خلاص — افتحي «تصحيح» لو محتاجة تعدليه')
      const before = toRecord(snap)
      const spentBefore = before.expense_out ?? 0
      const moneyMoved = spentBefore !== expenseOut
      const renamed = expenseOut > 0 && (before.expense_note ?? '') !== expenseNote
      if (moneyMoved || renamed) await assertMonthOpen(tx, date, branch)
      if (spentBefore === 0 && expenseOut > 0) tx.set(expenseRef, newExpense)
      else if (spentBefore > 0 && expenseOut === 0) tx.update(expenseRef, { deleted_at: now() })
      // Her own title or category from «الحسابات» stays unless this changes it.
      else if (moneyMoved || renamed) {
        // `deleted_at`: one struck out by hand before that was refused comes back.
        tx.update(expenseRef, {
          amount: expenseOut, deleted_at: null, ...(renamed && { title: newExpense.title }),
        })
      }
      tx.update(ref, {
        ...figures, corrected_by: actor.uid, corrected_by_name: actor.name, corrected_at: now(),
      })
      auditTx(tx, actor, {
        action: 'cash.correct', entity: 'cash_closing', entity_id: ref.id,
        summary: `تصحيح درج ${branchName(branch)} يوم ${date}: المعدود من ${formatMoney(before.counted_cash)} إلى ${formatMoney(counted)} (${outcome})${spent} — ${reason}`,
      })
      return
    }
    ensure(!input.correct, 'الدرج ده لسه متقفلش — مفيش حاجة تتصحح')
    if (expenseOut > 0) {
      await assertMonthOpen(tx, date, branch)
      tx.set(expenseRef, newExpense)
    }
    tx.set(ref, {
      date, branch, ...figures,
      closed_by: actor.uid, closed_by_name: actor.name, closed_at: now(),
    })
    auditTx(tx, actor, {
      action: 'cash.close', entity: 'cash_closing', entity_id: ref.id,
      summary: `تقفيل درج ${branchName(branch)} يوم ${date} على ${formatMoney(counted)} (${outcome})${spent}`,
    })
  }).catch(err => {
    // The desk can't read whether the month is signed off; only the refusal tells.
    const refused = (err as { code?: string })?.code === 'permission-denied'
    ensure(!(refused && expenseOut > 0 && monthKey(date) < monthKey()),
      `حسابات شهر ${monthKey(date)} اتقفلت، فمينفعش يتسجل فيها مصاريف — المدير العام يقدر يفتحها`)
    throw err
  })
  return { difference }
}
