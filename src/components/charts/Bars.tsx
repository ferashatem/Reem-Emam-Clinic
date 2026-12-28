import { useState } from 'react'
import type { ReactNode } from 'react'
import { C } from '../../theme'

export interface Bar { key: string; label: string; value: number }

interface Props {
  bars: Bar[]
  format: (value: number) => string
  color?: string
}

const INK_SOFT = '#6B7280'
const GRID = '#E5E7EB'

/** One idea per card: a title, what the number means, and the chart. */
export function ChartCard({ title, note, children }: { title: string; note: string; children: ReactNode }) {
  return (
    <section className="bg-white rounded-2xl border shadow-sm p-4 sm:p-5 min-w-0" style={{ borderColor: C.primarySoft }}>
      <h2 className="text-sm font-bold" style={{ color: C.text }}>{title}</h2>
      <p className="text-xs leading-relaxed mt-1 mb-4" style={{ color: INK_SOFT }}>{note}</p>
      {children}
    </section>
  )
}

export function ChartEmpty({ text = 'مفيش بيانات في الفترة دي' }: { text?: string }) {
  return <p className="text-sm text-center py-8" style={{ color: INK_SOFT }}>{text}</p>
}

/** Ranked amounts. Every row prints its name and value, so nothing hides in a hover. */
export function HBars({ bars, format, color = C.primary }: Props) {
  const max = Math.max(0, ...bars.map(b => b.value))
  if (bars.every(b => b.value === 0)) return <ChartEmpty />
  return (
    <ul className="space-y-3">
      {bars.map(b => (
        <li key={b.key}>
          <div className="flex justify-between gap-3 text-xs mb-1" style={{ color: C.text }}>
            <span className="min-w-0 wrap-break-word">{b.label}</span>
            <span className="shrink-0 font-semibold tabular-nums">{format(b.value)}</span>
          </div>
          <div className="h-2.5" aria-hidden style={{ borderInlineStart: `1px solid ${GRID}` }}>
            {/* A net refund has no bar to draw; its value says it. */}
            <div
              className="h-full rounded-e-sm"
              style={{ width: `${max > 0 ? Math.max(0, b.value / max) * 100 : 0}%`, backgroundColor: color }}
            />
          </div>
        </li>
      ))}
    </ul>
  )
}

/**
 * Amounts over time. The columns are pictures; the line above them reads out
 * whichever one is pointed at, and the table underneath holds every value for
 * anyone who can't hover.
 */
export function Columns({ bars, format, color = C.primary, name }: Props & { name: string }) {
  const [picked, setPicked] = useState<string | null>(null)
  const top = Math.max(0, ...bars.map(b => b.value))
  const bottom = Math.min(0, ...bars.map(b => b.value))
  const span = top - bottom
  if (span === 0) return <ChartEmpty />

  const best = bars.reduce((a, b) => (b.value > a.value ? b : a))
  const shown = bars.find(b => b.key === picked) ?? best
  const zero = (top / span) * 100

  return (
    <div>
      <p className="text-xs mb-3" style={{ color: INK_SOFT }}>
        <strong className="text-base" style={{ color: C.text }}>{format(shown.value)}</strong>
        {' '}{shown.label}{shown === best && picked === null ? ' (الأعلى)' : ''}
      </p>

      <div className="overflow-x-auto overflow-y-hidden">
        <div
          role="img"
          aria-label={`${name}: أعلى قيمة ${format(best.value)} في ${best.label}. كل القيم في الجدول تحت.`}
          className="relative flex h-44"
          style={{ minWidth: bars.length * 9 }}
          onPointerLeave={() => setPicked(null)}
        >
          <div className="absolute inset-x-0 h-px" style={{ top: `${zero}%`, backgroundColor: '#9CA3AF' }} />
          {bars.map(b => {
            const height = (Math.abs(b.value) / span) * 100
            const down = b.value < 0
            return (
              <div
                key={b.key}
                className="relative flex-1 h-full"
                onPointerEnter={() => setPicked(b.key)}
                onPointerDown={() => setPicked(b.key)}
              >
                <div
                  className={`absolute inset-x-px mx-auto max-w-6 ${down ? 'rounded-b-sm' : 'rounded-t-sm'}`}
                  style={{
                    top: `${down ? zero : zero - height}%`,
                    height: `${height}%`,
                    backgroundColor: down ? C.red : color,
                    opacity: picked && picked !== b.key ? 0.45 : 1,
                  }}
                />
              </div>
            )
          })}
        </div>
      </div>
      <div className="flex justify-between gap-3 text-xs mt-2" style={{ color: INK_SOFT }}>
        <span>{bars[0].label}</span>
        {bars.length > 1 && <span>{bars[bars.length - 1].label}</span>}
      </div>

      <details className="mt-3 text-xs">
        <summary className="cursor-pointer font-medium" style={{ color: C.primary }}>اعرضي الأرقام في جدول</summary>
        <div className="max-h-56 overflow-y-auto mt-2">
          <table className="w-full">
            <caption className="sr-only">{name}</caption>
            <tbody>
              {bars.map(b => (
                <tr key={b.key} className="border-b" style={{ borderColor: GRID }}>
                  <th scope="row" className="text-start font-normal py-1.5">{b.label}</th>
                  <td className="text-end font-semibold tabular-nums">{format(b.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  )
}

/** How much of something is used up. The caller prints the figure beside it. */
export function Meter({ percent, level, label }: { percent: number; level: 'ok' | 'warn' | 'alert'; label: string }) {
  const color = { ok: C.green, warn: C.amber, alert: C.red }[level]
  const value = Math.min(100, Math.max(0, percent))
  return (
    <div
      role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value}
      className="h-2 rounded-full overflow-hidden" style={{ backgroundColor: `${color}26` }}
    >
      <div className="h-full rounded-full" style={{ width: `${value}%`, backgroundColor: color }} />
    </div>
  )
}
