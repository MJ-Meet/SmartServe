import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowRight,
  CheckCircle2,
  Loader2,
  LogIn,
  LogOut,
  MailCheck,
  RefreshCw,
  ShieldAlert,
  UserPlus,
} from 'lucide-react';
import invitationIllustration from '../assets/illustrations/staff-invitation.webp';
import welcomeIllustration from '../assets/illustrations/welcome-team.webp';
import { Container } from '../components/common/Container';
import { Button } from '../components/common/Button';
import { Badge } from '../components/common/Badge';
import { AuthAlert } from '../components/auth/AuthAlert';
import { useAuth } from '../context/AuthContext';
import { acceptStaffInvitation } from '../services/staffService';
import {
  clearPendingInvitationToken,
  isValidInvitationTokenFormat,
  readPendingInvitationToken,
  savePendingInvitationToken,
} from '../utils/invitationFlow';
import { getRoleMeta } from '../utils/workspaceUtils';

const TERMINAL_ERROR_CODES = new Set([
  'INVITATION_INVALID',
  'INVITATION_EXPIRED',
  'INVITATION_REVOKED',
  'INVITATION_ALREADY_ACCEPTED',
  'ALREADY_RESTAURANT_MEMBER',
  'INVITER_AUTHORITY_REVOKED',
]);

