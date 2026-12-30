import { collection, getDocs, limit, orderBy, query, startAfter } from 'firebase/firestore'
import type { QueryDocumentSnapshot } from 'firebase/firestore'
import { db } from './firebase'
import type { AuditEntry } from '../types'

export const ACTION_LABELS: Record<string, string> = {
  'reservation.pending': 'رجوع حجز للانتظار',
  'reservation.confirmed': 'تأكيد حجز',
  'reservation.cancelled': 'إلغاء حجز',
  'reservation.no_show': 'عميلة محضرتش',
  'reservation.completed': 'إنهاء حجز',
  'reservation.delete': 'مسح حجز',
  'session.close': 'قفل جلسة',
  'session.reprice': 'تعديل سعر جلسة',
  'session.reopen': 'إعادة فتح جلسة',
  'payment.refund': 'استرداد فلوس',
  'payment.void': 'إلغاء دفعة',
  'package.sell': 'بيع باكدچ',
  'package.cancel': 'إلغاء باكدچ',
  'cash.close': 'تقفيل الدرج',
  'cash.correct': 'تصحيح تقفيل الدرج',
  'expense.update': 'تعديل مصروف',
  'expense.delete': 'مسح مصروف',
  'month.close': 'قفل الشهر',
  'month.reopen': 'إعادة فتح الشهر',
  'package.template_create': 'إضافة نوع باكدچ',
  'package.template_update': 'تعديل نوع باكدچ',
  'package.template_delete': 'مسح نوع باكدچ',
  'client.archive': 'أرشفة ملف عميلة',
  'medical.update': 'تعديل التاريخ المرضي',
  'treatment.create': 'إضافة كارت ليزر',
  'treatment.update': 'تعديل كارت ليزر',
  'treatment.delete': 'مسح كارت ليزر',
  'consent.sign': 'توقيع إقرار',
  'consent.revoke': 'إلغاء إقرار',
  'follow_up.done': 'إنهاء متابعة',
  'follow_up.dismissed': 'إلغاء متابعة',
  'settings.update': 'تعديل الإعدادات',
  'device.create': 'إضافة جهاز',
  'device.update': 'تعديل جهاز',
  'device.counter': 'تحديث عداد جهاز',
  'device.delete': 'مسح جهاز',
  'device.maintenance': 'صيانة جهاز',
  'device.lamp_change': 'تغيير لمبة',
  'device.fault': 'عطل جهاز',
  'device.note': 'ملاحظة على جهاز',
  'inventory.create': 'إضافة صنف',
  'inventory.update': 'تعديل صنف',
  'inventory.adjust': 'تصحيح مخزون',
  'inventory.delete': 'مسح صنف',
  'member.create': 'إضافة حساب',
  'member.update': 'تعديل حساب',
  'member.role': 'تغيير صلاحية',
  'member.permissions': 'تعديل صلاحيات',
  'member.enable': 'تفعيل حساب',
  'member.disable': 'تعطيل حساب',
  'member.delete': 'مسح حساب',
  'member.restore': 'استرجاع حساب',
  'service.create': 'إضافة خدمة',
  'service.update': 'تعديل خدمة',
  'service.show': 'إظهار خدمة',
  'service.hide': 'إخفاء خدمة',
  'service.delete': 'مسح خدمة',
}

const AREAS: Record<string, string> = {
  reservation: 'الحجوزات', session: 'الجلسات', payment: 'المدفوعات', package: 'الباكدجات',
  device: 'الأجهزة', inventory: 'المخزون', member: 'الفريق', service: 'الخدمات',
  expense: 'المصاريف', month: 'الجرد الشهري', closing: 'الجرد الشهري', cash: 'الدرج',
  client: 'ملفات العميلات', treatment: 'كارت الليزر', consent: 'الإقرارات', medical: 'التاريخ المرضي',
  follow_up: 'المتابعة', followup: 'المتابعة', settings: 'الإعدادات',
}

/** A screen added later writes actions this list has never heard of. */
export function actionLabel(action: string): string {
  if (Object.hasOwn(ACTION_LABELS, action)) return ACTION_LABELS[action]
  const area = (action ?? '').split('.')[0]
  return Object.hasOwn(AREAS, area) ? `عملية في ${AREAS[area]}` : 'عملية أخرى'
}

export type AuditCursor = QueryDocumentSnapshot | null
export interface AuditFilters { action?: string; actorId?: string }

const BATCH = 50
/** A rare action in a long log shouldn't cost the whole log in one click. */
const MAX_BATCHES = 10

/**
 * The next stretch of the trail, newest first.
 *
 * The filters are applied here rather than in the query: pairing one with the
 * order by time needs a composite index per filter, and a missing index fails
 * only in production. So it reads on until it has a page of matches.
 */
export async function getAuditPage(
  filters: AuditFilters = {}, cursor: AuditCursor = null
): Promise<{ rows: AuditEntry[]; cursor: AuditCursor; done: boolean }> {
  const rows: AuditEntry[] = []
  let last = cursor
  for (let i = 0; i < MAX_BATCHES; i++) {
    const snap = await getDocs(query(
      collection(db, 'audit_log'), orderBy('at', 'desc'),
      ...(last ? [startAfter(last)] : []), limit(BATCH)
    ))
    for (const d of snap.docs) {
      const e = { id: d.id, ...d.data() } as AuditEntry
      if (filters.action && e.action !== filters.action) continue
      if (filters.actorId && e.actor_id !== filters.actorId) continue
      rows.push(e)
    }
    last = snap.docs.at(-1) ?? last
    if (snap.size < BATCH) return { rows, cursor: last, done: true }
    if (rows.length >= BATCH / 2) break
  }
  return { rows, cursor: last, done: false }
}
