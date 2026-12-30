import { useMemo, useState } from 'react'
import { getClients } from '../../services/firestore'
import { getPackageTemplates, sellPackage } from '../../services/packages'
import { useAuth } from '../../context/AuthContext'
import { messageFor, useLoader } from '../../hooks/useLoader'
import Modal from '../ui/Modal'
import { ErrorState, LoadingBlock } from '../ui/Feedback'
import { Button, Field, Input, Textarea } from '../ui/Form'
import { BranchPill } from '../ui/Pills'
import { MethodPicker, MoneyInput, Notice, PICK_METHOD, Summary } from '../money/fields'
import { ReceiptPanel } from '../money/Receipt'
import type { ReceiptSource } from '../../services/receipts'
import { formatMoney } from '../../utils/formatters'
import { normalizeDigits, parseAmount, roundMoney } from '../../utils/validators'
import { C } from '../../theme'
import type { Client, PackageTemplate, PaymentMethod } from '../../types'

interface Props {
  open: boolean
  onClose: () => void
  /** Called once the sale is saved and she's done with the receipt. */
  onSold: (packageId: string) => void
  /** Leave out to pick the client here. */
  client?: Client | null
  /** Opens with this offer already chosen. */
  templateId?: string | null
}

export default function SellPackageSheet({ open, ...props }: Props) {
  // Mounted per opening, so each sale starts from a blank form.
  return open ? <div dir="rtl"><Sheet {...props} /></div> : null
}

function Sheet({ onClose, onSold, client: given, templateId }: Omit<Props, 'open'>) {
  const { userProfile, can } = useAuth()
  const canCollect = can('collect')
  const { data, loading, error, reload } = useLoader(async () => {
    const [templates, clients] = await Promise.all([
      getPackageTemplates(), given ? Promise.resolve([]) : getClients(),
    ])
    return { templates: templates.filter(t => t.is_active), clients }
  }, [given?.id])

  const [picked, setPicked] = useState<Client | null>(null)
  const [chosenId, setChosenId] = useState(templateId ?? '')
  const [priceText, setPriceText] = useState<string | null>(null)
  const [amountText, setAmountText] = useState<string | null>(null)
  const [method, setMethod] = useState<PaymentMethod | null>(null)
  const [note, setNote] = useState('')
  const [errors, setErrors] = useState<{ client?: string; template?: string; price?: string; amount?: string; method?: string; form?: string }>({})
  const [saving, setSaving] = useState(false)
  const [sold, setSold] = useState<{ id: string; source: ReceiptSource } | null>(null)

  const client = given ?? picked
  const template = data?.templates.find(t => t.id === chosenId) ?? null

  const price = priceText ?? (template ? String(template.price) : '')
  const priceValue = parseAmount(price, 'سعر الباكدچ')
  const total = priceValue.ok ? priceValue.value : 0
  // Opens on the whole price; clearing it means she pays later.
  const amount = !canCollect ? '' : amountText ?? (total > 0 ? String(total) : '')
  const payingNothing = amount.trim() === '' || Number(normalizeDigits(amount)) === 0
  const amountValue = payingNothing ? null : parseAmount(amount, 'المبلغ المدفوع')
  const paying = amountValue?.ok ? amountValue.value : 0

  function choose(t: PackageTemplate) {
    setChosenId(t.id)
    setPriceText(null)
    setAmountText(null)
    setErrors({})
  }

  async function submit() {
    const next: typeof errors = {}
    if (!client) next.client = 'اختاري العميلة'
    if (!template) next.template = 'اختاري الباكدچ'
    if (template && !priceValue.ok) next.price = priceValue.error
    if (amountValue && !amountValue.ok) next.amount = amountValue.error
    else if (priceValue.ok && paying > total) next.amount = `المبلغ أكبر من السعر (${formatMoney(total)})`
    if (paying > 0 && !method) next.method = PICK_METHOD
    setErrors(next)
    if (Object.keys(next).length > 0 || !client || !template) return

    setSaving(true)
    try {
      const id = await sellPackage({
        client, template, price: total,
        payment: paying > 0 && method ? { amount: paying, method, note } : null,
        actor: userProfile,
      })
      setSold({ id, source: { packageId: id, show: paying > 0 ? 'last' : 'statement' } })
    } catch (err) {
      setErrors({ form: messageFor(err) })
    } finally {
      setSaving(false)
    }
  }

  function close() {
    if (saving) return
    if (sold) onSold(sold.id)
    else onClose()
  }

  return (
    <Modal open onClose={close} title={client ? `بيع باكدچ — ${client.name}` : 'بيع باكدچ'}>
      {sold ? (
        <ReceiptPanel source={sold.source} message="الباكدچ اتباعت واتسجلت على ملفها" onDone={close} />
      ) : loading ? (
        <LoadingBlock />
      ) : error || !data ? (
        <ErrorState message={error ?? ''} onRetry={reload} />
      ) : data.templates.length === 0 ? (
        <Notice tone="warn">مفيش عروض باكدجات شغالة دلوقتي — الشريكة تضيفها من «الباكدجات» ← «العروض».</Notice>
      ) : (
        <div className="space-y-5">
          {!given && (
            <Field label="العميلة" required error={errors.client}>
              {picked ? (
                <div className="flex items-center gap-3 rounded-xl px-4 py-3" style={{ backgroundColor: C.bg }}>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold truncate">{picked.name}</p>
                    <p className="text-xs text-gray-500"><bdi dir="ltr">{picked.phone}</bdi></p>
                  </div>
                  <Button type="button" size="sm" variant="outline" onClick={() => setPicked(null)}>تغيير</Button>
                </div>
              ) : (
                <ClientSearch clients={data.clients} onPick={c => { setPicked(c); setErrors({}) }} />
              )}
            </Field>
          )}

          <Field label="الباكدچ" required error={errors.template}>
            <div className="space-y-2">
              {data.templates.map(t => (
                <button
                  key={t.id}
                  type="button"
                  aria-pressed={t.id === chosenId}
                  onClick={() => choose(t)}
                  className="w-full text-start rounded-xl px-4 py-3 border-2 flex items-center gap-3"
                  style={{
                    borderColor: t.id === chosenId ? C.primary : C.primarySoft,
                    backgroundColor: t.id === chosenId ? `${C.primary}0D` : '#fff',
                  }}
                >
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                      {t.name} <BranchPill branch={t.branch} />
                    </span>
                    <span className="block text-xs text-gray-500 mt-0.5">
                      {t.sessions} جلسات · {t.validity_days > 0 ? `صالحة ${t.validity_days} يوم` : 'من غير مدة'}
                    </span>
                  </span>
                  <span className="font-bold whitespace-nowrap" style={{ color: C.primary }}>{formatMoney(t.price)}</span>
                </button>
              ))}
            </div>
          </Field>

          {template && (
            <>
              <Field
                label="السعر المتفق عليه (جنيه)" required error={errors.price}
                hint={priceValue.ok && total !== template.price ? `السعر الأصلي ${formatMoney(template.price)}` : undefined}
              >
                <MoneyInput
                  label="السعر المتفق عليه" value={price} invalid={!!errors.price} disabled={!can('discount')}
                  onChange={v => { setPriceText(v); setAmountText(null); setErrors({}) }}
                />
              </Field>
              {canCollect ? <Field label="المدفوع دلوقتي (جنيه)" error={errors.amount} hint="سيبيه فاضي لو هتدفع بعدين">
                <MoneyInput
                  label="المدفوع دلوقتي" value={amount} invalid={!!errors.amount}
                  onChange={v => { setAmountText(v); setErrors({}) }}
                />
              </Field> : <Notice>الباكدچ هتتباع من غير دفع، والمبلغ هيفضل عليها لحد ما حد يحصّله.</Notice>}
              {paying > 0 && (
                <>
                  <MethodPicker value={method} error={errors.method} onChange={m => { setMethod(m); setErrors({}) }} />
                  <Textarea
                    value={note} onChange={e => setNote(e.target.value)} rows={2} maxLength={500}
                    aria-label="ملاحظة على الدفعة" placeholder="ملاحظة على الدفعة (اختياري)"
                  />
                </>
              )}
              <Summary rows={[
                { label: 'سعر الباكدچ', value: formatMoney(total) },
                { label: 'مدفوع دلوقتي', value: formatMoney(paying), color: C.green },
                {
                  label: 'المتبقي', value: formatMoney(Math.max(0, roundMoney(total - paying))), strong: true,
                  color: paying < total ? '#B45309' : C.green,
                },
              ]} />
            </>
          )}

          {errors.form && <Notice tone="error">{errors.form}</Notice>}
          <div className="flex gap-3">
            <Button type="button" className="flex-1" loading={saving} onClick={submit}>تأكيد البيع</Button>
            <Button type="button" variant="outline" className="flex-1" disabled={saving} onClick={close}>رجوع</Button>
          </div>
        </div>
      )}
    </Modal>
  )
}

