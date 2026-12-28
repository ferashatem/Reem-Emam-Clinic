import { collection, doc, getDoc, getDocs, query, where } from 'firebase/firestore'
import { db } from './firebase'
import { auditTx, bySeconds, ensure, live, must, now, requireActor, runTransaction } from './core'
import type { Actor } from './core'
import { assertMonthOpen } from './payments'
import type { MoneyIn } from './payments'
import { formatMoney, monthKey, toISODate, todayISO } from '../utils/formatters'
import { paymentStatusFor } from '../utils/pricing'
import { parseAmount, parseNumber, roundMoney } from '../utils/validators'
import type { Branch, Client, ClientPackage, PackageTemplate } from '../types'

// ─── What the clinic sells ───────────────────────────────────────────────────

export async function getPackageTemplates(): Promise<PackageTemplate[]> {
  const snap = await getDocs(collection(db, 'packages'))
  return live<PackageTemplate>(snap.docs).sort(bySeconds('created_at'))
}

export interface TemplateInput {
  name: string
  branch: Branch
  service_ids: string[]
  sessions: number | string
  price: number | string
  validity_days: number | string
  description?: string
  is_active?: boolean
}

function cleanTemplate(v: TemplateInput) {
  const name = v.name.trim()
  ensure(name.length >= 2, 'اكتبي اسم الباكدچ')
  ensure(v.service_ids.length > 0, 'اختاري خدمة واحدة على الأقل')
  return {
    name: name.slice(0, 80),
    branch: v.branch,
    service_ids: [...new Set(v.service_ids)],
    sessions: must(parseNumber(v.sessions, { label: 'عدد الجلسات', min: 1, max: 100, integer: true })),
    price: must(parseAmount(v.price, 'سعر الباكدچ')),
    validity_days: must(parseNumber(v.validity_days || 0, { label: 'مدة الصلاحية', max: 3650, integer: true })),
    description: (v.description ?? '').trim().slice(0, 500),
    is_active: v.is_active ?? true,
  }
}

export async function savePackageTemplate(
  id: string | null, input: TemplateInput, actorIn?: Actor | null
) {
  const actor = requireActor(actorIn)
  const data = cleanTemplate(input)
  const ref = id ? doc(db, 'packages', id) : doc(collection(db, 'packages'))
  const terms = `«${data.name}» — ${data.sessions} جلسة بـ ${formatMoney(data.price)}`
  await runTransaction(db, async tx => {
    if (id) {
      const before = (await tx.get(ref)).data() as PackageTemplate | undefined
      ensure(before && !before.deleted_at, 'العرض ده اتمسح — حدّثي الصفحة')
      tx.update(ref, data)
    } else {
      tx.set(ref, { ...data, created_at: now(), deleted_at: null })
    }
    auditTx(tx, actor, {
      action: id ? 'package.template_update' : 'package.template_create',
      entity: 'package', entity_id: ref.id,
      summary: `${id ? 'تعديل' : 'إضافة'} عرض باكدچ ${terms}`,
    })
  })
}

/** Packages already sold keep running — they carry their own copy of the terms. */
export async function deletePackageTemplate(id: string, actorIn?: Actor | null) {
  const actor = requireActor(actorIn)
  const ref = doc(db, 'packages', id)
  await runTransaction(db, async tx => {
    const before = (await tx.get(ref)).data() as PackageTemplate | undefined
    ensure(before && !before.deleted_at, 'العرض ده اتمسح بالفعل')
    tx.update(ref, { deleted_at: now(), is_active: false })
    auditTx(tx, actor, {
      action: 'package.template_delete', entity: 'package', entity_id: id,
      summary: `مسح عرض باكدچ «${before.name}»`,
    })
  })
}

// ─── What clients own ────────────────────────────────────────────────────────

export async function getClientPackages(clientId: string): Promise<ClientPackage[]> {
  const snap = await getDocs(query(collection(db, 'client_packages'), where('client_id', '==', clientId)))
  return live<ClientPackage>(snap.docs).sort(bySeconds('created_at'))
}

export async function getAllClientPackages(): Promise<ClientPackage[]> {
  const snap = await getDocs(collection(db, 'client_packages'))
  return live<ClientPackage>(snap.docs).sort(bySeconds('created_at'))
}

