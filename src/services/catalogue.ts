import { collection, doc, getDocs, query, where } from 'firebase/firestore'
import { db } from './firebase'
import { auditTx, ensure, live, must, now, requireActor, runTransaction } from './core'
import type { Actor } from './core'
import { getReservations, getServices, invalidateServices } from './firestore'
import { branchOf } from '../utils/branches'
import { formatMoney, todayISO, toNumber } from '../utils/formatters'
import { sessionsLeft, isExpired } from '../utils/packages'
import { MAX_SESSION_MINUTES, SLOT_MINUTES } from '../utils/slots'
import { isLive } from '../utils/status'
import { parseAmount, parseNumber } from '../utils/validators'
import type { Branch, ClientPackage, PackageTemplate, Service } from '../types'

/** Edits to the services tree. Each one moves a service and its types together. */

export const MIN_SESSION_MINUTES = 5

export interface ServiceInput {
  name: string
  description?: string
  /** Blank = the whole hour, or on a type, whatever its service takes. */
  duration_minutes: string | number
  /** Blank = agreed when the session is closed, or on a type, its service's price. */
  price: string | number
  branch: Branch
  parent_id?: string | null
}

const clean = (name: string) => name.trim().replace(/\s+/g, ' ')

/** The types under a service, read fresh — the cached catalogue may be stale. */
async function optionRefs(parentId: string) {
  const snap = await getDocs(query(collection(db, 'services'), where('parent_id', '==', parentId)))
  return snap.docs.filter(d => d.data().deleted_at == null)
}

export async function saveService(id: string | null, input: ServiceInput, actorIn?: Actor | null): Promise<string> {
  const actor = requireActor(actorIn)
  const parentId = input.parent_id ?? null
  const name = clean(input.name)
  ensure(name.length >= 2, parentId ? 'اكتبي اسم النوع' : 'اكتبي اسم الخدمة')
  ensure(name.length <= 80, 'الاسم طويل أوي')
  const blankTime = String(input.duration_minutes ?? '').trim() === ''
  const duration = blankTime
    // 0 on a type means "take the service's own length".
    ? (parentId ? 0 : SLOT_MINUTES)
    : must(parseNumber(input.duration_minutes, {
      label: 'مدة الجلسة', min: MIN_SESSION_MINUTES, max: MAX_SESSION_MINUTES, integer: true,
    }))
  const price = String(input.price ?? '').trim() === '' ? null : must(parseAmount(input.price, 'السعر'))

  invalidateServices()
  const all = await getServices()
  const parent = parentId ? all.find(s => s.id === parentId) : null
  ensure(!parentId || parent, 'الخدمة الرئيسية اتمسحت')
  ensure(!parent?.parent_id, 'النوع بيتضاف جوه خدمة رئيسية بس')
  const branch = parent ? branchOf(parent, all) : input.branch
  const twin = all.find(s => s.id !== id && (s.parent_id ?? null) === parentId &&
    branchOf(s, all) === branch && clean(s.name ?? '').toLowerCase() === name.toLowerCase())
  ensure(!twin, parentId
    ? `في نوع بنفس الاسم «${name}» جوه الخدمة دي`
    : `في خدمة بنفس الاسم «${name}» في الفرع ده`)

  const data = {
    name, branch, parent_id: parentId, price, duration_minutes: duration,
    description: (input.description ?? '').trim().slice(0, 500),
  }
  const ref = id ? doc(db, 'services', id) : doc(collection(db, 'services'))

  const before = id ? all.find(s => s.id === id) : null
  const moves = !!before && !parentId && branchOf(before, all) !== branch
  if (moves) {
    const use = await serviceUsage(id!)
    ensure(
      use.templates === 0 && use.packages === 0,
      'الخدمة دي جوه باكدجات شغالة في الفرع الحالي — مينفعش تتنقل. اعملي خدمة جديدة في الفرع التاني'
    )
  }
  const options = moves ? await optionRefs(id!) : []

  await runTransaction(db, async tx => {
    if (id) {
      const snap = await tx.get(ref)
      ensure(snap.exists() && snap.data().deleted_at == null, 'الخدمة دي مش موجودة أو اتمسحت')
      tx.update(ref, data)
      options.forEach(o => tx.update(o.ref, { branch }))
    } else {
      if (parentId) {
        const up = await tx.get(doc(db, 'services', parentId))
        ensure(up.exists() && up.data().deleted_at == null, 'الخدمة الرئيسية اتمسحت')
      }
      // A type added inside a hidden service stays hidden with it.
      tx.set(ref, { ...data, is_active: parent ? parent.is_active === true : true, created_at: now(), deleted_at: null })
    }
    auditTx(tx, actor, {
      action: id ? 'service.update' : 'service.create', entity: 'service', entity_id: ref.id,
      summary: `${id ? 'تعديل' : 'إضافة'} ${parent ? `نوع «${name}» في «${parent.name}»` : `خدمة «${name}»`}${price ? ` بسعر ${formatMoney(price)}` : ''}`,
    })
  })
  invalidateServices()
  return ref.id
}

