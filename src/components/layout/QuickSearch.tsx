import { useMemo, useState, type KeyboardEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext'
import { useBasePath } from '../../hooks/useBasePath'
import { useLoader } from '../../hooks/useLoader'
import { useBookingDesk } from '../desk/bookingDesk'
import { loadClients } from './clientSearch'
import Modal from '../ui/Modal'
import { ErrorState, LoadingBlock } from '../ui/Feedback'
import { Button, Input } from '../ui/Form'
import { matchesPerson } from '../../utils/clinical'
import { normalizeDigits } from '../../utils/validators'
import { C } from '../../theme'
import type { Client } from '../../types'

const SHOWN = 8

/** Somebody is on the phone: her file or a booking, from any screen. */
export default function QuickSearch({ onClose }: { onClose: () => void }) {
  const base = useBasePath()
  const canBook = useAuth().can('booking')
  const navigate = useNavigate()
  const openBooking = useBookingDesk()
  const [search, setSearch] = useState('')
  const [tries, setTries] = useState(0)
  const { data, loading, error, reload } = useLoader(() => loadClients(tries > 0), [tries])

  const typed = search.trim()
  const found = useMemo(
    () => (typed ? (data ?? []).filter(c => matchesPerson(typed, c)) : []), [data, typed]
  )

  function openFile(c: Client) {
    onClose()
    navigate(`${base}/patients/${c.id}`)
  }
  function book(prefill = {}) {
    onClose()
    openBooking({ prefill })
  }
  function bookNew() {
    const digits = normalizeDigits(typed)
    book(/^[+\d\s-]+$/.test(digits) ? { phone: digits } : { name: typed })
  }
  function onKey(e: KeyboardEvent) {
    if (e.key === 'Enter' && found[0]) openFile(found[0])
  }

  return (
    <Modal open onClose={onClose} title="بحث عن عميلة">
      <Input
        autoFocus value={search} onChange={e => setSearch(e.target.value)} onKeyDown={onKey}
        placeholder="الاسم أو جزء من رقم التليفون..." aria-label="بحث بالاسم أو التليفون"
      />
      <div className="mt-3 min-h-40">
        {error ? <ErrorState message={error} onRetry={reload} />
          : loading ? <LoadingBlock />
          : !typed ? <p className="text-sm text-gray-500 text-center py-10">{canBook ? 'اكتبي اسمها أو رقمها، وافتحي ملفها أو احجزي لها على طول.' : 'اكتبي اسمها أو رقمها، وافتحي ملفها.'}</p>
          : found.length === 0 ? (
            <div className="text-center py-8 space-y-4">
              <p className="text-sm text-gray-500">مفيش عميلة بالاسم أو الرقم ده</p>
              <div className="flex flex-wrap justify-center gap-2">
                {canBook && <Button size="sm" onClick={bookNew}>+ حجز لعميلة جديدة</Button>}
                <Button size="sm" variant="outline" onClick={() => setTries(t => t + 1)}>حدّثي القايمة</Button>
              </div>
            </div>
          ) : (
            <>
              <ul className="rounded-xl border overflow-hidden" style={{ borderColor: C.primarySoft }}>
                {found.slice(0, SHOWN).map(c => (
                  <li key={c.id} className="flex items-center gap-2 pe-3 border-b last:border-b-0" style={{ borderColor: C.primarySoft }}>
                    <button type="button" onClick={() => openFile(c)} className="flex-1 min-w-0 text-start px-4 py-3 hover:bg-[#FDF6F0]">
                      <span className="block text-sm font-semibold truncate" style={{ color: C.text }}>{c.name || 'بدون اسم'}</span>
                      <span className="block text-xs text-gray-500" dir="ltr" style={{ textAlign: 'right' }}>{c.phone}</span>
                    </button>
                    {canBook && <Button size="sm" variant="outline" aria-label={`حجز لـ ${c.name}`} onClick={() => book({ clientId: c.id })}>حجز</Button>}
                  </li>
                ))}
              </ul>
              {found.length > SHOWN && (
                <p className="text-xs text-gray-500 text-center py-3">و{found.length - SHOWN} كمان — كمّلي الاسم أو الرقم</p>
              )}
            </>
          )}
      </div>
    </Modal>
  )
}