function ClientSearch({ clients, onPick }: { clients: Client[]; onPick: (c: Client) => void }) {
  const [text, setText] = useState('')
  const matches = useMemo(() => {
    const q = normalizeDigits(text).trim().toLowerCase()
    if (q.length < 2) return []
    // Phones are kept as +20…, but she types them starting with the zero.
    const digits = q.replace(/\D/g, '').replace(/^0+/, '')
    return clients
      .filter(c => c.name.toLowerCase().includes(q) || (digits.length >= 3 && c.phone.includes(digits)))
      .slice(0, 8)
  }, [clients, text])

  return (
    <div>
      <Input
        value={text} onChange={e => setText(e.target.value)}
        aria-label="بحث عن العميلة" placeholder="ابحثي بالاسم أو الرقم..." autoComplete="off"
      />
      {text.trim().length >= 2 && (
        <div className="mt-2 rounded-xl border overflow-hidden" style={{ borderColor: C.primarySoft }}>
          {matches.length === 0 ? (
            <p className="text-sm text-gray-400 p-3 text-center">مفيش عميلة بالاسم أو الرقم ده</p>
          ) : matches.map(c => (
            <button
              key={c.id} type="button" onClick={() => onPick(c)}
              className="w-full flex justify-between gap-3 px-4 py-2.5 text-sm hover:bg-black/3"
            >
              <span className="font-medium truncate">{c.name}</span>
              <span className="text-gray-500 shrink-0" dir="ltr">{c.phone}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
