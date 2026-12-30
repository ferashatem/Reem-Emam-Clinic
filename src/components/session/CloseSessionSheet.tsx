import { useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { getAdmins, getServices } from '../../services/firestore'
import { getTreatmentsByClient } from '../../services/clinical'
import { getClientPackages } from '../../services/packages'
import {
  closeSession, createPayment, refundReservation, reopenSession,
} from '../../services/payments'
import type { ReceiptSource } from '../../services/receipts'
import { useAuth } from '../../context/AuthContext'
import { messageFor, useLoader } from '../../hooks/useLoader'
import { useBookingDesk } from '../desk/bookingDesk'
import { useConfirm } from '../ui/ConfirmDialog'
import Modal from '../ui/Modal'
import { LoadingBlock } from '../ui/Feedback'
import { Button, Field, Input, Select, Textarea } from '../ui/Form'
import { ChoiceCard, MethodPicker, MoneyInput, Notice, PICK_METHOD, Summary } from '../money/fields'
import { ReceiptPanel } from '../money/Receipt'
import { stageOf } from '../money/ledger'
import { asBranch, branchOfReservation } from '../../utils/branches'
import { addDaysISO } from '../../utils/deskQueues'
import { formatDateShort, formatMoney, formatTime, toNumber, todayISO } from '../../utils/formatters'
import { coversService, packageBlocker, sessionsLeft } from '../../utils/packages'
import { dueOf, isPriced, priceOf } from '../../utils/pricing'
import { fixedPrice } from '../../utils/services'
import { normalizeDigits, parseAmount, parseNumber, roundMoney } from '../../utils/validators'
import { C } from '../../theme'
import type { ClientPackage, PaymentMethod, Reservation, Service, TeamMember } from '../../types'

interface Props {
  reservation: Reservation | null
  /** Where the listed session price comes from. */
  service?: Service | null
  onClose: () => void
  onSaved: () => void
}

interface Saved {
  message: string
  /** Left out when there is nothing to print. */
  receipt?: ReceiptSource
  /** Set when a session was just closed: the moment to book her next one. */
  next?: { date?: string }
}

/** Runs one save: locks the sheet, then shows the receipt or the refusal. */
type Save = (work: () => Promise<Saved>) => Promise<void>

interface PanelProps {
  r: Reservation
  save: Save
  saving: boolean
  /** Asks before going on. The sheet stays put until it's answered. */
  ask: ReturnType<typeof useConfirm>['confirm']
  onBack: () => void
}

/**
 * Everything that happens to a booking's money, on one screen: closing it off a
 * package or at a price, taking what's left, and — for a partner — putting a
 * mistake right.
 */
export default function CloseSessionSheet({ reservation, ...props }: Props) {
  // Keyed so each patient opens on her own numbers rather than the last one's.
  return reservation ? <div dir="rtl"><Sheet key={reservation.id} r={reservation} {...props} /></div> : null
}

function titleFor(r: Reservation) {
  const who = r.client_name || 'العميلة'
  if (stageOf(r, null) === 'early') return `عربون — ${who}`
  return r.status === 'completed' && isPriced(r) ? `حساب الجلسة — ${who}` : `إنهاء جلسة — ${who}`
}

function Sheet({ r, service, onClose, onSaved }: Omit<Props, 'reservation'> & { r: Reservation }) {
  const { role, can } = useAuth()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<{ message: string; receipt: ReceiptSource; next?: Saved['next'] } | null>(null)
  const openBooking = useBookingDesk()

  const isPartner = role === 'admin' || role === 'super_admin'
  const stage = stageOf(r, role)

  async function save(work: () => Promise<Saved>) {
    setError(null)
    setSaving(true)
    try {
      const { message, receipt, next } = await work()
      if (receipt) return setSaved({ message, receipt, next })
      toast.success(message)
      onSaved()
    } catch (err) {
      setError(messageFor(err))
    } finally {
      setSaving(false)
    }
  }

  // Escape reaches this sheet too while the question above it is open.
  const { confirm, dialog } = useConfirm()
  const asking = useRef(false)
  const ask: PanelProps['ask'] = async options => {
    asking.current = true
    const ok = await confirm(options)
    setTimeout(() => { asking.current = false })
    return ok
  }

  /** Once something is saved, any way out must refresh the screen behind. */
  function close() {
    if (saving || asking.current) return
    if (saved) onSaved()
    else onClose()
  }

  function bookNext() {
    onSaved()
    openBooking({
      prefill: { clientId: r.client_id, serviceId: r.service_id, date: saved?.next?.date },
      branch: branchOfReservation(r),
    })
  }

  const panel: PanelProps = { r, save, saving, ask, onBack: close }

  return (
    <>
    <Modal open onClose={close} title={titleFor(r)} width="max-w-lg">
      {saved ? (
        <ReceiptPanel source={saved.receipt} message={saved.message} onDone={close}
          extra={saved.next && can('booking') && (
            <Button type="button" className="w-full" onClick={bookNext}>
              📅 احجزي الجلسة الجاية{saved.next.date ? ` — ${formatDateShort(saved.next.date)}` : ''}
            </Button>
          )}
        />
      ) : (
        <div className="space-y-5">
          <p className="text-xs text-gray-500 rounded-xl p-3" style={{ backgroundColor: C.bg }}>
            {r.service_name || 'خدمة'} · {formatDateShort(r.date)} · {formatTime(r.time)}
          </p>

          {error && <Notice tone="error">{error}</Notice>}

          {stage === 'unconfirmed' && (
            <Notice tone="warn">
              ده لسه طلب من الموقع ومالوش ملف عميلة — أكدي الحجز الأول، وبعدها تقدري تقفلي الجلسة وتسجلي الدفع.
            </Notice>
          )}
          {stage === 'off' && (
            <Notice tone="warn">
              {r.status === 'cancelled' ? 'الحجز ده ملغي' : 'متسجل إنها محضرتش'} — مينفعش يتقفل أو يتحصّل عليه.
            </Notice>
          )}
          {stage === 'locked' && (
            <Notice tone="warn">الجلسة دي اتقفلت من غير سعر — الشريكة بس تقدر تحدد سعرها.</Notice>
          )}
          {stage === 'early' && (
            <>
              <Notice>معاد الجلسة لسه مجاش، فمينفعش تتقفل دلوقتي{can('collect') && ' — تقدري تاخدي عربون عليها'}.</Notice>
              {can('collect') && <CollectForm {...panel} listPrice={toNumber(service?.price)} />}
            </>
          )}
          {stage === 'open' && can('close') && <CloseForm {...panel} service={service} />}
          {stage === 'open' && !can('close') && (
            <>
              <Notice tone="warn">
                إنهاء الجلسة وتسجيل سعرها مش من صلاحياتك{can('collect') && ' — تقدري تاخدي عربون بس'}.
              </Notice>
              {can('collect') && <CollectForm {...panel} listPrice={toNumber(service?.price)} />}
            </>
          )}
          {stage === 'settled' && <Settled {...panel} isPartner={isPartner} onReceipt={setSaved} />}

          {/* A deposit has to be handed back before a package can cover the
              visit, or after a no-show — neither of which is "settled". */}
          {stage !== 'settled' && isPartner && toNumber(r.paid_amount) > 0 && (
            <Disclosure label="ترجيع العربون">{back => <RefundForm {...panel} onBack={back} />}</Disclosure>
          )}

          {(stage === 'unconfirmed' || stage === 'off' || stage === 'locked' ||
            (!can('collect') && (stage === 'early' || (stage === 'open' && !can('close'))))) && (
            <Button type="button" variant="outline" className="w-full" onClick={close}>رجوع</Button>
          )}
        </div>
      )}
    </Modal>
    {dialog}
    </>
  )
}

function Disclosure({ label, children }: { label: string; children: (back: () => void) => React.ReactNode }) {
  const [open, setOpen] = useState(false)
  return open
    ? <div className="border-t pt-5" style={{ borderColor: C.primarySoft }}>{children(() => setOpen(false))}</div>
    : <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(true)}>{label}</Button>
}

