/** Same shape the clinic has always accepted: 01x, +201x or a bare 1x number. */
export const phoneRegex = /^(\+?20|0)?1[0125]\d{8}$/

/** Longest money figure the desk can enter — anything above it is a typo. */
export const MAX_AMOUNT = 1_000_000

/** «٠١٠» → «010». Phones and tills are typed on Arabic keyboards too. */
export function normalizeDigits(value: string): string {
  return value
    .replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x06f0))
    .replace(/٫/g, '.')
    .replace(/٬/g, '')
}

/** `\p{Cf}`: the invisible direction marks that come along when a number is copied out of WhatsApp. */
const cleanPhone = (phone: string) =>
  normalizeDigits(phone ?? '').replace(/[\s\-().\p{Cf}]/gu, '').replace(/^00/, '+')

export function validateEgyptianPhone(phone: string): boolean {
  return phoneRegex.test(cleanPhone(phone))
}

export function normalizePhone(phone: string): string {
  const digits = cleanPhone(phone).replace(/\D/g, '')
  if (digits.startsWith('20')) return `+${digits}`
  if (digits.startsWith('0')) return `+20${digits.slice(1)}`
  return `+20${digits}`
}

/** Money is kept to two decimals, so sums never drift by a fraction of a piastre. */
export function roundMoney(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100
}

export type Parsed = { ok: true; value: number } | { ok: false; error: string }

/** Reads a typed number, or says in Arabic why it can't be used. */
export function parseNumber(
  raw: unknown,
  { label = 'الرقم', min = 0, max = MAX_AMOUNT, integer = false }:
  { label?: string; min?: number; max?: number; integer?: boolean } = {}
): Parsed {
  const text = normalizeDigits(String(raw ?? '')).trim()
  if (!text) return { ok: false, error: `اكتبي ${label}` }
  const n = Number(text)
  if (!Number.isFinite(n)) return { ok: false, error: `${label} لازم يكون رقم` }
  if (integer && !Number.isInteger(n)) return { ok: false, error: `${label} لازم يكون رقم صحيح` }
  if (n < min) {
    return { ok: false, error: min === 0 ? `${label} مينفعش يكون بالسالب` : `${label} لازم يكون ${min} على الأقل` }
  }
  if (n > max) return { ok: false, error: `${label} أكبر من المسموح (${max})` }
  return { ok: true, value: integer ? n : roundMoney(n) }
}

/** An amount of money that must actually be something. */
export function parseAmount(raw: unknown, label = 'المبلغ', max = MAX_AMOUNT): Parsed {
  const r = parseNumber(raw, { label, max })
  if (r.ok && r.value <= 0) return { ok: false, error: `${label} لازم يكون أكبر من صفر` }
  return r
}

/** A real calendar day — '2026-02-31' is well-formed and still not a date. */
export function isISODate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [y, m, d] = value.split('-').map(Number)
  const date = new Date(y, m - 1, d)
  return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d
}

export function isTimeHM(value: unknown): value is string {
  return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value)
}
