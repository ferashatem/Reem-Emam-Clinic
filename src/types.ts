import type { Timestamp } from 'firebase/firestore'

/** Only the clinic team has accounts — visitors book without signing in. */
export type Role = 'super_admin' | 'admin' | 'staff'

/** One thing a desk account may or may not do — see `utils/permissions.ts`. */
export type Permission =
  | 'booking' | 'confirm' | 'cancel' | 'close' | 'collect' | 'discount'
  | 'packages' | 'cash' | 'clients' | 'clinical' | 'follow_ups' | 'inventory'

/** Only `false` takes something away: a missing name means allowed. */
export type Permissions = Partial<Record<Permission, boolean>>

export interface TeamMember {
  id: string
  uid: string
  username?: string
  name: string
  phone?: string
  email?: string
  role: Role
  /** Read for the desk only; the partners and the owner can do it all. */
  permissions?: Permissions
  is_active: boolean
  working_hours?: string
  created_by?: string
  created_at?: Timestamp
  deleted_at?: Timestamp | null
}

/**
 * The two lines the place runs: the laser centre, and the consultation clinic
 * («كشف») next to it. They sit in different rooms and keep different books, so
 * an hour spoken for in one says nothing about the same hour in the other.
 *
 * Everything written before the clinic existed is laser work, which is why
 * absent always reads as `laser` — see `asBranch` in `utils/branches.ts`.
 */
export type Branch = 'laser' | 'consult'

export type ReservationStatus = 'pending' | 'confirmed' | 'completed' | 'cancelled' | 'no_show'
export type PaymentStatus = 'unpaid' | 'partial' | 'paid'
export type PaymentMethod = 'cash' | 'instapay' | 'wallet' | 'card'
export type ExpenseCategory =
  | 'electricity' | 'water' | 'rent' | 'salaries'
  | 'supplies' | 'maintenance' | 'marketing' | 'other'

/** What she must be asked before a laser is pointed at her. */
export interface MedicalProfile {
  /** Fitzpatrick phototype, 1–6 — what the safe energy range hangs on. */
  fitzpatrick?: number | null
  pregnant?: boolean
  breastfeeding?: boolean
  /** Roaccutane and friends, now or within the last six months. */
  isotretinoin?: boolean
  photosensitizing_meds?: boolean
  keloid_history?: boolean
  epilepsy?: boolean
  pacemaker?: boolean
  diabetes?: boolean
  herpes_history?: boolean
  active_skin_infection?: boolean
  recent_tan?: boolean
  allergies?: string
  current_medications?: string
  chronic_conditions?: string
  updated_at?: Timestamp
  updated_by?: string
  updated_by_name?: string
}

export interface Client {
  id: string
  uid?: string | null
  name: string
  phone: string
  email?: string
  age?: number
  skin_type?: string
  source?: string
  notes?: string
  medical?: MedicalProfile | null
  created_at?: Timestamp
  deleted_at?: Timestamp | null
}

export interface Service {
  id: string
  name: string
  /**
   * Which line sells this. Only a main service carries one — a variant is
   * always in the same room as the service above it, so it inherits rather
   * than storing its own. Absent = `laser`.
   */
  branch?: Branch
  /**
   * Set when this doc is a variant *inside* another service — the device under
   * «ليزر», the area under «شعر». Null/absent = a main service the client picks
   * first. A main service that has variants is never booked directly.
   */
  parent_id?: string | null
  description?: string
  /**
   * How long a session of this service runs. It's what decides whether another
   * client still fits in the same hour. A type may set its own; blank means it
   * takes its service's length.
   */
  duration_minutes?: number
  /** What one session of this service costs. */
  price?: number | null
  is_active?: boolean
  created_at?: Timestamp
  deleted_at?: Timestamp | null
}

export interface Reservation {
  id: string
  /**
   * The line this booking belongs to, snapshotted from its service the same
   * way `service_name` is. It's what keeps the two schedules apart, so it has
   * to be readable without looking the service up again — and it has to stay
   * put even if the service is later moved to the other line.
   */
  branch?: Branch
  client_id: string
  client_name?: string
  client_phone?: string
  service_id: string
  service_name?: string
  /**
   * How long this session runs, snapshotted at booking time. An hour holds 60
   * minutes in total, so a 15-minute session leaves 45 for whoever books next;
   * one longer than an hour holds every hour it reaches into. Absent = the booking holds the whole hour.
   */
  duration_minutes?: number | null
  /**
   * Final agreed total. Stays 0 until the session is closed — nothing is
   * charged against a booking until someone has actually agreed the figure.
   */
  price_at_booking: number
  /** Set when the session was closed and priced. Null = not priced yet. */
  priced_at?: Timestamp | null
  /** Sum of all payments recorded against this reservation. */
  paid_amount?: number
  payment_status?: PaymentStatus
  date: string   // YYYY-MM-DD
  time: string   // HH:mm
  status: ReservationStatus
  notes?: string
  admin_id?: string | null
  booked_by?: 'client' | 'staff' | 'admin'
  reviewed?: boolean
  /** The payment that last moved `paid_amount` — the rules check the two agree. */
  last_payment_id?: string | null
  /** Set when the session was taken out of a prepaid package instead of charged. */
  package_id?: string | null
  package_name?: string | null
  /** What came off the listed price, and why. */
  discount?: number
  discount_reason?: string
  /** When she walked in. Cleared when the booking moves or is called off. */
  arrived_at?: Timestamp | null
  /** Who actually did the session — what the performance report counts. */
  performed_by?: string | null
  performed_by_name?: string | null
  completed_at?: Timestamp | null
  cancel_reason?: string
  created_at?: Timestamp
  deleted_at?: Timestamp | null
}

