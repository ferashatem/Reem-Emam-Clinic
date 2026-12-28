import { collection, doc, getDocs, query, where } from 'firebase/firestore'
import type { DocumentReference, Transaction } from 'firebase/firestore'
import { db } from './firebase'
import { auditTx, bySeconds, ensure, live, must, now, requireActor, runTransaction } from './core'
import type { Actor } from './core'
import { assertCanExpense, recordExpense } from './opsExpense'
import { asBranch } from '../utils/branches'
import { toNumber, todayISO } from '../utils/formatters'
import { isISODate, parseAmount, parseNumber, roundMoney } from '../utils/validators'
import type { Branch, InventoryItem, StockMovement } from '../types'

export const MOVEMENT_KIND: Record<StockMovement['kind'], string> = {
  in: 'إضافة', out: 'سحب', adjust: 'تصحيح جرد',
}

export async function getInventory(): Promise<InventoryItem[]> {
  const snap = await getDocs(collection(db, 'inventory'))
  return live<InventoryItem>(snap.docs).sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '', 'ar'))
}

/** Newest first. Sorted here so the query needs no composite index. */
export async function getMovements(itemId: string): Promise<StockMovement[]> {
  const snap = await getDocs(query(collection(db, 'stock_movements'), where('item_id', '==', itemId)))
  return live<StockMovement>(snap.docs).sort(bySeconds('created_at'))
}

export interface ItemInput {
  name: string
  unit: string
  branch: Branch
  /** Only read when the item is added — afterwards stock moves via `moveStock`. */
  quantity?: number | string
  min_quantity: number | string
  unit_cost: number | string
  expires_at?: string | null
  supplier?: string
  notes?: string
}

const sameName = (a: string, b: string) =>
  a.trim().replace(/\s+/g, ' ').toLowerCase() === b.trim().replace(/\s+/g, ' ').toLowerCase()

function writeMovement(
  tx: Transaction, ref: DocumentReference, actor: Actor,
  m: Pick<StockMovement, 'item_id' | 'item_name' | 'kind' | 'delta' | 'quantity_after' | 'reason'>
) {
  tx.set(ref, {
    ...m, date: todayISO(), created_by: actor.uid, created_by_name: actor.name, created_at: now(),
  })
}

export async function saveItem(id: string | null, input: ItemInput, actorIn?: Actor | null): Promise<string> {
  const actor = requireActor(actorIn)
  const name = input.name.trim().slice(0, 80)
  const unit = input.unit.trim().slice(0, 30)
  ensure(name.length >= 2, 'اكتبي اسم الصنف')
  ensure(unit, 'اكتبي وحدة القياس')
  ensure(!input.expires_at || isISODate(input.expires_at), 'تاريخ الصلاحية مش صحيح')
  const quantity = id ? 0 : must(parseNumber(input.quantity || 0, { label: 'الكمية' }))
  const branch = asBranch(input.branch)
  const data = {
    name, unit, branch,
    min_quantity: must(parseNumber(input.min_quantity || 0, { label: 'الحد الأدنى' })),
    unit_cost: must(parseNumber(input.unit_cost || 0, { label: 'تكلفة الوحدة' })),
    expires_at: input.expires_at || null,
    supplier: (input.supplier ?? '').trim().slice(0, 80),
    notes: (input.notes ?? '').trim().slice(0, 500),
  }
  const twin = (await getInventory())
    .find(i => i.id !== id && asBranch(i.branch) === branch && sameName(i.name, name))
  ensure(!twin, `في صنف بنفس الاسم «${name}» في الفرع ده — زوّدي كميته بدل ما تضيفيه تاني`)

  const ref = id ? doc(db, 'inventory', id) : doc(collection(db, 'inventory'))
  const moveRef = doc(collection(db, 'stock_movements'))
  await runTransaction(db, async tx => {
    if (id) {
      const snap = await tx.get(ref)
      ensure(snap.exists() && snap.data().deleted_at == null, 'الصنف ده مش موجود أو اتمسح')
      tx.update(ref, data)
    } else {
      tx.set(ref, {
        ...data, quantity, last_movement_id: quantity > 0 ? moveRef.id : null,
        created_at: now(), deleted_at: null,
      })
      if (quantity > 0) {
        writeMovement(tx, moveRef, actor, {
          item_id: ref.id, item_name: name, kind: 'in', delta: quantity,
          quantity_after: quantity, reason: 'رصيد أول المدة',
        })
      }
    }
    auditTx(tx, actor, {
      action: id ? 'inventory.update' : 'inventory.create', entity: 'inventory', entity_id: ref.id,
      summary: id ? `تعديل بيانات صنف «${name}»` : `إضافة صنف «${name}» برصيد ${quantity} ${unit}`,
    })
  })
  return ref.id
}

