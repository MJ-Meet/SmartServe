import { asyncHandler } from '../utils/asyncHandler.js';
import { sendSuccess } from '../utils/apiResponse.js';
import { getAuthenticatedIdentity } from '../services/me.service.js';

export const getMe = asyncHandler(async (req, res) => {
  const identity = await getAuthenticatedIdentity({
    authUser: req.authUser,
    supabase: req.supabase,
  });

  return sendSuccess(res, {
    statusCode: 200,
    message: 'Authenticated account identity resolved',
    data: identity,
  });
});
