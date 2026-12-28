import { useState } from 'react'
import toast from 'react-hot-toast'
import { savePackageTemplate } from '../../services/packages'
import { useAuth } from '../../context/AuthContext'
import { messageFor } from '../../hooks/useLoader'
import Modal from '../ui/Modal'
import { Button, Field, Input, Select, Textarea } from '../ui/Form'
import { MoneyInput, Notice } from '../money/fields'
import { BRANCHES, BRANCH_INFO, DEFAULT_BRANCH, asBranch, servicesOfBranch } from '../../utils/branches'
import { groupServices } from '../../utils/services'
import { formatMoney } from '../../utils/formatters'
import { parseAmount, parseNumber, roundMoney } from '../../utils/validators'
import { C } from '../../theme'
import type { Branch, PackageTemplate, Service } from '../../types'

interface Props {
  /** `null` = a new offer. */
  template: PackageTemplate | null
  services: Service[]
  onClose: () => void
  onSaved: () => void
}

/** Adds or edits an offer. Packages already sold keep the terms they were sold on. */
export default function TemplateSheet({ template: t, services, onClose, onSaved }: Props) {
  const { userProfile } = useAuth()
  const [name, setName] = useState(t?.name ?? '')
  const [branch, setBranch] = useState<Branch>(t ? asBranch(t.branch) : DEFAULT_BRANCH)
  // A service deleted since would otherwise stay ticked with no box to untick.
  const [picked, setPicked] = useState<string[]>(
    () => (t?.service_ids ?? []).filter(id => services.some(s => s.id === id))
  )
  const [sessions, setSessions] = useState(t ? String(t.sessions) : '')
  const [price, setPrice] = useState(t ? String(t.price) : '')
  const [validity, setValidity] = useState(t?.validity_days ? String(t.validity_days) : '')
  const [description, setDescription] = useState(t?.description ?? '')
  const [active, setActive] = useState(t?.is_active ?? true)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)

  const groups = groupServices(servicesOfBranch(services, branch))
  const count = parseNumber(sessions, { label: 'عدد الجلسات', min: 1, max: 100, integer: true })
  const cost = parseAmount(price, 'سعر الباكدچ')
  const days = parseNumber(validity.trim() || 0, { label: 'مدة الصلاحية', max: 3650, integer: true })

  function toggle(id: string, inside: string[] = []) {
    setErrors({})
    setPicked(list => list.includes(id)
      ? list.filter(x => x !== id)
      // Ticking the whole service makes ticking its types redundant.
      : [...list.filter(x => !inside.includes(x)), id])
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const next: Record<string, string> = {}
    if (name.trim().length < 2) next.name = 'اكتبي اسم الباكدچ'
    if (picked.length === 0) next.services = 'اختاري خدمة واحدة على الأقل'
    if (!count.ok) next.sessions = count.error
    if (!cost.ok) next.price = cost.error
    if (!days.ok) next.validity = days.error
    setErrors(next)
    if (Object.keys(next).length > 0 || !count.ok || !cost.ok || !days.ok) return

    setSaving(true)
    try {
      await savePackageTemplate(t?.id ?? null, {
        name, branch, service_ids: picked, sessions: count.value, price: cost.value,
        validity_days: days.value, description, is_active: active,
      }, userProfile)
      toast.success(t ? 'العرض اتعدّل' : 'العرض اتضاف')
      onSaved()
    } catch (err) {
      setErrors({ form: messageFor(err) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal open onClose={() => { if (!saving) onClose() }} title={t ? `تعديل «${t.name}»` : 'عرض جديد'}>
      <form onSubmit={submit} className="space-y-4" noValidate>
        {t && <Notice>التعديل بيمشي على المبيعات الجاية بس — الباكدجات المباعة بتفضل بشروطها.</Notice>}
        <Field label="اسم الباكدچ" required error={errors.name}>
          <Input
            value={name} onChange={e => { setName(e.target.value); setErrors({}) }}
            maxLength={80} invalid={!!errors.name} aria-label="اسم الباكدچ" placeholder="مثال: ٦ جلسات ليزر فل بودي"
          />
        </Field>
        <Field label="الفرع" required>
          <Select
            value={branch} aria-label="الفرع"
            onChange={e => { setBranch(asBranch(e.target.value)); setPicked([]); setErrors({}) }}
          >
            {BRANCHES.map(b => <option key={b} value={b}>{BRANCH_INFO[b].name}</option>)}
          </Select>
        </Field>
        <Field label="بتغطي إيه؟" required error={errors.services} hint="الخدمة الرئيسية بتغطي كل الأنواع اللي جواها">
          <div className="rounded-xl border p-3 space-y-2 max-h-56 overflow-y-auto" style={{ borderColor: C.primarySoft }}>
            {groups.length === 0 && <p className="text-sm text-gray-400">مفيش خدمات في الفرع ده</p>}
            {groups.map(({ service, options }) => (
              <div key={service.id}>
                <Check label={service.name} checked={picked.includes(service.id)} onChange={() => toggle(service.id, options.map(o => o.id))} />
                {!picked.includes(service.id) && options.map(o => (
                  <div key={o.id} className="ms-6">
                    <Check label={o.name} checked={picked.includes(o.id)} onChange={() => toggle(o.id)} />
                  </div>
                ))}
              </div>
            ))}
          </div>
        </Field>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="عدد الجلسات" required error={errors.sessions}>
            <MoneyInput label="عدد الجلسات" value={sessions} invalid={!!errors.sessions} onChange={v => { setSessions(v); setErrors({}) }} />
          </Field>
          <Field
            label="السعر (جنيه)" required error={errors.price}
            hint={count.ok && cost.ok ? `الجلسة بـ ${formatMoney(roundMoney(cost.value / count.value))}` : undefined}
          >
            <MoneyInput label="السعر" value={price} invalid={!!errors.price} onChange={v => { setPrice(v); setErrors({}) }} />
          </Field>
        </div>
        <Field label="الصلاحية (يوم)" error={errors.validity} hint="سيبيها فاضية لو من غير مدة">
          <MoneyInput label="الصلاحية بالأيام" value={validity} invalid={!!errors.validity} onChange={v => { setValidity(v); setErrors({}) }} />
        </Field>
        <Field label="وصف">
          <Textarea value={description} onChange={e => setDescription(e.target.value)} rows={2} maxLength={500} aria-label="وصف" placeholder="اختياري" />
        </Field>
        <Check label="العرض شغال وبيتباع" checked={active} onChange={() => setActive(a => !a)} />
        {errors.form && <Notice tone="error">{errors.form}</Notice>}
        <div className="flex gap-3">
          <Button type="submit" className="flex-1" loading={saving}>حفظ</Button>
          <Button type="button" variant="outline" className="flex-1" disabled={saving} onClick={onClose}>رجوع</Button>
        </div>
      </form>
    </Modal>
  )
}

function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: () => void }) {
  return (
    <label className="flex items-center gap-2 text-sm py-1 cursor-pointer">
      <input type="checkbox" checked={checked} onChange={onChange} className="w-4 h-4 accent-[#8B3A52]" />
      {label}
    </label>
  )
}
