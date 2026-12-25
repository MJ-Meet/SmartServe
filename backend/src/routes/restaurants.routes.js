import { Router } from 'express';
import { requireAuth } from '../middleware/requireAuth.js';
import { requireActiveProfile } from '../middleware/requireActiveProfile.js';
import {
  RESTAURANT_ROLES,
  requireRestaurantRole,
} from '../middleware/requireRestaurantRole.js';
import { onboardingRateLimiter } from '../middleware/onboardingRateLimit.js';
import {
  getOnboardingRequestStatusHandler,
  onboardRestaurantHandler,
} from '../controllers/onboarding.controller.js';
import { getCurrentWorkspaceHandler } from '../controllers/workspace.controller.js';
import {
  getDashboardHandler,
  updateRestaurantSettingsHandler,
} from '../controllers/dashboard.controller.js';
import menuRoutes from './menu.routes.js';
import analyticsRoutes from './analytics.routes.js';
import billingRoutes from './billing.routes.js';
import inventoryRoutes from './inventory.routes.js';
import reviewsRoutes from './reviews.routes.js';
import {
  createInvitationHandler,
  getTeamHandler,
  listInvitationsHandler,
  replaceInvitationHandler,
  revokeInvitationHandler,
  revokeMemberHandler,
  updateMemberRoleHandler,
} from '../controllers/staff.controller.js';
import {
  createTableHandler,
  listOrdersHandler,
  listServiceRequestsHandler,
  listTablesHandler,
  regenerateTableQrHandler,
  setTableStatusHandler,
  transitionOrderStatusHandler,
  updateServiceRequestStatusHandler,
  updateTableHandler,
} from '../controllers/operations.controller.js';

const router = Router();
const STAFF_ADMIN_ROLES = Object.freeze(['owner', 'manager']);
const FLOOR_ROLES = Object.freeze(['owner', 'manager', 'waiter']);
const KITCHEN_OPS_ROLES = Object.freeze(['owner', 'manager', 'kitchen']);
const OWNER_ONLY_ROLES = Object.freeze(['owner']);

// First-time onboarding requires requireAuth ONLY (not requireActiveProfile) so
// verified Auth accounts without a public.profiles row can onboard atomically.
router.post('/onboard', requireAuth, onboardingRateLimiter, onboardRestaurantHandler);
router.get('/onboard/:requestId/status', requireAuth, getOnboardingRequestStatusHandler);

// Verified tenant-scoped workspace endpoint (requires active profile, active membership,
// and operationally active restaurant via X-Restaurant-Id under PostgreSQL RLS).
router.get(
  '/current',
  requireAuth,
  requireActiveProfile,
  requireRestaurantRole(RESTAURANT_ROLES),
  getCurrentWorkspaceHandler
);

// Phase 2.4 Staff & Invitation Administration (Owner & Manager ONLY; kitchen/waiter denied)
router.get(
  '/team',
  requireAuth,
  requireActiveProfile,
  requireRestaurantRole(STAFF_ADMIN_ROLES),
  getTeamHandler
);
router.patch(
  '/team/:membershipId/role',
  requireAuth,
  requireActiveProfile,
  requireRestaurantRole(STAFF_ADMIN_ROLES),
  updateMemberRoleHandler
);
router.post(
  '/team/:membershipId/revoke',
  requireAuth,
  requireActiveProfile,
  requireRestaurantRole(STAFF_ADMIN_ROLES),
  revokeMemberHandler
);

router.get(
  '/invitations',
  requireAuth,
  requireActiveProfile,
  requireRestaurantRole(STAFF_ADMIN_ROLES),
  listInvitationsHandler
);
router.post(
  '/invitations',
  requireAuth,
  requireActiveProfile,
  requireRestaurantRole(STAFF_ADMIN_ROLES),
  createInvitationHandler
);
router.post(
  '/invitations/:id/revoke',
  requireAuth,
  requireActiveProfile,
  requireRestaurantRole(STAFF_ADMIN_ROLES),
  revokeInvitationHandler
);
router.post(
  '/invitations/:id/replace',
  requireAuth,
  requireActiveProfile,
  requireRestaurantRole(STAFF_ADMIN_ROLES),
  replaceInvitationHandler
);

