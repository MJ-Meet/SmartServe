import axios from 'axios';
import { getAccessToken } from './supabaseClient';
import { extractSessionBinding } from '../utils/authValidation';

const configuredBaseURL = import.meta.env.VITE_API_BASE_URL || '/api';

let activeRestaurantIdProvider = () => null;
let authIdentityProvider = () => null;
let hasAuthIdentityProvider = false;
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
 * (`{ userId, sessionId } | null`) so requests initiated under User A (Session S1)
 * can NEVER attach User B's or Session S2's token across an async getAccessToken() boundary,
 * and requests initiated while signed out can NEVER silently acquire a later user's token.
 */
export const registerAuthIdentityProvider = (getter) => {
  if (typeof getter !== 'function') {
    authIdentityProvider = () => null;
    hasAuthIdentityProvider = false;
    return () => {};
  }

  const registeredGetter = getter;
  authIdentityProvider = registeredGetter;
  hasAuthIdentityProvider = true;

  return () => {
    if (authIdentityProvider === registeredGetter) {
      authIdentityProvider = () => null;
      hasAuthIdentityProvider = false;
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
const ACCOUNT_LEVEL_PATH_REGEX =
  /^\/?(?:api\/)?(?:health|me|restaurants\/onboard|invitations\/accept)(?:\/|$|\?)/i;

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
  if (typeof headers.get === 'function') {
    const val = headers.get(targetLowerName);
    if (val !== undefined && val !== null) return val;
  }
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === targetLowerName) {
      return headers[key];
    }
  }
  return undefined;
};

const setHeaderCanonical = (headers, name, value) => {
  deleteHeaderCaseInsensitive(headers, name.toLowerCase());
  if (typeof headers.set === 'function') {
    headers.set(name, value);
  } else {
    headers[name] = value;
  }
};

const createCanceledRequestError = (message, code = 'ERR_CANCELED') => {
  const err = new Error(message);
  err.name = 'CanceledError';
  err.code = code;
  err.isCanceled = true;
  return err;
};

const normalizeIdentitySnapshot = (identity) => {
  if (!identity || typeof identity !== 'object') return null;
  const userId = typeof identity.userId === 'string' ? identity.userId.trim() : '';
  const sessionId = typeof identity.sessionId === 'string' ? identity.sessionId.trim() : '';
  if (!userId && !sessionId) return null;
  return { userId: userId || null, sessionId: sessionId || null };
};

const identitiesMatchExact = (a, b) =>
  Boolean(
    a &&
      b &&
      a.userId &&
      a.sessionId &&
      b.userId === a.userId &&
      b.sessionId === a.sessionId
  );

const parseBearerToken = (authHeaderValue) => {
  if (typeof authHeaderValue !== 'string') return null;
  const match = authHeaderValue.trim().match(/^Bearer\s+(.+)$/i);
  return match && match[1] ? match[1].trim() : null;
};

/**
 * Validates that `rawToken` carries a decoded JWT `sub` and `session_id`
 * matching `initiatingIdentity` and that the active authentication session
 * has not changed since request initiation.
 *
 * NOTE: Client-side JWT decoding is strictly a request-isolation check, NOT
 * cryptographic authentication. Express + Supabase Auth remain authoritative.
 */
const validateTokenAgainstIdentity = (rawToken, initiatingIdentity) => {
  if (!initiatingIdentity?.userId || !initiatingIdentity?.sessionId) {
    return createCanceledRequestError(
      'Authenticated request is missing a valid user/session binding',
      'AUTH_BINDING_MISSING'
    );
  }

  const currentIdentity = normalizeIdentitySnapshot(authIdentityProvider());
  if (!identitiesMatchExact(initiatingIdentity, currentIdentity)) {
    return createCanceledRequestError(
      'Authentication identity or session changed before request dispatch',
      'AUTH_IDENTITY_CHANGED'
    );
  }

  if (!rawToken || typeof rawToken !== 'string') {
    return createCanceledRequestError(
      'Missing access token for authenticated request',
      'AUTH_IDENTITY_CHANGED'
    );
  }

  const tokenBinding = extractSessionBinding({
    user: { id: initiatingIdentity.userId },
    access_token: rawToken,
  });

  if (!tokenBinding || tokenBinding.sessionId !== initiatingIdentity.sessionId) {
    return createCanceledRequestError(
      'Access token subject or session binding does not match initiating session',
      'AUTH_IDENTITY_CHANGED'
    );
  }

  return null;
};

const rawClient = axios.create({
  baseURL: configuredBaseURL,
  timeout: 10000,
  headers: {
    'Content-Type': 'application/json',
  },
});

/**
 * Captures initiating authenticated identity and active restaurant ID
 * SYNCHRONOUSLY at call time (before Axios schedules its microtask interceptor
 * chain), so a workspace switch, session replacement, or account change in the
 * very next tick can NEVER retarget an already-initiated request.
 *
 * Preserves the original captured identity and tenant across retries that reuse
 * a previously stamped Axios config object (`_syncContextCaptured === true`).
 */
const stampSyncContext = (config) => {
  if (config?._syncContextCaptured === true) {
    return config;
  }

  const next = { ...(config || {}), _syncContextCaptured: true };
  next._authProviderRegistered = hasAuthIdentityProvider;
  next._initiatingIdentity = hasAuthIdentityProvider
    ? normalizeIdentitySnapshot(authIdentityProvider())
    : undefined;

  if (!isAccountLevelRequest(next)) {
    const activeId = activeRestaurantIdProvider();
    next._capturedRestaurantId =
      typeof activeId === 'string' && activeId.trim() ? activeId.trim() : null;
  } else {
    next._capturedRestaurantId = null;
  }

  return next;
};

