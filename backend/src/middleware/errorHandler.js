import { env } from '../config/env.js';

/**
 * Explicit catalog for Migration 001 & 002 PostgreSQL P0001 (raise_exception) errors,
 * keyed by the deterministic machine-readable HINT emitted by triggers and RPCs.
 * Unrecognized P0001 exceptions fall back to a safe generic 400 response.
 */
const P0001_HINT_MAP = Object.freeze({
  LAST_ACTIVE_OWNER_REQUIRED: {
    statusCode: 409,
    code: 'LAST_ACTIVE_OWNER_REQUIRED',
    message: 'Every restaurant must retain at least one active owner',
  },
  ACTIVE_MEMBERSHIPS_EXIST: {
    statusCode: 409,
    code: 'ACTIVE_MEMBERSHIPS_EXIST',
    message: 'Offboard the user from all active restaurants before deactivating or deleting the profile',
  },
  TARGET_PROFILE_INACTIVE: {
    statusCode: 409,
    code: 'TARGET_PROFILE_INACTIVE',
    message: 'Cannot create or activate a membership for a deactivated user profile',
  },
  ACTIVE_OWNER_REQUIRED: {
    statusCode: 409,
    code: 'ACTIVE_OWNER_REQUIRED',
    message: 'Cannot reactivate a restaurant without at least one active owner',
  },
  RESTAURANT_NOT_FOUND: {
    statusCode: 404,
    code: 'RESTAURANT_NOT_FOUND',
    message: 'The requested restaurant was not found',
  },
  ACTIVE_MEMBERSHIP_NOT_FOUND: {
    statusCode: 404,
    code: 'ACTIVE_MEMBERSHIP_NOT_FOUND',
    message: 'No active membership was found for this restaurant',
  },
  LIFETIME_CREATION_QUOTA_EXCEEDED: {
    statusCode: 403,
    code: 'LIFETIME_CREATION_QUOTA_EXCEEDED',
    message: 'This account has reached the maximum number of restaurants that can be created.',
  },
  ROLLING_CREATION_QUOTA_EXCEEDED: {
    statusCode: 429,
    code: 'ROLLING_CREATION_QUOTA_EXCEEDED',
    message: 'You have reached the temporary restaurant creation limit. Please try again later.',
  },
  IDEMPOTENCY_KEY_CONFLICT: {
    statusCode: 409,
    code: 'IDEMPOTENCY_KEY_CONFLICT',
    message: 'This request identifier was already used with different onboarding details.',
  },
  ONBOARDING_RESTAURANT_DELETED: {
    statusCode: 410,
    code: 'ONBOARDING_RESTAURANT_DELETED',
    message: 'The restaurant created by this onboarding request no longer exists.',
  },
});

const FORBIDDEN_HINT_MAP = Object.freeze({
  UNCONFIRMED_EMAIL: {
    statusCode: 403,
    code: 'UNCONFIRMED_EMAIL',
    message: 'Please confirm your email address before creating a restaurant.',
  },
  ACCOUNT_SUSPENDED: {
    statusCode: 403,
    code: 'ACCOUNT_SUSPENDED',
    message: 'This account is suspended and cannot create a restaurant.',
  },
  PROFILE_DEACTIVATED: {
    statusCode: 403,
    code: 'PROFILE_DEACTIVATED',
    message: 'Your SmartServe profile is deactivated and cannot create a restaurant.',
  },
  ONBOARDING_REPLAY_UNAUTHORIZED: {
    statusCode: 403,
    code: 'ONBOARDING_REPLAY_UNAUTHORIZED',
    message: 'You no longer have active membership access to the restaurant from this request.',
  },
});

const parseRetryAfterSeconds = (rawDetail) => {
  if (typeof rawDetail !== 'string') return null;
  const match = rawDetail.match(/retry_after_seconds=(\d+)/i);
  if (!match) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
};

const isTransientNetworkError = (err) => {
  const code = typeof err?.code === 'string' ? err.code : '';
  if (
    code === 'ECONNREFUSED' ||
    code === 'ETIMEDOUT' ||
    code === 'ECONNRESET' ||
    code === 'ENOTFOUND' ||
    code === 'PGRST000' ||
    code === 'PGRST001' ||
    code === 'PGRST002'
  ) {
    return true;
  }
  const msg = String(err?.message || '').toLowerCase();
  return msg.includes('fetch failed') || msg.includes('networkerror') || msg.includes('socket hang up');
};

