export const PENDING_INVITE_TOKEN_STORAGE_KEY = 'smartserve_pending_invite_token';
export const RECENT_INVITE_ACCEPT_STORAGE_KEY = 'smartserve_recent_invite_accept';

const INVITE_TOKEN_REGEX = /^[A-Za-z0-9_-]{32,256}$/;

export const isValidInvitationTokenFormat = (token) =>
  typeof token === 'string' && INVITE_TOKEN_REGEX.test(token.trim());

/**
 * Extracts a staff invitation token from a URL fragment (`#token=...`).
 * URL fragments are never transmitted in HTTP requests, server/proxy access logs,
 * or Referer headers, minimizing raw token exposure prior to client-side scrubbing.
 */
export const extractInvitationTokenFromHash = (hashStr = '') => {
  const rawHash = typeof hashStr === 'string' ? hashStr.trim() : '';
  if (!rawHash || rawHash === '#') {
    return { present: false, token: null, valid: false };
  }
  const stripped = rawHash.startsWith('#') ? rawHash.slice(1) : rawHash;
  try {
    const params = new URLSearchParams(stripped);
    if (!params.has('token')) {
      return { present: false, token: null, valid: false };
    }
    const candidate = (params.get('token') || '').trim();
    const valid = isValidInvitationTokenFormat(candidate);
    return { present: true, token: valid ? candidate : null, valid };
  } catch {
    return { present: true, token: null, valid: false };
  }
};

/**
 * Resolves an incoming invitation token from URL fragment (`#token=...`, preferred)
 * or legacy route path param (`/invite/:token`).
 */
export const extractIncomingInvitationToken = ({ routeToken = null, hash = '' } = {}) => {
  const fromHash = extractInvitationTokenFromHash(hash);
  if (fromHash.present) {
    return { ...fromHash, source: 'hash' };
  }
  if (typeof routeToken === 'string' && routeToken.length > 0) {
    const cleaned = routeToken.trim();
    const valid = isValidInvitationTokenFormat(cleaned);
    return { present: true, token: valid ? cleaned : null, valid, source: 'path' };
  }
  return { present: false, token: null, valid: false, source: null };
};

/**
 * Stores an incoming staff invitation token strictly in tab-scoped sessionStorage
 * (never localStorage, never URL query params, never console logs) so the recipient
 * can complete sign-in, registration, or email confirmation without exposing the
 * raw secret in OAuth/redirect URLs or browser history.
 */
export const savePendingInvitationToken = (token) => {
  const cleaned = typeof token === 'string' ? token.trim() : '';
  if (!isValidInvitationTokenFormat(cleaned)) return false;
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return false;
    window.sessionStorage.setItem(PENDING_INVITE_TOKEN_STORAGE_KEY, cleaned);
    return true;
  } catch {
    return false;
  }
};

export const readPendingInvitationToken = () => {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null;
    const raw = window.sessionStorage.getItem(PENDING_INVITE_TOKEN_STORAGE_KEY);
    if (!raw || !isValidInvitationTokenFormat(raw)) return null;
    return raw.trim();
  } catch {
    return null;
  }
};

export const clearPendingInvitationToken = () => {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    window.sessionStorage.removeItem(PENDING_INVITE_TOKEN_STORAGE_KEY);
  } catch {
    // Ignore storage unavailability
  }
};

/**
 * Clears the stored pending invitation token ONLY if it still matches `expectedToken`,
 * preventing an obsolete/aborted acceptance operation from erasing a newer token.
 */
export const clearPendingInvitationTokenIfMatches = (expectedToken) => {
  const expected = typeof expectedToken === 'string' ? expectedToken.trim() : '';
  if (!expected) return false;
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return false;
    const current = window.sessionStorage.getItem(PENDING_INVITE_TOKEN_STORAGE_KEY);
    if (current && current.trim() === expected) {
      window.sessionStorage.removeItem(PENDING_INVITE_TOKEN_STORAGE_KEY);
      return true;
    }
    return false;
  } catch {
    return false;
  }
};

/**
 * Persists a minimal NON-SECRET session-bound receipt after successful acceptance so
 * a browser refresh immediately after joining can re-verify membership via `/api/me`
 * without re-submitting the acceptance mutation or retaining raw tokens.
 */
