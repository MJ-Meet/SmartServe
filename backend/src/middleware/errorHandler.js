import { env } from '../config/env.js';

/**
 * Normalizes known Mongoose / JSON errors into predictable HTTP error payloads.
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

  if (err.name === 'ValidationError') {
    const details = Object.values(err.errors || {}).map((item) => ({
      field: item.path,
      message: item.message,
    }));

    return {
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: 'Request validation failed',
      details,
    };
  }

  if (err.name === 'CastError') {
    return {
      statusCode: 400,
      code: 'INVALID_IDENTIFIER',
      message: `Invalid value provided for "${err.path}"`,
      details: null,
    };
  }

  if (err.code === 11000) {
    return {
      statusCode: 409,
      code: 'DUPLICATE_RESOURCE',
      message: 'A resource with the same unique identifier already exists',
      details: err.keyValue || null,
    };
  }

  return {
    statusCode: err.statusCode || 500,
    code: err.code || 'INTERNAL_SERVER_ERROR',
    message: err.isOperational ? err.message : 'An unexpected server error occurred',
    details: err.details || null,
  };
};

/**
 * Centralized Express error handling middleware.
 */
export const errorHandler = (err, req, res, _next) => {
  const normalized = normalizeError(err);

  if (normalized.statusCode >= 500) {
    console.error(`[ERROR] ${req.method} ${req.originalUrl}:`, err);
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
