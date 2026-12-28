import { Gallery } from './PhotoCompare'
import type { SessionReport } from '../../types'

/** Older reports kept medicines as a list; newer ones as plain text. */
function medicinesOf(report: SessionReport): string {
  if (!Array.isArray(report.medicines)) return String(report.medicines ?? '')
  return (report.medicines as { name?: string; dosage?: string }[])
    .map(m => `${m.name ?? ''}${m.dosage ? ` — ${m.dosage}` : ''}`)
    .filter(Boolean)
    .join('\n')
}

export default function ReportBody({ report }: { report: SessionReport }) {
  const fields: [string, string | undefined][] = [
    ['التشخيص', report.diagnosis],
    ['العلاج المستخدم', report.treatment],
    ['💊 الأدوية', medicinesOf(report)],
    ['🚫 ممنوعات', report.prohibited_items],
    ['🥗 توصيات الأكل', report.food_recommendations],
    ['المنتجات المستخدمة', report.products_used],
    ['الخطوات الجاية', report.next_steps],
  ]
  const filled = fields.filter(([, v]) => v && String(v).trim())
  const photos = report.photos ?? []
  if (filled.length === 0 && photos.length === 0) return <p className="text-sm text-gray-400">التقرير فاضي</p>

  return (
    <div className="space-y-3">
      {filled.map(([label, value]) => (
        <div key={label}>
          <p className="text-xs text-gray-400 mb-1">{label}</p>
          <p className="text-sm bg-gray-50 rounded-xl p-3 leading-relaxed whitespace-pre-line">{value}</p>
        </div>
      ))}
      <Gallery label="صور الجلسة" urls={photos} />
    </div>
  )
}
