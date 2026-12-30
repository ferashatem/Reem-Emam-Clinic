import { useMemo, useState, type ReactNode } from 'react'
import { Link, useParams } from 'react-router-dom'
import toast from 'react-hot-toast'
import {
  getClientById, getPaymentsByClient, getReservationsByClient, getSessionReportsByClient,
} from '../../services/firestore'
import { deleteTreatment, getConsents, getTreatmentsByClient } from '../../services/clinical'
import { getClientPackages } from '../../services/packages'
import { useAuth } from '../../context/AuthContext'
import { useLoader, messageFor } from '../../hooks/useLoader'
import { useBasePath } from '../../hooks/useBasePath'
import PageHeader from '../../components/ui/PageHeader'
import StatCard from '../../components/ui/StatCard'
import StatusBadge from '../../components/ui/StatusBadge'
import DataTable from '../../components/ui/DataTable'
import EmptyState from '../../components/ui/EmptyState'
import Tabs, { type TabItem } from '../../components/ui/Tabs'
import { BranchPill } from '../../components/ui/Pills'
import { useConfirm } from '../../components/ui/ConfirmDialog'
import { LoadingBlock, ErrorState } from '../../components/ui/Feedback'
import { Button } from '../../components/ui/Form'
import ClientPackagesPanel from '../../components/packages/ClientPackagesPanel'
import { useBookingDesk, useBookingsSaved } from '../../components/desk/bookingDesk'
import { useCancelBooking } from '../../components/desk/useCancelBooking'
import CloseSessionSheet from '../../components/session/CloseSessionSheet'
import BalanceSplit from '../../components/clinical/BalanceSplit'
import ClientFormModal from '../../components/clinical/ClientFormModal'
import ConsentCard from '../../components/clinical/ConsentCard'
import ConsentModal from '../../components/clinical/ConsentModal'
import MedicalProfileForm from '../../components/clinical/MedicalProfileForm'
import PhotoCompare from '../../components/clinical/PhotoCompare'
import ReportBody from '../../components/clinical/ReportBody'
import SafetyAlerts from '../../components/clinical/SafetyAlerts'
import { SOURCE_LABELS } from '../../components/clinical/sources'
import TreatmentCard from '../../components/clinical/TreatmentCard'
import TreatmentForm from '../../components/clinical/TreatmentForm'
import {
  FITZPATRICK, MEDICAL_FLAGS, balanceOwed, packageDue, reactionLabel, type TreatmentSheet,
} from '../../utils/clinical'
import {
  formatDateAr, formatDateShort, formatMoney, formatTime, toDate, toNumber, todayISO,
} from '../../utils/formatters'
import { BRANCHES, asBranch, branchOfReservation, branchShort } from '../../utils/branches'
import { isExpired, sessionsLeft } from '../../utils/packages'
import { dueOf, isPriced, methodLabel, signedAmount, sumPayments } from '../../utils/pricing'
import { isLive } from '../../utils/status'
import { C } from '../../theme'
import type { Client, Payment, Reservation, SessionReport } from '../../types'

type Tab = 'overview' | 'visits' | 'laser' | 'medical' | 'packages' | 'consents' | 'payments'

export default function PatientFile() {
  const { clientId = '' } = useParams()
  // Keyed: moving between two patients must not carry a tab or a form across.
  return <FileView key={clientId} clientId={clientId} />
}

