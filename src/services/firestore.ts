import {
  collection, doc, getDoc, getDocs, getCountFromServer, addDoc, updateDoc, query, where,
  onSnapshot,
} from 'firebase/firestore'
import type { DocumentData, QueryConstraint } from 'firebase/firestore'
import { db } from './firebase'
import { auditTx, bySeconds, ensure, live, must, now, requireActor, runTransaction } from './core'
import type { Actor } from './core'
import { closingId } from './payments'
import { daysAgo, formatMoney, monthKey, todayISO } from '../utils/formatters'
import { asBranch, branchName, branchOfReservation } from '../utils/branches'
import { isISODate, normalizePhone, parseAmount, validateEgyptianPhone } from '../utils/validators'
import type {
  Branch, Client, Expense, MonthlyClosing, Payment, Reservation,
  SessionReport, Service, TeamMember,
} from '../types'

/** Newest first by 'YYYY-MM-DD' + 'HH:mm'. */
function byDateDesc(a: DocumentData, b: DocumentData) {
  const l = `${a.date ?? ''} ${a.time ?? ''}`
  const r = `${b.date ?? ''} ${b.time ?? ''}`
  return r.localeCompare(l)
}

// ─── Users ──────────────────────────────────────────────────────────────────

export async function getUserById(uid: string) {
  const snap = await getDoc(doc(db, 'users', uid))
  return snap.exists() ? { id: snap.id, ...snap.data() } : null
}

/** Everyone on the internal team — super admins, partners, and assistants. */
export async function getAdmins(): Promise<TeamMember[]> {
  const snap = await getDocs(collection(db, 'users'))
  return live<TeamMember>(snap.docs).sort(bySeconds('created_at'))
}

// ─── Services ────────────────────────────────────────────────────────────────

/**
 * The catalogue, fetched once per session.
 *
 * Eight screens ask for it, several of them on every visit, and it changes
 * about as often as the clinic buys a new machine. The in-flight promise is
 * shared too, so two screens mounting together make one request rather than
 * two. Any write below clears it, so an edit shows up immediately.
 */
let servicesCache: Promise<Service[]> | null = null

export function invalidateServices() {
  servicesCache = null
}

export function getServices(): Promise<Service[]> {
  servicesCache ??= getDocs(collection(db, 'services'))
    .then(snap => live<Service>(snap.docs).sort(bySeconds('created_at')))
    .catch(err => {
      // A failed fetch must not become the answer for the rest of the session
      servicesCache = null
      throw err
    })
  return servicesCache
}

export async function getActiveServices(): Promise<Service[]> {
  const all = await getServices()
  return all.filter(s => s.is_active === true)
}

// ─── Clients ─────────────────────────────────────────────────────────────────

export async function getClients(): Promise<Client[]> {
  const snap = await getDocs(collection(db, 'clients'))
  return live<Client>(snap.docs).sort(bySeconds('created_at'))
}

/**
 * How many patient files there are, counted **on the server**.
 *
 * Firestore bills an aggregation at one read per 1,000 documents, so a number
 * that used to cost one read per patient on every dashboard load now costs
 * one, and stops growing with the clinic.
 */
export async function getClientCount(): Promise<number> {
  const snap = await getCountFromServer(
    query(collection(db, 'clients'), where('deleted_at', '==', null))
  )
  return snap.data().count
}

export async function getClientById(id: string) {
  const snap = await getDoc(doc(db, 'clients', id))
  return snap.exists() ? { id: snap.id, ...snap.data() } : null
}

export async function getClientByPhone(phone: string) {
  const q = query(collection(db, 'clients'), where('phone', '==', phone), where('deleted_at', '==', null))
  const snap = await getDocs(q)
  if (snap.empty) return null
  const d = snap.docs[0]
  return { id: d.id, ...d.data() }
}

