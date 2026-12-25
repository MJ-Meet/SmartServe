import { Router } from 'express';
import {
  guestOrderLimiter,
  guestReadLimiter,
  guestServiceRequestLimiter,
  qrSessionLimiter,
} from '../middleware/guestRateLimit.js';
import {
  guestCreateServiceRequestHandler,
  guestGetMenuHandler,
  guestListOrdersHandler,
  guestListServiceRequestsHandler,
  guestOpenSessionHandler,
  guestPlaceOrderHandler,
} from '../controllers/operations.controller.js';
import { guestGetSessionBillsHandler } from '../controllers/billing.controller.js';

const router = Router();

// Public guest QR ordering & service-request routes (strictly rate-limited,
// zero direct DB/anon access — all reads/writes pass through hardened RPCs).
router.post('/session', qrSessionLimiter, guestOpenSessionHandler);
router.get('/menu', guestReadLimiter, guestGetMenuHandler);
router.post('/orders', guestOrderLimiter, guestPlaceOrderHandler);
router.get('/orders', guestReadLimiter, guestListOrdersHandler);
router.post('/service-requests', guestServiceRequestLimiter, guestCreateServiceRequestHandler);
router.get('/service-requests', guestReadLimiter, guestListServiceRequestsHandler);
router.get('/bills', guestReadLimiter, guestGetSessionBillsHandler);

export default router;