export function AcceptInvitePage({ acceptInvitationOverride = null }) {
  const { token: routeToken } = useParams();
  const navigate = useNavigate();
  const {
    initialized,
    isAuthenticated,
    isRecoverySession,
    user,
    account,
    accountStatus,
    refreshAccount,
    signOut,
  } = useAuth();

  const [capturedToken, setCapturedToken] = useState(() => {
    if (routeToken && isValidInvitationTokenFormat(routeToken)) {
      savePendingInvitationToken(routeToken);
      return routeToken.trim();
    }
    return readPendingInvitationToken();
  });
  const [invalidRouteToken, setInvalidRouteToken] = useState(() =>
    Boolean(routeToken && !isValidInvitationTokenFormat(routeToken))
  );

  const [accepting, setAccepting] = useState(false);
  const [acceptError, setAcceptError] = useState(null);
  const [acceptedResult, setAcceptedResult] = useState(null);
  const [refreshFailedAfterAccept, setRefreshFailedAfterAccept] = useState(false);
  const [retryingRefresh, setRetryingRefresh] = useState(false);
  const [switchingAccount, setSwitchingAccount] = useState(false);

  const acceptFnRef = useRef(acceptInvitationOverride || acceptStaffInvitation);
  acceptFnRef.current = acceptInvitationOverride || acceptStaffInvitation;
  const abortRef = useRef(null);
  const mountedUserIdRef = useRef(user?.id || null);

  // Immediately capture token from URL into sessionStorage and scrub it from browser history
  useEffect(() => {
    if (routeToken) {
      if (isValidInvitationTokenFormat(routeToken)) {
        savePendingInvitationToken(routeToken);
        setCapturedToken(routeToken.trim());
        setInvalidRouteToken(false);
      } else {
        setInvalidRouteToken(true);
      }

      if (typeof window !== 'undefined' && window.history?.replaceState) {
        window.history.replaceState({}, document.title, '/invite');
      }
    }
  }, [routeToken]);

  // Abort in-flight acceptance if user identity changes or logs out
  useEffect(() => {
    const prevUid = mountedUserIdRef.current;
    const nextUid = user?.id || null;
    if (prevUid !== nextUid) {
      mountedUserIdRef.current = nextUid;
      if (abortRef.current) {
        abortRef.current.abort();
        abortRef.current = null;
      }
      setAccepting(false);
      setAcceptError(null);
      if (!nextUid) {
        setAcceptedResult(null);
      }
    }
  }, [user?.id]);

  useEffect(() => {
    return () => {
      if (abortRef.current) {
        abortRef.current.abort();
        abortRef.current = null;
      }
    };
  }, []);

  const isEmailConfirmed = Boolean(account?.authUser?.emailConfirmed ?? user?.email_confirmed_at);

  const handleAccept = async () => {
    if (accepting || !capturedToken || !user?.id) return;
    const initiatingUserId = user.id;

    if (abortRef.current) abortRef.current.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setAccepting(true);
    setAcceptError(null);
    setRefreshFailedAfterAccept(false);

    try {
      const result = await acceptFnRef.current(capturedToken, { signal: controller.signal });
      if (controller.signal.aborted || mountedUserIdRef.current !== initiatingUserId) {
        return;
      }

      // Clear raw token from sessionStorage immediately upon acceptance
      clearPendingInvitationToken();
      setCapturedToken(null);
      setAcceptedResult(result);

      try {
        const refreshed = await refreshAccount(initiatingUserId);
        if (!refreshed) {
          setRefreshFailedAfterAccept(true);
        }
      } catch {
        setRefreshFailedAfterAccept(true);
      }
    } catch (err) {
      if (
        controller.signal.aborted ||
        mountedUserIdRef.current !== initiatingUserId ||
        err?.isCanceled ||
        err?.name === 'CanceledError' ||
        err?.name === 'AbortError' ||
        err?.code === 'AUTH_IDENTITY_CHANGED'
      ) {
        return;
      }

      const code = err?.code || 'INVITATION_ACCEPT_FAILED';
      if (TERMINAL_ERROR_CODES.has(code)) {
        clearPendingInvitationToken();
        setCapturedToken(null);
      }
      setAcceptError({
        code,
        message: err?.message || 'Unable to accept this invitation right now.',
      });
    } finally {
      if (!controller.signal.aborted && mountedUserIdRef.current === initiatingUserId) {
        setAccepting(false);
      }
    }
  };

  const handleRetryRefreshAfterAccept = async () => {
    if (!user?.id || retryingRefresh) return;
    setRetryingRefresh(true);
    try {
      const refreshed = await refreshAccount(user.id);
      if (refreshed) {
        setRefreshFailedAfterAccept(false);
      }
    } finally {
      setRetryingRefresh(false);
    }
  };

  const handleSwitchAccount = async () => {
    setSwitchingAccount(true);
    try {
      // Preserve pending invitation token in sessionStorage so the invited user can sign in cleanly
      const tokenToKeep = capturedToken;
      await signOut();
      if (tokenToKeep) {
        savePendingInvitationToken(tokenToKeep);
      }
      navigate('/login?next=/invite', { replace: true });
    } finally {
      setSwitchingAccount(false);
    }
  };

  if (!initialized) {
    return (
      <div className="flex min-h-[70vh] items-center justify-center px-6" role="status">
        <div className="flex flex-col items-center gap-3 text-center">
          <Loader2 className="h-6 w-6 animate-spin text-brand" aria-hidden="true" />
          <p className="text-sm font-medium text-ink-secondary">Checking session...</p>
        </div>
      </div>
    );
  }

  return (
    <section className="py-10 sm:py-16">
      <Container>
        <div className="mx-auto max-w-2xl">
          {acceptedResult ? (
            /* Accepted Success View */
            <div className="surface-card overflow-hidden">
              <div className="border-b border-line bg-[#F8F6F2]">
                <img
                  src={welcomeIllustration}
                  alt="Architectural welcome illustration representing joining a restaurant team"
                  width="880"
                  height="660"
                  className="mx-auto aspect-[4/3] max-h-64 w-full object-cover"
                />
              </div>

              <div className="space-y-6 p-6 sm:p-8">
                <div className="flex items-start gap-3.5">
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-[#BFE3CD] bg-[#E9F5EE] text-[#17603A]">
                    <CheckCircle2 className="h-6 w-6" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <p className="font-mono text-xs uppercase tracking-[0.12em] text-[#17603A]">
                      {acceptedResult.idempotentReplay ? 'Membership Confirmed' : 'Welcome to the Team'}
                    </p>
                    <h1 className="mt-1 text-2xl font-bold tracking-tight text-ink">
                      You&apos;ve joined {acceptedResult.restaurant?.name || 'the restaurant'}
                    </h1>
                    <p className="mt-1 text-sm text-ink-secondary">
                      Your verified team membership is active and isolated under PostgreSQL Row
                      Level Security.
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-canvas px-4 py-3 text-sm">
                  <span className="font-semibold text-ink">{acceptedResult.restaurant?.name}</span>
                  <span className="text-ink-muted">·</span>
                  <Badge tone={getRoleMeta(acceptedResult.membership?.role).tone}>
                    {getRoleMeta(acceptedResult.membership?.role).label}
                  </Badge>
                  <Badge tone="success">Active</Badge>
                </div>

                {refreshFailedAfterAccept && (
                  <AuthAlert tone="warning" title="Membership created — refresh needed">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <span>
                        Your team membership was created, but refreshing your account summary
                        temporarily failed. Retry refresh without re-accepting.
                      </span>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={retryingRefresh}
                        onClick={handleRetryRefreshAfterAccept}
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${retryingRefresh ? 'animate-spin' : ''}`}
                          aria-hidden="true"
                        />
                        <span>Retry refresh</span>
                      </Button>
                    </div>
                  </AuthAlert>
                )}

                <div className="flex flex-col gap-3 sm:flex-row">
                  {acceptedResult.restaurant?.id && (
                    <Button
                      as={Link}
                      to={`/app/${acceptedResult.restaurant.id}/overview`}
                      size="lg"
                      className="flex-1"
                    >
                      <span>Enter workspace</span>
                      <ArrowRight className="h-4 w-4" aria-hidden="true" />
                    </Button>
                  )}
                  <Button as={Link} to="/workspaces" variant="secondary" size="lg" className="flex-1">
                    View all workspaces
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            /* Pre-Acceptance / Auth Continuation / Error View */
            <div className="surface-card overflow-hidden">
              <div className="border-b border-line bg-[#F8F6F2]">
                <img
                  src={invitationIllustration}
                  alt="Editorial hospitality staff invitation envelope and workspace access card"
                  width="880"
                  height="660"
                  className="mx-auto aspect-[4/3] max-h-60 w-full object-cover"
                />
              </div>

              <div className="space-y-6 p-6 sm:p-8">
                <div>
                  <p className="font-mono text-xs uppercase tracking-[0.12em] text-brand-hover">
                    SmartServe Staff Invitation
                  </p>
                  <h1 className="mt-1 text-2xl font-bold tracking-tight text-ink">
                    Join your restaurant workspace
                  </h1>
                  <p className="mt-1.5 text-sm leading-relaxed text-ink-secondary">
                    For security, SmartServe verifies your signed-in account and email address on
                    the server before revealing restaurant details or activating your role.
                  </p>
                </div>

                {invalidRouteToken || (!capturedToken && !acceptError) ? (
                  <div className="space-y-4">
                    <AuthAlert tone="error" title="Invalid or missing invitation link">
                      This invitation link is incomplete or has already been cleared. Ask your
                      restaurant owner or manager for a valid invitation link.
                    </AuthAlert>
                    <div className="flex flex-wrap gap-2.5">
                      <Button as={Link} to="/workspaces" variant="secondary" size="md">
                        Go to workspaces
                      </Button>
                      <Button as={Link} to="/login" size="md">
                        Sign in
                      </Button>
                    </div>
                  </div>
                ) : acceptError ? (
                  <div className="space-y-4">
                    <AuthAlert
                      tone="error"
                      title={
                        acceptError.code === 'INVITATION_EMAIL_MISMATCH'
                          ? 'Signed in with a different email address'
                          : 'Invitation could not be accepted'
                      }
                    >
                      {acceptError.message}
                    </AuthAlert>

                    <div className="flex flex-col gap-2.5 sm:flex-row">
                      {acceptError.code === 'INVITATION_EMAIL_MISMATCH' && (
                        <Button
                          type="button"
                          size="md"
                          disabled={switchingAccount}
                          onClick={handleSwitchAccount}
                          className="flex-1"
                        >
                          <LogOut className="h-4 w-4" aria-hidden="true" />
                          <span>
                            {switchingAccount ? 'Signing out...' : 'Sign out & switch account'}
                          </span>
                        </Button>
                      )}
                      {capturedToken && acceptError.code !== 'INVITATION_EMAIL_MISMATCH' && (
                        <Button type="button" size="md" onClick={handleAccept} className="flex-1">
                          <RefreshCw className="h-4 w-4" aria-hidden="true" />
                          <span>Try again</span>
                        </Button>
                      )}
                      <Button
                        as={Link}
                        to="/workspaces"
                        variant="secondary"
                        size="md"
                        className="flex-1"
                      >
                        Go to workspaces
                      </Button>
                    </div>
                  </div>
                ) : !isAuthenticated ? (
                  /* Unauthenticated Recipient Continuation */
                  <div className="space-y-4">
                    <div className="rounded-xl border border-line bg-canvas p-4 text-xs leading-relaxed text-ink-secondary">
                      Sign in with the invited email address—or create a new SmartServe account
                      using that email—to join the restaurant team. Your invitation link is securely
                      preserved in this browser tab while you authenticate.
                    </div>
                    <div className="flex flex-col gap-3 sm:flex-row">
                      <Button as={Link} to="/login?next=/invite" size="lg" className="flex-1">
                        <LogIn className="h-4 w-4" aria-hidden="true" />
                        <span>Sign in to accept</span>
                      </Button>
                      <Button
                        as={Link}
                        to="/register?next=/invite"
                        variant="secondary"
                        size="lg"
                        className="flex-1"
                      >
                        <UserPlus className="h-4 w-4" aria-hidden="true" />
                        <span>Create account</span>
                      </Button>
                    </div>
                  </div>
                ) : isRecoverySession ? (
                  <div className="space-y-4">
                    <AuthAlert tone="warning" title="Complete password reset first">
                      Finish or cancel your active password recovery flow before accepting a staff
                      invitation.
                    </AuthAlert>
                    <Button as={Link} to="/reset-password" size="md">
                      Continue password reset
                    </Button>
                  </div>
                ) : !isEmailConfirmed ? (
                  <div className="space-y-4">
                    <AuthAlert tone="warning" title="Verify your email address first">
                      SmartServe requires a confirmed email address ({user?.email}) before
                      activating restaurant staff access.
                    </AuthAlert>
                    <Button as={Link} to="/verify-email" size="md">
                      <MailCheck className="h-4 w-4" aria-hidden="true" />
                      <span>Verify email</span>
                    </Button>
                  </div>
                ) : accountStatus === 'profile_deactivated' ? (
                  <div className="space-y-4">
                    <AuthAlert tone="error" title="Profile deactivated">
                      Your SmartServe profile is currently deactivated and cannot accept restaurant
                      invitations.
                    </AuthAlert>
                    <Button as={Link} to="/account" variant="secondary" size="md">
                      <ShieldAlert className="h-4 w-4" aria-hidden="true" />
                      <span>View account status</span>
                    </Button>
                  </div>
                ) : (
                  /* Authenticated & Confirmed Ready to Accept */
                  <div className="space-y-5">
                    <div className="rounded-xl border border-line bg-canvas p-4 text-xs">
                      <p className="text-ink-secondary">Accepting invitation as</p>
                      <p className="mt-0.5 font-mono text-sm font-semibold text-ink">
                        {user?.email}
                      </p>
                      <p className="mt-1.5 text-ink-secondary">
                        Joining as staff does not create a separate restaurant or consume your
                        account&apos;s restaurant creation quota.
                      </p>
                    </div>

                    <div className="flex flex-col gap-3 sm:flex-row">
                      <Button
                        type="button"
                        size="lg"
                        disabled={accepting}
                        onClick={handleAccept}
                        className="flex-1"
                      >
                        {accepting ? (
                          <>
                            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                            <span>Verifying &amp; joining...</span>
                          </>
                        ) : (
                          <>
                            <span>Accept invitation &amp; join team</span>
                            <ArrowRight className="h-4 w-4" aria-hidden="true" />
                          </>
                        )}
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        size="lg"
                        disabled={accepting || switchingAccount}
                        onClick={handleSwitchAccount}
                      >
                        Switch account
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </Container>
    </section>
  );
}
