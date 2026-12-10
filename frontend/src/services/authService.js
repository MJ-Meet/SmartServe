import { apiClient } from './apiClient';
import { isSupabaseConfigured, supabase } from './supabaseClient';
import { buildAuthCallbackUrl, isDuplicateSignupError } from '../utils/authValidation';

// Reserved query parameter used by @supabase/auth-js v2.120+ to identify
// a specific PKCE verifier slot in storage.
const PKCE_FLOW_ID_PARAM = 'sb_flow_id';

// Module-level deduplication prevents React StrictMode double-effects or
// concurrent re-renders from redeeming a single-use PKCE code twice.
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

export const signInWithPassword = async ({ email, password }, clientOverride = null) => {
  const client = requireSupabaseClient(clientOverride);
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
 * Strictly PKCE-only callback redemption for `/auth/callback`.
 *
 * Security & reliability invariants:
 * - Accepts ONLY a single PKCE authorization `code` exchanged via `exchangeCodeForSession`
 * - Explicitly rejects unsupported implicit fragment tokens (`#access_token`/`#refresh_token`),
 *   unused `token_hash` OTP parameters, and conflicting/duplicate `code` parameters
 * - Determines `isRecovery` strictly from the SDK's PKCE verifier-bound
 *   `data.redirectType === 'recovery'` (NEVER from user-controlled `type` or `next` URL params!)
 * - Deduplicates concurrent / React StrictMode double-mount invocations
 * - Fails closed when `code` is missing (never treats an unrelated existing session as success)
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
    const nextParam = searchParams.get('next');

    // UI error-copy hint ONLY (never used to authorize or classify a verified recovery session)
    const errorRecoveryHint =
      searchParams.get('type') === 'recovery' ||
      hashParams.get('type') === 'recovery' ||
      nextParam === '/reset-password';

    if (urlError || urlErrorCode) {
      const err = new Error('Verification link returned an authentication error');
      err.code = urlErrorCode || urlError || 'callback_error';
      err.isRecovery = errorRecoveryHint;
      throw err;
    }

    // Reject unsupported implicit fragment token pairs and token_hash OTP params
    const hasImplicitTokens =
      hashParams.has('access_token') ||
      hashParams.has('refresh_token') ||
      searchParams.has('access_token') ||
      searchParams.has('refresh_token');
    const hasTokenHash = searchParams.has('token_hash') || hashParams.has('token_hash');

    if (hasImplicitTokens || hasTokenHash) {
      const err = new Error('Unsupported authentication callback flow; PKCE code is required');
      err.code = 'unsupported_callback_flow';
      err.isRecovery = errorRecoveryHint;
      throw err;
    }

    const codes = searchParams
      .getAll('code')
      .map((c) => c.trim())
      .filter(Boolean);

    if (codes.length === 0) {
      const err = new Error('Missing PKCE verification code in callback URL');
      err.code = 'missing_callback_credentials';
      err.isRecovery = errorRecoveryHint;
      throw err;
    }

    if (codes.length > 1) {
      const err = new Error('Conflicting PKCE verification codes in callback URL');
      err.code = 'conflicting_callback_credentials';
      err.isRecovery = errorRecoveryHint;
      throw err;
    }

    const code = codes[0];
    const flowId = searchParams.get(PKCE_FLOW_ID_PARAM)?.trim() || undefined;
    const exchangeOptions = flowId ? { flowId } : undefined;

    const { data, error } = exchangeOptions
      ? await client.auth.exchangeCodeForSession(code, exchangeOptions)
      : await client.auth.exchangeCodeForSession(code);

    if (error || !data?.session?.user) {
      const err = error || new Error('Authorization code exchange did not establish a session');
      err.isRecovery = errorRecoveryHint;
      throw err;
    }

    // Authoritative recovery classification strictly from the SDK's PKCE verifier metadata
    // (`resetPasswordForEmail()` binds `${codeVerifier}/recovery` -> `data.redirectType === 'recovery'`).
    // User-tampered `?type=recovery&next=/reset-password` on a signup link yields `redirectType === null`.
    const isRecovery = data.redirectType === 'recovery';

    return {
      session: data.session,
      user: data.session.user,
      redirectType: data.redirectType ?? null,
      isRecovery,
      nextParam,
    };
  })();

  inFlightCallbackRedemptions.set(cacheKey, redemptionPromise);

  // Retain briefly to coalesce StrictMode double-mounts, then evict cleanly.
  // Uses .then(fn, fn) instead of .finally() so rejected redemptions never create
  // an unhandled derived Promise rejection.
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
