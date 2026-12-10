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

const AuthContext = createContext(null);

/**
 * Centralized authentication provider backed by the single shared Supabase client.
 *
 * Guarantees:
 * - Single onAuthStateChange subscription with proper cleanup on unmount
 * - Zero manual token storage or token logging
 * - No authenticated content flash while initialized === false
 * - Authoritative SmartServe profile/membership classification via GET /api/me
 */
export function AuthProvider({ children, onSignedOut }) {
  const [session, setSession] = useState(null);
  const [user, setUser] = useState(null);
  const [initialized, setInitialized] = useState(!isSupabaseConfigured);
  const [loading, setLoading] = useState(false);
  const [isRecoverySession, setIsRecoverySession] = useState(false);
  const [authNotice, setAuthNotice] = useState('');

  const [account, setAccount] = useState(null);
  const [accountLoading, setAccountLoading] = useState(false);
  const [accountError, setAccountError] = useState(null);

  const onSignedOutRef = useRef(onSignedOut);
  onSignedOutRef.current = onSignedOut;

  const accountAbortRef = useRef(null);

  const refreshAccount = useCallback(async () => {
    if (accountAbortRef.current) {
      accountAbortRef.current.abort();
    }

    const controller = new AbortController();
    accountAbortRef.current = controller;
    setAccountLoading(true);
    setAccountError(null);

    try {
      const identity = await fetchAccountIdentity(controller.signal);
      if (!controller.signal.aborted) {
        setAccount(identity);
      }
      return identity;
    } catch (err) {
      if (!controller.signal.aborted && err.name !== 'CanceledError' && err.name !== 'AbortError') {
        setAccount(null);
        setAccountError(err.message || 'Unable to verify SmartServe account status.');
      }
      return null;
    } finally {
      if (!controller.signal.aborted) {
        setAccountLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!isSupabaseConfigured || !supabase) {
      setInitialized(true);
      return undefined;
    }

    let mounted = true;

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (!mounted) return;

      setSession(nextSession ?? null);
      setUser(nextSession?.user ?? null);

      if (event === 'PASSWORD_RECOVERY') {
        setIsRecoverySession(true);
      } else if (event === 'SIGNED_OUT') {
        setIsRecoverySession(false);
        setAccount(null);
        setAccountError(null);
        setAccountLoading(false);
        if (typeof onSignedOutRef.current === 'function') {
          onSignedOutRef.current();
        }
      } else if (event === 'USER_UPDATED') {
        setIsRecoverySession(false);
      }

      setInitialized(true);
    });

    // Hydrate initial session once in case INITIAL_SESSION has not fired yet
    supabase.auth
      .getSession()
      .then(({ data }) => {
        if (!mounted) return;
        setSession(data?.session ?? null);
        setUser(data?.session?.user ?? null);
        setInitialized(true);
      })
      .catch(() => {
        if (!mounted) return;
        setInitialized(true);
      });

    return () => {
      mounted = false;
      if (accountAbortRef.current) {
        accountAbortRef.current.abort();
      }
      subscription.unsubscribe();
    };
  }, []);

  // Resolve authoritative server-side profile & membership status whenever
  // the authenticated user ID changes (not on every token refresh).
  const userId = user?.id || null;
  useEffect(() => {
    if (!initialized) return;

    if (!userId) {
      if (accountAbortRef.current) {
        accountAbortRef.current.abort();
      }
      setAccount(null);
      setAccountError(null);
      setAccountLoading(false);
      return;
    }

    refreshAccount();
  }, [initialized, userId, refreshAccount]);

  const signIn = useCallback(async ({ email, password }) => {
    setAuthNotice('');
    setLoading(true);
    try {
      return await signInWithPassword({ email, password });
    } finally {
      setLoading(false);
    }
  }, []);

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
      setAuthNotice('You have been signed out safely.');
      await signOutSession();
      setIsRecoverySession(false);
      setAccount(null);
      setAccountError(null);
      if (typeof onSignedOutRef.current === 'function') {
        onSignedOutRef.current();
      }
    } finally {
      setLoading(false);
    }
  }, []);

  const clearAuthNotice = useCallback(() => {
    setAuthNotice('');
  }, []);

  const requestPasswordReset = useCallback(async (email) => {
    setLoading(true);
    try {
      await requestPasswordResetEmail(email);
    } finally {
      setLoading(false);
    }
  }, []);

  const updatePassword = useCallback(async (newPassword) => {
    setLoading(true);
    try {
      const result = await updateAccountPassword(newPassword);
      setIsRecoverySession(false);
      return result;
    } finally {
      setLoading(false);
    }
  }, []);

  const resendVerification = useCallback(async (email) => {
    setLoading(true);
    try {
      await resendEmailVerification(email);
    } finally {
      setLoading(false);
    }
  }, []);

  const value = useMemo(
    () => ({
      user,
      session,
      initialized,
      loading,
      isAuthenticated: Boolean(user && session),
      isRecoverySession,
      supabaseConfigured: isSupabaseConfigured,
      account,
      accountStatus: account?.accountStatus || null,
      profile: account?.profile || null,
      memberships: account?.memberships || [],
      accountLoading,
      accountError,
      authNotice,
      clearAuthNotice,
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
      account,
      accountLoading,
      accountError,
      authNotice,
      clearAuthNotice,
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
