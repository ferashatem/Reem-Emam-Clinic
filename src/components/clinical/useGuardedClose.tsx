import { useState } from 'react'
import { useConfirm } from '../ui/ConfirmDialog'

/**
 * A stray tap on the backdrop closes a Modal, and with it everything typed.
 * This asks first when there is something to lose, and ignores the close while
 * a save is running or another dialog is on top (`busy`).
 */
export function useGuardedClose(dirty: boolean, busy: boolean, onClose: () => void) {
  const { confirm, dialog } = useConfirm()
  const [asking, setAsking] = useState(false)

  async function close() {
    if (busy || asking) return
    if (!dirty) return onClose()
    setAsking(true)
    const ok = await confirm({
      title: 'تقفلي من غير حفظ؟', message: 'اللي كتبتيه هيضيع.', confirmLabel: 'اقفلي', danger: true,
    })
    setAsking(false)
    if (ok) onClose()
  }

  return { close, dialog }
}
