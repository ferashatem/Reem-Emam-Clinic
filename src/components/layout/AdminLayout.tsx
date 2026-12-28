import AppShell from './AppShell'
import type { NavItem } from './AppShell'

/** Reem & Rania — the partners. Full view of the clinic + the books. */
const links: NavItem[] = [
  { to: '/admin/dashboard', label: 'الرئيسية', icon: '🏠' },
  { to: '/admin/clinic-day', label: 'يوم العيادة', icon: '🩺' },
  { to: '/admin/reservations', label: 'الحجوزات', icon: '📅' },
  { to: '/admin/patients', label: 'المرضى', icon: '👤' },
  { to: '/admin/timetable', label: 'جدول الأسبوع', icon: '🗓️' },
  { to: '/admin/follow-ups', label: 'المتابعة والرسائل', icon: '💬' },
  { to: '/admin/session-reports', label: 'تقارير الجلسات', icon: '📋' },
  { to: '/admin/payments', label: 'الدفع', icon: '💵', group: 'الفلوس' },
  { to: '/admin/packages', label: 'الباكدجات', icon: '🎁', group: 'الفلوس' },
  { to: '/admin/cash', label: 'تقفيل الدرج', icon: '🧾', group: 'الفلوس' },
  { to: '/admin/accounting', label: 'الحسابات', icon: '💰', group: 'الفلوس' },
  { to: '/admin/analytics', label: 'التقارير والأداء', icon: '📊', group: 'الفلوس' },
  { to: '/admin/devices', label: 'الأجهزة', icon: '⚙️', group: 'العيادة' },
  { to: '/admin/inventory', label: 'المخزون', icon: '📦', group: 'العيادة' },
  { to: '/admin/reviews', label: 'التقييمات', icon: '⭐', group: 'العيادة' },
  { to: '/admin/contact-requests', label: 'طلبات التواصل', icon: '📬', group: 'العيادة' },
  { to: '/admin/audit', label: 'سجل العمليات', icon: '🔎', group: 'العيادة' },
]

export default function AdminLayout() {
  return <AppShell roleLabel="دكتورة / شريكة" links={links} />
}