export interface MoveInput {
  itemId: string
  kind: StockMovement['kind']
  /** For `in` / `out` how much moved; for `adjust` what was actually counted. */
  amount: number | string
  reason?: string
  /** Partners only: what the delivery cost, to go into the expenses as well. */
  expense?: { amount: number | string } | null
  actor?: Actor | null
}

/**
 * Moves stock. The quantity is re-read inside the transaction, so two people
 * taking the last box can't both succeed. Returns a warning when the bill
 * couldn't follow it into the expenses, else null.
 */
export async function moveStock(input: MoveInput): Promise<string | null> {
  const actor = requireActor(input.actor)
  ensure(input.kind in MOVEMENT_KIND, 'اختاري نوع الحركة')
  const reason = (input.reason ?? '').trim().slice(0, 200)
  const amount = input.kind === 'adjust'
    ? must(parseNumber(input.amount, { label: 'الكمية الفعلية' }))
    : must(parseAmount(input.amount, 'الكمية'))
  ensure(input.kind !== 'adjust' || reason.length >= 3, 'اكتبي سبب تصحيح الكمية')
  ensure(!input.expense || input.kind === 'in', 'المصروف بيتسجل مع الإضافة بس')

  const ref = doc(db, 'inventory', input.itemId)
  const moveRef = doc(collection(db, 'stock_movements'))
  if (input.expense) {
    const item = (await getInventory()).find(i => i.id === input.itemId)
    ensure(item, 'الصنف ده مش موجود أو اتمسح')
    await assertCanExpense({ amount: input.expense.amount, date: todayISO(), branch: asBranch(item.branch) })
  }

  const item = await runTransaction(db, async tx => {
    const snap = await tx.get(ref)
    ensure(snap.exists() && snap.data().deleted_at == null, 'الصنف ده مش موجود أو اتمسح')
    const i = { id: snap.id, ...snap.data() } as InventoryItem
    const before = toNumber(i.quantity)
    ensure(input.kind !== 'out' || amount <= before, `الموجود ${before} ${i.unit} بس`)
    const after = input.kind === 'adjust' ? amount
      : roundMoney(input.kind === 'in' ? before + amount : before - amount)
    const delta = roundMoney(after - before)
    ensure(delta !== 0, 'الكمية زي ما هي — مفيش حاجة تتصحح')

    tx.update(ref, { quantity: after, last_movement_id: moveRef.id })
    writeMovement(tx, moveRef, actor, {
      item_id: i.id, item_name: i.name, kind: input.kind, delta, quantity_after: after, reason,
    })
    if (input.kind === 'adjust') {
      auditTx(tx, actor, {
        action: 'inventory.adjust', entity: 'inventory', entity_id: i.id,
        summary: `تصحيح كمية «${i.name}» من ${before} إلى ${after} ${i.unit} — ${reason}`,
      })
    }
    return i
  })

  if (!input.expense) return null
  return recordExpense({
    title: `شراء ${item.name}`, category: 'supplies', amount: input.expense.amount,
    date: todayISO(), branch: asBranch(item.branch), note: `${amount} ${item.unit}${reason ? ` — ${reason}` : ''}`,
  }, actor)
}

export async function deleteItem(id: string, actorIn?: Actor | null) {
  const actor = requireActor(actorIn)
  const ref = doc(db, 'inventory', id)
  await runTransaction(db, async tx => {
    const snap = await tx.get(ref)
    ensure(snap.exists() && snap.data().deleted_at == null, 'الصنف ده اتمسح بالفعل')
    tx.update(ref, { deleted_at: now() })
    auditTx(tx, actor, {
      action: 'inventory.delete', entity: 'inventory', entity_id: id,
      summary: `مسح صنف «${snap.data().name}» وكان رصيده ${toNumber(snap.data().quantity)} ${snap.data().unit}`,
    })
  })
}
