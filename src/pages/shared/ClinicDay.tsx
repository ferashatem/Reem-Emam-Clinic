import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import toast from 'react-hot-toast'
import {
  getClientById, getPaymentsByClient, getReservationsByClient, getServices, getSessionReportsByClient,
} from '../../services/firestore'
import { confirmReservation, setArrived, setReservationStatus } from '../../services/booking'
import { getConsents, getTreatmentsByClient } from '../../services/clinical'
import { getClientPackages } from '../../services/packages'
import { useAuth } from '../../context/AuthContext'
import { useLoader, messageFor } from '../../hooks/useLoader'
import { useLiveReservations } from '../../hooks/useLiveReservations'
import { useBasePath } from '../../hooks/useBasePath'
import { useBookingDesk, useBookingsSaved } from '../../components/desk/bookingDesk'
import { useCancelBooking } from '../../components/desk/useCancelBooking'
import PageHeader from '../../components/ui/PageHeader'
import DataTable, { type Column } from '../../components/ui/DataTable'
import EmptyState from '../../components/ui/EmptyState'
import StatusBadge from '../../components/ui/StatusBadge'
import { BranchPill } from '../../components/ui/Pills'
import { useConfirm } from '../../components/ui/ConfirmDialog'
import ConsentModal from '../../components/clinical/ConsentModal'
import MedicalProfileForm from '../../components/clinical/MedicalProfileForm'
import ReportBody from '../../components/clinical/ReportBody'
import ReportModal from '../../components/clinical/ReportModal'
import SafetyAlerts from '../../components/clinical/SafetyAlerts'
import TreatmentForm from '../../components/clinical/TreatmentForm'
import CloseSessionSheet from '../../components/session/CloseSessionSheet'
import { LoadingBlock, ErrorState } from '../../components/ui/Feedback'
import { Input } from '../../components/ui/Form'
import Paper from '@mui/material/Paper'
import Stack from '@mui/material/Stack'
import Box from '@mui/material/Box'
import Chip from '@mui/material/Chip'
import Divider from '@mui/material/Divider'
import Alert from '@mui/material/Alert'
import Tooltip from '@mui/material/Tooltip'
import MuiButton from '@mui/material/Button'
import MuiTabs from '@mui/material/Tabs'
import Tab from '@mui/material/Tab'
import PeopleAltRounded from '@mui/icons-material/PeopleAltRounded'
import TaskAltRounded from '@mui/icons-material/TaskAltRounded'
import HourglassEmptyRounded from '@mui/icons-material/HourglassEmptyRounded'
import PaymentsRounded from '@mui/icons-material/PaymentsRounded'
import AccessTimeRounded from '@mui/icons-material/AccessTimeRounded'
import LanguageRounded from '@mui/icons-material/LanguageRounded'
import PhoneRounded from '@mui/icons-material/PhoneRounded'
import EditCalendarRounded from '@mui/icons-material/EditCalendarRounded'
import AddRounded from '@mui/icons-material/AddRounded'
import DescriptionRounded from '@mui/icons-material/DescriptionRounded'
import FolderSharedRounded from '@mui/icons-material/FolderSharedRounded'
import WhatsAppIcon from '@mui/icons-material/WhatsApp'
import { isOverdueOpen } from '../../utils/attention'
import { BRANCHES, BRANCH_INFO, branchOfReservation } from '../../utils/branches'
import { isMedicalOutdated, reactionLabel, type TreatmentSheet } from '../../utils/clinical'
import {
  formatDateAr, formatDateShort, formatMoney, formatTime, toDate, todayISO, toNumber,
} from '../../utils/formatters'
import { isExpired, sessionsLeft } from '../../utils/packages'
import { dueOf, isPriced, priceLabel, sumPayments } from '../../utils/pricing'
import { isLive } from '../../utils/status'
import { roundMoney } from '../../utils/validators'
import { pricedService } from '../../utils/services'
import { hoursHeld, minutesOf, slotOf } from '../../utils/slots'
import { buildWhatsAppLink } from '../../utils/whatsapp'
import { C } from '../../theme'
import type {
  Branch, Client, ClientPackage, Consent, Payment, Reservation, Service, SessionReport,
} from '../../types'

/** Where a patient sits relative to the clock — drives the badge and the sort accent. */
type Turn = 'here' | 'now' | 'late' | 'next' | 'open' | 'request' | 'done' | 'absent'

/** Three job lists: the day itself, sessions nobody closed, and the money still owed. */
type SideTab = 'queue' | 'open' | 'debts'

const arrivedAt = (r: Reservation) =>
  formatTime(toDate(r.arrived_at)?.toTimeString().slice(0, 5) ?? '')

/** Everything known about whoever is on screen. */
interface PatientData {
  clientId: string
  client: Client | null
  visits: Reservation[]
  reports: SessionReport[]
  payments: Payment[]
  treatments: TreatmentSheet[]
  consents: Consent[]
  packages: ClientPackage[]
}

