import { Fragment, useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import toast from 'react-hot-toast'
import { useAuth } from '../../context/AuthContext'
import { useInternalScreen } from '../../context/LangContext'
import { signOut } from '../../services/auth'
import { useLiveReservations } from '../../hooks/useLiveReservations'
import { useConfirm } from '../ui/ConfirmDialog'
import Modal from '../ui/Modal'
import { BookingDeskProvider } from '../desk/BookingDeskProvider'
import { useBookingDesk } from '../desk/bookingDesk'
import QuickSearch from './QuickSearch'
import { forgetClients, useSearchKey } from './clientSearch'
import { GUIDE_URL, helpFor } from './help'
import MuiProvider from '../../theme/mui'
import { C } from '../../theme'

export interface NavItem {
  to: string
  label: string
  icon: string
  /** Starts a titled section in the sidebar when it differs from the one above. */
  group?: string
}

interface Props {
  roleLabel: string
  links: NavItem[]
}

function watchConnection(notify: () => void) {
  window.addEventListener('online', notify)
  window.addEventListener('offline', notify)
  return () => {
    window.removeEventListener('online', notify)
    window.removeEventListener('offline', notify)
  }
}

const OPEN_GROUPS_KEY = 'nav-open-groups'

/** Money is opened daily; the rest stays folded until somebody wants it. */
function savedGroups(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(OPEN_GROUPS_KEY) ?? '')
    if (Array.isArray(saved)) return saved.filter(g => typeof g === 'string')
  } catch { /* nothing saved yet, or storage is blocked */ }
  return ['الفلوس']
}

/**
 * Shared dashboard chrome for every internal role.
 * Desktop: fixed sidebar. Mobile: top bar + slide-in drawer, plus a bottom bar
 * for the first four links so the common actions stay one tap away.
 */
export default function AppShell(props: Props) {
  return <BookingDeskProvider><Shell {...props} /></BookingDeskProvider>
}

