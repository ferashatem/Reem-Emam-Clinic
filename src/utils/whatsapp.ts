import { formatDateAr, formatTime } from './formatters'
import { normalizePhone, validateEgyptianPhone } from './validators'

/** Used until the owner saves her own link on the settings screen. */
export const DEFAULT_REVIEW_LINK = 'https://g.page/r/reem-glow-house/review'
export const DEFAULT_NAME = 'ريم غلو هاوس'

/** What `settings/clinic` contributes to a message. Every part is optional. */
export interface MessageClinic {
  name?: string
  phone?: string
  address?: string
  review_link?: string
}

/** Reads the messaging half of `settings/clinic`, ignoring anything malformed. */
export function asMessageClinic(data: Record<string, unknown> | null | undefined): MessageClinic {
  const text = (key: string) => {
    const value = data?.[key]
    return typeof value === 'string' && value.trim() ? value.trim() : undefined
  }
  return {
    name: text('name'), phone: text('phone'), address: text('address'), review_link: text('review_link'),
  }
}

/** Only a real web address may go out to a patient under the clinic's name. */
export function isWebLink(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.hostname.includes('.')
  } catch {
    return false
  }
}

const nameOf = (c?: MessageClinic) => c?.name || DEFAULT_NAME
const greet = (clientName?: string) => {
  const name = clientName?.trim()
  return name ? `أهلاً ${name} 🌸` : 'أهلاً بيكِ 🌸'
}

function compose(clinic: MessageClinic | undefined, ...blocks: (string | false | undefined)[]) {
  return [...blocks.filter(Boolean), `— فريق ${nameOf(clinic)}`].join('\n\n')
}

interface VisitParams {
  clientName: string
  /** 'YYYY-MM-DD' and 'HH:mm' — formatted here, so every message reads the same. */
  date: string
  time: string
  serviceName?: string
  clinic?: MessageClinic
}

function visitLines(p: VisitParams): string {
  return [
    `📅 ${formatDateAr(p.date)}`,
    `⏰ ${formatTime(p.time)}`,
    p.serviceName && `✨ ${p.serviceName}`,
    p.clinic?.address && `📍 ${p.clinic.address}`,
  ].filter(Boolean).join('\n')
}

/**
 * No price line: the total is only agreed after the session, and nobody knows
 * until the session is over. Quoting a number here would be a guess.
 */
export function buildConfirmationMessage(p: VisitParams): string {
  return compose(p.clinic,
    greet(p.clientName),
    `تم تأكيد حجزك في ${nameOf(p.clinic)}:`,
    visitLines(p),
    `لو حابة تغيّري المعاد أو عندك أي استفسار كلمينا هنا${p.clinic?.phone ? ` أو على ${p.clinic.phone}` : ''}.`)
}

export function buildReminderMessage(p: VisitParams): string {
  return compose(p.clinic,
    greet(p.clientName),
    `بنفكرك بمعادك بكرة في ${nameOf(p.clinic)}:`,
    visitLines(p),
    'من فضلك ردي علينا بتأكيد الحضور، ولو المعاد مش مناسب قوليلنا نغيّره.')
}

/** Her next session is due — nothing here says more than that about her case. */
export function buildRecallMessage(p: { clientName: string; clinic?: MessageClinic }): string {
  return compose(p.clinic,
    greet(p.clientName),
    `معاد متابعتك في ${nameOf(p.clinic)} قرّب، والالتزام بالمواعيد بيفرق في النتيجة.`,
    'تحبي نحجزلك إمتى؟')
}

export function buildNoShowMessage(p: { clientName: string; date?: string; clinic?: MessageClinic }): string {
  return compose(p.clinic,
    greet(p.clientName),
    `استنيناكِ ${p.date ? `يوم ${formatDateAr(p.date)}` : 'في معادك'} ومقدرناش نشوفك — نتمنى تكوني بخير.`,
    'لو حابة نحجزلك معاد تاني قوليلنا اليوم اللي يناسبك.')
}

export function buildReviewMessage(p: { clientName?: string; clinic?: MessageClinic } = {}): string {
  const saved = p.clinic?.review_link
  const link = saved && isWebLink(saved) ? saved : DEFAULT_REVIEW_LINK
  return compose(p.clinic,
    greet(p.clientName),
    `شكراً لزيارتك ${nameOf(p.clinic)}. رأيك يهمنا — قيّمي تجربتك من هنا:\n${link}`)
}

/** General laser after-care; anything specific to her comes from the doctor. */
export function buildAfterCareMessage(p: { clientName: string; clinic?: MessageClinic }): string {
  return compose(p.clinic,
    greet(p.clientName),
    'تعليمات العناية بعد جلسة الليزر:',
    [
      '• ابعدي عن الشمس المباشرة، واستخدمي واقي شمس على المكان',
      '• بلاش مياه سخنة أو ساونا أو تمرين عنيف أول ٤٨ ساعة',
      '• بلاش مقشرات أو عطور أو مزيل عرق على المكان أول ٤٨ ساعة',
      '• متشيليش الشعر من الجذور (حلاوة / شمع / ملقاط) بين الجلسات',
      '• احمرار بسيط بيروح لوحده — كمادات باردة بتريّح',
    ].join('\n'),
    `لو ظهرت فقاقيع أو حرقان شديد أو تغيّر في لون الجلد كلمينا فوراً${p.clinic?.phone ? ` على ${p.clinic.phone}` : ''}.`)
}

/** Empty when the number can't be a real one — callers hide the button then. */
export function buildWhatsAppLink(phone: string | null | undefined, message: string): string {
  if (!phone || !validateEgyptianPhone(phone)) return ''
  const digits = normalizePhone(phone).replace(/\D/g, '')
  return `https://wa.me/${digits}${message ? `?text=${encodeURIComponent(message)}` : ''}`
}
