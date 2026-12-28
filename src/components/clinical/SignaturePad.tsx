import { useRef, type PointerEvent } from 'react'
import { C } from '../../theme'

const W = 600
const H = 240
/** Less ink than this is a tap or a slip, not a signature. */
const MIN_INK = 60

interface Props {
  signed: boolean
  /** A PNG data URL after each stroke once there's a real signature, else null. */
  onChange: (png: string | null) => void
  disabled?: boolean
}

/** Finger, pen or mouse. Fixed resolution, so the PNG stays a few kilobytes. */
export default function SignaturePad({ signed, onChange, disabled }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const stroke = useRef<{ id: number; x: number; y: number } | null>(null)
  const ink = useRef(0)

  function at(e: PointerEvent<HTMLCanvasElement>) {
    const box = e.currentTarget.getBoundingClientRect()
    return { x: ((e.clientX - box.left) / box.width) * W, y: ((e.clientY - box.top) / box.height) * H }
  }

  function down(e: PointerEvent<HTMLCanvasElement>) {
    // One pointer at a time: a resting palm must not draw.
    if (disabled || stroke.current || (e.pointerType === 'mouse' && e.button !== 0)) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    stroke.current = { id: e.pointerId, ...at(e) }
  }

  function move(e: PointerEvent<HTMLCanvasElement>) {
    const from = stroke.current
    const ctx = canvas.current?.getContext('2d')
    if (!from || from.id !== e.pointerId || !ctx) return
    const to = at(e)
    ctx.lineWidth = 3
    ctx.lineCap = 'round'
    ctx.strokeStyle = C.text
    ctx.beginPath()
    ctx.moveTo(from.x, from.y)
    ctx.lineTo(to.x, to.y)
    ctx.stroke()
    ink.current += Math.hypot(to.x - from.x, to.y - from.y)
    stroke.current = { id: from.id, ...to }
  }

  function up(e: PointerEvent<HTMLCanvasElement>) {
    if (stroke.current?.id !== e.pointerId) return
    stroke.current = null
    onChange(ink.current >= MIN_INK ? canvas.current!.toDataURL('image/png') : null)
  }

  function clear() {
    canvas.current?.getContext('2d')?.clearRect(0, 0, W, H)
    ink.current = 0
    stroke.current = null
    onChange(null)
  }

  return (
    <div>
      <canvas
        ref={canvas} width={W} height={H} role="img" aria-label="مكان التوقيع"
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
        className="w-full rounded-xl border-2 border-dashed bg-white touch-none cursor-crosshair"
        style={{ borderColor: signed ? C.green : C.primarySoft, aspectRatio: `${W} / ${H}` }}
      />
      <div className="flex items-center justify-between mt-1.5 text-xs">
        <span style={{ color: signed ? C.green : '#9CA3AF' }}>{signed ? 'تم التوقيع ✓' : 'وقّعي هنا بصباعك أو بالقلم'}</span>
        <button type="button" onClick={clear} disabled={disabled} className="font-semibold py-1 px-2" style={{ color: C.primary }}>
          امسحي التوقيع
        </button>
      </div>
    </div>
  )
}