function Actions({ label, saving, disabled, danger, onSubmit, onBack }: {
  label: string
  saving: boolean
  disabled?: boolean
  danger?: boolean
  onSubmit: () => void
  onBack: () => void
}) {
  return (
    <div className="flex gap-3">
      <Button
        type="button" variant={danger ? 'danger' : 'primary'} className="flex-1"
        loading={saving} disabled={disabled} onClick={onSubmit}
      >
        {label}
      </Button>
      <Button type="button" variant="outline" className="flex-1" disabled={saving} onClick={onBack}>رجوع</Button>
    </div>
  )
}

const isBlank = (text: string) => text.trim() === '' || Number(normalizeDigits(text)) === 0

// ─── Who did the session ─────────────────────────────────────────────────────

/** The assistant closes sessions she didn't do, so hers opens on a doctor. */
function defaultPerformer(r: Reservation, team: TeamMember[], me: { uid: string; role: string } | null): string {
  const known = (uid?: string | null) => (uid && team.some(m => m.id === uid) ? uid : '')
  if (r.performed_by) return known(r.performed_by)
  if (me && me.role !== 'staff') return me.uid
  const doctors = team.filter(m => m.role === 'admin')
  return doctors.find(d => d.id === r.admin_id)?.id ?? doctors[0]?.id ?? ''
}

