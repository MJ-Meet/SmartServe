import axios from 'axios';
import { getAccessToken } from './supabaseClient';
import { extractSessionBinding } from '../utils/authValidation';

const configuredBaseURL = import.meta.env.VITE_API_BASE_URL || '/api';

let activeRestaurantIdProvider = () => null;
let authIdentityProvider = () => null;
let accessTokenProvider = getAccessToken;

/**
 * Registers a synchronous getter supplying the latest selected restaurant ID.
 * Kept strictly acyclic (AppContext -> apiClient -> supabaseClient).
 */
export const registerRestaurantIdProvider = (getter) => {
  const registeredGetter = typeof getter === 'function' ? getter : () => null;
  activeRestaurantIdProvider = registeredGetter;

  return () => {
    if (activeRestaurantIdProvider === registeredGetter) {
      activeRestaurantIdProvider = () => null;
    }
  };
};

/**
 * Registers a synchronous getter supplying the active authenticated identity
 * (`{ userId, sessionId } | null`) so requests initiated under User A can NEVER
 * acquire User B's token across an async getAccessToken() boundary.
 */
export const registerAuthIdentityProvider = (getter) => {
  const registeredGetter = typeof getter === 'function' ? getter : () => null;
  authIdentityProvider = registeredGetter;

  return () => {
    if (authIdentityProvider === registeredGetter) {
      authIdentityProvider = () => null;
    }
  };
};

/**
 * Test-only hook allowing deterministic deferred-promise token retrieval tests.
 */
export const setAccessTokenProviderForTests = (provider) => {
  accessTokenProvider = typeof provider === 'function' ? provider : getAccessToken;
};

const ABSOLUTE_OR_PROTOCOL_RELATIVE_URL = /^(?:[a-z][a-z\d+\-.]*:|\/\/|\\\\)/i;
const ACCOUNT_LEVEL_PATH_REGEX = /^\/?(?:api\/)?(?:health|me|restaurants\/onboard)(?:\/|$|\?)/i;

const getFallbackOrigin = () =>
  typeof globalThis !== 'undefined' &&
  globalThis.location?.origin &&
  globalThis.location.origin !== 'null'
    ? globalThis.location.origin
    : 'http://localhost';

const resolveOrigin = (value) => {
  if (!value || typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith('\\\\')) {
    return null;
  }
  try {
    const parsed = new URL(trimmed, getFallbackOrigin());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
};

const TRUSTED_API_ORIGIN = resolveOrigin(configuredBaseURL);

/**
 * Validates that the effective target URL (accounting for BOTH `requestUrl` AND
 * any caller-supplied `callerBaseURL`) resolves strictly to SmartServe's
 * configured API origin (`TRUSTED_API_ORIGIN`).
 *
 * Prevents caller-supplied `config.baseURL` overrides, protocol-relative URLs,
 * backslash tricks, or unusual schemes from leaking credentials to untrusted origins.
 */
export const isTrustedApiTarget = (
  requestUrl,
  callerBaseURL = configuredBaseURL,
  trustedBaseURL = configuredBaseURL
) => {
  const trustedOrigin = resolveOrigin(trustedBaseURL) || TRUSTED_API_ORIGIN;
  if (!trustedOrigin) {
    return false;
  }

  const effectiveBase =
    typeof callerBaseURL === 'string' && callerBaseURL.trim()
      ? callerBaseURL.trim()
      : trustedBaseURL;

  const baseOrigin = resolveOrigin(effectiveBase);
  if (!baseOrigin || baseOrigin !== trustedOrigin) {
    return false;
  }

  if (!requestUrl) {
    return true;
  }

  const trimmedUrl = String(requestUrl).trim();
  if (trimmedUrl.startsWith('\\\\')) {
    return false;
  }

  if (!ABSOLUTE_OR_PROTOCOL_RELATIVE_URL.test(trimmedUrl)) {
    return true;
  }

  const targetOrigin = resolveOrigin(trimmedUrl);
  return Boolean(targetOrigin && targetOrigin === trustedOrigin);
};

const isAccountLevelRequest = (config) => {
  if (config?.accountScoped === true) return true;
  if (config?.tenantScoped === true) return false;
  const rawUrl = String(config?.url || '').trim();
  if (!rawUrl) return false;
  try {
    const pathname = ABSOLUTE_OR_PROTOCOL_RELATIVE_URL.test(rawUrl)
      ? new URL(rawUrl, getFallbackOrigin()).pathname
      : rawUrl;
    return ACCOUNT_LEVEL_PATH_REGEX.test(pathname);
  } catch {
    return false;
  }
};

const deleteHeaderCaseInsensitive = (headers, targetLowerName) => {
  if (!headers || typeof headers !== 'object') return;
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === targetLowerName) {
      delete headers[key];
    }
  }
  if (typeof headers.delete === 'function') {
    headers.delete(targetLowerName);
  }
};

