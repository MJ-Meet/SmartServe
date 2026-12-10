import { AppError } from '../utils/AppError.js';

/**
 * Supplemental Express-layer sliding-window rate limiter for onboarding requests.
 *
 * IMPORTANT: This middleware is strictly a supplemental burst guard to reduce
 * unnecessary traffic to PostgreSQL. Authoritative lifetime and rolling 24-hour
 * creation quotas are enforced inside PostgreSQL Migration 002 so direct Supabase
 * Data API callers cannot bypass them.
 */
export const createOnboardingRateLimiter = ({
  windowMs = 15 * 60 * 1000,
  maxRequests = 20,
} = {}) => {
  const hitsByActor = new Map();

  const middleware = (req, _res, next) => {
    const actorKey = req.authUser?.id || req.ip || 'anonymous';
    const now = Date.now();
    const cutoff = now - windowMs;

    const existing = hitsByActor.get(actorKey) || [];
    const recent = existing.filter((ts) => ts > cutoff);

    if (recent.length >= maxRequests) {
      const oldest = recent[0];
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      return next(
        new AppError(
          'Too many onboarding requests. Please wait before trying again.',
          429,
          'ONBOARDING_RATE_LIMITED',
          { retryAfterSeconds }
        )
      );
    }

    recent.push(now);
    hitsByActor.set(actorKey, recent);

    // Opportunistic bounded map cleanup to avoid unbounded memory growth
    if (hitsByActor.size > 2000) {
      for (const [key, timestamps] of hitsByActor.entries()) {
        if (timestamps.length === 0 || timestamps[timestamps.length - 1] <= cutoff) {
          hitsByActor.delete(key);
        }
      }
    }

    return next();
  };

  middleware.reset = () => hitsByActor.clear();
  return middleware;
};

export const onboardingRateLimiter = createOnboardingRateLimiter();
