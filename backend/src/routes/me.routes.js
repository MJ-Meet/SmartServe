import { Router } from 'express';
import { requireAuth } from '../middleware/requireAuth.js';
import { getMe } from '../controllers/me.controller.js';

const router = Router();

// Protected by requireAuth ONLY (not requireActiveProfile) so newly registered
// users without a public.profiles row and deactivated users receive an explicit
// server-verified accountStatus without breaking onboarding or recovery flows.
router.get('/', requireAuth, getMe);

export default router;
