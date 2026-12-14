/**
 * Phase 3 Owner/Manager Dashboard & Owner-Only Restaurant Settings API service.
 *
 * Every method requires a workspace-bound `tenantClient` from
 * `AppContext.getTenantApiClient()` so workspace switching, session replacement
 * (S1 -> S2), or logout cancels in-flight requests and discards stale responses/errors.
 */

export const fetchRestaurantDashboard = async (tenantClient, { signal } = {}) => {
  const response = await tenantClient.get('/restaurants/dashboard', { signal });
  return response.data?.data || null;
};

export const updateRestaurantSettings = async (tenantClient, payload, { signal } = {}) => {
  const response = await tenantClient.patch('/restaurants/settings', payload, { signal });
  return response.data?.data || null;
};
