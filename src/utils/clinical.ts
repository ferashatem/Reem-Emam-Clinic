import { toDate, toNumber } from './formatters'
import { branchOfReservation } from './branches'
import { dueOf } from './pricing'
import { isLive } from './status'
import { normalizeDigits, parseNumber, roundMoney } from './validators'
import type {
  Branch, ClientPackage, MedicalProfile, Reservation, SkinReaction, TreatedArea, TreatmentRecord,
} from '../types'

// ─── Skin ────────────────────────────────────────────────────────────────────

export const FITZPATRICK: readonly { value: number; label: string; description: string }[] = [
  { value: 1, label: 'النوع 1', description: 'فاتحة جدًا — بتتحرق دايمًا وعمرها ما بتسمرّ' },
  { value: 2, label: 'النوع 2', description: 'فاتحة — بتتحرق بسهولة وبتسمرّ بسيط' },
  { value: 3, label: 'النوع 3', description: 'قمحي فاتح — ساعات بتتحرق وبتسمرّ بالتدريج' },
  { value: 4, label: 'النوع 4', description: 'قمحي — نادرًا بتتحرق وبتسمرّ بسهولة' },
  { value: 5, label: 'النوع 5', description: 'سمرا — نادرًا جدًا بتتحرق وبتسمرّ بشدة' },
  { value: 6, label: 'النوع 6', description: 'سمرا غامقة — مبتتحرقش تقريبًا' },
]

export const REACTIONS: readonly { value: SkinReaction; label: string }[] = [
  { value: 'none', label: 'مفيش رد فعل' },
  { value: 'mild_redness', label: 'احمرار بسيط' },
  { value: 'edema', label: 'تورّم' },
  { value: 'burn', label: 'حرق' },
  { value: 'blister', label: 'فقاعات' },
  { value: 'hyperpigmentation', label: 'تصبغات' },
  { value: 'other', label: 'حاجة تانية' },
]

export const reactionLabel = (r?: string): string =>
  REACTIONS.find(x => x.value === r)?.label ?? '—'

// ─── Safety alerts ───────────────────────────────────────────────────────────

/** The yes/no questions, in the order they're asked. */
export const MEDICAL_FLAGS = [
  { key: 'pregnant', label: 'حامل' },
  { key: 'breastfeeding', label: 'بترضّع' },
  { key: 'isotretinoin', label: 'بتاخد روأكيوتان (أيزوتريتينوين) أو وقفته من أقل من 6 شهور' },
  { key: 'photosensitizing_meds', label: 'بتاخد أدوية بتزوّد حساسية الجلد للضوء' },
  { key: 'active_skin_infection', label: 'عندها التهاب أو عدوى جلدية في مكان الجلسة' },
  { key: 'epilepsy', label: 'عندها صرع' },
  { key: 'keloid_history', label: 'ليها تاريخ مع الجدرات (كيلويد)' },
  { key: 'recent_tan', label: 'اتعرضت للشمس أو عملت تان قريب' },
  { key: 'herpes_history', label: 'بيجيلها هربس' },
  { key: 'pacemaker', label: 'مركّبة منظم ضربات قلب' },
  { key: 'diabetes', label: 'عندها سكر' },
] as const satisfies readonly { key: keyof MedicalProfile; label: string }[]

export type MedicalFlag = (typeof MEDICAL_FLAGS)[number]['key']

export interface SafetyAlert {
  /** Stable name, so an acknowledgement can be matched to what it was for. */
  key: string
  level: 'stop' | 'caution'
  text: string
}

