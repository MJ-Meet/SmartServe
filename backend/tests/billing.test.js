import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  calculateBillTotals,
  fromMinorUnits,
  getCurrencyScale,
  toMinorUnits,
  validatePaymentAmount,
  verifyWebhookHmacSignature,
} from '../src/services/financialCalculator.js';
import {
  validateCancelBillPayload,
  validateCreateRefundPayload,
  validateGenerateBillPayload,
  validateInitiateOnlinePaymentPayload,
  validatePaymentWebhookPayload,
  validateRecordManualPaymentPayload,
} from '../src/validators/billing.validator.js';

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';

test('financialCalculator: currency scales and minor-unit conversions eliminate float drift', () => {
  assert.equal(getCurrencyScale('INR'), 2);
  assert.equal(getCurrencyScale('USD'), 2);
  assert.equal(getCurrencyScale('JPY'), 0);
  assert.equal(getCurrencyScale('KWD'), 3);

  assert.equal(toMinorUnits(19.99, 'USD'), 1999);
  assert.equal(fromMinorUnits(1999, 'USD'), 19.99);
  assert.equal(toMinorUnits(0.1 + 0.2, 'INR'), 30);
  assert.equal(fromMinorUnits(30, 'INR'), 0.3);
  assert.equal(toMinorUnits(1500, 'JPY'), 1500);
});

test('financialCalculator: computes subtotal, discount, tax, and service charge accurately', () => {
  const result = calculateBillTotals({
    items: [
      { quantity: 2, unitPrice: 250 },
      { quantity: 1, unitPrice: 100 },
    ],
    discountAmount: 100,
    taxRatePercent: 5,
    serviceChargePercent: 10,
    currency: 'INR',
  });

  // subtotal 600 - discount 100 = taxable 500; tax 5% = 25; service 10% = 50; total = 575
  assert.equal(result.subtotalAmount, 600);
  assert.equal(result.discountAmount, 100);
  assert.equal(result.taxableAmount, 500);
  assert.equal(result.taxAmount, 25);
  assert.equal(result.serviceChargeAmount, 50);
  assert.equal(result.totalAmount, 575);

  assert.throws(
    () =>
      calculateBillTotals({
        items: [{ quantity: 1, unitPrice: 100 }],
        discountAmount: 150,
        currency: 'INR',
      }),
    (err) => err.code === 'DISCOUNT_EXCEEDS_SUBTOTAL'
  );
});

test('financialCalculator: validates partial and full payments and rejects overpayment', () => {
  const partial = validatePaymentAmount({ amount: 200, balanceDue: 575, currency: 'INR' });
  assert.equal(partial.remainingBalance, 375);
  assert.equal(partial.isFullSettlement, false);

  const full = validatePaymentAmount({ amount: 375, balanceDue: 375, currency: 'INR' });
  assert.equal(full.remainingBalance, 0);
  assert.equal(full.isFullSettlement, true);

  assert.throws(
    () => validatePaymentAmount({ amount: 375.01, balanceDue: 375, currency: 'INR' }),
    (err) => err.code === 'OVERPAYMENT_NOT_ALLOWED' && err.statusCode === 409
  );
  assert.throws(
    () => validatePaymentAmount({ amount: 0, balanceDue: 375, currency: 'INR' }),
    (err) => err.code === 'INVALID_PAYMENT_AMOUNT' && err.statusCode === 400
  );
});

test('financialCalculator: verifies HMAC-SHA256 webhook signatures in constant time', () => {
  const secret = 'test_webhook_secret_key_for_unit_test_only';
  const rawBody = Buffer.from(JSON.stringify({ providerEventId: 'evt_1', amount: 100 }), 'utf8');
  const validHex = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');

  assert.equal(
    verifyWebhookHmacSignature({ rawBody, signatureHeader: validHex, secret }),
    true
  );
  assert.equal(
    verifyWebhookHmacSignature({ rawBody, signatureHeader: `sha256=${validHex}`, secret }),
    true
  );

  // Missing secret fails closed with 503
  assert.throws(
    () => verifyWebhookHmacSignature({ rawBody, signatureHeader: validHex, secret: '' }),
    (err) => err.statusCode === 503 && err.code === 'WEBHOOK_NOT_CONFIGURED'
  );

  // Tampered signature rejected with 401
  const wrongHex = 'a'.repeat(64);
  assert.throws(
    () => verifyWebhookHmacSignature({ rawBody, signatureHeader: wrongHex, secret }),
    (err) => err.statusCode === 401 && err.code === 'INVALID_WEBHOOK_SIGNATURE'
  );
});

test('billing.validator: validates payloads and rejects malformed inputs', () => {
  const gen = validateGenerateBillPayload({
    sessionId: UUID_A,
    idempotencyKey: UUID_B,
    discountAmount: 50,
    discountReason: 'VIP guest',
    serviceChargePercent: 5,
  });
  assert.equal(gen.discountAmount, 50);
  assert.equal(gen.serviceChargePercent, 5);

  const manual = validateRecordManualPaymentPayload({
    idempotencyKey: UUID_A,
    method: 'cash',
    amount: 250.5,
    closeSessionIfPaid: true,
  });
  assert.equal(manual.method, 'cash');
  assert.equal(manual.amount, 250.5);
  assert.equal(manual.closeSessionIfPaid, true);

  assert.throws(
    () =>
      validateRecordManualPaymentPayload({
        idempotencyKey: UUID_A,
        method: 'upi',
        amount: 100,
      }),
    (err) => err.code === 'INVALID_PAYMENT_METHOD'
  );

  const online = validateInitiateOnlinePaymentPayload({
    idempotencyKey: UUID_A,
    method: 'upi',
    amount: 300,
  });
  assert.equal(online.method, 'upi');

  const cancel = validateCancelBillPayload({ expectedVersion: 1, reason: 'Wrong table' });
  assert.equal(cancel.expectedVersion, 1);

  const refund = validateCreateRefundPayload({
    paymentId: UUID_A,
    idempotencyKey: UUID_B,
    amount: 100,
    reason: 'Duplicate swipe',
  });
  assert.equal(refund.amount, 100);

  const wh = validatePaymentWebhookPayload('Razorpay', {
    providerEventId: 'evt_100',
    providerReference: 'pay_ref_100',
    status: 'succeeded',
    amount: 300,
    currency: 'inr',
  });
  assert.equal(wh.provider, 'razorpay');
  assert.equal(wh.currency, 'INR');
});
