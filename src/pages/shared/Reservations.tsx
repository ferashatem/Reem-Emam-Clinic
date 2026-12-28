import { useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import toast from 'react-hot-toast'
import { getClinicSettings, getServices } from '../../services/firestore'
import {
  confirmReservation, deleteReservation, setReservationStatus,
} from '../../services/booking'
import { backfillAvailability } from '../../services/availability'
import { useAuth } from '../../context/AuthContext'
import { useBasePath } from '../../hooks/useBasePath'
import { useLiveReservations } from '../../hooks/useLiveReservations'
import { useLoader, messageFor } from '../../hooks/useLoader'
import { useConfirm } from '../../components/ui/ConfirmDialog'
import PageHeader from '../../components/ui/PageHeader'
import EmptyState from '../../components/ui/EmptyState'
import StatusBadge from '../../components/ui/StatusBadge'
import CloseSessionSheet from '../../components/session/CloseSessionSheet'
import BookingFormModal from '../../components/desk/BookingFormModal'
import ReasonDialog from '../../components/desk/ReasonDialog'
import { ARCHIVE_WINDOW_DAYS } from '../../components/desk/bookingRules'
import { readBookingLink, type BookingPrefill } from '../../components/desk/bookingLink'
import { BranchPill } from '../../components/ui/Pills'
import { ErrorState } from '../../components/ui/Feedback'
import DataTable, { type Column } from '../../components/ui/DataTable'
import RowMenu, { type RowAction } from '../../components/ui/RowMenu'
import MuiButton from '@mui/material/Button'
import Stack from '@mui/material/Stack'
import Box from '@mui/material/Box'
import MuiTabs from '@mui/material/Tabs'
import Tab from '@mui/material/Tab'
import Chip from '@mui/material/Chip'
import TextField from '@mui/material/TextField'
import InputAdornment from '@mui/material/InputAdornment'
import SearchRounded from '@mui/icons-material/SearchRounded'
import AddRounded from '@mui/icons-material/AddRounded'
import PaymentsRounded from '@mui/icons-material/PaymentsRounded'
import EditRounded from '@mui/icons-material/EditRounded'
import FolderSharedRounded from '@mui/icons-material/FolderSharedRounded'
import PersonOffRounded from '@mui/icons-material/PersonOffRounded'
import UndoRounded from '@mui/icons-material/UndoRounded'
import WhatsAppIcon from '@mui/icons-material/WhatsApp'
import CancelOutlined from '@mui/icons-material/CancelOutlined'
import DeleteOutlineRounded from '@mui/icons-material/DeleteOutlineRounded'
import {
  daysAgo, formatDateShort, formatMoney, formatTime, todayISO, toNumber, isPastSlot,
} from '../../utils/formatters'
import { dueOf, isPriced, priceLabel } from '../../utils/pricing'
import { pricedService } from '../../utils/services'
import { BRANCHES, BRANCH_INFO, branchOfReservation } from '../../utils/branches'
import { normalizeDigits } from '../../utils/validators'
import { asMessageClinic, buildConfirmationMessage, buildWhatsAppLink } from '../../utils/whatsapp'
import { C } from '../../theme'
import type { Branch, Reservation, Service } from '../../types'

type TabKey = 'today' | 'requests' | 'upcoming' | 'past'
/** The desk can work one line at a time, or watch both at once. */
type BranchFilter = Branch | 'all'

/** The booking form, open on a new booking or on an existing one. */
interface OpenForm {
  target: Reservation | null
  prefill?: BookingPrefill | null
}

const isSettled = (r: Reservation) =>
  r.status === 'completed' || r.status === 'cancelled' || r.status === 'no_show'

const CANCEL_REASONS = ['اعتذرت', 'هتأجل لمعاد تاني', 'محدش رد على التليفون', 'العيادة اعتذرت']

export default function StaffReservations() {
  const { userProfile } = useAuth()
  const { confirm, dialog } = useConfirm()
  const base = useBasePath()
  const navigate = useNavigate()
  const location = useLocation()
  const [params, setParams] = useSearchParams()
  /** The desk closes sessions and takes money, but doesn't correct or hide them. */
  const collecting = userProfile?.role === 'staff'

  // A window, not the whole archive — a patient's full history lives on her own
  // file. Held open, so a booking made on another screen shows up by itself.
  const live = useLiveReservations({ from: daysAgo(ARCHIVE_WINDOW_DAYS) })
  /** Every request still waiting, whatever its day — one for next month is still waiting on us. */
  const requests = useLiveReservations({ status: 'pending' })
  const setup = useLoader(async () => {
    const [services, clinic] = await Promise.all([
      // Hidden services too: a booking made on one still has to be readable.
      getServices(),
      // Only decorates the WhatsApp message; without it the message still goes.
      getClinicSettings().catch(() => null),
    ])
    return { services, clinic: asMessageClinic(clinic) }
  })
  const loading = live.loading || requests.loading || setup.loading
  const error = live.error ?? requests.error ?? setup.error
  function reload() {
    if (live.error) live.reload()
    if (requests.error) requests.reload()
    if (setup.error) setup.reload()
  }

  const reservations = useMemo(() => live.data ?? [], [live.data])
  const services = useMemo(() => setup.data?.services ?? [], [setup.data])

  // Publishes the upcoming days to the public site's slot mirror, once per
  // session — bookings made before the mirror existed still have to show up as
  // taken on the website.
  const ready = !!live.data && !!setup.data
  useEffect(() => {
    if (ready) void backfillAvailability(reservations, services)
    // Once, on the first full load: after that every booking keeps its own day.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready])

  /** Sent here by another screen to book someone, or to fill an hour. */
  const [form, setForm] = useState<OpenForm | null>(() => {
    const prefill = readBookingLink(params, location.state)
    return prefill && { target: null, prefill }
  })
  // Taken off the address once read, so a refresh doesn't open the form again.
  useEffect(() => {
    if (params.has('new')) setParams({}, { replace: true, state: null })
  }, [params, setParams])

  const [tab, setTab] = useState<TabKey>(params.get('tab') === 'requests' ? 'requests' : 'today')
  /**
   * Which line's book is on screen. It starts on both so nothing goes unseen
   * on a shared desk; switching narrows every tab, count and row below.
   */
  const [branchFilter, setBranchFilter] = useState<BranchFilter>('all')
  const [search, setSearch] = useState('')
  const [closing, setClosing] = useState<Reservation | null>(null)
  const [cancelling, setCancelling] = useState<Reservation | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const serviceMap = useMemo(
    () => Object.fromEntries(services.map(s => [s.id, s])) as Record<string, Service>,
    [services]
  )

  // Every booking carries the name, phone and service it was made under
  function nameOf(r: Reservation) {
    return r.client_name || 'بدون اسم'
  }
  function phoneOf(r: Reservation) {
    return r.client_phone || ''
  }
  function serviceOf(r: Reservation) {
    return r.service_name || serviceMap[r.service_id]?.name || '—'
  }
  /** The doc that holds this booking's rate — a type carries none of its own. */
  function rateDocOf(r: Reservation) {
    return pricedService(serviceMap[r.service_id], services)
  }

  /** How many bookings each line is carrying, for the switcher's counts. */
  const branchCounts = useMemo(() => {
    const counts = { laser: 0, consult: 0 } as Record<Branch, number>
    for (const r of reservations) counts[branchOfReservation(r, services)]++
    return counts
  }, [reservations, services])

  /**
   * Bucketed by when it happens, and by nothing else. A request that came
   * from the site is a booking like any other — it sits on its own day next
   * to the ones taken over the phone, carrying its source and its status.
   */
  const buckets = useMemo(() => {
    const today = todayISO()
    const todayList: Reservation[] = []
    const upcoming: Reservation[] = []
    const past: Reservation[] = []

    for (const r of reservations) {
      if (branchFilter !== 'all' && branchOfReservation(r, services) !== branchFilter) continue
      if (isSettled(r)) {
        past.push(r)
      } else if (r.date === today) {
        todayList.push(r)
      } else if (r.date > today) {
        upcoming.push(r)
      } else {
        past.push(r) // date passed but never marked done — still needs attention
      }
    }

    const byTime = (a: Reservation, b: Reservation) =>
      `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`)

    return {
      requests: (requests.data ?? [])
        .filter(r => branchFilter === 'all' || branchOfReservation(r, services) === branchFilter)
        .sort(byTime),
      today: todayList.sort(byTime),
      upcoming: upcoming.sort(byTime),
      past: past.sort((a, b) => `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`)),
    }
  }, [reservations, requests.data, branchFilter, services])

  const query = normalizeDigits(search.trim().toLowerCase())
  const visible = !query ? buckets[tab] : buckets[tab].filter(r =>
    nameOf(r).toLowerCase().includes(query) ||
    phoneOf(r).includes(query.replace(/[\s-]/g, '')) ||
    serviceOf(r).toLowerCase().includes(query)
  )

  // ─── Row actions ──────────────────────────────────────────────────────────
  /** True once it's done — the caller may then close whatever asked for it. */
  async function run(r: Reservation, job: () => Promise<unknown>, successMsg: string): Promise<boolean> {
    if (busyId) return false
    setBusyId(r.id)
    try {
      await job()
      toast.success(successMsg)
      return true
    } catch (err) {
      toast.error(messageFor(err))
      return false
    } finally {
      setBusyId(null)
    }
  }

  /** Confirming a website request also finds — or opens — the visitor's file. */
  function handleConfirm(r: Reservation) {
    return run(r, async () => {
      const { reused } = await confirmReservation(r, userProfile)
      if (reused) toast('العميلة دي عندها ملف قديم — تم الربط بيه', { icon: 'ℹ️' })
    }, 'تم تأكيد الحجز ✅')
  }

  /** Money on a booking keeps it from being cancelled — said before she types a reason. */
  async function askCancel(r: Reservation) {
    const paid = toNumber(r.paid_amount)
    if (paid <= 0) return setCancelling(r)
    await confirm({
      title: 'مدفوع على الحجز ده',
      message: `${nameOf(r)} دافعة ${formatMoney(paid)} على الحجز. لازم الفلوس تترجع الأول، وبعدين يتلغي.`,
      confirmLabel: 'فهمت',
    })
  }

  async function handleNoShow(r: Reservation) {
    const paid = toNumber(r.paid_amount)
    const ok = await confirm({
      title: 'العميلة محضرتش؟',
      message: `هيتسجل إن ${nameOf(r)} محضرتش معاد ${formatDateShort(r.date)} ${formatTime(r.time)}، والساعة هتفضى.${
        paid > 0 ? ` العربون (${formatMoney(paid)}) هيفضل متسجل على الحجز.` : ''}`,
      confirmLabel: 'أيوه، محضرتش',
      danger: true,
    })
    if (ok) await run(r, () => setReservationStatus({ id: r.id, to: 'no_show', actor: userProfile }), 'اتسجل إنها محضرتش — هتلاقيها في «المتابعة»')
  }

  async function handleBringBack(r: Reservation) {
    const ok = await confirm({
      title: 'رجوع الحجز',
      message: `حجز ${nameOf(r)} هيرجع «مؤكد» في نفس المعاد: ${formatDateShort(r.date)} ${formatTime(r.time)} — لو الساعة لسه فيها مكان.`,
      confirmLabel: 'رجّعي الحجز',
    })
    if (ok) await run(r, () => setReservationStatus({ id: r.id, to: 'confirmed', actor: userProfile }), 'الحجز رجع ✅')
  }

  async function handleDelete(r: Reservation) {
    const ok = await confirm({
      title: 'مسح الحجز',
      message: 'الحجز هيختفي من الجداول نهائي. متأكدة؟',
      confirmLabel: 'مسح',
      danger: true,
    })
    if (ok) await run(r, () => deleteReservation(r.id, userProfile), 'تم المسح')
  }

  /** Confirms the slot, so there is none to send for a request or a dead booking. */
  function waLink(r: Reservation) {
    return buildWhatsAppLink(phoneOf(r), r.status !== 'confirmed' || r.date < todayISO() ? '' : buildConfirmationMessage({
      clientName: r.client_name ?? '',
      date: r.date,
      time: r.time,
      serviceName: r.service_name,
      clinic: setup.data?.clinic,
    }))
  }

  /** Past its hour and still not closed — the row the desk has to chase. */
  function overdue(r: Reservation) {
    return !isSettled(r) && isPastSlot(r.date, r.time)
  }

  /**
   * The one thing this row is waiting for: a request from the site needs
   * confirming, a session needs closing, a debt needs collecting — so each row
   * offers exactly one button, and never all of them.
   */
  function primaryAction(r: Reservation) {
    if (r.status === 'pending') {
      return { label: 'تأكيد', color: 'success' as const, onClick: () => handleConfirm(r) }
    }
    if (r.status === 'completed' && isPriced(r)) {
      return dueOf(r) > 0
        ? { label: `تحصيل ${formatMoney(dueOf(r))}`, color: 'primary' as const, onClick: () => setClosing(r) }
        : null
    }
    if (r.status === 'completed') {
      // Closed without a price — only a partner may add one now
      if (collecting) return null
      return { label: 'تسعير', color: 'primary' as const, onClick: () => setClosing(r) }
    }
    // A session can't be closed before its day comes
    return r.status === 'confirmed' && r.date <= todayISO()
      ? { label: 'إنهاء الجلسة', color: 'primary' as const, onClick: () => setClosing(r) }
      : null
  }

  const columns: Column<Reservation>[] = [
    {
      id: 'client',
      label: 'العميلة',
      sortValue: r => nameOf(r),
      width: '22%',
      render: r => (
        <div>
          <p className="font-semibold" style={{ color: C.text }}>{nameOf(r)}</p>
          <p className="text-xs text-gray-400" dir="ltr">{phoneOf(r) || '—'}</p>
          {/* With the website tab gone, this is the only thing that says where
              the booking came from — so it has to be readable, not a whisper. */}
          <Chip
            size="small"
            variant="outlined"
            label={r.booked_by === 'client' ? '🌐 من الموقع' : '☎️ من العيادة'}
            sx={{
              height: 20,
              mt: 0.5,
              fontSize: '0.68rem',
              fontWeight: 600,
              ...(r.booked_by === 'client'
                ? { color: C.blue, borderColor: '#BFDBFE', backgroundColor: '#EFF6FF' }
                : { color: '#6B7280', borderColor: '#E5E7EB' }),
            }}
          />
        </div>
      ),
    },
    {
      id: 'service',
      label: 'الخدمة',
      sortValue: r => serviceOf(r),
      render: r => (
        <div>
          <p className="text-gray-700">{serviceOf(r)}</p>
          {branchFilter === 'all' && <BranchPill branch={branchOfReservation(r, services)} className="mt-1" />}
        </div>
      ),
    },
    {
      id: 'when',
      label: 'المعاد',
      sortValue: r => `${r.date} ${r.time}`,
      width: 140,
      render: r => (
        <div className="whitespace-nowrap">
          <p className="text-gray-700">{formatDateShort(r.date)}</p>
          <p className="text-xs text-gray-400">{formatTime(r.time)}</p>
        </div>
      ),
    },
    {
      id: 'status',
      label: 'الحالة',
      sortValue: r => r.status,
      width: 110,
      render: r => (
        <div>
          <StatusBadge status={r.status} />
          {r.status === 'cancelled' && r.cancel_reason && (
            <p className="text-xs text-gray-400 mt-1">{r.cancel_reason}</p>
          )}
        </div>
      ),
    },
    {
      id: 'money',
      label: 'الإجمالي والدفع',
      sortValue: r => toNumber(r.price_at_booking),
      hideBelow: 'md',
      width: 150,
      render: r => (
        <div className="whitespace-nowrap">
          <PriceText r={r} service={rateDocOf(r)} />
          <div className="mt-1"><PaymentCell r={r} /></div>
        </div>
      ),
    },
    {
      id: 'actions',
      label: '',
      align: 'left',
      width: 170,
      render: r => {
        const primary = primaryAction(r)
        const settled = isSettled(r)
        const wa = waLink(r)
        const menu: RowAction[] = [
          {
            label: 'تعديل',
            icon: <EditRounded fontSize="small" />,
            onClick: () => setForm({ target: r }),
            hidden: settled,
          },
          {
            // Ahead of the day there's nothing to close, only a deposit to take
            label: toNumber(r.paid_amount) > 0 ? 'العربون' : 'تسجيل عربون',
            icon: <PaymentsRounded fontSize="small" />,
            onClick: () => setClosing(r),
            hidden: r.status === 'confirmed'
              ? r.date <= todayISO()
              : collecting || !['cancelled', 'no_show'].includes(r.status) || toNumber(r.paid_amount) <= 0,
          },
          {
            label: 'رجوع الحجز',
            icon: <UndoRounded fontSize="small" />,
            onClick: () => handleBringBack(r),
            hidden: (r.status !== 'cancelled' && r.status !== 'no_show') || !r.client_id,
          },
          { label: 'واتساب', icon: <WhatsAppIcon fontSize="small" />, href: wa, hidden: !wa, onClick: () => {} },
          {
            label: 'ملف العميلة',
            icon: <FolderSharedRounded fontSize="small" />,
            onClick: () => navigate(`${base}/patients/${r.client_id}`),
            // The desk's tree has no patient files
            hidden: base === '/staff' || !r.client_id,
          },
          {
            label: 'محضرتش',
            icon: <PersonOffRounded fontSize="small" />,
            onClick: () => handleNoShow(r),
            hidden: r.status !== 'confirmed' || !isPastSlot(r.date, r.time),
            danger: true,
          },
          {
            label: 'إلغاء الحجز',
            icon: <CancelOutlined fontSize="small" />,
            onClick: () => askCancel(r),
            hidden: settled,
            danger: true,
          },
          {
            label: 'مسح',
            icon: <DeleteOutlineRounded fontSize="small" />,
            onClick: () => handleDelete(r),
            // Money or a session on it makes it a record, and the desk hides nothing
            hidden: collecting || !settled || r.status === 'completed' || toNumber(r.paid_amount) > 0,
            danger: true,
          },
        ]
        return (
          <Stack
            direction="row"
            spacing={0.5}
            sx={{ alignItems: 'center', justifyContent: 'flex-end' }}
          >
            {primary && (
              <MuiButton
                size="small"
                variant={primary.color === 'success' ? 'contained' : 'outlined'}
                color={primary.color}
                disabled={!!busyId}
                onClick={primary.onClick}
                sx={{ whiteSpace: 'nowrap', minWidth: 0 }}
              >
                {primary.label}
              </MuiButton>
            )}
            <RowMenu actions={menu} disabled={!!busyId} />
          </Stack>
        )
      },
    },
  ]

  /**
   * The new-booking button sits in the table's own toolbar rather than up in
   * the page header: it belongs with the list it adds to, and the header stays
   * a title instead of a third bar of controls.
   */
  const addButton = (
    <MuiButton
      variant="contained"
      startIcon={<AddRounded />}
      onClick={() => setForm({ target: null })}
      disabled={!setup.data}
      sx={{ whiteSpace: 'nowrap' }}
    >
      حجز جديد
    </MuiButton>
  )

  /** The day's work: what is happening now, what is coming, and the archive. */
  const tabs = [
    { value: 'today' as const, label: 'النهاردة', count: buckets.today.length },
    { value: 'requests' as const, label: 'طلبات جديدة', count: buckets.requests.length },
    { value: 'upcoming' as const, label: 'الجاية', count: buckets.upcoming.length },
    { value: 'past' as const, label: 'الأرشيف', count: buckets.past.length },
  ]

  const tableHeader = (
    <>
      <MuiTabs
        value={tab}
        onChange={(_, v: TabKey) => setTab(v)}
        variant="scrollable"
        scrollButtons={false}
        sx={{
          px: 1,
          borderBottom: `1px solid ${C.primarySoft}`,
          '& .MuiTab-root': { minHeight: 52, fontWeight: 700, fontSize: '0.85rem' },
        }}
      >
        {tabs.map(t => (
          <Tab
            key={t.value}
            value={t.value}
            label={
              <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center' }}>
                <span>{t.label}</span>
                {t.count > 0 && (
                  <Chip
                    size="small"
                    label={t.count}
                    color={t.value === 'requests' ? 'error' : 'default'}
                    sx={{ height: 20, minWidth: 20, fontSize: '0.7rem', pointerEvents: 'none' }}
                  />
                )}
              </Stack>
            }
          />
        ))}
      </MuiTabs>

      <Box
        sx={{
          px: 2,
          py: 1.5,
          display: 'flex',
          gap: 1.5,
          alignItems: 'center',
          flexWrap: 'wrap',
          borderBottom: `1px solid ${C.primarySoft}`,
        }}
      >
        <TextField
          size="small"
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="بحث بالاسم أو التليفون"
          sx={{ flex: '1 1 260px', maxWidth: 380 }}
          slotProps={{
            input: {
              startAdornment: (
                <InputAdornment position="start">
                  <SearchRounded fontSize="small" sx={{ color: C.primary, opacity: 0.6 }} />
                </InputAdornment>
              ),
            },
          }}
        />
        <Box sx={{ fontSize: '0.8rem', color: 'text.secondary', whiteSpace: 'nowrap' }}>
          {visible.length} من {reservations.length}
        </Box>
        <Stack direction="row" spacing={0.75}>
          <Chip
            size="small" clickable label={`الكل ${reservations.length}`}
            variant={branchFilter === 'all' ? 'filled' : 'outlined'}
            color={branchFilter === 'all' ? 'primary' : 'default'}
            onClick={() => setBranchFilter('all')}
          />
          {BRANCHES.map(b => (
            <Chip
              key={b} size="small" clickable
              label={`${BRANCH_INFO[b].icon} ${BRANCH_INFO[b].short} ${branchCounts[b]}`}
              variant={branchFilter === b ? 'filled' : 'outlined'}
              color={branchFilter === b ? 'primary' : 'default'}
              onClick={() => setBranchFilter(b)}
            />
          ))}
        </Stack>
        <Box sx={{ marginInlineStart: 'auto' }}>{addButton}</Box>
      </Box>
    </>
  )


  return (
    // The screen is the frame: the header stays, the rows scroll inside the
    // table, and the page itself never grows a scrollbar.
    <div dir="rtl" className="h-full min-h-0 flex flex-col">
      <PageHeader
        title="الحجوزات"
        subtitle={loading || error ? undefined : `${reservations.length} حجز — آخر ${ARCHIVE_WINDOW_DAYS} يوم والجاي`}
      />

      {error ? (
        <ErrorState message={error} onRetry={reload} />
      ) : (
        <div className="flex-1 min-h-0">
        <DataTable
          fill
          columns={columns}
          rows={visible}
          getRowId={r => r.id}
          loading={loading}
          header={tableHeader}
          rowSx={r => {
            if (overdue(r)) return { backgroundColor: '#FFF7ED' }
            // Not confirmed yet — most of these came in off the site overnight
            if (r.status === 'pending') return { backgroundColor: '#FFFBEB' }
            return undefined
          }}
          empty={
            <EmptyState
              icon={search ? '🔍' : '📅'}
              title={search ? 'مفيش نتائج للبحث ده في التبويب ده' : emptyTitles[tab]}
              description={search ? 'جربي اسم أو رقم تاني' : undefined}
              action={!search ? addButton : undefined}
            />
          }
        />
        </div>
      )}

      {form && setup.data && live.data && (
        <BookingFormModal
          key={form.target?.id ?? 'new'}
          target={form.target}
          prefill={form.prefill}
          branch={form.prefill?.branch ?? (branchFilter === 'all' ? null : branchFilter)}
          services={services}
          reservations={reservations}
          onClose={() => setForm(null)}
          onSaved={() => setForm(null)}
        />
      )}

      {cancelling && (
        <ReasonDialog
          title="إلغاء الحجز"
          message={`حجز ${nameOf(cancelling)} يوم ${formatDateShort(cancelling.date)} ${formatTime(cancelling.time)}`}
          label="سبب الإلغاء"
          suggestions={CANCEL_REASONS}
          confirmLabel="إلغاء الحجز"
          onClose={() => setCancelling(null)}
          onSubmit={reason => run(cancelling, () => setReservationStatus({
            id: cancelling.id, to: 'cancelled', reason, actor: userProfile,
          }), 'تم إلغاء الحجز')}
        />
      )}

      <CloseSessionSheet
        reservation={closing}
        service={closing ? rateDocOf(closing) : null}
        onClose={() => setClosing(null)}
        onSaved={() => setClosing(null)}
      />

      {dialog}
    </div>
  )
}

const emptyTitles: Record<TabKey, string> = {
  today: 'مفيش حجوزات النهاردة',
  requests: 'مفيش طلبات مستنية تأكيد',
  upcoming: 'مفيش حجوزات جاية',
  past: 'مفيش حجوزات سابقة',
}

/** Reads either as money, or as the reason there isn't any money yet. */
function PriceText({ r, service }: { r: Reservation; service?: Service }) {
  const { text, pending } = priceLabel(r, service)
  return pending
    ? <span className="text-xs text-gray-400">{text}</span>
    : <span className="font-semibold" style={{ color: C.primary }}>{text}</span>
}

function PaymentCell({ r }: { r: Reservation }) {
  // Nothing is owed until the session has been priced — showing "لسه مدفعش"
  // before that reads as a debt the client doesn't have yet.
  if (!isPriced(r)) return <span className="text-xs text-gray-400 whitespace-nowrap">—</span>

  const paid = toNumber(r.paid_amount)
  const total = toNumber(r.price_at_booking)
  const status = r.payment_status ?? (paid <= 0 ? 'unpaid' : paid < total ? 'partial' : 'paid')
  return (
    <div className="whitespace-nowrap">
      <StatusBadge status={status} />
      {status === 'partial' && (
        <p className="text-xs text-gray-400 mt-1">{formatMoney(paid)} من {formatMoney(total)}</p>
      )}
    </div>
  )
}
