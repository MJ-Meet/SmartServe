import { asyncHandler } from '../utils/asyncHandler.js';
import {
  acceptRestaurantInvitation,
  createRestaurantInvitation,
  getRestaurantTeam,
  listRestaurantInvitations,
  replaceRestaurantInvitation,
  revokeRestaurantInvitation,
  revokeRestaurantMember,
  updateRestaurantMemberRole,
} from '../services/staff.service.js';

export const getTeamHandler = asyncHandler(async (req, res) => {
  const result = await getRestaurantTeam({
    supabase: req.supabase,
    restaurantId: req.restaurantId,
  });

  return res.status(200).json({
    success: true,
    data: {
      restaurantId: req.restaurantId,
      callerRole: req.restaurantRole,
      ...result,
    },
  });
});

export const listInvitationsHandler = asyncHandler(async (req, res) => {
  const result = await listRestaurantInvitations({
    supabase: req.supabase,
    restaurantId: req.restaurantId,
  });

  return res.status(200).json({
    success: true,
    data: {
      restaurantId: req.restaurantId,
      callerRole: req.restaurantRole,
      ...result,
    },
  });
});

export const createInvitationHandler = asyncHandler(async (req, res) => {
  const result = await createRestaurantInvitation({
    supabase: req.supabase,
    restaurantId: req.restaurantId,
    email: req.body?.email,
    role: req.body?.role,
  });

  return res.status(201).json({
    success: true,
    data: result,
  });
});

export const revokeInvitationHandler = asyncHandler(async (req, res) => {
  const result = await revokeRestaurantInvitation({
    supabase: req.supabase,
    restaurantId: req.restaurantId,
    invitationId: req.params.id,
  });

  return res.status(200).json({
    success: true,
    data: result,
  });
});

export const replaceInvitationHandler = asyncHandler(async (req, res) => {
  const result = await replaceRestaurantInvitation({
    supabase: req.supabase,
    restaurantId: req.restaurantId,
    invitationId: req.params.id,
  });

  return res.status(201).json({
    success: true,
    data: result,
  });
});

export const updateMemberRoleHandler = asyncHandler(async (req, res) => {
  const result = await updateRestaurantMemberRole({
    supabase: req.supabase,
    restaurantId: req.restaurantId,
    membershipId: req.params.membershipId,
    role: req.body?.role,
  });

  return res.status(200).json({
    success: true,
    data: result,
  });
});

export const revokeMemberHandler = asyncHandler(async (req, res) => {
  const result = await revokeRestaurantMember({
    supabase: req.supabase,
    restaurantId: req.restaurantId,
    membershipId: req.params.membershipId,
  });

  return res.status(200).json({
    success: true,
    data: result,
  });
});

export const acceptInvitationHandler = asyncHandler(async (req, res) => {
  const result = await acceptRestaurantInvitation({
    supabase: req.supabase,
    token: req.body?.token,
  });

  const statusCode = result?.idempotentReplay ? 200 : 201;
  return res.status(statusCode).json({
    success: true,
    data: result,
  });
});
