export const PENDING_INVITE_TOKEN_STORAGE_KEY = 'smartserve_pending_invite_token';

const INVITE_TOKEN_REGEX = /^[A-Za-z0-9_-]{32,256}$/;

export const isValidInvitationTokenFormat = (token) =>
  typeof token === 'string' && INVITE_TOKEN_REGEX.test(token.trim());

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
 * Constructs a shareable invitation URL using the current browser origin.
 * Never transmits the token to external origins.
 */
export const buildShareableInviteUrl = (rawToken) => {
  const origin =
    typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null'
      ? window.location.origin
      : 'http://localhost:5173';
  return `${origin}/invite/${encodeURIComponent(String(rawToken || '').trim())}`;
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