function usePerformer(r: Reservation) {
  const { userProfile } = useAuth()
  const team = useLoader(async () => (await getAdmins()).filter(m => m.is_active), [])
  const [picked, setPicked] = useState<string | null>(null)
  // With no list to choose from, whoever is closing it is the only name there is.
  const members: { id: string; name: string }[] = team.data ?? (userProfile ? [userProfile] : [])
  const id = picked ?? (team.data ? defaultPerformer(r, team.data, userProfile) : '')
  const member = members.find(m => m.id === id)
  return { ...team, members, id, setPicked, value: member ? { uid: member.id, name: member.name } : null }
}

function PerformerField({ performer: p, error }: { performer: ReturnType<typeof usePerformer>; error?: string }) {
  return (
    <Field label="مين عمل الجلسة" required error={error}>
      <Select
        value={p.id} invalid={!!error} disabled={p.loading} aria-label="مين عمل الجلسة"
        onChange={e => p.setPicked(e.target.value)}
      >
        <option value="">{p.loading ? 'جارٍ التحميل...' : 'اختاري'}</option>
        {p.members.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
      </Select>
      {p.error && (
        <button type="button" onClick={p.reload} className="text-xs text-red-600 underline mt-1.5">
          أسماء الفريق متحمّلتش — حاولي تاني
        </button>
      )}
    </Field>
  )
}

// ─── Closing ─────────────────────────────────────────────────────────────────

function CloseForm({ r, service, save, saving, ask, onBack }: PanelProps & { service?: Service | null }) {
  const { userProfile, can } = useAuth()
  const canCollect = can('collect')
  const performer = usePerformer(r)
  const isLaser = branchOfReservation(r) === 'laser'
  const cover = useLoader(async () => {
    const [packages, services, sheets] = await Promise.all([
      getClientPackages(r.client_id), getServices(),
      // Only a reminder hangs on these, so a failure must not stop the closing.
      isLaser ? getTreatmentsByClient(r.client_id).catch(() => null) : null,
    ])
    return { packages, services, sheets }
  }, [r.client_id])
  const sheet = cover.data?.sheets?.find(t => t.reservation_id === r.id)
  const sheetMissing = !!cover.data?.sheets && !sheet

  /** Null until she chooses: a package that covers the session is the default. */
  const [choice, setChoice] = useState<string | null>(null)
  /** She was told the packages didn't load and chose to charge anyway. */
  const [chargeAnyway, setChargeAnyway] = useState(false)
  const [totalText, setTotalText] = useState('')
  const [discountOpen, setDiscountOpen] = useState(false)
  const [discountText, setDiscountText] = useState('')
  const [reason, setReason] = useState('')
  const [amountText, setAmountText] = useState<string | null>(null)
  const [method, setMethod] = useState<PaymentMethod | null>(null)
  const [note, setNote] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})

  if (cover.loading) return <LoadingBlock label="بنراجع باكدجاتها..." />
  if (!cover.data && !chargeAnyway) {
    return (
      <div className="space-y-4">
        <Notice tone="error">
          باكدجات العميلة متحمّلتش ({cover.error}). ممكن تكون دافعة الجلسة دي مقدم — حاولي تاني قبل ما تحاسبيها.
        </Notice>
        <div className="flex flex-col sm:flex-row gap-3">
          <Button type="button" className="flex-1" onClick={cover.reload}>حاولي تاني</Button>
          <Button type="button" variant="outline" className="flex-1" onClick={() => setChargeAnyway(true)}>
            كملي بدفع عادي
          </Button>
        </div>
      </div>
    )
  }

  const services = cover.data?.services ?? []
  const alreadyPaid = toNumber(r.paid_amount)
  const mine = (cover.data?.packages ?? []).filter(p =>
    asBranch(p.branch) === branchOfReservation(r) && coversService(p, r.service_id, services))
  const usable = mine
    .filter(p => !packageBlocker(p, r.service_id, services, r.date))
    // The one that lapses first is spent first.
    .sort((a, b) => (a.expires_at ?? '9999').localeCompare(b.expires_at ?? '9999'))
  const lapsed = usable.length === 0
    ? mine.find(p => p.status !== 'cancelled' && sessionsLeft(p) > 0) : undefined

  // A deposit is money already taken for this visit; a package can't cover it too.
  const pkg: ClientPackage | null = alreadyPaid > 0 || choice === 'cash'
    ? null : usable.find(p => p.id === choice) ?? usable[0] ?? null

  // An old booking may carry a price agreed before sessions were closed here.
  const listed = isPriced(r) ? toNumber(r.price_at_booking)
    : service ? priceOf(service) : fixedPrice(services.find(s => s.id === r.service_id), services)
  const hasList = listed > 0

  const discountOn = hasList && discountOpen && !isBlank(discountText)
  const discountValue = discountOn ? parseNumber(discountText, { label: 'الخصم' }) : null
  const discount = discountValue?.ok ? discountValue.value : 0
  const typedTotal = parseNumber(totalText, { label: 'إجمالي الجلسة' })
  const total = hasList ? Math.max(0, roundMoney(listed - discount)) : typedTotal.ok ? typedTotal.value : 0
  const remaining = Math.max(0, roundMoney(total - alreadyPaid))
  // Without «تحصيل» it closes unpaid, and whoever takes money finds it in her list.
  const amount = !canCollect ? '' : amountText ?? (remaining > 0 ? String(remaining) : '')
  const amountValue = isBlank(amount) ? null : parseAmount(amount, 'المبلغ المدفوع')
  const paying = amountValue?.ok ? amountValue.value : 0
  const left = Math.max(0, roundMoney(remaining - paying))

  /** Any change to the price puts the amount back to "everything owed". */
  const repriced = (set: (v: string) => void) => (v: string) => { set(v); setAmountText(null); setErrors({}) }

  async function submit() {
    const next: Record<string, string> = {}
    if (!performer.value) next.performer = 'اختاري مين عمل الجلسة'
    if (!pkg) {
      if (!hasList && !typedTotal.ok) next.total = typedTotal.error
      if (discountValue && !discountValue.ok) next.discount = discountValue.error
      else if (discount > listed) next.discount = `الخصم أكبر من سعر الجلسة (${formatMoney(listed)})`
      if (discount > 0 && !reason.trim()) next.reason = 'اكتبي سبب الخصم'
      if (alreadyPaid > total && !next.total && !next.discount) {
        next.form = `اتدفع ${formatMoney(alreadyPaid)} وده أكبر من الإجمالي — لازم الفرق يترجّع الأول`
      }
      if (amountValue && !amountValue.ok) next.amount = amountValue.error
      else if (paying > remaining) next.amount = `المبلغ أكبر من المطلوب (${formatMoney(remaining)})`
      if (paying > 0 && !method) next.method = PICK_METHOD
    }
    setErrors(next)
    if (Object.keys(next).length > 0) return
    if (sheetMissing && !await ask({
      title: 'شيت الليزر لسه ما اتسجلش',
      message: 'لو قفلتي من غيره، إعدادات الجلسة مش هتبقى في ملفها وعداد الجهاز مش هيتحرك. تقدري تسجليه بعدين من «يوم العيادة».',
      confirmLabel: 'اقفلي من غير شيت',
    })) return

    // The sheet says when she's due back; a date already gone by helps nobody.
    const due = sheet?.next_session_days ? addDaysISO(r.date, sheet.next_session_days) : ''
    save(async () => {
      await closeSession({
        reservationId: r.id,
        total, discount, discountReason: reason,
        packageId: pkg?.id ?? null, services,
        payment: !pkg && paying > 0 && method ? { amount: paying, method, note } : null,
        performedBy: performer.value,
        actor: userProfile,
      })
      return {
        message: pkg
          ? `الجلسة اتحسبت من الباكدچ — فاضل ${sessionsLeft(pkg) - 1} جلسات`
          : paying > 0
            ? left > 0 ? `اتسجل ${formatMoney(paying)} — فاضل ${formatMoney(left)}` : 'الجلسة اتقفلت والمبلغ اتحصّل بالكامل'
            : left > 0 ? `الجلسة اتقفلت — المطلوب ${formatMoney(left)}` : 'الجلسة اتقفلت',
        receipt: { reservationId: r.id, show: !pkg && paying > 0 ? 'last' : 'statement' },
        next: { date: due > todayISO() ? due : undefined },
      }
    })
  }

  return (
    <div className="space-y-5">
      {sheetMissing && (
        <Notice tone="warn">شيت الليزر بتاع الجلسة دي لسه ما اتسجلش — الأحسن يتسجل قبل الإنهاء.</Notice>
      )}
      {!cover.data && <Notice tone="warn">بتحاسبيها من غير ما الباكدجات تتراجع.</Notice>}
      {usable.length > 0 && alreadyPaid > 0 && (
        <Notice tone="warn">
          عندها باكدچ «{usable[0].name}» بتغطي الجلسة دي، بس مدفوع على الحجز عربون {formatMoney(alreadyPaid)} —
          لازم الشريكة ترجّعه الأول لو هتتحسب من الباكدچ.
        </Notice>
      )}
      {lapsed && (
        <Notice tone="warn">
          عندها باكدچ «{lapsed.name}» فاضل فيها {sessionsLeft(lapsed)} جلسات، بس {packageBlocker(lapsed, r.service_id, services, r.date)}.
        </Notice>
      )}

      {usable.length > 0 && alreadyPaid === 0 && (
        <div className="space-y-2">
          {usable.map(p => (
            <ChoiceCard
              key={p.id} active={pkg?.id === p.id} disabled={saving}
              onClick={() => { setChoice(p.id); setErrors({}) }}
              title={`تتحسب من الباكدچ (فاضل ${sessionsLeft(p)} جلسات)`}
              hint={`${p.name}${p.expires_at ? ` · لحد ${formatDateShort(p.expires_at)}` : ''}${p.price > p.paid_amount ? ` · عليها ${formatMoney(roundMoney(p.price - p.paid_amount))}` : ''}`}
            />
          ))}
          <ChoiceCard
            active={!pkg} disabled={saving} title="دفع عادي" hint="الباكدچ مش هتتلمس"
            onClick={() => { setChoice('cash'); setErrors({}) }}
          />
        </div>
      )}

      <PerformerField performer={performer} error={errors.performer} />

      {pkg ? (
        <Summary rows={[
          { label: 'هتدفع دلوقتي', value: formatMoney(0), strong: true, color: C.green },
          { label: 'هيفضل في الباكدچ', value: `${sessionsLeft(pkg) - 1} جلسات` },
        ]} />
      ) : (
        <>
          {!hasList && (
            <Field
              label="إجمالي الجلسة (جنيه)" required error={errors.total}
              hint="الخدمة دي لسه مالهاش سعر — لو اتكتب في «الخدمات» هييجي جاهز المرة الجاية"
            >
              <MoneyInput
                autoFocus label="إجمالي الجلسة" value={totalText} invalid={!!errors.total}
                onChange={repriced(setTotalText)} className="text-2xl! font-bold py-4! text-center"
              />
            </Field>
          )}

          {hasList && !discountOpen && can('discount') && (
            <Button type="button" size="sm" variant="ghost" onClick={() => setDiscountOpen(true)}>+ خصم</Button>
          )}
          {hasList && discountOpen && (
            <div className="grid grid-cols-1 sm:grid-cols-[9rem_1fr] gap-3">
              <Field label="الخصم (جنيه)" error={errors.discount}>
                <MoneyInput label="الخصم" value={discountText} invalid={!!errors.discount} onChange={repriced(setDiscountText)} />
              </Field>
              <Field label="سبب الخصم" required={discountOn} error={errors.reason}>
                <Input
                  value={reason} maxLength={200} invalid={!!errors.reason} aria-label="سبب الخصم"
                  onChange={e => { setReason(e.target.value); setErrors({}) }}
                />
              </Field>
            </div>
          )}

          {canCollect ? <Field label="المبلغ المدفوع دلوقتي (جنيه)" error={errors.amount} hint="سيبيه فاضي لو هتدفع بعدين">
            <div className="flex gap-2">
              <MoneyInput
                label="المبلغ المدفوع دلوقتي" value={amount} invalid={!!errors.amount}
                onChange={v => { setAmountText(v); setErrors({}) }}
              />
              <Button
                type="button" variant="outline" className="shrink-0 whitespace-nowrap"
                onClick={() => { setAmountText(null); setErrors({}) }}
              >
                دفعت الكل
              </Button>
            </div>
          </Field> : <Notice>الجلسة هتتقفل من غير دفع، والمبلغ هيظهر في «تحصيل» للي بتحاسب.</Notice>}
          {paying > 0 && (
            <PaymentDetails {...{ method, note, setNote }} error={errors.method} setMethod={m => { setMethod(m); setErrors({}) }} />
          )}

          <Summary rows={[
            ...(hasList ? [{ label: 'سعر الجلسة', value: formatMoney(listed) }] : []),
            ...(discount > 0 ? [{ label: 'خصم', value: `−${formatMoney(discount)}`, color: '#B45309' }] : []),
            { label: 'الإجمالي', value: formatMoney(total), strong: true, color: C.primary },
            ...(alreadyPaid > 0 ? [{ label: 'اتدفع قبل كده', value: formatMoney(alreadyPaid) }] : []),
            { label: 'هتدفع دلوقتي', value: formatMoney(paying), color: C.green },
            { label: 'هيفضل عليها', value: formatMoney(left), color: left > 0 ? '#B45309' : C.green },
          ]} />
        </>
      )}

      {errors.form && <Notice tone="error">{errors.form}</Notice>}
      <Actions
        saving={saving} onSubmit={submit} onBack={onBack} disabled={performer.loading}
        label={pkg ? 'إنهاء الجلسة من الباكدچ' : amountValue ? 'إنهاء وتسجيل الدفع' : 'إنهاء من غير دفع'}
      />
    </div>
  )
}

