import { useMemo, useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import toast from 'react-hot-toast'
import { getAdmins } from '../../services/firestore'
import {
  createTeamMember, DeletedMemberError, deleteTeamMember, hasRealEmail, MIN_PASSWORD,
  restoreTeamMember, sendTeamPasswordReset, setTeamMemberActive, updateTeamMember,
} from '../../services/auth'
import { useAuth } from '../../context/AuthContext'
import { useLoader, messageFor } from '../../hooks/useLoader'
import { useConfirm } from '../../components/ui/ConfirmDialog'
import Modal from '../../components/ui/Modal'
import PageHeader from '../../components/ui/PageHeader'
import EmptyState from '../../components/ui/EmptyState'
import { ErrorState } from '../../components/ui/Feedback'
import DataTable, { type Column } from '../../components/ui/DataTable'
import RowMenu, { type RowAction } from '../../components/ui/RowMenu'
import Avatar from '@mui/material/Avatar'
import Chip from '@mui/material/Chip'
import Stack from '@mui/material/Stack'
import EditRounded from '@mui/icons-material/EditRounded'
import BlockRounded from '@mui/icons-material/BlockRounded'
import CheckCircleOutlineRounded from '@mui/icons-material/CheckCircleOutlineRounded'
import DeleteOutlineRounded from '@mui/icons-material/DeleteOutlineRounded'
import LockResetRounded from '@mui/icons-material/LockResetRounded'
import { Field, Input, Select, Button } from '../../components/ui/Form'
import { validateEgyptianPhone } from '../../utils/validators'
import { C } from '../../theme'
import { PERMISSIONS, fullPermissions } from '../../utils/permissions'
import type { Permission, Role, TeamMember } from '../../types'

interface MemberForm {
  name: string
  email: string
  password: string
  phone: string
  working_hours: string
  role: Role
  permissions: Record<Permission, boolean>
}

const roles: { value: Role; label: string; description: string; color: string }[] = [
  {
    value: 'super_admin',
    label: 'مدير عام',
    description: 'كل حاجة — بما فيها الخدمات وحسابات الفريق وإعدادات العيادة',
    color: '#7C3AED',
  },
  {
    value: 'admin',
    label: 'شريكة',
    description: 'شغل العيادة كله: ملفات العميلات، الدفع والحسابات والجرد، التقارير، الأجهزة والمخزون، وسجل العمليات. مش هتعدّل الخدمات ولا الفريق ولا الإعدادات',
    color: '#8B3A52',
  },
  {
    value: 'staff',
    label: 'استقبال',
    description: 'شغل المكتب اليومي، وإنت اللي بتحدد تحت مسموح لها تعمل إيه. مش هتشوف الحسابات ولا المصاريف ولا تقارير الجلسات',
    color: '#2563EB',
  },
]

const GROUPS = [...new Set(PERMISSIONS.map(p => p.group))]

/** How many of the desk's permissions this account has. */
const allowedCount = (m: TeamMember) => Object.values(fullPermissions(m.permissions)).filter(Boolean).length

const roleOf = (value?: string) => roles.find(r => r.value === value) ?? roles[1]

export default function Admins() {
  const { userProfile } = useAuth()
  const { confirm, dialog } = useConfirm()
  const { data, loading, error, reload } = useLoader(() => getAdmins(), [])
  const team = data ?? []

  const [modalOpen, setModalOpen] = useState(false)
  const [editTarget, setEditTarget] = useState<TeamMember | null>(null)
  const [saving, setSaving] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)

  const { register, handleSubmit, reset, control, setValue, formState: { errors } } = useForm<MemberForm>()

  // Describes the role currently picked in the form — not the one being edited
  const selectedRole = roleOf(useWatch({ control, name: 'role' }))

  const setAllPermissions = (on: boolean) => PERMISSIONS.forEach(p => setValue(`permissions.${p.key}`, on, { shouldDirty: true }))

  /** Locking yourself out is the one mistake this page must not allow. */
  const isSelf = (m: TeamMember) => m.uid === userProfile?.uid || m.id === userProfile?.uid

  function openCreate() {
    setEditTarget(null)
    reset({ name: '', email: '', password: '', phone: '', working_hours: '', role: 'staff', permissions: fullPermissions() })
    setModalOpen(true)
  }

  function openEdit(m: TeamMember) {
    setEditTarget(m)
    reset({
      name: m.name ?? '',
      email: m.email ?? '',
      password: '',
      phone: m.phone ?? '',
      working_hours: m.working_hours ?? '',
      role: m.role ?? 'admin',
      permissions: fullPermissions(m.permissions),
    })
    setModalOpen(true)
  }

  /** Older accounts were created with a bare username; newer ones use a real email. */
  const loginIdOf = (m: TeamMember) => m.email || m.username || '—'

  async function onSubmit(values: MemberForm) {
    setSaving(true)
    try {
      if (editTarget) {
        await updateTeamMember(editTarget.id, values, userProfile)
        toast.success('تم حفظ التعديل')
      } else {
        await createTeamMember(values, userProfile)
        toast.success('تم إنشاء الحساب ✅ الدخول بالإيميل والباسورد')
      }
      setModalOpen(false)
      reload()
    } catch (err: unknown) {
      if (err instanceof DeletedMemberError) await offerRestore(err.member, values)
      else toast.error(messageFor(err), { duration: 6000 })
    } finally {
      setSaving(false)
    }
  }

  /** Her email is taken by her own deleted account, so that is the one to reopen. */
  async function offerRestore(m: TeamMember, values: MemberForm) {
    const ok = await confirm({
      title: 'الحساب ده كان موجود',
      message: `الإيميل ده كان لحساب «${m.name}» واتمسح. نرجّعه بالبيانات اللي كتبتيها؟ الدخول هيبقى بالباسورد القديم — ولو منسي ابعتي لينك إعادة تعيين.`,
      confirmLabel: 'رجّعي الحساب',
    })
    if (!ok) return
    try {
      await restoreTeamMember(m.id, values, userProfile)
      toast.success('الحساب رجع')
      setModalOpen(false)
      reload()
    } catch (err) {
      toast.error(messageFor(err))
    }
  }

  async function handlePasswordReset(m: TeamMember) {
    const ok = await confirm({
      title: 'إعادة تعيين كلمة السر',
      message: `هيتبعت لينك على ${m.email} تختار منه «${m.name}» كلمة سر جديدة. القديمة هتفضل شغالة لحد ما تغيّرها.`,
      confirmLabel: 'ابعتي اللينك',
    })
    if (!ok) return
    setBusyId(m.id)
    try {
      await sendTeamPasswordReset(m)
      toast.success('اللينك اتبعت — خليها تبص في الـ Spam كمان')
    } catch (err) {
      toast.error(messageFor(err))
    } finally {
      setBusyId(null)
    }
  }

  async function handleToggleActive(m: TeamMember) {
    if (isSelf(m)) {
      toast.error('مينفعش تعطّلي حسابك انتي')
      return
    }
    if (m.is_active) {
      const ok = await confirm({
        title: 'تعطيل الحساب',
        message: `«${m.name}» مش هتقدر تدخل السيستم لحد ما تفعّلي الحساب تاني.`,
        confirmLabel: 'تعطيل', danger: true,
      })
      if (!ok) return
    }
    setBusyId(m.id)
    try {
      await setTeamMemberActive(m.id, !m.is_active, userProfile)
      toast.success(m.is_active ? 'تم تعطيل الحساب' : 'تم تفعيل الحساب')
      reload()
    } catch (err) {
      toast.error(messageFor(err))
    } finally {
      setBusyId(null)
    }
  }

  async function handleDelete(m: TeamMember) {
    if (isSelf(m)) {
      toast.error('مينفعش تمسحي حسابك انتي')
      return
    }
    const ok = await confirm({
      title: 'مسح الحساب',
      message: `هتمسحي حساب ${m.name}؟ مش هيقدر يدخل تاني، بس شغله المسجّل هيفضل زي ما هو.`,
      confirmLabel: 'مسح',
      danger: true,
    })
    if (!ok) return
    setBusyId(m.id)
    try {
      await deleteTeamMember(m.id, userProfile)
      toast.success('تم المسح')
      reload()
    } catch (err) {
      toast.error(messageFor(err))
    } finally {
      setBusyId(null)
    }
  }

  const addButton = <Button className="w-full sm:w-auto" onClick={openCreate}>+ إضافة حساب</Button>

  const columns = useMemo<Column<TeamMember>[]>(() => [
    {
      id: 'name',
      label: 'الاسم',
      sortValue: m => m.name ?? '',
      render: m => {
        const role = roleOf(m.role)
        return (
          <Stack direction="row" spacing={1.25} sx={{ alignItems: 'center' }}>
            <Avatar sx={{ width: 36, height: 36, bgcolor: `${role.color}18`, color: role.color, fontWeight: 700, fontSize: '0.9rem' }}>
              {(m.name ?? '؟').trim().charAt(0)}
            </Avatar>
            <div className="min-w-0">
              <p className="font-semibold" style={{ color: C.text }}>
                {m.name}
                {isSelf(m) && <span className="text-xs text-gray-400 me-2">(انتي)</span>}
              </p>
              <p className="text-xs text-gray-400" dir="ltr">{loginIdOf(m)}</p>
            </div>
          </Stack>
        )
      },
    },
    {
      id: 'role',
      label: 'الصلاحية',
      sortValue: m => roleOf(m.role).label,
      width: 150,
      render: m => {
        const role = roleOf(m.role)
        return (
          <div>
            <Chip
              size="small"
              label={role.label}
              sx={{ bgcolor: `${role.color}15`, color: role.color }}
            />
            {role.value === 'staff' && (
              <button
                type="button" onClick={() => openEdit(m)}
                className="block mt-1 text-xs font-semibold underline whitespace-nowrap" style={{ color: C.primary }}
              >
                {allowedCount(m)} من {PERMISSIONS.length} صلاحية
              </button>
            )}
          </div>
        )
      },
    },
    {
      id: 'contact',
      label: 'التليفون',
      hideBelow: 'md',
      width: 150,
      render: m => <span className="text-gray-500 text-xs" dir="ltr">{m.phone || '—'}</span>,
    },
    {
      id: 'hours',
      label: 'مواعيد العمل',
      hideBelow: 'lg',
      render: m => <span className="text-gray-500 text-xs">{m.working_hours || '—'}</span>,
    },
    {
      id: 'state',
      label: 'الحالة',
      sortValue: m => (m.is_active ? 0 : 1),
      width: 110,
      render: m => (
        <Chip
          size="small"
          variant="outlined"
          color={m.is_active ? 'success' : 'default'}
          label={m.is_active ? 'نشط' : 'معطّل'}
        />
      ),
    },
    {
      id: 'actions',
      label: '',
      align: 'left',
      width: 60,
      render: m => {
        const self = isSelf(m)
        const actions: RowAction[] = [
          { label: m.role === 'staff' ? 'تعديل والصلاحيات' : 'تعديل', icon: <EditRounded fontSize="small" />, onClick: () => openEdit(m) },
          {
            label: 'إعادة تعيين كلمة السر',
            icon: <LockResetRounded fontSize="small" />,
            onClick: () => handlePasswordReset(m),
            // A username account has no mailbox for the link to go to.
            hidden: !hasRealEmail(m),
          },
          {
            label: m.is_active ? 'تعطيل الحساب' : 'تفعيل الحساب',
            icon: m.is_active
              ? <BlockRounded fontSize="small" />
              : <CheckCircleOutlineRounded fontSize="small" />,
            onClick: () => handleToggleActive(m),
            // Locking yourself out is the one mistake nobody can undo from here
            disabled: self,
          },
          {
            label: 'مسح الحساب',
            icon: <DeleteOutlineRounded fontSize="small" />,
            onClick: () => handleDelete(m),
            disabled: self,
            danger: true,
          },
        ]
        return <RowMenu actions={actions} disabled={busyId === m.id} />
      },
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [busyId, userProfile])

  return (
    <div>
      <PageHeader title="الفريق" subtitle={`${team.length} حساب`} action={addButton} />

      {error ? (
        <ErrorState message={error} onRetry={reload} />
      ) : (
        <div>
        <DataTable
          columns={columns}
          rows={team}
          getRowId={m => m.id}
          loading={loading}
          rowSx={m => (m.is_active ? undefined : { opacity: 0.62 })}
          empty={
            <EmptyState
              icon="👩‍💼"
              title="مفيش حسابات لسه"
              description="ضيفي أول حساب للفريق"
              action={addButton}
            />
          }
        />
        </div>
      )}

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editTarget ? 'تعديل حساب' : 'إضافة حساب جديد'}
      >
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
          <Field label="الصلاحية" required>
            {editTarget && isSelf(editTarget) ? <Input value={selectedRole.label} disabled /> : (
              <Select {...register('role', { required: true })}>
                {roles.map(r => <option key={r.value} value={r.value}>{r.label}</option>)}
              </Select>
            )}
            <div
              className="mt-2 rounded-xl px-3 py-2.5 text-xs leading-relaxed"
              style={{ backgroundColor: `${selectedRole.color}12`, color: selectedRole.color }}
            >
              <strong>{selectedRole.label}</strong> — {selectedRole.description}
            </div>
            {editTarget && isSelf(editTarget) && (
              <p className="text-xs text-gray-500 mt-1.5">مينفعش تغيّري صلاحيتك انتي — لازم مدير عام تاني يعملها.</p>
            )}
          </Field>

          {selectedRole.value === 'staff' && (
            <fieldset className="rounded-2xl border p-4" style={{ borderColor: C.primarySoft }}>
              <legend className="px-2 text-sm font-bold" style={{ color: C.primary }}>مسموح لها تعمل إيه؟</legend>
              <div className="flex flex-wrap gap-2 mb-3">
                <Button type="button" size="sm" variant="outline" onClick={() => setAllPermissions(true)}>علّم على الكل</Button>
                <Button type="button" size="sm" variant="outline" onClick={() => setAllPermissions(false)}>شيل الكل</Button>
              </div>
              {GROUPS.map(group => (
                <div key={group} className="mb-3 last:mb-0">
                  <p className="text-xs font-semibold text-gray-500 mb-1">{group}</p>
                  {PERMISSIONS.filter(p => p.group === group).map(p => (
                    <label key={p.key} className="flex items-start gap-3 py-2 cursor-pointer">
                      <input
                        type="checkbox" {...register(`permissions.${p.key}`)}
                        className="mt-0.5 w-5 h-5 shrink-0 accent-[#8B3A52]"
                      />
                      <span className="min-w-0">
                        <span className="block text-sm font-medium" style={{ color: C.text }}>{p.label}</span>
                        <span className="block text-xs text-gray-500">{p.hint}</span>
                      </span>
                    </label>
                  ))}
                </div>
              ))}
              <p className="text-xs text-gray-500 mt-3">
                الاسترداد، ومسح الدفعات، وتعديل جلسة اتقفلت للشركاء والمدير العام بس.
              </p>
            </fieldset>
          )}

          <Field label="الاسم" required error={errors.name?.message}>
            <Input {...register('name', { validate: v => v.trim().length >= 2 || 'اكتبي الاسم' })} invalid={!!errors.name} placeholder="مثال: د. ريم" />
          </Field>

          {editTarget ? (
            <Field label="الإيميل" hint="الإيميل مش بيتغيّر بعد الإنشاء">
              <Input value={loginIdOf(editTarget)} disabled dir="ltr" />
            </Field>
          ) : (
            <>
              <Field
                label="الإيميل"
                required
                error={errors.email && 'اكتبي إيميل صحيح'}
                hint="ده اللي هيدخل بيه من صفحة تسجيل الدخول"
              >
                <Input
                  {...register('email', {
                    required: true,
                    pattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
                  })}
                  invalid={!!errors.email}
                  type="email"
                  dir="ltr"
                  placeholder="reem@example.com"
                  autoComplete="off"
                />
              </Field>
              <Field label="الباسورد" required hint={`${MIN_PASSWORD} حروف وأرقام على الأقل`} error={errors.password?.message}>
                <Input
                  {...register('password', {
                    validate: v => v.length < MIN_PASSWORD ? `الباسورد لازم ${MIN_PASSWORD} حروف وأرقام على الأقل`
                      : v === v.trim() || 'الباسورد مينفعش يبدأ أو ينتهي بمسافة',
                  })}
                  invalid={!!errors.password}
                  type="text"
                  dir="ltr"
                  autoComplete="new-password"
                />
              </Field>
            </>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="رقم التليفون" error={errors.phone?.message}>
              <Input
                {...register('phone', { validate: v => !v?.trim() || validateEgyptianPhone(v) || 'رقم التليفون مش صحيح' })}
                invalid={!!errors.phone} dir="ltr" inputMode="tel" placeholder="01xxxxxxxxx" />
            </Field>
            <Field label="ساعات العمل">
              <Input {...register('working_hours')} placeholder="9 ص - 5 م" />
            </Field>
          </div>

          {!editTarget && (
            <div className="rounded-xl p-3 text-xs" style={{ backgroundColor: C.bg, color: C.primary }}>
              💡 الباسورد بيتكتب مرة واحدة بس — احفظيه وابعتيه لصاحب الحساب، مش هتقدري تشوفيه تاني.
            </div>
          )}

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
