import { lazy, Suspense, useCallback, useState, type ReactNode } from 'react'
import toast from 'react-hot-toast'
import { useAuth } from '../../context/AuthContext'
import { getServices } from '../../services/firestore'
import { useLoader } from '../../hooks/useLoader'
import Modal from '../ui/Modal'
import { ErrorState, LoadingBlock } from '../ui/Feedback'
import { BookingDeskContext, BookingsSavedContext, type BookingRequest } from './bookingDesk'

const BookingFormModal = lazy(() => import('./BookingFormModal'))

/**
 * One booking form for the whole dashboard. It opens on top of the screen she
 * is working on, so booking the next session or moving a visit never costs her
 * the place she was in.
 */
export function BookingDeskProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<{ id: number; request: BookingRequest } | null>(null)
  const canBook = useAuth().can('booking')
  const openBooking = useCallback((request: BookingRequest = {}) => {
    // The buttons are hidden; an old link can still ask.
    if (!canBook) return void toast.error('تسجيل الحجوزات مش من صلاحياتك — كلمي المدير العام')
    setOpen(o => ({ id: (o?.id ?? 0) + 1, request }))
  }, [canBook])
  const [saved, setSaved] = useState(0)
  const close = useCallback(() => setOpen(null), [])

  return (
    <BookingDeskContext value={openBooking}>
      <BookingsSavedContext value={saved}>{children}</BookingsSavedContext>
      {open && <div dir="rtl"><OpenForm key={open.id} request={open.request} onClose={close} onSaved={() => { setSaved(n => n + 1); close() }} /></div>}
    </BookingDeskContext>
  )
}

function OpenForm({ request, onClose, onSaved }: {
  request: BookingRequest; onClose: () => void; onSaved: () => void
}) {
  // Hidden services too: an old booking may still sit on one.
  const services = useLoader(() => getServices(), [])
  const { target, prefill, branch } = request

  const waiting = (
    <Modal open onClose={onClose} title={target ? 'تعديل الحجز' : 'حجز جديد'} width="max-w-xl">
      {services.error ? <ErrorState message={services.error} onRetry={services.reload} /> : <LoadingBlock />}
    </Modal>
  )
  if (!services.data) return waiting
  return (
    <Suspense fallback={waiting}>
      <BookingFormModal
        target={target ?? null}
        prefill={prefill}
        branch={branch ?? prefill?.branch ?? null}
        services={services.data}
        onClose={onClose}
        onSaved={onSaved}
      />
    </Suspense>
  )
}