/** Every one of these ends in the doctor's judgement; none of them decides. */
const FLAG_ALERTS: Record<MedicalFlag, Omit<SafetyAlert, 'key'>> = {
  pregnant: { level: 'stop', text: 'حامل — محتاجة قرار الدكتورة قبل أي جلسة ليزر' },
  isotretinoin: { level: 'stop', text: 'روأكيوتان دلوقتي أو خلال آخر 6 شهور — محتاجة تقييم الدكتورة قبل الجلسة' },
  active_skin_infection: { level: 'stop', text: 'التهاب أو عدوى جلدية في مكان الجلسة — الدكتورة تكشف على المكان الأول' },
  photosensitizing_meds: { level: 'stop', text: 'بتاخد أدوية بتزوّد حساسية الجلد للضوء — الدكتورة تراجع الدوا وميعاده' },
  epilepsy: { level: 'stop', text: 'عندها صرع — ومضات الليزر ممكن تأثر عليها، محتاجة قرار الدكتورة' },
  breastfeeding: { level: 'caution', text: 'بترضّع — الدكتورة تقيّم الحالة والمناطق' },
  keloid_history: { level: 'caution', text: 'ليها تاريخ مع الجدرات (كيلويد) — خدي بالك من احتمال الندبات' },
  recent_tan: { level: 'caution', text: 'تان أو تعرّض قريب للشمس — احتمال الحروق والتصبغات أعلى' },
  herpes_history: { level: 'caution', text: 'بيجيلها هربس — ممكن ينشط بعد الجلسة، اسألي الدكتورة عن الوقاية' },
  pacemaker: { level: 'caution', text: 'مركّبة منظم ضربات قلب — راجعي تعليمات الجهاز مع الدكتورة' },
  diabetes: { level: 'caution', text: 'عندها سكر — التئام الجلد ممكن يكون أبطأ' },
}

const REVIEW_AFTER_MONTHS = 6

/** Answers go stale: a pregnancy or a new medicine doesn't wait for a form. */
export function isMedicalOutdated(medical: MedicalProfile, today = new Date()): boolean {
  const updated = toDate(medical.updated_at)
  if (!updated) return true
  const limit = new Date(today)
  limit.setMonth(limit.getMonth() - REVIEW_AFTER_MONTHS)
  return updated < limit
}

/**
 * What the doctor should have in front of her before she starts. Prompts for
 * her judgement — nothing here recommends a setting or forbids a session.
 */
export function safetyAlerts(medical?: MedicalProfile | null, today = new Date()): SafetyAlert[] {
  if (!medical) {
    // Nobody has asked her about pregnancy or Roaccutane: silence would read
    // as "all clear", so an unasked file has to be acknowledged like a stop.
    return [{
      key: 'missing', level: 'stop',
      text: 'الملف الطبي لسه ما اتملاش — اسأليها عن الحمل والأدوية والأمراض قبل الجلسة',
    }]
  }

  const out: SafetyAlert[] = MEDICAL_FLAGS
    .filter(f => medical[f.key] === true)
    .map(f => ({ key: f.key, ...FLAG_ALERTS[f.key] }))

  const type = toNumber(medical.fitzpatrick)
  if (type >= 5) {
    out.push({
      key: 'dark_skin', level: 'caution',
      text: `بشرة نوع ${type} (فيتزباتريك) — احتمال الحروق والتصبغات أعلى، راجعي نوع الليزر والإعدادات كويس`,
    })
  } else if (type < 1) {
    out.push({ key: 'no_skin_type', level: 'caution', text: 'نوع البشرة (فيتزباتريك) مش متحدد في الملف' })
  }

  const free: [keyof MedicalProfile, string][] = [
    ['allergies', 'حساسية'], ['current_medications', 'أدوية بتاخدها'], ['chronic_conditions', 'أمراض مزمنة'],
  ]
  for (const [key, label] of free) {
    const text = String(medical[key] ?? '').trim()
    if (text) out.push({ key, level: 'caution', text: `${label}: ${text}` })
  }

  if (isMedicalOutdated(medical, today)) {
    out.push({
      key: 'outdated', level: 'caution',
      text: 'الملف الطبي بقاله أكتر من 6 شهور من غير مراجعة — حدّثيه معاها',
    })
  }
  return out.sort((a, b) => Number(b.level === 'stop') - Number(a.level === 'stop'))
}

export const stopAlerts = (alerts: SafetyAlert[]) => alerts.filter(a => a.level === 'stop')

// ─── The laser sheet ─────────────────────────────────────────────────────────

