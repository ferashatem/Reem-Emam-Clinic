import { useState } from 'react'
import toast from 'react-hot-toast'
import { deleteDevice, DEVICE_STATUS, getDevices } from '../../services/devices'
import { useAuth } from '../../context/AuthContext'
import { messageFor, useLoader } from '../../hooks/useLoader'
import { useConfirm } from '../../components/ui/ConfirmDialog'
import PageHeader from '../../components/ui/PageHeader'
import DataTable, { type Column } from '../../components/ui/DataTable'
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

  const columns: Column<Device>[] = [
    {
      id: 'name', label: 'الجهاز', sortValue: d => d.name,
      render: d => (
        <>
          <p className="font-semibold wrap-break-word" style={{ color: C.text }}>{d.name}</p>
          {(d.model || d.serial) && <p className="text-xs text-gray-500 wrap-break-word">{[d.model, d.serial].filter(Boolean).join(' · ')}</p>}
        </>
      ),
    },
    {
      id: 'state', label: 'الحالة',
      render: d => (
        <div className="flex flex-wrap gap-1.5">
          <BranchPill branch={asBranch(d.branch)} />
          <Flag tone={STATUS_TONE[d.status] ?? 'plain'}>{DEVICE_STATUS[d.status] ?? d.status}</Flag>
          {deviceAlerts(d).map(a => <Flag key={a.text} tone={a.level}>⚠️ {a.text}</Flag>)}
        </div>
      ),
    },
    {
      id: 'shots', label: 'عداد الضربات', width: 130, sortValue: d => toNumber(d.shots_count),
      render: d => <span className="font-bold" style={{ color: C.primary }}>{count(toNumber(d.shots_count))}</span>,
    },
    {
      id: 'lamp', label: 'اللمبة', width: 190,
      render: d => {
        const lamp = lampState(d)
        if (lamp.level === 'none') return <span className="text-xs text-gray-500">عمر اللمبة مش متسجل</span>
        return (
          <>
            <p className="flex justify-between gap-2 text-xs text-gray-600 mb-1.5">
              <span>{count(lamp.used)} من {count(lamp.life)}</span>
              <strong>{count(lamp.percent)}٪</strong>
            </p>
            <Meter percent={lamp.percent} level={lamp.level} label={`استهلاك لمبة ${d.name}`} />
          </>
        )
      },
    },
    {
      id: 'service', label: 'الصيانة الجاية', width: 130, sortValue: d => d.next_maintenance ?? '',
      render: d => <span className="whitespace-nowrap">{d.next_maintenance ? formatDateShort(d.next_maintenance) : 'مش محددة'}</span>,
    },
    {
      id: 'actions', label: '', align: 'left', width: 230,
      render: d => (
        <div className="flex items-center gap-2 sm:justify-end">
          <Button size="sm" onClick={() => setSheet({ kind: 'log', device: d })}>صيانة / عطل</Button>
          <Button size="sm" variant="outline" onClick={() => setSheet({ kind: 'history', device: d })}>السجل</Button>
          <RowMenu
            disabled={busyId === d.id}
            actions={[
              { label: 'تعديل البيانات', onClick: () => setSheet({ kind: 'form', device: d }) },
              { label: 'تحديث العداد', onClick: () => setSheet({ kind: 'counter', device: d }) },
              { label: 'مسح', onClick: () => remove(d), danger: true },
            ]}
          />
        </div>
      ),
    },
  ]

  return (
    <div>
      <PageHeader title="الأجهزة" subtitle="العداد واللمبة والصيانة لكل جهاز" action={add} />

      {error ? <ErrorState message={error} onRetry={reload} />
        : loading && !data ? <LoadingBlock />
        : devices.length === 0 ? (
          <EmptyState icon="⚙️" title="مفيش أجهزة لسه" description="ضيفي أجهزة الليزر عشان نتابع اللمبة والصيانة" action={add} />
        ) : (
          <DataTable
            columns={columns} rows={devices} getRowId={d => d.id} minWidth={860}
            rowSx={d => (d.status === 'retired' ? { opacity: 0.65 } : undefined)}
          />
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