// Phase 3 Owner & Manager Dashboard Summary + Owner-Only Restaurant Settings
router.get(
  '/dashboard',
  requireAuth,
  requireActiveProfile,
  requireRestaurantRole(STAFF_ADMIN_ROLES),
  getDashboardHandler
);
router.patch(
  '/settings',
  requireAuth,
  requireActiveProfile,
  requireRestaurantRole(OWNER_ONLY_ROLES),
  updateRestaurantSettingsHandler
);

// Phase 4 Menu Management & Private Image Storage (Owner & Manager ONLY; kitchen/waiter denied)
router.use(
  '/menu',
  requireAuth,
  requireActiveProfile,
  requireRestaurantRole(STAFF_ADMIN_ROLES),
  menuRoutes
);

// Phase 5 Tables & QR Management
router.get(
  '/tables',
  requireAuth,
  requireActiveProfile,
  requireRestaurantRole(RESTAURANT_ROLES),
  listTablesHandler
);
router.post(
  '/tables',
  requireAuth,
  requireActiveProfile,
  requireRestaurantRole(STAFF_ADMIN_ROLES),
  createTableHandler
);
router.patch(
  '/tables/:tableId',
  requireAuth,
  requireActiveProfile,
  requireRestaurantRole(STAFF_ADMIN_ROLES),
  updateTableHandler
);
router.post(
  '/tables/:tableId/status',
  requireAuth,
  requireActiveProfile,
  requireRestaurantRole(STAFF_ADMIN_ROLES),
  setTableStatusHandler
);
router.post(
  '/tables/:tableId/regenerate-qr',
  requireAuth,
  requireActiveProfile,
  requireRestaurantRole(STAFF_ADMIN_ROLES),
  regenerateTableQrHandler
);

// Phase 6 Orders & Kitchen Display System (All active restaurant roles; DB enforces per-role transitions)
router.get(
  '/orders',
  requireAuth,
  requireActiveProfile,
  requireRestaurantRole(RESTAURANT_ROLES),
  listOrdersHandler
);
router.post(
  '/orders/:orderId/status',
  requireAuth,
  requireActiveProfile,
  requireRestaurantRole(RESTAURANT_ROLES),
  transitionOrderStatusHandler
);

// Phase 7 Waiter & Service Request Queue (Owner, Manager, Waiter ONLY — Kitchen denied 403)
router.get(
  '/service-requests',
  requireAuth,
  requireActiveProfile,
  requireRestaurantRole(FLOOR_ROLES),
  listServiceRequestsHandler
);
router.post(
  '/service-requests/:requestId/status',
  requireAuth,
  requireActiveProfile,
  requireRestaurantRole(FLOOR_ROLES),
  updateServiceRequestStatusHandler
);

// Phase 8 Billing, Invoicing & Payment Management (Owner, Manager, Waiter — Kitchen denied 403)
router.use(
  '/billing',
  requireAuth,
  requireActiveProfile,
  requireRestaurantRole(FLOOR_ROLES),
  billingRoutes
);

// Phase 9 Inventory & Recipe Management (Owner, Manager, Kitchen — Waiter denied 403)
router.use(
  '/inventory',
  requireAuth,
  requireActiveProfile,
  requireRestaurantRole(KITCHEN_OPS_ROLES),
  inventoryRoutes
);

// Phase 10 Advanced Analytics & Reporting (Owner & Manager ONLY — kitchen/waiter denied 403)
router.use(
  '/analytics',
  requireAuth,
  requireActiveProfile,
  requireRestaurantRole(STAFF_ADMIN_ROLES),
  analyticsRoutes
);

// Phase 14 Customer Reviews, Ratings & Moderation (Owner & Manager ONLY — kitchen/waiter denied 403)
router.use(
  '/reviews',
  requireAuth,
  requireActiveProfile,
  requireRestaurantRole(STAFF_ADMIN_ROLES),
  reviewsRoutes
);

export default router;
