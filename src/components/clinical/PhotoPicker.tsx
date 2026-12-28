import { useId, useState } from 'react'
import toast from 'react-hot-toast'
import { MAX_PHOTOS, PHOTO_ACCEPT, photosProblem } from '../../utils/clinical'
import { C } from '../../theme'

export interface PhotoSet {
  /** Already uploaded. */
  urls: string[]
  /** Picked, going up on save. */
  files: File[]
}

interface Props {
  label: string
  value: PhotoSet
  onChange: (value: PhotoSet) => void
  disabled?: boolean
}

/** Refuses a bad file the moment it's picked, not after the form is filled. */
export default function PhotoPicker({ label, value, onChange, disabled }: Props) {
  const id = useId()
  const { urls, files } = value
  const count = urls.length + files.length

  function pick(input: HTMLInputElement) {
    const picked = Array.from(input.files ?? [])
    // Cleared so picking the same file again still fires.
    input.value = ''
    if (picked.length === 0) return
    const problem = photosProblem(picked, count)
    if (problem) return void toast.error(problem)
    onChange({ urls, files: [...files, ...picked] })
  }

  return (
    <div>
      <label
        htmlFor={id}
        className={`flex items-center justify-center gap-2 w-full py-3 rounded-xl border-2 border-dashed text-sm ${disabled ? 'opacity-50' : 'cursor-pointer'}`}
        style={{ borderColor: C.primarySoft, color: C.primary }}
      >
        📷 {label} ({count}/{MAX_PHOTOS})
      </label>
      <input
        id={id} type="file" multiple accept={PHOTO_ACCEPT} disabled={disabled}
        onChange={e => pick(e.target)} className="sr-only"
      />
      {count > 0 && (
        <div className="flex gap-2 mt-3 flex-wrap">
          {urls.map((url, i) => (
            <Thumb
              key={url} src={url} name={`${label} ${i + 1}`} disabled={disabled}
              onRemove={() => onChange({ files, urls: urls.filter(u => u !== url) })}
            />
          ))}
          {files.map((file, i) => (
            <FileThumb
              key={`${file.name}-${file.size}-${file.lastModified}-${i}`} file={file} disabled={disabled}
              onRemove={() => onChange({ urls, files: files.filter(f => f !== file) })}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function FileThumb({ file, ...props }: { file: File; disabled?: boolean; onRemove: () => void }) {
  const [src] = useState(() => URL.createObjectURL(file))
  return <Thumb src={src} name={file.name} onLoaded={() => URL.revokeObjectURL(src)} {...props} />
}

function Thumb({ src, name, disabled, onLoaded, onRemove }: {
  src: string; name: string; disabled?: boolean; onLoaded?: () => void; onRemove: () => void
}) {
  // HEIC previews only in Safari; elsewhere it still uploads fine.
  const [broken, setBroken] = useState(false)
  return (
    <div className="relative w-20 h-20">
      {broken ? (
        <div className="w-full h-full rounded-xl p-1.5 text-[10px] overflow-hidden break-all flex items-center text-center" style={{ backgroundColor: C.bg }} dir="ltr">
          {name}
        </div>
      ) : (
        <img src={src} alt={name} onLoad={onLoaded} onError={() => setBroken(true)} className="w-full h-full object-cover rounded-xl" />
      )}
      <button
        type="button" disabled={disabled} onClick={onRemove} aria-label={`شيل ${name}`}
        className="absolute -top-1.5 -end-1.5 w-6 h-6 rounded-full bg-white border shadow text-xs text-red-600"
      >
        ✕
      </button>
    </div>
  )
}
