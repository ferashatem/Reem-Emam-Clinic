import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import toast from 'react-hot-toast'
import { getClients, getPayments, getReservations } from '../../services/firestore'
import { archiveClient } from '../../services/clinical'
import { getAllClientPackages } from '../../services/packages'
import { useAuth } from '../../context/AuthContext'
import { messageFor, useLoader } from '../../hooks/useLoader'
import { useBasePath } from '../../hooks/useBasePath'
import PageHeader from '../../components/ui/PageHeader'
import EmptyState from '../../components/ui/EmptyState'
import { ErrorState } from '../../components/ui/Feedback'
import { Button } from '../../components/ui/Form'
import { useConfirm } from '../../components/ui/ConfirmDialog'
import RowMenu from '../../components/ui/RowMenu'
import DataTable, { type Column } from '../../components/ui/DataTable'
import BalanceSplit from '../../components/clinical/BalanceSplit'
import ClientFormModal from '../../components/clinical/ClientFormModal'
import Avatar from '@mui/material/Avatar'
import Box from '@mui/material/Box'
import Chip from '@mui/material/Chip'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import InputAdornment from '@mui/material/InputAdornment'
import SearchRounded from '@mui/icons-material/SearchRounded'
import { balanceOwed, matchesPerson, safetyAlerts } from '../../utils/clinical'
import { daysAgo, formatDateShort, formatMoney, todayISO } from '../../utils/formatters'
import { sumPayments } from '../../utils/pricing'
import { isLive } from '../../utils/status'
import { C } from '../../theme'
import type { Client, ClientPackage, Payment, Reservation } from '../../types'

/** How far back the per-patient numbers on this screen are counted. */
const STATS_WINDOW_DAYS = 365

const FILTERS = [
  { value: 'all', label: 'الكل' },
  { value: 'alerts', label: '⛔ عليها تنبيه طبي' },
  { value: 'no_medical', label: 'من غير ملف طبي' },
  { value: 'owes', label: 'عليها فلوس' },
  { value: 'settled', label: 'مفيش عليها حاجة' },
] as const
type Filter = (typeof FILTERS)[number]['value']

/** A patient row: the file plus the numbers the doctors ask about first. */
interface PatientRow {
  client: Client
  visits: number
  last: string
  paid: number
  due: ReturnType<typeof balanceOwed>
  /** Something in her medical file needs the doctor before a laser does. */
  alert: boolean
}

function groupByClient<T extends { client_id: string }>(rows: T[]): Map<string, T[]> {
  const out = new Map<string, T[]>()
  for (const r of rows) {
    const list = out.get(r.client_id)
    if (list) list.push(r)
    else out.set(r.client_id, [r])
  }
  return out
}

