import { readFileSync } from 'node:fs'
import { initializeTestEnvironment } from '@firebase/rules-unit-testing'
import type { RulesTestEnvironment } from '@firebase/rules-unit-testing'
import { createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut } from 'firebase/auth'
import { doc, getDoc, setDoc } from 'firebase/firestore'
import type { DocumentData } from 'firebase/firestore'
import { auth, firebaseConfig } from '../../src/services/firebase'
import { invalidateServices } from '../../src/services/firestore'
import { todayISO } from '../../src/utils/formatters'
import type { Service } from '../../src/types'

export type Who = 'owner' | 'doctor' | 'desk'
const ROLES = { owner: 'super_admin', doctor: 'admin', desk: 'staff' } as const
export const uids = {} as Record<Who, string>

let env: RulesTestEnvironment
export const testEnv = () => env

export async function startEnv() {
  env = await initializeTestEnvironment({
    projectId: firebaseConfig.projectId,
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 },
  })
  for (const who of Object.keys(ROLES) as Who[]) {
    const email = `${who}@test.local`
    const cred = await createUserWithEmailAndPassword(auth, email, 'secret123')
      .catch(() => signInWithEmailAndPassword(auth, email, 'secret123'))
    uids[who] = cred.user.uid
  }
  await signOut(auth)
}

/** Writes past the rules — for setting a scene, never for the thing under test. */
export async function seed(path: string, data: DocumentData) {
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore() as never, path), data)
  })
}

export async function peek(path: string): Promise<DocumentData | undefined> {
  let out: DocumentData | undefined
  await env.withSecurityRulesDisabled(async ctx => {
    out = (await getDoc(doc(ctx.firestore() as never, path))).data()
  })
  return out
}

export const SERVICES: Service[] = [
  { id: 'laser', name: 'ليزر', branch: 'laser', parent_id: null, duration_minutes: 30, price: 500, is_active: true },
  { id: 'candela', name: 'كانديلا', parent_id: 'laser', is_active: true },
  { id: 'hour', name: 'جلسة ساعة', branch: 'laser', parent_id: null, duration_minutes: 60, price: 900, is_active: true },
  { id: 'long', name: 'جسم كامل', branch: 'laser', parent_id: null, duration_minutes: 90, price: 2000, is_active: true },
  { id: 'consult', name: 'كشف', branch: 'consult', parent_id: null, duration_minutes: 60, price: 300, is_active: true },
]

export async function reset() {
  await env.clearFirestore()
  invalidateServices()
  for (const who of Object.keys(ROLES) as Who[]) {
    await seed(`users/${uids[who]}`, { uid: uids[who], name: who, role: ROLES[who], is_active: true, deleted_at: null })
  }
  for (const { id, ...s } of SERVICES) await seed(`services/${id}`, { ...s, deleted_at: null })
  await seed('clients/sara', { name: 'سارة', phone: '+201012345678', deleted_at: null })
  await seed('clients/mona', { name: 'منى', phone: '+201112345678', deleted_at: null })
}

export async function login(who: Who | null) {
  if (who) await signInWithEmailAndPassword(auth, `${who}@test.local`, 'secret123')
  else await signOut(auth)
}

export const SARA = { id: 'sara', name: 'سارة', phone: '+201012345678' }
export const MONA = { id: 'mona', name: 'منى', phone: '+201112345678' }

export async function seedBooking(id: string, extra: DocumentData = {}) {
  await seed(`reservations/${id}`, {
    client_id: 'sara', client_name: 'سارة', client_phone: '+201012345678',
    service_id: 'candela', service_name: 'ليزر — كانديلا', branch: 'laser',
    duration_minutes: 30, date: todayISO(), time: '10:00', status: 'confirmed',
    booked_by: 'staff', admin_id: uids.desk, price_at_booking: 0, priced_at: null,
    paid_amount: 0, payment_status: 'unpaid', notes: '', deleted_at: null, ...extra,
  })
}

export function inDays(n: number): string {
  const d = new Date()
  d.setDate(d.getDate() + n)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
