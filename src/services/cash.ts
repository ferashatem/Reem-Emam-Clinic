import { collection, doc, getDoc, getDocs, limit, orderBy, query, where } from 'firebase/firestore'
import { db } from './firebase'
import { auditTx, ensure, must, now, requireActor, runTransaction } from './core'
import type { Actor } from './core'
import { getPayments } from './firestore'
import { BRANCHES, asBranch, branchName } from '../utils/branches'
import { formatMoney, todayISO } from '../utils/formatters'
import { sumPayments } from '../utils/pricing'
import { isISODate, parseNumber, roundMoney } from '../utils/validators'
import type { Branch, CashClosing, Payment, Role } from '../types'

export type CashClosingRecord = CashClosing

/** Same shape as a month's closing: the laser centre keeps the bare date. */
export function cashClosingId(date: string, branch: Branch): string {
  return branch === 'laser' ? date : `${date}_${branch}`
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
}

export async function getCashDay(date: string, branch: Branch): Promise<CashDay> {
  ensure(isISODate(date), 'التاريخ مش صحيح')
  const [payments, snap, before] = await Promise.all([
    getPayments({ date, branch }),
    getDoc(doc(db, 'cash_closings', cashClosingId(date, branch))),
    closingsBefore(date, branch, 60),
  ])
  return {
    system: systemCash(payments, branch),
    closing: snap.exists() ? toRecord(snap) : null,
    previous: before[0] ?? null,
  }
}

/** The latest counts of one line, newest first. */
export async function getRecentCashClosings(branch: Branch): Promise<CashClosingRecord[]> {
  return closingsBefore('9999-12-31', branch, 60)
}

/**
 * Hands in the day's count. The system's side is worked out again here rather
 * than taken from the screen, and a second count is refused — only a partner
 * may correct one, on purpose (`correct`) and with a reason.
 */
export async function saveCashClosing(input: {
  date: string
  branch: Branch
  opening: number | string
  cashOut: number | string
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
  const cashOut = must(parseNumber(String(input.cashOut ?? '').trim() || 0, { label: 'المسحوب من الدرج' }))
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
  await runTransaction(db, async tx => {
    const role = (await tx.get(doc(db, 'users', actor.uid))).data()?.role as Role | undefined
    const snap = await tx.get(ref)
    const figures = {
      opening_cash: opening, system_cash: system, cash_out: cashOut,
      counted_cash: counted, difference, note,
    }
    const outcome = difference === 0 ? 'مظبوط'
      : `${difference > 0 ? 'زيادة' : 'عجز'} ${formatMoney(Math.abs(difference))}`

    if (snap.exists()) {
      ensure(role !== 'staff', 'الدرج ده اتقفل خلاص — المديرة بس تقدر تصححه')
      ensure(input.correct, 'الدرج ده اتقفل خلاص — افتحي «تصحيح» لو محتاجة تعدليه')
      const before = toRecord(snap)
      tx.update(ref, {
        ...figures, corrected_by: actor.uid, corrected_by_name: actor.name, corrected_at: now(),
      })
      auditTx(tx, actor, {
        action: 'cash.correct', entity: 'cash_closing', entity_id: ref.id,
        summary: `تصحيح درج ${branchName(branch)} يوم ${date}: المعدود من ${formatMoney(before.counted_cash)} إلى ${formatMoney(counted)} (${outcome}) — ${reason}`,
      })
      return
    }
    ensure(!input.correct, 'الدرج ده لسه متقفلش — مفيش حاجة تتصحح')
    tx.set(ref, {
      date, branch, ...figures,
      closed_by: actor.uid, closed_by_name: actor.name, closed_at: now(),
    })
    auditTx(tx, actor, {
      action: 'cash.close', entity: 'cash_closing', entity_id: ref.id,
      summary: `تقفيل درج ${branchName(branch)} يوم ${date} على ${formatMoney(counted)} (${outcome})`,
    })
  })
  return { difference }
}
