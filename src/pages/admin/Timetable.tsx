import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { getServices } from '../../services/firestore'
import { getPublicSettings } from '../../services/settings'
import { useBasePath } from '../../hooks/useBasePath'
import { useLiveReservations } from '../../hooks/useLiveReservations'
import { useLoader } from '../../hooks/useLoader'
import PageHeader from '../../components/ui/PageHeader'
import Tabs from '../../components/ui/Tabs'
import Modal from '../../components/ui/Modal'
import StatusBadge from '../../components/ui/StatusBadge'
import { ErrorState, LoadingBlock } from '../../components/ui/Feedback'
import { Button } from '../../components/ui/Form'
import { useBookingDesk } from '../../components/desk/bookingDesk'
import { addDaysISO } from '../../utils/deskQueues'
import { BRANCHES, BRANCH_INFO, reservationsOfBranch } from '../../utils/branches'
import { WEEKDAYS, closedReason } from '../../utils/closedDays'
import { formatDateAr, formatDateShort, formatTime, todayISO } from '../../utils/formatters'
import { sessionMinutes } from '../../utils/services'
import { CLINIC_SLOTS, freePlaces, hoursHeld, minutesOf, slotOf, slotUsage } from '../../utils/slots'
import { C } from '../../theme'
import type { Branch, Reservation, ReservationStatus } from '../../types'

const weekdayOf = (date: string) => {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(y, m - 1, d).getDay()
}
/** The week the clinic keeps: Saturday to Friday. */
const weekStart = (date: string) => addDaysISO(date, -((weekdayOf(date) + 1) % 7))

const STATUS: Record<ReservationStatus, { label: string; bg: string; color: string }> = {
  pending: { label: 'في الانتظار', bg: '#FEF3C7', color: '#92400E' },
  confirmed: { label: 'مؤكد', bg: '#D1FAE5', color: '#065F46' },
  completed: { label: 'تمت', bg: '#DBEAFE', color: '#1E40AF' },
  no_show: { label: 'محضرتش', bg: '#F3E8FF', color: '#6B21A8' },
  cancelled: { label: 'ملغي', bg: '#FEE2E2', color: '#991B1B' },
}

/** Anything stored outside working hours is still drawn, on the nearest row. */
function rowOf(time: string): string {
  const slot = slotOf(time) || CLINIC_SLOTS[0]
  return CLINIC_SLOTS.includes(slot) ? slot : CLINIC_SLOTS[CLINIC_SLOTS.length - 1]
}

interface Hour {
  bookings: Reservation[]
  /** A longer session that started earlier and is still running in this hour. */
  running: Reservation[]
  /** How many more clients it takes. */
  free: number
}

