import {
  connectAuthEmulator,
  createUserWithEmailAndPassword,
  deleteUser,
  getAuth,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
} from 'firebase/auth'
import type { User } from 'firebase/auth'
import { initializeApp, deleteApp } from 'firebase/app'
import { collection, doc, getDocs, query, where } from 'firebase/firestore'
import type { Transaction } from 'firebase/firestore'
import { auth, db, firebaseConfig } from './firebase'
import { ClinicError, auditTx, ensure, now, requireActor, runTransaction } from './core'
import type { Actor } from './core'
import { normalizePhone, validateEgyptianPhone } from '../utils/validators'
import { PERMISSIONS, fullPermissions } from '../utils/permissions'
import type { Permissions, Role, TeamMember } from '../types'

// Only the clinic team has accounts — clients book from the public site without
// signing in. Team members log in with a username + password; Firebase Auth
// works with emails, so each username maps to a synthetic email under this
// domain. The domain is never emailed to.
const TEAM_EMAIL_DOMAIN = 'team.reem-emam.app'
export const MIN_PASSWORD = 8
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/**
 * Accounts created through the app use a bare username; accounts created
 * straight from the Firebase console use a real email. Anything already
 * containing '@' is passed through untouched so both kinds can sign in.
 */
export function usernameToEmail(username: string): string {
  const value = username.trim().toLowerCase()
  return value.includes('@') ? value : `${value}@${TEAM_EMAIL_DOMAIN}`
}

/** Signs a team member (admin/staff) in with their username + password. */
export async function signInWithUsername(username: string, password: string) {
  return signInWithEmailAndPassword(auth, usernameToEmail(username), password)
}

/** Only a real mailbox can receive a reset link — a bare username has none. */
export function hasRealEmail(m: Pick<TeamMember, 'email'>): boolean {
  const email = m.email?.trim().toLowerCase() ?? ''
  return EMAIL.test(email) && !email.endsWith(`@${TEAM_EMAIL_DOMAIN}`)
}

export async function sendTeamPasswordReset(m: Pick<TeamMember, 'email'>) {
  ensure(hasRealEmail(m), 'الحساب ده باسم مستخدم من غير إيميل حقيقي — مينفعش يتبعتله لينك')
  auth.languageCode = 'ar'
  try {
    await sendPasswordResetEmail(auth, m.email!.trim())
  } catch (err) {
    throw arabicAuthError(err)
  }
}

/** Firebase Auth's refusals, in words the owner can act on. */
function arabicAuthError(err: unknown): unknown {
  const code = (err as { code?: string } | null)?.code ?? ''
  const text: Record<string, string> = {
    'auth/email-already-in-use': 'الإيميل ده متسجّل قبل كده — استخدمي إيميل تاني',
    'auth/weak-password': `الباسورد ضعيف — لازم ${MIN_PASSWORD} حروف وأرقام على الأقل`,
    'auth/password-does-not-meet-requirements': 'الباسورد ضعيف — استخدمي حروف كبيرة وصغيرة وأرقام',
    'auth/invalid-email': 'الإيميل مش صحيح',
    'auth/missing-email': 'اكتبي الإيميل',
    'auth/user-not-found': 'مفيش حساب دخول بالإيميل ده',
    'auth/too-many-requests': 'محاولات كتير ورا بعض — استني شوية وحاولي تاني',
    'auth/operation-not-allowed': 'فعّلي Email/Password من إعدادات Firebase Authentication',
    'auth/network-request-failed': 'مفيش اتصال بالإنترنت — حاولي تاني',
  }
  return text[code] ? new ClinicError(text[code]) : err
}

// ─── The team ────────────────────────────────────────────────────────────────

const ROLE_NAMES: Record<Role, string> = {
  super_admin: 'مدير عام', admin: 'شريكة', staff: 'استقبال',
}

export interface MemberInput {
  name: string
  phone?: string
  working_hours?: string
  role: Role
  /** What a desk account may do. Left out, an account keeps what it has. */
  permissions?: Permissions
}

function cleanMember(v: MemberInput) {
  const name = v.name.trim()
  ensure(name.length >= 2, 'اكتبي الاسم')
  ensure(Object.hasOwn(ROLE_NAMES, v.role), 'اختاري الصلاحية')
  const phone = v.phone?.trim() ?? ''
  ensure(!phone || validateEgyptianPhone(phone), 'رقم التليفون مش صحيح')
  return {
    name: name.slice(0, 80),
    phone: phone ? normalizePhone(phone) : '',
    working_hours: (v.working_hours ?? '').trim().slice(0, 80),
    role: v.role,
    ...(v.permissions && { permissions: fullPermissions(v.permissions) }),
  }
}

