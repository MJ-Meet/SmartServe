import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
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
  clearPendingInvitationTokenIfMatches,
  clearRecentAcceptedInvitation,
  extractIncomingInvitationToken,
  findConfirmedActiveMembership,
  hasConfirmedActiveMembership,
  readPendingInvitationToken,
  readRecentAcceptedInvitation,
  savePendingInvitationToken,
  saveRecentAcceptedInvitation,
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
  const location = useLocation();
  const navigate = useNavigate();
  const {
    initialized,
    isAuthenticated,
    isRecoverySession,
    user,
    sessionId,
    sessionEpoch,
    account,
    accountStatus,
    refreshAccount,
    signOut,
  } = useAuth();

  const initialIncoming = extractIncomingInvitationToken({
    routeToken,
    hash: location.hash || (typeof window !== 'undefined' ? window.location?.hash : ''),
  });

  const [capturedToken, setCapturedToken] = useState(() => {
    if (initialIncoming.present) {
      if (initialIncoming.valid && initialIncoming.token) {
        savePendingInvitationToken(initialIncoming.token);
        clearRecentAcceptedInvitation();
        return initialIncoming.token;
      }
      return readPendingInvitationToken();
    }
    return readPendingInvitationToken();
  });
  const [invalidRouteToken, setInvalidRouteToken] = useState(() =>
    Boolean(initialIncoming.present && !initialIncoming.valid)
  );

  const [accepting, setAccepting] = useState(false);
  const [acceptError, setAcceptError] = useState(null);
  const [acceptedResult, setAcceptedResult] = useState(null);
  const [refreshFailedAfterAccept, setRefreshFailedAfterAccept] = useState(false);
  const [retryingRefresh, setRetryingRefresh] = useState(false);
  const [switchingAccount, setSwitchingAccount] = useState(false);
  const [verifyingReceipt, setVerifyingReceipt] = useState(false);

  const acceptFnRef = useRef(acceptInvitationOverride || acceptStaffInvitation);
  acceptFnRef.current = acceptInvitationOverride || acceptStaffInvitation;
  const refreshAccountRef = useRef(refreshAccount);
  refreshAccountRef.current = refreshAccount;

  const abortRef = useRef(null);
  const opGenRef = useRef(0);
  const liveAuthRef = useRef({
    userId: user?.id || null,
    sessionId: sessionId || null,
    sessionEpoch: sessionEpoch ?? 0,
  });
  liveAuthRef.current = {
    userId: user?.id || null,
    sessionId: sessionId || null,
    sessionEpoch: sessionEpoch ?? 0,
  };
  const prevAuthRef = useRef({
    userId: user?.id || null,
    sessionId: sessionId || null,
    sessionEpoch: sessionEpoch ?? 0,
  });
  const mountedRef = useRef(true);

  const isOperationCurrent = useCallback((expected, signal = null) => {
    if (!mountedRef.current) return false;
    if (signal?.aborted) return false;
    if (opGenRef.current !== expected.opGen) return false;
    const live = liveAuthRef.current;
    return (
      live.userId === expected.userId &&
      live.sessionId === expected.sessionId &&
      live.sessionEpoch === expected.sessionEpoch
    );
  }, []);

  const cancelInFlightOperations = useCallback(() => {
    opGenRef.current += 1;
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
  }, []);

  // Capture token from URL fragment (#token=...) or legacy path (/invite/:token)
  // and immediately scrub it from browser history to `/invite`.
  // Opening a new invitation while an earlier acceptance is in-flight cancels the
  // obsolete operation and protects the new token from being wiped by old handlers.
  const incomingHash =
    location.hash || (typeof window !== 'undefined' ? window.location?.hash || '' : '');

  useEffect(() => {
    const incoming = extractIncomingInvitationToken({
      routeToken,
      hash: incomingHash,
    });
    if (!incoming.present) return;

    cancelInFlightOperations();
    setAccepting(false);
    setAcceptError(null);
    setAcceptedResult(null);
    setRefreshFailedAfterAccept(false);
    setRetryingRefresh(false);
    setVerifyingReceipt(false);
    clearRecentAcceptedInvitation();

    if (incoming.valid && incoming.token) {
      savePendingInvitationToken(incoming.token);
      setCapturedToken(incoming.token);
      setInvalidRouteToken(false);
    } else {
      setInvalidRouteToken(true);
    }

    if (typeof window !== 'undefined' && window.history?.replaceState) {
      window.history.replaceState({}, document.title, '/invite');
    }
  }, [routeToken, incomingHash, location.key, cancelInFlightOperations]);

  // Session-bound isolation (Phase 2.3.1 architecture):
  // Invalidate obsolete operations AND account-specific acceptance results on:
  //   - User A -> User B transitions
  //   - Same-account session replacement (S1 -> S2 / sessionEpoch change)
  //   - Logout
  // Preserves valid state across routine same-session TOKEN_REFRESHED where
  // (userId, sessionId, sessionEpoch) remain unchanged.
  // Preserves `capturedToken` so wrong-email -> sign out -> sign in continues cleanly.
  useEffect(() => {
    const prev = prevAuthRef.current;
    const next = {
      userId: user?.id || null,
      sessionId: sessionId || null,
      sessionEpoch: sessionEpoch ?? 0,
    };

    const identityChanged = prev.userId !== next.userId;
    const sessionChanged = prev.sessionId !== next.sessionId;
    const epochChanged = prev.sessionEpoch !== next.sessionEpoch;

    if (identityChanged || sessionChanged || epochChanged) {
      prevAuthRef.current = next;
      cancelInFlightOperations();
      setAccepting(false);
      setAcceptError(null);
      setAcceptedResult(null);
      setRefreshFailedAfterAccept(false);
      setRetryingRefresh(false);
      setVerifyingReceipt(false);

      if (prev.userId && (identityChanged || sessionChanged || epochChanged)) {
        clearRecentAcceptedInvitation();
      }
    }
  }, [user?.id, sessionId, sessionEpoch, cancelInFlightOperations]);

  // Browser refresh recovery after acceptance:
  // If no pending token exists, check for a session-bound non-secret receipt and
  // verify actual live membership via `/api/me` without re-posting acceptance.
  useEffect(() => {
    if (!initialized || !isAuthenticated || !user?.id || !sessionId) return;
    if (capturedToken || acceptedResult || acceptError || invalidRouteToken) return;

    const receipt = readRecentAcceptedInvitation({ userId: user.id, sessionId });
    if (!receipt) return;

    const existingMembership = findConfirmedActiveMembership(account, receipt.restaurantId);
    if (existingMembership) {
      setAcceptedResult({
        idempotentReplay: true,
        profileProvisioned: false,
        restaurant: {
          id: existingMembership.restaurantId,
          name: existingMembership.restaurant?.name || receipt.restaurantName,
          slug: existingMembership.restaurant?.slug || receipt.restaurantSlug,
          isActive: existingMembership.restaurant?.isActive ?? true,
        },
        membership: {
          id: existingMembership.id || receipt.membershipId,
          restaurantId: existingMembership.restaurantId,
          role: existingMembership.role,
          isActive: true,
        },
        invitation: {
          status: 'accepted',
          role: existingMembership.role,
          acceptedAt: receipt.acceptedAt,
        },
      });
      setRefreshFailedAfterAccept(false);
      return;
    }

    const op = {
      userId: user.id,
      sessionId,
      sessionEpoch: sessionEpoch ?? 0,
      opGen: ++opGenRef.current,
    };

    let active = true;
    setVerifyingReceipt(true);

    (async () => {
      try {
        const refreshed = await refreshAccountRef.current(op.userId);
        if (!active || !isOperationCurrent(op)) return;

        const confirmed = findConfirmedActiveMembership(refreshed, receipt.restaurantId);
        if (confirmed) {
          setAcceptedResult({
            idempotentReplay: true,
            profileProvisioned: false,
            restaurant: {
              id: confirmed.restaurantId,
              name: confirmed.restaurant?.name || receipt.restaurantName,
              slug: confirmed.restaurant?.slug || receipt.restaurantSlug,
              isActive: confirmed.restaurant?.isActive ?? true,
            },
            membership: {
              id: confirmed.id || receipt.membershipId,
              restaurantId: confirmed.restaurantId,
              role: confirmed.role,
              isActive: true,
            },
            invitation: {
              status: 'accepted',
              role: confirmed.role,
              acceptedAt: receipt.acceptedAt,
            },
          });
          setRefreshFailedAfterAccept(false);
        } else if (refreshed) {
          // Live `/api/me` succeeded and proved membership is no longer active (e.g., revoked)
          clearRecentAcceptedInvitation();
        } else {
          // Transient `/api/me` failure: show safe refresh-retry without re-submitting accept
          setAcceptedResult({
            idempotentReplay: true,
            profileProvisioned: false,
            restaurant: {
              id: receipt.restaurantId,
              name: receipt.restaurantName,
              slug: receipt.restaurantSlug,
              isActive: true,
            },
            membership: {
              id: receipt.membershipId,
              restaurantId: receipt.restaurantId,
              role: receipt.role,
              isActive: true,
            },
            invitation: {
              status: 'accepted',
              role: receipt.role,
              acceptedAt: receipt.acceptedAt,
            },
          });
          setRefreshFailedAfterAccept(true);
        }
      } catch {
        if (!active || !isOperationCurrent(op)) return;
        setRefreshFailedAfterAccept(true);
      } finally {
        if (active && isOperationCurrent(op)) {
          setVerifyingReceipt(false);
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [
    initialized,
    isAuthenticated,
    user?.id,
    sessionId,
    sessionEpoch,
    account,
    capturedToken,
    acceptedResult,
    acceptError,
    invalidRouteToken,
    isOperationCurrent,
  ]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelInFlightOperations();
    };
  }, [cancelInFlightOperations]);

  const isEmailConfirmed = Boolean(account?.authUser?.emailConfirmed ?? user?.email_confirmed_at);

  const handleAccept = async () => {
    if (accepting || !capturedToken || !user?.id) return;

    const initiatingToken = capturedToken;
    cancelInFlightOperations();
    const controller = new AbortController();
    abortRef.current = controller;

    const op = {
      userId: user.id,
      sessionId: sessionId || null,
      sessionEpoch: sessionEpoch ?? 0,
      opGen: opGenRef.current,
    };

    setAccepting(true);
    setAcceptError(null);
    setRefreshFailedAfterAccept(false);

    try {
      const result = await acceptFnRef.current(initiatingToken, { signal: controller.signal });
      if (!isOperationCurrent(op, controller.signal)) {
        return;
      }

      // Clear ONLY the token consumed by this operation (never clobber a newer token)
      clearPendingInvitationTokenIfMatches(initiatingToken);
      setCapturedToken((current) => (current === initiatingToken ? null : current));
      setAcceptedResult(result);
      saveRecentAcceptedInvitation({
        userId: op.userId,
        sessionId: op.sessionId,
        result,
      });

      const joinedRestaurantId = result?.restaurant?.id || null;
      try {
        const refreshed = await refreshAccountRef.current(op.userId);
        if (!isOperationCurrent(op, controller.signal)) {
          return;
        }
        const confirmed = joinedRestaurantId
          ? hasConfirmedActiveMembership(refreshed, joinedRestaurantId)
          : Boolean(refreshed);
        if (!confirmed) {
          setRefreshFailedAfterAccept(true);
        }
      } catch {
        if (!isOperationCurrent(op, controller.signal)) {
          return;
        }
        setRefreshFailedAfterAccept(true);
      }
    } catch (err) {
      if (
        !isOperationCurrent(op, controller.signal) ||
        err?.isCanceled ||
        err?.name === 'CanceledError' ||
        err?.name === 'AbortError' ||
        err?.code === 'AUTH_IDENTITY_CHANGED'
      ) {
        return;
      }

      const code = err?.code || 'INVITATION_ACCEPT_FAILED';
      if (TERMINAL_ERROR_CODES.has(code)) {
        clearPendingInvitationTokenIfMatches(initiatingToken);
        setCapturedToken((current) => (current === initiatingToken ? null : current));
      }
      setAcceptError({
        code,
        message: err?.message || 'Unable to accept this invitation right now.',
      });
    } finally {
      if (isOperationCurrent(op, controller.signal)) {
        setAccepting(false);
      }
    }
  };

  const handleRetryRefreshAfterAccept = async () => {
    if (!user?.id || retryingRefresh || !acceptedResult?.restaurant?.id) return;

    const op = {
      userId: user.id,
      sessionId: sessionId || null,
      sessionEpoch: sessionEpoch ?? 0,
      opGen: ++opGenRef.current,
    };
    const expectedRestaurantId = acceptedResult.restaurant.id;

    setRetryingRefresh(true);
    try {
      const refreshed = await refreshAccountRef.current(op.userId);
      if (!isOperationCurrent(op)) return;
      if (hasConfirmedActiveMembership(refreshed, expectedRestaurantId)) {
        setRefreshFailedAfterAccept(false);
      } else {
        setRefreshFailedAfterAccept(true);
      }
    } catch {
      if (!isOperationCurrent(op)) return;
      setRefreshFailedAfterAccept(true);
    } finally {
      if (isOperationCurrent(op)) {
        setRetryingRefresh(false);
      }
    }
  };

  const handleSwitchAccount = async () => {
    setSwitchingAccount(true);
    try {
      // Preserve pending invitation token in sessionStorage so the invited user can sign in cleanly
      const tokenToKeep = capturedToken;
      cancelInFlightOperations();
      clearRecentAcceptedInvitation();
      await signOut();
      if (tokenToKeep) {
        savePendingInvitationToken(tokenToKeep);
      }
      navigate('/login?next=/invite', { replace: true });
    } finally {
      if (mountedRef.current) {
        setSwitchingAccount(false);
      }
    }
  };

  if (!initialized || verifyingReceipt) {
    return (
      <div className="flex min-h-[70vh] items-center justify-center px-6" role="status">
        <div className="flex flex-col items-center gap-3 text-center">
          <Loader2 className="h-6 w-6 animate-spin text-brand" aria-hidden="true" />
          <p className="text-sm font-medium text-ink-secondary">
            {verifyingReceipt ? 'Verifying restaurant membership...' : 'Checking session...'}
          </p>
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
                        Your team membership was created, but confirming your updated workspace
                        list temporarily failed. Retry refresh without re-accepting.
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
