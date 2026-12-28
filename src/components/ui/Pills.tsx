import type { Branch, Reservation } from '../../types'
import { BRANCH_INFO } from '../../utils/branches'

/**
 * Which line a row belongs to. Only worth showing on a view holding both —
 * inside a single line's screen every row would carry the same badge.
 */
export function BranchPill({ branch, className = '' }: { branch: Branch; className?: string }) {
  const info = BRANCH_INFO[branch]
  return (
    <span
      className={`inline-flex items-center gap-1 whitespace-nowrap px-2 py-0.5 rounded-lg text-[11px] font-semibold ${className}`}
      style={{ backgroundColor: `${info.color}14`, color: info.color }}
    >
      {info.icon} {info.short}
    </span>
  )
}

/**
 * Where the booking came from. The two intake paths behave differently — a
 * website request arrives unconfirmed and unattached to a patient file — and
 * that distinction is worth keeping visible after the request is accepted.
 */
export function SourcePill({
  bookedBy, className = '',
}: { bookedBy?: Reservation['booked_by']; className?: string }) {
  const fromSite = bookedBy === 'client'
  return (
    <span className={`inline-flex items-center gap-1 text-[11px] whitespace-nowrap ${className}`}
      style={{ color: '#9CA3AF' }}>
      {fromSite ? '🌐 من الموقع' : '📞 تليفون'}
    </span>
  )
}
