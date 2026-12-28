import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import toast from 'react-hot-toast'
import MuiButton from '@mui/material/Button'
import CallRounded from '@mui/icons-material/CallRounded'
import CheckRounded from '@mui/icons-material/CheckRounded'
import EventAvailableRounded from '@mui/icons-material/EventAvailableRounded'
import UndoRounded from '@mui/icons-material/UndoRounded'
import WhatsAppIcon from '@mui/icons-material/WhatsApp'
import { getClientByPhone } from '../../services/firestore'
import { getContactRequests, setContactHandled, type ContactRequest } from '../../services/contactRequests'
import { useAuth } from '../../context/AuthContext'
import { useBasePath } from '../../hooks/useBasePath'
import { messageFor, useLoader } from '../../hooks/useLoader'
import PageHeader from '../../components/ui/PageHeader'
import EmptyState from '../../components/ui/EmptyState'
import { ErrorState } from '../../components/ui/Feedback'
import Tabs from '../../components/ui/Tabs'
import DataTable, { type Column } from '../../components/ui/DataTable'
import RowMenu from '../../components/ui/RowMenu'
import { bookingLink } from '../../components/desk/bookingLink'
import { formatDateAr, formatDateShort, toISODate } from '../../utils/formatters'
import { isISODate, normalizePhone, validateEgyptianPhone } from '../../utils/validators'
import { buildWhatsAppLink } from '../../utils/whatsapp'
import { C } from '../../theme'

const sentOn = (r: ContactRequest) => (r.created_at ? toISODate(r.created_at.toDate()) : '')

export default function ContactRequests() {
  const { userProfile } = useAuth()
  const base = useBasePath()
  const navigate = useNavigate()
  const { data, loading, error, reload } = useLoader(getContactRequests)
  const [tab, setTab] = useState<'new' | 'handled'>('new')
  const [busyId, setBusyId] = useState<string | null>(null)

  const waiting = (data ?? []).filter(r => !r.handled_at)
  const handled = (data ?? []).filter(r => r.handled_at)

  async function run(id: string, job: () => Promise<void>) {
    if (busyId) return
    setBusyId(id)
    try {
      await job()
    } catch (err) {
      toast.error(messageFor(err))
    } finally {
      setBusyId(null)
    }
  }

  const mark = (r: ContactRequest, done: boolean) => run(r.id, async () => {
    await setContactHandled(r.id, done, userProfile)
    toast.success(done ? 'اتسجل إنه اتعمله متابعة ✅' : 'الطلب رجع للقايمة')
    reload()
  })

  /** Straight to the booking form: on her file if she has one, or on a new one. */
  const book = (r: ContactRequest) => run(r.id, async () => {
    const valid = validateEgyptianPhone(r.phone)
    const client = valid ? await getClientByPhone(normalizePhone(r.phone)) : null
    navigate(bookingLink(base, { clientId: client?.id }), {
      // Her number stays out of the address bar and the browser's history
      state: client ? null : { visitorName: r.name, visitorPhone: r.phone },
    })
  })

  const columns: Column<ContactRequest>[] = [
    {
      id: 'name',
      label: 'الاسم',
      sortValue: r => r.name,
      render: r => (
        <div>
          <p className="font-semibold" style={{ color: C.text }}>{r.name || '—'}</p>
          <p className="text-xs text-gray-500" dir="ltr">{r.phone || '—'}</p>
        </div>
      ),
    },
    {
      id: 'service',
      label: 'طالبة إيه',
      sortValue: r => r.service,
      hideBelow: 'sm',
      render: r => (
        <div>
          <p className="text-gray-600">{r.service || '—'}</p>
          {r.message && <p className="text-xs text-gray-400 whitespace-pre-wrap">{r.message}</p>}
        </div>
      ),
    },
    {
      id: 'date',
      label: 'التاريخ المطلوب',
      sortValue: r => r.date,
      hideBelow: 'lg',
      width: 150,
      render: r => (
        <span className="text-gray-600 whitespace-nowrap">{isISODate(r.date) ? formatDateAr(r.date) : '—'}</span>
      ),
    },
    {
      id: 'sent',
      label: tab === 'new' ? 'وقت الإرسال' : 'اتعمله متابعة',
      sortValue: r => (tab === 'new' ? r.created_at : r.handled_at)?.seconds ?? 0,
      hideBelow: 'md',
      width: 140,
      render: r => (
        <span className="text-xs text-gray-400">
          {tab === 'new' || !r.handled_at
            ? formatDateShort(sentOn(r))
            : <>{formatDateShort(toISODate(r.handled_at.toDate()))}<br />{r.handled_by_name}</>}
        </span>
      ),
    },
    {
      id: 'actions',
      label: '',
      align: 'left',
      width: 170,
      render: r => {
        const wa = buildWhatsAppLink(r.phone, `أهلاً ${r.name} 🌸\n\nشكراً لتواصلك مع ريم غلو هاوس — نقدر نساعدك إزاي؟`)
        return (
          <div className="flex items-center justify-end gap-1">
            {!r.handled_at && (
              <MuiButton
                size="small" variant="outlined" disabled={!!busyId}
                startIcon={<CheckRounded fontSize="small" />}
                onClick={() => mark(r, true)}
                sx={{ whiteSpace: 'nowrap' }}
              >
                اتكلمنا
              </MuiButton>
            )}
            <RowMenu
              disabled={!!busyId}
              actions={[
                { label: 'واتساب', icon: <WhatsAppIcon fontSize="small" />, href: wa, hidden: !wa, onClick: () => {} },
                { label: 'اتصال', icon: <CallRounded fontSize="small" />, href: `tel:${r.phone}`, hidden: !/^\+?[\d\s-]{5,}$/.test(r.phone), onClick: () => {} },
                { label: 'احجزي لها', icon: <EventAvailableRounded fontSize="small" />, onClick: () => book(r) },
                { label: 'رجّعيه للجديد', icon: <UndoRounded fontSize="small" />, onClick: () => mark(r, false), hidden: !r.handled_at },
              ]}
            />
          </div>
        )
      },
    },
  ]

  return (
    <div dir="rtl" className="h-full min-h-0 flex flex-col">
      <PageHeader title="طلبات التواصل" subtitle="اللي سابوا رقمهم على الموقع عشان نكلمهم" />
      {error ? (
        <ErrorState message={error} onRetry={reload} />
      ) : (
        <>
          <div className="mb-4">
            <Tabs
              value={tab}
              onChange={setTab}
              tabs={[
                { value: 'new', label: 'محتاجة رد', count: data ? waiting.length : undefined },
                { value: 'handled', label: 'اتعملها متابعة', count: data ? handled.length : undefined },
              ]}
            />
          </div>
          <div className="flex-1 min-h-0">
            <DataTable
              fill
              columns={columns}
              rows={tab === 'new' ? waiting : handled}
              getRowId={r => r.id}
              loading={loading && !data}
              empty={
                <EmptyState
                  icon="📬"
                  title={tab === 'new' ? 'مفيش طلبات مستنية رد' : 'لسه مفيش طلبات اتعملها متابعة'}
                  description={tab === 'new' ? 'أي طلب تواصل من الموقع هيظهر هنا' : undefined}
                />
              }
            />
          </div>
        </>
      )}
    </div>
  )
}
