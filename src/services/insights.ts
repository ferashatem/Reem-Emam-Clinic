import {
  collection, documentId, getDocs, query, Timestamp, where,
} from 'firebase/firestore'
import type { QueryConstraint } from 'firebase/firestore'
import { db } from './firebase'
import { live } from './core'
import { getPayments, getReservations } from './firestore'
import { addDays } from '../utils/ops'
import { todayISO } from '../utils/formatters'
import type { Client, ClientPackage, FollowUp, Payment, Reservation } from '../types'

/** Read-only queries behind the reports and the dashboard, each one windowed. */

async function packagesWhere(...by: QueryConstraint[]): Promise<ClientPackage[]> {
  return live<ClientPackage>((await getDocs(query(collection(db, 'client_packages'), ...by))).docs)
}

export const getUnsettledPackages = () => packagesWhere(where('payment_status', 'in', ['unpaid', 'partial']))

const PACKAGE_WARN_DAYS = 14

/** Still has sessions, and lapses within two weeks. */
export async function getExpiringPackages(today = todayISO()): Promise<ClientPackage[]> {
  const rows = await packagesWhere(
    where('expires_at', '>=', today), where('expires_at', '<=', addDays(today, PACKAGE_WARN_DAYS))
  )
  return rows.filter(p => p.status === 'active' && p.sessions_used < p.sessions_total)
}

export async function getDueFollowUps(today = todayISO()): Promise<FollowUp[]> {
  const snap = await getDocs(query(collection(db, 'follow_ups'), where('status', '==', 'open')))
  return live<FollowUp>(snap.docs).filter(f => f.due_date <= today)
}

/** The packages these sessions came out of, whenever they were sold. */
async function packagesOf(rows: Reservation[]): Promise<Map<string, ClientPackage>> {
  const ids = [...new Set(rows.map(r => r.package_id).filter((id): id is string => !!id))]
  const chunks: string[][] = []
  // Firestore takes at most 30 values in an `in`.
  for (let i = 0; i < ids.length; i += 30) chunks.push(ids.slice(i, i + 30))
  const found = await Promise.all(chunks.map(c => packagesWhere(where(documentId(), 'in', c))))
  return new Map(found.flat().map(p => [p.id, p]))
}

export interface AnalyticsData {
  reservations: Reservation[]
  payments: Payment[]
  sold: ClientPackage[]
  packages: Map<string, ClientPackage>
  /** Files opened since the period began. */
  newClients: Set<string>
  unsettled: Reservation[]
  unsettledPackages: ClientPackage[]
}

export async function getAnalyticsData({ from, to }: { from: string; to: string }): Promise<AnalyticsData> {
  const [y, m, d] = from.split('-').map(Number)
  const [reservations, payments, sold, clients, unsettled, unsettledPackages] = await Promise.all([
    getReservations({ from, to }),
    getPayments({ from, to }),
    packagesWhere(where('sold_at', '>=', from), where('sold_at', '<=', to)),
    getDocs(query(collection(db, 'clients'), where('created_at', '>=', Timestamp.fromDate(new Date(y, m - 1, d))))),
    getReservations({ unsettled: true }),
    getUnsettledPackages(),
  ])
  return {
    reservations, payments, sold, unsettled, unsettledPackages,
    packages: await packagesOf(reservations),
    newClients: new Set(live<Client>(clients.docs).map(c => c.id)),
  }
}
