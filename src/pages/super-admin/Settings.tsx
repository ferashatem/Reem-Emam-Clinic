import { useRef, useState, type FormEvent, type ReactNode } from 'react'
import toast from 'react-hot-toast'
import { getClinicSettings } from '../../services/firestore'
import { getPublicSettings } from '../../services/settings'
import {
  MAX_PARTNERS, bookingsOnNewDaysOff, clinicInfoErrors, partnersError, readClinicInfo, readPartners,
  saveBookingSettings, saveClinicInfo, savePartners,
} from '../../services/clinicSettings'
import type { ClinicInfo, Partners } from '../../services/clinicSettings'
import { useAuth } from '../../context/AuthContext'
import { messageFor, useLoader } from '../../hooks/useLoader'
import { useConfirm } from '../../components/ui/ConfirmDialog'
import PageHeader from '../../components/ui/PageHeader'
import { ErrorState, LoadingBlock } from '../../components/ui/Feedback'
import { Button, Field, Input } from '../../components/ui/Form'
import { BRANCHES, BRANCH_INFO } from '../../utils/branches'
import { WEEKDAYS } from '../../utils/closedDays'
import { formatDateAr, formatDateShort, todayISO } from '../../utils/formatters'
import { isISODate } from '../../utils/validators'
import { C } from '../../theme'
import type { PublicSettings } from '../../types'

export default function Settings() {
  const { data, loading, error, reload } = useLoader(async () => {
    const [clinic, booking] = await Promise.all([getClinicSettings(), getPublicSettings()])
    return { info: readClinicInfo(clinic), partners: readPartners(clinic), booking }
  })

  return (
    <div dir="rtl" className="max-w-3xl">
      <PageHeader title="الإعدادات" subtitle="كل قسم بيتحفظ لوحده" />
      {error ? <ErrorState message={error} onRetry={reload} />
        : loading || !data ? <LoadingBlock />
          : (
            <div className="space-y-6">
              <ClinicSection initial={data.info} />
              <PartnersSection initial={data.partners} />
              <BookingSection initial={data.booking} />
            </div>
          )}
    </div>
  )
}

/**
 * One section's draft against what was last saved. `save` runs once at a time
 * and moves the saved copy only when the write went through.
 */
function useSection<T>(initial: T) {
  const [saved, setSaved] = useState(initial)
  const [draft, setDraft] = useState(initial)
  const [saving, setSaving] = useState(false)
  const busy = useRef(false)

  async function save(write: (draft: T) => Promise<boolean | void>) {
    if (busy.current) return
    busy.current = true
    setSaving(true)
    try {
      // `false` means she looked at the warning and backed out.
      if (await write(draft) === false) return
      setSaved(draft)
      toast.success('اتحفظ ✅')
    } catch (err) {
      toast.error(messageFor(err))
    } finally {
      busy.current = false
      setSaving(false)
    }
  }

  return {
    saved, draft, setDraft, saving, save,
    dirty: JSON.stringify(saved) !== JSON.stringify(draft),
    undo: () => setDraft(saved),
  }
}

function Section({ title, hint, dirty, saving, blocked, onSave, onUndo, children }: {
  title: string
  hint?: string
  dirty: boolean
  saving: boolean
  blocked?: boolean
  onSave: () => void
  onUndo: () => void
  children: ReactNode
}) {
  function submit(e: FormEvent) {
    e.preventDefault()
    if (dirty && !blocked) onSave()
  }
  return (
    <form onSubmit={submit} noValidate className="bg-white rounded-2xl border p-5 sm:p-6" style={{ borderColor: C.primarySoft }}>
      <h2 className="font-bold" style={{ color: C.primary }}>{title}</h2>
      {hint && <p className="text-xs text-gray-500 mt-1">{hint}</p>}
      <fieldset disabled={saving} className="mt-5 space-y-5">{children}</fieldset>
      <div className="flex flex-wrap items-center gap-3 mt-6">
        <Button type="submit" loading={saving} disabled={!dirty || blocked}>حفظ</Button>
        {dirty && !saving && (
          <>
            <Button type="button" variant="ghost" onClick={onUndo}>تراجع</Button>
            <span className="text-xs" style={{ color: '#92400E' }}>في تعديلات لسه متحفظتش</span>
          </>
        )}
      </div>
    </form>
  )
}

