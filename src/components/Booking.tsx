import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import toast from 'react-hot-toast'
import { getPublicSettings } from '../services/settings'
import { getActiveServices } from '../services/firestore'
import { requestBooking } from '../services/booking'
import { getSlotUsage } from '../services/availability'
import { todayISO } from '../utils/formatters'
import { CLINIC_SLOTS, fitsAt, isSlotPast, slotOf } from '../utils/slots'
import { branchOf } from '../utils/branches'
import { useLang } from '../context/LangContext'
import { groupServices, optionsOf, sessionMinutes } from '../utils/services'
import {
  HONEYPOT_STYLE, maxPublicDate, publicDateProblem, publicNameProblem, publicPhoneProblem, usePublicSettings,
} from './desk/publicBooking'
import { AtIcon, PhoneIcon } from './brand/SocialIcons'
import type { Lang } from '../lang'
import type { Service } from '../types'

/** '14:00' → '٢:٠٠ م' / '2:00 PM'. */
function clockLabel(slot: string, lang: Lang): string {
  const [h, m] = slot.split(':')
  const hour = Number(h)
  const h12 = hour % 12 === 0 ? 12 : hour % 12
  const period = lang === 'ar' ? (hour >= 12 ? 'م' : 'ص') : hour >= 12 ? 'PM' : 'AM'
  return `${h12}:${m} ${period}`
}

type FieldKey = 'name' | 'phone' | 'service' | 'option' | 'date' | 'time'
/** Kept as the key of its text, so switching language translates it too. */
type ErrorKey =
  | 'errName' | 'errNameLong' | 'errPhone' | 'errPhoneInvalid' | 'errService' | 'errType'
  | 'errDate' | 'errDatePast' | 'errDateFar' | 'errDateClosed' | 'errTime' | 'timeTakenErr'

const DATE_ERRORS = {
  missing: 'errDate', past: 'errDatePast', far: 'errDateFar', closed: 'errDateClosed',
} as const

const errorStyle = { fontSize: '0.78rem', lineHeight: 1.6, color: '#A02A3E', margin: '0.4rem 0 0' }

