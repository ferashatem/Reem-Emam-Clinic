import { formatMoney, todayISO } from './formatters'
import { packageDue } from './analytics'
import { deviceAlerts, expiryState, isLowStock } from './ops'
import { dueOf } from './pricing'
import { hoursHeld, minutesOf, slotOf } from './slots'
import { isLive } from './status'
import { BRANCHES, asBranch, branchOfReservation, branchShort } from './branches'
import { roundMoney } from './validators'
import type { ClientPackage, Device, FollowUp, InventoryItem, Reservation } from '../types'

/** What the dashboard could load. A source that failed is simply absent. */
export interface AttentionSources {
  /** Every booking not fully paid, however old — requests and open sessions included. */
  unsettled?: Reservation[] | null
  owingPackages?: ClientPackage[] | null
  expiringPackages?: ClientPackage[] | null
  followUps?: FollowUp[] | null
  devices?: Device[] | null
  stock?: InventoryItem[] | null
  /** Old «كلميني» messages nobody dealt with. The site no longer sends any, so the page is off the menu. */
  contacts?: { handled_at: unknown }[] | null
}

export interface AttentionItem {
  key: string
  icon: string
  tone: 'alert' | 'warn'
  text: string
  /** Under the role's base path. */
  to: string
}

const n = (value: number) => value.toLocaleString('ar-EG-u-nu-latn')

/** Bookings start on the hour, so a session is over once the hours it holds are. */
export function isOverdueOpen(r: Reservation, now = new Date()): boolean {
  if (r.status !== 'confirmed') return false
  const today = todayISO()
  if (r.date !== today) return r.date < today
  const last = hoursHeld(slotOf(r.time), minutesOf(r)).at(-1)
  return Number(last?.slot.slice(0, 2)) < now.getHours()
}

/** What needs somebody today, most pressing first. */
export function attentionItems(s: AttentionSources, now = new Date()): AttentionItem[] {
  const out: AttentionItem[] = []
  const rows = s.unsettled ?? []

  const requests = rows.filter(r => r.status === 'pending' && r.booked_by === 'client').length
  if (requests) out.push({ key: 'requests', icon: '🔔', tone: 'warn', to: '/reservations?tab=requests', text: `${n(requests)} طلب حجز من الموقع مستني تأكيد` })

  const contacts = (s.contacts ?? []).filter(c => !c.handled_at).length
  if (contacts) out.push({ key: 'contacts', icon: '📬', tone: 'warn', to: '/contact-requests', text: `${n(contacts)} رسالة قديمة من الموقع محدش رد عليها` })

  const open = rows.filter(r => isOverdueOpen(r, now)).length
  if (open) out.push({ key: 'open', icon: '⏰', tone: 'alert', to: '/clinic-day?list=open', text: `${n(open)} جلسة معادها عدّى ولسه متقفلتش` })

  for (const branch of BRANCHES) {
    const owing = rows.filter(r => branchOfReservation(r) === branch && isLive(r) && r.status !== 'pending' && dueOf(r) > 0)
    const packages = (s.owingPackages ?? []).filter(p => asBranch(p.branch) === branch && packageDue(p) > 0)
    const due = roundMoney(owing.reduce((t, r) => t + dueOf(r), 0))
    const packagesTotal = roundMoney(packages.reduce((t, p) => t + packageDue(p), 0))
    if (owing.length) out.push({ key: `debt-${branch}`, icon: '💳', tone: 'alert', to: '/payments', text: `${branchShort(branch)}: ${n(owing.length)} جلسة عليها فلوس — ${formatMoney(due)}` })
    if (packages.length) out.push({ key: `package-debt-${branch}`, icon: '🎁', tone: 'alert', to: '/packages', text: `${branchShort(branch)}: ${n(packages.length)} باكدچ عليها فلوس — ${formatMoney(packagesTotal)}` })
  }

  for (const d of s.devices ?? []) {
    for (const a of deviceAlerts(d)) {
      out.push({ key: `device-${d.id}-${a.text}`, icon: '⚙️', tone: a.level, to: '/devices', text: `${d.name}: ${a.text}` })
    }
  }

  for (const branch of BRANCHES) {
    const items = (s.stock ?? []).filter(i => asBranch(i.branch) === branch)
    const low = items.filter(isLowStock).length
    const expiring = items.filter(i => ['soon', 'expired'].includes(expiryState(i))).length
    if (low) out.push({ key: `low-${branch}`, icon: '📦', tone: 'warn', to: `/inventory?branch=${branch}&filter=low`, text: `مخزون ${branchShort(branch)}: ${n(low)} صنف قرّب يخلص أو خلص` })
    if (expiring) out.push({ key: `expiry-${branch}`, icon: '⏳', tone: 'warn', to: `/inventory?branch=${branch}&filter=expiry`, text: `مخزون ${branchShort(branch)}: ${n(expiring)} صنف صلاحيته انتهت أو قربت` })
  }

  const due = s.followUps?.length ?? 0
  if (due) out.push({ key: 'follow-ups', icon: '💬', tone: 'warn', to: '/follow-ups', text: `${n(due)} متابعة معادها جه` })

  const expiring = s.expiringPackages?.length ?? 0
  if (expiring) out.push({ key: 'packages', icon: '🎁', tone: 'warn', to: '/packages', text: `${n(expiring)} باكدچ هتنتهي خلال أسبوعين ولسه فيها جلسات` })

  return out.sort((a, b) => Number(b.tone === 'alert') - Number(a.tone === 'alert'))
}
