import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import { getClientCount, getExpenses, getPayments, getReservations } from '../../services/firestore'
import { getContactRequests } from '../../services/contactRequests'
import { getDevices } from '../../services/devices'
import { getInventory } from '../../services/inventory'
import { getDueFollowUps, getExpiringPackages, getUnsettledPackages } from '../../services/insights'
import { useAuth } from '../../context/AuthContext'
import { useLoader } from '../../hooks/useLoader'
import { useBasePath } from '../../hooks/useBasePath'
import { useBookingDesk, useBookingsSaved } from '../../components/desk/bookingDesk'
import PageHeader from '../../components/ui/PageHeader'
import StatCard from '../../components/ui/StatCard'
import StatusBadge from '../../components/ui/StatusBadge'
import { BranchPill } from '../../components/ui/Pills'
import { LoadingBlock, ErrorState } from '../../components/ui/Feedback'
import { attentionItems } from '../../utils/attention'
import { BRANCHES, BRANCH_INFO, asBranch, branchOfReservation } from '../../utils/branches'
import {
  formatDateAr, formatMoney, formatMonthAr, formatTime, monthKey, todayISO, toNumber,
} from '../../utils/formatters'
import { isPriced, sumPayments } from '../../utils/pricing'
import { isLive } from '../../utils/status'
import { roundMoney } from '../../utils/validators'
import { C } from '../../theme'

/** The side sources: any of them may fail without taking the page down with it. */
async function loadExtras() {
  const failed: string[] = []
  const attempt = async <T,>(name: string, load: () => Promise<T>): Promise<T | null> => {
    try {
      return await load()
    } catch (err) {
      console.error(`Dashboard (${name}):`, err)
      failed.push(name)
      return null
    }
  }
  const [unsettled, owingPackages, expiringPackages, followUps, devices, stock, clients, contacts] = await Promise.all([
    // Asked by payment status, not by date: a debt from last spring is still one.
    attempt('الحجوزات المفتوحة والمديونيات', () => getReservations({ unsettled: true })),
    attempt('مديونيات الباكدجات', getUnsettledPackages),
    attempt('الباكدجات اللي قربت تنتهي', () => getExpiringPackages()),
    attempt('المتابعات', () => getDueFollowUps()),
    attempt('الأجهزة', getDevices),
    attempt('المخزون', getInventory),
    attempt('عدد العميلات', getClientCount),
    attempt('رسايل الموقع', getContactRequests),
  ])
  return { unsettled, owingPackages, expiringPackages, followUps, devices, stock, clients, contacts, failed }
}

const QUICK = [
  { to: '/clinic-day', label: 'يوم العيادة', icon: '🩺' },
  { to: '/patients', label: 'ملف عميلة', icon: '👤' },
  { to: '/cash', label: 'تقفيل الدرج', icon: '🧾' },
  { to: '/analytics', label: 'التقارير', icon: '📊' },
]

const tones = {
  warn: { backgroundColor: '#FFF7ED', borderColor: '#FDBA74', color: '#9A3412' },
  alert: { backgroundColor: '#FEF2F2', borderColor: '#FECACA', color: '#991B1B' },
}