const getHeaderCaseInsensitive = (headers, targetLowerName) => {
  if (!headers || typeof headers !== 'object') return undefined;
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === targetLowerName) {
      return headers[key];
    }
  }
  return undefined;
};

const createCanceledRequestError = (message, code = 'ERR_CANCELED') => {
  const err = new Error(message);
  err.name = 'CanceledError';
  err.code = code;
  err.isCanceled = true;
  return err;
};

export const apiClient = axios.create({
  baseURL: configuredBaseURL,
  timeout: 10000,
  headers: {
    'Content-Type': 'application/json',
  },
});

// Capture initiating authenticated identity and active restaurant ID
// SYNCHRONOUSLY at call time (before Axios schedules its microtask interceptor
// chain), so a workspace or account switch in the very next synchronous line
// can NEVER retarget an already-initiated request.
const stampSyncContext = (config) => {
  const next = { ...(config || {}) };
  if (next._initiatingIdentity === undefined) {
    next._initiatingIdentity = authIdentityProvider();
  }
  if (next._capturedRestaurantId === undefined && !isAccountLevelRequest(next)) {
    const activeId = activeRestaurantIdProvider();
    next._capturedRestaurantId =
      typeof activeId === 'string' && activeId.trim() ? activeId.trim() : null;
  }
  return next;
};

const originalRequest = apiClient.request.bind(apiClient);
apiClient.request = (configOrUrl, maybeConfig) => {
  const config =
    typeof configOrUrl === 'string'
      ? stampSyncContext({ ...(maybeConfig || {}), url: configOrUrl })
      : stampSyncContext(configOrUrl);
  return originalRequest(config);
};

for (const method of ['get', 'delete', 'head', 'options']) {
  const orig = apiClient[method].bind(apiClient);
  apiClient[method] = (url, config) => orig(url, stampSyncContext({ ...(config || {}), url }));
}

for (const method of ['post', 'put', 'patch']) {
  const orig = apiClient[method].bind(apiClient);
  apiClient[method] = (url, data, config) =>
    orig(url, data, stampSyncContext({ ...(config || {}), url }));
}

