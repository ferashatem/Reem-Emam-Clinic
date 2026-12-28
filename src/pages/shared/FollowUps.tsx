import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import toast from 'react-hot-toast'
import { getClinicSettings } from '../../services/firestore'
import { confirmReservation } from '../../services/booking'
import {
  createNoShowFollowUp, markFollowUpContacted, markReminded, markReviewAsked, settleFollowUp,
  watchFollowedNoShows, watchOpenFollowUps,
} from '../../services/followups'
import { useAuth } from '../../context/AuthContext'
import { useBasePath } from '../../hooks/useBasePath'
import { useLiveReservations } from '../../hooks/useLiveReservations'
import { messageFor, useLoader } from '../../hooks/useLoader'
import PageHeader from '../../components/ui/PageHeader'
import Tabs from '../../components/ui/Tabs'
import EmptyState from '../../components/ui/EmptyState'
import StatusBadge from '../../components/ui/StatusBadge'
import { BranchPill } from '../../components/ui/Pills'
import { ErrorState, LoadingBlock } from '../../components/ui/Feedback'
import { Button } from '../../components/ui/Form'
import { useConfirm } from '../../components/ui/ConfirmDialog'
import FollowUpFormModal from '../../components/desk/FollowUpFormModal'
import MessageRow from '../../components/desk/MessageRow'
import ReasonDialog from '../../components/desk/ReasonDialog'
import { bookingLink } from '../../components/desk/bookingLink'
import {
  addDaysISO, missedWithoutReturn, nextBookings, remindersFor, reviewCandidates, splitDue, wasReminded,
} from '../../utils/deskQueues'
import type { DeskReservation } from '../../utils/deskQueues'
import { branchOfReservation } from '../../utils/branches'
import { formatDateAr, formatDateShort, formatTime, todayISO } from '../../utils/formatters'
import {
  asMessageClinic, buildAfterCareMessage, buildNoShowMessage, buildRecallMessage, buildReminderMessage,
  buildReviewMessage, buildWhatsAppLink,
} from '../../utils/whatsapp'
import { C } from '../../theme'
import type { FollowUp } from '../../types'

type TabKey = 'tomorrow' | 'due' | 'missed' | 'review'

const MISSED_DAYS = 30
const REVIEW_DAYS = 7
const DUE_AHEAD_DAYS = 7

const DISMISS_REASONS = ['مش عايزة تكمل', 'مش بترد', 'الرقم غلط', 'خلصت جلساتها']

/** The two follow-up lists, kept open so a second desk's work shows up at once. */
function useFollowUps(since: string) {
  const [open, setOpen] = useState<FollowUp[] | null>(null)
  const [followed, setFollowed] = useState<Set<string> | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    const fail = (err: Error) => setError(messageFor(err))
    const stops = [
      watchOpenFollowUps(rows => { setOpen(rows); setError(null) }, fail),
      watchFollowedNoShows(since, setFollowed, fail),
    ]
    return () => stops.forEach(stop => stop())
  }, [since, tick])

  return {
    open, followed, error,
    reload: () => { setError(null); setTick(t => t + 1) },
  }
}