function Shell({ roleLabel, links }: Props) {
  useInternalScreen()
  const { userProfile, can } = useAuth()
  const navigate = useNavigate()
  const [drawerOpen, setDrawerOpen] = useState(false)
  const { confirm, dialog } = useConfirm()
  const { pathname } = useLocation()
  const [helpOpen, setHelpOpen] = useState(false)
  const openBooking = useBookingDesk()
  const [searching, setSearching] = useState(false)
  const openSearch = useCallback(() => { setDrawerOpen(false); setSearching(true) }, [])
  const closeSearch = useCallback(() => setSearching(false), [])
  useSearchKey(openSearch)
  const closeHelp = useCallback(() => setHelpOpen(false), [])
  const help = helpFor(pathname)
  const [openGroups, setOpenGroups] = useState(savedGroups)
  const activeGroup = links.find(l => pathname.startsWith(l.to))?.group

  function toggleGroup(group: string) {
    const next = openGroups.includes(group) ? openGroups.filter(g => g !== group) : [...openGroups, group]
    setOpenGroups(next)
    try { localStorage.setItem(OPEN_GROUPS_KEY, JSON.stringify(next)) } catch { /* only a preference */ }
  }

  /** Website requests nobody answered yet — shown from every screen, so none waits unseen. */
  const requests = useLiveReservations({ status: 'pending' }).data?.length ?? 0
  const badge = (link: NavItem) => requests > 0 && link.to.endsWith('/reservations') && (
    <span
      className="min-w-5 h-5 px-1.5 rounded-full bg-red-600 text-white text-[11px] font-bold inline-flex items-center justify-center"
      aria-label={`${requests} طلب جديد مستني تأكيد`}
    >
      {requests}
    </span>
  )

  const online = useSyncExternalStore(watchConnection, () => navigator.onLine)

  useEffect(() => {
    if (!drawerOpen) return
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = previous }
  }, [drawerOpen])

  async function handleSignOut() {
    const ok = await confirm({
      title: 'تسجيل الخروج',
      message: 'متأكدة إنك عايزة تخرجي من الحساب؟',
      confirmLabel: 'خروج',
      danger: true,
    })
    if (!ok) return
    try {
      await signOut()
      forgetClients()
      toast.success('تم تسجيل الخروج')
      navigate('/login')
    } catch {
      toast.error('حصل خطأ أثناء تسجيل الخروج')
    }
  }

  const bottomLinks = links.slice(0, 4)

  const brand = (
    <div className="flex items-center gap-3 min-w-0">
      <div className="w-10 h-10 rounded-full flex items-center justify-center shrink-0" style={{ backgroundColor: C.primarySoft }}>
        <span className="text-xl">🌸</span>
      </div>
      <div className="min-w-0">
        <p className="font-bold text-sm truncate" style={{ color: C.primary }}>ريم غلو هاوس</p>
        <p className="text-xs text-gray-400 truncate">{roleLabel}</p>
      </div>
    </div>
  )

  /** The two things asked for from every screen. */
  const quick = (
    <div className="px-4 pt-4 space-y-2">
      {can('booking') && (
        <button
          type="button" onClick={() => { setDrawerOpen(false); openBooking() }}
          className="w-full rounded-xl px-4 py-2.5 text-sm font-semibold text-white" style={{ backgroundColor: C.primary }}
        >
          + حجز جديد
        </button>
      )}
      <button
        type="button" onClick={openSearch}
        className="w-full flex items-center gap-2 rounded-xl border px-4 py-2.5 text-sm text-gray-600 bg-white"
        style={{ borderColor: C.primarySoft }}
      >
        <span aria-hidden>🔎</span> بحث عن عميلة
        <kbd className="hidden lg:inline ms-auto text-[11px] text-gray-500 font-sans" dir="ltr">Ctrl K</kbd>
      </button>
    </div>
  )

  /** `onNavigate` lets the drawer close itself the moment a link is tapped. */
  const navFor = (onNavigate?: () => void) => (
    <nav className="flex-1 p-4 space-y-1 overflow-y-auto">
      {links.map((link, i) => {
        const { group } = link
        // The section holding the page on screen can't be folded away under it
        const shown = !group || group === activeGroup || openGroups.includes(group)
        return (
        <Fragment key={link.to}>
        {group && group !== links[i - 1]?.group && (
          <button
            type="button" aria-expanded={shown} disabled={group === activeGroup}
            onClick={() => toggleGroup(group)}
            className="w-full flex items-center justify-between px-4 pt-3 pb-1.5 text-xs font-semibold text-gray-500"
          >
            <span>{group}</span>
            {group !== activeGroup && <span aria-hidden>{shown ? '▴' : '▾'}</span>}
          </button>
        )}
        {shown && <NavLink
          to={link.to}
          onClick={onNavigate}
          className={({ isActive }) => `sidebar-link ${isActive ? 'active' : ''}`}
        >
          <span aria-hidden>{link.icon}</span>
          <span>{link.label}</span>
          {badge(link) && <span className="ms-auto flex">{badge(link)}</span>}
        </NavLink>}
        </Fragment>
        )
      })}
    </nav>
  )

  const account = (
    <div className="p-4 border-t" style={{ borderColor: C.primarySoft }}>
      <button
        type="button"
        onClick={() => { setDrawerOpen(false); setHelpOpen(true) }}
        className="w-full text-start px-3 py-2 mb-2 rounded-xl text-sm font-semibold"
        style={{ backgroundColor: C.bg, color: C.primary }}
      >
        <span aria-hidden>❓</span> مساعدة
      </button>
      <div className="mb-1 px-3 min-w-0">
        <p className="text-sm font-medium truncate" style={{ color: C.text }}>{userProfile?.name}</p>
        <p className="text-xs text-gray-400 truncate" dir="ltr">{userProfile?.phone}</p>
      </div>
      <button
        onClick={handleSignOut}
        className="w-full text-start px-3 py-2 rounded-xl text-sm text-red-500 hover:bg-red-50 transition-colors"
      >
        تسجيل الخروج ←
      </button>
    </div>
  )

  return (
    /* The MUI theme lives here rather than around the whole app: the public
       site never renders a MUI component, and this way the library ships in
       the dashboard's own chunk instead of in a visitor's first download.

       h-screen + the scroll living on <main>: the sidebar and the mobile bars
       stay put, and a page can hand its own scrolling to a table inside it. */
    <MuiProvider>
      <div className="h-screen overflow-hidden flex" style={{ backgroundColor: C.bg }}>
        {/* Desktop sidebar */}
        <aside className="hidden lg:flex w-64 shrink-0 bg-white border-l flex-col sticky top-0 h-screen" style={{ borderColor: C.primarySoft }}>
          <div className="p-6 border-b" style={{ borderColor: C.primarySoft }}>{brand}</div>
          {quick}
          {navFor()}
          {account}
        </aside>

        {/* Mobile drawer */}
        {drawerOpen && (
          <div className="lg:hidden fixed inset-0 z-50 flex">
            <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" onClick={() => setDrawerOpen(false)} />
            <aside className="relative w-72 max-w-[85%] bg-white flex flex-col mr-auto shadow-2xl h-full">
              <div className="p-5 border-b flex items-center justify-between gap-3" style={{ borderColor: C.primarySoft }}>
                {brand}
                <button
                  onClick={() => setDrawerOpen(false)}
                  aria-label="إغلاق القائمة"
                  className="w-9 h-9 shrink-0 rounded-full hover:bg-gray-100 text-gray-500"
                >
                  ✕
                </button>
              </div>
              {quick}
              {navFor(() => setDrawerOpen(false))}
              {account}
            </aside>
          </div>
        )}

        <div className="flex-1 flex flex-col min-w-0 min-h-0">
          {/* Mobile top bar */}
          <header
            className="lg:hidden sticky top-0 z-30 bg-white border-b px-4 py-3 flex items-center justify-between gap-3"
            style={{ borderColor: C.primarySoft }}
          >
            <button
              onClick={() => setDrawerOpen(true)}
              aria-label="فتح القائمة"
              className="w-10 h-10 rounded-xl flex items-center justify-center text-lg"
              style={{ backgroundColor: C.bg, color: C.primary }}
            >
              ☰
            </button>
            <span className="font-bold text-sm truncate" style={{ color: C.primary }}>ريم غلو هاوس</span>
            <div className="shrink-0 flex gap-2">
              <button
                onClick={openSearch} aria-label="بحث عن عميلة"
                className="w-10 h-10 rounded-xl flex items-center justify-center text-lg"
                style={{ backgroundColor: C.bg }}
              >
                🔎
              </button>
              <button
                onClick={() => setHelpOpen(true)}
                className="h-10 px-3 rounded-xl text-sm font-semibold"
                style={{ backgroundColor: C.bg, color: C.primary }}
              >
                مساعدة
              </button>
            </div>
          </header>

          {!online && (
            <p role="alert" className="px-4 py-2 text-sm text-center" style={{ backgroundColor: '#FEF3C7', color: '#92400E' }}>
              مفيش إنترنت — اللي على الشاشة ممكن يكون قديم، ومتسجليش حاجة لحد ما يرجع.
            </p>
          )}
          <main className={`flex-1 min-w-0 min-h-0 overflow-y-auto p-4 sm:p-6 lg:p-8 ${bottomLinks.length > 1 ? 'pb-24 lg:pb-8' : ''}`}>
            <Outlet />
          </main>
        </div>

        {/* Mobile bottom bar — quick access to the main screens */}
        {bottomLinks.length > 1 && (
          <nav
            className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white border-t flex"
            style={{ borderColor: C.primarySoft }}
          >
            {bottomLinks.map(link => (
              <NavLink
                key={link.to}
                to={link.to}
                className={({ isActive }) =>
                  `relative flex-1 flex flex-col items-center justify-center gap-0.5 py-2.5 text-[11px] font-medium transition-colors ${
                    isActive ? 'text-[#8B3A52]' : 'text-gray-400'
                  }`
                }
              >
                <span className="text-lg" aria-hidden>{link.icon}</span>
                <span className="truncate max-w-full px-1">{link.label}</span>
                {badge(link) && <span className="absolute top-1 start-1/2 ms-1.5 flex">{badge(link)}</span>}
              </NavLink>
            ))}
          </nav>
        )}

        <Modal open={helpOpen} onClose={closeHelp} title={help ? `مساعدة — ${help.title}` : 'مساعدة'}>
          {help && (
            <ol className="space-y-3">
              {help.steps.map((step, i) => (
                <li key={step} className="flex items-start gap-3 text-sm leading-relaxed">
                  <span
                    className="w-6 h-6 shrink-0 rounded-full flex items-center justify-center text-xs font-bold text-white"
                    style={{ backgroundColor: C.primary }}
                  >
                    {i + 1}
                  </span>
                  <span>{step}</span>
                </li>
              ))}
            </ol>
          )}
          {help?.note && (
            <p className="mt-4 rounded-xl px-4 py-3 text-sm leading-relaxed" style={{ backgroundColor: '#FFF7ED', color: '#9A3412' }}>
              {help.note}
            </p>
          )}
          <a
            href={GUIDE_URL} target="_blank" rel="noopener noreferrer"
            className="mt-5 block rounded-xl border px-4 py-3 text-sm font-semibold text-center"
            style={{ borderColor: C.primarySoft, color: C.primary }}
          >
            📖 دليل الاستخدام الكامل (PDF)
          </a>
        </Modal>
        {searching && <QuickSearch onClose={closeSearch} />}
        {dialog}
      </div>
    </MuiProvider>
  )
}
