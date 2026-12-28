import { STATE_LABEL, packageState } from './state'
import { C } from '../../theme'
import type { ClientPackage } from '../../types'

export function PackageStateBadge({ pkg }: { pkg: ClientPackage }) {
  const s = STATE_LABEL[packageState(pkg)]
  return (
    <span
      className="inline-flex whitespace-nowrap px-2.5 py-1 rounded-full text-xs font-medium"
      style={{ backgroundColor: s.bg, color: s.color }}
    >
      {s.label}
    </span>
  )
}

export function SessionsProgress({ pkg }: { pkg: ClientPackage }) {
  const pct = Math.min(100, Math.round((pkg.sessions_used / Math.max(1, pkg.sessions_total)) * 100))
  return (
    <div className="min-w-24">
      <p className="text-xs text-gray-600 mb-1 whitespace-nowrap">{pkg.sessions_used} من {pkg.sessions_total} جلسات</p>
      <div className="h-2 rounded-full overflow-hidden" style={{ backgroundColor: C.primarySoft }}>
        <div className="h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: C.primary }} />
      </div>
    </div>
  )
}
