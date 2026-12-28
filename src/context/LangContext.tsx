import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from 'react'
import { t, type Lang } from '../lang'

type Translation = typeof t.ar | typeof t.en

interface LangCtx {
  lang: Lang
  tr: Translation
  toggle: () => void
  /** The clinic's own screens are Arabic whatever the visitor chose outside. */
  setInternal: (on: boolean) => void
}

const LangContext = createContext<LangCtx | null>(null)

export function LangProvider({ children }: { children: ReactNode }) {
  // Every visit opens in English, on every device — the switch is a deliberate
  // choice the visitor makes, not something the browser guesses for them.
  const [lang, setLang] = useState<Lang>('en')

  const [internal, setInternal] = useState(false)

  // Set on <html> rather than on a wrapper, so dialogs and toasts that render
  // outside the page's own tree read right-to-left too.
  useLayoutEffect(() => {
    const shown: Lang = internal ? 'ar' : lang
    document.documentElement.lang = shown
    document.documentElement.dir = t[shown].dir
  }, [lang, internal])

  const toggle = () => setLang(l => (l === 'ar' ? 'en' : 'ar'))

  return (
    <LangContext.Provider value={{ lang, tr: t[lang], toggle, setInternal }}>
      {children}
    </LangContext.Provider>
  )
}

// eslint-disable-next-line react-refresh/only-export-components
export function useLang() {
  const ctx = useContext(LangContext)
  if (!ctx) throw new Error('useLang must be used inside LangProvider')
  return ctx
}

/** For the login page and the dashboards: Arabic, right-to-left, while mounted. */
// eslint-disable-next-line react-refresh/only-export-components
export function useInternalScreen() {
  const { setInternal } = useLang()
  useLayoutEffect(() => {
    setInternal(true)
    return () => setInternal(false)
  }, [setInternal])
}
