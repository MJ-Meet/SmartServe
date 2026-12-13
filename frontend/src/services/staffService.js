import { apiClient } from './apiClient';

/**
 * Staff administration & invitation API service.
 *
 * Tenant-scoped operations accept a workspace-bound `tenantClient` from
 * `AppContext.getTenantApiClient()` so workspace switching, session replacement,
 * or logout automatically cancels requests and discards stale responses/errors.
 *
 * Invitation acceptance is strictly account-scoped (omits X-Restaurant-Id) so
 * newly confirmed staff without an application profile can accept atomically.
 */
export const fetchTeamDirectory = async (tenantClient, { signal } = {}) => {
  const response = await tenantClient.get('/restaurants/team', { signal });
  return response.data?.data || { members: [], counts: { total: 0, active: 0, revoked: 0 } };
};

export const fetchInvitationsList = async (tenantClient, { signal } = {}) => {
  const response = await tenantClient.get('/restaurants/invitations', { signal });
  return response.data?.data || { invitations: [], counts: { total: 0, pending: 0 } };
};

export const createStaffInvitation = async (tenantClient, { email, role }, { signal } = {}) => {
  const response = await tenantClient.post(
    '/restaurants/invitations',
    {
      email: String(email || '').trim().toLowerCase(),
      role: String(role || '').trim().toLowerCase(),
    },
    { signal }
  );
  return response.data?.data;
};

export const revokeStaffInvitation = async (tenantClient, invitationId, { signal } = {}) => {
  const response = await tenantClient.post(
    `/restaurants/invitations/${encodeURIComponent(invitationId)}/revoke`,
    {},
    { signal }
  );
  return response.data?.data;
};

export const replaceStaffInvitation = async (tenantClient, invitationId, { signal } = {}) => {
  const response = await tenantClient.post(
    `/restaurants/invitations/${encodeURIComponent(invitationId)}/replace`,
    {},
    { signal }
  );
  return response.data?.data;
};

export const updateStaffMemberRole = async (
  tenantClient,
  membershipId,
  role,
  { signal } = {}
) => {
  const response = await tenantClient.patch(
    `/restaurants/team/${encodeURIComponent(membershipId)}/role`,
    { role },
    { signal }
  );
  return response.data?.data;
};

export const revokeStaffMember = async (tenantClient, membershipId, { signal } = {}) => {
  const response = await tenantClient.post(
    `/restaurants/team/${encodeURIComponent(membershipId)}/revoke`,
    {},
    { signal }
  );
  return response.data?.data;
};

export const acceptStaffInvitation = async (token, { signal, client = apiClient } = {}) => {
  const response = await client.post(
    '/invitations/accept',
    { token: String(token || '').trim() },
    {
      accountScoped: true,
      signal,
      timeout: 20000,
    }
  );
  return response.data?.data;
};