export default function Timetable() {
  const base = useBasePath()
  const openBooking = useBookingDesk()
  const today = todayISO()

  /** The day in focus: the phone shows it alone, the grid shows its week. */
  const [day, setDay] = useState(today)
  const [branch, setBranch] = useState<Branch>('laser')
  const [open, setOpen] = useState<Reservation | null>(null)

  const start = weekStart(day)
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDaysISO(start, i)), [start])

  const live = useLiveReservations({ from: start, to: days[6] })
  const setup = useLoader(async () => {
    const [services, settings] = await Promise.all([getServices(), getPublicSettings()])
    return { services, settings }
  })
  const error = live.error ?? setup.error
  const loading = live.loading || setup.loading

  const grid = useMemo(() => {
    const services = setup.data?.services ?? []
    const byId = new Map(services.map(s => [s.id, s]))
    const mine = reservationsOfBranch(live.data ?? [], branch, services)
    const out = new Map<string, Hour>()
    for (const date of days) {
      const usage = slotUsage(mine, date, null, r => sessionMinutes(byId.get(r.service_id), services))
      for (const slot of CLINIC_SLOTS) {
        out.set(`${date} ${slot}`, { bookings: [], running: [], free: freePlaces(usage.get(slot) ?? 0) })
      }
    }
    // A cancelled booking has no place on the wall; a no-show stays, faded.
    for (const r of mine) {
      if (r.status === 'cancelled') continue
      out.get(`${r.date} ${rowOf(r.time)}`)?.bookings.push(r)
      if (r.status === 'no_show') continue
      const minutes = minutesOf(r, sessionMinutes(byId.get(r.service_id), services))
      for (const h of hoursHeld(rowOf(r.time), minutes).slice(1)) out.get(`${r.date} ${h.slot}`)?.running.push(r)
    }
    for (const hour of out.values()) hour.bookings.sort((a, b) => a.time.localeCompare(b.time))
    return out
  }, [live.data, setup.data, branch, days])

  const closed = (date: string) => (setup.data ? closedReason(date, setup.data.settings) : null)
  const countOf = (date: string) =>
    CLINIC_SLOTS.reduce((n, slot) => n + (grid.get(`${date} ${slot}`)?.bookings.length ?? 0), 0)

  function cell(date: string, slot: string) {
    const hour = grid.get(`${date} ${slot}`)
    if (!hour) return null
    const canBook = date >= today && hour.free > 0
    const book = () => openBooking({ prefill: { date, time: slot }, branch })
    return (
      <div className="flex flex-col gap-1 min-h-11 h-full">
        {hour.running.map(r => (
          <button
            key={`${r.id}-on`} type="button" onClick={() => setOpen(r)}
            className="w-full text-start rounded-lg px-2 py-1.5 text-xs leading-tight opacity-70 border border-dashed"
            style={{ backgroundColor: STATUS[r.status]?.bg, color: STATUS[r.status]?.color, borderColor: 'currentColor' }}
          >
            ↑ لسه مع {r.client_name || 'بدون اسم'}
          </button>
        ))}
        {hour.bookings.map(r => (
          <button
            key={r.id}
            type="button"
            onClick={() => setOpen(r)}
            className={`w-full text-start rounded-lg px-2 py-1.5 text-xs leading-tight ${r.status === 'no_show' ? 'opacity-60' : ''}`}
            style={{ backgroundColor: STATUS[r.status]?.bg, color: STATUS[r.status]?.color }}
          >
            <span className="font-semibold block break-words">{r.client_name || 'بدون اسم'}</span>
            <span className="block opacity-80 break-words">
              {r.time !== slot && `${formatTime(r.time)} · `}{r.service_name || 'خدمة'}
            </span>
          </button>
        ))}
        {canBook ? (
          <button
            type="button"
            onClick={book}
            aria-label={`حجز ${formatDateShort(date)} ${formatTime(slot)}`}
            className="flex-1 w-full min-h-8 rounded-lg border border-dashed text-xs text-gray-400 hover:bg-white hover:text-[#8B3A52] transition-colors"
            style={{ borderColor: C.primarySoft }}
          >
            {hour.bookings.length + hour.running.length > 0 ? '+ فاضل مكان' : '+'}
          </button>
        ) : hour.bookings.length > 0 && hour.free > 0 && (
          <span className="text-[11px] text-gray-400 px-1">فاضل مكان</span>
        )}
      </div>
    )
  }

  return (
    <div dir="rtl">
      <PageHeader
        title="جدول الأسبوع"
        subtitle={`${formatDateShort(days[0])} — ${formatDateShort(days[6])}`}
        action={
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => setDay(d => addDaysISO(d, -7))}>→ اللي فات</Button>
            <Button size="sm" variant="outline" onClick={() => setDay(today)}>النهاردة</Button>
            <Button size="sm" variant="outline" onClick={() => setDay(d => addDaysISO(d, 7))}>الجاي ←</Button>
          </div>
        }
      />

      <Tabs
        value={branch}
        onChange={setBranch}
        tabs={BRANCHES.map(b => ({ value: b, label: `${BRANCH_INFO[b].icon} ${BRANCH_INFO[b].name}` }))}
      />

      <div className="flex flex-wrap gap-x-4 gap-y-2 my-4 text-xs text-gray-500">
        {(['pending', 'confirmed', 'completed', 'no_show'] as const).map(s => (
          <span key={s} className="flex items-center gap-1.5">
            <span className="w-3.5 h-3.5 rounded" style={{ backgroundColor: STATUS[s].bg }} />{STATUS[s].label}
          </span>
        ))}
        <span className="flex items-center gap-1.5">
          <span className="w-3.5 h-3.5 rounded" style={{ background: OFF }} />إجازة
        </span>
      </div>

      {error ? (
        <ErrorState message={error} onRetry={() => { if (live.error) live.reload(); if (setup.error) setup.reload() }} />
      ) : loading ? (
        <LoadingBlock />
      ) : (
        <>
          {/* Phone: one day at a time */}
          <div className="md:hidden">
            <div className="grid grid-cols-7 gap-1 mb-4">
              {days.map(date => {
                const active = date === day
                return (
                  <button
                    key={date}
                    type="button"
                    aria-pressed={active}
                    aria-label={formatDateAr(date)}
                    onClick={() => setDay(date)}
                    className="rounded-xl py-2 text-center border"
                    style={{
                      backgroundColor: active ? C.primary : '#fff',
                      color: active ? '#fff' : closed(date) ? '#9CA3AF' : C.text,
                      borderColor: date === today ? C.primary : C.primarySoft,
                    }}
                  >
                    <span className="block text-[10px]">{WEEKDAYS[weekdayOf(date)]}</span>
                    <span className="block text-sm font-bold">{Number(date.slice(8))}</span>
                    <span className="block text-[10px] opacity-70">{countOf(date) || '·'}</span>
                  </button>
                )
              })}
            </div>
            <h2 className="text-sm font-semibold mb-3" style={{ color: C.primary }}>{formatDateAr(day)}</h2>
            {closed(day) && <p className="text-xs rounded-xl p-3 mb-3" style={{ background: OFF }}>{closed(day)}</p>}
            <div className="space-y-2">
              {CLINIC_SLOTS.map(slot => (
                <div key={slot} className="flex gap-3">
                  <span className="w-16 shrink-0 pt-2 text-xs text-gray-500">{formatTime(slot)}</span>
                  <div className="flex-1 min-w-0">{cell(day, slot)}</div>
                </div>
              ))}
            </div>
          </div>

          <div className="hidden md:block bg-white rounded-2xl border overflow-x-auto" style={{ borderColor: C.primarySoft }}>
            <table className="w-full min-w-[860px] table-fixed">
              <thead>
                <tr style={{ backgroundColor: C.bg }}>
                  <th className="w-20 text-xs font-semibold px-3 py-3 text-start" style={{ color: C.primary }}>الساعة</th>
                  {days.map(date => (
                    <th key={date} className="px-2 py-3 text-xs font-semibold" style={{ color: date === today ? C.primary : '#6B7280' }}>
                      {WEEKDAYS[weekdayOf(date)]}
                      <span
                        className="w-8 h-8 mx-auto mt-1 flex items-center justify-center rounded-full text-base font-bold"
                        style={date === today ? { backgroundColor: C.primary, color: '#fff' } : undefined}
                      >
                        {Number(date.slice(8))}
                      </span>
                      {closed(date) && <span className="block text-[10px] text-gray-400 mt-0.5">إجازة</span>}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {CLINIC_SLOTS.map(slot => (
                  <tr key={slot} className="border-t" style={{ borderColor: `${C.primarySoft}80` }}>
                    <td className="px-3 py-2 text-xs text-gray-500 whitespace-nowrap align-top">{formatTime(slot)}</td>
                    {days.map(date => (
                      <td
                        key={date} className="p-1 align-top"
                        style={{ background: closed(date) ? OFF : date === today ? '#FDF6F0' : undefined }}
                      >
                        {cell(date, slot)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      <Modal open={!!open} onClose={() => setOpen(null)} title={open?.client_name || 'حجز'} width="max-w-sm">
        {open && (
          <div className="space-y-3 text-sm" style={{ color: C.text }}>
            <StatusBadge status={open.status} />
            <p>{formatDateAr(open.date)} — {formatTime(open.time)}</p>
            <p>{open.service_name || 'خدمة'}</p>
            {open.client_phone && (
              <a href={`tel:${open.client_phone}`} dir="ltr" className="block underline" style={{ textAlign: 'right' }}>{open.client_phone}</a>
            )}
            {open.notes && <p className="text-gray-500 whitespace-pre-wrap">{open.notes}</p>}
            {(open.status === 'confirmed' || open.status === 'pending') && (
              <Button
                variant="outline" className="w-full"
                onClick={() => { setOpen(null); openBooking({ target: open }) }}
              >
                تعديل الميعاد
              </Button>
            )}
            {open.client_id ? (
              <Link
                to={`${base}/patients/${open.client_id}`}
                className="block text-center rounded-xl py-2.5 text-white font-medium"
                style={{ backgroundColor: C.primary }}
              >
                ملف العميلة
              </Link>
            ) : (
              <p className="text-xs text-gray-500">طلب من الموقع — الملف بيتفتح لما يتأكد من «الحجوزات».</p>
            )}
          </div>
        )}
      </Modal>
    </div>
  )
}

/** Hatched rather than grey, so a day off never reads as merely past. */
const OFF = 'repeating-linear-gradient(45deg, #F3F4F6 0 6px, #E5E7EB 6px 8px)'
