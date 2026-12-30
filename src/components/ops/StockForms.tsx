import { useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import toast from 'react-hot-toast'
import { getMovements, MOVEMENT_KIND, moveStock, saveItem } from '../../services/inventory'
import { useAuth } from '../../context/AuthContext'
import { messageFor, useLoader } from '../../hooks/useLoader'
import DataTable from '../ui/DataTable'
import { ErrorState, LoadingBlock } from '../ui/Feedback'
import { Field, Input, Textarea } from '../ui/Form'
import { asBranch } from '../../utils/branches'
import { formatDateShort, formatTime, toDate, toNumber } from '../../utils/formatters'
import { parseAmount, roundMoney } from '../../utils/validators'
import { BranchPicker, Check, FormActions } from './Bits'
import { amountRule, count, nameRule, numberRule } from './rules'
import { C } from '../../theme'
import type { Branch, InventoryItem, StockMovement } from '../../types'

interface ItemValues {
  name: string; unit: string; branch: Branch; quantity: string; min_quantity: string
  unit_cost: string; expires_at: string; supplier: string; notes: string
}

export function ItemForm({ item, branch: initial, onClose, onSaved }: {
  item: InventoryItem | null; branch: Branch; onClose: () => void; onSaved: () => void
}) {
  const { userProfile } = useAuth()
  const [saving, setSaving] = useState(false)
  const { register, handleSubmit, control, setValue, formState: { errors } } = useForm<ItemValues>({
    defaultValues: {
      name: item?.name ?? '', unit: item?.unit ?? 'قطعة', branch: item ? asBranch(item.branch) : initial,
      quantity: '', min_quantity: item ? String(toNumber(item.min_quantity)) : '',
      unit_cost: item && toNumber(item.unit_cost) > 0 ? String(item.unit_cost) : '',
      expires_at: item?.expires_at ?? '', supplier: item?.supplier ?? '', notes: item?.notes ?? '',
    },
  })
  const branch = useWatch({ control, name: 'branch' })

  async function submit(v: ItemValues) {
    setSaving(true)
    try {
      await saveItem(item?.id ?? null, v, userProfile)
      toast.success(item ? 'تم حفظ التعديل' : 'تم إضافة الصنف')
      onSaved()
    } catch (err) {
      toast.error(messageFor(err))
      setSaving(false)
    }
  }

  return (
    <form onSubmit={handleSubmit(submit)} className="space-y-4" noValidate>
      <Field label="اسم الصنف" required error={errors.name?.message}>
        <Input {...register('name', { validate: nameRule('اكتبي اسم الصنف') })} invalid={!!errors.name} placeholder="مثال: جل ليزر" />
      </Field>
      <Field label="الفرع" required>
        <BranchPicker value={branch} onChange={b => setValue('branch', b)} />
      </Field>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field label="وحدة القياس" required error={errors.unit?.message}>
          <Input {...register('unit', { validate: v => !!v.trim() || 'اكتبي وحدة القياس' })} invalid={!!errors.unit} placeholder="قطعة، علبة، لتر" />
        </Field>
        {!item && (
          <Field label="الكمية الموجودة دلوقتي" error={errors.quantity?.message}>
            <Input {...register('quantity', { validate: numberRule('الكمية', { optional: true }) })} invalid={!!errors.quantity} inputMode="decimal" dir="ltr" placeholder="0" />
          </Field>
        )}
        <Field label="نبّهيني لما توصل لـ" error={errors.min_quantity?.message}>
          <Input {...register('min_quantity', { validate: numberRule('الحد الأدنى', { optional: true }) })} invalid={!!errors.min_quantity} inputMode="decimal" dir="ltr" placeholder="0" />
        </Field>
        <Field label="تكلفة الوحدة (جنيه)" error={errors.unit_cost?.message}>
          <Input {...register('unit_cost', { validate: numberRule('تكلفة الوحدة', { optional: true }) })} invalid={!!errors.unit_cost} inputMode="decimal" dir="ltr" placeholder="0" />
        </Field>
        <Field label="تاريخ انتهاء الصلاحية" hint="أقرب تاريخ من الموجود على الرف">
          <Input {...register('expires_at')} type="date" />
        </Field>
        <Field label="المورّد"><Input {...register('supplier')} /></Field>
      </div>
      <Field label="ملاحظات"><Textarea {...register('notes')} rows={2} /></Field>
      <FormActions saving={saving} onClose={onClose} />
    </form>
  )
}

interface MoveValues { amount: string; reason: string; asExpense: boolean; cost: string }

export function MoveForm({ item, kind, canExpense, onClose, onSaved }: {
  item: InventoryItem; kind: StockMovement['kind']; canExpense: boolean; onClose: () => void; onSaved: () => void
}) {
  const { userProfile } = useAuth()
  const [saving, setSaving] = useState(false)
  const { register, handleSubmit, control, setValue, formState: { errors, dirtyFields } } = useForm<MoveValues>({
    defaultValues: { amount: '', reason: '', asExpense: false, cost: '' },
  })
  const asExpense = useWatch({ control, name: 'asExpense' })
  const have = toNumber(item.quantity)

  /** Offers quantity × unit cost until she types a figure of her own. */
  function suggestCost(raw: string) {
    const n = parseAmount(raw)
    if (dirtyFields.cost || !n.ok || toNumber(item.unit_cost) <= 0) return
    setValue('cost', String(roundMoney(n.value * toNumber(item.unit_cost))))
  }

  async function submit(v: MoveValues) {
    setSaving(true)
    try {
      const warning = await moveStock({
        itemId: item.id, kind, amount: v.amount, reason: v.reason,
        expense: kind === 'in' && canExpense && v.asExpense ? { amount: v.cost } : null, actor: userProfile,
      })
      if (warning) toast.error(warning, { duration: 7000 })
      else toast.success('تم تسجيل الحركة')
      onSaved()
    } catch (err) {
      toast.error(messageFor(err), { duration: 6000 })
      setSaving(false)
    }
  }

  const label = { in: 'الكمية اللي دخلت', out: 'الكمية اللي اتسحبت', adjust: 'الكمية الفعلية بعد العد' }[kind]
  return (
    <form onSubmit={handleSubmit(submit)} className="space-y-4" noValidate>
      <p className="text-sm text-gray-600">الموجود دلوقتي: <strong>{count(have)} {item.unit}</strong></p>
      <Field label={`${label} (${item.unit})`} required error={errors.amount?.message}>
        <Input
          {...register('amount', {
            onChange: e => suggestCost(e.target.value),
            validate: v => {
              if (kind === 'adjust') return numberRule('الكمية')(v)
              const own = amountRule('الكمية')(v)
              if (own !== true || kind === 'in') return own
              const n = parseAmount(v)
              return !n.ok || n.value <= have || `الموجود ${count(have)} ${item.unit} بس`
            },
          })}
          invalid={!!errors.amount} inputMode="decimal" dir="ltr" autoFocus
        />
      </Field>
      <Field label={kind === 'adjust' ? 'سبب التصحيح' : 'ملاحظة'} required={kind === 'adjust'} error={errors.reason?.message}>
        <Input
          {...register('reason', { validate: v => kind !== 'adjust' || v.trim().length >= 3 || 'اكتبي سبب تصحيح الكمية' })}
          invalid={!!errors.reason} placeholder={kind === 'out' ? 'مثال: جلسات النهاردة' : ''}
        />
      </Field>
      {kind === 'in' && canExpense && (
        <>
          <Check {...register('asExpense')} label="سجّليها في المصاريف" hint="بتنزل في حسابات فرع الصنف تحت بند مستلزمات" />
          {asExpense && (
            <Field label="اتدفع كام؟ (جنيه)" required error={errors.cost?.message}>
              <Input {...register('cost', { validate: amountRule('المبلغ') })} invalid={!!errors.cost} inputMode="decimal" dir="ltr" />
            </Field>
          )}
        </>
      )}
      <FormActions saving={saving} onClose={onClose} label="تسجيل" />
    </form>
  )
}

function when(m: StockMovement): string {
  const at = toDate(m.created_at)
  const day = formatDateShort(m.date)
  return at ? `${day} ${formatTime(`${at.getHours()}:${String(at.getMinutes()).padStart(2, '0')}`)}` : day
}

export function MovementHistory({ item }: { item: InventoryItem }) {
  const { data, loading, error, reload } = useLoader(() => getMovements(item.id), [item.id])
  if (loading) return <LoadingBlock />
  if (error) return <ErrorState message={error} onRetry={reload} />
  if (!data?.length) return <p className="text-sm text-gray-500 text-center py-8">مفيش حركات متسجلة على الصنف ده</p>
  return (
    <DataTable
      rows={data} getRowId={m => m.id} rowsPerPageOptions={[5, 10, 25]} minWidth={440}
      columns={[
        { id: 'when', label: 'إمتى', width: 120, render: m => <span className="text-xs text-gray-500">{when(m)}</span> },
        {
          id: 'what', label: 'الحركة',
          render: m => (
            <>
              <strong style={{ color: C.text }}>{MOVEMENT_KIND[m.kind] ?? m.kind}</strong>
              {m.reason && <p className="text-gray-600 wrap-break-word">{m.reason}</p>}
              {m.created_by_name && <p className="text-xs text-gray-500">{m.created_by_name}</p>}
            </>
          ),
        },
        {
          id: 'delta', label: 'الكمية', width: 100,
          render: m => (
            <span className="font-bold whitespace-nowrap" style={{ color: m.delta < 0 ? C.red : C.green }}>
              <bdi>{m.delta > 0 ? '+' : ''}{count(m.delta)}</bdi> {item.unit}
            </span>
          ),
        },
        { id: 'after', label: 'بقى', width: 70, render: m => count(m.quantity_after) },
      ]}
    />
  )
}
