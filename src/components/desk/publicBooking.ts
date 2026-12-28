import { useEffect, useState } from 'react'
import { getPublicSettings } from '../../services/settings'
import { closedReason } from '../../utils/closedDays'
import { toISODate, todayISO } from '../../utils/formatters'
import { isISODate, validateEgyptianPhone } from '../../utils/validators'
import type { PublicSettings } from '../../types'

/** What the two forms on the website agree on. Neither knows about MUI or the desk. */

const MONTHS_AHEAD = 6

export function maxPublicDate(today = new Date()): string {
  // Day 0 of the month after next lands on its last day, so the 31st never rolls over.
  const last = new Date(today.getFullYear(), today.getMonth() + MONTHS_AHEAD + 1, 0).getDate()
  return toISODate(new Date(today.getFullYear(), today.getMonth() + MONTHS_AHEAD, Math.min(today.getDate(), last)))
}

export type DateProblem = 'missing' | 'past' | 'far' | 'closed'

export function publicDateProblem(date: string, settings: PublicSettings | null): DateProblem | null {
  if (!isISODate(date)) return 'missing'
  if (date < todayISO()) return 'past'
  if (date > maxPublicDate()) return 'far'
  return settings && closedReason(date, settings) ? 'closed' : null
}

export type NameProblem = 'missing' | 'long'

export function publicNameProblem(name: string): NameProblem | null {
  const length = name.trim().length
  if (length < 2) return 'missing'
  return length > 80 ? 'long' : null
}

export function publicPhoneProblem(phone: string): 'missing' | 'invalid' | null {
  if (!phone.trim()) return 'missing'
  return validateEgyptianPhone(phone) ? null : 'invalid'
}

/**
 * Days off and the booking switch. Null until they arrive — or if they never
 * do, in which case the form still works and the service has the last word.
 */
export function usePublicSettings(): PublicSettings | null {
  const [settings, setSettings] = useState<PublicSettings | null>(null)
  useEffect(() => {
    let live = true
    getPublicSettings().then(s => { if (live) setSettings(s) }).catch(() => {})
    return () => { live = false }
  }, [])
  return settings
}

/** Off screen rather than `display: none`, which the bots know to skip. */
export const HONEYPOT_STYLE = {
  position: 'absolute', insetInlineStart: '-9999px', width: 1, height: 1, opacity: 0, overflow: 'hidden',
} as const
