import { createClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL?.trim() || '';
const supabasePublishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() || '';

export const isSupabaseConfigured = Boolean(supabaseUrl && supabasePublishableKey);

/**
 * Browser Supabase Auth client initialized strictly with the public publishable key.
 *
 * Uses PKCE with `detectSessionInUrl: false` so `/auth/callback` performs a single,
 * explicit, React-StrictMode-deduplicated token/code redemption with zero races
 * against automatic SDK URL parsing.
 *
 * Never place a Supabase secret key in frontend code or VITE_* environment variables.
 */
export const supabase = isSupabaseConfigured
  ? createClient(supabaseUrl, supabasePublishableKey, {
      auth: {
        flowType: 'pkce',
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
      },
    })
  : null;

/**
 * Returns the current Supabase access token if an authenticated session exists,
 * or null when unauthenticated or when Supabase is not yet configured.
 */
export const getAccessToken = async () => {
  if (!supabase) {
    return null;
  }

  try {
    const { data } = await supabase.auth.getSession();
    return data?.session?.access_token || null;
  } catch {
    return null;
  }
};
