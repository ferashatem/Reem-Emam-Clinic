import {
  serverTimestamp, Timestamp, collection, doc, runTransaction as runOnce,
} from 'firebase/firestore'
import type { DocumentData, Firestore, Transaction } from 'firebase/firestore'
import { auth, db } from './firebase'

export const now = () => Timestamp.now()

/**
 * A refusal the user is meant to read. Its message is already in Arabic and is
 * shown as it is; anything else goes through `messageFor`.
 */
export class ClinicError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ClinicError'
  }
}

export function ensure(condition: unknown, message: string): asserts condition {
  if (!condition) throw new ClinicError(message)
}

/** Unwraps a `parseNumber` / `parseAmount` result, throwing its Arabic reason. */
export function must(r: { ok: true; value: number } | { ok: false; error: string }): number {
  if (!r.ok) throw new ClinicError(r.error)
  return r.value
}

/** Who is doing this. Every write that matters carries it. */
export interface Actor {
  uid: string
  name: string
}

export function requireActor(actor?: Actor | null): Actor {
  const uid = auth.currentUser?.uid
  ensure(uid, 'لازم تسجلي الدخول الأول')
  return { uid, name: actor?.name?.trim() || 'مستخدم' }
}

/** Maps a snapshot to `{ id, ...data }` and drops soft-deleted rows. */
export function live<T>(docs: { id: string; data: () => DocumentData }[]): T[] {
  return docs
    .map(d => ({ id: d.id, ...d.data() }))
    .filter((r) => (r as DocumentData).deleted_at == null) as T[]
}

export function bySeconds(field: string) {
  return (a: DocumentData, b: DocumentData) =>
    (b[field]?.seconds ?? 0) - (a[field]?.seconds ?? 0)
}

/**
 * Firestore's transaction, plus one case it gives up on.
 *
 * The rules compare a write with the row as it stands. When someone else saved
 * a moment earlier, the sums no longer agree and the refusal arrives as
 * "permission denied" — which the SDK never retries, though reading again is
 * all it takes. A true refusal comes back the same and is passed on.
 */
export async function runTransaction<T>(
  db: Firestore, work: (tx: Transaction) => Promise<T>
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await runOnce(db, work)
    } catch (err) {
      if ((err as { code?: string })?.code !== 'permission-denied' || attempt >= 4) throw err
      await new Promise(done => setTimeout(done, attempt * 60 + Math.random() * 120))
    }
  }
}

/**
 * Adds a line to the audit trail inside the same transaction as the change it
 * describes, so there is never one without the other. Call it after all reads.
 */
export function auditTx(
  tx: Transaction,
  actor: Actor,
  entry: { action: string; entity: string; entity_id: string; summary: string }
) {
  tx.set(doc(collection(db, 'audit_log')), {
    ...entry,
    summary: entry.summary.slice(0, 500),
    actor_id: actor.uid,
    actor_name: actor.name,
    at: serverTimestamp(),
  })
}
