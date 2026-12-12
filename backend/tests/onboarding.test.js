import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { validateOnboardingPayload } from '../src/validators/onboarding.validator.js';
import {
  getOnboardingRequestStatusHandler,
  onboardRestaurantHandler,
} from '../src/controllers/onboarding.controller.js';
import { createOnboardingRateLimiter } from '../src/middleware/onboardingRateLimit.js';
import { errorHandler } from '../src/middleware/errorHandler.js';

const VALID_REQUEST_ID = '11111111-1111-4111-8111-111111111111';

const VALID_BODY = {
  requestId: VALID_REQUEST_ID,
  ownerFullName: 'Aarav Mehta',
  ownerPhone: '+91 98765 43210',
  restaurantName: 'Saffron Hearth',
  slug: '  Saffron   Hearth  ',
  description: 'Contemporary regional Indian kitchen',
  contactEmail: 'Hello@SaffronHearth.in',
  contactPhone: '+91 22 4000 1234',
  address: {
    line1: '14 Bandra West',
    city: 'Mumbai',
    state: 'Maharashtra',
    postalCode: '400050',
    country: 'India',
  },
  currency: 'inr',
  timezone: 'Asia/Kolkata',
  taxRatePercent: 5,
};

const startApp = async (app) => {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}` };
};

test('validateOnboardingPayload normalizes valid input and rejects invalid fields & mismatched Idempotency-Key', () => {
  const clean = validateOnboardingPayload(VALID_BODY, { 'idempotency-key': VALID_REQUEST_ID });
  assert.equal(clean.slug, 'saffron-hearth');
  assert.equal(clean.contactEmail, 'hello@saffronhearth.in');
  assert.equal(clean.currency, 'INR');
  assert.equal(clean.taxRatePercent, 5);
  assert.equal(clean.addressCountry, 'India');

  // International phone & postal code accepted without Indian format hardcoding
  const intl = validateOnboardingPayload({
    requestId: VALID_REQUEST_ID,
    ownerFullName: 'Claire Dubois',
    ownerPhone: '+33 1 42 68 53 00',
    restaurantName: 'Bistro Lumiere',
    slug: 'bistro-lumiere',
    address: { postalCode: '75001', country: 'France' },
    currency: 'EUR',
    timezone: 'Europe/Paris',
    taxRatePercent: 10.5,
  });
  assert.equal(intl.currency, 'EUR');
  assert.equal(intl.timezone, 'Europe/Paris');
  assert.equal(intl.addressPostalCode, '75001');

  // Missing/invalid UUID, bad slug, bad timezone, bad tax rate
  assert.throws(
    () =>
      validateOnboardingPayload({
        requestId: 'not-a-uuid',
        ownerFullName: 'A',
        restaurantName: 'X',
        slug: '-bad--slug-',
        contactEmail: 'invalid-email',
        currency: 'USDX',
        timezone: 'Mars/Olympus',
        taxRatePercent: 150,
      }),
    (err) => {
      assert.equal(err.statusCode, 400);
      assert.equal(err.code, 'VALIDATION_ERROR');
      assert.ok(err.details.fields.requestId);
      assert.ok(err.details.fields.ownerFullName);
      assert.ok(err.details.fields.slug);
      assert.ok(err.details.fields.contactEmail);
      assert.ok(err.details.fields.currency);
      assert.ok(err.details.fields.timezone);
      assert.ok(err.details.fields.taxRatePercent);
      return true;
    }
  );

  // Unsupported 3-letter currency code (format valid, not in supported allow-list)
  assert.throws(
    () =>
      validateOnboardingPayload({
        ...VALID_BODY,
        currency: 'ZZZ',
      }),
    (err) => err.statusCode === 400 && Boolean(err.details?.fields?.currency)
  );

  // Mismatched header and body requestId
  assert.throws(
    () =>
      validateOnboardingPayload(VALID_BODY, {
        'idempotency-key': '22222222-2222-4222-8222-222222222222',
      }),
    (err) => err.statusCode === 400 && Boolean(err.details?.fields?.requestId)
  );
});

test('POST /api/restaurants/onboard invokes hardened RPC via req.supabase and maps every Migration 002 error cleanly', async () => {
  let nextRpcResponse = null;
  let capturedRpcCall = null;
  let currentAuthUser = {
    id: 'user-1',
    email: 'owner@local.test',
    email_confirmed_at: '2026-01-01T00:00:00.000Z',
  };

  const limiter = createOnboardingRateLimiter({ windowMs: 60000, maxRequests: 25 });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.authUser = currentAuthUser;
    req.supabase = {
      rpc: async (fnName, params) => {
        capturedRpcCall = { fnName, params };
        if (typeof nextRpcResponse === 'function') {
          return nextRpcResponse();
        }
        return nextRpcResponse;
      },
    };
    next();
  });
  app.post('/api/restaurants/onboard', limiter, onboardRestaurantHandler);
  app.use(errorHandler);

  const { server, baseUrl } = await startApp(app);
  try {
    // 1. Fresh creation -> 201 Created
    nextRpcResponse = {
      data: {
        restaurant: {
          id: 'rest-1',
          name: 'Saffron Hearth',
          slug: 'saffron-hearth',
          currency: 'INR',
          timezone: 'Asia/Kolkata',
          tax_rate_percent: '5.00',
          is_active: true,
          created_at: '2026-12-10T10:00:00Z',
        },
        profile: {
          id: 'user-1',
          full_name: 'Aarav Mehta',
          phone: '+91 98765 43210',
          email: 'owner@local.test',
          is_active: true,
        },
        membership: {
          id: 'mem-1',
          restaurant_id: 'rest-1',
          user_id: 'user-1',
          role: 'owner',
          is_active: true,
        },
        idempotentReplay: false,
        requestId: VALID_REQUEST_ID,
        quota: { lifetimeUsed: 1, lifetimeLimit: 3, rollingUsed: 1, rollingLimit: 2, windowSeconds: 86400 },
      },
      error: null,
    };

    const res201 = await fetch(`${baseUrl}/api/restaurants/onboard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(VALID_BODY),
    });
    assert.equal(res201.status, 201);
    const body201 = await res201.json();
    assert.equal(body201.success, true);
    assert.equal(body201.data.restaurant.slug, 'saffron-hearth');
    assert.equal(body201.data.idempotentReplay, false);
    assert.equal(capturedRpcCall.fnName, 'onboard_restaurant_owner');
    assert.equal(capturedRpcCall.params.p_request_id, VALID_REQUEST_ID);

    // 2. Idempotent replay -> 200 OK
    nextRpcResponse = {
      data: { ...nextRpcResponse.data, idempotentReplay: true },
      error: null,
    };
    const res200 = await fetch(`${baseUrl}/api/restaurants/onboard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(VALID_BODY),
    });
    assert.equal(res200.status, 200);
    const body200 = await res200.json();
    assert.equal(body200.data.idempotentReplay, true);

    // 3. Error mapping matrix
    const errorCases = [
      [{ code: '23505', hint: 'DUPLICATE_SLUG', message: 'raw sql leak' }, 409, 'DUPLICATE_SLUG'],
      [{ code: '42501', hint: 'UNCONFIRMED_EMAIL', message: 'raw sql' }, 403, 'UNCONFIRMED_EMAIL'],
      [{ code: '42501', hint: 'ACCOUNT_SUSPENDED', message: 'raw sql' }, 403, 'ACCOUNT_SUSPENDED'],
      [{ code: '42501', hint: 'PROFILE_DEACTIVATED', message: 'raw sql' }, 403, 'PROFILE_DEACTIVATED'],
      [{ code: '42501', hint: 'ONBOARDING_REPLAY_UNAUTHORIZED', message: 'raw sql' }, 403, 'ONBOARDING_REPLAY_UNAUTHORIZED'],
      [{ code: 'P0001', hint: 'LIFETIME_CREATION_QUOTA_EXCEEDED', message: 'raw sql' }, 403, 'LIFETIME_CREATION_QUOTA_EXCEEDED'],
      [
        {
          code: 'P0001',
          hint: 'ROLLING_CREATION_QUOTA_EXCEEDED',
          details: 'retry_after_seconds=3600;rolling_used=2;rolling_limit=2',
          message: 'raw sql',
        },
        429,
        'ROLLING_CREATION_QUOTA_EXCEEDED',
      ],
      [{ code: 'P0001', hint: 'IDEMPOTENCY_KEY_CONFLICT', message: 'raw sql' }, 409, 'IDEMPOTENCY_KEY_CONFLICT'],
      [{ code: 'P0001', hint: 'ONBOARDING_RESTAURANT_DELETED', message: 'raw sql' }, 410, 'ONBOARDING_RESTAURANT_DELETED'],
      [{ code: '40001', message: 'serialization failure' }, 409, 'CONCURRENT_MODIFICATION'],
      [{ code: '08006', message: 'connection failure secret=xyz' }, 503, 'SERVICE_UNAVAILABLE'],
    ];

    for (const [pgError, expectedStatus, expectedCode] of errorCases) {
      nextRpcResponse = { data: null, error: pgError };
      const r = await fetch(`${baseUrl}/api/restaurants/onboard`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(VALID_BODY),
      });
      assert.equal(r.status, expectedStatus, `Expected ${expectedStatus} for ${expectedCode}`);
      const json = await r.json();
      assert.equal(json.error.code, expectedCode);
      assert.ok(!json.error.message.includes('raw sql'), 'Raw SQL message must never leak');
      assert.ok(!json.error.message.includes('secret=xyz'), 'Secrets must never leak');
      if (expectedCode === 'ROLLING_CREATION_QUOTA_EXCEEDED') {
        assert.equal(r.headers.get('retry-after'), '3600');
        assert.equal(json.error.details.retryAfterSeconds, 3600);
      }
    }

    // 4. Unconfirmed Auth user rejected before RPC call
    currentAuthUser = { id: 'user-2', email: 'unconf@local.test', email_confirmed_at: null };
    const unconfRes = await fetch(`${baseUrl}/api/restaurants/onboard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(VALID_BODY),
    });
    assert.equal(unconfRes.status, 403);
    assert.equal((await unconfRes.json()).error.code, 'UNCONFIRMED_EMAIL');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('createOnboardingRateLimiter enforces supplemental burst limit with Retry-After header', async () => {
  const limiter = createOnboardingRateLimiter({ windowMs: 60000, maxRequests: 2 });
  const app = express();
  app.use((req, _res, next) => {
    req.authUser = { id: 'burst-user' };
    next();
  });
  app.post('/limited', limiter, (_req, res) => res.status(200).json({ ok: true }));
  app.use(errorHandler);

  const { server, baseUrl } = await startApp(app);
  try {
    assert.equal((await fetch(`${baseUrl}/limited`, { method: 'POST' })).status, 200);
    assert.equal((await fetch(`${baseUrl}/limited`, { method: 'POST' })).status, 200);
    const third = await fetch(`${baseUrl}/limited`, { method: 'POST' });
    assert.equal(third.status, 429);
    assert.ok(Number(third.headers.get('retry-after')) >= 1);
    assert.equal((await third.json()).error.code, 'ONBOARDING_RATE_LIMITED');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('CORS configuration allows Idempotency-Key request header and exposes Retry-After', async () => {
  const { corsOptions } = await import('../src/config/cors.js');
  assert.ok(corsOptions.allowedHeaders.includes('Idempotency-Key'));
  assert.ok(corsOptions.exposedHeaders.includes('Retry-After'));
});

test('GET /api/restaurants/onboard/:requestId/status validates UUID and returns read-only status safely', async () => {
  let nextStatusResp = { data: { status: 'not_found', requestId: VALID_REQUEST_ID }, error: null };
  let capturedParams = null;

  const app = express();
  app.use((req, _res, next) => {
    req.authUser = {
      id: 'user-1',
      email: 'owner@local.test',
      email_confirmed_at: '2026-01-01T00:00:00.000Z',
    };
    req.supabase = {
      rpc: async (fnName, params) => {
        capturedParams = { fnName, params };
        return nextStatusResp;
      },
    };
    next();
  });
  app.get('/api/restaurants/onboard/:requestId/status', getOnboardingRequestStatusHandler);
  app.use(errorHandler);

  const { server, baseUrl } = await startApp(app);
  try {
    const badRes = await fetch(`${baseUrl}/api/restaurants/onboard/not-a-uuid/status`);
    assert.equal(badRes.status, 400);
    assert.equal((await badRes.json()).error.code, 'INVALID_REQUEST_ID');

    const nfRes = await fetch(`${baseUrl}/api/restaurants/onboard/${VALID_REQUEST_ID}/status`);
    assert.equal(nfRes.status, 200);
    assert.equal((await nfRes.json()).data.status, 'not_found');
    assert.equal(capturedParams.fnName, 'get_onboarding_request_status');
    assert.equal(capturedParams.params.p_request_id, VALID_REQUEST_ID);

    nextStatusResp = {
      data: {
        status: 'committed',
        requestId: VALID_REQUEST_ID,
        restaurant: { id: 'r-1', name: 'Saffron Hearth', slug: 'saffron-hearth', isActive: true },
        membership: { id: 'm-1', restaurantId: 'r-1', role: 'owner', isActive: true },
      },
      error: null,
    };
    const okRes = await fetch(`${baseUrl}/api/restaurants/onboard/${VALID_REQUEST_ID}/status`);
    assert.equal(okRes.status, 200);
    const okJson = await okRes.json();
    assert.equal(okJson.data.status, 'committed');
    assert.equal(okJson.data.restaurant.id, 'r-1');
  } finally {
    await new Promise((r) => server.close(r));
  }
});