export default function Booking() {
  const { tr, lang } = useLang()
  const b = tr.booking
  const publicSettings = usePublicSettings()
  /** Switched off after the page loaded — learned when she pressed send. */
  const [turnedOff, setTurnedOff] = useState(false)
  const [errors, setErrors] = useState<Partial<Record<FieldKey, ErrorKey>>>({})
  const [servicesFailed, setServicesFailed] = useState(false)
  /** State lands a render late; two quick taps would both get through on it. */
  const busy = useRef(false)
  const [success, setSuccess] = useState(false)
  const [loading, setLoading] = useState(false)
  const [services, setServices] = useState<Service[]>([])
  // Two-step pick: the service first, then — only when it has any — the type
  // inside it (the device under «ليزر», the area under «شعر»).
  const [mainId, setMainId] = useState('')
  const [optionId, setOptionId] = useState('')
  const [date, setDate] = useState('')
  const [pickedTime, setTime] = useState('')
  /** Minutes already committed in each hour of the chosen day. */
  const [usage, setUsage] = useState<Record<string, number>>({})
  const [checking, setChecking] = useState(false)

  // The select must offer real services so the request lands on a priced booking.
  useEffect(() => {
    getActiveServices()
      .then(setServices)
      .catch(() => setServicesFailed(true))
  }, [])

  /**
   * Chrome's own picker button is hidden (it lands on top of the placeholder),
   * so the field itself is the button. Typing into the segments still works
   * anywhere this isn't supported.
   */
  function openPicker(e: React.MouseEvent<HTMLInputElement>) {
    const el = e.currentTarget
    if (typeof el.showPicker === 'function') el.showPicker()
  }

  const clearError = (key: FieldKey) => setErrors(e => ({ ...e, [key]: undefined }))

  /** A new day means a fresh set of hours — never carry the old pick over. */
  function pickDate(value: string) {
    setDate(value)
    const problem = value ? publicDateProblem(value, publicSettings) : null
    setErrors(e => ({ ...e, time: undefined, date: problem ? DATE_ERRORS[problem] : undefined }))
    setTime('')
    setUsage({})
    // The lookup starts in the effect below; flag it here so the field doesn't
    // flash "all hours free" for the frame before the answer lands.
    setChecking(!!value)
  }

  const mainServices = useMemo(
    () => groupServices(services).map(g => g.service),
    [services]
  )
  const options = useMemo(() => optionsOf(services, mainId), [services, mainId])
  /** What actually gets booked: the chosen type, or the service itself. */
  const picked = options.length > 0
    ? services.find(s => s.id === optionId)
    : services.find(s => s.id === mainId)

  /**
   * A new service means a fresh set of types — never carry the old pick over.
   * The hour goes with it: a longer session may not fit where the last one did.
   */
  function pickService(value: string) {
    setMainId(value)
    setOptionId('')
    setTime('')
    setErrors(e => ({ ...e, service: undefined, option: undefined }))
  }

  function pickOption(value: string) {
    setOptionId(value)
    setTime('')
    clearError('option')
  }

  /** The room she'd be booked into — each one keeps its own hours. */
  const branch = branchOf(services.find(s => s.id === mainId), services)

  // How full each hour of the chosen day is. This reads the name-free mirror,
  // never the bookings themselves — the visitor sees *how much* of an hour is
  // spoken for, never who spoke for it.
  useEffect(() => {
    if (!date) return
    let live = true
    getSlotUsage(date, branch)
      .then(next => { if (live) setUsage(next) })
      .catch(() => { if (live) setUsage({}) })
      .finally(() => { if (live) setChecking(false) })
    return () => { live = false }
  }, [date, branch])

  /** How much of an hour this booking will take. */
  const minutes = sessionMinutes(picked, services)

  // An hour takes two clients. A session longer than one needs a place in every
  // hour it reaches into, so what counts as "taken" depends on the service she picked.
  const slots = useMemo(
    () => CLINIC_SLOTS.map(slot => {
      const used = usage[slot] ?? 0
      return {
        slot,
        used,
        taken: !fitsAt(s => usage[s], slot, minutes),
        past: isSlotPast(date, slot),
      }
    }),
    [usage, minutes, date]
  )

  const freeCount = slots.filter(s => !s.taken && !s.past).length
  /** The settings may land after she picked the day, so this isn't left to `errors`. */
  const dayClosed = !!date && publicDateProblem(date, publicSettings) === 'closed'
  const dayFull = !!date && !checking && !dayClosed && freeCount === 0
  const bookingOff = turnedOff || publicSettings?.booking_enabled === false

  // The day can fill up while she is still typing her name, and a longer
  // session can shut an hour that was open when she picked it. Rather than
  // quietly keeping a slot that no longer works, the field falls back to its
  // placeholder — the option is disabled below, so there is nothing to select.
  const time = slots.some(s => s.slot === pickedTime && !s.taken && !s.past) ? pickedTime : ''

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (busy.current) return
    const form = e.currentTarget
    const data = new FormData(form)
    const name = String(data.get('name') ?? '')
    const phone = String(data.get('phone') ?? '')

    const found: typeof errors = {}
    const nameProblem = publicNameProblem(name)
    if (nameProblem) found.name = nameProblem === 'long' ? 'errNameLong' : 'errName'
    const phoneProblem = publicPhoneProblem(phone)
    if (phoneProblem) found.phone = phoneProblem === 'missing' ? 'errPhone' : 'errPhoneInvalid'
    if (!mainId) found.service = 'errService'
    else if (!picked) found.option = 'errType'
    const dateProblem = publicDateProblem(date, publicSettings)
    if (dateProblem) found.date = DATE_ERRORS[dateProblem]
    else if (!time) found.time = 'errTime'
    setErrors(found)
    const first = (Object.keys(found) as FieldKey[])[0]
    if (first) {
      form.querySelector<HTMLElement>(`#bk-${first}`)?.focus()
      return
    }

    busy.current = true
    setLoading(true)
    try {
      // Only a script fills this one in. It gets a thank-you and nothing else.
      if (!data.get('website')) {
        // The clinic may have closed the day, or booking altogether, meanwhile.
        const now = await getPublicSettings().catch(() => publicSettings)
        if (now?.booking_enabled === false) return setTurnedOff(true)
        if (publicDateProblem(date, now) === 'closed') return setErrors({ date: 'errDateClosed' })
        if (await hourGone()) return

        await requestBooking({ name, phone, serviceId: picked?.id ?? '', date, time, services })
      }
      setSuccess(true)
      setMainId('')
      setOptionId('')
      setDate('')
      setTime('')
      setTimeout(() => setSuccess(false), 5500)
    } catch (err) {
      console.error('booking request failed', err)
      // Refusals from the service are in Arabic only, and the one that can still
      // happen here is losing the hour — so that's asked again in her language.
      if (await hourGone()) return
      const code = (err as { code?: string } | null)?.code ?? ''
      toast.error(!navigator.onLine || code.includes('unavailable') ? b.errOffline : b.errGeneric)
    } finally {
      busy.current = false
      setLoading(false)
    }
  }

  /** Someone may have claimed the rest of this hour since the page loaded. */
  async function hourGone(): Promise<boolean> {
    const fresh = await getSlotUsage(date, branch).catch(() => null)
    if (!fresh || fitsAt(s => fresh[s], slotOf(time), minutes)) return false
    setUsage(fresh)
    setTime('')
    setErrors({ time: 'timeTakenErr' })
    return true
  }

  const errorOf = (key: FieldKey) => {
    const text = errors[key]
    return text && <p id={`bk-${key}-err`} role="alert" style={errorStyle}>{b[text]}</p>
  }
  const invalid = (key: FieldKey) => ({
    'aria-invalid': !!errors[key],
    'aria-describedby': errors[key] ? `bk-${key}-err` : undefined,
    style: errors[key] ? { borderColor: '#A02A3E' } : undefined,
  })

  return (
    <section id="booking" className="section section--wine book">
      <div className="wrap book__grid">
        <div className="book__aside">
          <span className="eyebrow reveal">{b.label}</span>
          <h2 className="title reveal d1">{b.title} <span className="soft">{b.titleB}</span></h2>
          <p className="sub reveal d2">{b.intro}</p>
          <ul className="book__perks reveal d3">
            {b.perks.map(p => <li key={p}><span className="chk" aria-hidden>✓</span>{p}</li>)}
          </ul>
          <div className="book__contacts reveal d4">
            <a href="tel:+201019191995" className="book__contact">
              <span className="ico"><PhoneIcon /></span>{b.contacts.phone.value}
            </a>
            <a href={`mailto:${b.contacts.instagram.value}`} className="book__contact">
              <span className="ico"><AtIcon /></span>{b.contacts.instagram.value}
            </a>
          </div>
        </div>

        <div className="book__card reveal reveal--right d2">
          {bookingOff && !success ? (
            <div className="success" role="status">
              <div className="ico" aria-hidden>✦</div>
              <h3>{b.closedTitle}</h3>
              <p>{b.closedText}</p>
              <p><a href="tel:+201019191995" dir="ltr">{b.contacts.phone.value}</a></p>
            </div>
          ) : !success ? (
            <>
              <h3>{b.formTitle}</h3>
              <p className="hint">{b.formHint}</p>
              <form className="form" onSubmit={handleSubmit} noValidate>
                <div style={HONEYPOT_STYLE} aria-hidden>
                  <label htmlFor="bk-website">Website</label>
                  <input id="bk-website" name="website" type="text" tabIndex={-1} autoComplete="off" />
                </div>
                <div className="form-row">
                  <div className="field">
                    <label htmlFor="bk-name">{b.name}</label>
                    <input id="bk-name" name="name" type="text" placeholder={b.namePh} autoComplete="name" required maxLength={80} onChange={() => clearError('name')} {...invalid('name')} />
                    {errorOf('name')}
                  </div>
                  <div className="field">
                    <label htmlFor="bk-phone">{b.phone}</label>
                    {/* the numeric pad is the whole point of tel on a phone */}
                    <input id="bk-phone" name="phone" type="tel" inputMode="tel" autoComplete="tel" placeholder={b.phonePh} required maxLength={20} onChange={() => clearError('phone')} {...invalid('phone')} />
                    {errorOf('phone')}
                  </div>
                </div>
                <div className="field">
                  <label htmlFor="bk-service">{b.service}</label>
                  <select
                    id="bk-service" name="service" required
                    value={mainId} onChange={e => pickService(e.target.value)}
                    {...invalid('service')}
                  >
                    <option value="" disabled>{b.servicePh}</option>
                    {mainServices.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                  {errorOf('service')}
                  {servicesFailed && <p role="alert" style={errorStyle}>{b.errServicesLoad}</p>}
                </div>
                {/* Only services that actually branch ask a second question —
                    «كشف» stays one click, «ليزر» asks which device. */}
                {options.length > 0 && (
                  <div className="field">
                    <label htmlFor="bk-option">{b.serviceType}</label>
                    <select
                      id="bk-option" name="serviceType" required
                      value={optionId} onChange={e => pickOption(e.target.value)}
                      {...invalid('option')}
                    >
                      <option value="" disabled>{b.serviceTypePh}</option>
                      {options.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
                    </select>
                    {errorOf('option')}
                  </div>
                )}
                <div className="form-row">
                  {/* The native empty-state hint renders its Arabic segments
                      reversed («ةنس/رهش/موي»), so we blank it out and lay our
                      own placeholder over the field until a date is picked. */}
                  <div>
                  <div className="field field--picker">
                    <label htmlFor="bk-date">{b.date}</label>
                    <input
                      id="bk-date" name="date" type="date" required min={todayISO()} max={maxPublicDate()}
                      value={date} onChange={e => pickDate(e.target.value)}
                      // Out of range the field reads as empty (see App.css), so it
                      // really is emptied — on leaving it, not while she's typing.
                      onBlur={() => {
                        const problem = date && publicDateProblem(date, null)
                        if (problem) { pickDate(''); setErrors(e => ({ ...e, date: DATE_ERRORS[problem] })) }
                      }}
                      onClick={openPicker}
                      {...invalid('date')}
                    />
                    <span className="field__ph" aria-hidden>{b.datePh}</span>
                  </div>
                  {/* Outside the field: its placeholder is pinned to the bottom edge */}
                  {errorOf('date')}
                  </div>
                  {/* Fixed hourly slots rather than a free time input — she can
                      only ask for an hour the clinic can actually give her. */}
                  <div className="field">
                    <label htmlFor="bk-time">{b.time}</label>
                    <select
                      id="bk-time" name="time" required
                      value={time} onChange={e => { setTime(e.target.value); clearError('time') }}
                      disabled={!date || checking || dayClosed}
                      {...invalid('time')}
                    >
                      <option value="" disabled>{b.timePh}</option>
                      {/* An hour is either open for this session or it isn't —
                          how much of it is left is the clinic's business. */}
                      {slots.map(({ slot, taken, past }) => (
                        <option
                          key={slot}
                          value={slot}
                          disabled={taken || past}
                          style={taken ? { color: '#C0392B' } : undefined}
                        >
                          {clockLabel(slot, lang)}
                          {taken ? ` — ${b.timeBooked}` : past ? ` — ${b.timePast}` : ''}
                        </option>
                      ))}
                    </select>
                    {errorOf('time')}
                  </div>
                </div>

                <p className={`slot-note${dayFull || dayClosed ? ' slot-note--full' : ''}`} role="status">
                  <span className="slot-note__ico" aria-hidden>{dayFull || dayClosed ? '✕' : 'ⓘ'}</span>
                  {!date
                    ? b.timePickDate
                    : dayClosed
                      ? b.errDateClosed
                    : checking
                      ? b.timeChecking
                      : dayFull
                        ? b.timeFull
                        : `${b.sessionLength} ${minutes} ${b.minShort} — ${freeCount} ${b.timeFree}`}
                </p>

                <button type="submit" className="btn btn--primary btn--block" disabled={loading || dayFull || dayClosed}>
                  <span>{loading ? '…' : b.submit}</span>
                </button>
              </form>
            </>
          ) : (
            <div className="success">
              <div className="ico" aria-hidden>✦</div>
              <h3>{b.successTitle}</h3>
              <p>{b.successSub}</p>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
