import { collection, doc, getDocs } from 'firebase/firestore'
import type { DocumentData, Timestamp } from 'firebase/firestore'
import { db } from './firebase'
import { bySeconds, ensure, now, requireActor, runTransaction } from './core'
import type { Actor } from './core'

/** A «كلميني» request off the site — name, phone, and what she asked for. */
export interface ContactRequest {
  id: string
  name: string
  phone: string
  service: string
  message: string
  date: string
  created_at: Timestamp | null
  handled_at: Timestamp | null
  handled_by_name: string
}

/** Anyone on the internet can write one of these, so no field is trusted to be text. */
export function readContactRequest(id: string, d: DocumentData): ContactRequest {
  const text = (value: unknown, max = 500) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
  const stamp = (value: unknown) =>
    (value && typeof (value as Timestamp).toDate === 'function' ? value as Timestamp : null)
  return {
    id,
    name: text(d.name, 80),
    phone: text(d.phone, 20),
    service: text(d.service, 120),
    message: text(d.message ?? d.notes),
    date: text(d.date, 10),
    created_at: stamp(d.created_at),
    handled_at: stamp(d.handled_at),
    handled_by_name: text(d.handled_by_name, 80),
  }
}

export async function getContactRequests(): Promise<ContactRequest[]> {
  // Sorted here: ordering on the server silently drops one without a date.
  const snap = await getDocs(collection(db, 'contact_requests'))
  return snap.docs.map(d => readContactRequest(d.id, d.data())).sort(bySeconds('created_at'))
}

export async function setContactHandled(id: string, handled: boolean, actorIn?: Actor | null) {
  const actor = requireActor(actorIn)
  const ref = doc(db, 'contact_requests', id)
  await runTransaction(db, async tx => {
    const current = await tx.get(ref)
    ensure(current.exists(), 'الطلب ده مش موجود')
    ensure(!!current.data().handled_at !== handled, 'الطلب ده اتغير من شاشة تانية — حدّثي الصفحة')
    tx.update(ref, handled
      ? { handled_at: now(), handled_by: actor.uid, handled_by_name: actor.name }
      : { handled_at: null, handled_by: null, handled_by_name: '' })
  })
}
