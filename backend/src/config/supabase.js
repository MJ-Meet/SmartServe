import { createClient } from '@supabase/supabase-js';
import { env } from './env.js';
import { AppError } from '../utils/AppError.js';

const HEALTH_TIMEOUT_MS = 5000;

/**
 * Stateless auth options required for every server-side Supabase client so
 * session state, refresh timers, and URL tokens can never leak across requests.
 */
const STATELESS_BACKEND_AUTH_OPTIONS = Object.freeze({
  persistSession: false,
  autoRefreshToken: false,
  detectSessionInUrl: false,
});

const normalizedSupabaseUrl = env.supabaseUrl.replace(/\/+$/, '');

export const isSupabaseConfigured = Boolean(normalizedSupabaseUrl && env.supabasePublishableKey);
export const isMediaPublisherConfigured = () =>
  Boolean(normalizedSupabaseUrl && (process.env.SUPABASE_SECRET_KEY?.trim() || env.supabaseSecretKey));

/**
 * Public stateless Supabase client using ONLY the publishable key.
 * Intended strictly for stateless JWT verification via supabasePublic.auth.getUser(token).
 * Never call signIn or setSession on this shared instance.
 */
export const supabasePublic = isSupabaseConfigured
  ? createClient(normalizedSupabaseUrl, env.supabasePublishableKey, {
      auth: STATELESS_BACKEND_AUTH_OPTIONS,
    })
  : null;

/**
 * Creates a fresh, per-request user-scoped Supabase client bound to the caller's
 * verified Bearer JWT using the publishable key so PostgreSQL RLS executes as
 * that exact authenticated user (auth.uid()).
 *
 * Never cache or share the returned client across HTTP requests or sockets.
 */
export const createUserScopedClient = (accessToken) => {
  if (!isSupabaseConfigured) {
    throw new AppError(
      'Supabase client is not configured on the server',
      503,
      'SUPABASE_NOT_CONFIGURED'
    );
  }

  if (!accessToken || typeof accessToken !== 'string') {
    throw new AppError('Authentication token is required', 401, 'AUTH_TOKEN_MISSING');
  }

  return createClient(normalizedSupabaseUrl, env.supabasePublishableKey, {
    auth: STATELESS_BACKEND_AUTH_OPTIONS,
    global: {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
  });
};

/**
 * Narrowly scoped server media publisher client using SUPABASE_SECRET_KEY.
 * Permitted ONLY inside menuMedia.service.js after Express authentication,
 * restaurant RBAC, and sharp image sanitization have succeeded.
 */
export const createMediaPublisherClient = () => {
  const secretKey = process.env.SUPABASE_SECRET_KEY?.trim() || env.supabaseSecretKey;
  if (!normalizedSupabaseUrl || !secretKey) {
    throw new AppError(
      'Media storage publisher is not configured on the server',
      503,
      'MEDIA_STORAGE_NOT_CONFIGURED'
    );
  }

  return createClient(normalizedSupabaseUrl, secretKey, {
    auth: STATELESS_BACKEND_AUTH_OPTIONS,
  });
};

/**
 * Narrowly scoped server guest-gateway client for unauthenticated QR dining
 * endpoints after Express rate limiting and opaque token validation.
 * Used exclusively to invoke the service_role-only public.guest_* RPCs.
 * Never use this client for authenticated staff routes (use req.supabase).
 */
export const createGuestGatewayClient = () => {
  const secretKey = process.env.SUPABASE_SECRET_KEY?.trim() || env.supabaseSecretKey;
  if (!normalizedSupabaseUrl || !secretKey) {
    throw new AppError(
      'Guest QR gateway is not configured on the server',
      503,
      'GUEST_GATEWAY_NOT_CONFIGURED'
    );
  }

  return createClient(normalizedSupabaseUrl, secretKey, {
    auth: STATELESS_BACKEND_AUTH_OPTIONS,
  });
};

/**
 * Checks Supabase API availability using ONLY the publishable key against the
 * public Auth health endpoint. Explicitly separates API reachability from
 * PostgreSQL schema readiness (schemaReady remains null because unprivileged
 * health probes do not inspect protected tables).
 */
export const checkSupabaseHealth = async () => {
  if (!isSupabaseConfigured) {
    return {
      provider: 'supabase-postgresql',
      configured: false,
      apiStatus: 'not_configured',
      httpStatus: null,
      schemaReady: null,
      schemaStatus: 'not_checked',
      latencyMs: null,
    };
  }

  const startTime = Date.now();
  const healthUrl = `${normalizedSupabaseUrl}/auth/v1/health`;

  try {
    const response = await fetch(healthUrl, {
      method: 'GET',
      headers: {
        apikey: env.supabasePublishableKey,
      },
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });

    const latencyMs = Date.now() - startTime;

    if (response.ok) {
      return {
        provider: 'supabase-postgresql',
        configured: true,
        apiStatus: 'reachable',
        httpStatus: response.status,
        schemaReady: null,
        schemaStatus: 'not_checked',
        latencyMs,
      };
    }

    if (response.status === 401 || response.status === 403) {
      return {
        provider: 'supabase-postgresql',
        configured: true,
        apiStatus: 'auth_rejected',
        httpStatus: response.status,
        schemaReady: null,
        schemaStatus: 'not_checked',
        latencyMs,
        reason: 'Supabase rejected SUPABASE_PUBLISHABLE_KEY',
      };
    }

    return {
      provider: 'supabase-postgresql',
      configured: true,
      apiStatus: 'degraded',
      httpStatus: response.status,
      schemaReady: null,
      schemaStatus: 'not_checked',
      latencyMs,
    };
  } catch (error) {
    const latencyMs = Date.now() - startTime;

    return {
      provider: 'supabase-postgresql',
      configured: true,
      apiStatus: 'unreachable',
      httpStatus: null,
      schemaReady: null,
      schemaStatus: 'not_checked',
      latencyMs,
      reason: env.isDevelopment
        ? error.message || 'Network request failed'
        : 'Unable to reach Supabase endpoint',
    };
  }
};

/**
 * Startup connectivity check. Fails fast in production if Supabase configuration
 * is missing, while allowing local development to boot gracefully without env vars.
 */
export const verifySupabaseAvailability = async () => {
  if (!isSupabaseConfigured) {
    const message =
      'SUPABASE_URL or SUPABASE_PUBLISHABLE_KEY is not configured. Running without an active Supabase connection.';
    if (env.isProduction) {
      throw new Error(message);
    }
    console.warn(`[Supabase] ${message}`);
    return false;
  }

  const health = await checkSupabaseHealth();

  if (health.apiStatus === 'reachable') {
    console.log(`[Supabase] API reachable (${health.latencyMs}ms; schema check: not_checked)`);
    return true;
  }

  const failureDetail = health.reason || `HTTP ${health.httpStatus ?? 'unknown'}`;
  console.error(`[Supabase] API health check status="${health.apiStatus}" (${failureDetail})`);

  if (env.isProduction && health.apiStatus === 'auth_rejected') {
    throw new Error('Supabase rejected configured publishable key');
  }

  return false;
};
