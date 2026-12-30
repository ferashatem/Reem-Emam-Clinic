import AppShell from './AppShell'
import type { NavItem } from './AppShell'
import { useAuth } from '../../context/AuthContext'
import { STAFF_SCREENS } from '../../utils/permissions'

/**
 * The desk. Pricing a session and taking its payment are one act, so both live
 * in the close-session sheet on «يوم العيادة» — which also lists what is still
 * owed — rather than on a payments screen of their own.
 */
const links: NavItem[] = [
  { to: '/staff/clinic-day', label: 'يوم العيادة', icon: '🩺' },
  { to: '/staff/reservations', label: 'الحجوزات', icon: '📅' },
  { to: '/staff/patients', label: 'العميلات', icon: '👤' },
  { to: '/staff/follow-ups', label: 'المتابعة', icon: '💬' },
  { to: '/staff/packages', label: 'الباكدجات', icon: '🎁' },
  { to: '/staff/cash', label: 'تقفيل الدرج', icon: '🧾' },
  { to: '/staff/inventory', label: 'المخزون', icon: '📦' },
]

export default function StaffLayout() {
  const { can } = useAuth()
  const mine = links.filter(l => STAFF_SCREENS[l.to.replace('/staff/', '')]?.some(can) ?? true)
  return <AppShell roleLabel="الاستقبال" links={mine} />
}
