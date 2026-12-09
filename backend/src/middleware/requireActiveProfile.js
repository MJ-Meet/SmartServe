import { AppError } from '../utils/AppError.js';
import { asyncHandler } from '../utils/asyncHandler.js';

/**
 * Ensures the authenticated user has an existing, active row in public.profiles.
 * Must run AFTER requireAuth on all non-onboarding protected routes.
 * Uses req.supabase so PostgreSQL RLS is enforced as the authenticated caller.
 */
export const requireActiveProfile = asyncHandler(async (req, _res, next) => {
  if (!req.authUser?.id || !req.supabase) {
    return next(new AppError('Authentication is required', 401, 'AUTH_REQUIRED'));
  }

  const { data: profile, error } = await req.supabase
    .from('profiles')
    .select('id, full_name, phone, is_active, last_login_at')
    .eq('id', req.authUser.id)
    .maybeSingle();

  if (error) {
    return next(error);
  }

  if (!profile) {
    return next(
      new AppError(
        'User profile not found. Complete restaurant onboarding first.',
        403,
        'PROFILE_REQUIRED'
      )
    );
  }

  if (profile.is_active !== true) {
    return next(new AppError('User profile is deactivated', 403, 'PROFILE_DEACTIVATED'));
  }

  req.profile = profile;

  return next();
});
