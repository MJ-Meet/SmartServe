import { AppError } from '../utils/AppError.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export const REVIEW_STATUS_VALUES = Object.freeze(['pending', 'published', 'hidden', 'flagged']);
export const MODERATION_TARGET_STATUSES = Object.freeze(['published', 'hidden', 'flagged']);

// Strip ASCII control characters (preserving newlines/tabs in long text) to prevent control-char injection
const sanitizeText = (raw, { allowNewlines = false } = {}) => {
  if (raw === undefined || raw === null) return null;
  const cleaned = String(raw)
    .replace(allowNewlines ? /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g : /[\u0000-\u001F\u007F]/g, '')
    .trim();
  return cleaned || null;
};

export const assertReviewUuidParam = (value, label = 'Review ID') => {
  if (typeof value !== 'string' || !UUID_REGEX.test(value.trim())) {
    throw new AppError(`${label} must be a valid UUID.`, 400, 'INVALID_IDENTIFIER');
  }
  return value.trim();
};

const parseRating = (value, { required = false, label = 'Rating' } = {}) => {
  if (value === undefined || value === null || value === '') {
    if (required) {
      throw new AppError(`${label} is required and must be an integer between 1 and 5.`, 400, 'INVALID_REVIEW_RATING');
    }
    return null;
  }
  const num = Number(value);
  if (!Number.isInteger(num) || num < 1 || num > 5) {
    throw new AppError(`${label} must be an integer between 1 and 5.`, 400, 'INVALID_REVIEW_RATING');
  }
  return num;
};

/**
 * Validates that a restaurant's configured Google Review URL is strictly HTTPS,
 * contains no credentials or control characters, and is <= 500 chars.
 */
export const validateGoogleReviewUrl = (rawUrl) => {
  const cleaned = sanitizeText(rawUrl, { allowNewlines: false });
  if (!cleaned) return null;
  if (cleaned.length < 12 || cleaned.length > 500) {
    throw new AppError('Google review URL must be between 12 and 500 characters.', 400, 'INVALID_GOOGLE_REVIEW_URL');
  }
  let parsed;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new AppError('Google review URL must be a valid HTTPS URL.', 400, 'INVALID_GOOGLE_REVIEW_URL');
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !parsed.hostname.includes('.')) {
    throw new AppError(
      'Google review URL must use https:// and a valid public hostname.',
      400,
      'INVALID_GOOGLE_REVIEW_URL'
    );
  }
  return cleaned;
};

export const validateGuestSubmitReviewPayload = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError('Request body must be a JSON object.', 400, 'VALIDATION_ERROR');
  }

  const orderId = assertReviewUuidParam(body.orderId, 'Order ID');
  const idempotencyKey = assertReviewUuidParam(body.idempotencyKey, 'Idempotency key');
  const overallRating = parseRating(body.overallRating, { required: true, label: 'Overall rating' });
  const foodRating = parseRating(body.foodRating, { required: false, label: 'Food rating' });
  const serviceRating = parseRating(body.serviceRating, { required: false, label: 'Service rating' });
  const valueRating = parseRating(body.valueRating, { required: false, label: 'Value rating' });

  const reviewTitle = sanitizeText(body.reviewTitle, { allowNewlines: false });
  if (reviewTitle && reviewTitle.length > 120) {
    throw new AppError('Review title cannot exceed 120 characters.', 400, 'INVALID_REVIEW_TEXT');
  }

  const reviewText = sanitizeText(body.reviewText, { allowNewlines: true });
  if (reviewText && reviewText.length > 1000) {
    throw new AppError('Review feedback cannot exceed 1000 characters.', 400, 'INVALID_REVIEW_TEXT');
  }

  return {
    orderId,
    idempotencyKey,
    overallRating,
    foodRating,
    serviceRating,
    valueRating,
    reviewTitle,
    reviewText,
  };
};

export const validateModerateReviewPayload = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError('Request body must be a JSON object.', 400, 'VALIDATION_ERROR');
  }
  const expectedVersion = Number(body.expectedVersion);
  if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
    throw new AppError('Expected version must be a positive integer.', 400, 'INVALID_VERSION');
  }
  const newStatus = typeof body.newStatus === 'string' ? body.newStatus.trim().toLowerCase() : '';
  if (!MODERATION_TARGET_STATUSES.includes(newStatus)) {
    throw new AppError(
      'Moderation target status must be published, hidden, or flagged.',
      400,
      'INVALID_REVIEW_STATUS'
    );
  }
  const reason = sanitizeText(body.reason, { allowNewlines: false }) || '';
  if (reason.length < 2 || reason.length > 250) {
    throw new AppError(
      'A moderation reason (2-250 characters) is required.',
      400,
      'MODERATION_REASON_REQUIRED'
    );
  }
  return { expectedVersion, newStatus, reason };
};

export const validateReviewResponsePayload = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError('Request body must be a JSON object.', 400, 'VALIDATION_ERROR');
  }
  const responseText = sanitizeText(body.responseText, { allowNewlines: true }) || '';
  if (responseText.length < 2 || responseText.length > 1000) {
    throw new AppError(
      'Response text must be between 2 and 1000 characters.',
      400,
      'INVALID_REVIEW_TEXT'
    );
  }
  return { responseText };
};

export const validateReviewSettingsPayload = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError('Request body must be a JSON object.', 400, 'VALIDATION_ERROR');
  }
  const reviewsEnabled = body.reviewsEnabled !== undefined ? Boolean(body.reviewsEnabled) : true;
  const reviewAutoPublish = Boolean(body.reviewAutoPublish);
  const googleReviewUrl = validateGoogleReviewUrl(body.googleReviewUrl);
  const rawDims =
    body.dimensionsEnabled && typeof body.dimensionsEnabled === 'object'
      ? body.dimensionsEnabled
      : {};

  return {
    reviewsEnabled,
    googleReviewUrl,
    reviewAutoPublish,
    dimensionsEnabled: {
      food: rawDims.food !== undefined ? Boolean(rawDims.food) : true,
      service: rawDims.service !== undefined ? Boolean(rawDims.service) : true,
      value: rawDims.value !== undefined ? Boolean(rawDims.value) : true,
    },
  };
};

export const validateReviewFilterQuery = (query = {}) => {
  const startDate =
    typeof query.startDate === 'string' && ISO_DATE_REGEX.test(query.startDate.trim())
      ? query.startDate.trim()
      : null;
  const endDate =
    typeof query.endDate === 'string' && ISO_DATE_REGEX.test(query.endDate.trim())
      ? query.endDate.trim()
      : null;

  const rawStatus =
    typeof query.status === 'string' ? query.status.trim().toLowerCase() : 'all';
  const status =
    rawStatus === 'all' || REVIEW_STATUS_VALUES.includes(rawStatus) ? rawStatus : 'all';

  let rating = null;
  if (query.rating !== undefined && query.rating !== null && String(query.rating).trim() !== '') {
    const parsed = Number(query.rating);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 5) {
      rating = parsed;
    }
  }

  const search = sanitizeText(query.search, { allowNewlines: false });
  const limit = Math.min(Math.max(Number.parseInt(query.limit, 10) || 50, 1), 200);

  return { startDate, endDate, status, rating, search, limit };
};
