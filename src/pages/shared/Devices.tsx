import { useState } from 'react'
import toast from 'react-hot-toast'
import { deleteDevice, DEVICE_STATUS, getDevices } from '../../services/devices'
import { useAuth } from '../../context/AuthContext'
import { messageFor, useLoader } from '../../hooks/useLoader'
import { useConfirm } from '../../components/ui/ConfirmDialog'
import PageHeader from '../../components/ui/PageHeader'
import EmptyState from '../../components/ui/EmptyState'
import Modal from '../../components/ui/Modal'
import RowMenu from '../../components/ui/RowMenu'
import { ErrorState, LoadingBlock } from '../../components/ui/Feedback'
import { Button } from '../../components/ui/Form'
import { BranchPill } from '../../components/ui/Pills'
import { Meter } from '../../components/charts/Bars'
import { Flag } from '../../components/ops/Bits'
import { CounterForm, DeviceForm, DeviceHistory, DeviceLogForm } from '../../components/ops/DeviceForms'
import { count } from '../../components/ops/rules'
import { asBranch } from '../../utils/branches'
import { formatDateShort, toNumber } from '../../utils/formatters'
import { deviceAlerts, lampState } from '../../utils/ops'
import { C } from '../../theme'
import type { Device } from '../../types'

type Sheet = { kind: 'form'; device: Device | null } | { kind: 'log' | 'counter' | 'history'; device: Device }

const STATUS_TONE = { active: 'plain', maintenance: 'warn', retired: 'plain' } as const

export default function Devices() {
  const { userProfile } = useAuth()
  const { data, loading, error, reload } = useLoader(getDevices, [])
  const { confirm, dialog } = useConfirm()
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const devices = data ?? []

  const close = () => setSheet(null)
  const saved = () => { close(); reload() }

  async function remove(d: Device) {
    const ok = await confirm({
      title: 'مسح الجهاز',
      message: `هتمسحي «${d.name}»؟ كروت الليزر القديمة هتفضل زي ما هي. لو الجهاز بطل شغل بس، غيّري حالته لـ«خارج الخدمة» أحسن.`,
      confirmLabel: 'مسح', danger: true,
    })
    if (!ok) return
    setBusyId(d.id)
    try {
      await deleteDevice(d.id, userProfile)
      toast.success('تم المسح')
      reload()
    } catch (err) {
      toast.error(messageFor(err))
    } finally {
      setBusyId(null)
    }
  }

  const add = <Button className="w-full sm:w-auto" onClick={() => setSheet({ kind: 'form', device: null })}>+ إضافة جهاز</Button>

  return (
    <div>
      <PageHeader title="الأجهزة" subtitle="العداد واللمبة والصيانة لكل جهاز" action={add} />

      {error ? <ErrorState message={error} onRetry={reload} />
        : loading && !data ? <LoadingBlock />
        : devices.length === 0 ? (
          <EmptyState icon="⚙️" title="مفيش أجهزة لسه" description="ضيفي أجهزة الليزر عشان نتابع اللمبة والصيانة" action={add} />
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {devices.map(d => {
              const lamp = lampState(d)
              const alerts = deviceAlerts(d)
              return (
                <article
                  key={d.id}
                  className="bg-white rounded-2xl border shadow-sm p-4 sm:p-5 flex flex-col min-w-0"
                  style={{ borderColor: C.primarySoft, opacity: d.status === 'retired' ? 0.65 : 1 }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h2 className="font-semibold wrap-break-word" style={{ color: C.text }}>{d.name}</h2>
                      {(d.model || d.serial) && (
                        <p className="text-xs text-gray-500 wrap-break-word">{[d.model, d.serial].filter(Boolean).join(' · ')}</p>
                      )}
                    </div>
                    <RowMenu
                      disabled={busyId === d.id}
                      actions={[
                        { label: 'تعديل البيانات', onClick: () => setSheet({ kind: 'form', device: d }) },
                        { label: 'تحديث العداد', onClick: () => setSheet({ kind: 'counter', device: d }) },
                        { label: 'مسح', onClick: () => remove(d), danger: true },
                      ]}
                    />
                  </div>

                  <div className="flex flex-wrap gap-1.5 mt-3">
                    <BranchPill branch={asBranch(d.branch)} />
                    <Flag tone={STATUS_TONE[d.status] ?? 'plain'}>{DEVICE_STATUS[d.status] ?? d.status}</Flag>
                    {alerts.map(a => <Flag key={a.text} tone={a.level}>⚠️ {a.text}</Flag>)}
                  </div>

                  <dl className="grid grid-cols-2 gap-3 mt-4 text-sm">
                    <div>
                      <dt className="text-xs text-gray-500">عداد الضربات</dt>
                      <dd className="font-bold" style={{ color: C.primary }}>{count(toNumber(d.shots_count))}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-gray-500">الصيانة الجاية</dt>
                      <dd className="font-medium">{d.next_maintenance ? formatDateShort(d.next_maintenance) : 'مش محددة'}</dd>
                    </div>
                  </dl>

                  <div className="mt-4 mb-4">
                    {lamp.level === 'none' ? (
                      <p className="text-xs text-gray-500">عمر اللمبة مش متسجل</p>
                    ) : (
                      <>
                        <p className="flex justify-between gap-2 text-xs text-gray-600 mb-1.5">
                          <span>اللمبة: {count(lamp.used)} من {count(lamp.life)}</span>
                          <strong>{count(lamp.percent)}٪</strong>
                        </p>
                        <Meter percent={lamp.percent} level={lamp.level} label={`استهلاك لمبة ${d.name}`} />
                      </>
                    )}
                  </div>

                  <div className="flex gap-2 mt-auto">
                    <Button size="sm" className="flex-1" onClick={() => setSheet({ kind: 'log', device: d })}>تسجيل صيانة / عطل</Button>
                    <Button size="sm" variant="outline" onClick={() => setSheet({ kind: 'history', device: d })}>السجل</Button>
                  </div>
                </article>
              )
            })}
          </div>
        )}

      <Modal
        open={!!sheet}
        onClose={close}
        title={!sheet ? '' : sheet.kind === 'form' ? (sheet.device ? 'تعديل جهاز' : 'إضافة جهاز')
          : `${{ log: 'تسجيل على', counter: 'عداد', history: 'سجل' }[sheet.kind]} ${sheet.device.name}`}
      >
        {sheet?.kind === 'form' && <DeviceForm device={sheet.device} onClose={close} onSaved={saved} />}
        {sheet?.kind === 'log' && <DeviceLogForm device={sheet.device} onClose={close} onSaved={saved} />}
        {sheet?.kind === 'counter' && <CounterForm device={sheet.device} onClose={close} onSaved={saved} />}
        {sheet?.kind === 'history' && <DeviceHistory device={sheet.device} />}
      </Modal>
      {dialog}
    </div>
  )
}
