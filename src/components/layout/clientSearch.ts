import { useEffect } from 'react'
import { getClients } from '../../services/firestore'
import type { Client } from '../../types'

/** Every file is one read, so the list is asked for again only once it's this old. */
const FRESH_MS = 5 * 60_000
let kept: { at: number; rows: Client[] } | null = null

export async function loadClients(force: boolean): Promise<Client[]> {
  if (!force && kept && Date.now() - kept.at < FRESH_MS) return kept.rows
  const rows = await getClients()
  kept = { at: Date.now(), rows }
  return rows
}

/** Signing out must not leave one account's list to the next. */
export function forgetClients() { kept = null }

/** Ctrl+K from anywhere, unless something is already open on top. */
export function useSearchKey(open: () => void) {
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (!(e.ctrlKey || e.metaKey) || e.code !== 'KeyK') return
      e.preventDefault()
      if (!document.querySelector('[role="dialog"]')) open()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open])
}
