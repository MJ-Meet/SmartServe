import { apiClient } from './apiClient';
import { formatRetryAfterDuration } from '../utils/onboardingValidation';

const DEFINITE_REJECTION_STATUSES = new Set([400, 401, 403, 404, 410, 422, 429]);

/**
 * Classifies an onboarding API error into:
 *  - `definite_rejection`: server explicitly rejected the submission before commit
 *    (safe to edit input and submit with a new requestId if payload changes).
 *  - `uncertain`: network failure, timeout, 5xx, or 409 CONCURRENT_MODIFICATION
 *    where the outcome may be ambiguous (MUST retain requestId for safe retry).
 */
export const normalizeOnboardingError = (error) => {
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
  const serverMessage = apiError?.message || error?.serverMessage || (status ? error?.message : null);

  if (!status || status >= 500 || code === 'CONCURRENT_MODIFICATION' || code === 'SERVICE_UNAVAILABLE') {
    return {
      outcome: 'uncertain',
      status,
      code,
      retryAfterSeconds,
      fieldErrors: null,
      message:
        serverMessage ||
        'We could not confirm whether your restaurant was created due to a temporary connection issue. Retry safely using the same request to avoid duplicates.',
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

  if (status === 409 && code === 'IDEMPOTENCY_KEY_CONFLICT') {
    return {
      outcome: 'definite_rejection',
      status,
      code,
      retryAfterSeconds: null,
      fieldErrors: null,
      message:
        'This submission identifier was already used with different details. Review your form and submit again as a fresh request.',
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
      'We could not confirm the onboarding result. Retry safely with the same request.',
  };
};

/**
 * Submits an idempotent restaurant onboarding request to Express
 * POST /api/restaurants/onboard using the shared authenticated Axios client.
 */
export const submitRestaurantOnboarding = async (normalizedPayload, { requestId, client = apiClient }) => {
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
      timeout: 20000,
    }
  );

  const data = response.data?.data;
  if (!data || !data.restaurant?.id) {
    const err = new Error('Server returned an incomplete onboarding response');
    err.response = { status: 502, data: { error: { code: 'UPSTREAM_INVALID_RESPONSE' } } };
    throw err;
  }

  return data;
};
