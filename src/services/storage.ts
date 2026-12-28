import { ref, uploadBytes, getDownloadURL } from 'firebase/storage'
import { storage } from './firebase'
import { ClinicError, ensure } from './core'
import { fitWithin, photoPath, photoType, photosProblem } from '../utils/clinical'

// The SDK keeps retrying for ten minutes; a clinic with no signal should hear
// about it while she's still at the desk.
storage.maxUploadRetryTime = 45_000

/**
 * Shrinks a phone photo to something the clinic's connection can carry. Drawing
 * it again also drops the GPS position phones hide inside pictures. A format
 * the browser can't draw (HEIC outside Safari) goes up as it is.
 */
async function compress(file: File, type: string): Promise<{ blob: Blob; type: string }> {
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    ensure(type === 'image/heic' || type === 'image/heif', `«${file.name}» الصورة تالفة ومبتفتحش`)
    return { blob: file, type }
  }
  try {
    const { width, height } = fitWithin(bitmap.width, bitmap.height)
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) return { blob: file, type }
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(bitmap, 0, 0, width, height)
    const blob = await new Promise<Blob | null>(resolve =>
      canvas.toBlob(resolve, 'image/jpeg', 0.85))
    return blob ? { blob, type: 'image/jpeg' } : { blob: file, type }
  } finally {
    bitmap.close()
  }
}

/** URLs of files already up, so a retry after a failed save doesn't send them twice. */
const uploaded = new WeakMap<File, Map<string, string>>()

async function uploadOne(
  file: File, folder: 'treatments' | 'session_reports', ownerId: string
): Promise<string> {
  const key = `${folder}/${ownerId}`
  const known = uploaded.get(file)?.get(key)
  if (known) return known
  const { blob, type } = await compress(file, photoType(file)!)
  const target = ref(storage, photoPath(folder, ownerId, type))
  await uploadBytes(target, blob, { contentType: type })
  const url = await getDownloadURL(target)
  uploaded.set(file, new Map(uploaded.get(file)).set(key, url))
  return url
}

/** Uploads them all, or says plainly that they didn't go and nothing was saved. */
async function uploadAll(
  files: File[], folder: 'treatments' | 'session_reports', ownerId: string
): Promise<string[]> {
  if (files.length === 0) return []
  const problem = photosProblem(files)
  ensure(!problem, problem ?? '')
  ensure(ownerId, 'لازم تختاري العميلة قبل ما ترفعي صور')
  const results = await Promise.allSettled(files.map(f => uploadOne(f, folder, ownerId)))
  const failed = results.filter(r => r.status === 'rejected')
  if (failed.length > 0) {
    const own = failed.find(r => r.reason instanceof ClinicError)
    if (own) throw own.reason
    console.error('uploadAll:', failed[0].reason)
    throw new ClinicError(
      `${failed.length} من ${files.length} صور ما اترفعتش، ولسه مفيش حاجة اتحفظت — حاولي تاني، أو شيلي الصور واحفظي`
    )
  }
  return results.map(r => (r as PromiseFulfilledResult<string>).value)
}

export const uploadTreatmentPhotos = (files: File[], clientId: string) =>
  uploadAll(files, 'treatments', clientId)

export const uploadSessionPhotos = (files: File[], ownerId: string) =>
  uploadAll(files, 'session_reports', ownerId)
