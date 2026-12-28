import { doc, getDoc } from 'firebase/firestore'
import { db } from './firebase'
import { isISODate } from '../utils/validators'
import type { PublicSettings } from '../types'

const DEFAULTS: PublicSettings = { booking_enabled: true, closed_dates: [], closed_weekdays: [] }

/** What the website may know. A missing doc means nothing has been closed. */
export async function getPublicSettings(): Promise<PublicSettings> {
  const snap = await getDoc(doc(db, 'settings', 'public'))
  const d = snap.data()
  if (!d) return DEFAULTS
  return {
    booking_enabled: d.booking_enabled !== false,
    closed_dates: Array.isArray(d.closed_dates) ? d.closed_dates.filter(isISODate) : [],
    closed_weekdays: Array.isArray(d.closed_weekdays)
      ? d.closed_weekdays.filter((n: unknown): n is number => Number.isInteger(n) && Number(n) >= 0 && Number(n) <= 6)
      : [],
  }
}
