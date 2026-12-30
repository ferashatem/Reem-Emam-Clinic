import { useMemo, useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import toast from 'react-hot-toast'
import { getServices } from '../../services/firestore'
import {
  deleteService, isInUse, MIN_SESSION_MINUTES, ownPrice, saveService, serviceUsage,
  setServiceVisible, usageText,
} from '../../services/catalogue'
import type { ServiceUsage } from '../../services/catalogue'
import { useAuth } from '../../context/AuthContext'
import { amountRule, nameRule, numberRule } from '../../components/ops/rules'
import { useLoader, messageFor } from '../../hooks/useLoader'
import { useConfirm } from '../../components/ui/ConfirmDialog'
import Modal from '../../components/ui/Modal'
import PageHeader from '../../components/ui/PageHeader'
import EmptyState from '../../components/ui/EmptyState'
import { ErrorState } from '../../components/ui/Feedback'
import DataTable, { type Column } from '../../components/ui/DataTable'
import RowMenu, { type RowAction } from '../../components/ui/RowMenu'
import Chip from '@mui/material/Chip'
import EditRounded from '@mui/icons-material/EditRounded'
import AddRounded from '@mui/icons-material/AddRounded'
import VisibilityOffRounded from '@mui/icons-material/VisibilityOffRounded'
import VisibilityRounded from '@mui/icons-material/VisibilityRounded'
import DeleteOutlineRounded from '@mui/icons-material/DeleteOutlineRounded'
import { Field, Input, Textarea, Button } from '../../components/ui/Form'
import { formatMoney, toNumber } from '../../utils/formatters'
import { groupServices, sessionMinutes } from '../../utils/services'
import { BRANCHES, BRANCH_INFO, DEFAULT_BRANCH, branchOf } from '../../utils/branches'
import { BranchPill } from '../../components/ui/Pills'
import { MAX_SESSION_MINUTES, SLOT_MINUTES } from '../../utils/slots'
import { C } from '../../theme'
import type { Branch, Service } from '../../types'

interface ServiceForm {
  name: string
  description: string
  duration_minutes: string
  price: string
  /** Which line sells it. Only asked for on a main service — a type inherits. */
  branch: Branch
}

/** The lengths a session actually runs to. */
const durationChoices = [15, 20, 30, 45, 60, 90, 120]

/**
 * What one session of this service costs. It's what the closing sheet opens the
 * total on; a service with none set is priced by hand when its session ends.
 */
function priceOf(s: Service) {
  const price = toNumber(s.price)
  return price > 0
    ? { value: formatMoney(price), priced: true }
    : { value: '', priced: false }
}

/** How many clients share its hour — or how many hours a long one runs into. */
function perHour(minutes: number) {
  const hours = Math.ceil(minutes / SLOT_MINUTES)
  if (hours > 1) return hours === 2 ? 'مكان في ساعتين' : `مكان في ${hours} ساعات`
  return 'عميلتين في الساعة'
}

export default function Services() {
  const { data, loading, error, reload } = useLoader(() => getServices(), [])
  const services = data ?? []
  const groups = groupServices(services)
  const optionCount = services.length - groups.length
  const { confirm, dialog } = useConfirm()
  const { userProfile } = useAuth()
  const [busyId, setBusyId] = useState<string | null>(null)

  const [modalOpen, setModalOpen] = useState(false)
  const [editTarget, setEditTarget] = useState<Service | null>(null)
  /** Set when the doc being saved is a variant inside this service. */
  const [parent, setParent] = useState<Service | null>(null)
  const [saving, setSaving] = useState(false)
  const { register, handleSubmit, reset, setValue, control, formState: { errors } } = useForm<ServiceForm>()
  const [watchedDuration, watchedBranch] = useWatch({ control, name: ['duration_minutes', 'branch'] })

  const blank: ServiceForm = {
    name: '', description: '', duration_minutes: '', price: '', branch: DEFAULT_BRANCH,
  }

  function openCreate() {
    setEditTarget(null)
    setParent(null)
    reset(blank)
    setModalOpen(true)
  }

  /** Adds a device / area / tier inside an existing service. */
  function openAddOption(main: Service) {
    setEditTarget(null)
    setParent(main)
    // A type is in the same room as its service — it never picks a line.
    reset({ ...blank, branch: branchOf(main, services) })
    setModalOpen(true)
  }

  function openEdit(s: Service) {
    setEditTarget(s)
    setParent(s.parent_id ? services.find(x => x.id === s.parent_id) ?? null : null)
    reset({
      name: s.name ?? '',
      description: s.description ?? '',
      duration_minutes: toNumber(s.duration_minutes) > 0 ? String(s.duration_minutes) : '',
      price: toNumber(s.price) > 0 ? String(toNumber(s.price)) : '',
      branch: branchOf(s, services),
    })
    setModalOpen(true)
  }

  async function onSubmit(values: ServiceForm) {
    setSaving(true)
    try {
      await saveService(editTarget?.id ?? null, { ...values, parent_id: parent?.id ?? null }, userProfile)
      toast.success(`تم ${editTarget ? 'تعديل' : 'إضافة'} ${parent ? 'النوع' : 'الخدمة'}`)
      setModalOpen(false)
      reload()
    } catch (err) {
      toast.error(messageFor(err), { duration: 5000 })
    } finally {
      setSaving(false)
    }
  }

  async function handleToggleActive(s: Service, options: Service[]) {
    setBusyId(s.id)
    try {
      await setServiceVisible(s.id, !s.is_active, userProfile)
      toast.success(`تم ${s.is_active ? 'إخفاء' : 'تفعيل'} الخدمة${options.length ? ' وأنواعها' : ''}`)
      reload()
    } catch (err) {
      toast.error(messageFor(err))
    } finally {
      setBusyId(null)
    }
  }

  async function handleDelete(s: Service, options: Service[]) {
    setBusyId(s.id)
    try {
      const use: ServiceUsage = await serviceUsage(s.id)
      const used = isInUse(use)
      const ok = await confirm({
        title: used ? 'الخدمة دي لسه مستخدمة' : s.parent_id ? 'مسح النوع' : 'مسح الخدمة',
        message: (
          <>
            {used && (
              <p className="mb-2 font-semibold" style={{ color: C.red }}>
                «{s.name}» مستخدمة في: {usageText(use)}. لو مسحتيها مش هتظهر في أي حجز جديد.
              </p>
            )}
            <p>
              هتمسحي «{s.name}»{options.length > 0 && ` و${options.length} نوع جواها`}؟
              {' '}الحجوزات والباكدجات المسجلة هتفضل زي ما هي.
            </p>
          </>
        ),
        confirmLabel: used ? 'امسحيها برضه' : 'مسح',
        danger: true,
      })
      if (!ok) return
      await deleteService(s.id, use, userProfile)
      toast.success('تم المسح')
      reload()
    } catch (err) {
      toast.error(messageFor(err), { duration: 6000 })
    } finally {
      setBusyId(null)
    }
  }

  /**
   * The catalogue is two levels deep, so the table is too: each service is
   * followed by the types booked under it. Sorting is deliberately off — the
   * order *is* the structure, and a sorted column would scatter every type away
   * from its service.
   */
  const rows = useMemo(
    () => groups.flatMap(({ service, options }) => [
      { service, parent: null as Service | null },
      ...options.map(o => ({ service: o, parent: service })),
    ]),
    [groups]
  )

  const columns = useMemo<Column<{ service: Service; parent: Service | null }>[]>(() => [
    {
      id: 'name',
      label: 'الخدمة',
      render: ({ service: s, parent }) => (
        <div style={{ paddingInlineStart: parent ? 22 : 0 }}>
          <p className={parent ? 'text-sm' : 'font-semibold'} style={{ color: parent ? '#6B7280' : C.text }}>
            {parent && <span style={{ color: C.primarySoft }}>↳ </span>}
            {s.name}
          </p>
          {/* Its service can be on the page before. */}
          {parent && <p className="text-[11px] text-gray-400">تبع {parent.name}</p>}
          {!parent && <BranchPill branch={branchOf(s, services)} className="mt-1" />}
          {s.description && (
            <p className="text-xs text-gray-400 line-clamp-1">{s.description}</p>
          )}
        </div>
      ),
    },
    {
      id: 'duration',
      label: 'مدة الجلسة',
      width: 190,
      render: ({ service: s }) => (
        <span className="whitespace-nowrap">
          <span style={{ color: C.primary, fontWeight: 600 }}>{sessionMinutes(s, services)} دقيقة</span>
          <span className="text-xs text-gray-400"> · {perHour(sessionMinutes(s, services))}</span>
        </span>
      ),
    },
    {
      id: 'price',
      label: 'السعر',
      width: 170,
      hideBelow: 'md',
      render: ({ service: s, parent }) => {
        if (parent && ownPrice(s) === 0) return <span className="text-xs text-gray-400">سعر الخدمة</span>
        const price = priceOf(s)
        return price.priced
          ? (
            <span className="whitespace-nowrap" style={{ color: C.primary, fontWeight: 700 }}>
              {price.value}
            </span>
          )
          : <span className="text-xs text-gray-400">بيتحدد وقت إنهاء الجلسة</span>
      },
    },
    {
      id: 'state',
      label: 'الحالة',
      width: 110,
      render: ({ service: s }) => (
        <Chip
          size="small"
          variant="outlined"
          color={s.is_active ? 'success' : 'default'}
          label={s.is_active ? 'مفعّلة' : 'مخفية'}
        />
      ),
    },
    {
      id: 'actions',
      label: '',
      align: 'left',
      width: 60,
      render: ({ service: s, parent }) => {
        const options = parent ? [] : (groups.find(g => g.service.id === s.id)?.options ?? [])
        const actions: RowAction[] = [
          { label: 'تعديل', icon: <EditRounded fontSize="small" />, onClick: () => openEdit(s) },
          {
            label: 'إضافة نوع جوّاها',
            icon: <AddRounded fontSize="small" />,
            onClick: () => openAddOption(s),
            hidden: !!parent,
          },
          {
            label: s.is_active ? 'إخفاء' : 'تفعيل',
            icon: s.is_active
              ? <VisibilityOffRounded fontSize="small" />
              : <VisibilityRounded fontSize="small" />,
            onClick: () => handleToggleActive(s, options),
            hidden: !!parent,
          },
          {
            label: 'مسح',
            icon: <DeleteOutlineRounded fontSize="small" />,
            onClick: () => handleDelete(s, options),
            danger: true,
          },
        ]
        return <RowMenu actions={actions} disabled={busyId === s.id} />
      },
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [groups, services, busyId, userProfile])

  const addButton = <Button className="w-full sm:w-auto" onClick={openCreate}>+ إضافة خدمة</Button>

  return (
    <div>
      <PageHeader
        title="الخدمات"
        subtitle={`${groups.length} خدمة${optionCount ? ` · ${optionCount} نوع` : ''}`}
        action={addButton}
      />

      {error ? (
        <ErrorState message={error} onRetry={reload} />
      ) : (
        <DataTable
          columns={columns}
          rows={rows}
          getRowId={r => r.service.id}
          loading={loading}
          rowsPerPageOptions={[15, 30, 60]}
          rowSx={r => ({
            ...(r.service.is_active ? null : { opacity: 0.6 }),
            // A type belongs to the service above it, so it sits back from it
            ...(r.parent ? { backgroundColor: 'rgba(139,58,82,0.02)' } : null),
          })}
          empty={
            <EmptyState
              icon="✨"
              title="مفيش خدمات لسه"
              description="ضيفي أول خدمة عشان تظهر في الحجز وفي الموقع"
              action={addButton}
            />
          }
        />
      )}

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={
          parent
            ? (editTarget ? `تعديل نوع في «${parent.name}»` : `إضافة نوع في «${parent.name}»`)
            : (editTarget ? 'تعديل خدمة' : 'إضافة خدمة')
        }
      >
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
          {parent ? (
            <p className="text-xs rounded-xl px-3 py-2" style={{ backgroundColor: C.bg, color: C.primary }}>
              العميلة هتختار «{parent.name}» الأول، وبعدين تختار النوع ده.
              {' '}النوع بيتحجز في {BRANCH_INFO[branchOf(parent, services)].name} زي الخدمة اللي فوقه.
            </p>
          ) : (
            /* The line decides which room's hours this fills and which books
               its money lands in — so it's the first question, not a detail. */
            <Field label="بتتحجز فين؟" required>
              <div className="grid grid-cols-2 gap-2 p-1 rounded-xl" style={{ backgroundColor: C.bg }}>
                {BRANCHES.map(b => {
                  const info = BRANCH_INFO[b]
                  const active = watchedBranch === b
                  return (
                    <button
                      key={b}
                      type="button"
                      onClick={() => setValue('branch', b, { shouldDirty: true })}
                      className="py-2.5 rounded-lg text-sm font-medium transition-colors"
                      style={active
                        ? { backgroundColor: info.color, color: '#fff' }
                        : { color: C.text }}
                    >
                      {info.icon} {info.name}
                    </button>
                  )
                })}
              </div>
              {editTarget && (
                <p className="text-xs text-gray-400 mt-2">
                  نقل الخدمة لخط تاني بيأثر على الحجوزات الجديدة بس — القديمة بتفضل
                  في حسابات الخط اللي اتباعت فيه.
                </p>
              )}
            </Field>
          )}

          <Field label={parent ? 'اسم النوع' : 'اسم الخدمة'} required error={errors.name?.message}>
            <Input
              {...register('name', { validate: nameRule(parent ? 'اكتبي اسم النوع' : 'اكتبي اسم الخدمة') })}
              invalid={!!errors.name}
              placeholder={parent ? 'مثال: جهاز كانديلا' : 'مثال: ليزر'}
            />
          </Field>

          <Field label="الوصف">
            <Textarea {...register('description')} rows={2} placeholder="بيظهر للعملاء في الموقع" />
          </Field>

          {/* The price lives on the service, not on the types inside it. It's
              a default, not a commitment: the closing sheet opens on it and
              whoever closes the session can still change the figure. */}
          {(!parent || (editTarget && ownPrice(editTarget) > 0)) && (
            <Field
              label={parent ? 'سعر خاص بالنوع ده (جنيه)' : 'سعر الجلسة (جنيه)'}
              error={errors.price?.message}
              hint={parent
                ? 'امسحيه عشان النوع ياخد سعر الخدمة اللي فوقه'
                : 'بيظهر جاهز وقت إنهاء الجلسة — سيبيه فاضي لو السعر بيختلف كل مرة'}
            >
              <Input
                {...register('price', { validate: amountRule('السعر', true) })}
                invalid={!!errors.price}
                inputMode="decimal" dir="ltr"
                placeholder="مثال: 500"
              />
            </Field>
          )}

          <Field
            label="مدة الجلسة (دقيقة)"
            error={errors.duration_minutes?.message}
            hint={parent
              ? 'سيبيها فاضية عشان تاخد مدة الخدمة الرئيسية'
              : 'كل ساعة بتاخد عميلتين. الجلسة اللي أكتر من ساعة بتاخد مكان في كل ساعة بتعدّي عليها (أقصى حاجة ٣ ساعات)'}
          >
            <div className="space-y-2">
              <div className="flex flex-wrap gap-2">
                {durationChoices.map(m => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setValue('duration_minutes', String(m), { shouldValidate: true })}
                    className="px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors"
                    style={toNumber(watchedDuration) === m
                      ? { backgroundColor: C.primary, color: '#fff', borderColor: C.primary }
                      : { backgroundColor: '#fff', color: C.primary, borderColor: C.primarySoft }}
                  >
                    {m} دقيقة
                  </button>
                ))}
              </div>
              <Input
                {...register('duration_minutes', {
                  validate: numberRule('مدة الجلسة', {
                    min: MIN_SESSION_MINUTES, max: MAX_SESSION_MINUTES, integer: true, optional: true,
                  }),
                })}
                invalid={!!errors.duration_minutes}
                inputMode="numeric" dir="ltr"
                placeholder={parent ? `مدة الخدمة (${sessionMinutes(parent, services)} دقيقة)` : '60'}
              />
            </div>
          </Field>

          <div className="flex gap-3 pt-1">
            <Button type="submit" loading={saving} className="flex-1">حفظ</Button>
            <Button type="button" variant="outline" className="flex-1" onClick={() => setModalOpen(false)}>رجوع</Button>
          </div>
        </form>
      </Modal>

      {dialog}
    </div>
  )
}