/** What a sheet carries on top of the shared type. */
export interface TreatmentSheet extends TreatmentRecord {
  /** Which stop alerts were read and accepted, by whom, before saving. */
  safety_ack?: SafetyAck | null
  /**
   * Shots this sheet has already put on each device's counter. The counter
   * never goes down, so without this lowering a figure and raising it again
   * would count the same shots twice.
   */
  counted_shots?: Record<string, number>
  updated_by?: string
  updated_by_name?: string
}

export interface SafetyAck {
  alerts: { key: string; text: string }[]
  by: string
  by_name: string
  at: unknown
}

export const AREA_PARAMS = [
  { key: 'fluence', label: 'الطاقة', unit: 'J/cm²', max: 200, integer: false },
  { key: 'pulse_width', label: 'مدة النبضة', unit: 'ms', max: 1000, integer: false },
  { key: 'spot_size', label: 'حجم السبوت', unit: 'mm', max: 40, integer: false },
  { key: 'frequency', label: 'التردد', unit: 'Hz', max: 20, integer: false },
  { key: 'shots', label: 'عدد الضربات', unit: '', max: 50_000, integer: true },
] as const

export type AreaParam = (typeof AREA_PARAMS)[number]['key']
export type AreaInput = { area: string } & Partial<Record<AreaParam, string | number | null>>
export type AreaErrors = Partial<Record<'area' | AreaParam, string>>

export const COMMON_AREAS = [
  'الوش كامل', 'الشنب', 'الدقن', 'السوالف', 'الرقبة', 'الإبط', 'الدراع كامل', 'نص الدراع',
  'اليدين', 'الصدر', 'البطن', 'الضهر', 'البكيني', 'الرجل كاملة', 'نص الرجل',
]

export const MAX_AREAS = 30

/**
 * Reads one typed area. The limits are only wide enough to catch a slipped
 * decimal point — they say nothing about what is right for a patient.
 */
export function checkArea(input: AreaInput): { area: TreatedArea; errors: AreaErrors } {
  const errors: AreaErrors = {}
  const area: TreatedArea = { area: String(input.area ?? '').trim().slice(0, 60) }
  if (!area.area) errors.area = 'اكتبي المنطقة'
  for (const p of AREA_PARAMS) {
    const raw = input[p.key]
    if (raw == null || String(raw).trim() === '') {
      area[p.key] = null
      continue
    }
    const r = parseNumber(raw, { label: p.label, min: 0, max: p.max, integer: p.integer })
    if (r.ok) area[p.key] = r.value
    else errors[p.key] = r.error
  }
  return { area, errors }
}

export const totalShots = (areas: Pick<TreatedArea, 'shots'>[]): number =>
  areas.reduce((s, a) => s + toNumber(a.shots), 0)

/** Last session's settings, without its shot counts — those are a result, not a setting. */
export function settingsOf(areas: TreatedArea[]): AreaInput[] {
  return areas.map(a => ({ ...a, shots: null }))
}

// ─── Photos ──────────────────────────────────────────────────────────────────

export const MAX_PHOTOS = 10
export const MAX_PHOTO_BYTES = 10 * 1024 * 1024
export const PHOTO_ACCEPT = 'image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif'

const PHOTO_TYPES: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png',
  webp: 'image/webp', heic: 'image/heic', heif: 'image/heif',
}

type PhotoFile = Pick<File, 'name' | 'size' | 'type'>

/** Windows hands over iPhone photos with no type at all, so the name fills in. */
export function photoType(file: Pick<File, 'name' | 'type'>): string | null {
  const type = file.type || PHOTO_TYPES[file.name.split('.').pop()?.toLowerCase() ?? ''] || ''
  return Object.values(PHOTO_TYPES).includes(type) ? type : null
}

/** Null when they can all go up; otherwise what's wrong, naming the file. */
export function photosProblem(files: PhotoFile[], already = 0): string | null {
  if (files.length + already > MAX_PHOTOS) return `أقصى عدد ${MAX_PHOTOS} صور`
  for (const f of files) {
    if (!photoType(f)) return `«${f.name}» مش صورة مدعومة — JPG أو PNG أو WEBP أو HEIC بس`
    if (f.size === 0) return `«${f.name}» ملف فاضي`
    if (f.size >= MAX_PHOTO_BYTES) return `«${f.name}» أكبر من 10 ميجا`
  }
  return null
}

