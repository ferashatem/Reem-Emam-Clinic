import type { PublicSettings } from '../types'

export const WEEKDAYS = ['الأحد', 'الاتنين', 'التلات', 'الأربع', 'الخميس', 'الجمعة', 'السبت']

/** Why the clinic isn't working on `date`, or null when it is. */
export function closedReason(
  date: string, s: Pick<PublicSettings, 'closed_dates' | 'closed_weekdays'>
): string | null {
  if (!date) return null
  if (s.closed_dates.includes(date)) return 'العيادة إجازة في اليوم ده'
  const [y, m, d] = date.split('-').map(Number)
  const day = new Date(y, m - 1, d).getDay()
  return s.closed_weekdays.includes(day) ? `العيادة إجازة يوم ${WEEKDAYS[day]}` : null
}
