export const WORKSPACE_PREF_STORAGE_KEY = 'smartserve_last_workspace_pref';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const WORKSPACE_STATUS = Object.freeze({
  IDLE: 'idle',
  LOADING: 'loading',
  VERIFIED: 'verified',
  UNAUTHORIZED: 'unauthorized',
  INACTIVE: 'inactive',
  ERROR: 'error',
});

export const SUPPORTED_WORKSPACE_ROLES = Object.freeze(['owner', 'manager', 'kitchen', 'waiter']);
const SUPPORTED_WORKSPACE_ROLE_SET = new Set(SUPPORTED_WORKSPACE_ROLES);

export const isSupportedWorkspaceRole = (role) =>
  typeof role === 'string' && SUPPORTED_WORKSPACE_ROLE_SET.has(role);

export const isValidWorkspaceUuid = (value) =>
  typeof value === 'string' && UUID_REGEX.test(value.trim());

export const getRestaurantInitials = (name) => {
  const words = String(name ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return 'SS';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0]}${words[1][0]}`.toUpperCase();
};

export const ROLE_META = Object.freeze({
  owner: {
    label: 'Owner',
    tone: 'brand',
    summary: 'Full restaurant administration and operational oversight.',
  },
  manager: {
    label: 'Manager',
    tone: 'success',
    summary: 'Day-to-day restaurant operations, floor management, and staff coordination.',
  },
  kitchen: {
    label: 'Kitchen',
    tone: 'neutral',
    summary: 'Kitchen order preparation queue and ticket status updates.',
  },
  waiter: {
    label: 'Waiter',
    tone: 'neutral',
    summary: 'Table service requests, guest assistance, and floor coordination.',
  },
});

export const getRoleMeta = (role) =>
  ROLE_META[role] || {
    label: role || 'Member',
    tone: 'neutral',
    summary: 'Verified restaurant team member.',
  };

/**
 * Persists ONLY the account-scoped preferred restaurant UUID (`{ userId, restaurantId }`).
 * Never stores roles, permissions, or restaurant data as client-side authorization state.
 */
export const readWorkspacePreference = (expectedUserId) => {
  if (!expectedUserId) return null;
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(WORKSPACE_PREF_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      parsed.userId === expectedUserId &&
      isValidWorkspaceUuid(parsed.restaurantId)
    ) {
      return parsed.restaurantId.trim().toLowerCase();
    }
    return null;
  } catch {
    return null;
  }
};

export const writeWorkspacePreference = (userId, restaurantId) => {
  if (!userId || !isValidWorkspaceUuid(restaurantId)) return;
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(
      WORKSPACE_PREF_STORAGE_KEY,
      JSON.stringify({
        userId,
        restaurantId: restaurantId.trim().toLowerCase(),
      })
    );
  } catch {
    // Ignore storage unavailability
  }
};

export const clearWorkspacePreference = (expectedUserId = null) => {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    if (!expectedUserId) {
      window.localStorage.removeItem(WORKSPACE_PREF_STORAGE_KEY);
      return;
    }
    const raw = window.localStorage.getItem(WORKSPACE_PREF_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (parsed?.userId === expectedUserId) {
      window.localStorage.removeItem(WORKSPACE_PREF_STORAGE_KEY);
    }
  } catch {
    // Ignore
  }
};

/**
 * Filters operationally active memberships from GET /api/me.
 * Inactive restaurants are never eligible as active operational workspaces.
 */
export const getActiveOperationalMemberships = (memberships = []) =>
  (Array.isArray(memberships) ? memberships : []).filter(
    (m) => m && m.isActive !== false && m.restaurant?.id && m.restaurant?.isActive === true
  );

/**
 * Resolves the verified preferred restaurant ID for a given user against
 * fresh GET /api/me memberships, automatically clearing stale/inactive prefs.
 */
export const resolveVerifiedPreferredWorkspaceId = (userId, memberships = []) => {
  const storedId = readWorkspacePreference(userId);
  if (!storedId) return null;
  const active = getActiveOperationalMemberships(memberships);
  const match = active.find(
    (m) =>
      String(m.restaurantId || m.restaurant?.id).toLowerCase() === storedId.toLowerCase()
  );
  if (!match) {
    clearWorkspacePreference(userId);
    return null;
  }
  return match.restaurantId || match.restaurant.id;
};

/**
 * Centralized role-aware navigation structure for the reusable WorkspaceLayout shell.
 *
 * Only implemented routes (`Overview`) are actionable (`available: true`).
 * Upcoming Phase 3–5 modules are clearly labeled as unavailable (`available: false`)
 * so zero fake dashboards or dead pages are exposed.
 */
export const getWorkspaceNavigation = (role, restaurantId) => {
  const base = `/app/${restaurantId}`;

  if (role === 'kitchen') {
    return [
      {
        group: 'Workspace',
        items: [
          { id: 'overview', label: 'Kitchen Overview', to: `${base}/overview`, icon: 'LayoutDashboard', available: true },
        ],
      },
      {
        group: 'Kitchen Operations',
        items: [
          { id: 'kitchen', label: 'Kitchen Display', to: `${base}/kitchen`, icon: 'ChefHat', available: true },
          { id: 'orders', label: 'Live Orders', to: `${base}/orders`, icon: 'ClipboardList', available: true },
          { id: 'inventory', label: 'Stock Levels', to: `${base}/inventory`, icon: 'Package', available: true },
        ],
      },
    ];
  }

  if (role === 'waiter') {
    return [
      {
        group: 'Workspace',
        items: [
          { id: 'overview', label: 'Floor Overview', to: `${base}/overview`, icon: 'LayoutDashboard', available: true },
        ],
      },
      {
        group: 'Floor Service',
        items: [
          { id: 'waiter', label: 'Service Requests', to: `${base}/waiter`, icon: 'BellRing', available: true },
          { id: 'tables', label: 'Tables & QR Codes', to: `${base}/tables`, icon: 'QrCode', available: true },
          { id: 'orders', label: 'Table Orders', to: `${base}/orders`, icon: 'ClipboardList', available: true },
          { id: 'billing', label: 'Billing & Payments', to: `${base}/billing`, icon: 'Receipt', available: true },
        ],
      },
    ];
  }

  // Owner & Manager management navigation structure (Section 24)
  const groups = [
    {
      group: 'Workspace',
      items: [
        { id: 'overview', label: 'Overview', to: `${base}/overview`, icon: 'LayoutDashboard', available: true },
        { id: 'staff', label: 'Team & Staff', to: `${base}/team`, icon: 'Users', available: true },
      ],
    },
    {
      group: 'Restaurant Operations',
      items: [
        { id: 'menu', label: 'Menu Management', to: `${base}/menu`, icon: 'UtensilsCrossed', available: true },
        { id: 'tables', label: 'Tables & QR', to: `${base}/tables`, icon: 'QrCode', available: true },
        { id: 'orders', label: 'Orders', to: `${base}/orders`, icon: 'ClipboardList', available: true },
        { id: 'kitchen', label: 'Kitchen', to: `${base}/kitchen`, icon: 'ChefHat', available: true },
        { id: 'waiter', label: 'Waiter Operations', to: `${base}/waiter`, icon: 'BellRing', available: true },
      ],
    },
    {
      group: 'Business',
      items: [
        { id: 'analytics', label: 'Analytics', to: `${base}/analytics`, icon: 'BarChart3', available: true },
        { id: 'reports', label: 'Reports & CSV', to: `${base}/reports`, icon: 'ClipboardList', available: true },
        { id: 'billing', label: 'Billing', to: `${base}/billing`, icon: 'Receipt', available: true },
        { id: 'inventory', label: 'Inventory', to: `${base}/inventory`, icon: 'Package', available: true },
        { id: 'reviews', label: 'Reviews', to: `${base}/reviews`, icon: 'MessageSquare', available: true },
      ],
    },
  ];

  if (role === 'owner') {
    groups.push({
      group: 'Administration',
      items: [
        { id: 'settings', label: 'Settings', to: `${base}/settings`, icon: 'Settings', available: true },
      ],
    });
  }

  return groups;
};
