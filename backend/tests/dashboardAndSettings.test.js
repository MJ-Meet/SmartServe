import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {
  getDashboardHandler,
  updateRestaurantSettingsHandler,
} from '../src/controllers/dashboard.controller.js';
import {
  computeOperationalReadiness,
  validateAndNormalizeSettingsPayload,
} from '../src/services/dashboard.service.js';
import { requireActiveProfile } from '../src/middleware/requireActiveProfile.js';
import { requireRestaurantRole } from '../src/middleware/requireRestaurantRole.js';
import { errorHandler } from '../src/middleware/errorHandler.js';

const REST_A = '11111111-1111-4111-8111-111111111111';
const USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const startServer = async (app) => {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}` };
};

test('computeOperationalReadiness calculates strictly from authoritative implemented items and never penalizes upcoming phases', () => {
  const minimal = computeOperationalReadiness(
    {
      name: 'Saffron Hearth',
      description: null,
      contactEmail: null,
      contactPhone: null,
      address: { line1: null, city: null, state: null, postalCode: null, country: null },
      currency: 'INR',
      timezone: 'Asia/Kolkata',
      taxRatePercent: 5,
    },
    { activeTeamCount: 1, pendingInvitationsCount: 0 }
  );

  assert.equal(minimal.readiness.actionableTotal, 5);
  assert.equal(minimal.readiness.completedCount, 1); // operational_preferences only
  assert.equal(minimal.readiness.percent, 20);
  assert.equal(minimal.readiness.upcomingCount, 2);

  const complete = computeOperationalReadiness(
    {
      name: 'Saffron Hearth',
      description: 'Contemporary Indian hearth kitchen',
      contactEmail: 'hello@saffron.test',
      contactPhone: '+91 98200 12345',
      address: { line1: '42 Pali Hill', city: 'Mumbai', state: 'MH', postalCode: '400050', country: 'India' },
      currency: 'INR',
      timezone: 'Asia/Kolkata',
      taxRatePercent: 5,
    },
    {
      activeTeamCount: 2,
      pendingInvitationsCount: 0,
      activeCategoriesCount: 1,
      validReadyMenuItemsCount: 1,
    }
  );

  assert.equal(complete.readiness.completedCount, 5);
  assert.equal(complete.readiness.percent, 100);
  assert.equal(complete.profileCompleteness.percent, 100);
});

test('validateAndNormalizeSettingsPayload enforces strict allow-list and rejects forbidden fields & invalid formats', () => {
  const valid = validateAndNormalizeSettingsPayload({
    settingsVersion: 2,
    name: '  Saffron Hearth  ',
    description: '  Wood-fired dining room  ',
    contactEmail: 'Hello@Saffron.Test',
    contactPhone: '+91 98200 12345',
    address: { line1: '12 Main St', city: 'Mumbai', state: 'MH', postalCode: '400001', country: 'India' },
    currency: 'inr',
    timezone: 'Asia/Kolkata',
    taxRatePercent: 5.256,
  });
  assert.equal(valid.name, 'Saffron Hearth');
  assert.equal(valid.contactEmail, 'hello@saffron.test');
  assert.equal(valid.currency, 'INR');
  assert.equal(valid.taxRatePercent, 5.26);

  // Forbidden immutable fields MUST throw 400 FORBIDDEN_SETTINGS_FIELD
  for (const badKey of ['id', 'slug', 'isActive', 'is_active', 'createdAt', 'ownerId', 'role']) {
    assert.throws(
      () =>
        validateAndNormalizeSettingsPayload({
          settingsVersion: 1,
          name: 'Valid Name',
          currency: 'INR',
          timezone: 'Asia/Kolkata',
          taxRatePercent: 5,
          [badKey]: 'tampered',
        }),
      (err) => err.statusCode === 400 && err.code === 'FORBIDDEN_SETTINGS_FIELD'
    );
  }

  // Unsupported currency, invalid timezone, invalid tax rate
  assert.throws(
    () =>
      validateAndNormalizeSettingsPayload({
        settingsVersion: 1,
        name: 'Valid Name',
        currency: 'ZZZ',
        timezone: 'Mars/Olympus',
        taxRatePercent: 150,
      }),
    (err) =>
      err.statusCode === 400 &&
      err.code === 'VALIDATION_ERROR' &&
      Boolean(err.details?.fields?.currency) &&
      Boolean(err.details?.fields?.timezone) &&
      Boolean(err.details?.fields?.taxRatePercent)
  );
});

test('Dashboard & Settings Express endpoints enforce Owner/Manager/Kitchen/Waiter RBAC and map Migration 004 errors', async () => {
  let callerRole = 'owner';
  let rpcResponder = null;

  const mockSupabase = {
    from(table) {
      const chain = {
        select() { return chain; },
        eq() { return chain; },
        async maybeSingle() {
          if (table === 'profiles') {
            return { data: { id: USER_ID, full_name: 'Operator', is_active: true }, error: null };
          }
          if (table === 'restaurant_members') {
            return {
              data: { id: 'm-1', restaurant_id: REST_A, user_id: USER_ID, role: callerRole, is_active: true },
              error: null,
            };
          }
          if (table === 'restaurants') {
            return { data: { id: REST_A, is_active: true }, error: null };
          }
          return { data: null, error: null };
        },
      };
      return chain;
    },
    async rpc(fn, params) {
      return rpcResponder(fn, params);
    },
  };

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.authUser = { id: USER_ID, email: 'owner@local.test', email_confirmed_at: '2026-01-01T00:00:00Z' };
    req.supabase = mockSupabase;
    next();
  });
  app.get(
    '/api/restaurants/dashboard',
    requireActiveProfile,
    requireRestaurantRole(['owner', 'manager']),
    getDashboardHandler
  );
  app.patch(
    '/api/restaurants/settings',
    requireActiveProfile,
    requireRestaurantRole(['owner']),
    updateRestaurantSettingsHandler
  );
  app.use(errorHandler);

  const { server, baseUrl } = await startServer(app);
  try {
    // Missing X-Restaurant-Id -> 400
    const missingHeader = await fetch(`${baseUrl}/api/restaurants/dashboard`);
    assert.equal(missingHeader.status, 400);

    // Kitchen & Waiter denied dashboard & settings
    for (const deniedRole of ['kitchen', 'waiter']) {
      callerRole = deniedRole;
      const dRes = await fetch(`${baseUrl}/api/restaurants/dashboard`, {
        headers: { 'X-Restaurant-Id': REST_A },
      });
      assert.equal(dRes.status, 403);

      const sRes = await fetch(`${baseUrl}/api/restaurants/settings`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'X-Restaurant-Id': REST_A },
        body: JSON.stringify({
          settingsVersion: 1,
          name: 'Test',
          currency: 'INR',
          timezone: 'Asia/Kolkata',
          taxRatePercent: 5,
        }),
      });
      assert.equal(sRes.status, 403);
    }

    // Manager allowed dashboard, DENIED settings PATCH (403)
    callerRole = 'manager';
    rpcResponder = async (fn) => {
      assert.equal(fn, 'get_restaurant_dashboard_summary');
      return {
        data: {
          callerRole: 'manager',
          restaurant: {
            id: REST_A,
            name: 'Saffron Hearth',
            slug: 'saffron-hearth',
            currency: 'INR',
            timezone: 'Asia/Kolkata',
            taxRatePercent: 5,
            isActive: true,
            settingsVersion: 1,
          },
          metrics: {
            activeTeamCount: 3,
            ownerCount: 1,
            managerCount: 1,
            kitchenCount: 1,
            waiterCount: 0,
            revokedMemberCount: 0,
            pendingInvitationsCount: 2,
          },
          recentActivity: [],
        },
        error: null,
      };
    };

    const mgrDash = await fetch(`${baseUrl}/api/restaurants/dashboard`, {
      headers: { 'X-Restaurant-Id': REST_A },
    });
    assert.equal(mgrDash.status, 200);
    const mgrDashJson = await mgrDash.json();
    assert.equal(mgrDashJson.data.metrics.activeTeamCount, 3);
    assert.equal(mgrDashJson.data.metrics.pendingInvitationsCount, 2);

    const mgrSettings = await fetch(`${baseUrl}/api/restaurants/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-Restaurant-Id': REST_A },
      body: JSON.stringify({
        settingsVersion: 1,
        name: 'Manager Attempt',
        currency: 'INR',
        timezone: 'Asia/Kolkata',
        taxRatePercent: 5,
      }),
    });
    assert.equal(mgrSettings.status, 403);

    // Owner settings conflict maps cleanly to 409 SETTINGS_VERSION_CONFLICT
    callerRole = 'owner';
    rpcResponder = async () => ({
      data: null,
      error: { code: 'P0001', hint: 'SETTINGS_VERSION_CONFLICT', message: 'Stale version' },
    });
    const conflictRes = await fetch(`${baseUrl}/api/restaurants/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-Restaurant-Id': REST_A },
      body: JSON.stringify({
        settingsVersion: 1,
        name: 'Conflict Attempt',
        currency: 'INR',
        timezone: 'Asia/Kolkata',
        taxRatePercent: 5,
      }),
    });
    assert.equal(conflictRes.status, 409);
    assert.equal((await conflictRes.json()).error.code, 'SETTINGS_VERSION_CONFLICT');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('dashboard.service fails closed on missing settingsVersion, missing metrics, or mismatched restaurant ID', async () => {
  const { getRestaurantDashboard, updateRestaurantSettings } = await import(
    '../src/services/dashboard.service.js'
  );

  const mockRpc = (data) => ({
    rpc: async () => ({ data, error: null }),
  });

  // Missing settingsVersion must fail closed (never fabricate 1)
  await assert.rejects(
    () =>
      getRestaurantDashboard({
        supabase: mockRpc({
          callerRole: 'owner',
          restaurant: {
            id: REST_A,
            name: 'Spice Garden',
            slug: 'spice-garden',
            currency: 'INR',
            timezone: 'Asia/Kolkata',
            taxRatePercent: 5,
            isActive: true,
            settingsVersion: null,
          },
          metrics: {
            activeTeamCount: 2,
            ownerCount: 1,
            managerCount: 1,
            kitchenCount: 0,
            waiterCount: 0,
            revokedMemberCount: 0,
            pendingInvitationsCount: 0,
          },
        }),
        restaurantId: REST_A,
      }),
    (err) => err?.statusCode === 502 && err?.code === 'INVALID_DATABASE_RESPONSE'
  );

  // Missing metric must fail closed (never fabricate 0)
  await assert.rejects(
    () =>
      getRestaurantDashboard({
        supabase: mockRpc({
          callerRole: 'owner',
          restaurant: {
            id: REST_A,
            name: 'Spice Garden',
            slug: 'spice-garden',
            currency: 'INR',
            timezone: 'Asia/Kolkata',
            taxRatePercent: 5,
            isActive: true,
            settingsVersion: 2,
          },
          metrics: {
            activeTeamCount: 2,
            ownerCount: 1,
            managerCount: 1,
            kitchenCount: 0,
            waiterCount: 0,
            revokedMemberCount: 0,
            pendingInvitationsCount: null,
          },
        }),
        restaurantId: REST_A,
      }),
    (err) => err?.statusCode === 502 && err?.code === 'INVALID_DATABASE_RESPONSE'
  );

  // Mismatched restaurant ID on update must fail closed
  await assert.rejects(
    () =>
      updateRestaurantSettings({
        supabase: mockRpc({
          id: '99999999-9999-4999-8999-999999999999',
          name: 'Wrong Venue',
          slug: 'wrong-venue',
          currency: 'INR',
          timezone: 'Asia/Kolkata',
          taxRatePercent: 5,
          isActive: true,
          settingsVersion: 3,
        }),
        restaurantId: REST_A,
        payload: {
          settingsVersion: 2,
          name: 'Spice Garden',
          currency: 'INR',
          timezone: 'Asia/Kolkata',
          taxRatePercent: 5,
        },
      }),
    (err) => err?.statusCode === 502 && err?.code === 'INVALID_DATABASE_RESPONSE'
  );
});