export default function ClinicDay() {
  const { userProfile, role, can } = useAuth()
  // The rules keep session reports between the partners, reading included.
  const seesReports = role === 'admin' || role === 'super_admin'
  const base = useBasePath()
  const { confirm, dialog } = useConfirm()
  const openBooking = useBookingDesk()
  const saved = useBookingsSaved()

  const [params] = useSearchParams()
  const [date, setDate] = useState(todayISO())
  const [pickedId, setPickedId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [sideTab, setSideTab] = useState<SideTab>(params.get('list') === 'open' ? 'open' : 'queue')
  const [branch, setBranch] = useState<Branch | 'all'>('all')
  const panel = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)

  // The whole page is "who is in the chair right now", so the clock has to move.
  const [clock, setClock] = useState(() => new Date().toTimeString().slice(0, 5))
  useEffect(() => {
    const id = setInterval(() => setClock(new Date().toTimeString().slice(0, 5)), 60_000)
    return () => clearInterval(id)
  }, [])

  // Needed to price a session: the listed price the total opens on. Hidden
  // services too — a booking made before one was hidden still has its price.
  const services = useLoader(() => getServices(), [])

  /**
   * The day on screen, live. One open query on one date: the dozen rows are
   * billed once and then only when one of them actually changes — no timer
   * re-reading the same rows every thirty seconds, and no waiting thirty
   * seconds to find out the doctor closed a session.
   */
  const day = useLiveReservations({ date })

  /**
   * Sessions that still owe money — asked for by what they owe rather than by
   * when they happened, so nothing a client owes can quietly age out of the
   * desk's list. Live too: the assistant takes a payment on one screen and the
   * debt clears on the other.
   */
  const ledger = useLiveReservations({ unsettled: true })

  /** The doc holding the rate — a booking made on a type is priced from its service. */
  const serviceFor = (r: Reservation) => {
    const list = services.data ?? []
    return pricedService(list.find(s => s.id === r.service_id), list)
  }
  const isToday = date === todayISO()

  const ofBranch = (r: Reservation) =>
    branch === 'all' || branchOfReservation(r, services.data ?? []) === branch

  /** No-shows stay listed, dimmed — the desk still has to call them. */
  const everyone = (day.data ?? []).filter(r => r.status !== 'cancelled')
  const queue = everyone.filter(ofBranch).sort((a, b) => (a.time ?? '').localeCompare(b.time ?? ''))

  /**
   * Every session that still owes money — today's first, in the order the
   * patients sat in the chair, then whatever is left over from earlier days.
   * This is the assistant's job list, so it has to include the day on screen.
   */
  const debts = (ledger.data ?? [])
    .filter(r => isLive(r) && r.status !== 'pending' && (r.date ?? '') <= todayISO() && dueOf(r) > 0 && ofBranch(r))
    .sort((a, b) => {
      // The day being viewed comes first; older debts trail behind it.
      const onDate = (r: Reservation) => (r.date === date ? 0 : 1)
      return onDate(a) - onDate(b) || `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`)
    })
  /**
   * Her hour is over and the session was never closed — whatever day it was.
   * The day on screen can't show yesterday's, so without this they go unseen.
   */
  const unclosed = (ledger.data ?? [])
    .filter(r => isOverdueOpen(r) && ofBranch(r))
    .sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`))
  const debtsTotal = roundMoney(debts.reduce((s, r) => s + dueOf(r), 0))

  /**
   * Whose turn it is: whoever is actually here, then the booking sitting on the
   * current hour, then the earliest one still not finished — a 9:00 session
   * never marked done is still the doctor's next job at 10:15.
   */
  const isNow = (r: Reservation) => isToday &&
    hoursHeld(slotOf(r.time), minutesOf(r)).some(h => h.slot === slotOf(clock))
  const waiting = queue.filter(r => isLive(r) && r.status !== 'completed')
  const currentId = (
    (isToday && (waiting.find(r => r.arrived_at) ?? waiting.find(isNow))) || waiting[0]
  )?.id ?? null

  function turnOf(r: Reservation): Turn {
    if (r.status === 'completed') return 'done'
    if (r.status === 'no_show') return 'absent'
    if (r.status === 'pending') return 'request'
    if (!isToday) return date < todayISO() ? 'open' : 'next'
    if (r.arrived_at) return 'here'
    if (isNow(r)) return 'now'
    if ((r.time ?? '') < clock) return 'late'
    return 'next'
  }

  const selected = queue.find(r => r.id === pickedId) ?? queue.find(r => r.id === currentId) ?? null

  const live = queue.filter(isLive)
  const done = live.filter(r => r.status === 'completed').length
  // Only priced sessions owe anything — the rest have no total to owe against.
  const dayDue = roundMoney(live.reduce((s, r) => s + dueOf(r), 0))
  const bothLines = branch === 'all' ? ' (الفرعين)' : ''

  function pick(id: string) {
    setPickedId(id)
    // On a phone the file sits under the list, off screen.
    if (window.matchMedia('(max-width: 1023px)').matches) {
      panel.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })
    }
  }

  // ─── The selected patient's file — pulled only for who's on screen ─────────
  const clientId = selected?.client_id ?? ''
  const file = useLoader<PatientData | null>(async () => {
    if (!clientId) return null
    const [client, visits, reports, payments, treatments, consents, packages] = await Promise.all([
      getClientById(clientId) as Promise<Client | null>,
      getReservationsByClient(clientId),
      seesReports ? getSessionReportsByClient(clientId) : Promise.resolve([]),
      getPaymentsByClient(clientId),
      getTreatmentsByClient(clientId),
      getConsents(clientId),
      getClientPackages(clientId),
    ])
    return { clientId, client, visits, reports, payments, treatments, consents, packages }
  }, [clientId, seesReports, saved])
  // The loader still holds the last patient for a beat after switching: her
  // alerts must never show under somebody else's name.
  const patient = file.data?.clientId === clientId ? file.data : null

  /** Price and payment both happen in one sheet — see CloseSessionSheet. */
  const [closing, setClosing] = useState<Reservation | null>(null)

  async function markConfirmed(r: Reservation) {
    setBusy(true)
    try {
      await confirmReservation(r, userProfile)
      toast.success('تم تأكيد الحجز ✅')
      day.reload()
      ledger.reload()
    } catch (err) {
      toast.error(messageFor(err))
    } finally {
      setBusy(false)
    }
  }

  /** One status change at a time, with the same refusals everywhere. */
  async function moveTo(r: Reservation, to: 'confirmed' | 'no_show', message: string) {
    setBusy(true)
    try {
      await setReservationStatus({ id: r.id, to, actor: userProfile })
      toast.success(message)
      day.reload()
      ledger.reload()
      file.reload()
    } catch (err) {
      toast.error(messageFor(err), { duration: 6000 })
    } finally {
      setBusy(false)
    }
  }

  async function markArrived(r: Reservation, arrived: boolean) {
    setBusy(true)
    try {
      await setArrived(r.id, arrived, userProfile)
      if (arrived) toast.success('اتسجل إنها وصلت')
    } catch (err) {
      toast.error(messageFor(err))
    } finally {
      setBusy(false)
    }
  }

  async function markNoShow(r: Reservation) {
    const ok = await confirm({
      title: `${r.client_name || 'العميلة'} محضرتش؟`,
      message: 'ميعادها هيفضى، وهتفضل ظاهرة في الطابور. لو جت بعد كده تقدري ترجّعيها.',
      confirmLabel: 'محضرتش',
    })
    if (ok) await moveTo(r, 'no_show', 'اتسجلت إنها محضرتش')
  }

  const { askCancel, cancelDialog } = useCancelBooking(file.reload)
  const [writing, setWriting] = useState<{ what: 'sheet' | 'medical' | 'consent' | 'report'; r: Reservation } | null>(null)
  const stopWriting = () => setWriting(null)
  const written = () => { setWriting(null); file.reload() }

  const queueColumns: Column<Reservation>[] = [
    {
      id: 'time', label: 'المعاد', width: 84,
      render: r => <span className="font-bold whitespace-nowrap tabular-nums" style={{ color: C.primary }}>{formatTime(r.time)}</span>,
    },
    {
      id: 'client', label: 'العميلة',
      render: r => (
        <>
          <p className="font-semibold wrap-break-word" style={{ color: C.text }}>{r.client_name || 'بدون اسم'}<Source r={r} /></p>
          <p className="text-xs text-gray-500">
            {branch === 'all' && <BranchPill branch={branchOfReservation(r, services.data ?? [])} className="me-1" />}{r.service_name || 'خدمة'}
          </p>
          <MoneyLine r={r} service={serviceFor(r)} />
        </>
      ),
    },
    {
      id: 'turn', label: 'الحالة', width: 100,
      render: r => {
        const style = turnStyles[turnOf(r)]
        return (
          <Chip
            size="small" label={turnOf(r) === 'here' ? `وصلت ${arrivedAt(r)}` : style.label}
            sx={{ backgroundColor: style.bg, color: style.color, fontSize: '0.68rem' }}
          />
        )
      },
    },
  ]
  const whoAndWhen = (r: Reservation) => (
    <>
      <p className="font-semibold wrap-break-word" style={{ color: C.text }}>{r.client_name || 'بدون اسم'}</p>
      <p className="text-xs text-gray-500">
        {r.date === todayISO() ? 'النهاردة' : formatDateShort(r.date)} {formatTime(r.time)} · {r.service_name || 'خدمة'}
      </p>
    </>
  )
  const unclosedColumns: Column<Reservation>[] = [
    { id: 'client', label: 'الجلسة', render: whoAndWhen },
    {
      id: 'actions', label: '', width: 130,
      render: r => (
        <Stack spacing={0.5}>
          {can('close') && <MuiButton size="small" variant="contained" disabled={busy} onClick={() => setClosing(r)}>إنهاء الجلسة</MuiButton>}
          {can('cancel') && <MuiButton size="small" color="secondary" disabled={busy} onClick={() => { void markNoShow(r) }}>محضرتش</MuiButton>}
        </Stack>
      ),
    },
  ]
  const debtColumns: Column<Reservation>[] = [
    { id: 'client', label: 'الجلسة', render: whoAndWhen },
    {
      id: 'due', label: 'متبقي', width: 90,
      render: r => <span className="font-bold tabular-nums whitespace-nowrap" style={{ color: C.amber }}>{formatMoney(dueOf(r))}</span>,
    },
    {
      id: 'actions', label: '', width: 96,
      render: r => (
        <Stack spacing={0.5}>
          {can('collect') && <MuiButton size="small" variant="contained" disabled={busy} onClick={() => setClosing(r)}>تحصيل</MuiButton>}
          <MuiButton size="small" variant="outlined" component={Link} to={`${base}/patients/${r.client_id}`}>الملف</MuiButton>
        </Stack>
      ),
    },
  ]

  return (
    <div dir="rtl">
      <PageHeader
        title="يوم العيادة"
        subtitle={`${formatDateAr(date)}${isToday ? ` · الساعة ${formatTime(clock)}` : ''}`}
        action={
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
            {can('booking') && (
              <MuiButton
                variant="contained" startIcon={<AddRounded />}
                onClick={() => openBooking({ prefill: { date }, branch: branch === 'all' ? null : branch })}
                sx={{ whiteSpace: 'nowrap', flexShrink: 0 }}
              >
                حجز جديد
              </MuiButton>
            )}
            <Input
              type="date"
              value={date}
              // Cleared, it would ask for every booking there has ever been.
              onChange={e => { setDate(e.target.value || todayISO()); setPickedId(null) }}
              className="w-auto"
              aria-label="اختاري اليوم"
            />
            {!isToday && (
              <MuiButton
                variant="outlined"
                onClick={() => { setDate(todayISO()); setPickedId(null) }}
              >
                النهاردة
              </MuiButton>
            )}
          </Stack>
        }
      />

      <Stack direction="row" sx={{ gap: 0.75, mb: 1.5, flexWrap: 'wrap' }}>
        <Chip
          label={`الكل ${everyone.length}`} onClick={() => setBranch('all')}
          variant={branch === 'all' ? 'filled' : 'outlined'} color={branch === 'all' ? 'primary' : 'default'}
        />
        {BRANCHES.map(b => (
          <Chip
            key={b} onClick={() => setBranch(b)}
            label={`${BRANCH_INFO[b].icon} ${BRANCH_INFO[b].short} ${everyone.filter(r => branchOfReservation(r, services.data ?? []) === b).length}`}
            variant={branch === b ? 'filled' : 'outlined'} color={branch === b ? 'primary' : 'default'}
          />
        ))}
      </Stack>

      {/* Four numbers on one line rather than four cards — the day's shape at a
          glance, without eating the height the queue needs. */}
      <Paper
        variant="outlined"
        sx={{
          mb: 2,
          px: { xs: 1.5, sm: 2 },
          py: 1.25,
          display: 'grid',
          gridTemplateColumns: { xs: '1fr 1fr', sm: 'repeat(4, 1fr)' },
          gap: { xs: 1.5, sm: 1 },
        }}
      >
        <Metric icon={<PeopleAltRounded />} label="حالات اليوم" value={String(live.length)} />
        <Metric icon={<TaskAltRounded />} label="خلصت" value={String(done)} color={C.green} />
        <Metric icon={<HourglassEmptyRounded />} label="فاضل" value={String(live.length - done)} color={C.amber} />
        <Metric
          icon={<PaymentsRounded />}
          label={`متبقي على العميلات${bothLines}`}
          value={formatMoney(dayDue)}
          color={dayDue > 0 ? C.amber : C.green}
        />
      </Paper>

      {/* Only the first load blanks the screen — later updates arrive silently. */}
      {day.loading && !day.data ? (
        <LoadingBlock />
      ) : day.error ? (
        <ErrorState message={day.error} onRetry={day.reload} />
      ) : queue.length === 0 && debts.length === 0 && unclosed.length === 0 && sideTab === 'queue' ? (
        <EmptyState
          icon="🗓️"
          title={isToday ? 'مفيش حالات النهاردة' : 'مفيش حالات في اليوم ده'}
          description="الحجوزات اللي هتتسجل هتظهر هنا بالترتيب"
        />
      ) : (
        <div className="grid items-start grid-cols-1 lg:grid-cols-[minmax(0,380px)_minmax(0,1fr)] gap-4">
          {/* The two job lists, one card, one tab each. The collection list used
              to hang below the fold at the bottom of the page, where nobody
              working the desk ever scrolled to find it. */}
          <Paper
            variant="outlined"
            ref={list}
            className="overflow-hidden"
          >
            <MuiTabs
              value={sideTab}
              onChange={(_, v: SideTab) => setSideTab(v)}
              variant="fullWidth"
              sx={{
                borderBottom: `1px solid ${C.primarySoft}`,
                '& .MuiTab-root': { minHeight: 48, minWidth: 0, px: 1, fontWeight: 700, fontSize: '0.85rem' },
              }}
            >
              <Tab value="queue" label={<TabLabel text="الطابور" count={queue.length} />} />
              <Tab value="open" label={<TabLabel text="ما اتقفلتش" count={unclosed.length} color="error" />} />
              <Tab
                value="debts"
                label={<TabLabel text="تحصيل" count={debts.length} color="warning" />}
              />
            </MuiTabs>

            <Box>
              {sideTab === 'queue' ? (
                queue.length === 0 ? (
                  <ListNote text="مفيش حالات في اليوم ده" />
                ) : (
                  <DataTable
                    flush minWidth={0} rowsPerPageOptions={[6]} rows={queue} getRowId={r => r.id}
                    columns={queueColumns} onRowClick={r => pick(r.id)} focusId={selected?.id} resetKey={`${date}|${branch}`}
                    rowSx={r => ({
                      opacity: turnOf(r) === 'absent' ? 0.5 : turnOf(r) === 'done' ? 0.7 : 1,
                      // The row the panel is showing gets a rail on its own edge.
                      ...(selected?.id === r.id ? { backgroundColor: C.bg, boxShadow: `inset 3px 0 0 ${C.primary}` } : null),
                    })}
                  />
                )
              ) : ledger.error ? (
                <ErrorState message={ledger.error} onRetry={ledger.reload} />
              ) : ledger.loading && !ledger.data ? (
                <LoadingBlock />
              ) : sideTab === 'open' ? (
                unclosed.length === 0 ? (
                  <ListNote text="كل الجلسات اللي فاتت اتقفلت 🎉" />
                ) : (
                  <>
                    <p className="text-xs text-gray-500 px-3 py-2">معادها عدّى ولسه من غير سعر ولا دفع.</p>
                    <DataTable flush minWidth={0} rowsPerPageOptions={[6]} rows={unclosed} getRowId={r => r.id} columns={unclosedColumns} resetKey={branch} />
                  </>
                )
              ) : debts.length === 0 ? (
                <ListNote text="مفيش فلوس متبقية على حد 🎉" />
              ) : (
                <>
                  {/* What the whole tab adds up to, before the rows themselves */}
                  <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between', px: 1.5, py: 1 }}>
                    <span className="text-xs text-gray-500">إجمالي المتبقي{bothLines}</span>
                    <span className="text-sm font-bold tabular-nums" style={{ color: C.amber }}>
                      {formatMoney(debtsTotal)}
                    </span>
                  </Stack>
                  <DataTable flush minWidth={0} rowsPerPageOptions={[6]} rows={debts} getRowId={r => r.id} columns={debtColumns} resetKey={`${date}|${branch}`} />
                </>
              )}
            </Box>
          </Paper>

          {/* The file of whoever is selected */}
          <div ref={panel} className="scroll-mt-4 min-w-0">
            <button
              type="button"
              onClick={() => list.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })}
              className="lg:hidden mb-2 py-2 text-sm font-semibold"
              style={{ color: C.primary }}
            >
              ↑ رجوع للطابور
            </button>
            {selected ? (
              <PatientPanel
                key={selected.id}
                r={selected}
                service={serviceFor(selected)}
                turn={turnOf(selected)}
                base={base}
                busy={busy}
                isLaser={branchOfReservation(selected, services.data ?? []) === 'laser'}
                seesReports={seesReports}
                error={file.error}
                onRetry={file.reload}
                data={patient}
                onConfirm={() => markConfirmed(selected)}
                onClose={() => setClosing(selected)}
                onArrive={arrived => { void markArrived(selected, arrived) }}
                onNoShow={() => { void markNoShow(selected) }}
                onCancel={() => { void askCancel(selected) }}
                onReschedule={() => openBooking({ target: selected })}
                onRestore={() => { void moveTo(selected, 'confirmed', 'الحجز رجع ✅') }}
                onWrite={what => setWriting({ what, r: selected })}
              />
            ) : (
              <Paper variant="outlined" sx={{ p: 4 }}>
                <p className="text-sm text-gray-400 text-center">
                  اختاري حالة من الطابور علشان يظهر ملفها هنا
                </p>
              </Paper>
            )}
          </div>
        </div>
      )}

      <CloseSessionSheet
        reservation={closing}
        service={closing ? serviceFor(closing) : null}
        onClose={() => setClosing(null)}
        onSaved={() => { setClosing(null); day.reload(); ledger.reload(); file.reload() }}
      />

      {writing?.what === 'sheet' && (
        <TreatmentForm
          clientId={writing.r.client_id} clientName={writing.r.client_name || 'العميلة'} reservation={writing.r}
          onClose={stopWriting} onSaved={written}
        />
      )}
      {writing?.what === 'medical' && patient?.client && (
        <MedicalProfileForm client={patient.client} onClose={stopWriting} onSaved={written} />
      )}
      {writing?.what === 'consent' && patient?.client && (
        <ConsentModal client={patient.client} onClose={stopWriting} onSaved={written} />
      )}
      {writing?.what === 'report' && (
        <ReportModal reservation={writing.r} onClose={stopWriting} onSaved={written} />
      )}
      {cancelDialog}
      {dialog}
    </div>
  )
}

// ─── Queue row ───────────────────────────────────────────────────────────────

const turnStyles: Record<Turn, { label: string; bg: string; color: string; border: string }> = {
  here: { label: 'وصلت',         bg: '#0F766E', color: '#fff',    border: '#0F766E' },
  now:  { label: 'معادها دلوقتي', bg: '#8B3A52', color: '#fff',    border: '#8B3A52' },
  late: { label: 'اتأخرت',       bg: '#FEF3C7', color: '#92400E', border: '#FDBA74' },
  next: { label: 'الجاية',       bg: '#FDF6F0', color: '#8B3A52', border: '#F2C4CE' },
  open: { label: 'ما اتقفلتش',   bg: '#FEE2E2', color: '#991B1B', border: '#FECACA' },
  request: { label: 'محتاجة تأكيد', bg: '#EFF6FF', color: '#1E40AF', border: '#BFDBFE' },
  done: { label: 'خلصت',         bg: '#D1FAE5', color: '#065F46', border: '#A7F3D0' },
  absent: { label: 'محضرتش',     bg: '#F3E8FF', color: '#6B21A8', border: '#E5E7EB' },
}

/** Where it came from is one glyph — a website request behaves differently, but needs no headline. */
function Source({ r }: { r: Reservation }) {
  const fromSite = r.booked_by === 'client'
  const Icon = fromSite ? LanguageRounded : PhoneRounded
  return (
    <Tooltip title={fromSite ? 'حجز من الموقع' : 'حجز من العيادة'}>
      <Box component="span" sx={{ display: 'inline-flex', verticalAlign: 'middle', marginInlineStart: 0.5, color: fromSite ? C.blue : '#9CA3AF' }}>
        <Icon sx={{ fontSize: 14 }} />
      </Box>
    </Tooltip>
  )
}

/** One line telling the assistant what this patient still needs from her. */
function MoneyLine({ r, service }: { r: Reservation; service?: Service | null }) {
  const due = dueOf(r)
  const [text, color] = !isPriced(r) ? [priceLabel(r, service).text, '#9CA3AF']
    : due > 0 ? [`متبقي ${formatMoney(due)}`, C.amber] : ['مدفوعة بالكامل', C.green]
  return <p className="text-[11px] mt-0.5 tabular-nums" style={{ color }}>{text}</p>
}

// ─── Patient panel ───────────────────────────────────────────────────────────

interface PanelProps {
  r: Reservation
  service?: Service | null
  turn: Turn
  base: string
  busy: boolean
  isLaser: boolean
  /** Session reports are the partners' alone, to read as well as to write. */
  seesReports: boolean
  error: string | null
  onRetry: () => void
  /** Null until this patient's own file has arrived. */
  data: PatientData | null
  onConfirm: () => void
  onClose: () => void
  onArrive: (arrived: boolean) => void
  onNoShow: () => void
  onCancel: () => void
  onReschedule: () => void
  onRestore: () => void
  onWrite: (what: 'sheet' | 'medical' | 'consent' | 'report') => void
}

function PatientPanel({
  r, service, turn, base, busy, isLaser, seesReports, error, onRetry, data,
  onConfirm, onClose, onArrive, onNoShow, onCancel, onReschedule, onRestore, onWrite,
}: PanelProps) {
  const { can } = useAuth()
  const client = data?.client ?? null
  const priced = isPriced(r)
  const total = toNumber(r.price_at_booking)
  const paid = toNumber(r.paid_amount)
  const due = dueOf(r)
  const phone = r.client_phone || client?.phone || ''
  // A request from the website has no file until it's confirmed.
  const noFile = !r.client_id

  const previous = (data?.visits ?? []).filter(v => v.id !== r.id && v.status === 'completed' && v.date <= r.date)
  const lastReport = data?.reports.find(rep => rep.reservation_id !== r.id)
  const sheet = data?.treatments.find(t => t.reservation_id === r.id)
  const lastSheet = data?.treatments.find(t => t.reservation_id !== r.id && t.date <= r.date)
  const signed = data?.consents.some(c => !c.revoked_at) ?? false
  const packages = (data?.packages ?? []).filter(p => p.status === 'active' && !isExpired(p) && sessionsLeft(p) > 0)
  const medicalStale = !client?.medical || isMedicalOutdated(client.medical)

  const open = r.status === 'confirmed'
  const happened = open || r.status === 'completed'
  const started = r.date <= todayISO()
  // Correcting a closed session is the partners' call — one taken out of a
  // package included: reopening it is what gives the package its session back.
  const canClose = started && (open
    ? can('close') || can('collect')
    : r.status === 'completed' && ((due > 0 && can('collect')) || seesReports))

  // The order the work is done in. Nothing here blocks the next one: the
  // doctor may have her reasons, so an undone step is marked, not enforced.
  const steps: Step[] = client && r.status !== 'no_show' && can('clinical') ? [
    { key: 'medical', label: 'الملف الطبي', done: !medicalStale, onClick: () => onWrite('medical') },
    ...(isLaser ? [
      { key: 'consent', label: 'الموافقة', done: signed, onClick: () => onWrite('consent') },
      ...(happened && started
        ? [{ key: 'sheet', label: 'شيت الليزر', done: !!sheet, onClick: () => onWrite('sheet') }] : []),
    ] : []),
  ] : []

  const closeLabel = open && !can('close') ? 'تسجيل عربون'
    : !priced ? 'إنهاء الجلسة وتسجيل السعر' : due > 0 ? `تحصيل ${formatMoney(due)}` : 'تعديل الجلسة'

  return (
    <Paper variant="outlined" sx={{ overflow: 'hidden' }}>
      {/* Header */}
      <Box
        sx={{
          p: { xs: 2, sm: 2.5 },
          backgroundColor: C.bg,
          borderBottom: `1px solid ${C.primarySoft}`,
        }}
      >
        <Stack direction="row" spacing={1.5} sx={{ alignItems: 'flex-start', mb: 1.25 }}>
          <Box sx={{ minWidth: 0, flex: 1 }}>
            <p className="text-lg font-bold truncate" style={{ color: C.primary }}>
              {r.client_name || client?.name || 'بدون اسم'}
            </p>
            <p className="text-xs text-gray-500 mt-0.5 tabular-nums text-end" dir="ltr">{phone || '—'}</p>
          </Box>
          <Chip
            label={turn === 'here' ? `وصلت ${arrivedAt(r)}` : turnStyles[turn].label}
            sx={{
              flexShrink: 0,
              backgroundColor: turnStyles[turn].bg,
              color: turnStyles[turn].color,
            }}
          />
        </Stack>

        {/* What today's booking is, in the order the desk reads it */}
        <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 0.75 }}>
          <MetaChip icon={<AccessTimeRounded />} label={formatTime(r.time)} />
          <MetaChip label={r.service_name || 'خدمة'} />
          <MetaChip icon={<PaymentsRounded />} label={r.package_id ? `من باكدچ ${r.package_name ?? ''}` : priceLabel(r, service).text} />
          {packages.map(p => (
            <MetaChip key={p.id} label={`🎁 ${p.name}: فاضل ${sessionsLeft(p)} من ${p.sessions_total}`} />
          ))}
        </Stack>
      </Box>

      {error ? (
        <ErrorState message={error} onRetry={onRetry} />
      ) : !data && !noFile ? (
        <LoadingBlock />
      ) : (
        <Box sx={{ p: { xs: 2, sm: 2.5 } }}>
          {/* What the doctor must know before touching the laser */}
          {noFile ? (
            <Alert severity="info" sx={{ mb: 2.5, borderRadius: 2 }}>
              طلب من الموقع لسه ما اتأكدش — أول ما تأكديه هيتفتح لها ملف.
            </Alert>
          ) : (
            <SafetyAlerts medical={client?.medical} onEdit={client && can('clinical') ? () => onWrite('medical') : undefined} className="mb-5" />
          )}
          {client?.notes && (
            <Alert severity="warning" sx={{ mb: 2.5, borderRadius: 2 }}>
              <span className="text-sm leading-relaxed whitespace-pre-line">{client.notes}</span>
            </Alert>
          )}

          {/* What she does now, ahead of anything there is to read */}
          <Stack spacing={1.25} sx={{ mb: 2.5 }}>
            {open && r.date === todayISO() && (r.arrived_at ? (
              <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
                <span className="text-sm font-semibold" style={{ color: '#0F766E' }}>✓ وصلت الساعة {arrivedAt(r)}</span>
                <MuiButton size="small" color="inherit" disabled={busy} onClick={() => onArrive(false)}>لسه ما وصلتش</MuiButton>
              </Stack>
            ) : (
              <MuiButton
                variant="contained" size="large" fullWidth disabled={busy} onClick={() => onArrive(true)}
                sx={{ backgroundColor: '#0F766E', '&:hover': { backgroundColor: '#115E59' } }}
              >
                وصلت العيادة
              </MuiButton>
            ))}
            {steps.length > 0 && <Steps steps={steps} busy={busy} />}
            {canClose && (
              <MuiButton
                variant={priced && due <= 0 ? 'outlined' : 'contained'} size="large" fullWidth
                disabled={busy} onClick={onClose}
              >
                {steps.length > 0 && !priced && can('close') ? `${steps.length + 1}. ${closeLabel}` : closeLabel}
              </MuiButton>
            )}
            {r.status === 'pending' && can('confirm') && (
              <MuiButton variant="contained" color="success" size="large" fullWidth disabled={busy} onClick={onConfirm}>
                تأكيد الحجز
              </MuiButton>
            )}
            {r.status === 'no_show' && can('cancel') && (
              <MuiButton variant="contained" size="large" fullWidth disabled={busy} onClick={onRestore}>
                جت — رجّعي الحجز
              </MuiButton>
            )}
          </Stack>

          <Box
            sx={{
              display: 'grid',
              gridTemplateColumns: { xs: '1fr 1fr', sm: 'repeat(4, 1fr)' },
              gap: 2,
            }}
          >
            <Detail label="السن" value={client?.age ? `${client.age} سنة` : '—'} />
            <Detail label="نوع البشرة" value={client?.skin_type || (client?.medical?.fitzpatrick ? `فيتزباتريك ${client.medical.fitzpatrick}` : '—')} />
            <Detail label="جلسات سابقة" value={`${previous.length}`} />
            <Detail label="إجمالي دفعت (الفرعين)" value={formatMoney(sumPayments(data?.payments ?? []))} />
          </Box>

          <Divider sx={{ my: 2.5 }} />

          {/* Today's booking */}
          <SectionTitle
            title={r.date === todayISO() ? 'جلسة النهاردة' : 'الجلسة'}
            trailing={
              <Stack direction="row" spacing={0.75}>
                <StatusBadge status={r.status} />
                {priced && !r.package_id && <StatusBadge status={r.payment_status ?? 'unpaid'} />}
              </Stack>
            }
          />
          <Box sx={{ borderRadius: 2, backgroundColor: C.bg, p: 1.75 }}>
            {r.package_id ? (
              <p className="text-sm">اتحسبت من باكدچ «{r.package_name}»</p>
            ) : priced ? (
              <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 2 }}>
                <Detail label="الإجمالي" value={formatMoney(total)} />
                <Detail label="مدفوع" value={formatMoney(paid)} />
                <Detail label="متبقي" value={due > 0 ? formatMoney(due) : '—'} strong={due > 0} />
              </Box>
            ) : (
              <p className="text-sm text-gray-500">
                {paid > 0 && <>مدفوع عربون {formatMoney(paid)}. </>}
                {open
                  ? 'لسه متسعّرتش — السعر بيتسجل في «إنهاء الجلسة».'
                  : r.status === 'no_show' ? 'محضرتش الميعاد ده.' : 'مستنية التأكيد.'}
              </p>
            )}
            {r.notes && (
              <p className="text-sm mt-3 bg-white rounded-xl p-3 leading-relaxed whitespace-pre-line">
                {r.notes}
              </p>
            )}
          </Box>

          <Divider sx={{ my: 2.5 }} />

          {/* Last time she was here */}
          <SectionTitle title="آخر جلسة" />
          {previous.length === 0 ? (
            <p className="text-sm text-gray-400">أول زيارة ليها 🌸</p>
          ) : (
            <Paper variant="outlined" sx={{ p: 1.75 }}>
              <p className="text-xs text-gray-500 mb-1.5">
                {formatDateShort(previous[0].date)} · {previous[0].service_name || 'خدمة'}
              </p>
              {lastSheet && (
                <p className="text-sm mb-2">
                  ✨ {formatDateShort(lastSheet.date)}: {lastSheet.areas.map(a => a.area).join('، ')}
                  {lastSheet.device_name && ` · ${lastSheet.device_name}`} · {reactionLabel(lastSheet.reaction)}
                  {lastSheet.reaction_notes && ` — ${lastSheet.reaction_notes}`}
                </p>
              )}
              {lastReport ? <ReportBody report={lastReport} /> : !lastSheet && (
                <p className="text-sm text-gray-400">مفيش تفاصيل متسجلة على الجلسة اللي فاتت</p>
              )}
            </Paper>
          )}

          <Divider sx={{ my: 2.5 }} />

          {/* The rest — needed now and then, so it stays quiet */}
          <Stack>
            <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 1 }}>
              {(open || r.status === 'pending') && can('booking') && (
                <MuiButton variant="outlined" startIcon={<EditCalendarRounded />} disabled={busy} onClick={onReschedule}>
                  تعديل الميعاد
                </MuiButton>
              )}
              {client && !isLaser && can('clinical') && (
                <MuiButton variant="outlined" disabled={busy} onClick={() => onWrite('consent')}>
                  {signed ? 'موافقة ✓' : 'موافقة'}
                </MuiButton>
              )}
              {seesReports && client && happened && started && (
                <MuiButton variant="outlined" startIcon={<DescriptionRounded />} disabled={busy} onClick={() => onWrite('report')}>
                  تقرير الجلسة
                </MuiButton>
              )}
              {client && (
                <MuiButton
                  variant="outlined"
                  startIcon={<FolderSharedRounded />}
                  component={Link}
                  to={`${base}/patients/${r.client_id}`}
                >
                  ملف العميلة
                </MuiButton>
              )}
              {buildWhatsAppLink(phone, '') && (
                <MuiButton
                  variant="outlined"
                  color="success"
                  startIcon={<WhatsAppIcon />}
                  href={buildWhatsAppLink(phone, '')}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  واتساب
                </MuiButton>
              )}
              {open && started && can('cancel') && (
                <MuiButton color="secondary" disabled={busy} onClick={onNoShow}>محضرتش</MuiButton>
              )}
              {r.status !== 'completed' && can('cancel') && (
                <MuiButton color="error" disabled={busy} onClick={onCancel}>إلغاء الحجز</MuiButton>
              )}
            </Stack>
          </Stack>
        </Box>
      )}
    </Paper>
  )
}

interface Step { key: string; label: string; done: boolean; onClick: () => void }

/** The session's paperwork in order: done, up next, or still to come. */
function Steps({ steps, busy }: { steps: Step[]; busy: boolean }) {
  const next = steps.find(s => !s.done)?.key
  return (
    <ol className="grid gap-2" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}>
      {steps.map((s, i) => {
        const tone = s.done
          ? { bg: '#ECFDF5', border: '#A7F3D0', color: '#065F46', hint: 'متسجل' }
          : s.key === next
            ? { bg: '#FFFBEB', border: '#FCD34D', color: '#92400E', hint: 'اعمليها دلوقتي' }
            : { bg: '#fff', border: C.primarySoft, color: C.text, hint: 'بعدها' }
        return (
          <li key={s.key}>
            <button
              type="button" disabled={busy} onClick={s.onClick}
              className="w-full h-full rounded-xl border px-2 py-2.5 text-center disabled:opacity-50"
              style={{ backgroundColor: tone.bg, borderColor: tone.border, color: tone.color }}
            >
              <span className="block text-sm font-bold">{s.done ? '✓' : `${i + 1}.`} {s.label}</span>
              <span className="block text-xs mt-0.5">{tone.hint}</span>
            </button>
          </li>
        )
      })}
    </ol>
  )
}

// ─── Bits ────────────────────────────────────────────────────────────────────

function Metric({ icon, label, value, color = C.primary }: {
  icon: ReactNode; label: string; value: string; color?: string
}) {
  return (
    <Stack direction="row" spacing={1.25} sx={{ alignItems: 'center', minWidth: 0 }}>
      <Box
        sx={{
          width: 34,
          height: 34,
          flexShrink: 0,
          borderRadius: 1.5,
          display: 'grid',
          placeItems: 'center',
          backgroundColor: `${color}15`,
          color,
          '& svg': { fontSize: 19 },
        }}
      >
        {icon}
      </Box>
      <Box sx={{ minWidth: 0 }}>
        <p className="text-[11px] text-gray-500 leading-tight">{label}</p>
        <p className="text-base font-bold leading-tight tabular-nums truncate" style={{ color }}>
          {value}
        </p>
      </Box>
    </Stack>
  )
}

/** A tab's name with the size of the list behind it. */
function TabLabel({ text, count, color }: {
  text: string; count: number; color?: 'warning' | 'error'
}) {
  return (
    <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center' }}>
      <span>{text}</span>
      {count > 0 && (
        <Chip
          size="small"
          color={color}
          label={count}
          sx={{ height: 20, minWidth: 20, fontSize: '0.7rem', pointerEvents: 'none' }}
        />
      )}
    </Stack>
  )
}

function SectionTitle({ title, trailing }: { title: string; trailing?: ReactNode }) {
  return (
    <Stack
      direction="row"
      spacing={1}
      sx={{ alignItems: 'center', justifyContent: 'space-between', mb: 1.25 }}
    >
      <p className="text-xs font-bold" style={{ color: C.primary }}>{title}</p>
      {trailing}
    </Stack>
  )
}

/** One fact about today's booking, quiet enough to sit in a row of them. */
function MetaChip({ icon, label }: { icon?: ReactNode; label: string }) {
  return (
    <Chip
      size="small"
      variant="outlined"
      icon={icon as never}
      label={label}
      sx={{
        backgroundColor: '#fff',
        fontWeight: 600,
        fontSize: '0.72rem',
        '& .MuiChip-icon': { fontSize: 15, color: C.primary },
      }}
    />
  )
}

function ListNote({ text }: { text: string }) {
  return <p className="text-sm text-gray-400 text-center py-10">{text}</p>
}

function Detail({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-gray-400 mb-0.5">{label}</p>
      <p
        className={`text-sm wrap-break-word tabular-nums ${strong ? 'font-bold' : 'font-medium'}`}
        style={strong ? { color: C.amber } : undefined}
      >
        {value}
      </p>
    </div>
  )
}
