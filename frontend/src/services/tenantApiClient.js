import { apiClient } from './apiClient';
import { isSupportedWorkspaceRole, isValidWorkspaceUuid } from '../utils/workspaceUtils';

export const createStaleTenantResponseError = () => {
  const err = new Error('Workspace changed while request was in flight');
  err.name = 'CanceledError';
  err.code = 'WORKSPACE_CHANGED';
  err.isCanceled = true;
  return err;
};

/**
 * Composes multiple AbortSignals (e.g. workspace-level + caller-level) so that
 * aborting EITHER source cancels the request, and returns a cleanup callback
 * that detaches all abort listeners once the request settles.
 *
 * NOTE: Client-side HTTP request cancellation prevents stale UI updates and
 * discards obsolete responses; it does NOT guarantee rollback of a server-side
 * database transaction that has already committed.
 */
export const createComposedAbortSignal = (...signals) => {
  const activeSignals = signals.filter(Boolean);
  if (activeSignals.length === 0) {
    return { signal: undefined, cleanup: () => {} };
  }
  if (activeSignals.length === 1) {
    return { signal: activeSignals[0], cleanup: () => {} };
  }

  const controller = new AbortController();
  const cleanups = [];
  const cleanup = () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      fn();
    }
  };

  for (const sig of activeSignals) {
    if (sig.aborted) {
      cleanup();
      controller.abort(sig.reason);
      return { signal: controller.signal, cleanup: () => {} };
    }
    const onAbort = () => {
      cleanup();
      controller.abort(sig.reason);
    };
    sig.addEventListener('abort', onAbort, { once: true });
    cleanups.push(() => sig.removeEventListener('abort', onAbort));
  }

  return { signal: controller.signal, cleanup };
};

/**
 * Validates that a `GET /api/restaurants/current` response is structurally complete
 * and matches the requested restaurant UUID, active flags, and supported role set.
 */
export const validateVerifiedWorkspacePayload = (data, expectedRestaurantId) => {
  const expectedLower = String(expectedRestaurantId || '').trim().toLowerCase();
  const restaurant = data?.restaurant;
  const membership = data?.membership;

  const returnedRestaurantId =
    typeof restaurant?.id === 'string' ? restaurant.id.trim().toLowerCase() : '';
  const returnedMembershipRestId =
    typeof membership?.restaurantId === 'string'
      ? membership.restaurantId.trim().toLowerCase()
      : '';

  if (
    !restaurant ||
    !membership ||
    !isValidWorkspaceUuid(returnedRestaurantId) ||
    returnedRestaurantId !== expectedLower ||
    !isValidWorkspaceUuid(returnedMembershipRestId) ||
    returnedMembershipRestId !== expectedLower ||
    typeof restaurant.name !== 'string' ||
    restaurant.name.trim().length === 0 ||
    !isSupportedWorkspaceRole(membership.role)
  ) {
    const err = new Error('Workspace verification returned an invalid or mismatched server response');
    err.status = 502;
    err.code = 'UPSTREAM_INVALID_RESPONSE';
    throw err;
  }

  if (restaurant.isActive !== true) {
    const err = new Error('This restaurant is currently inactive and unavailable for operational access.');
    err.status = 403;
    err.code = 'RESTAURANT_INACTIVE';
    throw err;
  }

  if (membership.isActive !== true) {
    const err = new Error('Your membership for this restaurant is no longer active.');
    err.status = 403;
    err.code = 'RESTAURANT_ACCESS_DENIED';
    throw err;
  }

  return data;
};

/**
 * Reusable tenant-scoped API abstraction for all restaurant-scoped modules
 * (workspace verification, team management, and future menu/tables/orders/kitchen/waiter).
 *
 * Guarantees:
 *  - Binds `X-Restaurant-Id` strictly to `restaurantId` at initiation (never silently retargeted)
 *  - Composes BOTH workspace-level AND caller-provided AbortSignals with listener cleanup
 *  - Rejects BOTH stale successful responses AND stale errors when workspace generation changes
 *  - Preserves legitimate errors for requests belonging to the current workspace
 */
export const createTenantApiClient = ({
  restaurantId,
  getWorkspaceGen = null,
  expectedWorkspaceGen = null,
  signal = undefined,
  client = apiClient,
} = {}) => {
  const boundRestaurantId = typeof restaurantId === 'string' ? restaurantId.trim() : '';
  if (!isValidWorkspaceUuid(boundRestaurantId)) {
    throw new Error('createTenantApiClient requires a valid restaurant UUID');
  }

  const isWorkspaceInvalidated = () => {
    if (signal?.aborted) return true;
    if (typeof getWorkspaceGen === 'function' && expectedWorkspaceGen !== null) {
      return getWorkspaceGen() !== expectedWorkspaceGen;
    }
    return false;
  };

  const request = async (config = {}) => {
    if (isWorkspaceInvalidated()) {
      throw createStaleTenantResponseError();
    }

    const { signal: combinedSignal, cleanup } = createComposedAbortSignal(signal, config.signal);

    try {
      const response = await client.request({
        ...config,
        tenantScoped: true,
        restaurantId: boundRestaurantId,
        signal: combinedSignal,
        headers: {
          ...(config.headers || {}),
          'X-Restaurant-Id': boundRestaurantId,
        },
      });

      if (isWorkspaceInvalidated()) {
        throw createStaleTenantResponseError();
      }

      if (config.signal?.aborted) {
        const cancelErr = new Error('Request canceled by caller');
        cancelErr.name = 'CanceledError';
        cancelErr.code = 'ERR_CANCELED';
        cancelErr.isCanceled = true;
        throw cancelErr;
      }

      return response;
    } catch (err) {
      // Discard stale rejected responses from a previous workspace so errors
      // from Restaurant A can NEVER mutate state or display alerts in Restaurant B.
      if (isWorkspaceInvalidated()) {
        throw createStaleTenantResponseError();
      }
      throw err;
    } finally {
      cleanup();
    }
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
  return validateVerifiedWorkspacePayload(response.data?.data, restaurantId);
};
