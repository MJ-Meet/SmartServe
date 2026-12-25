import crypto from 'node:crypto';
import { AppError } from '../utils/AppError.js';

const ZERO_DECIMAL_CURRENCIES = new Set(['JPY', 'KRW', 'VND']);
const THREE_DECIMAL_CURRENCIES = new Set(['BHD', 'KWD', 'OMR']);

/**
 * Returns the minor-unit decimal scale for an ISO 4217 currency code.
 */
export const getCurrencyScale = (currency = 'INR') => {
  const code = String(currency || 'INR').trim().toUpperCase();
  if (ZERO_DECIMAL_CURRENCIES.has(code)) return 0;
  if (THREE_DECIMAL_CURRENCIES.has(code)) return 3;
  return 2;
};

/**
 * Converts a finite monetary amount into integer minor units using deterministic
 * half-up rounding to eliminate IEEE-754 floating-point drift.
 */
export const toMinorUnits = (amount, currency = 'INR') => {
  const num = Number(amount);
  if (!Number.isFinite(num)) {
    throw new AppError('Monetary amount must be a finite number.', 400, 'INVALID_MONETARY_AMOUNT');
  }
  const scale = getCurrencyScale(currency);
  const factor = 10 ** scale;
  const sign = num < 0 ? -1 : 1;
  return sign * Math.round((Math.abs(num) + Number.EPSILON) * factor);
};

/**
 * Converts integer minor units back to a fixed-precision number.
 */
export const fromMinorUnits = (minorUnits, currency = 'INR') => {
  if (!Number.isInteger(minorUnits)) {
    throw new AppError('Minor units must be an integer.', 400, 'INVALID_MONETARY_AMOUNT');
  }
  const scale = getCurrencyScale(currency);
  const factor = 10 ** scale;
  return Number((minorUnits / factor).toFixed(scale));
};

/**
 * Computes authoritative bill totals in integer minor units matching Migration 008:
 *   taxable_base   = max(0, subtotal - discount)
 *   tax_amount     = round(taxable_base * taxRatePercent / 100)
 *   service_charge = round(taxable_base * serviceChargePercent / 100)
 *   total_amount   = max(0, taxable_base + tax_amount + service_charge + roundingAdjustment)
 */
export const calculateBillTotals = ({
  items = [],
  discountAmount = 0,
  taxRatePercent = 0,
  serviceChargePercent = 0,
  roundingAdjustment = 0,
  currency = 'INR',
} = {}) => {
  if (!Array.isArray(items)) {
    throw new AppError('Items must be an array.', 400, 'INVALID_BILL_ITEMS');
  }

  let subtotalMinor = 0;
  for (const item of items) {
    const qty = Number(item?.quantity);
    if (!Number.isInteger(qty) || qty < 1) {
      throw new AppError('Each bill item must have a positive integer quantity.', 400, 'INVALID_BILL_ITEMS');
    }
    if (item?.lineTotal !== undefined && item?.lineTotal !== null) {
      subtotalMinor += toMinorUnits(item.lineTotal, currency);
    } else {
      const unitMinor = toMinorUnits(item?.unitPrice ?? 0, currency);
      if (unitMinor < 0) {
        throw new AppError('Unit price cannot be negative.', 400, 'INVALID_BILL_ITEMS');
      }
      subtotalMinor += unitMinor * qty;
    }
  }

  const discountMinor = toMinorUnits(discountAmount, currency);
  if (discountMinor < 0) {
    throw new AppError('Discount cannot be negative.', 400, 'INVALID_DISCOUNT');
  }
  if (discountMinor > subtotalMinor) {
    throw new AppError('Discount cannot exceed the bill subtotal.', 400, 'DISCOUNT_EXCEEDS_SUBTOTAL');
  }

  const taxRate = Number(taxRatePercent);
  if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) {
    throw new AppError('Tax rate must be between 0 and 100.', 400, 'INVALID_TAX_RATE');
  }

  const serviceRate = Number(serviceChargePercent);
  if (!Number.isFinite(serviceRate) || serviceRate < 0 || serviceRate > 30) {
    throw new AppError('Service charge rate must be between 0 and 30.', 400, 'INVALID_SERVICE_CHARGE');
  }

  const roundingMinor = toMinorUnits(roundingAdjustment, currency);
  const taxableMinor = Math.max(0, subtotalMinor - discountMinor);
  const taxMinor = Math.round((taxableMinor * taxRate) / 100);
  const serviceChargeMinor = Math.round((taxableMinor * serviceRate) / 100);
  const totalMinor = Math.max(0, taxableMinor + taxMinor + serviceChargeMinor + roundingMinor);

  return {
    currency: String(currency || 'INR').trim().toUpperCase(),
    scale: getCurrencyScale(currency),
    subtotalAmount: fromMinorUnits(subtotalMinor, currency),
    discountAmount: fromMinorUnits(discountMinor, currency),
    taxableAmount: fromMinorUnits(taxableMinor, currency),
    taxRatePercent: Number(taxRate.toFixed(2)),
    taxAmount: fromMinorUnits(taxMinor, currency),
    serviceChargePercent: Number(serviceRate.toFixed(2)),
    serviceChargeAmount: fromMinorUnits(serviceChargeMinor, currency),
    roundingAdjustment: fromMinorUnits(roundingMinor, currency),
    totalAmount: fromMinorUnits(totalMinor, currency),
  };
};

