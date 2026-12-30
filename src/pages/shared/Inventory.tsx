import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import toast from 'react-hot-toast'
import { deleteItem, getInventory } from '../../services/inventory'
import { useAuth } from '../../context/AuthContext'
import { messageFor, useLoader } from '../../hooks/useLoader'
import { useConfirm } from '../../components/ui/ConfirmDialog'
import DataTable, { type Column } from '../../components/ui/DataTable'
import EmptyState from '../../components/ui/EmptyState'
import Modal from '../../components/ui/Modal'
import PageHeader from '../../components/ui/PageHeader'
import RowMenu from '../../components/ui/RowMenu'
import StatCard from '../../components/ui/StatCard'
import Tabs from '../../components/ui/Tabs'
import { ErrorState } from '../../components/ui/Feedback'
import { Button, Input } from '../../components/ui/Form'
import { Flag } from '../../components/ops/Bits'
import { count } from '../../components/ops/rules'
import { ItemForm, MoveForm, MovementHistory } from '../../components/ops/StockForms'
import { BRANCHES, BRANCH_INFO, asBranch } from '../../utils/branches'
import { formatDateShort, formatMoney, toNumber } from '../../utils/formatters'
import { expiryState, isLowStock, stockValue } from '../../utils/ops'
import { C } from '../../theme'
import type { Branch, InventoryItem, StockMovement } from '../../types'

type Filter = 'all' | 'low' | 'expiry'
type Sheet =
  | { kind: 'form'; item: InventoryItem | null }
  | { kind: 'move'; item: InventoryItem; move: StockMovement['kind'] }
  | { kind: 'history'; item: InventoryItem }

const MOVE_TITLE = { in: 'إضافة كمية', out: 'سحب من', adjust: 'تصحيح كمية' }

