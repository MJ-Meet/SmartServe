import { Router } from 'express';
import { requireAuth } from '../middleware/requireAuth.js';
import { onboardingRateLimiter } from '../middleware/onboardingRateLimit.js';
import {
  getOnboardingRequestStatusHandler,
  onboardRestaurantHandler,
} from '../controllers/onboarding.controller.js';

const router = Router();

// First-time onboarding requires requireAuth ONLY (not requireActiveProfile) so
// verified Auth accounts without a public.profiles row can onboard atomically.
router.post('/onboard', requireAuth, onboardingRateLimiter, onboardRestaurantHandler);
router.get('/onboard/:requestId/status', requireAuth, getOnboardingRequestStatusHandler);

export default router;
