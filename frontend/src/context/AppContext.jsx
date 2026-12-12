import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useHealthCheck } from '../hooks/useHealthCheck';
import { registerRestaurantIdProvider } from '../services/apiClient';
import {
  createTenantApiClient,
  fetchCurrentRestaurantWorkspace,
} from '../services/tenantApiClient';
import { isSupabaseConfigured } from '../services/supabaseClient';
import {
  WORKSPACE_STATUS,
  clearWorkspacePreference,
  isValidWorkspaceUuid,
  writeWorkspacePreference,
} from '../utils/workspaceUtils';

const AppContext = createContext(null);

/**
 * Global application & verified multi-restaurant tenant context.
 *
 * Guarantees:
 *  - Authoritative role & membership are derived strictly from verified server
 *    responses (`GET /api/restaurants/current` + `GET /api/me`), NEVER from
 *    localStorage or URL params.
 *  - Synchronous `activeRestaurantIdRef` + `workspaceGenRef` + `AbortController`
 *    isolate every workspace switch so stale responses from Restaurant A can
 *    never overwrite Restaurant B's state.
 *  - Registered workspace Socket.IO cleanups execute immediately on workspace
 *    switch, revocation, or identity change.
 */
export function AppProvider({ children, fetchWorkspaceOverride = null }) {
  const healthState = useHealthCheck();
  const [activeRestaurant, setActiveRestaurantState] = useState(null);
  const [activeMembership, setActiveMembershipState] = useState(null);
  const [workspaceStatus, setWorkspaceStatus] = useState(WORKSPACE_STATUS.IDLE);
  const [workspaceError, setWorkspaceError] = useState(null);
  const [workspaceNotice, setWorkspaceNotice] = useState('');
  const [workspaceGen, setWorkspaceGen] = useState(0);

  const activeRestaurantIdRef = useRef(null);
  const activeRoleRef = useRef(null);
  const workspaceStatusRef = useRef(WORKSPACE_STATUS.IDLE);
  const workspaceGenRef = useRef(0);
  const workspaceAbortRef = useRef(null);
  const socketCleanupsRef = useRef(new Set());
  const fetchWorkspaceRef = useRef(fetchWorkspaceOverride || fetchCurrentRestaurantWorkspace);
  fetchWorkspaceRef.current = fetchWorkspaceOverride || fetchCurrentRestaurantWorkspace;

  activeRestaurantIdRef.current = activeRestaurant?.id || null;
  activeRoleRef.current = activeMembership?.role || null;
  workspaceStatusRef.current = workspaceStatus;

  const runWorkspaceSocketCleanups = useCallback(() => {
    for (const cleanup of socketCleanupsRef.current) {
      try {
        cleanup();
      } catch {
        // Ignore individual socket teardown errors
      }
    }
    socketCleanupsRef.current.clear();
  }, []);

  const registerWorkspaceSocketCleanup = useCallback((cleanupFn) => {
    if (typeof cleanupFn !== 'function') return () => {};
    socketCleanupsRef.current.add(cleanupFn);
    return () => {
      socketCleanupsRef.current.delete(cleanupFn);
    };
  }, []);

  const abortActiveWorkspaceRequests = useCallback(() => {
    if (workspaceAbortRef.current) {
      workspaceAbortRef.current.abort();
      workspaceAbortRef.current = null;
    }
  }, []);

  const clearWorkspace = useCallback(
    ({ notice = '', clearPreferenceForUserId = null } = {}) => {
      workspaceGenRef.current += 1;
      setWorkspaceGen(workspaceGenRef.current);
      abortActiveWorkspaceRequests();
      runWorkspaceSocketCleanups();
      activeRestaurantIdRef.current = null;
      setActiveRestaurantState(null);
      setActiveMembershipState(null);
      setWorkspaceStatus(WORKSPACE_STATUS.IDLE);
      setWorkspaceError(null);
      if (notice) {
        setWorkspaceNotice(notice);
      }
      if (clearPreferenceForUserId) {
        clearWorkspacePreference(clearPreferenceForUserId);
      }
    },
    [abortActiveWorkspaceRequests, runWorkspaceSocketCleanups]
  );

  // Backward-compatible setter preserved for existing consumers & tests
  const setActiveRestaurant = useCallback(
    (nextRestaurant) => {
      if (!nextRestaurant) {
        clearWorkspace();
        return;
      }
      activeRestaurantIdRef.current = nextRestaurant.id || null;
      setActiveRestaurantState(nextRestaurant);
    },
    [clearWorkspace]
  );

  const clearWorkspaceNotice = useCallback(() => {
    setWorkspaceNotice('');
  }, []);

  /**
   * Authoritatively verifies access to `restaurantId` via `GET /api/restaurants/current`.
   * Immediately purges previous restaurant content so Restaurant A's data is never
   * briefly displayed under Restaurant B's URL or name during switching.
   */
  const verifyAndSelectWorkspace = useCallback(
    async (restaurantId, { userId = null, silentRevalidate = false } = {}) => {
      const targetId = typeof restaurantId === 'string' ? restaurantId.trim() : '';
      if (!isValidWorkspaceUuid(targetId)) {
        workspaceGenRef.current += 1;
        setWorkspaceGen(workspaceGenRef.current);
        abortActiveWorkspaceRequests();
        runWorkspaceSocketCleanups();
        activeRestaurantIdRef.current = null;
        setActiveRestaurantState(null);
        setActiveMembershipState(null);
        setWorkspaceStatus(WORKSPACE_STATUS.UNAUTHORIZED);
        setWorkspaceError({
          code: 'INVALID_RESTAURANT_ID',
          message: 'The requested workspace URL contains an invalid restaurant identifier.',
        });
        return null;
      }

      const isSameActiveWorkspace =
        silentRevalidate &&
        activeRestaurantIdRef.current === targetId &&
        workspaceStatusRef.current === WORKSPACE_STATUS.VERIFIED;

      workspaceGenRef.current += 1;
      const reqGen = workspaceGenRef.current;
      setWorkspaceGen(reqGen);

      abortActiveWorkspaceRequests();
      if (!isSameActiveWorkspace) {
        runWorkspaceSocketCleanups();
        activeRestaurantIdRef.current = null;
        setActiveRestaurantState(null);
        setActiveMembershipState(null);
        setWorkspaceStatus(WORKSPACE_STATUS.LOADING);
        setWorkspaceError(null);
      }

      const controller = new AbortController();
      workspaceAbortRef.current = controller;

      try {
        const verified = await fetchWorkspaceRef.current({
          restaurantId: targetId,
          getWorkspaceGen: () => workspaceGenRef.current,
          expectedWorkspaceGen: reqGen,
          signal: controller.signal,
        });

        if (workspaceGenRef.current !== reqGen || controller.signal.aborted) {
          return null;
        }

        const previousRole =
          isSameActiveWorkspace && activeRoleRef.current ? activeRoleRef.current : null;

        activeRestaurantIdRef.current = verified.restaurant.id;
        activeRoleRef.current = verified.membership?.role || null;
        workspaceStatusRef.current = WORKSPACE_STATUS.VERIFIED;
        setActiveRestaurantState(verified.restaurant);
        setActiveMembershipState(verified.membership);
        setWorkspaceStatus(WORKSPACE_STATUS.VERIFIED);
        setWorkspaceError(null);
        if (previousRole && verified.membership?.role && previousRole !== verified.membership.role) {
          setWorkspaceNotice(
            `Your role in ${verified.restaurant.name} changed from ${previousRole} to ${verified.membership.role}. Workspace navigation has been updated.`
          );
        } else if (!isSameActiveWorkspace) {
          setWorkspaceNotice('');
        }

        if (userId) {
          writeWorkspacePreference(userId, verified.restaurant.id);
        }

        return verified;
      } catch (err) {
        if (
          workspaceGenRef.current !== reqGen ||
          controller.signal.aborted ||
          err?.isCanceled ||
          err?.name === 'CanceledError' ||
          err?.name === 'AbortError' ||
          err?.code === 'WORKSPACE_CHANGED' ||
          err?.code === 'AUTH_IDENTITY_CHANGED'
        ) {
          return null;
        }

        runWorkspaceSocketCleanups();
        activeRestaurantIdRef.current = null;
        setActiveRestaurantState(null);
        setActiveMembershipState(null);

        const code =
          err?.code || err?.response?.data?.error?.code || 'WORKSPACE_VERIFICATION_FAILED';
        const status = err?.status || err?.response?.status || null;
        const message = err?.response?.data?.error?.message || err?.message;
        if (code === 'RESTAURANT_INACTIVE') {
          if (userId) clearWorkspacePreference(userId);
          setWorkspaceStatus(WORKSPACE_STATUS.INACTIVE);
          setWorkspaceError({
            code,
            message:
              message ||
              'This restaurant is currently inactive and unavailable for operational workspace access.',
          });
          return null;
        }

        if (
          status === 401 ||
          status === 403 ||
          code === 'RESTAURANT_ACCESS_DENIED' ||
          code === 'PROFILE_DEACTIVATED'
        ) {
          if (userId) clearWorkspacePreference(userId);
          setWorkspaceStatus(WORKSPACE_STATUS.UNAUTHORIZED);
          setWorkspaceError({
            code,
            message:
              message ||
              'You do not have active membership access to this restaurant workspace.',
          });
          return null;
        }

        setWorkspaceStatus(WORKSPACE_STATUS.ERROR);
        setWorkspaceError({
          code,
          message:
            message ||
            'SmartServe could not verify this workspace right now. Please retry.',
        });
        return null;
      }
    },
    [abortActiveWorkspaceRequests, runWorkspaceSocketCleanups]
  );

  const getTenantApiClient = useCallback(() => {
    const rid = activeRestaurantIdRef.current;
    if (!rid) return null;
    return createTenantApiClient({
      restaurantId: rid,
      getWorkspaceGen: () => workspaceGenRef.current,
      expectedWorkspaceGen: workspaceGenRef.current,
      signal: workspaceAbortRef.current?.signal,
    });
  }, []);

  useEffect(() => {
    const unregister = registerRestaurantIdProvider(() => activeRestaurantIdRef.current);
    return unregister;
  }, []);

  useEffect(() => {
    return () => {
      abortActiveWorkspaceRequests();
      runWorkspaceSocketCleanups();
    };
  }, [abortActiveWorkspaceRequests, runWorkspaceSocketCleanups]);

  const activeRole = activeMembership?.role || null;

  const value = useMemo(
    () => ({
      ...healthState,
      activeRestaurant,
      activeMembership,
      activeRole,
      workspaceStatus,
      workspaceError,
      workspaceNotice,
      workspaceGen,
      setActiveRestaurant,
      verifyAndSelectWorkspace,
      clearWorkspace,
      clearWorkspaceNotice,
      registerWorkspaceSocketCleanup,
      getTenantApiClient,
      supabaseConfigured: isSupabaseConfigured,
    }),
    [
      healthState,
      activeRestaurant,
      activeMembership,
      activeRole,
      workspaceStatus,
      workspaceError,
      workspaceNotice,
      workspaceGen,
      setActiveRestaurant,
      verifyAndSelectWorkspace,
      clearWorkspace,
      clearWorkspaceNotice,
      registerWorkspaceSocketCleanup,
      getTenantApiClient,
    ]
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export const useAppContext = () => {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useAppContext must be used within an AppProvider');
  }
  return context;
};