/**
 * `payment` is money in, `refund` is money handed back. `amount` is positive on
 * both — always total them through `signedAmount` (utils/pricing), never by
 * adding `amount` up directly.
 */
export type PaymentKind = 'payment' | 'refund'

export interface Payment {
  id: string
  /** Absent = `payment`; refunds came later. */
  kind?: PaymentKind
  /** Set when the money is for a package rather than for one session. */
  package_id?: string | null
  delete_reason?: string
  deleted_by_name?: string
  /** Which line's books this money lands in. Absent = `laser`. */
  branch?: Branch
  client_id: string
  client_name?: string
  reservation_id?: string | null
  amount: number
  method: PaymentMethod
  note?: string
  date: string    // YYYY-MM-DD
  month: string   // YYYY-MM
  staff_id?: string
  staff_name?: string
  created_at?: Timestamp
  deleted_at?: Timestamp | null
}

export interface Expense {
  id: string
  /**
   * Which line pays this bill. The books are separate, so a shared cost (rent
   * on one floor, a shared receptionist) has to be entered once per line for
   * the share each one carries — there is no "both" on purpose.
   */
  branch?: Branch
  title: string
  category: ExpenseCategory
  amount: number
  date: string    // YYYY-MM-DD
  month: string   // YYYY-MM
  note?: string
  /** Set when it was paid out of the drawer: the amount belongs to that day's count. */
  cash_closing_id?: string
  created_by?: string
  created_by_name?: string
  created_at?: Timestamp
  deleted_at?: Timestamp | null
}

export interface PartnerShare {
  name: string
  amount: number
}

/** Locked snapshot of a month's numbers — the "جرد" the partners sign off on. */
export interface MonthlyClosing {
  /** `{YYYY-MM}_{branch}` — each line closes its own month independently. */
  id: string
  branch?: Branch
  month: string
  total_revenue: number
  total_expenses: number
  net_profit: number
  partners: PartnerShare[]
  payments_count: number
  sessions_count: number
  notes?: string
  closed_by?: string
  closed_by_name?: string
  closed_at?: Timestamp
  /** While true, nothing dated in this month may be added, edited or voided. */
  locked?: boolean
}

export interface SessionReport {
  id: string
  reservation_id?: string
  client_id: string
  admin_id?: string
  diagnosis?: string
  treatment?: string
  products_used?: string
  next_steps?: string
  medicines?: unknown
  prohibited_items?: string
  food_recommendations?: string
  photos?: string[]
  session_date?: Timestamp
  created_at?: Timestamp
}

// ─── Packages (الباكدجات) ────────────────────────────────────────────────────

/** Something the clinic sells: N sessions of these services for one price. */
export interface PackageTemplate {
  id: string
  name: string
  branch: Branch
  /** Main services it covers. A type under one of them is covered with it. */
  service_ids: string[]
  sessions: number
  price: number
  /** Days from the sale until it lapses. 0 = never. */
  validity_days: number
  description?: string
  is_active: boolean
  created_at?: Timestamp
  deleted_at?: Timestamp | null
}

export type ClientPackageStatus = 'active' | 'finished' | 'cancelled'

/** One sold package. Name, services and price are pinned at the sale. */
export interface ClientPackage {
  id: string
  client_id: string
  client_name: string
  template_id: string | null
  name: string
  branch: Branch
  service_ids: string[]
  sessions_total: number
  sessions_used: number
  price: number
  paid_amount: number
  payment_status: PaymentStatus
  last_payment_id?: string | null
  last_reservation_id?: string | null
  sold_at: string           // YYYY-MM-DD
  expires_at: string | null // YYYY-MM-DD, last valid day
  status: ClientPackageStatus
  cancel_reason?: string
  sold_by?: string
  sold_by_name?: string
  created_at?: Timestamp
  deleted_at?: Timestamp | null
}

// ─── Clinical ────────────────────────────────────────────────────────────────

export type SkinReaction = 'none' | 'mild_redness' | 'edema' | 'burn' | 'blister' | 'hyperpigmentation' | 'other'

