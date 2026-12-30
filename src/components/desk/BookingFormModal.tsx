import { useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import toast from 'react-hot-toast'
import { createClient, getClientByPhone, getClients, getReservationsByClient } from '../../services/firestore'
import { saveBooking } from '../../services/booking'
import { getPublicSettings } from '../../services/settings'
import { ClinicError } from '../../services/core'
import { useAuth } from '../../context/AuthContext'
import { messageFor, useLoader } from '../../hooks/useLoader'
import { useLiveReservations } from '../../hooks/useLiveReservations'
import { useConfirm } from '../ui/ConfirmDialog'
import Modal from '../ui/Modal'
import { Button, Field, Input, Select, Textarea } from '../ui/Form'
import { useGuardedClose } from '../clinical/useGuardedClose'
import ClientPicker from './ClientPicker'
import type { BookingPrefill } from './bookingLink'
import { bookingWarnings, checkBookingForm, lastBookedService, offeredServices, visitsAhead } from './bookingRules'
import type { BookingValues, FormErrors } from './bookingRules'
import { safetyAlerts, stopAlerts } from '../../utils/clinical'
import { formatDateShort, formatMoney, formatTime, todayISO } from '../../utils/formatters'
import { addDaysISO } from '../../utils/deskQueues'
import { priceOf } from '../../utils/pricing'
import { groupServices, optionsOf, pricedService, sessionMinutes } from '../../utils/services'
import { CLINIC_SLOTS, fitsAt, freePlaces, hoursHeld, isSlotPast, minutesOf, slotOf, slotUsage, takenSlots } from '../../utils/slots'
import { BRANCH_INFO, branchOf, branchOfReservation, reservationsOfBranch } from '../../utils/branches'
import { isISODate, normalizeDigits, normalizePhone, validateEgyptianPhone } from '../../utils/validators'
import { C } from '../../theme'
import type { Branch, Client, Reservation, Service } from '../../types'

interface Props {
  /** The booking being edited, or null for a new one. */
  target: Reservation | null
  prefill?: Partial<BookingPrefill> | null
  /** Narrows what can be booked to one line, when the screen is on one. */
  branch: Branch | null
  /** Every service, hidden ones included — an old booking may still use one. */
  services: Service[]
  onClose: () => void
  onSaved: () => void
}

const QUICK_DAYS = [['النهاردة', 0], ['بكرة', 1], ['بعد أسبوع', 7], ['بعد ٤ أسابيع', 28]] as const

/**
 * A booking is only who, what, and when. The price isn't settled until the
 * session actually happens, so it isn't asked for here.
 *
 * Mount it fresh for every opening: its state starts from the props.
 */
export default function BookingFormModal({
  target, prefill, branch, services, onClose, onSaved,
}: Props) {
  const { userProfile } = useAuth()
  const { confirm, dialog } = useConfirm()
  const clientList = useLoader(getClients)
  const settings = useLoader(getPublicSettings)

  /**
   * A website request has a name and a phone but no patient file: the file is
   * opened when the request is *confirmed*, so editing one leaves it unlinked.
   */
  const isRequest = !!target && !target.client_id

  const [values, setValues] = useState<BookingValues>(() => {
    if (target) {
      const service = services.find(s => s.id === target.service_id)
      return {
        mode: isRequest ? 'request' : 'picker',
        clientId: target.client_id ?? '',
        name: target.client_name ?? '',
        phone: target.client_phone ?? '',
        // A service that was deleted has nothing to point at any more.
        mainId: service ? service.parent_id || service.id : '',
        optionId: service?.parent_id ? service.id : '',
        date: target.date ?? todayISO(),
        time: target.time ?? '',
        notes: target.notes ?? '',
      }
    }
    const wanted = services.find(s => s.id === prefill?.serviceId && s.is_active === true)
    return {
      mode: (prefill?.phone || prefill?.name) && !prefill.clientId ? 'new' : 'picker',
      clientId: prefill?.clientId ?? '',
      name: prefill?.name ?? '',
      phone: prefill?.phone ?? '',
      mainId: wanted ? wanted.parent_id || wanted.id : '', optionId: wanted?.parent_id ? wanted.id : '',
      date: prefill?.date || todayISO(),
      time: prefill?.time ?? '',
      notes: '',
    }
  })
  const [errors, setErrors] = useState<FormErrors>({})
  const [saving, setSaving] = useState(false)
  // State lands a render late; two quick taps would both get through on it.
  const busy = useRef(false)
  const [dirty, setDirty] = useState(false)
  const guarded = useGuardedClose(dirty, saving, onClose)

  /**
   * Only the day being booked: it holds everything the hours and the warnings
   * need, and it stays live, so an hour taken on another screen greys out here.
   */
  const day = useLiveReservations({ date: isISODate(values.date) ? values.date : todayISO() })
  const reservations = useMemo(() => day.data ?? [], [day.data])

  function set(patch: Partial<BookingValues>) {
    setDirty(true)
    setValues(v => ({ ...v, ...patch }))
    setErrors(e => {
      const next = { ...e }
      for (const key of Object.keys(patch) as (keyof BookingValues)[]) delete next[key]
      return next
    })
  }

  // ─── Who ──────────────────────────────────────────────────────────────────
  const clients = clientList.data
  const known = clients?.find(c => c.id === values.clientId) ?? null
  const snapshot = target?.client_id && target.client_id === values.clientId
    ? { id: target.client_id, name: target.client_name ?? '', phone: target.client_phone ?? '' }
    : null
  const selected: Pick<Client, 'id' | 'name' | 'phone'> | null = known ?? snapshot
  /** The link named a file that isn't there (hidden since, or a bad address). */
  const missingFile = !!values.clientId && !!clients && !selected

  const samePhone = values.mode === 'new' && validateEgyptianPhone(values.phone)
    ? clients?.find(c => c.phone === normalizePhone(values.phone)) ?? null
    : null

  /** What she had before and what she already has coming. Only a help: it may fail quietly. */
  const past = useLoader(async () => values.clientId
    ? { clientId: values.clientId, rows: await getReservationsByClient(values.clientId).catch(() => []) }
    : null, [values.clientId])
  const history = past.data?.clientId === values.clientId ? past.data.rows : []
  const ahead = target ? [] : visitsAhead(history)
  const usual = target || values.mainId ? null : lastBookedService(history, services, branch)

  // ─── What ─────────────────────────────────────────────────────────────────
  const offered = useMemo(
    () => offeredServices(services, target?.service_id), [services, target]
  )
  const mainServices = useMemo(
    () => groupServices(offered).map(g => g.service)
      .filter(s => !branch || branchOf(s, services) === branch),
    [offered, services, branch]
  )
  const options = optionsOf(offered, values.mainId)
  const serviceId = options.length > 0 ? values.optionId : values.mainId
  const service = services.find(s => s.id === (serviceId || values.mainId))
  const mainService = services.find(s => s.id === values.mainId)
  // Until a service is picked neither the length nor the room is known, so the
  // only hour that can be called full is one with nothing left in it.
  const minutes = service ? sessionMinutes(service, services) : 1
  const formBranch = mainService ? branchOf(mainService, services) : branch
  const rate = priceOf(pricedService(service, services))
  const serviceGone = !!target && !services.some(s => s.id === target.service_id)

  // ─── When ─────────────────────────────────────────────────────────────────
  const usage = useMemo(() => {
    if (!formBranch) return new Map<string, number>()
    const byId = new Map(services.map(s => [s.id, s]))
    return slotUsage(
      reservationsOfBranch(reservations, formBranch, services), values.date, target?.id,
      // A booking from before sessions had lengths takes what its service runs to
      r => sessionMinutes(byId.get(r.service_id), services)
    )
  }, [reservations, formBranch, services, values.date, target])

  /**
   * Who is already in each hour. An hour with room left can still be booked, but
   * never looks empty. Until a service says which room, both rooms are shown.
   */
  const inHour = useMemo(() => {
    const byId = new Map(services.map(s => [s.id, s]))
    return takenSlots(
      formBranch ? reservationsOfBranch(reservations, formBranch, services) : reservations,
      values.date, target?.id, r => sessionMinutes(byId.get(r.service_id), services)
    )
  }, [reservations, formBranch, services, values.date, target])
  const sharing = values.time ? inHour.get(slotOf(values.time)) ?? [] : []

  // An old booking can sit on an off-grid time — it stays selectable, so
  // editing it doesn't silently move it.
  const times = target?.time && !CLINIC_SLOTS.includes(target.time)
    ? [...CLINIC_SLOTS, target.time].sort()
    : CLINIC_SLOTS
  /** The hours this booking already sits in stay hers, however full they are. */
  const keeps = target && target.date === values.date && branchOfReservation(target, services) === formBranch
    ? hoursHeld(slotOf(target.time), minutesOf(target, minutes)).map(h => h.slot) : []
  const slots = times.map(slot => ({
    slot,
    full: !fitsAt(s => (keeps.includes(s) ? 0 : usage.get(s)), slotOf(slot), minutes),
    started: isSlotPast(values.date, slot),
    booked: inHour.get(slotOf(slot))?.length ?? 0,
    packed: freePlaces(usage.get(slotOf(slot)) ?? 0) === 0,
  }))
  const open = slots.filter(s => !s.full && !s.started)
  const emptyCount = open.filter(s => s.booked === 0).length
  const sharedCount = open.length - emptyCount

  const warnings = bookingWarnings({
    values, target, reservations, settings: settings.data,
  })
  const alerts = known && formBranch !== 'consult'
    ? stopAlerts(safetyAlerts(known.medical))
    : []

  /** Uses the file already on this phone instead of splitting her history in two. */
  async function resolveClient(): Promise<Pick<Client, 'id' | 'name' | 'phone'>> {
    if (values.mode === 'picker') {
      if (!selected) throw new ClinicError('اختاري العميلة الأول')
      return selected
    }
    const phone = normalizePhone(values.phone)
    let client = await getClientByPhone(phone) as Client | null
    if (client) {
      toast('العميلة دي مسجلة قبل كده — تم استخدام ملفها', { icon: 'ℹ️' })
    } else {
      const name = values.name.trim()
      const ref = await createClient({ name, phone, source: 'walk-in', uid: null })
      client = { id: ref.id, name, phone }
      clientList.reload()
    }
    // Her file exists now. If the hour turns out to be taken, trying again must
    // carry on from here rather than ask for her details a second time.
    set({ mode: 'picker', clientId: client.id })
    return client
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy.current) return
    const slot = slots.find(s => s.slot === values.time)
    const found = checkBookingForm(values, {
      needsOption: options.length > 0,
      clientKnown: !!selected,
      clientsLoading: clientList.loading,
      slotFull: !!slot?.full,
      keepDate: target?.date,
    })
    setErrors(found)
    if (Object.keys(found).length > 0) return

    busy.current = true
    try {
      if (warnings.length > 0) {
        const ok = await confirm({
          title: 'تأكيد قبل الحفظ',
          message: (
            <ul className="space-y-2 list-disc pr-5">
              {warnings.map(w => <li key={w}>{w}</li>)}
            </ul>
          ),
          confirmLabel: 'احفظي برضه',
        })
        if (!ok) return
      }
      setSaving(true)
      const client = isRequest ? null : await resolveClient()
      await saveBooking({
        id: target?.id,
        client,
        visitor: { name: values.name, phone: values.phone },
        serviceId,
        date: values.date,
        time: values.time,
        notes: values.notes,
        // A service whose types are all hidden is booked as itself; left in,
        // they would make it look like a type still has to be picked.
        services: services.filter(s => s.parent_id !== serviceId),
        actor: userProfile,
      })
      toast.success(target ? 'تم تعديل الحجز ✅' : 'تم إضافة الحجز ✅')
      onSaved()
    } catch (err) {
      toast.error(messageFor(err))
    } finally {
      busy.current = false
      setSaving(false)
    }
  }

  return (
    <>
      <Modal
        open
        // Escape reaches this one too while the question above it is open.
        onClose={() => { if (!busy.current) void guarded.close() }}
        title={target ? 'تعديل الحجز' : 'حجز جديد'}
        width="max-w-xl"
      >
        <form onSubmit={submit} className="space-y-5" noValidate>
          {!target && (
            <div className="grid grid-cols-2 gap-2 p-1 rounded-xl" style={{ backgroundColor: C.bg }}>
              {([['picker', '👤 عميلة مسجلة'], ['new', '✨ عميلة جديدة']] as const).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={values.mode === mode}
                  onClick={() => { set({ mode }); setErrors({}) }}
                  className="py-2.5 rounded-lg text-sm font-medium transition-colors"
                  style={values.mode === mode
                    ? { backgroundColor: C.primary, color: '#fff' }
                    : { color: C.text }}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          {values.mode === 'picker' ? (
            <Field
              label="العميلة" required
              error={errors.clientId ?? (missingFile ? 'ملف العميلة ده مش موجود — اختاري من القايمة' : undefined)}
            >
              <ClientPicker
                clients={clients}
                loading={clientList.loading}
                error={clientList.error}
                onRetry={clientList.reload}
                selected={selected}
                onSelect={clientId => set({ clientId })}
                invalid={!!errors.clientId}
                // What she already typed is either the name or the number
                onCreate={target ? undefined : typed => set({
                  mode: 'new',
                  ...(/^[+\d\s-]+$/.test(normalizeDigits(typed))
                    ? { phone: normalizeDigits(typed), name: '' } : { name: typed, phone: '' }),
                })}
              />
            </Field>
          ) : (
            <div className="space-y-4">
              {isRequest && (
                <Note tone="warn">
                  ده لسه طلب من الموقع — الملف بيتفتح لما تأكديه، فالتعديل هنا على الطلب نفسه.
                </Note>
              )}
              <Field label="اسم العميلة" required error={errors.name}>
                <Input
                  value={values.name}
                  onChange={e => set({ name: e.target.value })}
                  invalid={!!errors.name}
                  maxLength={80}
                  placeholder="مثال: سارة أحمد"
                />
              </Field>
              <Field label="رقم التليفون" required error={errors.phone}>
                <Input
                  value={values.phone}
                  onChange={e => set({ phone: e.target.value })}
                  invalid={!!errors.phone}
                  dir="ltr"
                  inputMode="tel"
                  maxLength={20}
                  placeholder="01012345678"
                />
              </Field>
              {samePhone && (
                <Note tone="info">
                  الرقم ده متسجل على ملف «{samePhone.name}».{' '}
                  <button
                    type="button" className="underline font-semibold"
                    onClick={() => set({ mode: 'picker', clientId: samePhone.id })}
                  >
                    استخدمي الملف ده
                  </button>
                </Note>
              )}
            </div>
          )}

          {ahead.length > 0 && (
            <Note tone="info">
              <strong>عندها ميعاد جاي: </strong>
              {ahead.slice(0, 3).map(r => `${formatDateShort(r.date)} ${formatTime(r.time)} (${r.service_name || 'خدمة'})`).join('، ')}
            </Note>
          )}
          {alerts.length > 0 && (
            <Note tone="stop">
              <strong className="block mb-1">⛔ بلّغي الدكتورة قبل الجلسة</strong>
              {alerts.map(a => <span key={a.key} className="block">{a.text}</span>)}
            </Note>
          )}
          {known?.notes?.trim() && (
            <Note tone="info">
              <strong>ملاحظات الملف: </strong>
              <span className="whitespace-pre-wrap">{known.notes}</span>
            </Note>
          )}

          <Field
            label="الخدمة" required error={errors.mainId}
            hint={!mainService
              ? undefined
              : rate > 0 ? `سعر الجلسة ${formatMoney(rate)}` : 'السعر بيتحدد وقت إنهاء الجلسة'}
          >
            {serviceGone && !values.mainId && (
              <div className="mb-2">
                <Note tone="warn">
                  الخدمة المحجوزة «{target?.service_name || 'غير معروفة'}» اتمسحت من القايمة — اختاري بديل ليها عشان تحفظي.
                </Note>
              </div>
            )}
            {usual && (
              <button
                type="button"
                onClick={() => set({ mainId: usual.parent_id || usual.id, optionId: usual.parent_id ? usual.id : '' })}
                className="w-full text-start rounded-xl border border-dashed px-4 py-2.5 mb-2 text-sm font-medium"
                style={{ borderColor: C.primary, color: C.primary, backgroundColor: C.bg }}
              >
                ↺ زي آخر مرة: {usual.parent_id ? `${services.find(s => s.id === usual.parent_id)?.name ?? ''} — ` : ''}{usual.name}
              </button>
            )}
            <Select
              value={values.mainId}
              // A longer session may not fit the hour the last one did
              onChange={e => set({ mainId: e.target.value, optionId: '' })}
              invalid={!!errors.mainId}
            >
              <option value="">اختاري الخدمة...</option>
              {mainServices.map(s => (
                <option key={s.id} value={s.id}>
                  {branch ? '' : `${BRANCH_INFO[branchOf(s, services)].icon} `}
                  {s.name}{s.is_active === false ? ' (متوقفة)' : ''}
                </option>
              ))}
            </Select>
          </Field>

          {options.length > 0 && (
            <Field label="النوع" required error={errors.optionId}>
              <Select
                value={values.optionId}
                onChange={e => set({ optionId: e.target.value })}
                invalid={!!errors.optionId}
              >
                <option value="">اختاري النوع...</option>
                {options.map(o => (
                  <option key={o.id} value={o.id}>{o.name}{o.is_active === false ? ' (متوقف)' : ''}</option>
                ))}
              </Select>
            </Field>
          )}

          <div className="space-y-5">
            <Field label="التاريخ" required error={errors.date}>
              <Input
                type="date" value={values.date}
                onChange={e => set({ date: e.target.value })}
                invalid={!!errors.date}
              />
              <div className="flex flex-wrap gap-2 mt-2">
                {QUICK_DAYS.map(([label, days]) => {
                  const date = addDaysISO(todayISO(), days)
                  const on = values.date === date
                  return (
                    <button
                      key={days} type="button" aria-pressed={on} onClick={() => set({ date })}
                      className="px-3 py-1.5 rounded-full text-xs border"
                      style={on
                        ? { backgroundColor: C.primary, borderColor: C.primary, color: '#fff' }
                        : { borderColor: C.primarySoft, color: C.primary }}
                    >
                      {label}
                    </button>
                  )
                })}
              </div>
            </Field>
            <Field
              label="الوقت" required error={errors.time}
              hint={!values.date
                ? 'اختاري التاريخ الأول'
                : day.loading ? 'بنشوف المواعيد الفاضية...'
                : day.error ? 'معرفناش نجيب مواعيد اليوم — الحجز هيتراجع وقت الحفظ'
                : open.length > 0
                  ? `${emptyCount} ساعة فاضية${sharedCount > 0 ? ` و${sharedCount} فيها حجز ولسه فيها مكان` : ''} — العيادة من ٩ ص لـ ٩ م`
                  : 'مفيش معاد فاضي لسه مجاش في اليوم ده'}
            >
              <div role="group" aria-label="الوقت" className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                {slots.map(({ slot, full, started, booked, packed }) => {
                  const on = values.time === slot
                  return (
                    <button
                      key={slot} type="button" aria-pressed={on}
                      disabled={!values.date || day.loading || (full && !on)}
                      onClick={() => set({ time: slot })}
                      className="rounded-xl border px-1 py-2 text-sm font-medium leading-tight transition-colors disabled:cursor-not-allowed"
                      style={on
                        ? { backgroundColor: full ? C.red : C.primary, borderColor: full ? C.red : C.primary, color: '#fff' }
                        : full
                          ? { backgroundColor: '#F3F4F6', borderColor: '#E5E7EB', color: '#6B7280' }
                          : booked > 0
                            ? { backgroundColor: '#FFFBEB', borderColor: '#FCD34D', color: '#92400E' }
                          : { borderColor: errors.time ? '#ef4444' : C.primarySoft, color: started ? '#6B7280' : C.text }}
                    >
                      {formatTime(slot)}
                      {(full || booked > 0 || started) && (
                        <span className="block text-[11px] font-normal">
                          {full ? packed ? 'كاملة' : 'مش مكفية'
                            : booked > 0 ? formBranch && !packed ? 'فيها حجز · فاضل مكان' : 'فيها حجز'
                            : 'بدأت'}
                        </span>
                      )}
                    </button>
                  )
                })}
              </div>
              {sharing.length > 0 && (
                <div className="mt-2">
                  <Note tone="warn">
                    ⚠️ الساعة دي فيها:{' '}
                    {sharing.map(r => `${r.client_name || 'بدون اسم'} (${r.service_name || 'خدمة'})`).join('، ')}
                  </Note>
                </div>
              )}
            </Field>
          </div>

          {warnings.length > 0 && (
            <Note tone="warn">
              {warnings.map(w => <span key={w} className="block">⚠️ {w}</span>)}
            </Note>
          )}
          {settings.error && (
            <Note tone="info">معرفناش نراجع أيام الإجازة دلوقتي — اتأكدي إن العيادة شغالة في اليوم ده.</Note>
          )}

          <Field label="ملاحظات">
            <Textarea
              value={values.notes} rows={2} maxLength={1000}
              onChange={e => set({ notes: e.target.value })}
              placeholder="أي حاجة مهمة عن الجلسة..."
            />
          </Field>

          <div className="flex gap-3 pt-1">
            <Button type="submit" loading={saving} className="flex-1">
              {target ? 'حفظ التعديل' : 'إضافة الحجز'}
            </Button>
            <Button type="button" variant="outline" className="flex-1" disabled={saving} onClick={() => { void guarded.close() }}>
              رجوع
            </Button>
          </div>
        </form>
      </Modal>
      {dialog}
      {guarded.dialog}
    </>
  )
}

const tones = {
  info: { backgroundColor: '#EFF6FF', color: '#1E40AF' },
  warn: { backgroundColor: '#FFF7ED', color: '#9A3412' },
  stop: { backgroundColor: '#FEE2E2', color: '#991B1B' },
}

function Note({ tone, children }: { tone: keyof typeof tones; children: ReactNode }) {
  return <div className="text-xs rounded-xl px-3 py-2.5 leading-relaxed" style={tones[tone]}>{children}</div>
}