export default function FollowUps() {
  const { userProfile } = useAuth()
  const base = useBasePath()
  const { confirm, dialog } = useConfirm()
  const today = todayISO()
  const since = addDaysISO(today, -MISSED_DAYS)

  // One window covers every tab: who missed, who finished, and who comes next.
  const bookings = useLiveReservations({ from: since })
  const lists = useFollowUps(since)
  // Without it the messages still go out, under the clinic's usual name.
  const clinic = asMessageClinic(useLoader(() => getClinicSettings().catch(() => null)).data)

  const [tab, setTab] = useState<TabKey>('tomorrow')
  const [adding, setAdding] = useState(false)
  const [dismissing, setDismissing] = useState<FollowUp | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const rows = useMemo(() => (bookings.data ?? []) as DeskReservation[], [bookings.data])
  const tomorrow = useMemo(() => remindersFor(rows, addDaysISO(today, 1)), [rows, today])
  const missed = useMemo(
    () => missedWithoutReturn(rows, lists.followed ?? new Set(), since), [rows, lists.followed, since]
  )
  const reviews = useMemo(() => reviewCandidates(rows, addDaysISO(today, -REVIEW_DAYS)), [rows, today])
  const { due, later } = useMemo(
    () => splitDue(lists.open ?? [], addDaysISO(today, DUE_AHEAD_DAYS)), [lists.open, today]
  )
  const next = useMemo(() => nextBookings(rows, today), [rows, today])

  const error = bookings.error ?? lists.error
  const loading = bookings.loading || !lists.open || !lists.followed

  async function run(id: string, job: () => Promise<unknown>, done?: string): Promise<boolean> {
    if (busyId) return false
    setBusyId(id)
    try {
      await job()
      if (done) toast.success(done)
      return true
    } catch (err) {
      toast.error(messageFor(err))
      return false
    } finally {
      setBusyId(null)
    }
  }

  /** WhatsApp opens by itself from the link; this only remembers that it did. */
  const opened = (id: string, mark: () => Promise<unknown>) => {
    void run(id, mark, 'فتحتي الرسالة — متنسيش تدوسي إرسال في واتساب')
  }

  async function finish(f: FollowUp) {
    const ok = await confirm({
      title: 'المتابعة خلصت؟',
      message: `متابعة ${f.client_name} هتتقفل وتختفي من القايمة.`,
      confirmLabel: 'تم',
    })
    if (ok) await run(f.id, () => settleFollowUp({ id: f.id, to: 'done', actor: userProfile }), 'المتابعة اتقفلت ✅')
  }

  const visitLine = (r: DeskReservation) =>
    `${formatDateShort(r.date)} ${formatTime(r.time)} · ${r.service_name || 'خدمة'}`

  const reminderRow = (r: DeskReservation) => (
    <MessageRow
      key={r.id}
      title={r.client_name || 'بدون اسم'}
      phone={r.client_phone}
      badge={<><StatusBadge status={r.status} /><BranchPill branch={branchOfReservation(r)} /></>}
      lines={[
        `${formatTime(r.time)} · ${r.service_name || 'خدمة'}`,
        r.status === 'pending' && 'لسه طلب من الموقع — أكديه الأول',
      ]}
      // A reminder for a request nobody accepted would promise her a slot
      message={r.status === 'confirmed'
        ? buildReminderMessage({ clientName: r.client_name ?? '', date: r.date, time: r.time, serviceName: r.service_name, clinic })
        : null}
      opened={wasReminded(r)}
      busy={!!busyId}
      onOpened={() => opened(r.id, () => markReminded(r.id, wasReminded(r)))}
    >
      {r.status === 'pending' && (
        <Button
          size="sm" variant="success" disabled={!!busyId}
          onClick={() => run(r.id, () => confirmReservation(r, userProfile), 'تم تأكيد الحجز ✅')}
        >
          أكدي الحجز
        </Button>
      )}
    </MessageRow>
  )

  const followUpRow = (f: FollowUp) => {
    const booked = next.get(f.client_id)
    const late = f.due_date < today
    return (
      <MessageRow
        key={f.id}
        title={f.client_name || 'بدون اسم'}
        phone={f.client_phone}
        late={late}
        badge={late
          ? <Tag bg="#FFEDD5" color="#9A3412">متأخرة</Tag>
          : f.due_date === today ? <Tag bg="#FEF3C7" color="#92400E">النهاردة</Tag> : undefined}
        lines={[
          `${formatDateAr(f.due_date)} — ${f.reason}`,
          f.note && `ملاحظة: ${f.note}`,
          booked && (
            <span style={{ color: C.green }}>
              ✓ عندها حجز {formatDateShort(booked.date)} {formatTime(booked.time)}
            </span>
          ),
        ]}
        message={f.source === 'no_show'
          ? buildNoShowMessage({ clientName: f.client_name, clinic })
          : buildRecallMessage({ clientName: f.client_name, clinic })}
        opened={!!f.contacted_at}
        busy={!!busyId}
        onOpened={() => opened(f.id, () => markFollowUpContacted(f.id, !!f.contacted_at))}
      >
        <BookLink to={bookingLink(base, { clientId: f.client_id })} />
        <Button size="sm" variant="outline" disabled={!!busyId} onClick={() => finish(f)}>تم</Button>
        <Button size="sm" variant="ghost" disabled={!!busyId} onClick={() => setDismissing(f)}>تجاهل</Button>
      </MessageRow>
    )
  }

  function body(): ReactNode {
    if (error) {
      return <ErrorState message={error} onRetry={() => { bookings.reload(); lists.reload() }} />
    }
    if (loading) return <LoadingBlock />

    if (tab === 'tomorrow') {
      if (tomorrow.length === 0) return <EmptyState icon="🗓️" title="مفيش حجوزات بكرة" />
      return (
        <Sections
          waiting={tomorrow.filter(r => !wasReminded(r)).map(reminderRow)}
          done={tomorrow.filter(wasReminded).map(reminderRow)}
          allDone="كل حجوزات بكرة فتحتي رسايلها"
        />
      )
    }

    if (tab === 'due') {
      if (due.length + later.length === 0) {
        return <EmptyState icon="💬" title="مفيش متابعات مفتوحة" description="المتابعات بتيجي من شيت الجلسة، أو من «محضروش»، أو تضيفيها بإيدك" />
      }
      return (
        <>
          <Sections
            waiting={due.filter(f => !f.contacted_at).map(followUpRow)}
            done={due.filter(f => f.contacted_at).map(followUpRow)}
            allDone="مفيش متابعات مستحقة لسه متبعتلهاش"
          />
          {later.length > 0 && <Fold title={`بعد أكتر من أسبوع (${later.length})`}>{later.map(followUpRow)}</Fold>}
        </>
      )
    }

    if (tab === 'missed') {
      if (missed.length === 0) {
        return <EmptyState icon="👏" title="مفيش حد محضرش من غير متابعة" description={`آخر ${MISSED_DAYS} يوم`} />
      }
      return (
        <List>
          {missed.map(r => (
            <MessageRow
              key={r.id}
              title={r.client_name || 'بدون اسم'}
              phone={r.client_phone}
              badge={<BranchPill branch={branchOfReservation(r)} />}
              lines={[`محضرتش: ${visitLine(r)}`]}
              // The message is sent from the follow-up, where it's kept track of
              message={null}
              opened={false}
              busy={!!busyId}
              onOpened={() => {}}
            >
              <Button
                size="sm" disabled={!!busyId}
                onClick={() => run(r.id, () => createNoShowFollowUp({ reservationId: r.id, actor: userProfile }), 'المتابعة اتفتحت — هتلاقيها في «متابعة مستحقة»')}
              >
                افتحي متابعة
              </Button>
              <BookLink to={bookingLink(base, { clientId: r.client_id, branch: branchOfReservation(r), serviceId: r.service_id })} />
            </MessageRow>
          ))}
        </List>
      )
    }

    if (reviews.length === 0) {
      return <EmptyState icon="⭐" title="مفيش جلسات خلصت قريب" description={`آخر ${REVIEW_DAYS} أيام`} />
    }
    const reviewRow = (r: DeskReservation) => {
      const care = branchOfReservation(r) === 'laser'
        ? buildWhatsAppLink(r.client_phone, buildAfterCareMessage({ clientName: r.client_name ?? '', clinic }))
        : ''
      return (
        <MessageRow
          key={r.id}
          title={r.client_name || 'بدون اسم'}
          phone={r.client_phone}
          badge={<BranchPill branch={branchOfReservation(r)} />}
          lines={[visitLine(r)]}
          message={buildReviewMessage({ clientName: r.client_name, clinic })}
          opened={!!r.review_asked_at}
          busy={!!busyId}
          onOpened={() => opened(r.id, () => markReviewAsked(r.id, !!r.review_asked_at))}
        >
          {care && (
            <a
              href={care} target="_blank" rel="noopener noreferrer"
              className="px-3 py-2 rounded-xl text-xs font-medium border bg-white"
              style={{ borderColor: C.primarySoft, color: C.primary }}
            >
              تعليمات العناية
            </a>
          )}
        </MessageRow>
      )
    }
    return (
      <Sections
        waiting={reviews.filter(r => !r.review_asked_at).map(reviewRow)}
        done={reviews.filter(r => r.review_asked_at).map(reviewRow)}
        allDone="كل اللي خلصوا الأسبوع ده طلبتي تقييمهم"
      />
    )
  }

  const count = (n: number) => (loading || error ? undefined : n)

  return (
    <div dir="rtl">
      <PageHeader
        title="المتابعة والرسائل"
        subtitle="الزرار بيفتح واتساب والرسالة مكتوبة — الإرسال نفسه من عندك"
        action={<Button onClick={() => setAdding(true)}>+ متابعة جديدة</Button>}
      />
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'tomorrow', label: 'تأكيد بكرة', count: count(tomorrow.filter(r => !wasReminded(r)).length) },
          { value: 'due', label: 'متابعة مستحقة', count: count(due.filter(f => !f.contacted_at).length) },
          { value: 'missed', label: 'محضروش', count: count(missed.length) },
          { value: 'review', label: 'طلب تقييم', count: count(reviews.filter(r => !r.review_asked_at).length) },
        ]}
      />
      <div className="mt-5">{body()}</div>

      {adding && <FollowUpFormModal onClose={() => setAdding(false)} />}
      {dismissing && (
        <ReasonDialog
          title="تجاهل المتابعة"
          message={`متابعة ${dismissing.client_name} هتتقفل من غير ما نكمل معاها.`}
          label="السبب"
          suggestions={DISMISS_REASONS}
          confirmLabel="تجاهل"
          onClose={() => setDismissing(null)}
          onSubmit={note => run(dismissing.id, () => settleFollowUp({
            id: dismissing.id, to: 'dismissed', note, actor: userProfile,
          }), 'المتابعة اتقفلت')}
        />
      )}
      {dialog}
    </div>
  )
}