export default function Inventory() {
  const { userProfile, role } = useAuth()
  const canManage = role === 'admin' || role === 'super_admin'
  const { data, loading, error, reload } = useLoader(getInventory, [])
  const { confirm, dialog } = useConfirm()
  // The dashboard links straight to the branch and the problem it is warning about.
  const [params] = useSearchParams()
  const [branch, setBranch] = useState<Branch>(asBranch(params.get('branch')))
  const [filter, setFilter] = useState<Filter>(() => {
    const f = params.get('filter')
    return f === 'low' || f === 'expiry' ? f : 'all'
  })
  const [search, setSearch] = useState('')
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const all = data ?? []
  const items = all.filter(i => asBranch(i.branch) === branch)
  const low = items.filter(isLowStock)
  const expiring = items.filter(i => ['soon', 'expired'].includes(expiryState(i)))
  const needle = search.trim().toLowerCase()
  const rows = (filter === 'low' ? low : filter === 'expiry' ? expiring : items)
    .filter(i => !needle || `${i.name} ${i.supplier ?? ''}`.toLowerCase().includes(needle))

  const close = () => setSheet(null)
  const saved = () => { close(); reload() }

  async function remove(i: InventoryItem) {
    const left = toNumber(i.quantity)
    const ok = await confirm({
      title: 'مسح الصنف',
      message: `هتمسحي «${i.name}»؟${left > 0 ? ` لسه منه ${count(left)} ${i.unit} في المخزون.` : ''} سجل حركاته هيفضل محفوظ.`,
      confirmLabel: 'مسح', danger: true,
    })
    if (!ok) return
    setBusyId(i.id)
    try {
      await deleteItem(i.id, userProfile)
      toast.success('تم المسح')
      reload()
    } catch (err) {
      toast.error(messageFor(err))
    } finally {
      setBusyId(null)
    }
  }

  const columns: Column<InventoryItem>[] = [
    {
      id: 'name', label: 'الصنف', sortValue: i => i.name,
      render: i => {
        const expiry = expiryState(i)
        return (
          <div>
            <p className="font-semibold wrap-break-word" style={{ color: C.text }}>{i.name}</p>
            <div className="flex flex-wrap gap-1 mt-1">
              {toNumber(i.quantity) <= 0 ? <Flag tone="alert">خلص</Flag> : isLowStock(i) && <Flag tone="warn">قرّب يخلص</Flag>}
              {expiry === 'expired' && <Flag tone="alert">منتهي الصلاحية</Flag>}
              {expiry === 'soon' && <Flag tone="warn">صلاحيته قربت تنتهي</Flag>}
            </div>
            {/* On a phone the other columns are a sideways scroll away. */}
            <div className="sm:hidden flex flex-wrap items-center gap-2 mt-2">
              <span className="whitespace-nowrap"><strong>{count(toNumber(i.quantity))}</strong> {i.unit}</span>
              <Button size="sm" variant="outline" onClick={() => setSheet({ kind: 'move', item: i, move: 'out' })}>سحب</Button>
              <Button size="sm" variant="outline" onClick={() => setSheet({ kind: 'move', item: i, move: 'in' })}>إضافة</Button>
            </div>
          </div>
        )
      },
    },
    {
      id: 'quantity', label: 'الكمية', width: 120, sortValue: i => toNumber(i.quantity),
      render: i => <span className="whitespace-nowrap"><strong>{count(toNumber(i.quantity))}</strong> {i.unit}</span>,
    },
    {
      id: 'min', label: 'الحد الأدنى', width: 110, hideBelow: 'md', sortValue: i => toNumber(i.min_quantity),
      render: i => count(toNumber(i.min_quantity)),
    },
    {
      id: 'expiry', label: 'الصلاحية', width: 130, hideBelow: 'md', sortValue: i => i.expires_at || '9999',
      render: i => <span className="whitespace-nowrap">{i.expires_at ? formatDateShort(i.expires_at) : '—'}</span>,
    },
    ...(canManage ? [{
      id: 'value', label: 'القيمة', width: 120, hideBelow: 'lg' as const, sortValue: (i: InventoryItem) => stockValue([i]),
      render: (i: InventoryItem) => <span className="whitespace-nowrap">{formatMoney(stockValue([i]))}</span>,
    }] : []),
    {
      id: 'actions', label: '', align: 'left', width: 150,
      render: i => (
        <div className="flex items-center justify-end gap-1">
          <Button size="sm" variant="outline" onClick={() => setSheet({ kind: 'move', item: i, move: 'out' })}>سحب</Button>
          <RowMenu
            disabled={busyId === i.id}
            actions={[
              { label: 'إضافة كمية', onClick: () => setSheet({ kind: 'move', item: i, move: 'in' }) },
              { label: 'سجل الحركات', onClick: () => setSheet({ kind: 'history', item: i }) },
              { label: 'تصحيح الكمية', hidden: !canManage, onClick: () => setSheet({ kind: 'move', item: i, move: 'adjust' }) },
              { label: 'تعديل البيانات', hidden: !canManage, onClick: () => setSheet({ kind: 'form', item: i }) },
              { label: 'مسح', hidden: !canManage, danger: true, onClick: () => remove(i) },
            ]}
          />
        </div>
      ),
    },
  ]

  const add = canManage
    ? <Button className="w-full sm:w-auto" onClick={() => setSheet({ kind: 'form', item: null })}>+ إضافة صنف</Button>
    : undefined

  return (
    <div>
      <PageHeader title="المخزون" subtitle="كل إضافة أو سحب بيتسجل باسم اللي عملها" action={add} />

      {error ? <ErrorState message={error} onRetry={reload} /> : (
        <>
          <Tabs
            value={branch} onChange={setBranch}
            tabs={BRANCHES.map(b => ({ value: b, label: `${BRANCH_INFO[b].icon} ${BRANCH_INFO[b].name}` }))}
          />
          <div className={`grid grid-cols-2 ${canManage ? 'lg:grid-cols-4' : 'lg:grid-cols-3'} gap-3 my-4`}>
            <StatCard label="أصناف" value={count(items.length)} icon="📦" />
            <StatCard label="قرّبت تخلص" value={count(low.length)} icon="📉" color={low.length ? C.red : C.green} />
            <StatCard label="صلاحيتها منتهية أو قربت" value={count(expiring.length)} icon="⏳" color={expiring.length ? C.red : C.green} hint="خلال ٣٠ يوم" />
            {canManage && <StatCard label="قيمة مخزون الفرع" value={formatMoney(stockValue(items))} icon="💰" color={C.gold} hint="الكمية × تكلفة الوحدة" />}
          </div>
          <div className="flex flex-col sm:flex-row sm:items-center gap-3 mb-4">
            <Tabs
              value={filter} onChange={setFilter}
              tabs={[
                { value: 'all', label: 'الكل' },
                { value: 'low', label: 'قرّب يخلص', count: low.length },
                { value: 'expiry', label: 'الصلاحية', count: expiring.length },
              ]}
            />
            <Input value={search} onChange={e => setSearch(e.target.value)} placeholder="دوّري باسم الصنف أو المورّد" aria-label="بحث في المخزون" className="sm:max-w-xs" />
          </div>
          <DataTable
            columns={columns} rows={rows} getRowId={i => i.id} loading={loading && !data}
            resetKey={`${branch}|${filter}|${search}`}
            empty={items.length === 0
              ? <EmptyState icon="📦" title="مفيش أصناف في الفرع ده" description="ضيفي المستلزمات اللي عايزة تتابعي كميتها" action={add} />
              : undefined}
          />
        </>
      )}

      <Modal
        open={!!sheet} onClose={close}
        title={!sheet ? '' : sheet.kind === 'form' ? (sheet.item ? 'تعديل صنف' : 'إضافة صنف')
          : `${sheet.kind === 'move' ? MOVE_TITLE[sheet.move] : 'حركات'} «${sheet.item.name}»`}
      >
        {sheet?.kind === 'form' && <ItemForm item={sheet.item} branch={branch} onClose={close} onSaved={saved} />}
        {sheet?.kind === 'move' && <MoveForm item={sheet.item} kind={sheet.move} canExpense={canManage} onClose={close} onSaved={saved} />}
        {sheet?.kind === 'history' && <MovementHistory item={sheet.item} />}
      </Modal>
      {dialog}
    </div>
  )
}