function PaymentDetails({ method, setMethod, note, setNote, error }: {
  method: PaymentMethod | null
  error?: string
  setMethod: (m: PaymentMethod) => void
  note: string
  setNote: (v: string) => void
}) {
  return (
    <>
      <MethodPicker value={method} onChange={setMethod} error={error} />
      <Textarea
        value={note} onChange={e => setNote(e.target.value)} rows={2} maxLength={500}
        aria-label="ملاحظة على الدفعة" placeholder="ملاحظة على الدفعة (اختياري)"
      />
    </>
  )
}

// ─── Money on a booking that isn't being closed right now ────────────────────

/** The rest of a closed session, or a deposit on one that hasn't happened. */
function CollectForm({ r, save, saving, onBack, listPrice = 0 }: PanelProps & { listPrice?: number }) {
  const { userProfile } = useAuth()
  const due = isPriced(r) ? dueOf(r) : null
  const [amount, setAmount] = useState(due ? String(due) : '')
  const [method, setMethod] = useState<PaymentMethod | null>(null)
  const [note, setNote] = useState('')
  const [error, setError] = useState<string>()
  const [methodError, setMethodError] = useState<string>()

  const value = parseAmount(amount)
  const paying = value.ok ? value.value : 0

  function submit() {
    if (!value.ok) return setError(value.error)
    if (due !== null && value.value > due) return setError(`المبلغ أكبر من المتبقي (${formatMoney(due)})`)
    if (due === null && listPrice > 0 && roundMoney(toNumber(r.paid_amount) + value.value) > listPrice) {
      return setError(`العربون مينفعش يعدّي سعر الخدمة (${formatMoney(listPrice)})`)
    }
    if (!method) return setMethodError(PICK_METHOD)
    save(async () => ({
      receipt: {
        paymentId: await createPayment({
          reservation_id: r.id, amount: value.value, method, note, actor: userProfile,
        }),
      },
      message: `اتسجل ${formatMoney(value.value)}`,
    }))
  }

  return (
    <div className="space-y-5">
      <Field label={due === null ? 'العربون (جنيه)' : 'المبلغ (جنيه)'} required error={error}>
        <MoneyInput
          autoFocus label="المبلغ" value={amount} invalid={!!error}
          onChange={v => { setAmount(v); setError(undefined) }}
        />
      </Field>
      <PaymentDetails
        {...{ method, note, setNote }} error={methodError}
        setMethod={m => { setMethod(m); setMethodError(undefined) }}
      />
      <Summary rows={due === null
        ? [
          { label: 'اتدفع قبل كده', value: formatMoney(r.paid_amount) },
          { label: 'هتدفع دلوقتي', value: formatMoney(paying), strong: true, color: C.green },
        ]
        : [
          { label: 'هتدفع دلوقتي', value: formatMoney(paying), strong: true, color: C.green },
          { label: 'هيفضل عليها', value: formatMoney(Math.max(0, roundMoney(due - paying))) },
        ]}
      />
      <Actions label={due === null ? 'تسجيل العربون' : 'تسجيل الدفعة'} saving={saving} onSubmit={submit} onBack={onBack} />
    </div>
  )
}

