import AppShell from './AppShell'
import type { NavItem } from './AppShell'

const links: NavItem[] = [
  { to: '/super-admin/dashboard', label: 'الرئيسية', icon: '🏠' },
  { to: '/super-admin/clinic-day', label: 'يوم العيادة', icon: '🩺' },
  { to: '/super-admin/reservations', label: 'الحجوزات', icon: '📅' },
  { to: '/super-admin/patients', label: 'المرضى', icon: '👤' },
  { to: '/super-admin/timetable', label: 'جدول الأسبوع', icon: '🗓️' },
  { to: '/super-admin/follow-ups', label: 'المتابعة والرسائل', icon: '💬' },
  { to: '/super-admin/session-reports', label: 'تقارير الجلسات', icon: '📋' },
  { to: '/super-admin/payments', label: 'الدفع', icon: '💵', group: 'الفلوس' },
  { to: '/super-admin/packages', label: 'الباكدجات', icon: '🎁', group: 'الفلوس' },
  { to: '/super-admin/cash', label: 'تقفيل الدرج', icon: '🧾', group: 'الفلوس' },
  { to: '/super-admin/accounting', label: 'الحسابات', icon: '💰', group: 'الفلوس' },
  { to: '/super-admin/analytics', label: 'التقارير والأداء', icon: '📊', group: 'الفلوس' },
  { to: '/super-admin/devices', label: 'الأجهزة', icon: '⚙️', group: 'العيادة' },
  { to: '/super-admin/inventory', label: 'المخزون', icon: '📦', group: 'العيادة' },
  { to: '/super-admin/reviews', label: 'التقييمات', icon: '⭐', group: 'العيادة' },
  { to: '/super-admin/contact-requests', label: 'طلبات التواصل', icon: '📬', group: 'العيادة' },
  { to: '/super-admin/services', label: 'الخدمات', icon: '✨', group: 'الإدارة' },
  { to: '/super-admin/admins', label: 'الفريق', icon: '👩‍💼', group: 'الإدارة' },
  { to: '/super-admin/audit', label: 'سجل العمليات', icon: '🔎', group: 'الإدارة' },
  { to: '/super-admin/settings', label: 'الإعدادات', icon: '🛠️', group: 'الإدارة' },
]

export default function SuperAdminLayout() {
  return <AppShell roleLabel="المدير العام" links={links} />
}