function List({ children }: { children: ReactNode }) {
  return <ul className="space-y-3">{children}</ul>
}

function Sections({ waiting, done, allDone }: { waiting: ReactNode[]; done: ReactNode[]; allDone: string }) {
  return (
    <>
      {waiting.length > 0
        ? <List>{waiting}</List>
        : <p className="text-sm text-center py-8" style={{ color: C.green }}>✓ {allDone}</p>}
      {done.length > 0 && <Fold title={`اتبعتلها — رسايل فتحتيها (${done.length})`}>{done}</Fold>}
    </>
  )
}

function Fold({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="mt-5">
      <summary className="cursor-pointer text-sm font-semibold mb-3" style={{ color: C.primary }}>{title}</summary>
      <List>{children}</List>
    </details>
  )
}

function Tag({ bg, color, children }: { bg: string; color: string; children: ReactNode }) {
  return (
    <span className="px-2 py-0.5 rounded-full text-xs font-medium" style={{ backgroundColor: bg, color }}>
      {children}
    </span>
  )
}

function BookLink({ to }: { to: string }) {
  return (
    <Link
      to={to}
      className="px-3 py-2 rounded-xl text-xs font-medium border bg-white"
      style={{ borderColor: C.primarySoft, color: C.primary }}
    >
      احجزي
    </Link>
  )
}