/** Fits a picture inside `max` without ever enlarging it. */
export function fitWithin(width: number, height: number, max = 1600) {
  const k = Math.min(1, max / Math.max(width, height, 1))
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) }
}

/** The original name can hold a patient's name, so it never reaches the path. */
export function photoPath(folder: 'treatments' | 'session_reports', ownerId: string, type: string): string {
  const ext = { 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'image/heif': 'heif' }[type] ?? 'jpg'
  return `${folder}/${ownerId.replace(/[^\w-]/g, '')}/${crypto.randomUUID()}.${ext}`
}

// ─── Finding a patient ───────────────────────────────────────────────────────

function fold(text: string): string {
  return normalizeDigits(text).toLowerCase()
    .replace(/[\u064B-\u0652\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ').trim()
}

/** «سارة» finds «ساره», and ٠١٠ finds +2010. */
export function matchesPerson(query: string, person: { name?: string; phone?: string }): boolean {
  const q = fold(query)
  if (!q) return true
  if (fold(person.name ?? '').includes(q)) return true
  if (!/^[+\d\s\-()]+$/.test(q)) return false
  const digits = q.replace(/\D/g, '').replace(/^(00)?20(?=1)/, '').replace(/^0+/, '')
  return digits.length > 0 && (person.phone ?? '').replace(/\D/g, '').includes(digits)
}

// ─── What she owes ───────────────────────────────────────────────────────────

export const packageDue = (p: Pick<ClientPackage, 'status' | 'price' | 'paid_amount'>): number =>
  p.status === 'cancelled' ? 0 : Math.max(0, roundMoney(toNumber(p.price) - toNumber(p.paid_amount)))

/** Kept per line: the two rooms have separate books. */
export function balanceOwed(
  reservations: Reservation[], packages: ClientPackage[]
): Record<Branch, number> & { total: number } {
  const out = { laser: 0, consult: 0 }
  for (const r of reservations) if (isLive(r)) out[branchOfReservation(r)] += dueOf(r)
  for (const p of packages) out[p.branch === 'consult' ? 'consult' : 'laser'] += packageDue(p)
  return {
    laser: roundMoney(out.laser), consult: roundMoney(out.consult),
    total: roundMoney(out.laser + out.consult),
  }
}

// ─── Consent ─────────────────────────────────────────────────────────────────

export const CONSENT_TITLE = 'موافقة على جلسات الليزر'

/** A starting point only — the clinic's doctor and lawyer have to approve it. */
export const CONSENT_BODY = `أقر أنا الموقعة أدناه بموافقتي على عمل جلسات ليزر في ريم غلو هاوس، وأقر بالآتي:

1. الدكتورة أو المختصة شرحتلي طبيعة الجلسة والهدف منها والبدائل المتاحة، وجاوبت على كل أسئلتي.

2. فهمت إن النتيجة بتختلف من حالة لحالة، وإني غالبًا هحتاج أكتر من جلسة، وإن مفيش ضمان لنتيجة محددة.

3. فهمت إن ممكن يحصل بعد الجلسة احمرار أو تورم أو إحساس بالحرارة، وفي حالات أقل حروق أو فقاعات أو تغيّر مؤقت أو دائم في لون الجلد أو ندبات.

4. قلت كل المعلومات الصحيحة عن حالتي الصحية: الحمل أو الرضاعة، والأدوية (ومنها الروأكيوتان والأدوية اللي بتزود حساسية الجلد للضوء)، والأمراض المزمنة، والحساسية، والصرع، والهربس، والجدرات.

5. هبلّغ العيادة قبل أي جلسة جاية لو حصل حمل أو بدأت دوا جديد أو اتعرضت للشمس أو عملت تان.

6. هلتزم بتعليمات قبل وبعد الجلسة: البعد عن الشمس، واستخدام واقي شمس، وعدم استخدام الشمع أو النتف بين الجلسات، وهتواصل مع العيادة فورًا لو ظهر أي رد فعل غير طبيعي.

7. من حقي أوقف الجلسة أو أسحب موافقتي في أي وقت.`
