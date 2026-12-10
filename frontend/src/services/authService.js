import { apiClient } from './apiClient';
import { isSupabaseConfigured, supabase } from './supabaseClient';
import { buildAuthCallbackUrl, isDuplicateSignupError } from '../utils/authValidation';

const ALLOWED_OTP_TYPES = new Set(['signup', 'recovery', 'email', 'invite', 'email_change']);

// Module-level deduplication prevents React StrictMode double-effects or
// concurrent re-renders from redeeming single-use PKCE codes / OTP tokens twice.
const inFlightCallbackRedemptions = new Map();

const requireSupabaseClient = (overrideClient = null) => {
  if (overrideClient) return overrideClient;
  if (!isSupabaseConfigured || !supabase) {
    const err = new Error('Authentication service is not configured.');
    err.code = 'SUPABASE_NOT_CONFIGURED';
    throw err;
  }
  return supabase;
};

export const signInWithPassword = async ({ email, password }) => {
  const client = requireSupabaseClient();
  const { data, error } = await client.auth.signInWithPassword({
    email: email.trim().toLowerCase(),
    password,
  });
  if (error) throw error;
  return data;
};

/**
 * Registers a new Supabase Auth identity using only the publishable key.
 *
 * Privacy protection: both Supabase's obfuscated duplicate response
 * (empty identities array) and explicit `user_already_exists` errors resolve
 * to an identical generic `needsEmailConfirmation: true` result so registration
 * does not enumerate existing accounts.
 *
 * Intentionally does NOT insert into public.profiles or public.restaurants.
 */
export const signUpWithEmail = async ({ fullName, email, password }, clientOverride = null) => {
  const client = requireSupabaseClient(clientOverride);
  const normalizedEmail = email.trim().toLowerCase();
  const cleanedName = fullName.trim();

  const { data, error } = await client.auth.signUp({
    email: normalizedEmail,
    password,
    options: {
      data: {
        // Display hint only — never trusted for authorization or restaurant roles
        full_name: cleanedName,
      },
      emailRedirectTo: buildAuthCallbackUrl({ flow: 'signup' }),
    },
  });

  if (error) {
    if (isDuplicateSignupError(error)) {
      return {
        user: null,
        session: null,
        needsEmailConfirmation: true,
      };
    }
    throw error;
  }

  const isDuplicateObfuscated =
    Boolean(data?.user) && Array.isArray(data.user.identities) && data.user.identities.length === 0;

  if (isDuplicateObfuscated) {
    return {
      user: null,
      session: null,
      needsEmailConfirmation: true,
    };
  }

  return {
    user: data?.user || null,
    session: data?.session || null,
    needsEmailConfirmation: !data?.session,
  };
};

export const signOutSession = async (clientOverride = null) => {
  const client = requireSupabaseClient(clientOverride);
  const { error } = await client.auth.signOut();
  if (error) throw error;
};

export const requestPasswordResetEmail = async (email, clientOverride = null) => {
  const client = requireSupabaseClient(clientOverride);
  const { error } = await client.auth.resetPasswordForEmail(email.trim().toLowerCase(), {
    redirectTo: buildAuthCallbackUrl({ flow: 'recovery', next: '/reset-password' }),
  });
  if (error) throw error;
};

export const updateAccountPassword = async (newPassword, clientOverride = null) => {
  const client = requireSupabaseClient(clientOverride);
  const { data, error } = await client.auth.updateUser({
    password: newPassword,
  });
  if (error) throw error;
  return data;
};

export const resendEmailVerification = async (email, clientOverride = null) => {
  const client = requireSupabaseClient(clientOverride);
  const { error } = await client.auth.resend({
    type: 'signup',
    email: email.trim().toLowerCase(),
    options: {
      emailRedirectTo: buildAuthCallbackUrl({ flow: 'signup' }),
    },
  });
  if (error) throw error;
};

