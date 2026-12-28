import PhotoCompare from './PhotoCompare'
import { Button } from '../ui/Form'
import { AREA_PARAMS, reactionLabel, type TreatmentSheet } from '../../utils/clinical'
import { formatDateAr } from '../../utils/formatters'
import { C } from '../../theme'

interface Props {
  sheet: TreatmentSheet
  onEdit?: () => void
  onDelete?: () => void
}

export default function TreatmentCard({ sheet: t, onEdit, onDelete }: Props) {
  const reacted = t.reaction !== 'none'
  const facts: [string, string | number | null | undefined][] = [
    ['الجهاز', t.device_name || 'مش متسجل'],
    ['إجمالي الضربات', t.total_shots.toLocaleString('ar-EG-u-nu-latn')],
    ['نوع البشرة وقتها', t.fitzpatrick],
    ['التبريد', t.cooling],
    ['اللي عمل الجلسة', t.operator_name],
    ['الجلسة الجاية بعد', t.next_session_days ? `${t.next_session_days} يوم` : null],
  ]
  return (
    <article className="bg-white rounded-2xl border shadow-sm p-4 space-y-4" style={{ borderColor: C.primarySoft }}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold text-sm">
          {t.session_number ? `جلسة ${t.session_number} · ` : ''}{formatDateAr(t.date)}
        </h3>
        <span
          className="text-xs font-medium px-2.5 py-1 rounded-full"
          style={reacted ? { backgroundColor: '#FEF3C7', color: '#92400E' } : { backgroundColor: '#D1FAE5', color: '#065F46' }}
        >
          {reactionLabel(t.reaction)}
        </span>
        <span className="ms-auto flex gap-1.5">
          {onEdit && <Button type="button" size="sm" variant="outline" onClick={onEdit}>تعديل</Button>}
          {onDelete && <Button type="button" size="sm" variant="ghost" style={{ color: C.red }} onClick={onDelete}>مسح</Button>}
        </span>
      </div>

      <dl className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        {facts.filter(([, v]) => v != null && v !== '').map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-xs text-gray-400">{label}</dt>
            <dd className="text-sm font-medium wrap-break-word">{value}</dd>
          </div>
        ))}
      </dl>

      <ul className="space-y-1.5">
        {t.areas.map((a, i) => (
          <li key={i} className="rounded-xl px-3 py-2 text-sm flex flex-wrap items-center gap-x-4 gap-y-1" style={{ backgroundColor: C.bg }}>
            <span className="font-semibold">{a.area}</span>
            {AREA_PARAMS.filter(p => a[p.key] != null).map(p => (
              <span key={p.key} className="text-xs text-gray-600">
                {p.label} <b className="tabular-nums" dir="ltr">{a[p.key]}{p.unit && ` ${p.unit}`}</b>
              </span>
            ))}
          </li>
        ))}
      </ul>

      {t.reaction_notes && <Note label="رد فعل الجلد" text={t.reaction_notes} />}
      {t.notes && <Note label="ملاحظات" text={t.notes} />}
      {t.safety_ack && (
        <Note
          label={`تحذيرات اتراجعت قبل الجلسة — ${t.safety_ack.by_name}`}
          text={t.safety_ack.alerts.map(a => `• ${a.text}`).join('\n')}
        />
      )}
      <PhotoCompare before={t.photos_before} after={t.photos_after} />
    </article>
  )
}

function Note({ label, text }: { label: string; text: string }) {
  return (
    <div>
      <p className="text-xs text-gray-400 mb-1">{label}</p>
      <p className="text-sm bg-gray-50 rounded-xl p-3 leading-relaxed whitespace-pre-line">{text}</p>
    </div>
  )
}
