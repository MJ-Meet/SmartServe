import { AppError } from '../utils/AppError.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const BILL_STATUS_VALUES = Object.freeze([
  'draft',
  'issued',
  'partially_paid',
  'paid',
  'cancelled',
  'refunded',
]);

export const MANUAL_PAYMENT_METHODS = Object.freeze(['cash', 'card_manual']);
export const ONLINE_PAYMENT_METHODS = Object.freeze(['upi', 'card_online', 'wallet']);
export const WEBHOOK_EVENT_STATUSES = Object.freeze(['succeeded', 'failed']);

const requireUuid = (value, label) => {
  if (typeof value !== 'string' || !UUID_REGEX.test(value.trim())) {
    throw new AppError(`${label} must be a valid UUID.`, 400, 'INVALID_IDENTIFIER');
  }
  return value.trim();
};

const parseOptionalNonNegativeNumber = (value, label, max = 1_000_000) => {
  if (value === undefined || value === null || value === '') return 0;
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0 || num > max) {
    throw new AppError(`${label} must be between 0 and ${max}.`, 400, 'VALIDATION_ERROR');
  }
  return Number(num.toFixed(2));
};

export const assertBillUuidParam = (value, label = 'Bill ID') => requireUuid(value, label);

export const validateBillStatusFilter = (rawStatus) => {
  if (!rawStatus || typeof rawStatus !== 'string' || !rawStatus.trim()) return null;
  const normalized = rawStatus.trim().toLowerCase();
  if (normalized === 'all') return null;
  if (!BILL_STATUS_VALUES.includes(normalized)) {
    throw new AppError(
      `Bill status filter must be one of: ${BILL_STATUS_VALUES.join(', ')}.`,
      400,
      'VALIDATION_ERROR'
    );
  }
  return normalized;
};

export const validateGenerateBillPayload = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError('Request body must be a JSON object.', 400, 'VALIDATION_ERROR');
  }

  const sessionId = requireUuid(body.sessionId, 'Session ID');
  const idempotencyKey = requireUuid(body.idempotencyKey, 'Idempotency key');
  const discountAmount = parseOptionalNonNegativeNumber(body.discountAmount, 'Discount amount');
  const serviceChargePercent = parseOptionalNonNegativeNumber(
    body.serviceChargePercent,
    'Service charge percent',
    30
  );

  let discountReason = null;
  if (body.discountReason !== undefined && body.discountReason !== null) {
    const trimmed = String(body.discountReason).trim();
    if (trimmed.length > 200) {
      throw new AppError('Discount reason cannot exceed 200 characters.', 400, 'VALIDATION_ERROR');
    }
    discountReason = trimmed || null;
  }

  return {
    sessionId,
    idempotencyKey,
    discountAmount,
    discountReason,
    serviceChargePercent,
  };
};

export const validateCancelBillPayload = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError('Request body must be a JSON object.', 400, 'VALIDATION_ERROR');
  }

  const expectedVersion = Number(body.expectedVersion);
  if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
    throw new AppError('Expected version must be a positive integer.', 400, 'INVALID_VERSION');
  }

  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (!reason || reason.length > 250) {
    throw new AppError(
      'Cancellation reason is required and cannot exceed 250 characters.',
      400,
      'VALIDATION_ERROR'
    );
  }

  return { expectedVersion, reason };
};

export const validateRecordManualPaymentPayload = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError('Request body must be a JSON object.', 400, 'VALIDATION_ERROR');
  }

  const idempotencyKey = requireUuid(body.idempotencyKey, 'Idempotency key');
  const method = typeof body.method === 'string' ? body.method.trim().toLowerCase() : '';
  if (!MANUAL_PAYMENT_METHODS.includes(method)) {
    throw new AppError(
      'Manual payment method must be cash or card_manual.',
      400,
      'INVALID_PAYMENT_METHOD'
    );
  }

  const amount = Number(body.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 10_000_000) {
    throw new AppError('Payment amount must be greater than zero.', 400, 'INVALID_PAYMENT_AMOUNT');
  }

  let referenceCode = null;
  if (body.referenceCode !== undefined && body.referenceCode !== null) {
    const trimmed = String(body.referenceCode).trim();
    if (trimmed.length > 100) {
      throw new AppError('Reference code cannot exceed 100 characters.', 400, 'VALIDATION_ERROR');
    }
    referenceCode = trimmed || null;
  }

  let notes = null;
  if (body.notes !== undefined && body.notes !== null) {
    const trimmed = String(body.notes).trim();
    if (trimmed.length > 250) {
      throw new AppError('Payment notes cannot exceed 250 characters.', 400, 'VALIDATION_ERROR');
    }
    notes = trimmed || null;
  }

  return {
    idempotencyKey,
    method,
    amount: Number(amount.toFixed(2)),
    referenceCode,
    notes,
    closeSessionIfPaid: Boolean(body.closeSessionIfPaid),
  };
};