type Correction = 'reprice' | 'refund' | 'reopen'

/** A closed session. The desk collects what's left; correcting it is a partner's call. */
function Settled({ isPartner, onReceipt, ...panel }: PanelProps & {
  isPartner: boolean
  onReceipt: (saved: { message: string; receipt: ReceiptSource }) => void
}) {
  const { r } = panel
  const { can } = useAuth()
  const [open, setOpen] = useState<Correction | null>(null)
  const due = dueOf(r)
  const paid = toNumber(r.paid_amount)
  const back = () => setOpen(null)

  return (
    <div className="space-y-5">
      <Summary rows={[
        ...(r.package_name ? [{ label: 'محسوبة من باكدچ', value: r.package_name }] : []),
        ...(toNumber(r.discount) > 0
          ? [{ label: `خصم${r.discount_reason ? ` (${r.discount_reason})` : ''}`, value: formatMoney(r.discount) }] : []),
        { label: 'الإجمالي', value: formatMoney(r.price_at_booking), strong: true, color: C.primary },
        { label: 'اتدفع', value: formatMoney(paid), color: C.green },
        { label: 'المتبقي', value: formatMoney(due), color: due > 0 ? '#B45309' : C.green },
        ...(r.performed_by_name ? [{ label: 'عملتها', value: r.performed_by_name }] : []),
      ]} />

      {open === 'reprice' ? <RepriceForm {...panel} onBack={back} />
        : open === 'refund' ? <RefundForm {...panel} onBack={back} />
        : open === 'reopen' ? <ReopenForm {...panel} onBack={back} />
        : (
          <>
            {due > 0
              ? can('collect') ? <CollectForm {...panel} /> : <Notice tone="warn">التحصيل مش من صلاحياتك.</Notice>
              : <Notice tone="ok">الجلسة دي خالصة — مفيش عليها فلوس.</Notice>}
            <div className="flex flex-wrap gap-2 border-t pt-4" style={{ borderColor: C.primarySoft }}>
              <Button
                type="button" size="sm" variant="outline"
                onClick={() => onReceipt({ message: '', receipt: { reservationId: r.id, show: paid > 0 ? 'last' : 'statement' } })}
              >
                🧾 إيصال
              </Button>
              {isPartner && (
                <>
                  {!r.package_id && (
                    <Button type="button" size="sm" variant="outline" onClick={() => setOpen('reprice')}>تعديل السعر</Button>
                  )}
                  {paid > 0 && (
                    <Button type="button" size="sm" variant="outline" onClick={() => setOpen('refund')}>استرداد</Button>
                  )}
                  <Button type="button" size="sm" variant="outline" onClick={() => setOpen('reopen')}>إعادة فتح</Button>
                </>
              )}
            </div>
            {(due === 0 || !can('collect')) && (
              <Button type="button" variant="outline" className="w-full" onClick={panel.onBack}>رجوع</Button>
            )}
          </>
        )}
    </div>
  )
}

