import { asyncHandler } from '../utils/asyncHandler.js';
import { sendSuccess } from '../utils/apiResponse.js';
import {
  getRestaurantDashboard,
  updateRestaurantSettings,
} from '../services/dashboard.service.js';

/**
 * GET /api/restaurants/dashboard
 * Owner & Manager ONLY (enforced by middleware + PostgreSQL RPC).
 */
export const getDashboardHandler = asyncHandler(async (req, res) => {
  const dashboard = await getRestaurantDashboard({
    supabase: req.supabase,
    restaurantId: req.restaurantId,
  });

  return sendSuccess(res, {
    statusCode: 200,
    message: 'Restaurant dashboard summary retrieved',
    data: dashboard,
  });
});

/**
 * PATCH /api/restaurants/settings
 * Owner ONLY (enforced by middleware + PostgreSQL RPC with settings_version concurrency).
 */
export const updateRestaurantSettingsHandler = asyncHandler(async (req, res) => {
  const updated = await updateRestaurantSettings({
    supabase: req.supabase,
    restaurantId: req.restaurantId,
    payload: req.body,
  });

  return sendSuccess(res, {
    statusCode: 200,
    message: 'Restaurant settings updated successfully',
    data: updated,
  });
});
