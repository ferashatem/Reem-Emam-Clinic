import { useLocation } from 'react-router-dom'

/**
 * The shared screens are mounted under every role's tree. This keeps in-page
 * links pointing at the tree the user actually came from.
 */
export function useBasePath(): '/admin' | '/super-admin' | '/staff' {
  const { pathname } = useLocation()
  if (pathname.startsWith('/super-admin')) return '/super-admin'
  return pathname.startsWith('/staff') ? '/staff' : '/admin'
}
