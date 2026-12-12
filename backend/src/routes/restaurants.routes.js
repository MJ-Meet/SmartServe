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

const router = Router();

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

export default router;