const mapPostgresError = (err) => {
  const code = typeof err.code === 'string' ? err.code : '';
  const hint = typeof err.hint === 'string' ? err.hint.trim() : '';
  const rawDetail =
    typeof err.details === 'string'
      ? err.details
      : typeof err.detail === 'string'
        ? err.detail
        : '';

  if (isTransientNetworkError(err)) {
    return {
      statusCode: 503,
      code: 'SERVICE_UNAVAILABLE',
      message: 'SmartServe is temporarily unable to reach the database. You may safely retry.',
      details: null,
    };
  }

  switch (code) {
    case '23505':
      if (hint === 'DUPLICATE_SLUG' || err.constraint === 'uq_restaurants_slug') {
        return {
          statusCode: 409,
          code: 'DUPLICATE_SLUG',
          message: 'This restaurant URL slug is already in use. Please choose another slug.',
          details: null,
        };
      }
      return {
        statusCode: 409,
        code: 'DUPLICATE_RESOURCE',
        message: 'A resource with the same unique identifier already exists',
        details: null,
      };
    case '23503':
      return {
        statusCode: 400,
        code: 'FOREIGN_KEY_VIOLATION',
        message: 'A referenced resource does not exist or cannot be linked',
        details: null,
      };
    case '23502':
    case '23514':
    case '22023':
      if (hint === 'INVALID_REQUEST_ID') {
        return {
          statusCode: 400,
          code: 'INVALID_REQUEST_ID',
          message: 'A valid UUID request identifier is required',
          details: null,
        };
      }
      return {
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: 'Request data failed database validation constraints',
        details: null,
      };
    case '22P02':
      return {
        statusCode: 400,
        code: 'INVALID_IDENTIFIER',
        message: 'An invalid identifier or parameter format was provided',
        details: null,
      };
    case '42501': {
      const forbiddenMapped = FORBIDDEN_HINT_MAP[hint];
      if (forbiddenMapped) {
        return {
          statusCode: forbiddenMapped.statusCode,
          code: forbiddenMapped.code,
          message: forbiddenMapped.message,
          details: null,
        };
      }
      return {
        statusCode: 403,
        code: 'FORBIDDEN',
        message: 'You do not have permission to perform this operation',
        details: null,
      };
    }
    case '40P01':
    case '40001':
      return {
        statusCode: 409,
        code: 'CONCURRENT_MODIFICATION',
        message: 'A concurrent update conflict occurred. Please retry the operation',
        details: null,
      };
    case 'PGRST116':
      return {
        statusCode: 404,
        code: 'RESOURCE_NOT_FOUND',
        message: 'The requested resource was not found',
        details: null,
      };
    case 'P0001': {
      const mapped = P0001_HINT_MAP[hint];
      if (mapped) {
        const retryAfterSeconds =
          hint === 'ROLLING_CREATION_QUOTA_EXCEEDED' ? parseRetryAfterSeconds(rawDetail) : null;
        return {
          statusCode: mapped.statusCode,
          code: mapped.code,
          message: mapped.message,
          details: retryAfterSeconds ? { retryAfterSeconds } : null,
        };
      }
      return {
        statusCode: 400,
        code: 'DATABASE_RULE_VIOLATION',
        message: 'The requested operation violated a database rule',
        details: null,
      };
    }
    default:
      return null;
  }
};

/**
 * Normalizes known Express, PostgreSQL, PostgREST, and Supabase Auth errors into
 * predictable, sanitized HTTP error payloads without leaking internals or secrets.
 */
const normalizeError = (err) => {
  if (err.type === 'entity.parse.failed') {
    return {
      statusCode: 400,
      code: 'INVALID_JSON',
      message: 'Malformed JSON in request body',
      details: null,
    };
  }

  if (err.isOperational) {
    return {
      statusCode: err.statusCode || 500,
      code: err.code || 'APPLICATION_ERROR',
      message: err.message,
      details: err.details || null,
    };
  }

  const pgMapped = mapPostgresError(err);
  if (pgMapped) {
    return pgMapped;
  }

  if (err.__isAuthError === true || err.name === 'AuthApiError') {
    const allowedAuthStatuses = [400, 401, 403, 429];
    const statusCode = allowedAuthStatuses.includes(err.status) ? err.status : 401;
    return {
      statusCode,
      code: 'AUTHENTICATION_FAILED',
      message: statusCode === 429 ? 'Too many authentication attempts' : 'Authentication failed',
      details: null,
    };
  }

  return {
    statusCode: 500,
    code: 'INTERNAL_SERVER_ERROR',
    message: 'An unexpected server error occurred',
    details: null,
  };
};

/**
 * Centralized Express error handling middleware.
 */
export const errorHandler = (err, req, res, _next) => {
  const normalized = normalizeError(err);

  if (normalized.statusCode >= 500) {
    console.error(`[ERROR] ${req.method} ${req.originalUrl}:`, err?.message || err);
  }

  if (
    Number.isInteger(normalized.details?.retryAfterSeconds) &&
    normalized.details.retryAfterSeconds > 0
  ) {
    res.set('Retry-After', String(normalized.details.retryAfterSeconds));
  }

  const response = {
    success: false,
    error: {
      code: normalized.code,
      message: normalized.message,
      ...(normalized.details ? { details: normalized.details } : {}),
    },
    ...(env.isDevelopment && err.stack ? { stack: err.stack } : {}),
  };

  return res.status(normalized.statusCode).json(response);
};