export default function Dashboard() {
  const { userProfile } = useAuth()
  const base = useBasePath()
  const openBooking = useBookingDesk()
  const saved = useBookingsSaved()
  const today = todayISO()
  const month = monthKey()

  const { data, error, reload } = useLoader(async () => {
    const [todays, payments, expenses, extras] = await Promise.all([
      getReservations({ date: today }),
      getPayments({ from: `${month}-01`, to: today }),
      getExpenses({ month }),
      loadExtras(),
    ])
    return { todays, payments, expenses, extras }
  }, [today, saved])

  const view = useMemo(() => {
    if (!data) return null
    const visits = data.todays.filter(isLive).sort((a, b) => (a.time ?? '').localeCompare(b.time ?? ''))
    return {
      visits,
      items: attentionItems(data.extras),
      // Two sets of books, so two sets of figures — never one total over both.
      money: BRANCHES.map(branch => {
        const payments = data.payments.filter(p => asBranch(p.branch) === branch)
        const revenue = sumPayments(payments)
        const spent = roundMoney(data.expenses
          .filter(e => asBranch(e.branch) === branch)
          .reduce((s, e) => s + toNumber(e.amount), 0))
        return {
          branch, revenue, spent, net: roundMoney(revenue - spent),
          today: sumPayments(payments.filter(p => p.date === today)),
        }
      }),
    }
  }, [data, today])

  if (error) return <ErrorState message={error} onRetry={reload} />
  if (!data || !view) return <LoadingBlock />

  const { clients, failed } = data.extras
  const done = view.visits.filter(r => r.status === 'completed').length

  return (
    <div>
      <PageHeader title={`أهلاً ${userProfile?.name ?? ''} 🌸`} subtitle={formatDateAr(today)} />

      <nav aria-label="اختصارات" className="flex gap-2 overflow-x-auto pb-1 mb-5">
        <button
          type="button" onClick={() => openBooking()}
          className="lg:hidden shrink-0 rounded-xl px-4 py-2.5 text-sm font-medium text-white" style={{ backgroundColor: C.primary }}
        >
          + حجز جديد
        </button>
        {QUICK.map(q => (
          <Link
            key={q.to}
            to={`${base}${q.to}`}
            className="shrink-0 rounded-xl border bg-white px-4 py-2.5 text-sm font-medium"
            style={{ borderColor: C.primarySoft, color: C.primary }}
          >
            <span aria-hidden>{q.icon}</span> {q.label}
          </Link>
        ))}
      </nav>

      <div className="grid grid-cols-2 gap-3 sm:gap-4 mb-4">
        <StatCard
          label="حجوزات النهاردة" value={view.visits.length.toLocaleString('ar-EG-u-nu-latn')} icon="📅"
          hint={`خلص منها ${done.toLocaleString('ar-EG-u-nu-latn')} — من غير الملغي واللي محضرتش`}
        />
        <StatCard label="ملفات العميلات" value={clients === null ? '—' : clients.toLocaleString('ar-EG-u-nu-latn')} icon="👥" color={C.gold} />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-6">
        {view.money.map(m => {
          const info = BRANCH_INFO[m.branch]
          return (
            <section key={m.branch} className="bg-white rounded-2xl border shadow-sm p-4 sm:p-5" style={{ borderColor: C.primarySoft }}>
              <h2 className="text-sm font-bold mb-3" style={{ color: info.color }}>{info.icon} حسابات {info.name}</h2>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
                <Figure label="تحصيل النهاردة" value={formatMoney(m.today)} />
                <Figure label={`تحصيل ${formatMonthAr(month)}`} value={formatMoney(m.revenue)} />
                <Figure label="مصاريف الشهر" value={formatMoney(m.spent)} />
                <Figure
                  label={m.net >= 0 ? 'صافي ربح الشهر' : 'صافي خسارة الشهر'}
                  value={formatMoney(Math.abs(m.net))} color={m.net >= 0 ? C.green : C.red}
                />
              </dl>
              <p className="text-xs text-gray-500 mt-3">التحصيل بعد خصم أي فلوس اترجعت.</p>
            </section>
          )
        })}
      </div>

      <section className="mb-6">
        <h2 className="text-sm font-bold mb-3" style={{ color: C.primary }}>محتاج منك حاجة</h2>
        {failed.length > 0 && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl px-4 py-3 mb-2 text-sm bg-gray-100 text-gray-700">
            <span>مقدرناش نحمّل: {failed.join('، ')}</span>
            <button onClick={reload} className="font-semibold underline">حاولي تاني</button>
          </div>
        )}
        {view.items.length === 0 ? (
          failed.length === 0 && (
            <p className="bg-white rounded-2xl border px-4 py-5 text-sm text-gray-600 text-center" style={{ borderColor: C.primarySoft }}>
              كله تمام — مفيش حاجة مستنياكي ✨
            </p>
          )
        ) : (
          <ul className="grid grid-cols-1 lg:grid-cols-2 gap-2">
            {view.items.map(i => (
              <li key={i.key}>
                <Link
                  to={`${base}${i.to}`}
                  className="flex items-center justify-between gap-3 h-full rounded-xl px-4 py-3 text-sm font-medium border"
                  style={tones[i.tone]}
                >
                  <span className="min-w-0 wrap-break-word"><span aria-hidden>{i.icon}</span> {i.text}</span>
                  <span aria-hidden>←</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="bg-white rounded-2xl border shadow-sm p-4 sm:p-5" style={{ borderColor: C.primarySoft }}>
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-sm font-bold" style={{ color: C.primary }}>مواعيد النهاردة</h2>
          <Link to={`${base}/reservations`} className="text-xs" style={{ color: C.primary }}>كل الحجوزات ←</Link>
        </div>

        {view.visits.length === 0 ? (
          <div className="text-center py-10">
            <p className="text-4xl mb-2" aria-hidden>🌙</p>
            <p className="text-sm text-gray-500">مفيش مواعيد النهاردة</p>
          </div>
        ) : (
          <div className="space-y-2.5">
            {view.visits.map(r => {
              const row = (
                <>
                  <p className="text-sm font-bold text-center min-w-14.5 shrink-0" style={{ color: C.primary }}>{formatTime(r.time)}</p>
                  <div className="flex-1 min-w-0">
                    <p className="font-medium text-sm truncate">{r.client_name || '—'}</p>
                    <p className="text-xs text-gray-500 truncate">{r.service_name || '—'}</p>
                    <BranchPill branch={branchOfReservation(r)} className="mt-1" />
                  </div>
                  <div className="text-end shrink-0">
                    <p className="text-sm font-semibold mb-1" style={{ color: C.gold }}>
                      {r.package_id ? 'باكدچ' : isPriced(r) ? formatMoney(r.price_at_booking) : '—'}
                    </p>
                    <StatusBadge status={r.status} />
                  </div>
                </>
              )
              const className = 'flex items-center gap-3 sm:gap-4 p-3 rounded-xl border transition-colors'
              const style = { borderColor: C.primarySoft }

              // Website requests have no patient file until the assistant confirms them
              return r.client_id ? (
                <Link key={r.id} to={`${base}/patients/${r.client_id}`} className={`${className} hover:bg-[#FDF6F0]/60`} style={style}>
                  {row}
                </Link>
              ) : (
                <div key={r.id} className={className} style={style}>{row}</div>
              )
            })}
          </div>
        )}
      </section>
    </div>
  )
}

function Figure({ label, value, color = C.text }: { label: string; value: string; color?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-gray-500">{label}</dt>
      <dd className="text-lg font-bold wrap-break-word" style={{ color }}>{value}</dd>
    </div>
  )
}
