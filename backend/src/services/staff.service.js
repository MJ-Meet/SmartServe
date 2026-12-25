import { AppError } from '../utils/AppError.js';
import { evictRestaurantMemberSockets } from '../sockets/index.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ASSIGNABLE_STAFF_ROLES = new Set(['manager', 'kitchen', 'waiter']);
const TOKEN_CHARSET_REGEX = /^[A-Za-z0-9_-]{32,256}$/;

const assertUuid = (value, fieldName) => {
  const cleaned = typeof value === 'string' ? value.trim() : '';
  if (!UUID_REGEX.test(cleaned)) {
    throw new AppError(`A valid ${fieldName} UUID is required`, 400, 'VALIDATION_ERROR');
  }
  return cleaned;
};

export const getRestaurantTeam = async ({ supabase, restaurantId }) => {
  const { data, error } = await supabase.rpc('get_restaurant_team', {
    p_restaurant_id: restaurantId,
  });

  if (error) throw error;

  const members = (Array.isArray(data) ? data : []).map((row) => ({
    membershipId: row.membership_id,
    userId: row.user_id,
    fullName: row.full_name,
    role: row.role,
    isActive: Boolean(row.is_active),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));

  const activeCount = members.filter((m) => m.isActive).length;
  const revokedCount = members.length - activeCount;

  return {
    members,
    counts: {
      total: members.length,
      active: activeCount,
      revoked: revokedCount,
    },
  };
};

export const listRestaurantInvitations = async ({ supabase, restaurantId }) => {
  const { data, error } = await supabase.rpc('list_restaurant_invitations', {
    p_restaurant_id: restaurantId,
  });

  if (error) throw error;

  const invitations = (Array.isArray(data) ? data : []).map((row) => ({
    id: row.id,
    restaurantId: row.restaurant_id,
    recipientEmail: row.recipient_email,
    role: row.role,
    status: row.status,
    invitedBy: row.invited_by,
    inviterName: row.inviter_name || null,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    acceptedAt: row.accepted_at,
    revokedAt: row.revoked_at,
    replacedByInvitationId: row.replaced_by_invitation_id || null,
  }));

  const pendingCount = invitations.filter((i) => i.status === 'pending').length;

  return {
    invitations,
    counts: {
      total: invitations.length,
      pending: pendingCount,
    },
  };
};

export const createRestaurantInvitation = async ({ supabase, restaurantId, email, role }) => {
  const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  const cleanRole = typeof role === 'string' ? role.trim().toLowerCase() : '';

  const fields = {};
  if (!cleanEmail || cleanEmail.length > 254 || !EMAIL_REGEX.test(cleanEmail)) {
    fields.email = 'Enter a valid recipient email address.';
  }
  if (!ASSIGNABLE_STAFF_ROLES.has(cleanRole)) {
    fields.role = 'Role must be manager, kitchen, or waiter.';
  }
  if (Object.keys(fields).length > 0) {
    throw new AppError('Invalid invitation input', 400, 'VALIDATION_ERROR', { fields });
  }

  const { data, error } = await supabase.rpc('create_restaurant_invitation', {
    p_restaurant_id: restaurantId,
    p_recipient_email: cleanEmail,
    p_role: cleanRole,
  });

  if (error) throw error;
  return data;
};

export const revokeRestaurantInvitation = async ({ supabase, restaurantId, invitationId }) => {
  const cleanId = assertUuid(invitationId, 'invitationId');

  const { data, error } = await supabase.rpc('revoke_restaurant_invitation', {
    p_restaurant_id: restaurantId,
    p_invitation_id: cleanId,
  });

  if (error) throw error;
  return data;
};

export const replaceRestaurantInvitation = async ({ supabase, restaurantId, invitationId }) => {
  const cleanId = assertUuid(invitationId, 'invitationId');

  const { data, error } = await supabase.rpc('replace_restaurant_invitation', {
    p_restaurant_id: restaurantId,
    p_invitation_id: cleanId,
  });

  if (error) throw error;
  return data;
};

export const updateRestaurantMemberRole = async ({
  supabase,
  restaurantId,
  membershipId,
  role,
}) => {
  const cleanId = assertUuid(membershipId, 'membershipId');
  const cleanRole = typeof role === 'string' ? role.trim().toLowerCase() : '';

  if (!ASSIGNABLE_STAFF_ROLES.has(cleanRole)) {
    throw new AppError('Role must be manager, kitchen, or waiter', 400, 'VALIDATION_ERROR', {
      fields: { role: 'Role must be manager, kitchen, or waiter.' },
    });
  }

  const { data, error } = await supabase.rpc('update_restaurant_member_role', {
    p_restaurant_id: restaurantId,
    p_membership_id: cleanId,
    p_new_role: cleanRole,
  });

  if (error) throw error;
  const targetUserId = data?.userId || data?.user_id || data?.member?.userId || null;
  if (targetUserId) {
    evictRestaurantMemberSockets(restaurantId, targetUserId, 'MEMBER_ROLE_CHANGED');
  }
  return data;
};

export const revokeRestaurantMember = async ({ supabase, restaurantId, membershipId }) => {
  const cleanId = assertUuid(membershipId, 'membershipId');

  const { data, error } = await supabase.rpc('revoke_restaurant_member', {
    p_restaurant_id: restaurantId,
    p_membership_id: cleanId,
  });

  if (error) throw error;
  const targetUserId = data?.userId || data?.user_id || data?.member?.userId || null;
  if (targetUserId) {
    evictRestaurantMemberSockets(restaurantId, targetUserId, 'MEMBERSHIP_REVOKED');
  }
  return data;
};

export const acceptRestaurantInvitation = async ({ supabase, token }) => {
  const cleanToken = typeof token === 'string' ? token.trim() : '';
  if (!TOKEN_CHARSET_REGEX.test(cleanToken)) {
    throw new AppError(
      'This invitation link is invalid or malformed.',
      400,
      'INVITATION_INVALID'
    );
  }

  const { data, error } = await supabase.rpc('accept_restaurant_invitation', {
    p_token: cleanToken,
  });

  if (error) throw error;
  return data;
};