export default function Patients() {
  const base = useBasePath()
  const navigate = useNavigate()
  const { role, userProfile } = useAuth()
  const canDelete = role === 'admin' || role === 'super_admin'
  const { confirm, dialog } = useConfirm()
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [form, setForm] = useState<{ client: Client | null } | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  /**
   * Visits and payments are a year's worth, not the whole archive: they answer
   * "how often does she come". What she owes has no such window — a debt from
   * two years ago is still a debt — so it is asked for on its own.
   */
  const { data, loading, error, reload } = useLoader(async () => {
    const from = daysAgo(STATS_WINDOW_DAYS)
    const [clients, reservations, payments, unsettled, packages] = await Promise.all([
      getClients(), getReservations({ from, to: todayISO() }), getPayments({ from }),
      getReservations({ unsettled: true }), getAllClientPackages(),
    ])
    return { clients, reservations, payments, unsettled, packages }
  }, [])

  const rows = useMemo<PatientRow[]>(() => {
    if (!data) return []
    // Unconfirmed website requests have no patient file yet
    const visits = groupByClient<Reservation>(data.reservations.filter(r => r.client_id && isLive(r)))
    const payments = groupByClient<Payment>(data.payments)
    const unsettled = groupByClient<Reservation>(data.unsettled.filter(r => r.client_id))
    const packages = groupByClient<ClientPackage>(data.packages)

    return data.clients
      .map(client => {
        const mine = visits.get(client.id) ?? []
        return {
          client,
          visits: mine.length,
          last: mine.reduce((l, r) => (r.date > l ? r.date : l), ''),
          paid: sumPayments(payments.get(client.id) ?? []),
          due: balanceOwed(unsettled.get(client.id) ?? [], packages.get(client.id) ?? []),
          alert: !!client.medical && safetyAlerts(client.medical).some(a => a.level === 'stop'),
        }
      })
      .sort((a, b) => b.last.localeCompare(a.last))
  }, [data])

  const visible = useMemo(() => rows.filter(r => {
    if (filter === 'alerts' && !r.alert) return false
    if (filter === 'no_medical' && r.client.medical) return false
    if (filter === 'owes' && r.due.total <= 0) return false
    if (filter === 'settled' && r.due.total > 0) return false
    return matchesPerson(search, r.client)
  }), [rows, search, filter])

  async function remove(client: Client) {
    const ok = await confirm({
      title: `تمسحي ملف ${client.name}؟`,
      message: 'الملف هيختفي من القوايم، وسجل زياراتها ودفعاتها هيفضل محفوظ في الحسابات.',
      confirmLabel: 'امسحي الملف', danger: true,
    })
    if (!ok) return
    setBusyId(client.id)
    try {
      await archiveClient(client.id, userProfile)
      toast.success('تم مسح الملف')
      reload()
    } catch (err) {
      toast.error(messageFor(err), { duration: 6000 })
    } finally {
      setBusyId(null)
    }
  }

  const columns: Column<PatientRow>[] = [
    {
      id: 'name',
      label: 'العميلة',
      sortValue: r => r.client.name ?? '',
      render: ({ client: c, alert }) => (
        <Stack direction="row" spacing={1.25} sx={{ alignItems: 'center' }}>
          <Avatar sx={{ width: 36, height: 36, bgcolor: C.primarySoft, color: C.primary, fontWeight: 700, fontSize: '0.9rem' }}>
            {(c.name ?? '؟').trim().charAt(0)}
          </Avatar>
          <div className="min-w-0">
            <p className="font-semibold" style={{ color: C.text }}>
              {c.name}
              {alert && <span title="عليها تنبيه طبي" aria-label="عليها تنبيه طبي"> ⛔</span>}
            </p>
            <p className="text-xs text-gray-400" dir="ltr" style={{ textAlign: 'right' }}>{c.phone}</p>
          </div>
        </Stack>
      ),
    },
    {
      id: 'visits',
      label: 'زيارات السنة',
      sortValue: r => r.visits,
      width: 110,
      hideBelow: 'sm',
      render: r => <span className="font-semibold">{r.visits}</span>,
    },
    {
      id: 'last',
      label: 'آخر زيارة',
      sortValue: r => r.last,
      width: 140,
      hideBelow: 'sm',
      render: r => (
        <span className={r.last ? 'text-gray-600' : 'text-gray-400 text-xs'}>
          {r.last ? formatDateShort(r.last) : 'مجتش السنة دي'}
        </span>
      ),
    },
    {
      id: 'paid',
      label: 'دفعت السنة دي (الفرعين)',
      sortValue: r => r.paid,
      width: 150,
      hideBelow: 'md',
      render: r => <span style={{ color: C.green, fontWeight: 600 }}>{formatMoney(r.paid)}</span>,
    },
    {
      id: 'due',
      label: 'عليها',
      sortValue: r => r.due.total,
      width: 160,
      render: r => (r.due.total > 0
        ? <Chip size="small" color="warning" variant="outlined" label={<BalanceSplit balance={r.due} />} />
        : <span className="text-gray-400 text-xs">—</span>),
    },
    {
      id: 'menu',
      label: '',
      align: 'left',
      width: 56,
      render: ({ client }) => (
        <RowMenu
          disabled={busyId === client.id}
          actions={[
            { label: 'فتح الملف', onClick: () => navigate(`${base}/patients/${client.id}`) },
            { label: 'تعديل البيانات', onClick: () => setForm({ client }) },
            { label: 'مسح الملف', danger: true, hidden: !canDelete, onClick: () => { void remove(client) } },
          ]}
        />
      ),
    },
  ]

  const tableHeader = (
    <Box
      sx={{
        px: 2, py: 1.5, display: 'flex', gap: 1.5, alignItems: 'center',
        flexWrap: 'wrap', borderBottom: `1px solid ${C.primarySoft}`,
      }}
    >
      <TextField
        size="small"
        value={search}
        onChange={e => setSearch(e.target.value)}
        placeholder="بحث بالاسم أو التليفون"
        sx={{ flex: '1 1 220px', maxWidth: 380 }}
        slotProps={{
          htmlInput: { 'aria-label': 'بحث بالاسم أو التليفون' },
          input: {
            startAdornment: (
              <InputAdornment position="start">
                <SearchRounded fontSize="small" sx={{ color: C.primary, opacity: 0.6 }} />
              </InputAdornment>
            ),
          },
        }}
      />
      <Stack direction="row" sx={{ gap: 0.75, overflowX: 'auto', maxWidth: '100%', pb: 0.25 }}>
        {FILTERS.map(f => (
          <Chip
            key={f.value} size="small" label={f.label} onClick={() => setFilter(f.value)}
            variant={filter === f.value ? 'filled' : 'outlined'}
            color={filter === f.value ? 'primary' : 'default'}
          />
        ))}
      </Stack>
      <Box sx={{ marginInlineStart: 'auto', fontSize: '0.8rem', color: 'text.secondary' }}>
        {visible.length} من {rows.length}
      </Box>
    </Box>
  )

  const filtering = !!search.trim() || filter !== 'all'
  return (
    <div dir="rtl" className="h-full min-h-0 flex flex-col">
      <PageHeader
        title="العميلات"
        subtitle={`${rows.length} ملف عميلة`}
        action={<Button onClick={() => setForm({ client: null })}>+ عميلة جديدة</Button>}
      />

      {error ? (
        <ErrorState message={error} onRetry={reload} />
      ) : (
        <div className="flex-1 min-h-80">
          <DataTable
            fill
            header={tableHeader}
            columns={columns}
            rows={visible}
            getRowId={r => r.client.id}
            loading={loading && !data}
            onRowClick={r => navigate(`${base}/patients/${r.client.id}`)}
            empty={
              <EmptyState
                icon={filtering ? '🔍' : '👤'}
                title={filtering ? 'مفيش نتائج' : 'مفيش عميلات مسجلين'}
                description={filtering ? 'جربي بحث أو فلتر تاني' : 'ضيفي أول عميلة، أو هتتسجل لوحدها لما تأكدي حجز من الموقع'}
              />
            }
          />
        </div>
      )}

      {form && (
        <ClientFormModal
          client={form.client}
          onClose={() => setForm(null)}
          onSaved={id => {
            setForm(null)
            if (form.client) reload()
            else navigate(`${base}/patients/${id}`)
          }}
        />
      )}
      {dialog}
    </div>
  )
}
