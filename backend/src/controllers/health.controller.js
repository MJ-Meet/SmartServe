import { getHealthSnapshot } from '../services/health.service.js';
import { sendSuccess } from '../utils/apiResponse.js';
import { asyncHandler } from '../utils/asyncHandler.js';

/**
 * GET /api/health
 * Returns API availability, database connectivity state, and runtime metadata.
 */
export const getHealth = asyncHandler(async (_req, res) => {
  const health = await getHealthSnapshot();

  return sendSuccess(res, {
    statusCode: 200,
    message: 'SmartServe API is healthy',
    data: health,
  });
});
