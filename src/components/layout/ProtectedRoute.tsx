import { Navigate } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext'
import { ErrorState, Spinner } from '../ui/Feedback'
import { C } from '../../theme'
import { STAFF_SCREENS } from '../../utils/permissions'

interface Props {
  children: React.ReactNode
  role: 'super_admin' | 'admin' | 'staff'
}

function homeFor(role: string) {
  if (role === 'super_admin') return '/super-admin/dashboard'
  if (role === 'admin') return '/admin/dashboard'
  if (role === 'staff') return '/staff/clinic-day'
  return '/login'
}

/** A desk screen the owner may have switched off for this account. */
export function DeskScreen({ name, children }: { name: string; children: React.ReactNode }) {
  const { can } = useAuth()
  return STAFF_SCREENS[name].some(can) ? <>{children}</> : <Navigate to="/staff/clinic-day" replace />
}

export default function ProtectedRoute({ children, role }: Props) {
  const { firebaseUser, userProfile, loading, denied } = useAuth()

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center" style={{ backgroundColor: C.bg }}>
        <Spinner />
      </div>
    )
  }

  // Still signed in; only her profile hasn't come through. The profile is being
  // watched, so the page opens by itself once the connection is back — sending
  // her to sign in again would lose her place for nothing.
  if (firebaseUser && !userProfile && denied) {
    return (
      <div dir="rtl" className="min-h-screen flex items-center justify-center" style={{ backgroundColor: C.bg }}>
        <ErrorState message={denied} onRetry={() => window.location.reload()} />
      </div>
    )
  }

  if (!firebaseUser || !userProfile) return <Navigate to="/login" replace />
  if (!userProfile.is_active) return <Navigate to="/login" replace />

  // Super admins can reach everything the partners can
  const allowed =
    userProfile.role === role ||
    (role === 'admin' && userProfile.role === 'super_admin')

  if (!allowed) return <Navigate to={homeFor(userProfile.role)} replace />

  return <>{children}</>
}
