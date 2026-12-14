import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useHealthCheck } from '../hooks/useHealthCheck';
import { registerRestaurantIdProvider } from '../services/apiClient';
import {
  createTenantApiClient,
  fetchCurrentRestaurantWorkspace,
  validateVerifiedWorkspacePayload,
} from '../services/tenantApiClient';
import { isSupabaseConfigured } from '../services/supabaseClient';
import {
  WORKSPACE_STATUS,
  clearWorkspacePreference,
  isValidWorkspaceUuid,
  writeWorkspacePreference,
} from '../utils/workspaceUtils';

export const AppContext = createContext(null);

/**
 * Global application & verified multi-restaurant tenant context.
 *
 * Separates two independent lifecycles:
 *  1. `verificationSeqRef` + `verifyAbortRef`: sequences `GET /api/restaurants/current`
 *     checks so out-of-order verification responses never overwrite newer state, WITHOUT
 *     aborting unrelated valid operational requests during ordinary focus revalidation.
 *  2. `workspaceGenRef` + `operationalAbortRef`: operational workspace generation that
 *     aborts all tenant requests and runs socket cleanup callbacks ONLY on actual
 *     workspace switch, role change, revocation, deactivation, verification failure,
 *     leaving the protected workspace, logout, or session replacement.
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
  const verificationSeqRef = useRef(0);
  const verifyAbortRef = useRef(null);
  const operationalAbortRef = useRef(null);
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

  const abortVerificationRequest = useCallback(() => {
    if (verifyAbortRef.current) {
      verifyAbortRef.current.abort();
      verifyAbortRef.current = null;
    }
  }, []);

  const invalidateOperationalWorkspace = useCallback(() => {
    workspaceGenRef.current += 1;
    setWorkspaceGen(workspaceGenRef.current);
    if (operationalAbortRef.current) {
      operationalAbortRef.current.abort();
      operationalAbortRef.current = null;
    }
    runWorkspaceSocketCleanups();
  }, [runWorkspaceSocketCleanups]);

  const clearWorkspace = useCallback(
    ({ notice = '', clearPreferenceForUserId = null } = {}) => {
      verificationSeqRef.current += 1;
      abortVerificationRequest();
      invalidateOperationalWorkspace();
      activeRestaurantIdRef.current = null;
      activeRoleRef.current = null;
      workspaceStatusRef.current = WORKSPACE_STATUS.IDLE;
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
    [abortVerificationRequest, invalidateOperationalWorkspace]
  );

  /**
   * Restricted compatibility setter: permits ONLY clearing workspace state (`null`).
   * Rejects unverified restaurant objects so no consumer can bypass server verification.
   */
  const setActiveRestaurant = useCallback(
    (nextRestaurant) => {
      if (nextRestaurant === null || nextRestaurant === undefined) {
        clearWorkspace();
        return;
      }
      throw new Error(
        'Unverified workspace selection is prohibited; use verifyAndSelectWorkspace() instead.'
      );
    },
    [clearWorkspace]
  );

  const clearWorkspaceNotice = useCallback(() => {
    setWorkspaceNotice('');
  }, []);

  /**
   * Authoritatively verifies access to `restaurantId` via `GET /api/restaurants/current`.
   *
   * - On workspace switch or initial entry (`!isSameActiveWorkspace`), immediately
   *   invalidates prior operational requests, clears prior restaurant content, and
   *   prevents Restaurant A's UI from ever flashing under Restaurant B.
   * - On ordinary background revalidation (`silentRevalidate: true` for the same
   *   active verified workspace), leaves unrelated valid operational requests
   *   running UNLESS verification fails, membership is revoked, restaurant becomes
   *   inactive, or the user's role changes.
   */
  const verifyAndSelectWorkspace = useCallback(
    async (restaurantId, { userId = null, silentRevalidate = false } = {}) => {
      const targetId = typeof restaurantId === 'string' ? restaurantId.trim() : '';
      if (!isValidWorkspaceUuid(targetId)) {
        verificationSeqRef.current += 1;
        abortVerificationRequest();
        invalidateOperationalWorkspace();
        activeRestaurantIdRef.current = null;
        activeRoleRef.current = null;
        workspaceStatusRef.current = WORKSPACE_STATUS.UNAUTHORIZED;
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
        activeRestaurantIdRef.current &&
        activeRestaurantIdRef.current.toLowerCase() === targetId.toLowerCase() &&
        workspaceStatusRef.current === WORKSPACE_STATUS.VERIFIED;

      verificationSeqRef.current += 1;
      const verifySeq = verificationSeqRef.current;
      abortVerificationRequest();

      if (!isSameActiveWorkspace) {
        invalidateOperationalWorkspace();
        activeRestaurantIdRef.current = null;
        activeRoleRef.current = null;
        workspaceStatusRef.current = WORKSPACE_STATUS.LOADING;
        setActiveRestaurantState(null);
        setActiveMembershipState(null);
        setWorkspaceStatus(WORKSPACE_STATUS.LOADING);
        setWorkspaceError(null);
      }

      const verifyController = new AbortController();
      verifyAbortRef.current = verifyController;

      try {
        const rawVerified = await fetchWorkspaceRef.current({
          restaurantId: targetId,
          getWorkspaceGen: () => verificationSeqRef.current,
          expectedWorkspaceGen: verifySeq,
          signal: verifyController.signal,
        });

        if (verificationSeqRef.current !== verifySeq || verifyController.signal.aborted) {
          return null;
        }

        const verified = validateVerifiedWorkspacePayload(rawVerified, targetId);

        const previousRole =
          isSameActiveWorkspace && activeRoleRef.current ? activeRoleRef.current : null;
        const roleChanged = Boolean(
          previousRole && verified.membership?.role && previousRole !== verified.membership.role
        );

        if (roleChanged) {
          // Role changed on the same restaurant: invalidate permission-dependent
          // in-flight requests and socket subscriptions cleanly.
          invalidateOperationalWorkspace();
        }

        if (!operationalAbortRef.current || operationalAbortRef.current.signal.aborted) {
          operationalAbortRef.current = new AbortController();
        }

        activeRestaurantIdRef.current = verified.restaurant.id;
        activeRoleRef.current = verified.membership.role;
        workspaceStatusRef.current = WORKSPACE_STATUS.VERIFIED;
        setActiveRestaurantState(verified.restaurant);
        setActiveMembershipState(verified.membership);
        setWorkspaceStatus(WORKSPACE_STATUS.VERIFIED);
        setWorkspaceError(null);

        if (roleChanged) {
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
          verificationSeqRef.current !== verifySeq ||
          verifyController.signal.aborted ||
          err?.isCanceled ||
          err?.name === 'CanceledError' ||
          err?.name === 'AbortError' ||
          err?.code === 'WORKSPACE_CHANGED' ||
          err?.code === 'AUTH_IDENTITY_CHANGED' ||
          err?.code === 'AUTH_BINDING_MISSING'
        ) {
          return null;
        }

        // Authoritative verification failed or access revoked: fail closed and
        // immediately invalidate all operational requests & subscriptions.
        invalidateOperationalWorkspace();
        activeRestaurantIdRef.current = null;
        activeRoleRef.current = null;
        setActiveRestaurantState(null);
        setActiveMembershipState(null);

        const code =
          err?.code || err?.response?.data?.error?.code || 'WORKSPACE_VERIFICATION_FAILED';
        const status = err?.status || err?.response?.status || null;
        const message = err?.response?.data?.error?.message || err?.message;

        if (code === 'RESTAURANT_INACTIVE') {
          if (userId) clearWorkspacePreference(userId);
          workspaceStatusRef.current = WORKSPACE_STATUS.INACTIVE;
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
          workspaceStatusRef.current = WORKSPACE_STATUS.UNAUTHORIZED;
          setWorkspaceStatus(WORKSPACE_STATUS.UNAUTHORIZED);
          setWorkspaceError({
            code,
            message:
              message ||
              'You do not have active membership access to this restaurant workspace.',
          });
          return null;
        }

        workspaceStatusRef.current = WORKSPACE_STATUS.ERROR;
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
    [abortVerificationRequest, invalidateOperationalWorkspace]
  );

  const getTenantApiClient = useCallback(() => {
    const rid = activeRestaurantIdRef.current;
    if (!rid || workspaceStatusRef.current !== WORKSPACE_STATUS.VERIFIED) {
      return null;
    }
    if (!operationalAbortRef.current || operationalAbortRef.current.signal.aborted) {
      operationalAbortRef.current = new AbortController();
    }
    return createTenantApiClient({
      restaurantId: rid,
      getWorkspaceGen: () => workspaceGenRef.current,
      expectedWorkspaceGen: workspaceGenRef.current,
      signal: operationalAbortRef.current.signal,
    });
  }, []);

  useEffect(() => {
    const unregister = registerRestaurantIdProvider(() => activeRestaurantIdRef.current);
    return unregister;
  }, []);

  useEffect(() => {
    return () => {
      verificationSeqRef.current += 1;
      abortVerificationRequest();
      invalidateOperationalWorkspace();
    };
  }, [abortVerificationRequest, invalidateOperationalWorkspace]);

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
