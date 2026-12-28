import { formatMoney } from '../../utils/formatters'
import { BRANCHES, branchShort } from '../../utils/branches'
import type { Branch } from '../../types'

/** The two lines keep separate books, so a total never stands without its halves. */
export default function BalanceSplit({ balance, className = '' }: {
  balance: Record<Branch, number>; className?: string
}) {
  const parts = BRANCHES.filter(b => balance[b] !== 0).map(b => `${branchShort(b)} ${formatMoney(balance[b])}`)
  return parts.length ? <span className={className}>{parts.join(' · ')}</span> : null
}
