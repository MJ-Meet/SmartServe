import { apiClient } from './apiClient';
import { formatRetryAfterDuration } from '../utils/onboardingValidation';

const DEFINITE_REJECTION_STATUSES = new Set([400, 401, 403, 404, 410, 422, 429]);

export const isRequestAbortedError = (error) =>
  Boolean(
    error &&
      (error.name === 'CanceledError' ||
        error.name === 'AbortError' ||
        error.code === 'ERR_CANCELED')
  );

/**
 * Classifies an onboarding API error into:
 *  - `definite_rejection`: server explicitly rejected a FRESH submission before
 *    commit (safe to edit input and submit with a new requestId if payload changes).
 *  - `uncertain`: network failure, timeout, 5xx, 409 CONCURRENT_MODIFICATION,
 *    or ANY temporary/auth/rate-limit/idempotency-conflict error encountered
 *    while retrying a previously unresolved (`wasUncertain`) request.
 */
export const normalizeOnboardingError = (error, { wasUncertain = false } = {}) => {
  const status = error?.response?.status ?? error?.status ?? null;
  const apiError = error?.response?.data?.error || null;
  const code = apiError?.code || error?.code || (status ? `HTTP_${status}` : 'NETWORK_ERROR');
  const retryAfterHeader = Number.parseInt(error?.response?.headers?.['retry-after'] || '', 10);
  const retryAfterSeconds =
    apiError?.details?.retryAfterSeconds ||
    error?.retryAfterSeconds ||
    error?.details?.retryAfterSeconds ||
    (Number.isFinite(retryAfterHeader) && retryAfterHeader > 0 ? retryAfterHeader : null);
  const fieldErrors = apiError?.details?.fields || error?.details?.fields || null;
  const serverMessage =
    apiError?.message || error?.serverMessage || (status ? error?.message : null);

  if (!status || status >= 500 || code === 'CONCURRENT_MODIFICATION' || code === 'SERVICE_UNAVAILABLE') {
    return {
      outcome: 'uncertain',
      status,
      code,
      retryAfterSeconds,
      fieldErrors: null,
      message:
        serverMessage ||
        'We could not confirm whether your restaurant was created due to a temporary connection issue. Retry safely using the same request or check its status to avoid duplicates.',
    };
  }

  // Idempotency conflict proves the request_id ALREADY committed with different details —
  // never treat it as proof that nothing was created!
  if (status === 409 && code === 'IDEMPOTENCY_KEY_CONFLICT') {
    return {
      outcome: 'uncertain',
      status,
      code,
      retryAfterSeconds: null,
      fieldErrors: null,
      message:
        'This request identifier was already used with different onboarding details. Check its status before starting a fresh submission so you do not create a duplicate restaurant.',
    };
  }

  // If a prior attempt was already uncertain, an auth expiry (401) or temporary
  // burst/rolling rate limit (429) during retry does NOT prove the earlier request failed!
  if (wasUncertain && (status === 401 || status === 429)) {
    const waitText = retryAfterSeconds
      ? ` Wait about ${formatRetryAfterDuration(retryAfterSeconds)} and check your request status or retry safely.`
      : ' Sign in or wait briefly, then check your request status or retry safely with the same request.';
    return {
      outcome: 'uncertain',
      status,
      code,
      retryAfterSeconds,
      fieldErrors: null,
      message:
        status === 401
          ? 'Your session could not be verified while retrying an unresolved submission. Your earlier request may still have succeeded — sign in again and check your account before starting fresh.'
          : `Temporary rate limit reached while retrying an unresolved submission.${waitText}`,
    };
  }

  if (status === 409 && code === 'DUPLICATE_SLUG') {
    return {
      outcome: 'definite_rejection',
      status,
      code,
      retryAfterSeconds: null,
      fieldErrors: {
        slug: 'This restaurant URL slug is already taken. Choose a different slug.',
      },
      message: 'This restaurant URL slug is already in use. Update the slug in Step 1 and try again.',
    };
  }

  if (code === 'ROLLING_CREATION_QUOTA_EXCEEDED' || code === 'ONBOARDING_RATE_LIMITED') {
    const waitText = retryAfterSeconds
      ? ` You can try again in about ${formatRetryAfterDuration(retryAfterSeconds)}.`
      : ' Please try again later.';
    return {
      outcome: 'definite_rejection',
      status,
      code,
      retryAfterSeconds,
      fieldErrors: null,
      message: `Temporary restaurant creation limit reached.${waitText}`,
    };
  }

  if (code === 'LIFETIME_CREATION_QUOTA_EXCEEDED') {
    return {
      outcome: 'definite_rejection',
      status,
      code,
      retryAfterSeconds: null,
      fieldErrors: null,
      message:
        serverMessage ||
        'This account has reached the maximum number of restaurant workspaces allowed.',
    };
  }

  if (DEFINITE_REJECTION_STATUSES.has(status)) {
    return {
      outcome: 'definite_rejection',
      status,
      code,
      retryAfterSeconds,
      fieldErrors,
      message: serverMessage || 'Unable to create your restaurant. Please review your details.',
    };
  }

  return {
    outcome: 'uncertain',
    status,
    code,
    retryAfterSeconds,
    fieldErrors: null,
    message:
      serverMessage ||
      'We could not confirm the onboarding result. Retry safely with the same request or check status.',
  };
};

/**
 * Submits an idempotent restaurant onboarding request to Express
 * POST /api/restaurants/onboard using the shared authenticated Axios client.
 */
export const submitRestaurantOnboarding = async (
  normalizedPayload,
  { requestId, signal, client = apiClient }
) => {
  const response = await client.post(
    '/restaurants/onboard',
    {
      ...normalizedPayload,
      requestId,
    },
    {
      headers: {
        'Idempotency-Key': requestId,
      },
      signal,
      timeout: 20000,
    }
  );

  const data = response.data?.data;
  if (!data || !data.restaurant?.id) {
    const err = new Error('Server returned an incomplete onboarding response');
    err.status = 502;
    err.code = 'UPSTREAM_INVALID_RESPONSE';
    throw err;
  }

  return data;
};

/**
 * Read-only authenticated request-status lookup for safely reconciling an
 * interrupted or uncertain onboarding submission (`GET /api/restaurants/onboard/:requestId/status`).
 */
export const fetchOnboardingRequestStatus = async (
  requestId,
  { signal, client = apiClient } = {}
) => {
  const response = await client.get(
    `/restaurants/onboard/${encodeURIComponent(requestId)}/status`,
    {
      signal,
      timeout: 15000,
    }
  );
  return response.data?.data || null;
};
