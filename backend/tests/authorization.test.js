import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TEST_IDS,
  runMiddlewareChain,
  startMockSupabaseServer,
} from './helpers/mockSupabaseServer.js';

let mock;
let requireAuth;
let requireActiveProfile;
let requireRestaurantRole;
let errorHandler;

test.before(async () => {
  mock = await startMockSupabaseServer();
  process.env.NODE_ENV = 'test';
  process.env.SUPABASE_URL = mock.url;
  process.env.SUPABASE_PUBLISHABLE_KEY = mock.publishableKey;

  ({ requireAuth } = await import('../src/middleware/requireAuth.js'));
  ({ requireActiveProfile } = await import('../src/middleware/requireActiveProfile.js'));
  ({ requireRestaurantRole } = await import('../src/middleware/requireRestaurantRole.js'));
  ({ errorHandler } = await import('../src/middleware/errorHandler.js'));
});

test.after(async () => {
  await mock.close();
});

test('requireActiveProfile enforces existing active profile and surfaces DB errors as 500', async () => {
  const missing = await runMiddlewareChain([requireAuth, requireActiveProfile], errorHandler, {
    Authorization: 'Bearer token-no-profile',
  });
  assert.equal(missing.response.statusCode, 403);
  assert.equal(missing.response.body.error.code, 'PROFILE_REQUIRED');

  const inactive = await runMiddlewareChain([requireAuth, requireActiveProfile], errorHandler, {
    Authorization: 'Bearer token-inactive-profile',
  });
  assert.equal(inactive.response.statusCode, 403);
  assert.equal(inactive.response.body.error.code, 'PROFILE_DEACTIVATED');

  const active = await runMiddlewareChain([requireAuth, requireActiveProfile], errorHandler, {
    Authorization: 'Bearer token-active-manager',
  });
  assert.equal(active.response.statusCode, 200);
  assert.equal(active.req.profile.id, TEST_IDS.USER_MANAGER);

  const dbError = await runMiddlewareChain([requireAuth, requireActiveProfile], errorHandler, {
    Authorization: 'Bearer token-db-err',
  });
  assert.equal(dbError.response.statusCode, 500);
  assert.equal(dbError.response.body.error.code, 'INTERNAL_SERVER_ERROR');
});

test('requireRestaurantRole validates UUID, membership, role, cross-tenant denial, and DB errors', async () => {
  const missingHeader = await runMiddlewareChain(
    [requireAuth, requireActiveProfile, requireRestaurantRole(['owner', 'manager'])],
    errorHandler,
    { Authorization: 'Bearer token-active-manager' }
  );
  assert.equal(missingHeader.response.statusCode, 400);
  assert.equal(missingHeader.response.body.error.code, 'INVALID_RESTAURANT_ID');

  const badUuid = await runMiddlewareChain(
    [requireAuth, requireActiveProfile, requireRestaurantRole(['owner', 'manager'])],
    errorHandler,
    { Authorization: 'Bearer token-active-manager', 'X-Restaurant-Id': 'not-a-uuid' }
  );
  assert.equal(badUuid.response.statusCode, 400);
  assert.equal(badUuid.response.body.error.code, 'INVALID_RESTAURANT_ID');

  const crossTenant = await runMiddlewareChain(
    [requireAuth, requireActiveProfile, requireRestaurantRole(['owner', 'manager'])],
    errorHandler,
    { Authorization: 'Bearer token-active-manager', 'X-Restaurant-Id': TEST_IDS.REST_B }
  );
  assert.equal(crossTenant.response.statusCode, 403);
  assert.equal(crossTenant.response.body.error.code, 'RESTAURANT_ACCESS_DENIED');

  const inactiveMembership = await runMiddlewareChain(
    [requireAuth, requireActiveProfile, requireRestaurantRole(['owner'])],
    errorHandler,
    { Authorization: 'Bearer token-active-manager', 'X-Restaurant-Id': TEST_IDS.REST_INACTIVE_MEM }
  );
  assert.equal(inactiveMembership.response.statusCode, 403);
  assert.equal(inactiveMembership.response.body.error.code, 'RESTAURANT_ACCESS_DENIED');

  const insufficientRole = await runMiddlewareChain(
    [requireAuth, requireActiveProfile, requireRestaurantRole(['owner'])],
    errorHandler,
    { Authorization: 'Bearer token-active-manager', 'X-Restaurant-Id': TEST_IDS.REST_A }
  );
  assert.equal(insufficientRole.response.statusCode, 403);
  assert.equal(insufficientRole.response.body.error.code, 'INSUFFICIENT_ROLE');

  const allowed = await runMiddlewareChain(
    [requireAuth, requireActiveProfile, requireRestaurantRole(['owner', 'manager'])],
    errorHandler,
    { Authorization: 'Bearer token-active-manager', 'X-Restaurant-Id': TEST_IDS.REST_A }
  );
  assert.equal(allowed.response.statusCode, 200);
  assert.equal(allowed.req.membership.role, 'manager');
  assert.equal(allowed.req.restaurantId, TEST_IDS.REST_A);

  const dbError = await runMiddlewareChain(
    [requireAuth, requireActiveProfile, requireRestaurantRole(['owner', 'manager'])],
    errorHandler,
    { Authorization: 'Bearer token-active-manager', 'X-Restaurant-Id': TEST_IDS.REST_DB_ERR }
  );
  assert.equal(dbError.response.statusCode, 500);
  assert.equal(dbError.response.body.error.code, 'INTERNAL_SERVER_ERROR');

  const inactiveVenueBlocked = await runMiddlewareChain(
    [requireAuth, requireActiveProfile, requireRestaurantRole(['owner'])],
    errorHandler,
    { Authorization: 'Bearer token-active-manager', 'X-Restaurant-Id': TEST_IDS.REST_INACTIVE_VENUE }
  );
  assert.equal(inactiveVenueBlocked.response.statusCode, 403);
  assert.equal(inactiveVenueBlocked.response.body.error.code, 'RESTAURANT_INACTIVE');

  const inactiveVenueRecoveryAllowed = await runMiddlewareChain(
    [
      requireAuth,
      requireActiveProfile,
      requireRestaurantRole(['owner'], { allowInactiveRestaurant: true }),
    ],
    errorHandler,
    { Authorization: 'Bearer token-active-manager', 'X-Restaurant-Id': TEST_IDS.REST_INACTIVE_VENUE }
  );
  assert.equal(inactiveVenueRecoveryAllowed.response.statusCode, 200);
  assert.equal(inactiveVenueRecoveryAllowed.req.membership.role, 'owner');
  assert.equal(inactiveVenueRecoveryAllowed.req.restaurantId, TEST_IDS.REST_INACTIVE_VENUE);
});