/** Sells a package, with whatever she pays up front, in one step. */
export async function sellPackage(input: {
  client: Pick<Client, 'id' | 'name'>
  template: PackageTemplate
  /** Agreed price — may be under the listed one. */
  price: number | string
  payment?: MoneyIn | null
  actor?: Actor | null
}): Promise<string> {
  const actor = requireActor(input.actor)
  const price = must(parseAmount(input.price, 'سعر الباكدچ'))
  const amount = input.payment ? must(parseAmount(input.payment.amount, 'المبلغ المدفوع')) : 0
  ensure(amount <= price, `المبلغ أكبر من سعر الباكدچ (${formatMoney(price)})`)

  const today = todayISO()
  const pkgRef = doc(collection(db, 'client_packages'))
  const payRef = doc(collection(db, 'payments'))

  await runTransaction(db, async tx => {
    const [tplSnap, clientSnap] = [
      await tx.get(doc(db, 'packages', input.template.id)),
      await tx.get(doc(db, 'clients', input.client.id)),
    ]
    ensure(clientSnap.exists() && clientSnap.data().deleted_at == null, 'ملف العميلة مش موجود')
    ensure(tplSnap.exists() && tplSnap.data().deleted_at == null, 'الباكدچ دي اتمسحت')
    const t = { id: tplSnap.id, ...tplSnap.data() } as PackageTemplate
    ensure(t.is_active, 'الباكدچ دي موقوفة ومبتتباعش دلوقتي')
    if (amount > 0) await assertMonthOpen(tx, today, t.branch)

    const clientName = (clientSnap.data().name as string) ?? input.client.name
    let expires: string | null = null
    if (t.validity_days > 0) {
      const d = new Date()
      d.setDate(d.getDate() + t.validity_days)
      expires = toISODate(d)
    }
    tx.set(pkgRef, {
      client_id: input.client.id,
      client_name: clientName,
      template_id: t.id,
      name: t.name,
      branch: t.branch,
      service_ids: t.service_ids,
      sessions_total: t.sessions,
      sessions_used: 0,
      price,
      paid_amount: amount,
      payment_status: paymentStatusFor(amount, price),
      last_payment_id: amount > 0 ? payRef.id : null,
      last_reservation_id: null,
      sold_at: today,
      expires_at: expires,
      status: 'active',
      sold_by: actor.uid,
      sold_by_name: actor.name,
      created_at: now(),
      deleted_at: null,
    })
    if (amount > 0) {
      tx.set(payRef, {
        kind: 'payment', branch: t.branch, client_id: input.client.id, client_name: clientName,
        reservation_id: null, package_id: pkgRef.id, amount, method: input.payment!.method,
        note: (input.payment!.note ?? '').trim().slice(0, 500), date: today, month: monthKey(today),
        staff_id: actor.uid, staff_name: actor.name, created_at: now(), deleted_at: null,
      })
    }
    auditTx(tx, actor, {
      action: 'package.sell', entity: 'client_package', entity_id: pkgRef.id,
      summary: `بيع باكدچ «${t.name}» لـ ${clientName} بـ ${formatMoney(price)}${price !== t.price ? ` (السعر الأصلي ${formatMoney(t.price)})` : ''}`,
    })
  })
  return pkgRef.id
}

/**
 * Stops a package. Whatever isn't refunded stays with the clinic, and the price
 * settles at that figure so a cancelled package never shows up as a debt.
 */
export async function cancelPackage(input: {
  id: string
  reason: string
  refund?: MoneyIn | null
  actor?: Actor | null
}) {
  const actor = requireActor(input.actor)
  ensure(input.reason.trim().length >= 3, 'اكتبي سبب الإلغاء')
  const amount = input.refund ? must(parseAmount(input.refund.amount, 'مبلغ الاسترداد')) : 0
  const ref = doc(db, 'client_packages', input.id)
  const payRef = doc(collection(db, 'payments'))
  const today = todayISO()

  await runTransaction(db, async tx => {
    const snap = await tx.get(ref)
    ensure(snap.exists() && snap.data().deleted_at == null, 'الباكدچ دي مش موجودة')
    const p = { id: snap.id, ...snap.data() } as ClientPackage
    ensure(p.status !== 'cancelled', 'الباكدچ دي ملغية أصلاً')
    ensure(amount <= p.paid_amount, `مينفعش ترجّعي أكتر من اللي اتدفع (${formatMoney(p.paid_amount)})`)
    if (amount > 0) await assertMonthOpen(tx, today, p.branch)
    const kept = roundMoney(p.paid_amount - amount)
    if (amount > 0) {
      tx.set(payRef, {
        kind: 'refund', branch: p.branch, client_id: p.client_id, client_name: p.client_name,
        reservation_id: null, package_id: p.id, amount, method: input.refund!.method,
        note: input.reason.trim().slice(0, 500), date: today, month: monthKey(today),
        staff_id: actor.uid, staff_name: actor.name, created_at: now(), deleted_at: null,
      })
    }
    tx.update(ref, {
      status: 'cancelled',
      cancel_reason: input.reason.trim().slice(0, 200),
      paid_amount: kept,
      price: kept,
      payment_status: 'paid',
      ...(amount > 0 ? { last_payment_id: payRef.id } : null),
    })
    auditTx(tx, actor, {
      action: 'package.cancel', entity: 'client_package', entity_id: p.id,
      summary: `إلغاء باكدچ «${p.name}» لـ ${p.client_name} — استرداد ${formatMoney(amount)} — ${input.reason.trim()}`,
    })
  })
}

export async function getClientPackageById(id: string): Promise<ClientPackage | null> {
  const snap = await getDoc(doc(db, 'client_packages', id))
  return snap.exists() ? ({ id: snap.id, ...snap.data() } as ClientPackage) : null
}
