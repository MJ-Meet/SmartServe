import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { getCurrentWorkspaceHandler } from '../src/controllers/workspace.controller.js';
import { requireActiveProfile } from '../src/middleware/requireActiveProfile.js';
import { RESTAURANT_ROLES, requireRestaurantRole } from '../src/middleware/requireRestaurantRole.js';
import { errorHandler } from '../src/middleware/errorHandler.js';

const REST_A = '11111111-1111-4111-8111-111111111111';
const REST_B = '22222222-2222-4222-8222-222222222222';
const REST_INACTIVE = '33333333-3333-4333-8333-333333333333';
const USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const createMockSupabase = ({ profileActive = true, memberships = {}, restaurants = {} }) => ({
  from(table) {
    const filters = {};
    const chain = {
      select() { return chain; },
      eq(col, val) { filters[col] = val; return chain; },
      async maybeSingle() {
        if (table === 'profiles') {
          if (profileActive === null) return { data: null, error: null };
          return {
            data: { id: USER_ID, full_name: 'Maya Staff', is_active: profileActive },
            error: null,
          };
        }
        if (table === 'restaurant_members') {
          const m = memberships[filters.restaurant_id] || null;
          if (m && filters.is_active === true && !m.is_active) return { data: null, error: null };
          return { data: m, error: null };
        }
        if (table === 'restaurants') {
          return { data: restaurants[filters.id] || null, error: null };
        }
        return { data: null, error: null };
      },
    };
    return chain;
  },
});

const startServer = async (app) => {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}` };
};

test('GET /api/restaurants/current resolves distinct roles per restaurant, rejects inactive/missing/unauthorized, and returns minimal sanitized payload', async () => {
  const mockSupabase = createMockSupabase({
    profileActive: true,
    memberships: {
      [REST_A]: { id: 'm-a', restaurant_id: REST_A, user_id: USER_ID, role: 'owner', is_active: true },
      [REST_B]: { id: 'm-b', restaurant_id: REST_B, user_id: USER_ID, role: 'kitchen', is_active: true },
      [REST_INACTIVE]: { id: 'm-i', restaurant_id: REST_INACTIVE, user_id: USER_ID, role: 'owner', is_active: true },
    },
    restaurants: {
      [REST_A]: {
        id: REST_A,
        name: 'Saffron Hearth',
        slug: 'saffron-hearth',
        currency: 'INR',
        timezone: 'Asia/Kolkata',
        tax_rate_percent: '5.00',
        is_active: true,
      },
      [REST_B]: {
        id: REST_B,
        name: 'Copper Kitchen',
        slug: 'copper-kitchen',
        currency: 'USD',
        timezone: 'America/New_York',
        tax_rate_percent: '8.25',
        is_active: true,
      },
      [REST_INACTIVE]: {
        id: REST_INACTIVE,
        name: 'Closed Diner',
        slug: 'closed-diner',
        currency: 'INR',
        timezone: 'Asia/Kolkata',
        tax_rate_percent: '0.00',
        is_active: false,
      },
    },
  });

  const app = express();
  app.use((req, _res, next) => {
    req.authUser = { id: USER_ID, email: 'maya@local.test', email_confirmed_at: '2026-01-01T00:00:00Z' };
    req.supabase = mockSupabase;
    next();
  });
  app.get(
    '/api/restaurants/current',
    requireActiveProfile,
    requireRestaurantRole(RESTAURANT_ROLES),
    getCurrentWorkspaceHandler
  );
  app.use(errorHandler);

  const { server, baseUrl } = await startServer(app);
  try {
    // 1. Missing header -> 400 INVALID_RESTAURANT_ID
    const missing = await fetch(`${baseUrl}/api/restaurants/current`);
    assert.equal(missing.status, 400);
    assert.equal((await missing.json()).error.code, 'INVALID_RESTAURANT_ID');

    // 2. Malformed UUID -> 400 INVALID_RESTAURANT_ID
    const malformed = await fetch(`${baseUrl}/api/restaurants/current`, {
      headers: { 'X-Restaurant-Id': 'not-a-uuid' },
    });
    assert.equal(malformed.status, 400);

    // 3. Restaurant A -> owner
    const resA = await fetch(`${baseUrl}/api/restaurants/current`, {
      headers: { 'X-Restaurant-Id': REST_A },
    });
    assert.equal(resA.status, 200);
    const bodyA = await resA.json();
    assert.equal(bodyA.data.restaurant.slug, 'saffron-hearth');
    assert.equal(bodyA.data.membership.role, 'owner');
    assert.equal(bodyA.data.operationalStatus, 'active');

    // 4. Restaurant B -> kitchen (distinct role resolved per restaurant)
    const resB = await fetch(`${baseUrl}/api/restaurants/current`, {
      headers: { 'X-Restaurant-Id': REST_B },
    });
    assert.equal(resB.status, 200);
    const bodyB = await resB.json();
    assert.equal(bodyB.data.restaurant.slug, 'copper-kitchen');
    assert.equal(bodyB.data.membership.role, 'kitchen');

    // 5. Inactive restaurant -> 403 RESTAURANT_INACTIVE
    const resInactive = await fetch(`${baseUrl}/api/restaurants/current`, {
      headers: { 'X-Restaurant-Id': REST_INACTIVE },
    });
    assert.equal(resInactive.status, 403);
    assert.equal((await resInactive.json()).error.code, 'RESTAURANT_INACTIVE');

    // 6. Unauthorized restaurant -> 403 RESTAURANT_ACCESS_DENIED
    const resOther = await fetch(`${baseUrl}/api/restaurants/current`, {
      headers: { 'X-Restaurant-Id': '99999999-9999-4999-8999-999999999999' },
    });
    assert.equal(resOther.status, 403);
    assert.equal((await resOther.json()).error.code, 'RESTAURANT_ACCESS_DENIED');
  } finally {
    await new Promise((r) => server.close(r));
  }
});
