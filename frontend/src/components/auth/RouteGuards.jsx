import { Link, Navigate, Outlet, useLocation } from 'react-router-dom';
import { Loader2, RefreshCw, LogOut, ShieldAlert, MailCheck, ArrowLeft } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { sanitizeRedirectPath } from '../../utils/authValidation';
import { Button } from '../common/Button';
import { AuthAlert } from './AuthAlert';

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

function FailClosedGate({ title, description, onRetry, onSignOut }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-canvas px-4 py-12">
      <div className="surface-card w-full max-w-md space-y-5 p-6 sm:p-8">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-line bg-canvas text-ink">
            <ShieldAlert className="h-5 w-5" aria-hidden="true" />
          </span>
          <div>
            <h1 className="text-lg font-bold text-ink">{title}</h1>
            <p className="mt-1 text-sm leading-relaxed text-ink-secondary">{description}</p>
          </div>
        </div>
        <AuthAlert tone="error">
          Access to this protected route is paused until SmartServe verifies your account status.
        </AuthAlert>
        <div className="flex flex-col gap-2.5 sm:flex-row">
          {onRetry && (
            <Button type="button" variant="secondary" size="md" className="flex-1" onClick={onRetry}>
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              <span>Retry check</span>
            </Button>
          )}
          {onSignOut && (
            <Button type="button" variant="primary" size="md" className="flex-1" onClick={onSignOut}>
              <LogOut className="h-4 w-4" aria-hidden="true" />
              <span>Sign out</span>
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Restricts guest-only routes (/login, /register, /forgot-password):
 * - Verified recovery sessions are redirected to /reset-password
 * - Normal authenticated sessions are redirected to a validated internal path
 */
export function GuestOnlyRoute({ children }) {
  const { initialized, isAuthenticated, isRecoverySession } = useAuth();
  const location = useLocation();

  if (!initialized) {
    return <AuthLoadingScreen />;
  }

  if (isAuthenticated && isRecoverySession) {
    return <Navigate to="/reset-password" replace />;
  }

  if (isAuthenticated) {
    const params = new URLSearchParams(location.search);
    const target = sanitizeRedirectPath(params.get('next'), '/account');
    return <Navigate to={target} replace />;
  }

  return children || <Outlet />;
}

/**
 * Protects authenticated routes (frontend UX guard — backend JWT + PostgreSQL RLS
 * remain the authoritative security boundary).
 *
 * Explicitly distinguishes all 10 states and FAILS CLOSED when required account or
 * membership status cannot be verified:
 *  1. Auth initialization -> loading screen (zero content flash)
 *  2. Unauthenticated -> /login?next=<validated-path>
 *  3. Verified recovery session -> /reset-password (blocks ordinary app entry)
 *  4. Account verification loading (when profile/membership required) -> loading screen
 *  5. Account verification failure -> FailClosedGate (never bypasses)
 *  6. Missing profile / deactivated profile / missing membership -> redirect to
 *     fallbackPath, or FailClosedGate if already on fallbackPath (never bypasses)
 */
export function ProtectedRoute({
  children,
  requireActiveProfile = false,
  requireMembership = false,
  fallbackPath = '/account',
}) {
  const {
    initialized,
    isAuthenticated,
    isRecoverySession,
    accountLoading,
    accountError,
    accountStatus,
    refreshAccount,
    signOut,
  } = useAuth();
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

  // Verified password recovery users must complete or cancel recovery before entering app routes
  if (isRecoverySession) {
    return <Navigate to="/reset-password" replace />;
  }

  const needsServerStatus = requireActiveProfile || requireMembership;

  if (needsServerStatus && accountLoading && !accountStatus) {
    return <AuthLoadingScreen message="Verifying SmartServe account..." />;
  }

  if (needsServerStatus && (accountError || !accountStatus)) {
    return (
      <FailClosedGate
        title="Unable to verify account status"
        description={accountError || 'SmartServe could not confirm your profile and permissions.'}
        onRetry={() => refreshAccount()}
        onSignOut={() => signOut().catch(() => {})}
      />
    );
  }

  const hasActiveProfile = ['active_no_restaurants', 'active_with_restaurants'].includes(
    accountStatus
  );
  const hasMembership = accountStatus === 'active_with_restaurants';

  if ((requireActiveProfile && !hasActiveProfile) || (requireMembership && !hasMembership)) {
    const safeFallback = sanitizeRedirectPath(fallbackPath, '/account');
    if (location.pathname !== safeFallback) {
      return <Navigate to={safeFallback} replace />;
    }
    return (
      <FailClosedGate
        title="Access requirements not met"
        description={
          accountStatus === 'profile_deactivated'
            ? 'Your SmartServe profile is deactivated.'
            : 'An active SmartServe profile and restaurant membership are required for this page.'
        }
        onRetry={() => refreshAccount()}
        onSignOut={() => signOut().catch(() => {})}
      />
    );
  }

  return children || <Outlet />;
}

const ELIGIBLE_ONBOARDING_STATUSES = new Set([
  'profile_missing',
  'active_no_restaurants',
  'active_with_restaurants',
]);

/**
 * Frontend UX guard for restaurant onboarding routes (/onboarding).
 *
 * Uses authoritative GET /api/me status (note: PostgreSQL + Express remain the
 * security boundary; frontend recovery state is a UX boundary only):
 *  - Permits: verified email + (profile_missing | active_no_restaurants | active_with_restaurants)
 *  - Rejects: unauthenticated, active recovery flow, unconfirmed email,
 *    deactivated profile, or unverifiable account status (fails closed).
 */
export function OnboardingEligibleRoute({ children }) {
  const {
    initialized,
    isAuthenticated,
    isRecoverySession,
    account,
    accountStatus,
    accountLoading,
    accountError,
    refreshAccount,
    signOut,
  } = useAuth();
  const location = useLocation();

  if (!initialized) {
    return <AuthLoadingScreen />;
  }

  if (!isAuthenticated) {
    const requested = `${location.pathname}${location.search}`;
    const safeNext = sanitizeRedirectPath(requested, '/onboarding');
    return <Navigate to={`/login?next=${encodeURIComponent(safeNext)}`} replace />;
  }

  if (isRecoverySession) {
    return <Navigate to="/reset-password" replace />;
  }

  if (accountLoading && !account) {
    return <AuthLoadingScreen message="Checking onboarding eligibility..." />;
  }

  if (accountError || !account || !accountStatus) {
    return (
      <FailClosedGate
        title="Unable to verify onboarding eligibility"
        description={
          accountError ||
          'SmartServe could not confirm your account status. Onboarding is paused until verification succeeds.'
        }
        onRetry={() => refreshAccount()}
        onSignOut={() => signOut().catch(() => {})}
      />
    );
  }

  if (account.authUser?.emailConfirmed !== true) {
    return (
      <div className="flex min-h-[70vh] items-center justify-center bg-canvas px-4 py-12">
        <div className="surface-card w-full max-w-md space-y-5 p-6 sm:p-8">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-line bg-canvas text-brand-hover">
              <MailCheck className="h-5 w-5" aria-hidden="true" />
            </span>
            <div>
              <h1 className="text-lg font-bold text-ink">Confirm your email first</h1>
              <p className="mt-1 text-sm leading-relaxed text-ink-secondary">
                Your email address must be verified before you can provision a restaurant workspace.
              </p>
            </div>
          </div>
          <AuthAlert tone="warning" title="Email verification required">
            Open the verification link sent to {account.authUser?.email || 'your email address'} or
            request a new confirmation link.
          </AuthAlert>
          <div className="flex flex-col gap-2.5 sm:flex-row">
            <Button as={Link} to="/verify-email" size="md" className="flex-1">
              Verify email
            </Button>
            <Button as={Link} to="/account" variant="secondary" size="md" className="flex-1">
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              Back to account
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (accountStatus === 'profile_deactivated' || !ELIGIBLE_ONBOARDING_STATUSES.has(accountStatus)) {
    return (
      <div className="flex min-h-[70vh] items-center justify-center bg-canvas px-4 py-12">
        <div className="surface-card w-full max-w-md space-y-5 p-6 sm:p-8">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-line bg-canvas text-[#9A2C1B]">
              <ShieldAlert className="h-5 w-5" aria-hidden="true" />
            </span>
            <div>
              <h1 className="text-lg font-bold text-ink">Onboarding unavailable</h1>
              <p className="mt-1 text-sm leading-relaxed text-ink-secondary">
                {accountStatus === 'profile_deactivated'
                  ? 'Your SmartServe profile is currently deactivated and cannot create new restaurant workspaces.'
                  : 'Your account is not eligible for restaurant onboarding at this time.'}
              </p>
            </div>
          </div>
          <AuthAlert tone="error">
            Contact a SmartServe administrator if you believe your profile should be reactivated.
          </AuthAlert>
          <div className="flex flex-col gap-2.5 sm:flex-row">
            <Button as={Link} to="/account" variant="secondary" size="md" className="flex-1">
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              Return to account
            </Button>
            <Button
              type="button"
              variant="primary"
              size="md"
              className="flex-1"
              onClick={() => signOut().catch(() => {})}
            >
              <LogOut className="h-4 w-4" aria-hidden="true" />
              Sign out
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return children || <Outlet />;
}
