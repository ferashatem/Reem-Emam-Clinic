import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import Modal from '../ui/Modal'
import { Button } from '../ui/Form'
import { ErrorState, LoadingBlock } from '../ui/Feedback'
import { Notice } from './fields'
import { loadReceipt, type ReceiptData, type ReceiptSource } from '../../services/receipts'
import { useLoader } from '../../hooks/useLoader'
import { branchName } from '../../utils/branches'
import { formatDateAr, formatMoney } from '../../utils/formatters'
import { methodLabel } from '../../utils/pricing'
import { C } from '../../theme'

const titles = { payment: 'إيصال استلام', refund: 'إيصال استرداد', statement: 'بيان حساب' }

/**
 * The copy that prints is a second one, hung straight off <body>: the one on
 * screen sits inside a scrolling dialog and would come out cut off.
 */
const printCss = `
.receipt-print { display: none; }
@media print {
  html, body { overflow: visible !important; height: auto !important; background: #fff !important; }
  body > *:not(.receipt-print) { display: none !important; }
  .receipt-print { display: block !important; max-width: 90mm; margin: 0 auto; }
}`

function Paper({ data: d }: { data: ReceiptData }) {
  const rows: [string, string][] = [
    ['رقم الإيصال', d.number],
    ['التاريخ', formatDateAr(d.date)],
    ['العميلة', d.clientName || '—'],
    ['البند', d.item],
  ]
  if (d.kind !== 'statement') rows.push(['طريقة الدفع', methodLabel(d.method ?? undefined).replace(/\p{Extended_Pictographic}/gu, '').trim()])
  if (d.total !== null) rows.push(['الإجمالي', formatMoney(d.total)])
  // A reprint shows where things stand today, not on the day of the payment.
  rows.push(['المتبقي حاليًا', d.remaining === null ? 'بيتحدد بعد الجلسة' : formatMoney(d.remaining)])
  if (d.receivedBy) rows.push([{ payment: 'استلمها', refund: 'سلّمها', statement: 'المسؤولة' }[d.kind], d.receivedBy])
  if (d.note) rows.push(['ملاحظة', d.note])

  return (
    <div dir="rtl" className="bg-white p-4 text-black text-sm">
      <div className="text-center border-b border-dashed border-gray-400 pb-3 mb-3">
        <p className="text-lg font-bold">ريم غلو هاوس</p>
        <p className="text-xs">{branchName(d.branch)}</p>
        <p className="font-semibold mt-2">{titles[d.kind]}</p>
      </div>
      <dl className="space-y-1.5">
        {rows.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-4">
            <dt className="shrink-0 text-gray-600">{label}</dt>
            <dd className="font-medium text-end wrap-anywhere">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="flex justify-between items-baseline border-t border-dashed border-gray-400 mt-3 pt-3">
        <span className="font-semibold">{d.kind === 'refund' ? 'المبلغ المسترد' : 'المبلغ المدفوع'}</span>
        <span className="text-xl font-bold tabular-nums">{formatMoney(d.amount)}</span>
      </div>
      <p className="text-center text-xs mt-4">شكرًا لزيارتك</p>
    </div>
  )
}

export default function Receipt({ data }: { data: ReceiptData }) {
  return (
    <div className="space-y-4">
      <div className="rounded-xl border overflow-hidden" style={{ borderColor: C.primarySoft }}>
        <Paper data={data} />
      </div>
      <Button type="button" className="w-full" onClick={() => window.print()}>🖨️ طباعة</Button>
      {createPortal(
        <div className="receipt-print">
          <style>{printCss}</style>
          <Paper data={data} />
        </div>,
        document.body
      )}
    </div>
  )
}

/**
 * Loads and shows a receipt. When it follows a save, `message` says so — the
 * money is already recorded, and a receipt that won't load must not look like
 * a payment that didn't go through.
 */
export function ReceiptPanel({ source, message, onDone, extra }: {
  source: ReceiptSource
  /** What usually comes next, above the way out. */
  extra?: ReactNode
  message?: string
  onDone: () => void
}) {
  const { data, loading, error, reload } = useLoader(() => loadReceipt(source), [JSON.stringify(source)])
  return (
    <div className="space-y-4">
      {message && <Notice tone="ok">✅ {message}</Notice>}
      {loading ? <LoadingBlock label="بنجهز الإيصال..." />
        : error || !data ? (
          <ErrorState
            message={message ? `العملية اتسجلت، بس الإيصال متحمّلش: ${error ?? ''}` : error ?? ''}
            onRetry={reload}
          />
        ) : <Receipt data={data} />}
      {extra}
      <Button type="button" variant="outline" className="w-full" onClick={onDone}>تمام</Button>
    </div>
  )
}

export function ReceiptModal({ source, onClose }: { source: ReceiptSource | null; onClose: () => void }) {
  return (
    <Modal open={!!source} onClose={onClose} title="الإيصال" width="max-w-md">
      {source && <ReceiptPanel source={source} onDone={onClose} />}
    </Modal>
  )
}