export const validateInitiateOnlinePaymentPayload = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError('Request body must be a JSON object.', 400, 'VALIDATION_ERROR');
  }

  const idempotencyKey = requireUuid(body.idempotencyKey, 'Idempotency key');
  const method = typeof body.method === 'string' ? body.method.trim().toLowerCase() : '';
  if (!ONLINE_PAYMENT_METHODS.includes(method)) {
    throw new AppError(
      'Online payment method must be upi, card_online, or wallet.',
      400,
      'INVALID_PAYMENT_METHOD'
    );
  }

  const amount = Number(body.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 10_000_000) {
    throw new AppError('Payment amount must be greater than zero.', 400, 'INVALID_PAYMENT_AMOUNT');
  }

  return {
    idempotencyKey,
    method,
    amount: Number(amount.toFixed(2)),
  };
};

export const validateCreateRefundPayload = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError('Request body must be a JSON object.', 400, 'VALIDATION_ERROR');
  }

  const paymentId = requireUuid(body.paymentId, 'Payment ID');
  const idempotencyKey = requireUuid(body.idempotencyKey, 'Idempotency key');
  const amount = Number(body.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 10_000_000) {
    throw new AppError('Refund amount must be greater than zero.', 400, 'INVALID_REFUND_INPUT');
  }

  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (!reason || reason.length > 250) {
    throw new AppError(
      'Refund reason is required and cannot exceed 250 characters.',
      400,
      'INVALID_REFUND_INPUT'
    );
  }

  return {
    paymentId,
    idempotencyKey,
    amount: Number(amount.toFixed(2)),
    reason,
  };
};

export const validatePaymentWebhookPayload = (providerParam, body) => {
  const provider =
    typeof providerParam === 'string' ? providerParam.trim().toLowerCase() : '';
  if (!provider || !/^[a-z0-9_-]{2,40}$/.test(provider)) {
    throw new AppError('Invalid payment webhook provider.', 400, 'VALIDATION_ERROR');
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError('Webhook payload must be a JSON object.', 400, 'VALIDATION_ERROR');
  }

  const providerEventId =
    typeof body.providerEventId === 'string' ? body.providerEventId.trim() : '';
  const providerReference =
    typeof body.providerReference === 'string' ? body.providerReference.trim() : '';
  const status = typeof body.status === 'string' ? body.status.trim().toLowerCase() : '';
  const amount = Number(body.amount);

  if (!providerEventId || providerEventId.length > 120) {
    throw new AppError('providerEventId is required.', 400, 'VALIDATION_ERROR');
  }
  if (!providerReference || providerReference.length > 120) {
    throw new AppError('providerReference is required.', 400, 'VALIDATION_ERROR');
  }
  if (!WEBHOOK_EVENT_STATUSES.includes(status)) {
    throw new AppError('Webhook status must be succeeded or failed.', 400, 'VALIDATION_ERROR');
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new AppError('Webhook amount must be a positive number.', 400, 'VALIDATION_ERROR');
  }

  const currency =
    typeof body.currency === 'string' && body.currency.trim()
      ? body.currency.trim().toUpperCase()
      : 'INR';

  const failureReason =
    typeof body.failureReason === 'string' && body.failureReason.trim()
      ? body.failureReason.trim().slice(0, 250)
      : null;

  return {
    provider,
    providerEventId,
    providerReference,
    status,
    amount: Number(amount.toFixed(2)),
    currency,
    failureReason,
  };
};
