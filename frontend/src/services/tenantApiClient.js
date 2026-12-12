import { apiClient } from './apiClient';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const createStaleTenantResponseError = () => {
  const err = new Error('Workspace changed while request was in flight');
  err.name = 'CanceledError';
  err.code = 'WORKSPACE_CHANGED';
  err.isCanceled = true;
  return err;
};

/**
 * Reusable tenant-scoped API abstraction for all restaurant-scoped modules
 * (workspace verification, and future menu, tables, orders, kitchen, waiter, staff).
 *
 * Guarantees:
 *  - Binds `X-Restaurant-Id` strictly to `restaurantId` at initiation (never silently retargeted)
 *  - Cancels in-flight requests via AbortSignal when switching workspaces or logging out
 *  - Rejects stale responses if `getWorkspaceGen()` no longer matches `expectedWorkspaceGen`
 */
export const createTenantApiClient = ({
  restaurantId,
  getWorkspaceGen = null,
  expectedWorkspaceGen = null,
  signal = undefined,
  client = apiClient,
} = {}) => {
  const boundRestaurantId = typeof restaurantId === 'string' ? restaurantId.trim() : '';
  if (!UUID_REGEX.test(boundRestaurantId)) {
    throw new Error('createTenantApiClient requires a valid restaurant UUID');
  }

  const isStillCurrent = () => {
    if (signal?.aborted) return false;
    if (typeof getWorkspaceGen === 'function' && expectedWorkspaceGen !== null) {
      return getWorkspaceGen() === expectedWorkspaceGen;
    }
    return true;
  };

  const request = async (config) => {
    if (!isStillCurrent()) {
      throw createStaleTenantResponseError();
    }

    const response = await client.request({
      ...config,
      tenantScoped: true,
      restaurantId: boundRestaurantId,
      signal: config.signal || signal,
      headers: {
        ...(config.headers || {}),
        'X-Restaurant-Id': boundRestaurantId,
      },
    });

    if (!isStillCurrent()) {
      throw createStaleTenantResponseError();
    }

    return response;
  };

  return {
    restaurantId: boundRestaurantId,
    request,
    get: (url, config = {}) => request({ ...config, method: 'GET', url }),
    post: (url, data, config = {}) => request({ ...config, method: 'POST', url, data }),
    put: (url, data, config = {}) => request({ ...config, method: 'PUT', url, data }),
    patch: (url, data, config = {}) => request({ ...config, method: 'PATCH', url, data }),
    delete: (url, config = {}) => request({ ...config, method: 'DELETE', url }),
  };
};

/**
 * Verifies the caller's active membership and operational status for a specific
 * restaurant UUID via `GET /api/restaurants/current`.
 */
export const fetchCurrentRestaurantWorkspace = async ({
  restaurantId,
  getWorkspaceGen = null,
  expectedWorkspaceGen = null,
  signal = undefined,
  client = apiClient,
}) => {
  const tenantClient = createTenantApiClient({
    restaurantId,
    getWorkspaceGen,
    expectedWorkspaceGen,
    signal,
    client,
  });

  const response = await tenantClient.get('/restaurants/current');
  const data = response.data?.data;
  if (!data?.restaurant?.id || !data?.membership?.role) {
    const err = new Error('Workspace verification returned an incomplete server response');
    err.status = 502;
    err.code = 'UPSTREAM_INVALID_RESPONSE';
    throw err;
  }
  return data;
};
