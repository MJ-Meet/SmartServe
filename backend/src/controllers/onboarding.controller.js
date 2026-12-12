import { asyncHandler } from '../utils/asyncHandler.js';
import { sendSuccess } from '../utils/apiResponse.js';
import {
  validateOnboardingPayload,
  validateOnboardingRequestId,
} from '../validators/onboarding.validator.js';
import {
  getOnboardingRequestStatus,
  onboardRestaurant,
} from '../services/onboarding.service.js';

/**
 * POST /api/restaurants/onboard
 * Authenticates via requireAuth (without requireActiveProfile so first-time
 * owners can provision their profile, restaurant, and owner membership atomically).
 */
export const onboardRestaurantHandler = asyncHandler(async (req, res) => {
  const payload = validateOnboardingPayload(req.body, req.headers);

  const result = await onboardRestaurant({
    authUser: req.authUser,
    supabase: req.supabase,
    payload,
  });

  const statusCode = result.idempotentReplay ? 200 : 201;
  const message = result.idempotentReplay
    ? 'Existing restaurant onboarding request recovered'
    : 'Restaurant workspace created successfully';

  return sendSuccess(res, {
    statusCode,
    message,
    data: result,
  });
});

/**
 * GET /api/restaurants/onboard/:requestId/status
 * Authenticated read-only status reconciliation for an interrupted onboarding request.
 */
export const getOnboardingRequestStatusHandler = asyncHandler(async (req, res) => {
  const requestId = validateOnboardingRequestId(req.params.requestId);

  const result = await getOnboardingRequestStatus({
    authUser: req.authUser,
    supabase: req.supabase,
    requestId,
  });

  return sendSuccess(res, {
    statusCode: 200,
    message: 'Onboarding request status retrieved',
    data: result,
  });
});