export const saveRecentAcceptedInvitation = ({ userId, sessionId, result }) => {
  if (!userId || !sessionId || !result?.restaurant?.id) return false;
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return false;
    const receipt = {
      userId,
      sessionId,
      restaurantId: result.restaurant.id,
      restaurantName: result.restaurant.name || 'Restaurant Workspace',
      restaurantSlug: result.restaurant.slug || null,
      membershipId: result.membership?.id || null,
      role: result.membership?.role || null,
      acceptedAt: result.invitation?.acceptedAt || new Date().toISOString(),
    };
    window.sessionStorage.setItem(RECENT_INVITE_ACCEPT_STORAGE_KEY, JSON.stringify(receipt));
    return true;
  } catch {
    return false;
  }
};

export const readRecentAcceptedInvitation = ({ userId, sessionId }) => {
  if (!userId || !sessionId) return null;
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null;
    const raw = window.sessionStorage.getItem(RECENT_INVITE_ACCEPT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      !parsed ||
      parsed.userId !== userId ||
      parsed.sessionId !== sessionId ||
      typeof parsed.restaurantId !== 'string' ||
      !parsed.restaurantId
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
};

export const clearRecentAcceptedInvitation = () => {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    window.sessionStorage.removeItem(RECENT_INVITE_ACCEPT_STORAGE_KEY);
  } catch {
    // Ignore storage unavailability
  }
};

/**
 * Verifies that an authoritative `/api/me` payload actually contains an active
 * membership for the expected newly joined restaurant (never trusting a bare non-null payload).
 */
export const hasConfirmedActiveMembership = (accountPayload, restaurantId) => {
  if (!accountPayload || !restaurantId || !Array.isArray(accountPayload.memberships)) {
    return false;
  }
  return accountPayload.memberships.some(
    (m) => m && m.restaurantId === restaurantId && m.isActive === true
  );
};

export const findConfirmedActiveMembership = (accountPayload, restaurantId) => {
  if (!accountPayload || !restaurantId || !Array.isArray(accountPayload.memberships)) {
    return null;
  }
  return (
    accountPayload.memberships.find(
      (m) => m && m.restaurantId === restaurantId && m.isActive === true
    ) || null
  );
};

/**
 * Constructs a shareable invitation URL using URL-fragment transport (`#token=...`)
 * on the current browser origin so the raw token is never sent to HTTP servers,
 * reverse proxies, CDNs, or Referer headers.
 */
export const buildShareableInviteUrl = (rawToken) => {
  const origin =
    typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null'
      ? window.location.origin
      : 'http://localhost:5173';
  return `${origin}/invite#token=${encodeURIComponent(String(rawToken || '').trim())}`;
};

export const getAssignableRolesForActor = (actorRole) => {
  if (actorRole === 'owner') {
    return [
      {
        value: 'manager',
        label: 'Manager',
        description:
          'Manage daily restaurant operations, view the team directory, and invite or manage kitchen and waiter staff.',
      },
      {
        value: 'kitchen',
        label: 'Kitchen',
        description:
          'Access the restaurant kitchen workspace and future kitchen ticket preparation queue.',
      },
      {
        value: 'waiter',
        label: 'Waiter',
        description:
          'Access the restaurant floor service workspace and future table assistance queue.',
      },
    ];
  }

  if (actorRole === 'manager') {
    return [
      {
        value: 'kitchen',
        label: 'Kitchen',
        description:
          'Access the restaurant kitchen workspace and future kitchen ticket preparation queue.',
      },
      {
        value: 'waiter',
        label: 'Waiter',
        description:
          'Access the restaurant floor service workspace and future table assistance queue.',
      },
    ];
  }

  return [];
};

export const canActorManageMember = (actorRole, targetMember, actorUserId) => {
  if (!targetMember || !targetMember.isActive) return false;
  if (targetMember.userId === actorUserId) return false;
  if (targetMember.role === 'owner') return false;
  if (actorRole === 'owner') {
    return ['manager', 'kitchen', 'waiter'].includes(targetMember.role);
  }
  if (actorRole === 'manager') {
    return ['kitchen', 'waiter'].includes(targetMember.role);
  }
  return false;
};

export const canActorManageInvitation = (actorRole, invitation) => {
  if (!invitation) return false;
  if (actorRole === 'owner') {
    return ['manager', 'kitchen', 'waiter'].includes(invitation.role);
  }
  if (actorRole === 'manager') {
    return ['kitchen', 'waiter'].includes(invitation.role);
  }
  return false;
};
