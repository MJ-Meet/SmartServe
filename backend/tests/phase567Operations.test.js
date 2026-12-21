import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractGuestSessionTokenHeader,
  validateCreateTablePayload,
  validateGuestPlaceOrderPayload,
  validateGuestServiceRequestPayload,
  validateOrderStatusTransitionPayload,
  validateQrHandshakePayload,
  validateUpdateServiceRequestPayload,
} from '../src/validators/operations.validator.js';
import { createSlidingWindowLimiter } from '../src/middleware/guestRateLimit.js';
import { errorHandler } from '../src/middleware/errorHandler.js';
import { resolveAuthorizedRooms, socketRooms } from '../src/sockets/index.js';

const mockRes = () => {
  const res = { statusCode: 200, headers: {}, body: null };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (payload) => { res.body = payload; return res; };
  return res;
};

test('validateCreateTablePayload validates bounds and trims inputs', () => {
  const ok = validateCreateTablePayload({
    tableNumber: '  T-01 ',
    displayName: ' Window ',
    seatingCapacity: 6,
  });
  assert.deepEqual(ok, { tableNumber: 'T-01', displayName: 'Window', seatingCapacity: 6 });

  assert.throws(() => validateCreateTablePayload({ tableNumber: '' }), /Table number/);
  assert.throws(
    () => validateCreateTablePayload({ tableNumber: 'T-1', seatingCapacity: 99 }),
    /Seating capacity/
  );
});

test('validateQrHandshakePayload & extractGuestSessionTokenHeader enforce token shape', () => {
  const validTok = 'a'.repeat(64);
  assert.deepEqual(validateQrHandshakePayload({ qrToken: validTok }), { qrToken: validTok });
  assert.throws(() => validateQrHandshakePayload({ qrToken: 'short' }), /Invalid/);

  assert.equal(
    extractGuestSessionTokenHeader({ headers: { 'x-guest-session-token': validTok } }),
    validTok
  );
  assert.throws(() => extractGuestSessionTokenHeader({ headers: {} }), /X-Guest-Session-Token/);
});

test('validateGuestPlaceOrderPayload validates idempotency key, items, and quantities', () => {
  const idem = '11111111-1111-4111-8111-111111111111';
  const itemId = '22222222-2222-4222-8222-222222222222';
  const parsed = validateGuestPlaceOrderPayload({
    headers: { 'idempotency-key': idem },
    body: {
      customerNotes: 'No peanuts',
      items: [{ menuItemId: itemId, quantity: 2 }],
    },
  });
  assert.equal(parsed.idempotencyKey, idem);
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].quantity, 2);

  assert.throws(
    () => validateGuestPlaceOrderPayload({ headers: {}, body: { items: [] } }),
    /Idempotency-Key/
  );
  assert.throws(
    () =>
      validateGuestPlaceOrderPayload({
        headers: { 'idempotency-key': idem },
        body: { items: [{ menuItemId: itemId, quantity: 0 }] },
      }),
    /quantity/
  );
});

test('validateOrderStatusTransitionPayload requires rejection note on rejected', () => {
  assert.throws(
    () => validateOrderStatusTransitionPayload({ version: 1, status: 'rejected' }),
    /reason is required/i
  );
  const ok = validateOrderStatusTransitionPayload({
    version: 2,
    status: 'rejected',
    note: 'Out of stock',
  });
  assert.equal(ok.status, 'rejected');
  assert.equal(ok.note, 'Out of stock');
});

test('validateGuestServiceRequestPayload & validateUpdateServiceRequestPayload enforce types', () => {
  assert.throws(
    () => validateGuestServiceRequestPayload({ requestType: 'custom' }),
    /message is required/i
  );
  const reqOk = validateGuestServiceRequestPayload({
    requestType: 'water',
  });
  assert.equal(reqOk.requestType, 'water');

  const updOk = validateUpdateServiceRequestPayload({
    version: 1,
    status: 'acknowledged',
  });
  assert.equal(updOk.status, 'acknowledged');
});

test('createSlidingWindowLimiter enforces maxRequests and sets Retry-After', () => {
  const limiter = createSlidingWindowLimiter({ windowMs: 60_000, maxRequests: 2, keyPrefix: 'test' });
  const req = { ip: '127.0.0.1', headers: {} };
  const res = mockRes();
  let nextErr = null;

  limiter(req, res, (e) => { nextErr = e || null; });
  assert.equal(nextErr, null);
  limiter(req, res, (e) => { nextErr = e || null; });
  assert.equal(nextErr, null);
  limiter(req, res, (e) => { nextErr = e || null; });
  assert.equal(nextErr?.statusCode, 429);
  assert.ok(res.headers['Retry-After']);
});

test('errorHandler maps Migration 006 PostgreSQL hints accurately', () => {
  const cases = [
    [{ code: '40001', hint: 'ORDER_VERSION_CONFLICT' }, 409, 'ORDER_VERSION_CONFLICT'],
    [{ code: '40001', hint: 'TABLE_VERSION_CONFLICT' }, 409, 'TABLE_VERSION_CONFLICT'],
    [{ code: '40001', hint: 'SERVICE_REQUEST_VERSION_CONFLICT' }, 409, 'SERVICE_REQUEST_VERSION_CONFLICT'],
    [{ code: 'P0001', hint: 'INVALID_ORDER_TRANSITION' }, 409, 'INVALID_ORDER_TRANSITION'],
    [{ code: 'P0001', hint: 'SERVICE_REQUEST_COOLDOWN' }, 429, 'SERVICE_REQUEST_COOLDOWN'],
    [{ code: 'P0001', hint: 'SERVICE_REQUEST_LIMIT_EXCEEDED' }, 429, 'SERVICE_REQUEST_LIMIT_EXCEEDED'],
    [{ code: '42501', hint: 'INVALID_QR_TOKEN' }, 404, 'INVALID_QR_TOKEN'],
    [{ code: '42501', hint: 'SESSION_EXPIRED' }, 401, 'SESSION_EXPIRED'],
    [{ code: '22023', hint: 'ITEM_UNAVAILABLE' }, 409, 'ITEM_UNAVAILABLE'],
    [{ code: 'P0002', hint: 'ORDER_NOT_FOUND' }, 404, 'ORDER_NOT_FOUND'],
  ];

  for (const [pgErr, expectedStatus, expectedCode] of cases) {
    const res = mockRes();
    errorHandler(pgErr, { originalUrl: '/api/test', method: 'POST' }, res, () => {});
    assert.equal(res.statusCode, expectedStatus, `Failed status for ${expectedCode}`);
    assert.equal(res.body?.error?.code, expectedCode, `Failed code for ${expectedCode}`);
  }
});

test('Socket.IO room resolution strictly isolates kitchen, waiter, and guest rooms', () => {
  const rid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const kitchenRooms = resolveAuthorizedRooms(rid, 'kitchen');
  assert.ok(kitchenRooms.includes(socketRooms.kitchen(rid)));
  assert.ok(!kitchenRooms.includes(socketRooms.waiter(rid)));

  const waiterRooms = resolveAuthorizedRooms(rid, 'waiter');
  assert.ok(waiterRooms.includes(socketRooms.waiter(rid)));
  assert.ok(!waiterRooms.includes(socketRooms.kitchen(rid)));

  const ownerRooms = resolveAuthorizedRooms(rid, 'owner');
  assert.ok(ownerRooms.includes(socketRooms.kitchen(rid)));
  assert.ok(ownerRooms.includes(socketRooms.waiter(rid)));

  assert.equal(socketRooms.session('sess-123'), 'session:sess-123');
});
