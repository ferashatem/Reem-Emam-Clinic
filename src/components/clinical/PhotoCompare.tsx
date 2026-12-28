import { useState } from 'react'
import { C } from '../../theme'

/** Before and after over each other with a divider to drag; a gallery otherwise. */
export default function PhotoCompare({ before = [], after = [] }: { before?: string[]; after?: string[] }) {
  const [pair, setPair] = useState(0)
  const [split, setSplit] = useState(50)
  const pairs = Math.min(before.length, after.length)
  if (before.length + after.length === 0) return null
  const i = Math.min(pair, Math.max(0, pairs - 1))

  return (
    <div className="space-y-3">
      {pairs > 0 && (
        <div>
          {/* Left to right whatever the page does, so the slider and the cut agree. */}
          <div dir="ltr" className="relative w-full max-w-sm aspect-square rounded-xl overflow-hidden bg-[#2C1A1D] select-none">
            <img src={after[i]} alt="بعد" className="absolute inset-0 w-full h-full object-contain" />
            <img
              src={before[i]} alt="قبل"
              className="absolute inset-0 w-full h-full object-contain bg-[#2C1A1D]"
              style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}
            />
            <div className="absolute inset-y-0 w-0.5 bg-white pointer-events-none" style={{ left: `${split}%` }} />
            <span className="absolute top-2 left-2 text-xs font-bold bg-white/85 rounded-lg px-2 py-0.5 pointer-events-none">قبل</span>
            <span className="absolute top-2 right-2 text-xs font-bold bg-white/85 rounded-lg px-2 py-0.5 pointer-events-none">بعد</span>
            <input
              type="range" min={0} max={100} value={split} aria-label="حركي عشان تقارني قبل وبعد"
              onChange={e => setSplit(Number(e.target.value))}
              className="absolute inset-0 w-full h-full opacity-0 cursor-ew-resize"
            />
          </div>
          {pairs > 1 && (
            <div className="flex gap-1.5 mt-2 flex-wrap">
              {Array.from({ length: pairs }, (_, n) => (
                <button
                  key={n} type="button" onClick={() => setPair(n)} aria-pressed={n === i}
                  className="w-9 h-9 rounded-lg text-xs font-semibold border"
                  style={n === i
                    ? { backgroundColor: C.primary, color: '#fff', borderColor: C.primary }
                    : { borderColor: C.primarySoft, color: C.primary }}
                >
                  {n + 1}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      <Gallery label="قبل" urls={before} />
      <Gallery label="بعد" urls={after} />
    </div>
  )
}

export function Gallery({ label, urls }: { label: string; urls: string[] }) {
  if (urls.length === 0) return null
  return (
    <div>
      <p className="text-xs text-gray-400 mb-1.5">{label} ({urls.length})</p>
      <div className="flex gap-2 flex-wrap">
        {urls.map((url, i) => (
          <a key={url} href={url} target="_blank" rel="noopener noreferrer">
            <img src={url} alt={`${label} ${i + 1}`} loading="lazy" className="w-20 h-20 object-cover rounded-xl" />
          </a>
        ))}
      </div>
    </div>
  )
}
