import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { sanitizeRedirectPath } from '../../utils/authValidation';

export function AuthLoadingScreen({ message = 'Verifying session...' }) {
  return (
    <div
      className="flex min-h-screen items-center justify-center bg-canvas px-6"
      role="status"
      aria-live="polite"
    >
      <div className="flex flex-col items-center gap-3 text-center">
        <Loader2 className="h-6 w-6 animate-spin text-brand" aria-hidden="true" />
        <p className="text-sm font-medium text-ink-secondary">{message}</p>
      </div>
    </div>
  );
}

/**
 * Restricts guest-only routes (/login, /register, /forgot-password) from
 * already-authenticated users, redirecting them to a validated internal path
 * without redirect loops.
 */
export function GuestOnlyRoute({ children }) {
  const { initialized, isAuthenticated, isRecoverySession } = useAuth();
  const location = useLocation();

  if (!initialized) {
    return <AuthLoadingScreen />;
  }

  if (isAuthenticated && !isRecoverySession) {
    const params = new URLSearchParams(location.search);
    const target = sanitizeRedirectPath(params.get('next'), '/account');
    return <Navigate to={target} replace />;
  }

  return children || <Outlet />;
}

/**
 * Protects authenticated routes. Distinguishes:
 *  1. Unauthenticated -> redirect to /login?next=<validated-path>
 *  2. Authenticated without profile (accountStatus === 'profile_missing')
 *  3. Deactivated profile (accountStatus === 'profile_deactivated')
 *  4. Active profile with or without restaurant memberships
 *
 * By default (requireActiveProfile=false), allows all authenticated states
 * (e.g., /account or future /onboarding/restaurant) while exposing authoritative
 * server-verified accountStatus. Future workspace routes pass
 * requireActiveProfile / requireMembership to enforce stricter gates.
 */
export function ProtectedRoute({
  children,
  requireActiveProfile = false,
  requireMembership = false,
  fallbackPath = '/account',
}) {
  const { initialized, isAuthenticated, accountLoading, accountStatus } = useAuth();
  const location = useLocation();

  if (!initialized) {
    return <AuthLoadingScreen />;
  }

  if (!isAuthenticated) {
    const requested = `${location.pathname}${location.search}`;
    const safeNext = sanitizeRedirectPath(requested, '/account');
    const loginTarget =
      safeNext && safeNext !== '/account'
        ? `/login?next=${encodeURIComponent(safeNext)}`
        : '/login';
    return <Navigate to={loginTarget} replace />;
  }

  if ((requireActiveProfile || requireMembership) && accountLoading) {
    return <AuthLoadingScreen message="Loading SmartServe account..." />;
  }

  if (requireActiveProfile && !['active_no_restaurants', 'active_with_restaurants'].includes(accountStatus)) {
    if (location.pathname !== fallbackPath) {
      return <Navigate to={fallbackPath} replace />;
    }
  }

  if (requireMembership && accountStatus !== 'active_with_restaurants') {
    if (location.pathname !== fallbackPath) {
      return <Navigate to={fallbackPath} replace />;
    }
  }

  return children || <Outlet />;
}