/** One phone, one file — a second file splits a patient's history in two. */
async function checkClient(data: Partial<DocumentData>, exceptId?: string) {
  const out = { ...data }
  if ('name' in out) {
    out.name = String(out.name ?? '').trim().slice(0, 80)
    ensure(out.name.length >= 2, 'اكتبي اسم العميلة')
  }
  if ('phone' in out) {
    ensure(validateEgyptianPhone(String(out.phone ?? '')), 'رقم التليفون مش صحيح')
    out.phone = normalizePhone(String(out.phone))
    const owner = await getClientByPhone(out.phone) as Client | null
    ensure(!owner || owner.id === exceptId, `الرقم ده متسجل على ملف «${owner?.name ?? ''}»`)
  }
  if (out.age != null && out.age !== '') {
    const age = Number(out.age)
    ensure(Number.isInteger(age) && age >= 1 && age <= 120, 'السن مش صحيح')
    out.age = age
  }
  return out
}

export async function createClient(input: DocumentData) {
  const data = await checkClient({ name: '', phone: '', ...input })
  return addDoc(collection(db, 'clients'), {
    ...data,
    created_at: now(),
    deleted_at: null,
  })
}

/** Bookings this recent still get a message: thanks, a review, «محضرتيش». */
const COPIES_FROM_DAYS = 60

/**
 * Her name and number are copied onto each booking, follow-up and package, and that copy
 * is what a WhatsApp message goes to. So a corrected number is carried to every
 * one still in use. Returns how many could not be brought along.
 */
export async function updateClient(id: string, input: Partial<DocumentData>): Promise<number> {
  const data = await checkClient(input, id)
  await updateDoc(doc(db, 'clients', id), data)

  const copy: DocumentData = {}
  if ('name' in data) copy.client_name = data.name
  if ('phone' in data) copy.client_phone = data.phone
  const keys = Object.keys(copy)
  if (keys.length === 0) return 0

  const mine = (name: string) => getDocs(query(collection(db, name), where('client_id', '==', id)))
  const [bookings, followUps, packages] = await Promise.all([
    mine('reservations'), mine('follow_ups'), mine('client_packages'),
  ])
  const recent = daysAgo(COPIES_FROM_DAYS)
  const stale = [
    ...bookings.docs.filter(d => {
      const r = d.data()
      return r.deleted_at == null && (['pending', 'confirmed'].includes(r.status) || (r.date ?? '') >= recent)
    }),
    ...followUps.docs.filter(d => d.data().status === 'open'),
  ].filter(d => keys.some(k => d.data()[k] !== copy[k])).map(d => ({ ref: d.ref, patch: copy }))
  // A package carries her name only — it's what the list and its receipts print.
  if ('client_name' in copy) {
    for (const d of packages.docs) {
      if (d.data().client_name !== copy.client_name) {
        stale.push({ ref: d.ref, patch: { client_name: copy.client_name } })
      }
    }
  }
  // One at a time on purpose: an old booking the rules refuse must not undo the rest.
  const done = await Promise.allSettled(stale.map(d => updateDoc(d.ref, d.patch)))
  return done.filter(r => r.status === 'rejected').length
}

// ─── Reservations ────────────────────────────────────────────────────────────

/**
 * Bookings, narrowed **on the server**.
 *
 * `date`, `month` and `from`/`to` all become real query constraints, so a screen
 * that wants one day downloads one day. Reading the whole collection and
 * filtering here is what the bill is actually made of: every screen paid for
 * every booking the clinic had ever taken, and the price grew with the archive.
 *
 * Only `date` is constrained server-side at a time (a single range on one field
 * needs no composite index). `adminId` and `status` still filter here — by then
 * the set is already small.
 */
export interface ReservationFilters {
  adminId?: string
  date?: string
  month?: string
  status?: string
  /** One line's bookings, read off each booking's own snapshot. */
  branch?: Branch
  /** Inclusive 'YYYY-MM-DD' bounds. `from` alone means "from then on". */
  from?: string
  to?: string
  /**
   * Only what still owes money, however old it is. Money outstanding must
   * never fall off the end of a date window — a debt from last spring is
   * still a debt — and the set stays small on its own, because a clinic that
   * collects its money has few of these.
   */
  unsettled?: boolean
}

