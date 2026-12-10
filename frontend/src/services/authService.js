import { apiClient } from './apiClient';
import { isSupabaseConfigured, supabase } from './supabaseClient';
import { getTrustedAuthRedirectUrl } from '../utils/authValidation';

const requireSupabaseClient = () => {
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
 * Intentionally does NOT insert into public.profiles or public.restaurants;
 * profile & tenant creation happen exclusively via approved database RPCs
 * in Phase 2.2 (onboarding) or Phase 2.3 (staff invitation acceptance).
 */
export const signUpWithEmail = async ({ fullName, email, password }) => {
  const client = requireSupabaseClient();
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
      emailRedirectTo: getTrustedAuthRedirectUrl('/auth/callback'),
    },
  });

  if (error) throw error;

  // Supabase obfuscates duplicate emails when confirmation is enabled by returning
  // a user with an empty identities array instead of throwing an error.
  const isDuplicateObfuscated =
    Boolean(data?.user) && Array.isArray(data.user.identities) && data.user.identities.length === 0;

  return {
    user: data?.user || null,
    session: data?.session || null,
    needsEmailConfirmation: !data?.session,
    isDuplicateObfuscated,
  };
};

export const signOutSession = async () => {
  const client = requireSupabaseClient();
  const { error } = await client.auth.signOut();
  if (error) throw error;
};

export const requestPasswordResetEmail = async (email) => {
  const client = requireSupabaseClient();
  const { error } = await client.auth.resetPasswordForEmail(email.trim().toLowerCase(), {
    redirectTo: getTrustedAuthRedirectUrl('/auth/callback?type=recovery&next=/reset-password'),
  });
  if (error) throw error;
};

export const updateAccountPassword = async (newPassword) => {
  const client = requireSupabaseClient();
  const { data, error } = await client.auth.updateUser({
    password: newPassword,
  });
  if (error) throw error;
  return data;
};

export const resendEmailVerification = async (email) => {
  const client = requireSupabaseClient();
  const { error } = await client.auth.resend({
    type: 'signup',
    email: email.trim().toLowerCase(),
    options: {
      emailRedirectTo: getTrustedAuthRedirectUrl('/auth/callback'),
    },
  });
  if (error) throw error;
};

/**
 * Fetches authoritative SmartServe profile & membership status from Express
 * GET /api/me (backed by requireAuth + per-request RLS Supabase client).
 */
export const fetchAccountIdentity = async (signal) => {
  const response = await apiClient.get('/me', { signal });
  return response.data?.data || null;
};