// ─── Partners only ───────────────────────────────────────────────────────────

function RepriceForm({ r, save, saving, onBack }: PanelProps) {
  const { userProfile } = useAuth()
  const performer = usePerformer(r)
  const paid = toNumber(r.paid_amount)
  /** What it was before anything came off, so the discount stays explained. */
  const before = roundMoney(toNumber(r.price_at_booking) + toNumber(r.discount))
  const [text, setText] = useState(String(toNumber(r.price_at_booking)))
  const [reason, setReason] = useState(r.discount_reason ?? '')
  const [errors, setErrors] = useState<Record<string, string>>({})

  const value = parseNumber(text, { label: 'إجمالي الجلسة' })
  const discount = value.ok ? Math.max(0, roundMoney(before - value.value)) : 0

  function submit() {
    const next: Record<string, string> = {}
    if (!value.ok) next.total = value.error
    else if (value.value < paid) next.total = `اتدفع ${formatMoney(paid)} وده أكبر من الإجمالي — رجّعي الفرق الأول`
    if (discount > 0 && !reason.trim()) next.reason = 'اكتبي سبب الخصم'
    setErrors(next)
    if (!value.ok || Object.keys(next).length > 0) return
    save(async () => {
      await closeSession({
        reservationId: r.id, total: value.value, discount, discountReason: reason,
        performedBy: performer.value, actor: userProfile,
      })
      return { message: `الإجمالي بقى ${formatMoney(value.value)}` }
    })
  }

  return (
    <div className="space-y-5">
      <Field label="الإجمالي الجديد (جنيه)" required error={errors.total} hint={`قبل الخصم كان ${formatMoney(before)}`}>
        <MoneyInput autoFocus label="الإجمالي الجديد" value={text} invalid={!!errors.total} onChange={v => { setText(v); setErrors({}) }} />
      </Field>
      {discount > 0 && (
        <Field label={`سبب الخصم (${formatMoney(discount)})`} required error={errors.reason}>
          <Input
            value={reason} maxLength={200} invalid={!!errors.reason} aria-label="سبب الخصم"
            onChange={e => { setReason(e.target.value); setErrors({}) }}
          />
        </Field>
      )}
      <PerformerField performer={performer} />
      <Actions label="حفظ السعر" saving={saving} disabled={performer.loading} onSubmit={submit} onBack={onBack} />
    </div>
  )
}

