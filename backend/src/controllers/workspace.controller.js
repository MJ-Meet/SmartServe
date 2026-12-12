import { asyncHandler } from '../utils/asyncHandler.js';
import { sendSuccess } from '../utils/apiResponse.js';
import { getCurrentRestaurantWorkspace } from '../services/workspace.service.js';

/**
 * GET /api/restaurants/current
 * Protected by requireAuth -> requireActiveProfile -> requireRestaurantRole.
 */
export const getCurrentWorkspaceHandler = asyncHandler(async (req, res) => {
  const workspace = await getCurrentRestaurantWorkspace({
    supabase: req.supabase,
    restaurantId: req.restaurantId,
    membership: req.membership,
  });

  return sendSuccess(res, {
    statusCode: 200,
    message: 'Current restaurant workspace verified',
    data: workspace,
  });
});