function ClinicSection({ initial }: { initial: ClinicInfo }) {
  const { userProfile } = useAuth()
  const s = useSection(initial)
  const errors = s.dirty ? clinicInfoErrors(s.draft) : {}
  const field = (key: keyof ClinicInfo) => ({
    value: s.draft[key],
    invalid: !!errors[key],
    onChange: (e: { target: { value: string } }) => s.setDraft(d => ({ ...d, [key]: e.target.value })),
  })
  return (
    <Section
      title="بيانات العيادة" hint="بتظهر في رسايل الواتساب — مش بتغيّر الكلام المكتوب على الموقع"
      dirty={s.dirty} saving={s.saving} blocked={Object.keys(errors).length > 0} onUndo={s.undo}
      onSave={() => s.save(d => saveClinicInfo(d, userProfile))}
    >
      <Field label="اسم العيادة" required error={errors.name}>
        <Input {...field('name')} maxLength={80} placeholder="ريم غلو هاوس" />
      </Field>
      <Field label="التليفون" error={errors.phone}>
        <Input {...field('phone')} dir="ltr" inputMode="tel" maxLength={25} placeholder="01012345678" />
      </Field>
      <Field label="العنوان" error={errors.address}>
        <Input {...field('address')} maxLength={200} />
      </Field>
      <Field label="لينك تقييم جوجل" error={errors.review_link} hint="بيتبعت في رسالة طلب التقييم — جرّبيه قبل ما تحفظيه">
        <Input {...field('review_link')} dir="ltr" inputMode="url" maxLength={300} placeholder="https://g.page/r/..." />
      </Field>
    </Section>
  )
}

function PartnersSection({ initial }: { initial: Partners }) {
  const { userProfile } = useAuth()
  const s = useSection(initial)
  const problems = Object.fromEntries(BRANCHES.map(b => [b, partnersError(s.draft[b])]))
  return (
    <Section
      title="الشركاء" hint="صافي ربح كل فرع بيتقسم بالتساوي على الأسماء دي في «الحسابات». الشهور المتقفلة مش بتتغير."
      dirty={s.dirty} saving={s.saving} blocked={BRANCHES.some(b => problems[b])} onUndo={s.undo}
      onSave={() => s.save(d => savePartners(d, userProfile))}
    >
      {BRANCHES.map(branch => {
        const names = s.draft[branch]
        const change = (next: string[]) => s.setDraft(d => ({ ...d, [branch]: next }))
        return (
          <Field
            key={branch}
            label={`${BRANCH_INFO[branch].icon} ${BRANCH_INFO[branch].name}`}
            error={s.dirty ? problems[branch] ?? undefined : undefined}
          >
            <div className="space-y-2">
              {names.map((name, i) => (
                <div key={i} className="flex gap-2">
                  <Input
                    value={name} maxLength={60} aria-label={`الشريكة ${i + 1}`}
                    onChange={e => change(names.map((n, j) => (j === i ? e.target.value : n)))}
                  />
                  <Button
                    type="button" size="sm" variant="outline" disabled={names.length === 1}
                    onClick={() => change(names.filter((_, j) => j !== i))}
                  >
                    شيل
                  </Button>
                </div>
              ))}
              {names.length < MAX_PARTNERS && (
                <Button type="button" size="sm" variant="ghost" onClick={() => change([...names, ''])}>+ شريكة</Button>
              )}
            </div>
          </Field>
        )
      })}
    </Section>
  )
}