function RefundForm({ r, save, saving, onBack }: PanelProps) {
  const { userProfile } = useAuth()
  const paid = toNumber(r.paid_amount)
  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState<PaymentMethod | null>(null)
  const [reason, setReason] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const value = parseAmount(amount, 'مبلغ الاسترداد')

  function submit() {
    const next: Record<string, string> = {}
    if (!value.ok) next.amount = value.error
    else if (value.value > paid) next.amount = `مينفعش ترجّعي أكتر من اللي اتدفع (${formatMoney(paid)})`
    if (reason.trim().length < 3) next.reason = 'اكتبي سبب الاسترداد'
    if (!method) next.method = PICK_METHOD
    setErrors(next)
    if (!value.ok || !method || Object.keys(next).length > 0) return
    save(async () => {
      await refundReservation({
        reservationId: r.id, amount: value.value, method, reason, actor: userProfile,
      })
      return {
        message: `اترجّع ${formatMoney(value.value)}`,
        receipt: { reservationId: r.id, show: 'last' },
      }
    })
  }

  return (
    <div className="space-y-5">
      <Notice tone="warn">
        الاسترداد مينفعش يتمسح بعد كده.
        {isPriced(r) && ' إجمالي الجلسة هينزل بنفس المبلغ، فمش هيظهر عليها كدين.'}
      </Notice>
      <Field label="المبلغ اللي هيرجع (جنيه)" required error={errors.amount} hint={`اتدفع ${formatMoney(paid)}`}>
        <MoneyInput autoFocus label="مبلغ الاسترداد" value={amount} invalid={!!errors.amount} onChange={v => { setAmount(v); setErrors({}) }} />
      </Field>
      <MethodPicker value={method} error={errors.method} onChange={m => { setMethod(m); setErrors({}) }} />
      <ReasonField label="سبب الاسترداد" value={reason} error={errors.reason} onChange={v => { setReason(v); setErrors({}) }} />
      <Actions danger label={value.ok ? `ترجيع ${formatMoney(value.value)}` : 'ترجيع'} saving={saving} onSubmit={submit} onBack={onBack} />
    </div>
  )
}

