import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { isSupabaseConfigured, supabase } from '../services/supabaseClient';
import { registerAuthIdentityProvider } from '../services/apiClient';
import {
  fetchAccountIdentity,
  requestPasswordResetEmail,
  resendEmailVerification,
  signInWithPassword,
  signOutSession,
  signUpWithEmail,
  updateAccountPassword,
} from '../services/authService';
import { extractSessionBinding } from '../utils/authValidation';

export const AuthContext = createContext(null);

// Stores ONLY non-secret `{ userId, sessionId }` extracted from the verified
// recovery session's JWT `session_id` claim (never storing access or refresh tokens).
// Survives /reset-password reload & same-session token refresh, while automatically
// rejecting any different ordinary session for the same user.
export const RECOVERY_BINDING_STORAGE_KEY = 'smartserve_verified_recovery_binding';

const readStoredRecoveryBinding = () => {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null;
    const raw = window.sessionStorage.getItem(RECOVERY_BINDING_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (typeof parsed?.userId === 'string' && typeof parsed?.sessionId === 'string') {
      return { userId: parsed.userId, sessionId: parsed.sessionId };
    }
    return null;
  } catch {
    return null;
  }
};

const writeStoredRecoveryBinding = (binding) => {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    if (binding?.userId && binding?.sessionId) {
      window.sessionStorage.setItem(
        RECOVERY_BINDING_STORAGE_KEY,
        JSON.stringify({ userId: binding.userId, sessionId: binding.sessionId })
      );
    } else {
      window.sessionStorage.removeItem(RECOVERY_BINDING_STORAGE_KEY);
    }
  } catch {
    // Ignore storage unavailability (private browsing / SSR)
  }
};

const bindingsMatch = (a, b) =>
  Boolean(a && b && a.userId === b.userId && a.sessionId === b.sessionId);

/**
 * Centralized authentication provider backed by the single shared Supabase client.
 *
 * Guarantees:
 * - Single onAuthStateChange subscription + generation-guarded cross-tab storage sync
 * - Session-bound (`userId` + JWT `session_id`) verified recovery lifecycle:
 *     * preserved across /reset-password refresh & same-session TOKEN_REFRESHED
 *     * invalidated immediately when a different ordinary session replaces it
 *     * never discarded prematurely by a failed sign-in attempt
 *     * delayed recovery callback cannot mark a different active session as verified
 * - Immediate synchronous identity & tenant cleanup on User A -> User B or sign-out
 * - Strict /api/me response validation (rejects missing, malformed, or mismatched identity)
 * - Honest sign-out lifecycle (success notice emitted ONLY after signOut resolves)
 */
