import { Router } from 'express';
import { requireAuth } from '../middleware/requireAuth.js';
import { acceptInvitationHandler } from '../controllers/staff.controller.js';

const router = Router();

// Account-scoped invitation acceptance: uses requireAuth ONLY (not requireActiveProfile
// and not requireRestaurantRole) so newly confirmed staff without an application
// profile can accept atomically without trusting a client-supplied X-Restaurant-Id.
router.post('/accept', requireAuth, acceptInvitationHandler);

export default router;