function ReopenForm({ r, save, saving, onBack }: PanelProps) {
  const { userProfile } = useAuth()
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string>()
  const paid = toNumber(r.paid_amount)

  function submit() {
    if (reason.trim().length < 3) return setError('اكتبي سبب إعادة فتح الجلسة')
    save(async () => {
      await reopenSession(r.id, reason, userProfile)
      return { message: 'الجلسة اتفتحت تاني' }
    })
  }

  return (
    <div className="space-y-5">
      <Notice tone="warn">
        السعر هيتشال والجلسة هترجع «مؤكدة».
        {r.package_id && ' والجلسة هترجع لرصيد الباكدچ.'}
        {paid > 0 && ` الـ ${formatMoney(paid)} المدفوعين هيفضلوا عليها كعربون.`}
      </Notice>
      <ReasonField label="السبب" value={reason} error={error} onChange={v => { setReason(v); setError(undefined) }} />
      <Actions danger label="إعادة فتح الجلسة" saving={saving} onSubmit={submit} onBack={onBack} />
    </div>
  )
}

function ReasonField({ label, value, error, onChange }: {
  label: string
  value: string
  error?: string
  onChange: (v: string) => void
}) {
  return (
    <Field label={label} required error={error}>
      <Textarea
        value={value} onChange={e => onChange(e.target.value)} rows={2} maxLength={200}
        invalid={!!error} aria-label={label}
      />
    </Field>
  )
}