/** The server-side half of a filter, shared by the read and the listener. */
function reservationQuery(filters?: ReservationFilters) {
  const clauses: QueryConstraint[] = []

  if (filters?.unsettled) {
    clauses.push(where('payment_status', 'in', ['unpaid', 'partial']))
  } else if (filters?.date) {
    clauses.push(where('date', '==', filters.date))
  } else if (filters?.month) {
    clauses.push(where('date', '>=', `${filters.month}-01`))
    clauses.push(where('date', '<=', `${filters.month}-31`))
  } else {
    if (filters?.from) clauses.push(where('date', '>=', filters.from))
    if (filters?.to) clauses.push(where('date', '<=', filters.to))
    // Asked for on its own it must not pull in the whole archive to find a few.
    if (!clauses.length && filters?.status) clauses.push(where('status', '==', filters.status))
  }

  return clauses.length
    ? query(collection(db, 'reservations'), ...clauses)
    : query(collection(db, 'reservations'))
}

/** The client-side half — fields a single-field index can't cover for free. */
function narrowReservations(rows: Reservation[], filters?: ReservationFilters) {
  let results = rows
  if (filters?.branch) {
    const branch = filters.branch
    results = results.filter(r => branchOfReservation(r) === branch)
  }
  if (filters?.adminId) results = results.filter(r => r.admin_id === filters.adminId)
  if (filters?.status) results = results.filter(r => r.status === filters.status)
  return results
}

export async function getReservations(filters?: ReservationFilters): Promise<Reservation[]> {
  const snap = await getDocs(reservationQuery(filters))
  return narrowReservations(live<Reservation>(snap.docs).sort(byDateDesc), filters)
}

/**
 * The same query, kept open.
 *
 * A screen that polls pays for every document again on every tick; a listener
 * pays for the first load and then only for documents that actually change.
 * It is also simply correct: the desk sees a session close the moment the
 * doctor closes it, rather than up to half a minute later.
 *
 * Returns the unsubscribe function — call it when the screen goes away.
 */
export function watchReservations(
  filters: ReservationFilters | undefined,
  onData: (rows: Reservation[]) => void,
  onError?: (err: Error) => void
) {
  return onSnapshot(
    reservationQuery(filters),
    snap => onData(narrowReservations(live<Reservation>(snap.docs).sort(byDateDesc), filters)),
    err => onError?.(err)
  )
}

export async function getReservationsByClient(clientId: string): Promise<Reservation[]> {
  const q = query(collection(db, 'reservations'), where('client_id', '==', clientId))
  const snap = await getDocs(q)
  return live<Reservation>(snap.docs).sort(byDateDesc)
}

// ─── Timetable ───────────────────────────────────────────────────────────────

// ─── Session Reports ─────────────────────────────────────────────────────────

export async function getSessionReports(
  filters?: { adminId?: string; clientId?: string }
): Promise<SessionReport[]> {
  const snap = await getDocs(collection(db, 'session_reports'))
  let results = (snap.docs.map(d => ({ id: d.id, ...d.data() })) as SessionReport[])
    .sort(bySeconds('created_at'))
  if (filters?.adminId) results = results.filter(r => r.admin_id === filters.adminId)
  if (filters?.clientId) results = results.filter(r => r.client_id === filters.clientId)
  return results
}

export async function getSessionReportsByClient(clientId: string): Promise<SessionReport[]> {
  const q = query(collection(db, 'session_reports'), where('client_id', '==', clientId))
  const snap = await getDocs(q)
  return (snap.docs.map(d => ({ id: d.id, ...d.data() })) as SessionReport[])
    .sort(bySeconds('created_at'))
}

// ─── Reviews ─────────────────────────────────────────────────────────────────

export async function getReviews() {
  const snap = await getDocs(collection(db, 'reviews'))
  return live<DocumentData & { id: string }>(snap.docs).sort(bySeconds('created_at'))
}

export async function updateReview(id: string, data: Partial<DocumentData>) {
  return updateDoc(doc(db, 'reviews', id), data)
}

// ─── Payments / Collections (التحصيلات) ──────────────────────────────────────

