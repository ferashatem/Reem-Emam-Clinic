import { useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import toast from 'react-hot-toast'
import { addDeviceLog, DEVICE_STATUS, getDeviceLogs, LOG_KIND, saveDevice, setDeviceCounter } from '../../services/devices'
import { useAuth } from '../../context/AuthContext'
import { messageFor, useLoader } from '../../hooks/useLoader'
import DataTable from '../ui/DataTable'
import { ErrorState, LoadingBlock } from '../ui/Feedback'
import { Field, Input, Select, Textarea } from '../ui/Form'
import { asBranch } from '../../utils/branches'
import { formatDateShort, formatMoney, todayISO, toNumber } from '../../utils/formatters'
import { parseNumber } from '../../utils/validators'
import { BranchPicker, Check, FormActions } from './Bits'
import { amountRule, count, nameRule, numberRule } from './rules'
import { C } from '../../theme'
import type { Branch, Device, DeviceLog, DeviceStatus } from '../../types'

interface FormProps { device: Device; onClose: () => void; onSaved: () => void }

const MAX_SHOTS = 1_000_000_000
const shots = (label: string) => numberRule(label, { max: MAX_SHOTS, integer: true, optional: true })

interface DeviceValues {
  name: string; model: string; serial: string; branch: Branch; status: DeviceStatus
  shots_count: string; lamp_started_at_shots: string; lamp_life_shots: string
  last_maintenance: string; next_maintenance: string; notes: string
}

export function DeviceForm({ device, onClose, onSaved }: Omit<FormProps, 'device'> & { device: Device | null }) {
  const { userProfile } = useAuth()
  const [saving, setSaving] = useState(false)
  const { register, handleSubmit, control, setValue, getValues, formState: { errors } } = useForm<DeviceValues>({
    defaultValues: {
      name: device?.name ?? '', model: device?.model ?? '', serial: device?.serial ?? '',
      branch: asBranch(device?.branch), status: device?.status ?? 'active',
      shots_count: '', lamp_started_at_shots: device ? String(toNumber(device.lamp_started_at_shots)) : '',
      lamp_life_shots: device && toNumber(device.lamp_life_shots) > 0 ? String(device.lamp_life_shots) : '',
      last_maintenance: device?.last_maintenance ?? '', next_maintenance: device?.next_maintenance ?? '',
      notes: device?.notes ?? '',
    },
  })
  const branch = useWatch({ control, name: 'branch' })

  async function submit(v: DeviceValues) {
    setSaving(true)
    try {
      await saveDevice(device?.id ?? null, v, userProfile)
      toast.success(device ? 'تم حفظ التعديل' : 'تم إضافة الجهاز')
      onSaved()
    } catch (err) {
      toast.error(messageFor(err))
      setSaving(false)
    }
  }

  return (
    <form onSubmit={handleSubmit(submit)} className="space-y-4" noValidate>
      <Field label="اسم الجهاز" required error={errors.name?.message}>
        <Input {...register('name', { validate: nameRule('اكتبي اسم الجهاز') })} invalid={!!errors.name} placeholder="مثال: كانديلا GentleMax" />
      </Field>
      <Field label="الفرع" required>
        <BranchPicker value={branch} onChange={b => setValue('branch', b)} />
      </Field>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field label="الموديل"><Input {...register('model')} /></Field>
        <Field label="الرقم التسلسلي"><Input {...register('serial')} dir="ltr" /></Field>
        <Field label="الحالة" required>
          <Select {...register('status')}>
            {Object.entries(DEVICE_STATUS).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
          </Select>
        </Field>
        {!device && (
          <Field label="عداد الضربات دلوقتي" error={errors.shots_count?.message} hint="الرقم اللي على شاشة الجهاز">
            <Input {...register('shots_count', { validate: shots('عداد الضربات') })} invalid={!!errors.shots_count} inputMode="numeric" dir="ltr" placeholder="0" />
          </Field>
        )}
        <Field label="العداد وقت تركيب اللمبة" error={errors.lamp_started_at_shots?.message} hint="بيتظبط لوحده لما تسجلي «تغيير لمبة»">
          <Input
            {...register('lamp_started_at_shots', {
              validate: v => {
                const own = shots('عداد تركيب اللمبة')(v)
                if (own !== true) return own
                const start = parseNumber(v || 0, { max: MAX_SHOTS })
                const now = device ? { ok: true as const, value: toNumber(device.shots_count) }
                  : parseNumber(getValues('shots_count') || 0, { max: MAX_SHOTS })
                return !start.ok || !now.ok || start.value <= now.value || 'أكبر من عداد الجهاز نفسه'
              },
            })}
            invalid={!!errors.lamp_started_at_shots} inputMode="numeric" dir="ltr" placeholder="0"
          />
        </Field>
        <Field label="عمر اللمبة (ضربة)" error={errors.lamp_life_shots?.message} hint="سيبيه فاضي لو مش عايزة تتابعيها">
          <Input {...register('lamp_life_shots', { validate: shots('عمر اللمبة') })} invalid={!!errors.lamp_life_shots} inputMode="numeric" dir="ltr" placeholder="مثال: 1000000" />
        </Field>
        <Field label="آخر صيانة" error={errors.last_maintenance?.message}>
          <Input
            {...register('last_maintenance', { validate: v => !v || v <= todayISO() || 'التاريخ لسه مجاش' })}
            invalid={!!errors.last_maintenance} type="date" max={todayISO()}
          />
        </Field>
        <Field label="الصيانة الجاية" error={errors.next_maintenance?.message}>
          <Input
            {...register('next_maintenance', {
              validate: v => !v || !getValues('last_maintenance') || v > getValues('last_maintenance') || 'لازم تكون بعد آخر صيانة',
            })}
            invalid={!!errors.next_maintenance} type="date"
          />
        </Field>
      </div>
      <Field label="ملاحظات"><Textarea {...register('notes')} rows={2} /></Field>
      <FormActions saving={saving} onClose={onClose} />
    </form>
  )
}

export function CounterForm({ device, onClose, onSaved }: FormProps) {
  const { userProfile } = useAuth()
  const [saving, setSaving] = useState(false)
  const { register, handleSubmit, formState: { errors } } = useForm<{ reading: string }>()

  async function submit({ reading }: { reading: string }) {
    setSaving(true)
    try {
      await setDeviceCounter(device.id, reading, userProfile)
      toast.success('تم تحديث العداد')
      onSaved()
    } catch (err) {
      toast.error(messageFor(err))
      setSaving(false)
    }
  }

  return (
    <form onSubmit={handleSubmit(submit)} className="space-y-4" noValidate>
      <p className="text-sm text-gray-600">
        القراءة المسجلة: <strong>{count(toNumber(device.shots_count))}</strong> ضربة. كروت الليزر بتزوّدها لوحدها —
        استخدمي ده بس لو الرقم على الجهاز أعلى.
      </p>
      <Field label="الرقم اللي على شاشة الجهاز" required error={errors.reading?.message} hint="العداد بيزيد بس، مينفعش يقل">
        <Input
          {...register('reading', {
            validate: numberRule('القراءة', { min: toNumber(device.shots_count) + 1, max: MAX_SHOTS, integer: true }),
          })}
          invalid={!!errors.reading} inputMode="numeric" dir="ltr" autoFocus
        />
      </Field>
      <FormActions saving={saving} onClose={onClose} />
    </form>
  )
}

interface LogValues {
  kind: DeviceLog['kind']; date: string; description: string; cost: string
  next_maintenance: string; changeStatus: boolean; asExpense: boolean
}

export function DeviceLogForm({ device, onClose, onSaved }: FormProps) {
  const { userProfile } = useAuth()
  const [saving, setSaving] = useState(false)
  const { register, handleSubmit, control, getValues, formState: { errors } } = useForm<LogValues>({
    defaultValues: {
      kind: 'maintenance', date: todayISO(), description: '', cost: '',
      next_maintenance: '', changeStatus: true, asExpense: false,
    },
  })
  const [kind, asExpense] = useWatch({ control, name: ['kind', 'asExpense'] })
  const statusLabel = kind === 'fault' && device.status === 'active' ? 'وقّفي الجهاز وحطيه في الصيانة'
    : (kind === 'maintenance' || kind === 'lamp_change') && device.status === 'maintenance' ? 'رجّعي الجهاز للشغل' : null

  async function submit(v: LogValues) {
    setSaving(true)
    try {
      const warning = await addDeviceLog({
        deviceId: device.id, kind: v.kind, date: v.date, description: v.description, cost: v.cost,
        nextMaintenance: v.next_maintenance, changeStatus: !!statusLabel && v.changeStatus,
        asExpense: v.asExpense, actor: userProfile,
      })
      if (warning) toast.error(warning, { duration: 7000 })
      else toast.success('تم التسجيل')
      onSaved()
    } catch (err) {
      toast.error(messageFor(err), { duration: 6000 })
      setSaving(false)
    }
  }

  return (
    <form onSubmit={handleSubmit(submit)} className="space-y-4" noValidate>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field label="حصل إيه؟" required>
          <Select {...register('kind')}>
            {Object.entries(LOG_KIND).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
          </Select>
        </Field>
        <Field label="التاريخ" required error={errors.date?.message}>
          <Input
            {...register('date', { validate: v => !v ? 'اختاري التاريخ' : v <= todayISO() || 'التاريخ لسه مجاش' })}
            invalid={!!errors.date} type="date" max={todayISO()}
          />
        </Field>
      </div>
      {kind === 'lamp_change' && (
        <p className="text-xs rounded-xl px-3 py-2" style={{ backgroundColor: C.bg, color: C.primary }}>
          عمر اللمبة هيبدأ من الأول من قراءة العداد الحالية ({count(toNumber(device.shots_count))}). لو الجهاز بيقول رقم أعلى، حدّثي العداد الأول.
        </p>
      )}
      <Field label="الوصف" required error={errors.description?.message}>
        <Textarea
          {...register('description', { validate: v => v.trim().length >= 3 || 'اكتبي وصف للي حصل' })}
          invalid={!!errors.description} rows={2}
        />
      </Field>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field label="التكلفة (جنيه)" required={asExpense} error={errors.cost?.message}>
          <Input
            {...register('cost', {
              validate: (v, all) => all.asExpense ? amountRule('التكلفة')(v) : numberRule('التكلفة', { optional: true })(v),
            })}
            invalid={!!errors.cost} inputMode="decimal" dir="ltr" placeholder="0"
          />
        </Field>
        {kind === 'maintenance' && (
          <Field label="الصيانة الجاية" error={errors.next_maintenance?.message} hint="عشان نفكّرك قبلها بأسبوعين">
            <Input
              {...register('next_maintenance', {
                validate: v => !v || v > getValues('date') || 'لازم تكون بعد تاريخ الصيانة دي',
              })}
              invalid={!!errors.next_maintenance} type="date"
            />
          </Field>
        )}
      </div>
      <Check {...register('asExpense', { deps: 'cost' })} label="سجّليها في المصاريف" hint="بتنزل في حسابات فرع الجهاز تحت بند صيانة" />
      {statusLabel && <Check {...register('changeStatus')} label={statusLabel} />}
      <FormActions saving={saving} onClose={onClose} label="تسجيل" />
    </form>
  )
}

export function DeviceHistory({ device }: { device: Device }) {
  const { data, loading, error, reload } = useLoader(() => getDeviceLogs(device.id), [device.id])
  if (loading) return <LoadingBlock />
  if (error) return <ErrorState message={error} onRetry={reload} />
  if (!data?.length) return <p className="text-sm text-gray-500 text-center py-8">مفيش حاجة متسجلة على الجهاز ده لسه</p>
  const spent = data.reduce((s, l) => s + toNumber(l.cost), 0)
  return (
    <div>
      <p className="text-sm text-gray-600 mb-4">إجمالي تكلفة الصيانة المسجلة: <strong>{formatMoney(spent)}</strong></p>
      <DataTable
        rows={data} getRowId={l => l.id} rowsPerPageOptions={[5, 10, 25]} minWidth={440}
        columns={[
          { id: 'date', label: 'التاريخ', width: 110, render: l => <span className="text-gray-500 whitespace-nowrap">{formatDateShort(l.date)}</span> },
          {
            id: 'what', label: 'اللي حصل',
            render: l => (
              <>
                <strong style={{ color: C.text }}>{LOG_KIND[l.kind] ?? l.kind}</strong>
                <p className="text-gray-600 wrap-break-word">{l.description}</p>
                {l.created_by_name && <p className="text-xs text-gray-500">{l.created_by_name}</p>}
              </>
            ),
          },
          { id: 'shots', label: 'العداد', width: 90, render: l => count(toNumber(l.shots_at)) },
          { id: 'cost', label: 'التكلفة', width: 90, render: l => (toNumber(l.cost) > 0 ? formatMoney(l.cost) : '—') },
        ]}
      />
    </div>
  )
}
