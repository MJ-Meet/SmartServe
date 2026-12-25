import { Router } from 'express';
import { requireRestaurantRole } from '../middleware/requireRestaurantRole.js';
import {
  getReviewSettingsHandler,
  getReviewSummaryHandler,
  listReviewsHandler,
  moderateReviewHandler,
  updateReviewSettingsHandler,
  upsertReviewResponseHandler,
} from '../controllers/reviews.controller.js';

const router = Router();
const OWNER_ONLY = Object.freeze(['owner']);

// All routes mounted here already pass requireAuth -> requireActiveProfile ->
// requireRestaurantRole(['owner', 'manager']). Kitchen & Waiter are denied 403.
router.get('/summary', getReviewSummaryHandler);
router.get('/', listReviewsHandler);
router.post('/:reviewId/moderate', moderateReviewHandler);
router.put('/:reviewId/response', upsertReviewResponseHandler);
router.get('/settings', getReviewSettingsHandler);

// Google Review URL & feedback settings restricted to Owner ONLY
router.patch('/settings', requireRestaurantRole(OWNER_ONLY), updateReviewSettingsHandler);

export default router;