/** Collections, narrowed on the server for the same reason as the bookings. */
export async function getPayments(
  filters?: {
    staffId?: string
    date?: string
    month?: string
    clientId?: string
    branch?: Branch
    /** Inclusive 'YYYY-MM-DD' bounds. */
    from?: string
    to?: string
  }
): Promise<Payment[]> {
  const clauses: QueryConstraint[] = []

  if (filters?.date) {
    clauses.push(where('date', '==', filters.date))
  } else if (filters?.from || filters?.to) {
    if (filters.from) clauses.push(where('date', '>=', filters.from))
    if (filters.to) clauses.push(where('date', '<=', filters.to))
  }

  const snap = await getDocs(
    clauses.length ? query(collection(db, 'payments'), ...clauses) : collection(db, 'payments')
  )
  let results = live<Payment>(snap.docs).sort(bySeconds('created_at'))
  if (filters?.branch) {
    const branch = filters.branch
    results = results.filter(p => asBranch(p.branch) === branch)
  }
  if (filters?.staffId) results = results.filter(p => p.staff_id === filters.staffId)
  // `month` predates the `date` index, so it stays a local filter
  if (filters?.month) results = results.filter(p => monthOf(p) === filters.month)
  if (filters?.clientId) results = results.filter(p => p.client_id === filters.clientId)
  return results
}

export async function getPaymentsByClient(clientId: string): Promise<Payment[]> {
  const q = query(collection(db, 'payments'), where('client_id', '==', clientId))
  const snap = await getDocs(q)
  return live<Payment>(snap.docs).sort(bySeconds('created_at'))
}

/** `month` was added later — fall back to slicing `date` for older records. */
export function monthOf(p: { month?: string; date?: string }): string {
  return p.month ?? (p.date ?? '').slice(0, 7)
}

// ─── Expenses (المصاريف) ─────────────────────────────────────────────────────

export async function getExpenses(
  filters?: { month?: string; branch?: Branch }
): Promise<Expense[]> {
  const snap = await getDocs(collection(db, 'expenses'))
  let results = live<Expense>(snap.docs).sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''))
  if (filters?.branch) {
    const branch = filters.branch
    results = results.filter(e => asBranch(e.branch) === branch)
  }
  if (filters?.month) results = results.filter(e => monthOf(e) === filters.month)
  return results
}

function checkExpense(data: Partial<DocumentData>): DocumentData {
  const out: DocumentData = { ...data }
  if ('title' in out) {
    out.title = String(out.title ?? '').trim().slice(0, 120)
    ensure(out.title.length >= 2, 'اكتبي بند المصروف')
  }
  if ('amount' in out) out.amount = must(parseAmount(out.amount))
  if ('date' in out) {
    ensure(isISODate(out.date), 'التاريخ مش صحيح')
    ensure(out.date <= todayISO(), 'مينفعش تسجلي مصروف بتاريخ لسه مجاش')
    out.month = monthKey(out.date)
  }
  return out
}

/** The month being written to must still be open — the rules enforce the same. */
async function assertOpen(date: string, branch: Branch) {
  const closing = await getMonthlyClosing(monthKey(date), branch)
  ensure(!closing?.locked, `حسابات شهر ${monthKey(date)} اتقفلت — المدير العام يقدر يفتحها`)
}

export async function createExpense(input: DocumentData) {
  const data = checkExpense({ title: '', amount: '', ...input, date: input.date || todayISO() })
  await assertOpen(data.date, asBranch(data.branch))
  return addDoc(collection(db, 'expenses'), { ...data, created_at: now(), deleted_at: null })
}

export async function updateExpense(id: string, input: Partial<DocumentData>, actorIn?: Actor | null) {
  const actor = requireActor(actorIn)
  const ref = doc(db, 'expenses', id)
  const before = (await getDoc(ref)).data() as Expense | undefined
  ensure(before && !before.deleted_at, 'المصروف ده مش موجود')
  const data = checkExpense(input)
  ensure(
    !before.cash_closing_id || (
      (data.amount ?? before.amount) === before.amount && (data.date ?? before.date) === before.date &&
      asBranch(data.branch ?? before.branch) === asBranch(before.branch)),
    'المبلغ ده جاي من تقفيل الدرج — صححيه من «تقفيل الدرج»'
  )
  await assertOpen(before.date, asBranch(before.branch))
  if (data.date) await assertOpen(data.date, asBranch(data.branch ?? before.branch))
  return runTransaction(db, async tx => {
    const fresh = (await tx.get(ref)).data() as Expense | undefined
    ensure(fresh && !fresh.deleted_at, 'المصروف ده مش موجود')
    tx.update(ref, data)
    auditTx(tx, actor, {
      action: 'expense.update', entity: 'expense', entity_id: id,
      summary: `تعديل مصروف «${fresh.title}» من ${formatMoney(fresh.amount)} إلى «${data.title ?? fresh.title}» ${formatMoney(data.amount ?? fresh.amount)}`,
    })
  })
}