/** One body area as it was actually treated. */
export interface TreatedArea {
  area: string
  fluence?: number | null        // J/cm²
  pulse_width?: number | null    // ms
  spot_size?: number | null      // mm
  frequency?: number | null      // Hz
  shots?: number | null
}

/** The laser sheet: what the machine was set to, and how the skin took it. */
export interface TreatmentRecord {
  id: string
  client_id: string
  client_name?: string
  reservation_id: string | null
  date: string
  session_number?: number | null
  device_id: string | null
  device_name?: string
  areas: TreatedArea[]
  total_shots: number
  fitzpatrick?: number | null
  cooling?: string
  reaction: SkinReaction
  reaction_notes?: string
  notes?: string
  /** Days until she's due back; drives the follow-up it creates. */
  next_session_days?: number | null
  photos_before?: string[]
  photos_after?: string[]
  operator_id: string
  operator_name?: string
  created_at?: Timestamp
  updated_at?: Timestamp
  deleted_at?: Timestamp | null
}

export interface Consent {
  id: string
  client_id: string
  client_name: string
  title: string
  /** The exact text she signed — kept even if the clinic's wording changes. */
  body: string
  signer_name: string
  /** PNG data URL of the signature. */
  signature: string
  signed_date: string
  created_by: string
  created_by_name?: string
  created_at?: Timestamp
  revoked_at?: Timestamp | null
  revoked_by?: string
}

export type FollowUpStatus = 'open' | 'done' | 'dismissed'

export interface FollowUp {
  id: string
  client_id: string
  client_name: string
  client_phone: string
  due_date: string
  reason: string
  source: 'treatment' | 'manual' | 'no_show'
  status: FollowUpStatus
  contacted_at?: Timestamp | null
  note?: string
  /** The day she missed, on a follow-up a no-show opened. */
  missed_date?: string
  closed_at?: Timestamp | null
  closed_by?: string
  created_by: string
  created_at?: Timestamp
}

// ─── Operations ──────────────────────────────────────────────────────────────

export type DeviceStatus = 'active' | 'maintenance' | 'retired'

export interface Device {
  id: string
  name: string
  model?: string
  serial?: string
  branch: Branch
  status: DeviceStatus
  /** Lifetime shot counter — treatment sheets add to it, nothing lowers it. */
  shots_count: number
  /** Counter reading when the current lamp/handpiece went in. */
  lamp_started_at_shots: number
  /** Shots the lamp is rated for. 0 = not tracked. */
  lamp_life_shots: number
  last_maintenance?: string | null
  next_maintenance?: string | null
  notes?: string
  last_treatment_id?: string | null
  created_at?: Timestamp
  deleted_at?: Timestamp | null
}

export interface DeviceLog {
  id: string
  device_id: string
  kind: 'maintenance' | 'lamp_change' | 'fault' | 'note'
  date: string
  description: string
  cost: number
  shots_at: number
  created_by: string
  created_by_name?: string
  created_at?: Timestamp
}

export interface InventoryItem {
  id: string
  name: string
  unit: string
  branch: Branch
  quantity: number
  min_quantity: number
  unit_cost: number
  expires_at?: string | null
  supplier?: string
  notes?: string
  last_movement_id?: string | null
  created_at?: Timestamp
  deleted_at?: Timestamp | null
}

export interface StockMovement {
  id: string
  item_id: string
  item_name: string
  kind: 'in' | 'out' | 'adjust'
  /** Signed: what the quantity moved by. */
  delta: number
  quantity_after: number
  reason?: string
  date: string
  created_by: string
  created_by_name?: string
  created_at?: Timestamp
}

/** End-of-day count of the drawer — one doc per line per day. */
export interface CashClosing {
  id: string
  date: string
  branch: Branch
  opening_cash: number
  /** Cash payments minus cash refunds the system recorded that day. */
  system_cash: number
  /** All the cash that left the drawer: small expenses plus what a partner took. */
  cash_out: number
  /** The part of `cash_out` that was spent — it is in the expenses too. Absent on old counts. */
  expense_out?: number
  expense_note?: string
  counted_cash: number
  difference: number
  note?: string
  closed_by: string
  closed_by_name?: string
  closed_at?: Timestamp
  /** Who handed the count in stays on it; a correction signs beside, not over. */
  corrected_by?: string
  corrected_by_name?: string
  corrected_at?: Timestamp
}

export interface AuditEntry {
  id: string
  action: string
  entity: string
  entity_id: string
  /** One readable Arabic line — what happened, to whom, how much. */
  summary: string
  actor_id: string
  actor_name: string
  at?: Timestamp
}

/** `settings/public` — the only settings the website may read. */
export interface PublicSettings {
  booking_enabled: boolean
  /** Specific days off, 'YYYY-MM-DD'. */
  closed_dates: string[]
  /** Weekly days off, 0 = Sunday … 6 = Saturday. */
  closed_weekdays: number[]
}