/** « — شال: … · ضاف: …», for the trail. Empty when nothing moved. */
function permissionChanges(before: Permissions | undefined, after: Permissions | undefined): string {
  if (!after) return ''
  const names = (on: boolean) => PERMISSIONS
    .filter(p => (before?.[p.key] !== false) !== on && (after[p.key] !== false) === on)
    .map(p => p.label).join('، ')
  const [added, removed] = [names(true), names(false)]
  return `${removed && ` — اتشال: ${removed}`}${added && ` — اتضاف: ${added}`}`
}

/** Every account ever made with this email, deleted ones included. */
async function accountsWithEmail(email: string): Promise<TeamMember[]> {
  const snap = await getDocs(query(collection(db, 'users'), where('email', '==', email)))
  return snap.docs.map(d => ({ id: d.id, ...d.data() }) as TeamMember)
}

/** The email belongs to an account that was deleted — it can only be brought back. */
export class DeletedMemberError extends ClinicError {
  member: TeamMember
  constructor(member: TeamMember) {
    super(`الإيميل ده كان لحساب «${member.name}» واتمسح — رجّعيه بدل ما تعملي واحد جديد`)
    this.name = 'DeletedMemberError'
    this.member = member
  }
}

/**
 * Opens a login and its profile. They live in two systems, so when the profile
 * can't be written the login is taken back — left behind, it would block the
 * email for good while showing nowhere.
 *
 * Runs on a throw-away second app: creating a user signs the app in as her, and
 * the owner's own session must not move.
 */
export async function createTeamMember(
  input: MemberInput & { email: string; password: string }, actorIn?: Actor | null
): Promise<string> {
  const actor = requireActor(actorIn)
  const data = cleanMember(input)
  const email = input.email.trim().toLowerCase()
  ensure(EMAIL.test(email), 'اكتبي إيميل صحيح')
  ensure(input.password.length >= MIN_PASSWORD, `الباسورد لازم ${MIN_PASSWORD} حروف وأرقام على الأقل`)
  ensure(input.password === input.password.trim(), 'الباسورد مينفعش يبدأ أو ينتهي بمسافة')
  const known = await accountsWithEmail(email)
  ensure(!known.some(m => m.deleted_at == null), 'الإيميل ده متسجّل قبل كده — استخدمي إيميل تاني')
  if (known.length) throw new DeletedMemberError(known[0])

  const app = initializeApp(firebaseConfig, `secondary-${Date.now()}`)
  const secondary = getAuth(app)
  // Without this a local run would open real logins on the live project.
  if (auth.emulatorConfig) {
    const { protocol, host, port } = auth.emulatorConfig
    connectAuthEmulator(secondary, `${protocol}://${host}:${port}`, { disableWarnings: true })
  }
  try {
    let user: User
    try {
      user = (await createUserWithEmailAndPassword(secondary, email, input.password)).user
    } catch (err) {
      // No profile carries this email (checked above), so it is a stray login.
      ensure(
        (err as { code?: string }).code !== 'auth/email-already-in-use',
        'الإيميل ده متسجّل كحساب دخول قديم من غير بيانات في السيستم — استخدمي إيميل تاني، أو امسحيه من Firebase Authentication الأول'
      )
      throw arabicAuthError(err)
    }
    try {
      await runTransaction(db, async tx => {
        await assertOwner(tx, actor.uid)
        tx.set(doc(db, 'users', user.uid), {
          ...data, uid: user.uid, email, is_active: true,
          created_by: actor.uid, created_at: now(), deleted_at: null,
        })
        auditTx(tx, actor, {
          action: 'member.create', entity: 'user', entity_id: user.uid,
          summary: `إضافة حساب «${data.name}» بصلاحية ${ROLE_NAMES[data.role]}${data.role === 'staff' ? permissionChanges(undefined, data.permissions) : ''}`,
        })
      })
    } catch (err) {
      console.error('createTeamMember: profile write failed', err)
      try {
        await deleteUser(user)
      } catch (undoErr) {
        console.error('createTeamMember: could not remove the login', undoErr)
        throw new ClinicError(
          `الحساب اتعمل نصه بس: الدخول بـ ${email} اتفتح لكن بياناته ماتحفظتش. امسحيه من Firebase Authentication وبعدين ضيفيه تاني`
        )
      }
      throw err instanceof ClinicError ? err
        : new ClinicError('الحساب ماتعملش — حصلت مشكلة في حفظ البيانات. حاولي تاني')
    }
    return user.uid
  } finally {
    await deleteApp(app)
  }
}

