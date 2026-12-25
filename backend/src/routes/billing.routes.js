import { Router } from 'express';
import { requireRestaurantRole } from '../middleware/requireRestaurantRole.js';
import {
  cancelBillHandler,
  createRefundHandler,
  generateBillHandler,
  getBillDetailHandler,
  initiateOnlinePaymentHandler,
  listBillsHandler,
  listUnbilledSessionsHandler,
  recordManualPaymentHandler,
} from '../controllers/billing.controller.js';

const router = Router();
const BILLING_ADMIN_ROLES = Object.freeze(['owner', 'manager']);

// All routes mounted here already pass requireAuth -> requireActiveProfile ->
// requireRestaurantRole(['owner', 'manager', 'waiter']). Kitchen is denied 403.
router.get('/unbilled-sessions', listUnbilledSessionsHandler);
router.get('/bills', listBillsHandler);
router.post('/bills', generateBillHandler);
router.get('/bills/:billId', getBillDetailHandler);
router.post('/bills/:billId/payments/manual', recordManualPaymentHandler);
router.post('/bills/:billId/payments/online', initiateOnlinePaymentHandler);

// Sensitive financial mutations restricted to Owner & Manager ONLY
router.post(
  '/bills/:billId/cancel',
  requireRestaurantRole(BILLING_ADMIN_ROLES),
  cancelBillHandler
);
router.post(
  '/refunds',
  requireRestaurantRole(BILLING_ADMIN_ROLES),
  createRefundHandler
);

export default router;