/** Hiding a service hides its types — one left active would stay bookable. */
export async function setServiceVisible(id: string, visible: boolean, actorIn?: Actor | null) {
  await patchTree(id, { is_active: visible }, actorIn, visible ? 'service.show' : 'service.hide',
    visible ? 'إظهار' : 'إخفاء')
}

async function patchTree(
  id: string, patch: Record<string, unknown>, actorIn: Actor | null | undefined, action: string, verb: string
) {
  const actor = requireActor(actorIn)
  const options = await optionRefs(id)
  const ref = doc(db, 'services', id)
  await runTransaction(db, async tx => {
    const snap = await tx.get(ref)
    ensure(snap.exists() && snap.data().deleted_at == null, 'الخدمة دي مش موجودة أو اتمسحت')
    tx.update(ref, patch)
    options.forEach(o => tx.update(o.ref, patch))
    auditTx(tx, actor, {
      action, entity: 'service', entity_id: id,
      summary: `${verb} «${snap.data().name}»${options.length ? ` و${options.length} نوع جواها` : ''}`,
    })
  })
  invalidateServices()
}

export interface ServiceUsage {
  /** Bookings from today on that are still going to happen. */
  bookings: number
  /** Sold packages with sessions left that cover it. */
  packages: number
  /** Packages on sale that include it. */
  templates: number
}

/** Who would be left hanging if this service — or anything under it — went. */
export async function serviceUsage(id: string): Promise<ServiceUsage> {
  const today = todayISO()
  const ids = new Set([id, ...(await optionRefs(id)).map(d => d.id)])
  const covers = (serviceIds: string[] = []) => serviceIds.some(s => ids.has(s))
  const [upcoming, sold, templates] = await Promise.all([
    getReservations({ from: today }),
    getDocs(query(collection(db, 'client_packages'), where('status', '==', 'active'))),
    getDocs(collection(db, 'packages')),
  ])
  return {
    bookings: upcoming.filter(r => ids.has(r.service_id) && isLive(r) && r.status !== 'completed').length,
    packages: live<ClientPackage>(sold.docs)
      .filter(p => covers(p.service_ids) && sessionsLeft(p) > 0 && !isExpired(p, today)).length,
    templates: live<PackageTemplate>(templates.docs).filter(t => t.is_active && covers(t.service_ids)).length,
  }
}

export const isInUse = (u: ServiceUsage) => u.bookings + u.packages + u.templates > 0

export function usageText(u: ServiceUsage): string {
  return [
    u.bookings > 0 && `${u.bookings} حجز جاي`,
    u.packages > 0 && `${u.packages} باكدچ مباعة لسه فيها جلسات`,
    u.templates > 0 && `${u.templates} باكدچ معروضة للبيع`,
  ].filter(Boolean).join('، ')
}

/**
 * Refuses while anything depends on the service, unless she was shown the
 * numbers (`seen`) and they haven't grown since.
 */
export async function deleteService(id: string, seen?: ServiceUsage | null, actorIn?: Actor | null) {
  const use = await serviceUsage(id)
  const known = seen ?? { bookings: 0, packages: 0, templates: 0 }
  ensure(
    use.bookings <= known.bookings && use.packages <= known.packages && use.templates <= known.templates,
    `الخدمة دي مستخدمة في ${usageText(use)} — راجعيهم وأكدي المسح تاني`
  )
  await patchTree(id, { deleted_at: now(), is_active: false }, actorIn, 'service.delete', 'مسح')
}

/** A type may still carry a price of its own from before prices moved up a level. */
export const ownPrice = (s: Service): number => Math.max(0, toNumber(s.price))
