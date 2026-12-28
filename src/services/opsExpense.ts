import { ensure, must, requireActor } from './core'
import type { Actor } from './core'
import { createExpense, getMonthlyClosing } from './firestore'
import { formatMonthAr, monthKey } from '../utils/formatters'
import { parseAmount } from '../utils/validators'
import type { Branch, ExpenseCategory } from '../types'

export interface OpsExpense {
  title: string
  category: ExpenseCategory
  amount: number | string
  date: string
  branch: Branch
  note?: string
}

/**
 * A repair or a delivery is saved first and its bill second, in two writes. So
 * whatever would refuse the bill is asked *before* anything is saved.
 */
export async function assertCanExpense(e: Pick<OpsExpense, 'amount' | 'date' | 'branch'>) {
  must(parseAmount(e.amount, 'التكلفة'))
  const closing = await getMonthlyClosing(monthKey(e.date), e.branch)
  ensure(
    !closing?.locked,
    `حسابات ${formatMonthAr(monthKey(e.date))} مقفولة، فمينفعش يتسجل فيها مصروف — شيلي علامة «سجّليها في المصاريف» أو اطلبي من المدير العام يفتح الشهر`
  )
}

/** Null when the expense went in; otherwise what to tell her — the rest is saved. */
export async function recordExpense(e: OpsExpense, actorIn?: Actor | null): Promise<string | null> {
  const actor = requireActor(actorIn)
  try {
    await createExpense({
      ...e, note: e.note ?? '', created_by: actor.uid, created_by_name: actor.name,
    })
    return null
  } catch (err) {
    console.error('recordExpense:', err)
    return 'البيانات اتحفظت، بس المصروف ماتسجلش — سجّليه من صفحة الحسابات'
  }
}