apiClient.interceptors.request.use(async (config) => {
  const headers = config.headers || {};

  // 1. Strict configured-origin enforcement (caller-supplied baseURL CANNOT bypass)
  if (!isTrustedApiTarget(config.url, config.baseURL)) {
    deleteHeaderCaseInsensitive(headers, 'authorization');
    deleteHeaderCaseInsensitive(headers, 'x-restaurant-id');
    deleteHeaderCaseInsensitive(headers, 'idempotency-key');
    config.headers = headers;
    return config;
  }

  // 2. Use the synchronously captured initiating identity & intended tenant
  //    so a workspace switch or account change during async token retrieval can NEVER
  //    retarget this request to a different restaurant or attach a newer account's token.
  const initiatingIdentity =
    config._initiatingIdentity !== undefined
      ? config._initiatingIdentity
      : authIdentityProvider();
  const accountScoped = isAccountLevelRequest(config);

  const explicitTenantHeader = getHeaderCaseInsensitive(headers, 'x-restaurant-id');
  const explicitRestaurantId =
    typeof config.restaurantId === 'string' && config.restaurantId.trim()
      ? config.restaurantId.trim()
      : typeof explicitTenantHeader === 'string' && explicitTenantHeader.trim()
        ? explicitTenantHeader.trim()
        : null;

  let capturedRestaurantId = null;
  if (accountScoped) {
    deleteHeaderCaseInsensitive(headers, 'x-restaurant-id');
  } else if (explicitRestaurantId) {
    capturedRestaurantId = explicitRestaurantId;
  } else if (explicitTenantHeader === undefined) {
    const fallbackActiveId =
      config._capturedRestaurantId !== undefined
        ? config._capturedRestaurantId
        : activeRestaurantIdProvider();
    capturedRestaurantId =
      typeof fallbackActiveId === 'string' && fallbackActiveId.trim()
        ? fallbackActiveId.trim()
        : null;
  }

  // Bind the captured tenant header synchronously before any await
  if (capturedRestaurantId) {
    deleteHeaderCaseInsensitive(headers, 'x-restaurant-id');
    headers['X-Restaurant-Id'] = capturedRestaurantId;
  } else {
    deleteHeaderCaseInsensitive(headers, 'x-restaurant-id');
  }

  // 3. Retrieve access token if not already explicitly provided
  const existingAuth = getHeaderCaseInsensitive(headers, 'authorization');
  if (!existingAuth) {
    const token = await accessTokenProvider();

    // Re-check abort signal after async wait
    if (config.signal?.aborted) {
      return Promise.reject(createCanceledRequestError('Request canceled before dispatch'));
    }

    // Re-check authenticated identity after async wait: NEVER attach a newer user's token!
    const currentIdentity = authIdentityProvider();
    if (initiatingIdentity?.userId) {
      const userChanged = !currentIdentity || currentIdentity.userId !== initiatingIdentity.userId;
      const sessionChanged = Boolean(
        initiatingIdentity.sessionId &&
          currentIdentity?.sessionId &&
          currentIdentity.sessionId !== initiatingIdentity.sessionId
      );
      if (userChanged || sessionChanged) {
        return Promise.reject(
          createCanceledRequestError(
            'Authentication identity changed before request dispatch',
            'AUTH_IDENTITY_CHANGED'
          )
        );
      }
    }

    if (token) {
      // Also verify JWT `sub` matches initiating userId when token is a standard JWT
      if (initiatingIdentity?.userId) {
        const tokenBinding = extractSessionBinding({
          user: { id: initiatingIdentity.userId },
          access_token: token,
        });
        // If token is a 3-part JWT with a mismatched sub, abort immediately
        const parts = String(token).split('.');
        if (parts.length === 3 && !tokenBinding) {
          try {
            const payload = JSON.parse(
              typeof atob === 'function'
                ? atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'))
                : Buffer.from(parts[1], 'base64url').toString('utf8')
            );
            if (payload?.sub && payload.sub !== initiatingIdentity.userId) {
              return Promise.reject(
                createCanceledRequestError(
                  'Access token subject mismatch after identity change',
                  'AUTH_IDENTITY_CHANGED'
                )
              );
            }
          } catch {
            // Non-JSON payload handled downstream by Express requireAuth
          }
        }
      }

      headers.Authorization = `Bearer ${token}`;
    }
  }

  config.headers = headers;
  return config;
});

apiClient.interceptors.response.use(
  (response) => response,
  (error) => {
    if (
      error?.isCanceled ||
      error?.name === 'CanceledError' ||
      error?.name === 'AbortError' ||
      error?.code === 'ERR_CANCELED' ||
      error?.code === 'AUTH_IDENTITY_CHANGED'
    ) {
      return Promise.reject(error);
    }

    const apiError = error.response?.data?.error || null;
    const serverMessage = apiError?.message || null;
    const normalizedError = new Error(
      serverMessage || error.message || 'Unable to reach SmartServe API'
    );
    normalizedError.status = error.response?.status || null;
    normalizedError.code = apiError?.code || error.code || 'NETWORK_ERROR';
    normalizedError.details = apiError?.details || null;
    normalizedError.serverMessage = serverMessage;

    const retryHeader = Number.parseInt(error.response?.headers?.['retry-after'] || '', 10);
    const retryFromDetails = apiError?.details?.retryAfterSeconds;
    normalizedError.retryAfterSeconds =
      (Number.isFinite(retryFromDetails) && retryFromDetails > 0 ? retryFromDetails : null) ||
      (Number.isFinite(retryHeader) && retryHeader > 0 ? retryHeader : null);

    return Promise.reject(normalizedError);
  }
);
