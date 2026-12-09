import { AppError } from '../utils/AppError.js';
import { asyncHandler } from '../utils/asyncHandler.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const RESTAURANT_ROLES = Object.freeze(['owner', 'manager', 'kitchen', 'waiter']);

/**
 * Validates the requested restaurant (X-Restaurant-Id), verifies an active
 * membership in public.restaurant_members under RLS via req.supabase, enforces
 * active-restaurant operational status unless allowInactiveRestaurant is true
 * (e.g., owner recovery / reactivation endpoints), and optionally enforces an
 * allowed role subset.
 *
 * Must run AFTER requireAuth and requireActiveProfile.
 */
export const requireRestaurantRole = (
  allowedRoles = null,
  { allowInactiveRestaurant = false } = {}
) => {
  const normalizedAllowedRoles = Array.isArray(allowedRoles) ? allowedRoles : null;

  if (normalizedAllowedRoles) {
    const invalidRole = normalizedAllowedRoles.find((role) => !RESTAURANT_ROLES.includes(role));
    if (invalidRole) {
      throw new Error(`Invalid restaurant role configured in middleware: "${invalidRole}"`);
    }
  }

  return asyncHandler(async (req, _res, next) => {
    if (!req.authUser?.id || !req.profile?.is_active || !req.supabase) {
      return next(
        new AppError(
          'Authenticated user with an active profile is required',
          401,
          'AUTH_REQUIRED'
        )
      );
    }

    const restaurantId = req.get('X-Restaurant-Id')?.trim() || '';
    if (!UUID_REGEX.test(restaurantId)) {
      return next(
        new AppError(
          'A valid X-Restaurant-Id UUID header is required',
          400,
          'INVALID_RESTAURANT_ID'
        )
      );
    }

    const { data: membership, error } = await req.supabase
      .from('restaurant_members')
      .select('id, restaurant_id, user_id, role, is_active')
      .eq('restaurant_id', restaurantId)
      .eq('user_id', req.authUser.id)
      .eq('is_active', true)
      .maybeSingle();

    if (error) {
      return next(error);
    }

    if (!membership) {
      return next(
        new AppError(
          'You do not have an active membership for the requested restaurant',
          403,
          'RESTAURANT_ACCESS_DENIED'
        )
      );
    }

    if (
      normalizedAllowedRoles &&
      normalizedAllowedRoles.length > 0 &&
      !normalizedAllowedRoles.includes(membership.role)
    ) {
      return next(
        new AppError(
          'Insufficient restaurant role for this operation',
          403,
          'INSUFFICIENT_ROLE'
        )
      );
    }

    if (!allowInactiveRestaurant) {
      const { data: restaurant, error: restaurantError } = await req.supabase
        .from('restaurants')
        .select('id, is_active')
        .eq('id', restaurantId)
        .maybeSingle();

      if (restaurantError) {
        return next(restaurantError);
      }

      if (!restaurant || restaurant.is_active !== true) {
        return next(
          new AppError(
            'The requested restaurant is currently inactive',
            403,
            'RESTAURANT_INACTIVE'
          )
        );
      }

      req.restaurant = restaurant;
    }

    req.restaurantId = restaurantId;
    req.membership = membership;

    return next();
  });
};