/**
 * Validates that a payment amount is strictly positive and does not exceed remaining balance.
 */
export const validatePaymentAmount = ({ amount, balanceDue, currency = 'INR' }) => {
  const amountMinor = toMinorUnits(amount, currency);
  const balanceMinor = toMinorUnits(balanceDue, currency);

  if (amountMinor <= 0) {
    throw new AppError('Payment amount must be greater than zero.', 400, 'INVALID_PAYMENT_AMOUNT');
  }
  if (amountMinor > balanceMinor) {
    throw new AppError(
      'Payment amount exceeds the remaining balance due.',
      409,
      'OVERPAYMENT_NOT_ALLOWED'
    );
  }

  const remainingMinor = balanceMinor - amountMinor;
  return {
    amount: fromMinorUnits(amountMinor, currency),
    remainingBalance: fromMinorUnits(remainingMinor, currency),
    isFullSettlement: remainingMinor === 0,
  };
};

/**
 * Constant-time HMAC-SHA256 webhook signature verifier.
 * Accepts hex digest optionally prefixed with "sha256=".
 */
export const verifyWebhookHmacSignature = ({ rawBody, signatureHeader, secret }) => {
  if (!secret || typeof secret !== 'string' || !secret.trim()) {
    throw new AppError(
      'Payment webhook verification is not configured on the server.',
      503,
      'WEBHOOK_NOT_CONFIGURED'
    );
  }
  if (!signatureHeader || typeof signatureHeader !== 'string' || !signatureHeader.trim()) {
    throw new AppError('Missing payment webhook signature.', 401, 'INVALID_WEBHOOK_SIGNATURE');
  }

  const normalizedSig = signatureHeader.trim().replace(/^sha256=/i, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalizedSig)) {
    throw new AppError('Invalid payment webhook signature.', 401, 'INVALID_WEBHOOK_SIGNATURE');
  }

  const payloadBuffer = Buffer.isBuffer(rawBody)
    ? rawBody
    : Buffer.from(typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody ?? {}), 'utf8');

  const expectedHex = crypto
    .createHmac('sha256', secret.trim())
    .update(payloadBuffer)
    .digest('hex');

  const sigBuf = Buffer.from(normalizedSig, 'hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');

  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    throw new AppError('Invalid payment webhook signature.', 401, 'INVALID_WEBHOOK_SIGNATURE');
  }

  return true;
};