export function AuthProvider({
  children,
  onIdentityChange,
  onSignedOut,
  supabaseClientOverride = null,
  fetchAccountIdentityOverride = null,
}) {
  const activeClient = supabaseClientOverride || supabase;
  const configured = Boolean(supabaseClientOverride || isSupabaseConfigured);
  const fetchIdentityFn = fetchAccountIdentityOverride || fetchAccountIdentity;

  const [session, setSession] = useState(null);
  const [user, setUser] = useState(null);
  const [initialized, setInitialized] = useState(!configured);
  const [loading, setLoading] = useState(false);
  const [isRecoverySession, setIsRecoverySession] = useState(false);
  const [authNotice, setAuthNotice] = useState('');

  const [account, setAccount] = useState(null);
  const [accountLoading, setAccountLoading] = useState(false);
  const [accountError, setAccountError] = useState(null);
  const [sessionEpoch, setSessionEpoch] = useState(0);

  const onIdentityChangeRef = useRef(onIdentityChange);
  onIdentityChangeRef.current = onIdentityChange;

  const onSignedOutRef = useRef(onSignedOut);
  onSignedOutRef.current = onSignedOut;

  const fetchIdentityRef = useRef(fetchIdentityFn);
  fetchIdentityRef.current = fetchIdentityFn;

  const activeUserIdRef = useRef(null);
  const activeSessionBindingRef = useRef(null);
  const sessionEpochRef = useRef(0);

  // Register synchronous identity getter for apiClient so requests initiated under
  // User A can never attach User B's token across an async getAccessToken() boundary.
  useEffect(() => {
    const unregister = registerAuthIdentityProvider(() => {
      const uid = activeUserIdRef.current;
      if (!uid) return null;
      return {
        userId: uid,
        sessionId: activeSessionBindingRef.current?.sessionId || null,
      };
    });
    return unregister;
  }, []);
  const authEventSeqRef = useRef(0);
  const storageSyncGenRef = useRef(0);
  const accountRequestGenRef = useRef(0);
  const accountAbortRef = useRef(null);

  const invalidatePendingAccountRequests = useCallback(() => {
    accountRequestGenRef.current += 1;
    if (accountAbortRef.current) {
      accountAbortRef.current.abort();
      accountAbortRef.current = null;
    }
  }, []);

  const notifyTenantReset = useCallback((meta = {}) => {
    if (typeof onIdentityChangeRef.current === 'function') {
      onIdentityChangeRef.current(meta);
    } else if (typeof onSignedOutRef.current === 'function') {
      onSignedOutRef.current(meta);
    }
  }, []);

  const refreshAccount = useCallback(
    async (explicitUserId = null) => {
      const currentActiveUserId = activeUserIdRef.current;
      // Never allow a stale caller (e.g. from User A after User B signed in or after logout)
      // to abort or overwrite the currently active user's account verification.
      if (explicitUserId && explicitUserId !== currentActiveUserId) {
        return null;
      }

      const targetUserId = explicitUserId || currentActiveUserId;
      if (!targetUserId) {
        invalidatePendingAccountRequests();
        setAccount(null);
        setAccountError(null);
        setAccountLoading(false);
        return null;
      }

      invalidatePendingAccountRequests();
      const requestGen = accountRequestGenRef.current;
      const controller = new AbortController();
      accountAbortRef.current = controller;

      setAccountLoading(true);
      setAccountError(null);

      try {
        const identity = await fetchIdentityRef.current(controller.signal);
        const isCurrentRequest =
          requestGen === accountRequestGenRef.current &&
          activeUserIdRef.current === targetUserId &&
          !controller.signal.aborted;

        if (!isCurrentRequest) {
          return null;
        }

        // Strict identity validation: require well-formed identity with matching authUser.id
        const validIdentity =
          identity &&
          typeof identity === 'object' &&
          typeof identity.authUser?.id === 'string' &&
          identity.authUser.id === targetUserId &&
          typeof identity.accountStatus === 'string' &&
          identity.accountStatus.trim().length > 0;

        if (!validIdentity) {
          setAccount(null);
          setAccountError(
            'Unable to verify authenticated account identity. Please refresh and try again.'
          );
          return null;
        }

        setAccount(identity);
        return identity;
      } catch (err) {
        const isCurrentRequest =
          requestGen === accountRequestGenRef.current &&
          activeUserIdRef.current === targetUserId &&
          !controller.signal.aborted;

        if (isCurrentRequest && err?.name !== 'CanceledError' && err?.name !== 'AbortError') {
          setAccount(null);
          setAccountError(err?.message || 'Unable to verify SmartServe account status.');
        }
        return null;
      } finally {
        if (
          requestGen === accountRequestGenRef.current &&
          activeUserIdRef.current === targetUserId &&
          !controller.signal.aborted
        ) {
          setAccountLoading(false);
        }
      }
    },
    [invalidatePendingAccountRequests]
  );

  const applySessionTransition = useCallback(
    (event, nextSession) => {
      const nextUser = nextSession?.user ?? null;
      const nextUserId = nextUser?.id ?? null;
      const nextBinding = extractSessionBinding(nextSession);

      const prevUserId = activeUserIdRef.current;
      const prevBinding = activeSessionBindingRef.current;
      const identityChanged = nextUserId !== prevUserId;
      const sessionChanged =
        Boolean(nextBinding || prevBinding) && !bindingsMatch(nextBinding, prevBinding);

      activeUserIdRef.current = nextUserId;
      activeSessionBindingRef.current = nextBinding;
      setSession(nextSession ?? null);
      setUser(nextUser);

      // Recovery state strictly bound to verified `{ userId, sessionId }`
      if (event === 'PASSWORD_RECOVERY') {
        if (nextBinding) {
          writeStoredRecoveryBinding(nextBinding);
          setIsRecoverySession(true);
        } else {
          // Fail closed if session_id binding cannot be reliably extracted
          writeStoredRecoveryBinding(null);
          setIsRecoverySession(false);
        }
      } else if (event === 'SIGNED_OUT' || !nextUserId) {
        writeStoredRecoveryBinding(null);
        setIsRecoverySession(false);
      } else {
        const storedBinding = readStoredRecoveryBinding();
        if (storedBinding && bindingsMatch(storedBinding, nextBinding)) {
          // Same verified recovery session (e.g., page reload or same-session TOKEN_REFRESHED)
          setIsRecoverySession(true);
        } else {
          // Different ordinary session (even for the same user) or no verified recovery binding
          if (storedBinding && (identityChanged || sessionChanged)) {
            writeStoredRecoveryBinding(null);
          }
          setIsRecoverySession(false);
        }
      }

      if (identityChanged || sessionChanged) {
        // Immediately purge previous identity OR replaced same-account session's
        // verified account/workspace state and cancel obsolete in-flight requests.
        sessionEpochRef.current += 1;
        setSessionEpoch(sessionEpochRef.current);
        invalidatePendingAccountRequests();
        setAccount(null);
        setAccountError(null);
        setAccountLoading(Boolean(nextUserId));
        notifyTenantReset({
          reason: identityChanged
            ? nextUserId
              ? 'identity_changed'
              : 'signed_out'
            : 'session_replaced',
          identityChanged,
          sessionChanged,
          prevUserId,
          nextUserId,
          prevSessionId: prevBinding?.sessionId || null,
          nextSessionId: nextBinding?.sessionId || null,
        });
      }
      // Note: routine TOKEN_REFRESHED / USER_UPDATED for the SAME `(userId, sessionId)`
      // preserves valid account, memberships, activeRestaurant, and unfinished recovery state.

      setInitialized(true);
    },
    [invalidatePendingAccountRequests, notifyTenantReset]
  );

  useEffect(() => {
    if (!configured || !activeClient) {
      setInitialized(true);
      return undefined;
    }

    let mounted = true;
    const seqBeforeHydrate = authEventSeqRef.current;

    const {
      data: { subscription },
    } = activeClient.auth.onAuthStateChange((event, nextSession) => {
      if (!mounted) return;
      authEventSeqRef.current += 1;
      applySessionTransition(event, nextSession);
    });

    activeClient.auth
      .getSession()
      .then(({ data }) => {
        if (!mounted) return;
        // Never let an older initial getSession() overwrite a newer auth event
        if (authEventSeqRef.current !== seqBeforeHydrate) return;
        applySessionTransition('INITIAL_SESSION', data?.session ?? null);
      })
      .catch(() => {
        if (!mounted) return;
        if (authEventSeqRef.current === seqBeforeHydrate) {
          setInitialized(true);
        }
      });

    // Generation-guarded cross-tab synchronization: newer auth events always win,
    // and an independent storageSyncGenRef ensures older concurrent getSession()
    // requests can never override newer storage reconciliation requests.
    const handleStorageEvent = (e) => {
      if (!mounted) return;
      if (e.key && !e.key.includes('auth-token') && e.key !== RECOVERY_BINDING_STORAGE_KEY) {
        return;
      }

      storageSyncGenRef.current += 1;
      const syncGen = storageSyncGenRef.current;
      const seqBeforeSync = authEventSeqRef.current;
      activeClient.auth
        .getSession()
        .then(({ data }) => {
          if (!mounted) return;
          if (syncGen !== storageSyncGenRef.current || authEventSeqRef.current !== seqBeforeSync) {
            return;
          }

          const nextSession = data?.session ?? null;
          const nextBinding = extractSessionBinding(nextSession);
          const nextUserId = nextSession?.user?.id ?? null;

          // Avoid redundant transitions when storage still reflects the exact same session
          if (
            nextUserId === activeUserIdRef.current &&
            bindingsMatch(nextBinding, activeSessionBindingRef.current)
          ) {
            return;
          }

          authEventSeqRef.current += 1;
          applySessionTransition(nextSession ? 'STORAGE_SYNC' : 'SIGNED_OUT', nextSession);
        })
        .catch(() => {});
    };

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('storage', handleStorageEvent);
    }

    return () => {
      mounted = false;
      invalidatePendingAccountRequests();
      subscription.unsubscribe();
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('storage', handleStorageEvent);
      }
    };
  }, [activeClient, configured, applySessionTransition, invalidatePendingAccountRequests]);

  // Trigger authoritative GET /api/me verification whenever authenticated userId
  // OR sessionEpoch (same-account S1 -> S2 replacement) changes.
  // Skipped during active password recovery flow so recovery stays isolated.
  const userId = user?.id || null;
  useEffect(() => {
    if (!initialized) return;

    if (!userId) {
      invalidatePendingAccountRequests();
      setAccount(null);
      setAccountError(null);
      setAccountLoading(false);
      return;
    }

    if (isRecoverySession) {
      invalidatePendingAccountRequests();
      setAccount(null);
      setAccountError(null);
      setAccountLoading(false);
      return;
    }

    refreshAccount(userId);
  }, [initialized, userId, sessionEpoch, isRecoverySession, refreshAccount, invalidatePendingAccountRequests]);

  /**
   * Marks recovery verified ONLY when `verifiedSession` yields a valid
   * `{ userId, sessionId }` binding AND matches the currently active session
   * (or initializes it if the auth listener hasn't flushed yet).
   * Prevents a delayed callback from marking a different active session as verified.
   */
  const markRecoverySessionVerified = useCallback((verifiedSession) => {
    const verifiedBinding = extractSessionBinding(verifiedSession);
    if (!verifiedBinding) {
      writeStoredRecoveryBinding(null);
      setIsRecoverySession(false);
      return false;
    }

    const currentBinding = activeSessionBindingRef.current;
    if (!bindingsMatch(currentBinding, verifiedBinding)) {
      return false;
    }

    writeStoredRecoveryBinding(verifiedBinding);
    setIsRecoverySession(true);
    return true;
  }, []);

  const clearAuthNotice = useCallback(() => {
    setAuthNotice('');
  }, []);

  const signIn = useCallback(
    async ({ email, password }) => {
      setAuthNotice('');
      setLoading(true);
      try {
        const result = await signInWithPassword({ email, password }, activeClient);
        // Clear any prior recovery marker ONLY after sign-in actually succeeds
        writeStoredRecoveryBinding(null);
        setIsRecoverySession(false);
        return result;
      } finally {
        setLoading(false);
      }
    },
    [activeClient]
  );

  const signUp = useCallback(
    async ({ fullName, email, password }) => {
      setAuthNotice('');
      setLoading(true);
      try {
        return await signUpWithEmail({ fullName, email, password }, activeClient);
      } finally {
        setLoading(false);
      }
    },
    [activeClient]
  );

  const signOut = useCallback(async () => {
    setLoading(true);
    try {
      // Complete sign-out FIRST; emit success notice and purge local state ONLY on success.
      const prevUserId = activeUserIdRef.current;
      const prevSessionId = activeSessionBindingRef.current?.sessionId || null;
      await signOutSession(activeClient);
      authEventSeqRef.current += 1;
      sessionEpochRef.current += 1;
      setSessionEpoch(sessionEpochRef.current);
      activeUserIdRef.current = null;
      activeSessionBindingRef.current = null;
      invalidatePendingAccountRequests();
      writeStoredRecoveryBinding(null);
      setIsRecoverySession(false);
      setSession(null);
      setUser(null);
      setAccount(null);
      setAccountError(null);
      setAccountLoading(false);
      notifyTenantReset({
        reason: 'signed_out',
        identityChanged: true,
        sessionChanged: Boolean(prevSessionId),
        prevUserId,
        nextUserId: null,
        prevSessionId,
        nextSessionId: null,
      });
      setAuthNotice('You have been signed out safely.');
    } finally {
      setLoading(false);
    }
  }, [activeClient, invalidatePendingAccountRequests, notifyTenantReset]);

  const abandonRecovery = useCallback(async () => {
    setLoading(true);
    try {
      const prevUserId = activeUserIdRef.current;
      const prevSessionId = activeSessionBindingRef.current?.sessionId || null;
      await signOutSession(activeClient);
      authEventSeqRef.current += 1;
      sessionEpochRef.current += 1;
      setSessionEpoch(sessionEpochRef.current);
      activeUserIdRef.current = null;
      activeSessionBindingRef.current = null;
      invalidatePendingAccountRequests();
      writeStoredRecoveryBinding(null);
      setIsRecoverySession(false);
      setSession(null);
      setUser(null);
      setAccount(null);
      setAccountError(null);
      setAccountLoading(false);
      notifyTenantReset({
        reason: 'signed_out',
        identityChanged: true,
        sessionChanged: Boolean(prevSessionId),
        prevUserId,
        nextUserId: null,
        prevSessionId,
        nextSessionId: null,
      });
      setAuthNotice('Password recovery canceled. You have been signed out safely.');
    } finally {
      setLoading(false);
    }
  }, [activeClient, invalidatePendingAccountRequests, notifyTenantReset]);

  const requestPasswordReset = useCallback(
    async (email) => {
      setLoading(true);
      try {
        await requestPasswordResetEmail(email, activeClient);
      } finally {
        setLoading(false);
      }
    },
    [activeClient]
  );

  const updatePassword = useCallback(
    async (newPassword) => {
      setLoading(true);
      try {
        const result = await updateAccountPassword(newPassword, activeClient);
        // Clear verified recovery state ONLY after password update succeeds
        writeStoredRecoveryBinding(null);
        setIsRecoverySession(false);
        return result;
      } finally {
        setLoading(false);
      }
    },
    [activeClient]
  );

  const resendVerification = useCallback(
    async (email) => {
      setLoading(true);
      try {
        await resendEmailVerification(email, activeClient);
      } finally {
        setLoading(false);
      }
    },
    [activeClient]
  );

  const activeSessionId = activeSessionBindingRef.current?.sessionId || null;

  const value = useMemo(
    () => ({
      user,
      session,
      sessionId: activeSessionId,
      sessionEpoch,
      initialized,
      loading,
      isAuthenticated: Boolean(user && session),
      isRecoverySession,
      supabaseConfigured: configured,
      account,
      accountStatus: account?.accountStatus || null,
      profile: account?.profile || null,
      memberships: account?.memberships || [],
      accountLoading,
      accountError,
      authNotice,
      clearAuthNotice,
      markRecoverySessionVerified,
      abandonRecovery,
      signIn,
      signUp,
      signOut,
      requestPasswordReset,
      updatePassword,
      resendVerification,
      refreshAccount,
    }),
    [
      user,
      session,
      activeSessionId,
      sessionEpoch,
      initialized,
      loading,
      isRecoverySession,
      configured,
      account,
      accountLoading,
      accountError,
      authNotice,
      clearAuthNotice,
      markRecoverySessionVerified,
      abandonRecovery,
      signIn,
      signUp,
      signOut,
      requestPasswordReset,
      updatePassword,
      resendVerification,
      refreshAccount,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
};