function BookingSection({ initial }: { initial: PublicSettings }) {
  const { userProfile } = useAuth()
  const { confirm, dialog } = useConfirm()
  const s = useSection(initial)
  const [date, setDate] = useState('')
  const [dateError, setDateError] = useState('')

  const upcoming = s.draft.closed_dates.filter(d => d >= todayISO())
  const allWeek = s.draft.closed_weekdays.length === 7

  function addDate() {
    if (!isISODate(date)) return setDateError('اختاري تاريخ صحيح')
    if (date < todayISO()) return setDateError('التاريخ ده فات')
    if (s.draft.closed_dates.includes(date)) return setDateError('اليوم ده متسجل إجازة بالفعل')
    s.setDraft(d => ({ ...d, closed_dates: [...d.closed_dates, date].sort() }))
    setDate('')
    setDateError('')
  }

  function toggleDay(day: number) {
    s.setDraft(d => ({
      ...d,
      closed_weekdays: d.closed_weekdays.includes(day)
        ? d.closed_weekdays.filter(n => n !== day)
        : [...d.closed_weekdays, day].sort(),
    }))
  }

  /** Closing a day doesn't move the patients already booked in it — she has to know. */
  async function write(draft: PublicSettings) {
    const hit = await bookingsOnNewDaysOff(s.saved, draft)
    if (hit.length > 0) {
      const perDay = new Map<string, number>()
      for (const r of hit) perDay.set(r.date, (perDay.get(r.date) ?? 0) + 1)
      const lines = [...perDay].sort(([a], [b]) => a.localeCompare(b))
      const ok = await confirm({
        title: `في ${hit.length} حجز في الأيام دي`,
        message: (
          <>
            <ul className="list-disc pr-5 mb-3">
              {lines.slice(0, 8).map(([d, n]) => <li key={d}>{formatDateAr(d)}: {n} حجز</li>)}
              {lines.length > 8 && <li>و{lines.length - 8} يوم كمان</li>}
            </ul>
            الحجوزات دي هتفضل زي ما هي — لازم تكلميهم وتغيّري معادهم من «الحجوزات».
          </>
        ),
        confirmLabel: 'اقفلي الأيام برضه',
        danger: true,
      })
      if (!ok) return false
    }
    await saveBookingSettings(draft, userProfile)
  }

  return (
    <>
      <Section
        title="الحجز وأيام الإجازة" hint="الإجازات بتقفل الحجز من الموقع — الاستقبال بيشوف تحذير وبيقدر يحجز"
        dirty={s.dirty} saving={s.saving} blocked={allWeek} onUndo={s.undo}
        onSave={() => s.save(write)}
      >
        <label className="flex items-center gap-3 text-sm font-medium cursor-pointer" style={{ color: C.text }}>
          <input
            type="checkbox" className="w-5 h-5 accent-[#8B3A52]"
            checked={s.draft.booking_enabled}
            onChange={e => s.setDraft(d => ({ ...d, booking_enabled: e.target.checked }))}
          />
          الحجز من الموقع شغال
        </label>

        <Field
          label="إجازة كل أسبوع"
          error={allWeek ? 'مينفعش الأسبوع كله إجازة — وقّفي الحجز من الموقع بدل كده' : undefined}
        >
          <div className="flex flex-wrap gap-2">
            {[6, 0, 1, 2, 3, 4, 5].map(day => {
              const off = s.draft.closed_weekdays.includes(day)
              return (
                <button
                  key={day} type="button" aria-pressed={off} onClick={() => toggleDay(day)}
                  className="px-4 py-2 rounded-xl text-sm border"
                  style={off
                    ? { backgroundColor: C.primary, borderColor: C.primary, color: '#fff' }
                    : { borderColor: C.primarySoft, color: C.text }}
                >
                  {WEEKDAYS[day]}
                </button>
              )
            })}
          </div>
        </Field>

        <Field label="إجازة في تاريخ محدد" error={dateError}>
          <div className="flex gap-2">
            <Input
              type="date" min={todayISO()} value={date} invalid={!!dateError}
              onChange={e => { setDate(e.target.value); setDateError('') }}
            />
            <Button type="button" variant="outline" className="shrink-0" onClick={addDate}>إضافة</Button>
          </div>
          {upcoming.length === 0
            ? <p className="text-xs text-gray-400 mt-3">مفيش إجازات جاية متسجلة</p>
            : (
              <ul className="flex flex-wrap gap-2 mt-3">
                {upcoming.map(d => (
                  <li key={d} className="flex items-center gap-2 rounded-full border pr-3 pl-1.5 py-1 text-xs" style={{ borderColor: C.primarySoft }}>
                    {formatDateShort(d)}
                    <button
                      type="button" aria-label={`شيل إجازة ${formatDateShort(d)}`}
                      className="w-6 h-6 rounded-full hover:bg-gray-100 text-gray-500"
                      onClick={() => s.setDraft(x => ({ ...x, closed_dates: x.closed_dates.filter(v => v !== d) }))}
                    >
                      ✕
                    </button>
                  </li>
                ))}
              </ul>
            )}
        </Field>
      </Section>
      {dialog}
    </>
  )
}