/**
 * Explicitly redeems a Supabase email callback URL (`?code=...`,
 * `?token_hash=...&type=...`, or `#access_token=...&refresh_token=...`).
 *
 * Security & reliability invariants:
 * - Deduplicates concurrent/StrictMode invocations for the same callback payload
 * - Fails closed when no verification credentials are present (NEVER treats an
 *   unrelated existing session as proof that a new email link succeeded)
 * - Returns `{ session, user, isRecovery, nextParam }` only on genuine redemption
 */
export const redeemAuthCallback = ({ search = '', hash = '' }, clientOverride = null) => {
  const cacheKey = `${search}|${hash}`;
  if (inFlightCallbackRedemptions.has(cacheKey)) {
    return inFlightCallbackRedemptions.get(cacheKey);
  }

  const redemptionPromise = (async () => {
    const client = requireSupabaseClient(clientOverride);
    const searchParams = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
    const hashParams = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);

    const urlError = searchParams.get('error') || hashParams.get('error');
    const urlErrorCode = searchParams.get('error_code') || hashParams.get('error_code');
    const queryType = searchParams.get('type') || '';
    const hashType = hashParams.get('type') || '';
    const effectiveType = hashType || queryType;
    const nextParam = searchParams.get('next');

    const isRecovery = effectiveType === 'recovery' || nextParam === '/reset-password';

    if (urlError || urlErrorCode) {
      const err = new Error('Verification link returned an authentication error');
      err.code = urlErrorCode || urlError || 'callback_error';
      err.isRecovery = isRecovery;
      throw err;
    }

    const code = searchParams.get('code');
    const tokenHash = searchParams.get('token_hash');
    const accessToken = hashParams.get('access_token');
    const refreshToken = hashParams.get('refresh_token');

    let verifiedSession = null;
    let verifiedUser = null;

    if (code) {
      const { data, error } = await client.auth.exchangeCodeForSession(code);
      if (error || !data?.session?.user) {
        const err = error || new Error('Authorization code exchange did not establish a session');
        err.isRecovery = isRecovery;
        throw err;
      }
      verifiedSession = data.session;
      verifiedUser = data.session.user;
    } else if (tokenHash && ALLOWED_OTP_TYPES.has(effectiveType)) {
      const { data, error } = await client.auth.verifyOtp({
        token_hash: tokenHash,
        type: effectiveType,
      });
      if (error || !data?.user) {
        const err = error || new Error('OTP token verification failed');
        err.isRecovery = isRecovery;
        throw err;
      }
      verifiedSession = data.session || null;
      verifiedUser = data.user;
    } else if (accessToken && refreshToken) {
      const { data, error } = await client.auth.setSession({
        access_token: accessToken,
        refresh_token: refreshToken,
      });
      if (error || !data?.session?.user) {
        const err = error || new Error('Session token redemption failed');
        err.isRecovery = isRecovery;
        throw err;
      }
      verifiedSession = data.session;
      verifiedUser = data.session.user;
    } else {
      const err = new Error('Missing verification credentials in callback URL');
      err.code = 'missing_callback_credentials';
      err.isRecovery = isRecovery;
      throw err;
    }

    return {
      session: verifiedSession,
      user: verifiedUser,
      isRecovery,
      nextParam,
    };
  })();

  inFlightCallbackRedemptions.set(cacheKey, redemptionPromise);

  // Retain briefly to coalesce StrictMode double-mounts, then evict so
  // subsequent retries with a new link are unaffected. Uses .then(fn, fn)
  // rather than .finally() so rejected redemptions never spawn an unhandled derived promise.
  const scheduleEvict = () => {
    setTimeout(() => {
      if (inFlightCallbackRedemptions.get(cacheKey) === redemptionPromise) {
        inFlightCallbackRedemptions.delete(cacheKey);
      }
    }, 2000);
  };
  redemptionPromise.then(scheduleEvict, scheduleEvict);

  return redemptionPromise;
};

/**
 * Fetches authoritative SmartServe profile & membership status from Express
 * GET /api/me (backed by requireAuth + per-request RLS Supabase client).
 */
export const fetchAccountIdentity = async (signal) => {
  const response = await apiClient.get('/me', { signal });
  return response.data?.data || null;
};
