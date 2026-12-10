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
import {
  fetchAccountIdentity,
  requestPasswordResetEmail,
  resendEmailVerification,
  signInWithPassword,
  signOutSession,
  signUpWithEmail,
  updateAccountPassword,
} from '../services/authService';

export const AuthContext = createContext(null);

// Stores ONLY the verified recovery user's UUID (never any JWT/token) so
// refreshing /reset-password preserves verified recovery state while preventing
// normal authenticated sessions or forged query params from entering recovery.
export const RECOVERY_UID_STORAGE_KEY = 'smartserve_verified_recovery_uid';

const readStoredRecoveryUid = () => {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null;
    return window.sessionStorage.getItem(RECOVERY_UID_STORAGE_KEY) || null;
  } catch {
    return null;
  }
};

const writeStoredRecoveryUid = (uid) => {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    if (uid) {
      window.sessionStorage.setItem(RECOVERY_UID_STORAGE_KEY, uid);
    } else {
      window.sessionStorage.removeItem(RECOVERY_UID_STORAGE_KEY);
    }
  } catch {
    // Ignore storage unavailability (e.g., private browsing / SSR)
  }
};

/**
 * Centralized authentication provider backed by the single shared Supabase client.
 *
 * Guarantees:
 * - Single onAuthStateChange subscription + cross-tab storage synchronization
 * - Immediate synchronous identity & tenant cleanup on User A -> User B or sign-out
 * - Monotonic request generation & expected userId binding prevent stale /api/me overwrites
 * - Initial getSession() hydration never overrides newer onAuthStateChange events
 * - Explicit verified recovery lifecycle (cannot be forged via URL query params;
 *   not prematurely terminated by ordinary USER_UPDATED events)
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

  const onIdentityChangeRef = useRef(onIdentityChange);
  onIdentityChangeRef.current = onIdentityChange;

  const onSignedOutRef = useRef(onSignedOut);
  onSignedOutRef.current = onSignedOut;

  const fetchIdentityRef = useRef(fetchIdentityFn);
  fetchIdentityRef.current = fetchIdentityFn;

  const activeUserIdRef = useRef(null);
  const authEventSeqRef = useRef(0);
  const accountRequestGenRef = useRef(0);
  const accountAbortRef = useRef(null);

  const invalidatePendingAccountRequests = useCallback(() => {
    accountRequestGenRef.current += 1;
    if (accountAbortRef.current) {
      accountAbortRef.current.abort();
      accountAbortRef.current = null;
    }
  }, []);

  const notifyTenantReset = useCallback(() => {
    if (typeof onIdentityChangeRef.current === 'function') {
      onIdentityChangeRef.current();
    } else if (typeof onSignedOutRef.current === 'function') {
      onSignedOutRef.current();
    }
  }, []);

  const refreshAccount = useCallback(
    async (explicitUserId = null) => {
      const targetUserId = explicitUserId || activeUserIdRef.current;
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

        // Reject any response whose authUser.id does not match the active identity
        if (identity?.authUser?.id && identity.authUser.id !== targetUserId) {
          setAccount(null);
          setAccountError('Authenticated account identity mismatch detected. Please refresh.');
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
      const prevUserId = activeUserIdRef.current;
      const identityChanged = nextUserId !== prevUserId;

      activeUserIdRef.current = nextUserId;
      setSession(nextSession ?? null);
      setUser(nextUser);

      if (event === 'PASSWORD_RECOVERY' && nextUserId) {
        writeStoredRecoveryUid(nextUserId);
        setIsRecoverySession(true);
      } else if (event === 'SIGNED_OUT' || !nextUserId) {
        writeStoredRecoveryUid(null);
        setIsRecoverySession(false);
      } else {
        const storedRecoveryUid = readStoredRecoveryUid();
        if (storedRecoveryUid && storedRecoveryUid === nextUserId) {
          setIsRecoverySession(true);
        } else if (identityChanged) {
          writeStoredRecoveryUid(null);
          setIsRecoverySession(false);
        }
      }

      if (identityChanged) {
        // Immediately purge previous user's profile, memberships & active restaurant
        invalidatePendingAccountRequests();
        setAccount(null);
        setAccountError(null);
        setAccountLoading(Boolean(nextUserId));
        notifyTenantReset();
      }
      // Note: routine TOKEN_REFRESHED / USER_UPDATED for the SAME userId intentionally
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

    // Cross-tab synchronization: when another tab signs out or switches accounts,
    // reconcile immediately with Supabase Auth storage.
    const handleStorageEvent = (e) => {
      if (!mounted) return;
      if (e.key && !e.key.includes('auth-token') && e.key !== RECOVERY_UID_STORAGE_KEY) {
        return;
      }
      activeClient.auth
        .getSession()
        .then(({ data }) => {
          if (!mounted) return;
          authEventSeqRef.current += 1;
          applySessionTransition(data?.session ? 'STORAGE_SYNC' : 'SIGNED_OUT', data?.session ?? null);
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

  // Trigger authoritative GET /api/me verification whenever authenticated userId changes
  // (skipped during active password recovery flow so recovery stays isolated).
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
  }, [initialized, userId, isRecoverySession, refreshAccount, invalidatePendingAccountRequests]);

  const markRecoverySessionVerified = useCallback((verifiedUserId) => {
    if (!verifiedUserId) return;
    writeStoredRecoveryUid(verifiedUserId);
    setIsRecoverySession(true);
  }, []);

  const clearAuthNotice = useCallback(() => {
    setAuthNotice('');
  }, []);

  const signIn = useCallback(
    async ({ email, password }) => {
      setAuthNotice('');
      setLoading(true);
      try {
        writeStoredRecoveryUid(null);
        setIsRecoverySession(false);
        return await signInWithPassword({ email, password });
      } finally {
        setLoading(false);
      }
    },
    []
  );

  const signUp = useCallback(async ({ fullName, email, password }) => {
    setAuthNotice('');
    setLoading(true);
    try {
      return await signUpWithEmail({ fullName, email, password });
    } finally {
      setLoading(false);
    }
  }, []);

  const signOut = useCallback(async () => {
    setLoading(true);
    try {
      // Complete sign-out FIRST; emit success notice and purge local state ONLY on success.
      await signOutSession(activeClient);
      authEventSeqRef.current += 1;
      activeUserIdRef.current = null;
      invalidatePendingAccountRequests();
      writeStoredRecoveryUid(null);
      setIsRecoverySession(false);
      setSession(null);
      setUser(null);
      setAccount(null);
      setAccountError(null);
      setAccountLoading(false);
      notifyTenantReset();
      setAuthNotice('You have been signed out safely.');
    } finally {
      setLoading(false);
    }
  }, [activeClient, invalidatePendingAccountRequests, notifyTenantReset]);

  const abandonRecovery = useCallback(async () => {
    setLoading(true);
    try {
      await signOutSession(activeClient);
      authEventSeqRef.current += 1;
      activeUserIdRef.current = null;
      invalidatePendingAccountRequests();
      writeStoredRecoveryUid(null);
      setIsRecoverySession(false);
      setSession(null);
      setUser(null);
      setAccount(null);
      setAccountError(null);
      setAccountLoading(false);
      notifyTenantReset();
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
        writeStoredRecoveryUid(null);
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

  const value = useMemo(
    () => ({
      user,
      session,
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
