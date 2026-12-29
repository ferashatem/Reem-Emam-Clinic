import { useState } from 'react'
import toast from 'react-hot-toast'
import { setReservationStatus } from '../../services/booking'
import { useAuth } from '../../context/AuthContext'
import { messageFor } from '../../hooks/useLoader'
import { useConfirm } from '../ui/ConfirmDialog'
import ReasonDialog from './ReasonDialog'
import { formatDateShort, formatMoney, formatTime, toNumber } from '../../utils/formatters'
import type { Reservation } from '../../types'

const CANCEL_REASONS = ['اعتذرت', 'هتأجل لمعاد تاني', 'محدش رد على التليفون', 'العيادة اعتذرت']

/** Calling a booking off, asked the same way on every screen that can do it. */
export function useCancelBooking(onCancelled?: () => void) {
  const { userProfile } = useAuth()
  const { confirm, dialog } = useConfirm()
  const [target, setTarget] = useState<Reservation | null>(null)

  /** Money on a booking keeps it from being cancelled — said before she types a reason. */
  async function askCancel(r: Reservation) {
    const paid = toNumber(r.paid_amount)
    if (paid <= 0) return setTarget(r)
    await confirm({
      title: 'مدفوع على الحجز ده',
      message: `${r.client_name || 'العميلة'} دافعة ${formatMoney(paid)} على الحجز. لازم الفلوس تترجع الأول، وبعدين يتلغي.`,
      confirmLabel: 'فهمت',
    })
  }

  async function submit(r: Reservation, reason: string) {
    try {
      await setReservationStatus({ id: r.id, to: 'cancelled', reason, actor: userProfile })
      toast.success('تم إلغاء الحجز')
      onCancelled?.()
      return true
    } catch (err) {
      toast.error(messageFor(err), { duration: 6000 })
      return false
    }
  }

  const cancelDialog = (
    <>
      {target && (
        <ReasonDialog
          title="إلغاء الحجز"
          message={`حجز ${target.client_name || 'العميلة'} يوم ${formatDateShort(target.date)} ${formatTime(target.time)} — الميعاد هيفضى لحد تاني.`}
          label="سبب الإلغاء"
          suggestions={CANCEL_REASONS}
          confirmLabel="إلغاء الحجز"
          onClose={() => setTarget(null)}
          onSubmit={reason => submit(target, reason)}
        />
      )}
      {dialog}
    </>
  )
  return { askCancel, cancelDialog }
}