function FileView({ clientId }: { clientId: string }) {
  const base = useBasePath()
  const openBooking = useBookingDesk()
  const bookingsSaved = useBookingsSaved()
  const { role, userProfile, can } = useAuth()
  const isPartner = role === 'admin' || role === 'super_admin'
  const { confirm, dialog } = useConfirm()
  const [tab, setTab] = useState<Tab>('overview')
  const [open, setOpen] = useState<'edit' | 'medical' | 'consent' | null>(null)
  const [sheet, setSheet] = useState<{ record: TreatmentSheet | null; reservation?: Reservation } | null>(null)
  const [deleting, setDeleting] = useState<string | null>(null)

  const { data, loading, error, reload } = useLoader(async () => {
    const client = await getClientById(clientId) as Client | null
    if (!client || client.deleted_at) throw new Error('ملف العميلة مش موجود')
    const [reservations, reports, payments, treatments, consents, packages] = await Promise.all([
      getReservationsByClient(clientId),
      // The partners' notes: the rules refuse them to the desk.
      isPartner ? getSessionReportsByClient(clientId) : [],
      getPaymentsByClient(clientId),
      getTreatmentsByClient(clientId),
      getConsents(clientId),
      getClientPackages(clientId),
    ])
    return { client, reservations, reports, payments, treatments, consents, packages }
  }, [clientId, isPartner, bookingsSaved])

  const [collecting, setCollecting] = useState<Reservation | null>(null)
  const { askCancel, cancelDialog } = useCancelBooking(reload)

  const stats = useMemo(() => {
    if (!data) return null
    const live = data.reservations.filter(isLive)
    const paid = Object.fromEntries(BRANCHES.map(b =>
      [b, sumPayments(data.payments.filter(p => asBranch(p.branch) === b))]
    )) as Record<(typeof BRANCHES)[number], number>
    return {
      visits: live.length,
      done: live.filter(r => r.status === 'completed').length,
      paid,
      due: balanceOwed(data.reservations, data.packages),
      sessionsLeft: data.packages
        .filter(p => p.status === 'active' && !isExpired(p))
        .reduce((s, p) => s + sessionsLeft(p), 0),
    }
  }, [data])

  const backLink = (
    <Link to={`${base}/patients`} className="text-sm mb-3 inline-block" style={{ color: C.primary }}>
      → رجوع لقائمة العميلات
    </Link>
  )

  // A reload after a save keeps the page up rather than blanking it.
  if (error) return <div dir="rtl">{backLink}<ErrorState message={error} onRetry={reload} /></div>
  if (loading && !data) return <div dir="rtl">{backLink}<LoadingBlock /></div>
  if (!data || !stats) return <div dir="rtl">{backLink}<ErrorState message="ملف العميلة مش موجود" onRetry={reload} /></div>

  const { client, reservations, reports, payments, treatments, consents, packages } = data

  function saved() {
    setOpen(null)
    setSheet(null)
    reload()
  }

  function changeTab(next: Tab) {
    // Selling or collecting on a package moves what she owes up top.
    if (tab === 'packages') reload()
    setTab(next)
  }

  async function removeSheet(t: TreatmentSheet) {
    const ok = await confirm({
      title: 'تمسحي شيت الليزر ده؟',
      message: `جلسة ${formatDateAr(t.date)}. الضربات هتفضل محسوبة على عداد الجهاز، والمتابعة المربوطة بالشيت هتتلغي.`,
      confirmLabel: 'امسحي الشيت', danger: true,
    })
    if (!ok) return
    setDeleting(t.id)
    try {
      await deleteTreatment(t.id, userProfile)
      toast.success('تم مسح الشيت')
      reload()
    } catch (err) {
      toast.error(messageFor(err))
    } finally {
      setDeleting(null)
    }
  }

  const allTabs: TabItem<Tab>[] = [
    { value: 'overview', label: 'نظرة عامة' },
    { value: 'visits', label: 'الزيارات', count: reservations.length },
    { value: 'laser', label: 'جلسات الليزر', count: treatments.length },
    { value: 'medical', label: 'الملف الطبي' },
    { value: 'packages', label: 'الباكدجات' },
    { value: 'consents', label: 'الموافقات', count: consents.filter(c => !c.revoked_at).length },
    { value: 'payments', label: 'الدفعات', count: payments.length },
  ]

  // The desk opens this mid-call: who she is, when she's coming, what's left.
  // Sheets and consents are done from «يوم العيادة», beside the visit itself.
  const tabs = isPartner ? allTabs
    : allTabs.filter(t => ['overview', 'visits', 'medical', 'packages'].includes(t.value))

  const today = todayISO()
  const upcoming = reservations
    .filter(r => r.date >= today && (r.status === 'confirmed' || r.status === 'pending'))
    .sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`))

  // The same rule as «تحصيل» on the clinic day: closed at a price, not paid in full.
  const owed = reservations.filter(r => isLive(r) && r.status !== 'pending' && r.date <= today && dueOf(r) > 0)
  const packagesOwed = packages.reduce((s, p) => s + packageDue(p), 0)

  // Laser visits that happened and still have no sheet.
  const missingSheets = reservations.filter(r =>
    r.status === 'completed' && branchOfReservation(r) === 'laser' &&
    !treatments.some(t => t.reservation_id === r.id))
  const firstBefore = [...treatments].reverse().find(t => t.photos_before?.length)
  const lastAfter = treatments.find(t => t.photos_after?.length)

  return (
    <div dir="rtl">
      <PageHeader
        back={backLink}
        title={client.name}
        // Isolated, or the «+» jumps to the wrong end in a right-to-left line.
        subtitle={`\u2066${client.phone}\u2069`}
        action={
          <div className="flex flex-wrap gap-2">
            {can('booking') && <Button onClick={() => openBooking({ prefill: { clientId } })}>+ حجز جديد</Button>}
            {can('clients') && <Button variant="outline" onClick={() => setOpen('edit')}>تعديل البيانات</Button>}
          </div>
        }
      />

      <SafetyAlerts medical={client.medical} onEdit={can('clinical') ? () => setOpen('medical') : undefined} className="mb-4" />

      <div className="mb-5"><Tabs tabs={tabs} value={tab} onChange={changeTab} /></div>

      {tab === 'overview' && (
        <div className="space-y-6">
          <Card title={upcoming.length > 1 ? `المواعيد الجاية (${upcoming.length})` : 'الميعاد الجاي'}>
            {upcoming.length === 0 ? <p className="text-sm text-gray-500">مالهاش ميعاد جاي</p> : (
              <ul className="space-y-2">
                {upcoming.map(r => (
                  <li key={r.id} className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="font-semibold">{r.date === today ? 'النهاردة' : formatDateAr(r.date)} · {formatTime(r.time)}</span>
                    <span className="text-gray-500">{r.service_name || 'خدمة'}</span>
                    <StatusBadge status={r.status} />
                    <span className="ms-auto flex gap-2">
                      {can('booking') && <Button size="sm" variant="outline" onClick={() => openBooking({ target: r })}>تعديل الميعاد</Button>}
                      {can('cancel') && <Button size="sm" variant="ghost" style={{ color: C.red }} onClick={() => { void askCancel(r) }}>إلغاء</Button>}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {(owed.length > 0 || packagesOwed > 0) && (
            <Card title="فلوس لسه عليها">
              <ul className="space-y-2">
                {owed.map(r => (
                  <li key={r.id} className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="font-semibold">{formatDateShort(r.date)}</span>
                    <span className="text-gray-500">{r.service_name || 'خدمة'}</span>
                    {can('collect')
                      ? <Button size="sm" className="ms-auto" onClick={() => setCollecting(r)}>تحصيل {formatMoney(dueOf(r))}</Button>
                      : <span className="ms-auto font-semibold" style={{ color: C.amber }}>{formatMoney(dueOf(r))}</span>}
                  </li>
                ))}
                {packagesOwed > 0 && (
                  <li className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="font-semibold">الباكدجات</span>
                    <span className="text-gray-500">باقي {formatMoney(packagesOwed)}</span>
                    <Button size="sm" variant="outline" className="ms-auto" onClick={() => changeTab('packages')}>افتحي الباكدجات</Button>
                  </li>
                )}
              </ul>
            </Card>
          )}

          <div className={`grid grid-cols-2 gap-3 sm:gap-4 ${isPartner ? 'lg:grid-cols-4' : 'lg:grid-cols-3'}`}>
            <StatCard label="عدد الزيارات" value={stats.visits} icon="📅" hint={`${stats.done} جلسة خلصت`} />
            <StatCard label="جلسات فاضلة في الباكدجات" value={stats.sessionsLeft} icon="🎁" />
            {isPartner && <Money label="إجمالي المدفوع" amounts={stats.paid} color={C.green} />}
            <Money label="المتبقي عليها" amounts={stats.due} color={stats.due.total > 0 ? C.amber : C.green} />
          </div>

          <Card title="بيانات العميلة">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <Detail label="السن" value={client.age ? `${client.age} سنة` : '—'} />
              <Detail label="نوع البشرة" value={client.skin_type || (client.medical?.fitzpatrick ? `فيتزباتريك ${client.medical.fitzpatrick}` : '—')} />
              <Detail label="عرفت عننا من" value={SOURCE_LABELS[client.source ?? ''] ?? client.source ?? '—'} />
              <Detail label="الملف اتفتح" value={toDate(client.created_at)?.toLocaleDateString('ar-EG-u-nu-latn') ?? '—'} />
            </div>
            {client.notes && <div className="mt-4"><Block label="ملاحظات عامة">{client.notes}</Block></div>}
          </Card>

          {treatments[0] && (
            <div>
              <SectionTitle>آخر جلسة ليزر</SectionTitle>
              <TreatmentCard sheet={treatments[0]} />
            </div>
          )}
          {reservations[0] && (
            <div>
              <SectionTitle>آخر زيارة</SectionTitle>
              <Visits reservations={[reservations[0]]} reports={reports} payments={payments} total={reservations.length} />
            </div>
          )}
        </div>
      )}

      {tab === 'visits' && (
        <Visits reservations={reservations} reports={reports} payments={payments} total={reservations.length} orphans />
      )}

      {tab === 'laser' && (
        <div className="space-y-4">
          <div className="flex justify-end">
            <Button size="sm" onClick={() => setSheet({ record: null })}>+ شيت ليزر من غير حجز</Button>
          </div>
          {missingSheets.length > 0 && (
            <Card title={`جلسات خلصت من غير شيت (${missingSheets.length})`}>
              <div className="flex flex-wrap gap-2">
                {missingSheets.slice(0, 12).map(r => (
                  <Button key={r.id} size="sm" variant="outline" onClick={() => setSheet({ record: null, reservation: r })}>
                    {formatDateShort(r.date)} — سجّلي الشيت
                  </Button>
                ))}
              </div>
            </Card>
          )}
          {firstBefore && lastAfter && firstBefore.id !== lastAfter.id && (
            <Card title={`من أول جلسة (${formatDateShort(firstBefore.date)}) لآخر جلسة (${formatDateShort(lastAfter.date)})`}>
              <PhotoCompare before={firstBefore.photos_before} after={lastAfter.photos_after} />
            </Card>
          )}
          {treatments.length === 0
            ? <EmptyState icon="✨" title="مفيش جلسات ليزر مسجلة" description="إعدادات الجهاز ورد فعل البشرة لكل جلسة هيظهروا هنا" />
            : (
              <DataTable
                rows={treatments} getRowId={t => t.id} openId={treatments[0].id}
                renderDetail={t => (
                  <TreatmentCard
                    sheet={t}
                    onEdit={() => setSheet({ record: t })}
                    onDelete={isPartner && deleting !== t.id ? () => { void removeSheet(t) } : undefined}
                  />
                )}
                columns={[
                  { id: 'n', label: 'الجلسة', width: 90, render: t => <b style={{ color: C.primary }}>{t.session_number || '—'}</b> },
                  { id: 'date', label: 'التاريخ', width: 140, render: t => <span className="whitespace-nowrap">{formatDateShort(t.date)}</span> },
                  { id: 'areas', label: 'المناطق', render: t => t.areas.map(a => a.area).join('، ') || '—' },
                  { id: 'device', label: 'الجهاز', width: 150, render: t => t.device_name || '—' },
                  { id: 'shots', label: 'الضربات', width: 100, render: t => t.total_shots.toLocaleString('ar-EG-u-nu-latn') },
                  { id: 'reaction', label: 'رد الفعل', width: 140, render: t => reactionLabel(t.reaction) },
                ]}
              />
            )}
        </div>
      )}

      {tab === 'medical' && <Medical client={client} onEdit={can('clinical') ? () => setOpen('medical') : undefined} />}

      {tab === 'packages' && <ClientPackagesPanel client={client} />}

      {tab === 'consents' && (
        <div className="space-y-3">
          <div className="flex justify-end"><Button size="sm" onClick={() => setOpen('consent')}>+ موافقة جديدة</Button></div>
          {consents.length === 0
            ? <EmptyState icon="✍️" title="مفيش موافقات موقعة" description="خليها توقّع على الموافقة قبل أول جلسة" />
            : (
              <DataTable
                rows={consents} getRowId={c => c.id}
                renderDetail={c => <ConsentCard consent={c} onRevoked={isPartner ? reload : undefined} />}
                columns={[
                  { id: 'title', label: 'الموافقة', render: c => <span className="font-semibold">{c.title}</span> },
                  { id: 'signer', label: 'وقّع', width: 180, render: c => c.signer_name },
                  { id: 'date', label: 'التاريخ', width: 140, render: c => <span className="whitespace-nowrap">{formatDateShort(c.signed_date)}</span> },
                  {
                    id: 'state', label: 'الحالة', width: 110,
                    render: c => <b style={{ color: c.revoked_at ? C.red : C.green }}>{c.revoked_at ? 'اتلغت' : 'سارية ✓'}</b>,
                  },
                ]}
              />
            )}
        </div>
      )}

      {tab === 'payments' && <PaymentList payments={payments} reservations={reservations} packageNames={new Map(packages.map(p => [p.id, p.name]))} />}

      {open === 'edit' && <ClientFormModal client={client} onClose={() => setOpen(null)} onSaved={saved} />}
      {open === 'medical' && <MedicalProfileForm client={client} onClose={() => setOpen(null)} onSaved={saved} />}
      {open === 'consent' && <ConsentModal client={client} onClose={() => setOpen(null)} onSaved={saved} />}
      {sheet && (
        <TreatmentForm
          clientId={client.id} clientName={client.name} reservation={sheet.reservation} record={sheet.record}
          onClose={() => setSheet(null)} onSaved={saved}
        />
      )}
      <CloseSessionSheet
        reservation={collecting} onClose={() => setCollecting(null)}
        onSaved={() => { setCollecting(null); reload() }}
      />
      {cancelDialog}
      {dialog}
    </div>
  )
}

// ─── Visits ──────────────────────────────────────────────────────────────────

function Visits({ reservations, reports, payments, total, orphans }: {
  reservations: Reservation[]
  reports: SessionReport[]
  payments: Payment[]
  total: number
  /** Also list reports whose booking is gone. */
  orphans?: boolean
}) {
  const loose = orphans ? reports.filter(rep => !reservations.some(r => r.id === rep.reservation_id)) : []
  if (reservations.length === 0 && loose.length === 0) {
    return <EmptyState icon="📋" title="مفيش زيارات مسجلة" description="أول ما تحجز جلسة هتظهر هنا بكل تفاصيلها" />
  }
  return (
    <div className="space-y-3">
      {reservations.length > 0 && (
        <DataTable
          paginated={reservations.length > 1} rows={reservations} getRowId={r => r.id} openId={reservations[0].id}
          rowSx={r => (isLive(r) ? undefined : { opacity: 0.6 })}
          renderDetail={r => (
            <VisitDetail
              r={r} reports={reports.filter(rep => rep.reservation_id === r.id)}
              payments={payments.filter(p => p.reservation_id === r.id)}
            />
          )}
          columns={[
            {
              id: 'n', label: '#', width: 50,
              render: r => <b style={{ color: C.primary }}>{total - reservations.indexOf(r)}</b>,
            },
            {
              id: 'date', label: 'المعاد', width: 190,
              render: r => <span className="whitespace-nowrap">{formatDateShort(r.date)} · {formatTime(r.time)}</span>,
            },
            { id: 'service', label: 'الخدمة', render: r => <span className="font-semibold">{r.service_name || 'خدمة'}</span> },
            { id: 'branch', label: 'الفرع', width: 90, render: r => <BranchPill branch={branchOfReservation(r)} /> },
            {
              id: 'status', label: 'الحالة', width: 190,
              render: r => (
                <span className="flex flex-wrap gap-1.5">
                  <StatusBadge status={r.status} />
                  {isPriced(r) && !r.package_id && <StatusBadge status={r.payment_status ?? 'unpaid'} />}
                </span>
              ),
            },
            {
              id: 'price', label: 'السعر', width: 110,
              render: r => (
                <span className="font-bold whitespace-nowrap" style={{ color: C.primary }}>
                  {r.package_id ? 'باكدچ' : isPriced(r) ? formatMoney(toNumber(r.price_at_booking)) : '—'}
                </span>
              ),
            },
          ]}
        />
      )}
      {loose.length > 0 && (
        <div className="pt-5 space-y-3">
          <SectionTitle>تقارير مش مربوطة بحجز ({loose.length})</SectionTitle>
          <DataTable
            rows={loose} getRowId={rep => rep.id} rowsPerPageOptions={[5, 10, 25]}
            renderDetail={rep => <ReportBody report={rep} />}
            columns={[
              { id: 'date', label: 'التاريخ', width: 150, render: rep => toDate(rep.session_date)?.toLocaleDateString('ar-EG-u-nu-latn') ?? '—' },
              { id: 'diagnosis', label: 'التشخيص', render: rep => <span className="text-gray-600 line-clamp-1">{rep.diagnosis || '—'}</span> },
            ]}
          />
        </div>
      )}
    </div>
  )
}

function VisitDetail({ r, reports, payments }: { r: Reservation; reports: SessionReport[]; payments: Payment[] }) {
  const total = toNumber(r.price_at_booking)
  const due = dueOf(r)
  const hasDetail = reports.length > 0 || payments.length > 0 || !!r.notes || isPriced(r) || !!r.cancel_reason

  return (
        <div className="pt-1 space-y-4">
          {r.notes && <Block label="ملاحظات الحجز">{r.notes}</Block>}
          {r.cancel_reason && <Block label="سبب الإلغاء">{r.cancel_reason}</Block>}
          {isPriced(r) && (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-sm">
              {r.package_id
                ? <Detail label="اتحسبت من باكدچ" value={r.package_name || '—'} />
                : <Detail label="الإجمالي" value={formatMoney(total)} />}
              {toNumber(r.discount) > 0 && (
                <Detail label="خصم" value={`${formatMoney(r.discount)}${r.discount_reason ? ` — ${r.discount_reason}` : ''}`} />
              )}
              {r.performed_by_name && <Detail label="عملت الجلسة" value={r.performed_by_name} />}
            </div>
          )}
          {reports.map(rep => (
            <div key={rep.id}>
              <p className="text-xs font-semibold mb-2" style={{ color: C.primary }}>تقرير الجلسة</p>
              <ReportBody report={rep} />
            </div>
          ))}
          {payments.length > 0 && (
            <div>
              <p className="text-xs font-semibold mb-2" style={{ color: C.primary }}>الدفعات</p>
              <div className="space-y-1.5">{payments.map(p => <PaymentRow key={p.id} p={p} />)}</div>
            </div>
          )}
          {due > 0 && (
            <div className="flex justify-between text-sm px-3 font-semibold" style={{ color: '#B45309' }}>
              <span>المتبقي</span><span>{formatMoney(due)}</span>
            </div>
          )}
          {!hasDetail && <p className="text-sm text-gray-400">مفيش تفاصيل إضافية مسجلة على الزيارة دي</p>}
        </div>
  )
}

// ─── Medical ─────────────────────────────────────────────────────────────────

function Medical({ client, onEdit }: { client: Client; onEdit?: () => void }) {
  const m = client.medical
  if (!m) {
    return (
      <EmptyState
        icon="🩺" title="الملف الطبي لسه فاضي" description="اسأليها عن الحمل والأدوية والأمراض قبل أول جلسة"
        action={onEdit && <Button onClick={onEdit}>املي الملف الطبي</Button>}
      />
    )
  }
  const skin = FITZPATRICK.find(f => f.value === m.fitzpatrick)
  const updated = toDate(m.updated_at)
  return (
    <Card title="الملف الطبي" action={onEdit && <Button size="sm" variant="outline" onClick={onEdit}>تحديث</Button>}>
      <div className="space-y-4">
        <p className="text-xs text-gray-500">
          آخر تحديث {updated?.toLocaleDateString('ar-EG-u-nu-latn') ?? 'مش معروف'}{m.updated_by_name && ` · ${m.updated_by_name}`}
        </p>
        <Detail label="نوع البشرة (فيتزباتريك)" value={skin ? `${skin.label} — ${skin.description}` : 'مش متحدد'} />
        <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {MEDICAL_FLAGS.map(f => (
            <li
              key={f.key} className="flex justify-between gap-3 rounded-xl px-3 py-2 text-sm"
              style={m[f.key] ? { backgroundColor: '#FEF2F2', color: '#991B1B', fontWeight: 600 } : { backgroundColor: C.bg }}
            >
              <span>{f.label}</span><span className="shrink-0">{m[f.key] ? 'أيوه' : 'لأ'}</span>
            </li>
          ))}
        </ul>
        <Block label="حساسية">{m.allergies || 'مفيش'}</Block>
        <Block label="أدوية بتاخدها">{m.current_medications || 'مفيش'}</Block>
        <Block label="أمراض مزمنة">{m.chronic_conditions || 'مفيش'}</Block>
      </div>
    </Card>
  )
}

// ─── Payments ────────────────────────────────────────────────────────────────

function PaymentList({ payments, reservations, packageNames }: {
  payments: Payment[]; reservations: Reservation[]; packageNames: Map<string, string>
}) {
  if (payments.length === 0) return <EmptyState icon="💰" title="مفيش دفعات مسجلة" />
  const what = (p: Payment) => {
    if (p.package_id) return `باكدچ «${packageNames.get(p.package_id) ?? ''}»`
    const r = reservations.find(x => x.id === p.reservation_id)
    return r ? `${r.service_name || 'خدمة'} · ${formatDateShort(r.date)}` : ''
  }
  return (
    <div className="space-y-6">
      {BRANCHES.map(b => {
        const mine = payments.filter(p => asBranch(p.branch) === b)
        return mine.length > 0 && (
          <section key={b}>
            <SectionTitle>{branchShort(b)} — الصافي {formatMoney(sumPayments(mine))}</SectionTitle>
            <DataTable
              rows={mine} getRowId={p => p.id}
              columns={[
                { id: 'date', label: 'التاريخ', width: 140, sortValue: p => p.date, render: p => <span className="whitespace-nowrap">{formatDateShort(p.date)}</span> },
                { id: 'what', label: 'على إيه', render: p => <span className="text-gray-600">{what(p) || '—'}</span> },
                { id: 'method', label: 'طريقة الدفع', width: 140, render: p => <span className="whitespace-nowrap">{methodLabel(p.method)}</span> },
                {
                  id: 'amount', label: 'المبلغ', width: 130, sortValue: signedAmount,
                  render: p => (
                    <span className="font-semibold whitespace-nowrap" style={{ color: p.kind === 'refund' ? C.red : C.green }}>
                      {formatMoney(signedAmount(p))}{p.kind === 'refund' && ' · استرداد'}
                    </span>
                  ),
                },
                { id: 'note', label: 'ملاحظة', render: p => <span className="text-xs text-gray-500 wrap-break-word">{p.note || '—'}</span> },
              ]}
            />
          </section>
        )
      })}
    </div>
  )
}

function PaymentRow({ p }: { p: Payment }) {
  const refund = p.kind === 'refund'
  return (
    <div className="flex items-start justify-between gap-3 text-sm rounded-xl px-3 py-2" style={{ backgroundColor: C.bg }}>
      <div className="min-w-0">
        <p className="text-gray-600">{formatDateShort(p.date)} · {methodLabel(p.method)}{refund && ' · استرداد'}</p>
        {p.note && <p className="text-xs text-gray-400 wrap-break-word">{p.note}</p>}
      </div>
      <span className="font-semibold shrink-0" style={{ color: refund ? C.red : C.green }}>{formatMoney(signedAmount(p))}</span>
    </div>
  )
}

// ─── Bits ────────────────────────────────────────────────────────────────────

/** One figure when the money is all in one line, both of them when it isn't. */
function Money({ label, amounts, color }: { label: string; amounts: { laser: number; consult: number }; color: string }) {
  const both = amounts.laser !== 0 && amounts.consult !== 0
  return (
    <div className="bg-white rounded-2xl p-4 sm:p-5 shadow-sm border" style={{ borderColor: C.primarySoft }}>
      <p className="text-xs sm:text-sm text-gray-500 mb-2">💰 {label}</p>
      <p className={`font-bold wrap-break-word ${both ? 'text-sm sm:text-base' : 'text-xl sm:text-2xl'}`} style={{ color }}>
        {both ? <BalanceSplit balance={amounts} /> : formatMoney(amounts.laser || amounts.consult)}
      </p>
      {!both && amounts.consult !== 0 && <p className="text-xs text-gray-400 mt-1">كشف</p>}
      {!both && amounts.laser !== 0 && <p className="text-xs text-gray-400 mt-1">ليزر</p>}
    </div>
  )
}

function SectionTitle({ children }: { children: ReactNode }) {
  return <h2 className="text-sm font-bold mb-3" style={{ color: C.primary }}>{children}</h2>
}

function Card({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="bg-white rounded-2xl p-4 sm:p-5 border shadow-sm" style={{ borderColor: C.primarySoft }}>
      <div className="flex items-center justify-between gap-3 mb-4">
        <h2 className="text-sm font-bold" style={{ color: C.primary }}>{title}</h2>
        {action}
      </div>
      {children}
    </section>
  )
}

function Block({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <p className="text-xs text-gray-400 mb-1">{label}</p>
      <p className="text-sm bg-gray-50 rounded-xl p-3 leading-relaxed whitespace-pre-line">{children}</p>
    </div>
  )
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-gray-400 mb-1">{label}</p>
      <p className="text-sm font-medium wrap-break-word">{value}</p>
    </div>
  )
}
