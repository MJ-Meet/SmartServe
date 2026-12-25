import { AppError } from '../utils/AppError.js';

const MAX_BUCKETS = 5000;

/**
 * Lightweight, memory-bounded sliding-window rate limiter for public guest QR
 * endpoints so abusive scanners or spammers cannot flood PostgreSQL or staff screens.
 */
export const createSlidingWindowLimiter = ({
  windowMs,
  maxRequests,
  code = 'RATE_LIMIT_EXCEEDED',
  message = 'Too many requests. Please wait a moment and try again.',
  keyPrefix = 'guest',
}) => {
  const buckets = new Map();

  const prune = (now) => {
    if (buckets.size <= MAX_BUCKETS) return;
    for (const [k, entry] of buckets.entries()) {
      if (now - entry.windowStart >= windowMs) {
        buckets.delete(k);
      }
    }
  };

  const middleware = (req, res, next) => {
    const now = Date.now();
    prune(now);

    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const sessionHint =
      typeof req.headers['x-guest-session-token'] === 'string'
        ? req.headers['x-guest-session-token'].slice(0, 12)
        : '';
    const key = `${keyPrefix}:${ip}:${sessionHint}`;

    let entry = buckets.get(key);
    if (!entry || now - entry.windowStart >= windowMs) {
      entry = { count: 0, windowStart: now };
      buckets.set(key, entry);
    }

    entry.count += 1;

    if (entry.count > maxRequests) {
      const retryAfterSeconds = Math.max(1, Math.ceil((entry.windowStart + windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      return next(new AppError(message, 429, code, { retryAfterSeconds }));
    }

    return next();
  };

  middleware._reset = () => buckets.clear();
  return middleware;
};

export const qrSessionLimiter = createSlidingWindowLimiter({
  windowMs: 60_000,
  maxRequests: 30,
  keyPrefix: 'qr-session',
  message: 'Too many QR scan attempts. Please wait a moment.',
});

export const guestOrderLimiter = createSlidingWindowLimiter({
  windowMs: 60_000,
  maxRequests: 15,
  keyPrefix: 'guest-order',
  message: 'Too many order submissions. Please wait a moment.',
});

export const guestServiceRequestLimiter = createSlidingWindowLimiter({
  windowMs: 60_000,
  maxRequests: 12,
  keyPrefix: 'guest-service-req',
  message: 'Too many service requests. Our team has been notified.',
});

export const guestReadLimiter = createSlidingWindowLimiter({
  windowMs: 60_000,
  maxRequests: 90,
  keyPrefix: 'guest-read',
});

export const guestReviewLimiter = createSlidingWindowLimiter({
  windowMs: 60_000,
  maxRequests: 10,
  keyPrefix: 'guest-review',
  message: 'Too many review submissions. Please wait a moment and try again.',
});
