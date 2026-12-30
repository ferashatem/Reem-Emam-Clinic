import type { Permission, Permissions, Role } from '../types'

/**
 * What the owner can switch on or off for each desk account. The partners and
 * the owner can do all of it; `firestore.rules` checks the same names.
 */
export const PERMISSIONS: { key: Permission; group: string; label: string; hint: string }[] = [
  { key: 'booking', group: 'الحجوزات', label: 'تسجيل وتعديل الحجوزات', hint: 'حجز جديد (ولو العميلة جديدة بيتفتح لها ملف)، وتغيير الميعاد أو الخدمة' },
  { key: 'confirm', group: 'الحجوزات', label: 'تأكيد طلبات الموقع', hint: 'الطلبات اللي جاية من الموقع ومستنية رد' },
  { key: 'cancel', group: 'الحجوزات', label: 'إلغاء الحجز و«محضرتش»', hint: 'وكمان ترجيع حجز اتلغى' },
  { key: 'close', group: 'الفلوس', label: 'إنهاء الجلسة وتسجيل سعرها', hint: 'أو حسابها من الباكدچ' },
  { key: 'collect', group: 'الفلوس', label: 'تحصيل الفلوس', hint: 'العربون، والدفع، والمتبقي على العميلات' },
  { key: 'discount', group: 'الفلوس', label: 'عمل خصم', hint: 'من غيرها الجلسة والباكدچ بسعرهم المتسجل' },
  { key: 'packages', group: 'الفلوس', label: 'بيع الباكدجات', hint: 'تبيع من العروض اللي الشركاء عاملينها' },
  { key: 'cash', group: 'الفلوس', label: 'تقفيل الدرج', hint: 'عدّ الكاش آخر اليوم وتسجيل المصروف منه' },
  { key: 'clients', group: 'العيادة', label: 'إضافة وتعديل بيانات العميلات', hint: 'الاسم والتليفون والملاحظات' },
  { key: 'clinical', group: 'العيادة', label: 'الملف الطبي والموافقات وشيت الليزر', hint: 'تكتب وتعدّل، مش بس تشوف' },
  { key: 'follow_ups', group: 'العيادة', label: 'المتابعة والرسائل', hint: 'تذكير المواعيد ومكالمات المتابعة' },
  { key: 'inventory', group: 'العيادة', label: 'المخزون', hint: 'إضافة وسحب كميات' },
]

/** An account from before permissions, or a name it doesn't carry, keeps what the desk always had. */
export function isAllowed(
  who: { role: Role; permissions?: Permissions } | null | undefined, key: Permission
): boolean {
  if (!who) return false
  return who.role !== 'staff' || who.permissions?.[key] !== false
}

/** Every name spelled out, so what is saved is what the owner saw ticked. */
export function fullPermissions(given?: Permissions | null): Record<Permission, boolean> {
  return Object.fromEntries(
    PERMISSIONS.map(p => [p.key, given?.[p.key] !== false])
  ) as Record<Permission, boolean>
}

/** The desk screens that belong to a permission; any one of them opens it. */
export const STAFF_SCREENS: Record<string, Permission[]> = {
  packages: ['packages', 'collect'],
  'follow-ups': ['follow_ups'],
  cash: ['cash'],
  inventory: ['inventory'],
}
