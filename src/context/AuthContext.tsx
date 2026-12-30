import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { onAuthStateChanged, signOut } from 'firebase/auth'
import { doc, onSnapshot } from 'firebase/firestore'
import type { User } from 'firebase/auth'
import { auth, db } from '../services/firebase'
import { isAllowed } from '../utils/permissions'
import type { Permission, Permissions } from '../types'

/**
 * Only clinic team members have accounts. Clients book from the public site
 * without signing in, so there is no client profile here.
 */
export interface TeamProfile {
  id: string
  uid: string
  name: string
  phone: string
  email: string
  role: 'super_admin' | 'admin' | 'staff'
  permissions?: Permissions
  is_active: boolean
  working_hours?: string
}

export type UserProfile = TeamProfile

interface AuthContextType {
  firebaseUser: User | null
  userProfile: UserProfile | null
  loading: boolean
  role: 'super_admin' | 'admin' | 'staff' | null
  /** Signed in, but not let in — and the reason to show her. */
  denied: string | null
  /** Whether she may do this. Follows the owner's changes while the page is open. */
  can: (permission: Permission) => boolean
}

const AuthContext = createContext<AuthContextType>({
  firebaseUser: null,
  userProfile: null,
  loading: true,
  role: null,
  denied: null,
  can: () => false,
})

export function AuthProvider({ children }: { children: ReactNode }) {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null)
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null)
  const [loading, setLoading] = useState(true)

  const [denied, setDenied] = useState<string | null>(null)

  useEffect(() => {
    let stopProfile: (() => void) | undefined

    const unsub = onAuthStateChanged(auth, user => {
      stopProfile?.()
      stopProfile = undefined
      setFirebaseUser(user)

      if (!user) {
        setUserProfile(null)
        setLoading(false)
        return
      }

      setLoading(true)
      setDenied(null)
      // Watched rather than read once: an account the owner disables has to lose
      // the screens it already has open, not just the next sign-in.
      stopProfile = onSnapshot(
        doc(db, 'users', user.uid),
        snap => {
          // Offline, a missing cache entry looks like a missing account. It isn't.
          if (!snap.exists() && snap.metadata.fromCache) {
            setUserProfile(null)
            setDenied('مفيش اتصال بالإنترنت — الصفحة هتفتح لوحدها أول ما يرجع')
            setLoading(false)
            return
          }
          const profile = snap.exists()
            ? ({ id: snap.id, ...snap.data() } as TeamProfile & { deleted_at?: unknown })
            : null
          const ok = !!profile && profile.is_active === true && profile.deleted_at == null
          if (ok) setDenied(null)
          setUserProfile(ok ? { ...profile, uid: user.uid } : null)
          setLoading(false)
          if (!ok) {
            setDenied(profile ? 'الحساب ده موقوف — كلمي المدير العام' : 'الحساب ده مش متسجل في الفريق')
            void signOut(auth)
          }
        },
        err => {
          console.error('AuthContext: failed to load profile', err)
          setUserProfile(null)
          setDenied('معرفناش نحمّل بيانات الحساب — اتأكدي من الإنترنت وحاولي تاني')
          setLoading(false)
        }
      )
    })

    return () => { stopProfile?.(); unsub() }
  }, [])

  const can = useCallback((p: Permission) => isAllowed(userProfile, p), [userProfile])

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        userProfile,
        loading,
        role: userProfile?.role ?? null,
        denied,
        can,
      }}
    >
      {children}
    </AuthContext.Provider>
  )
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  return useContext(AuthContext)
}
