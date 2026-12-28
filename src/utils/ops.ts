import { toISODate, toNumber, todayISO } from './formatters'
import { roundMoney } from './validators'
import type { Device, InventoryItem } from '../types'

/** `none` = nobody asked for this to be tracked. */
export type AlertLevel = 'none' | 'ok' | 'warn' | 'alert'

export const LAMP_WARN_AT = 0.8
export const MAINTENANCE_WARN_DAYS = 14
export const EXPIRY_WARN_DAYS = 30

/** Whole calendar days from `from` to `to`; UTC so a clock change can't shift it. */
export function daysBetween(from: string, to: string): number {
  const at = (iso: string) => {
    const [y, m, d] = iso.split('-').map(Number)
    return Date.UTC(y, m - 1, d)
  }
  return Math.round((at(to) - at(from)) / 86_400_000)
}

export function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number)
  return toISODate(new Date(y, m - 1, d + days))
}

// ─── Devices ─────────────────────────────────────────────────────────────────

export function lampState(
  d: Pick<Device, 'shots_count' | 'lamp_started_at_shots' | 'lamp_life_shots'>
): { used: number; life: number; percent: number; level: AlertLevel } {
  const used = Math.max(0, toNumber(d.shots_count) - toNumber(d.lamp_started_at_shots))
  const life = Math.max(0, toNumber(d.lamp_life_shots))
  if (life === 0) return { used, life, percent: 0, level: 'none' }
  const ratio = used / life
  return {
    used, life,
    // Rounded down, so 99.6% never reads as a finished lamp.
    percent: Math.floor(ratio * 100),
    level: ratio >= 1 ? 'alert' : ratio >= LAMP_WARN_AT ? 'warn' : 'ok',
  }
}

export function maintenanceState(
  d: Pick<Device, 'next_maintenance'>, today = todayISO()
): { days: number | null; level: AlertLevel } {
  if (!d.next_maintenance) return { days: null, level: 'none' }
  const days = daysBetween(today, d.next_maintenance)
  return { days, level: days < 0 ? 'alert' : days <= MAINTENANCE_WARN_DAYS ? 'warn' : 'ok' }
}

const ar = (value: number) => value.toLocaleString('ar-EG-u-nu-latn')

/** What needs doing about this machine. A retired one never nags. */
export function deviceAlerts(d: Device, today = todayISO()): { level: 'warn' | 'alert'; text: string }[] {
  if (d.status === 'retired') return []
  const out: { level: 'warn' | 'alert'; text: string }[] = []
  const lamp = lampState(d)
  if (lamp.level === 'alert') out.push({ level: 'alert', text: 'اللمبة عدّت عمرها الافتراضي — لازم تتغير' })
  else if (lamp.level === 'warn') out.push({ level: 'warn', text: `اللمبة استهلكت ${ar(lamp.percent)}٪ من عمرها` })
  const m = maintenanceState(d, today)
  if (m.level === 'alert') out.push({ level: 'alert', text: `الصيانة متأخرة ${ar(-m.days!)} يوم` })
  else if (m.level === 'warn') out.push({ level: 'warn', text: m.days === 0 ? 'الصيانة النهاردة' : `الصيانة بعد ${ar(m.days!)} يوم` })
  return out
}

// ─── Stock ───────────────────────────────────────────────────────────────────

/** A minimum of 0 still flags an item that has run out completely. */
export function isLowStock(i: Pick<InventoryItem, 'quantity' | 'min_quantity'>): boolean {
  return toNumber(i.quantity) <= toNumber(i.min_quantity)
}

/** Only matters while there is some of it on the shelf. */
export function expiryState(
  i: Pick<InventoryItem, 'expires_at' | 'quantity'>, today = todayISO()
): 'none' | 'ok' | 'soon' | 'expired' {
  if (!i.expires_at || toNumber(i.quantity) <= 0) return 'none'
  const days = daysBetween(today, i.expires_at)
  if (days < 0) return 'expired'
  return days <= EXPIRY_WARN_DAYS ? 'soon' : 'ok'
}

export function stockValue(items: Pick<InventoryItem, 'quantity' | 'unit_cost'>[]): number {
  return roundMoney(items.reduce((s, i) => s + toNumber(i.quantity) * toNumber(i.unit_cost), 0))
}
