import {
  createUserScopedClient,
  isSupabaseConfigured,
  supabasePublic,
} from '../config/supabase.js';
import { AppError } from '../utils/AppError.js';
import { asyncHandler } from '../utils/asyncHandler.js';

const extractBearerToken = (authorizationHeader) => {
  if (!authorizationHeader || typeof authorizationHeader !== 'string') {
    return null;
  }

  const match = authorizationHeader.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim();
  return token || null;
};

/**
 * Authenticates the incoming request using a Supabase Bearer JWT.
 *
 * Intentionally does NOT require a public.profiles row so newly authenticated
 * users can invoke onboarding (POST /api/onboarding/restaurant -> onboard_restaurant_owner).
 * Ordinary protected routes must chain requireActiveProfile after requireAuth.
 */
export const requireAuth = asyncHandler(async (req, _res, next) => {
  if (!isSupabaseConfigured || !supabasePublic) {
    return next(
      new AppError(
        'Supabase authentication service is not configured',
        503,
        'SUPABASE_NOT_CONFIGURED'
      )
    );
  }

  const token = extractBearerToken(req.get('Authorization'));
  if (!token) {
    return next(
      new AppError('Missing or malformed Authorization Bearer token', 401, 'AUTH_TOKEN_MISSING')
    );
  }

  const { data, error } = await supabasePublic.auth.getUser(token);

  if (error || !data?.user) {
    return next(
      new AppError('Invalid or expired authentication token', 401, 'AUTH_TOKEN_INVALID')
    );
  }

  req.accessToken = token;
  req.authUser = data.user;
  req.supabase = createUserScopedClient(token);

  return next();
});