/**
 * Only an active owner changes the team, and never her own access — so there is
 * always one left. It is read inside the transaction: of two owners demoting
 * each other at once, the second finds she no longer is one.
 */
async function assertOwner(tx: Transaction, uid: string) {
  const me = (await tx.get(doc(db, 'users', uid))).data()
  ensure(
    me?.role === 'super_admin' && me.is_active === true && me.deleted_at == null,
    'المدير العام بس هو اللي يقدر يعدّل حسابات الفريق'
  )
}

async function changeMember(
  id: string, actor: Actor,
  build: (m: TeamMember) => { patch: Partial<TeamMember>; action: string; summary: string }
) {
  const ref = doc(db, 'users', id)
  await runTransaction(db, async tx => {
    await assertOwner(tx, actor.uid)
    const snap = await tx.get(ref)
    ensure(snap.exists(), 'الحساب ده مش موجود')
    const { patch, action, summary } = build({ ...snap.data(), id: snap.id } as TeamMember)
    tx.update(ref, patch)
    auditTx(tx, actor, { action, entity: 'user', entity_id: id, summary })
  })
}

export async function updateTeamMember(id: string, input: MemberInput, actorIn?: Actor | null) {
  const actor = requireActor(actorIn)
  const data = cleanMember(input)
  await changeMember(id, actor, m => {
    ensure(m.deleted_at == null, 'الحساب ده اتمسح')
    const roleChanged = m.role !== data.role
    ensure(!roleChanged || id !== actor.uid, 'مينفعش تغيّري صلاحيتك انتي')
    // Kept on a partner's account but never read there, so it isn't news either.
    const moved = data.role === 'staff' ? permissionChanges(m.permissions, data.permissions) : ''
    return {
      patch: data,
      action: roleChanged ? 'member.role' : moved ? 'member.permissions' : 'member.update',
      summary: (roleChanged
        ? `تغيير صلاحية «${data.name}» من ${ROLE_NAMES[m.role] ?? m.role} إلى ${ROLE_NAMES[data.role]}`
        : `تعديل ${moved ? 'صلاحيات' : 'بيانات'} حساب «${data.name}»`) + moved,
    }
  })
}

export async function setTeamMemberActive(id: string, active: boolean, actorIn?: Actor | null) {
  const actor = requireActor(actorIn)
  ensure(id !== actor.uid, 'مينفعش تعطّلي حسابك انتي')
  await changeMember(id, actor, m => {
    ensure(m.deleted_at == null, 'الحساب ده اتمسح')
    return {
      patch: { is_active: active },
      action: active ? 'member.enable' : 'member.disable',
      summary: `${active ? 'تفعيل' : 'تعطيل'} حساب «${m.name}»`,
    }
  })
}

/** The login itself stays in Firebase Auth; without a live profile it opens nothing. */
export async function deleteTeamMember(id: string, actorIn?: Actor | null) {
  const actor = requireActor(actorIn)
  ensure(id !== actor.uid, 'مينفعش تمسحي حسابك انتي')
  await changeMember(id, actor, m => {
    ensure(m.deleted_at == null, 'الحساب ده اتمسح بالفعل')
    return {
      patch: { deleted_at: now(), is_active: false },
      action: 'member.delete', summary: `مسح حساب «${m.name}»`,
    }
  })
}

/** Brings a deleted account back with fresh details. Her old password still works. */
export async function restoreTeamMember(id: string, input: MemberInput, actorIn?: Actor | null) {
  const actor = requireActor(actorIn)
  const data = cleanMember(input)
  await changeMember(id, actor, m => {
    ensure(m.deleted_at != null, 'الحساب ده موجود بالفعل')
    return {
      patch: { ...data, deleted_at: null, is_active: true },
      action: 'member.restore',
      summary: `استرجاع حساب «${data.name}» بصلاحية ${ROLE_NAMES[data.role]}${data.role === 'staff' ? permissionChanges(m.permissions, data.permissions) : ''}`,
    }
  })
}

/** Signs out the currently authenticated user session. */
export async function signOut(): Promise<void> {
  await firebaseSignOut(auth)
}
