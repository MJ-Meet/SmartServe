import { extractGuestSessionTokenHeader } from '../validators/operations.validator.js';
import {
  assertBillUuidParam,
  validateBillStatusFilter,
  validateCancelBillPayload,
  validateCreateRefundPayload,
  validateGenerateBillPayload,
  validateInitiateOnlinePaymentPayload,
  validatePaymentWebhookPayload,
  validateRecordManualPaymentPayload,
} from '../validators/billing.validator.js';
import { verifyWebhookHmacSignature } from '../services/financialCalculator.js';
import {
  cancelRestaurantBill,
  createBillRefund,
  generateSessionBill,
  getRestaurantBillDetail,
  initiateOnlinePayment,
  listRestaurantBills,
  listUnbilledSessions,
  recordManualPayment,
} from '../services/billing.service.js';
import {
  getGuestSessionBills,
  processPaymentWebhookEvent,
} from '../services/guestQr.service.js';

export const listUnbilledSessionsHandler = async (req, res, next) => {
  try {
    const data = await listUnbilledSessions(req.supabase, req.restaurantId);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const generateBillHandler = async (req, res, next) => {
  try {
    const payload = validateGenerateBillPayload(req.body);
    const data = await generateSessionBill(req.supabase, req.restaurantId, payload);
    res.status(data?.replayed ? 200 : 201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const listBillsHandler = async (req, res, next) => {
  try {
    const status = validateBillStatusFilter(req.query.status);
    const data = await listRestaurantBills(req.supabase, req.restaurantId, status);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const getBillDetailHandler = async (req, res, next) => {
  try {
    const billId = assertBillUuidParam(req.params.billId, 'Bill ID');
    const data = await getRestaurantBillDetail(req.supabase, req.restaurantId, billId);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const cancelBillHandler = async (req, res, next) => {
  try {
    const billId = assertBillUuidParam(req.params.billId, 'Bill ID');
    const payload = validateCancelBillPayload(req.body);
    const data = await cancelRestaurantBill(req.supabase, req.restaurantId, billId, payload);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const recordManualPaymentHandler = async (req, res, next) => {
  try {
    const billId = assertBillUuidParam(req.params.billId, 'Bill ID');
    const payload = validateRecordManualPaymentPayload(req.body);
    const data = await recordManualPayment(req.supabase, req.restaurantId, billId, payload);
    res.status(data?.replayed ? 200 : 201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const initiateOnlinePaymentHandler = async (req, res, next) => {
  try {
    const billId = assertBillUuidParam(req.params.billId, 'Bill ID');
    const payload = validateInitiateOnlinePaymentPayload(req.body);
    const data = await initiateOnlinePayment(req.supabase, req.restaurantId, billId, payload);
    res.status(data?.replayed ? 200 : 201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const createRefundHandler = async (req, res, next) => {
  try {
    const payload = validateCreateRefundPayload(req.body);
    const data = await createBillRefund(req.supabase, req.restaurantId, payload);
    res.status(data?.replayed ? 200 : 201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const guestGetSessionBillsHandler = async (req, res, next) => {
  try {
    const sessionToken = extractGuestSessionTokenHeader(req);
    const data = await getGuestSessionBills(sessionToken);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const paymentWebhookHandler = async (req, res, next) => {
  try {
    const signatureHeader = req.get('x-payment-signature') || '';
    verifyWebhookHmacSignature({
      rawBody: req.rawBody ?? JSON.stringify(req.body ?? {}),
      signatureHeader,
      secret: process.env.PAYMENT_WEBHOOK_SECRET || '',
    });

    const payload = validatePaymentWebhookPayload(req.params.provider, req.body);
    const data = await processPaymentWebhookEvent(payload);
    res.status(200).json({ success: true, data });
  } catch (err) {
    next(err);
  }
};