const originalRequest = rawClient.request.bind(rawClient);
rawClient.request = (configOrUrl, maybeConfig) => {
  const config =
    typeof configOrUrl === 'string'
      ? stampSyncContext({ ...(maybeConfig || {}), url: configOrUrl })
      : stampSyncContext(configOrUrl);
  return originalRequest(config);
};

for (const method of ['get', 'delete', 'head', 'options']) {
  const orig = rawClient[method].bind(rawClient);
  rawClient[method] = (url, config) =>
    orig(url, stampSyncContext({ ...(config || {}), url }));
}

for (const method of ['post', 'put', 'patch', 'postForm', 'putForm', 'patchForm']) {
  if (typeof rawClient[method] === 'function') {
    const orig = rawClient[method].bind(rawClient);
    rawClient[method] = (url, data, config) =>
      orig(url, data, stampSyncContext({ ...(config || {}), url }));
  }
}

// Proxy ensures direct callable invocation (`apiClient(config)` / `apiClient(url, config)`)
// also stamps synchronous initiation context before entering Axios's async pipeline.
export const apiClient = new Proxy(rawClient, {
  apply(target, _thisArg, argArray) {
    const [first, second] = argArray;
    const config =
      typeof first === 'string'
        ? stampSyncContext({ ...(second || {}), url: first })
        : stampSyncContext(first);
    return target.request(config);
  },
});

rawClient.interceptors.request.use(async (config) => {
  const headers = config.headers || {};

  // 1. Strict configured-origin enforcement (caller-supplied baseURL CANNOT bypass)
  if (!isTrustedApiTarget(config.url, config.baseURL)) {
    deleteHeaderCaseInsensitive(headers, 'authorization');
    deleteHeaderCaseInsensitive(headers, 'x-restaurant-id');
    deleteHeaderCaseInsensitive(headers, 'idempotency-key');
    config.headers = headers;
    return config;
  }

  // 2. Bind tenant header from initiation-time snapshot (account-level requests omit it)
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
      config._syncContextCaptured === true
        ? config._capturedRestaurantId
        : activeRestaurantIdProvider();
    capturedRestaurantId =
      typeof fallbackActiveId === 'string' && fallbackActiveId.trim()
        ? fallbackActiveId.trim()
        : null;
  }

  if (capturedRestaurantId) {
    setHeaderCanonical(headers, 'X-Restaurant-Id', capturedRestaurantId);
  } else {
    deleteHeaderCaseInsensitive(headers, 'x-restaurant-id');
  }

  // 3. Consistent identity & session-bound Authorization policy
  const authProviderActive =
    config._syncContextCaptured === true
      ? Boolean(config._authProviderRegistered)
      : hasAuthIdentityProvider;
  const initiatingIdentity =
    config._syncContextCaptured === true
      ? config._initiatingIdentity
      : hasAuthIdentityProvider
        ? normalizeIdentitySnapshot(authIdentityProvider())
        : undefined;

  const existingAuth = getHeaderCaseInsensitive(headers, 'authorization');

  if (authProviderActive) {
    // Case A: Request was initiated while SIGNED OUT (`initiatingIdentity === null`).
    // Never allow a subsequent sign-in or caller Authorization header to silently
    // turn a signed-out initiation into an authenticated request.
    if (initiatingIdentity === null) {
      if (existingAuth) {
        return Promise.reject(
          createCanceledRequestError(
            'Cannot attach explicit Authorization header to a request initiated while signed out',
            'AUTH_IDENTITY_CHANGED'
          )
        );
      }
      deleteHeaderCaseInsensitive(headers, 'authorization');
      config.headers = headers;
      return config;
    }

    // Case B: Request was initiated while AUTHENTICATED (`initiatingIdentity !== null`).
    // Validate missing/ambiguous binding upfront BEFORE any async token lookup.
    if (!initiatingIdentity?.userId || !initiatingIdentity?.sessionId) {
      return Promise.reject(
        createCanceledRequestError(
          'Authenticated request is missing a valid user/session binding',
          'AUTH_BINDING_MISSING'
        )
      );
    }

    if (existingAuth) {
      const explicitToken = parseBearerToken(existingAuth);
      const validationErr = validateTokenAgainstIdentity(explicitToken, initiatingIdentity);
      if (validationErr) {
        return Promise.reject(validationErr);
      }
      setHeaderCanonical(headers, 'Authorization', `Bearer ${explicitToken}`);
      config.headers = headers;
      return config;
    }

    const token = await accessTokenProvider();

    if (config.signal?.aborted) {
      return Promise.reject(createCanceledRequestError('Request canceled before dispatch'));
    }

    const validationErr = validateTokenAgainstIdentity(token, initiatingIdentity);
    if (validationErr) {
      return Promise.reject(validationErr);
    }

    setHeaderCanonical(headers, 'Authorization', `Bearer ${token}`);
    config.headers = headers;
    return config;
  }

  // Fallback when no AuthIdentityProvider is registered (isolated non-AuthProvider harnesses)
  if (!existingAuth) {
    const token = await accessTokenProvider();
    if (config.signal?.aborted) {
      return Promise.reject(createCanceledRequestError('Request canceled before dispatch'));
    }
    if (token) {
      setHeaderCanonical(headers, 'Authorization', `Bearer ${token}`);
    }
  }

  config.headers = headers;
  return config;
});

rawClient.interceptors.response.use(
  (response) => response,
  (error) => {
    if (
      error?.isCanceled ||
      error?.name === 'CanceledError' ||
      error?.name === 'AbortError' ||
      error?.code === 'ERR_CANCELED' ||
      error?.code === 'AUTH_IDENTITY_CHANGED' ||
      error?.code === 'AUTH_BINDING_MISSING'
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