export async function softDeleteExpense(id: string, actorIn?: Actor | null) {
  const actor = requireActor(actorIn)
  const ref = doc(db, 'expenses', id)
  const before = (await getDoc(ref)).data() as Expense | undefined
  ensure(before && !before.deleted_at, 'المصروف ده مش موجود')
  // The day's count still names this amount; dropped here, the two would disagree.
  ensure(!before.cash_closing_id, 'المصروف ده جاي من تقفيل الدرج — شيليه من «تقفيل الدرج» بالتصحيح')
  await assertOpen(before.date, asBranch(before.branch))
  return runTransaction(db, async tx => {
    const fresh = (await tx.get(ref)).data() as Expense | undefined
    ensure(fresh && !fresh.deleted_at, 'المصروف ده اتمسح بالفعل')
    tx.update(ref, { deleted_at: now() })
    auditTx(tx, actor, {
      action: 'expense.delete', entity: 'expense', entity_id: id,
      summary: `مسح مصروف «${fresh.title}» بتاريخ ${fresh.date} بقيمة ${formatMoney(fresh.amount)}`,
    })
  })
}

// ─── Monthly closing (الجرد الشهري) ──────────────────────────────────────────

export async function getMonthlyClosings(): Promise<MonthlyClosing[]> {
  const snap = await getDocs(collection(db, 'monthly_closings'))
  return (snap.docs.map(d => ({ id: d.id, ...d.data() })) as MonthlyClosing[])
    .sort((a, b) => (b.month ?? '').localeCompare(a.month ?? ''))
}

export async function getMonthlyClosing(
  month: string,
  branch: Branch = 'laser'
): Promise<MonthlyClosing | null> {
  const snap = await getDoc(doc(db, 'monthly_closings', closingId(month, branch)))
  return snap.exists() ? ({ id: snap.id, ...snap.data() } as MonthlyClosing) : null
}

/**
 * Signs a month off and locks it: from here on nothing dated in it can be added,
 * edited or voided, so the figures the partners split can't move afterwards.
 */
export async function saveMonthlyClosing(
  month: string, branch: Branch, data: DocumentData, actorIn?: Actor | null
) {
  const actor = requireActor(actorIn)
  ensure(/^\d{4}-(0[1-9]|1[0-2])$/.test(month), 'الشهر مش صحيح')
  ensure(month < monthKey(), 'الشهر لسه مخلصش — الإقفال بيتعمل بعد آخر يوم فيه')
  const ref = doc(db, 'monthly_closings', closingId(month, branch))
  return runTransaction(db, async tx => {
    // Two partners pressing the button together must not sign it twice.
    const snap = await tx.get(ref)
    ensure(!snap.data()?.locked, 'الشهر ده متقفل بالفعل')
    tx.set(ref, { ...data, month, branch, locked: true, closed_at: now() })
    auditTx(tx, actor, {
      action: 'month.close', entity: 'monthly_closing', entity_id: ref.id,
      summary: `قفل حسابات ${branchName(branch)} لشهر ${month}`,
    })
  })
}

/** Super admin only — reopens a month so a mistake in it can be fixed. */
export async function reopenMonth(month: string, branch: Branch, actorIn?: Actor | null) {
  const actor = requireActor(actorIn)
  const ref = doc(db, 'monthly_closings', closingId(month, branch))
  return runTransaction(db, async tx => {
    const snap = await tx.get(ref)
    ensure(snap.data()?.locked, 'الشهر ده مفتوح بالفعل')
    tx.update(ref, { locked: false })
    auditTx(tx, actor, {
      action: 'month.reopen', entity: 'monthly_closing', entity_id: ref.id,
      summary: `إعادة فتح حسابات ${branchName(branch)} لشهر ${month}`,
    })
  })
}

// ─── Settings ────────────────────────────────────────────────────────────────

export async function getClinicSettings() {
  const snap = await getDoc(doc(db, 'settings', 'clinic'))
  return snap.exists() ? snap.data() : null
}

// ─── Bookings and money live in their own modules ────────────────────────────

export { closingId }
