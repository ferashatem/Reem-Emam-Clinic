import { createContext, useContext } from 'react'
import type { BookingPrefill } from './bookingLink'
import type { Branch, Reservation } from '../../types'

export interface BookingRequest {
  /** The booking to edit; left out for a new one. */
  target?: Reservation
  prefill?: Partial<BookingPrefill>
  /** Narrows the services offered to one line. */
  branch?: Branch | null
}

/** Opens the booking form over whatever screen she is on. */
export const BookingDeskContext = createContext<(request?: BookingRequest) => void>(() => {})

export const useBookingDesk = () => useContext(BookingDeskContext)

/** Goes up with every booking saved. A screen that doesn't listen live puts it in its loader's deps. */
export const BookingsSavedContext = createContext(0)

export const useBookingsSaved = () => useContext(BookingsSavedContext)
