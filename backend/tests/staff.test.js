import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {
  acceptInvitationHandler,
  createInvitationHandler,
  getTeamHandler,
  listInvitationsHandler,
  replaceInvitationHandler,
  revokeInvitationHandler,
  revokeMemberHandler,
  updateMemberRoleHandler,
} from '../src/controllers/staff.controller.js';
import { requireActiveProfile } from '../src/middleware/requireActiveProfile.js';
import { requireRestaurantRole } from '../src/middleware/requireRestaurantRole.js';
import { errorHandler } from '../src/middleware/errorHandler.js';

const REST_A = '11111111-1111-4111-8111-111111111111';
const MEM_1 = '22222222-2222-4222-8222-222222222222';
const INV_1 = '33333333-3333-4333-8333-333333333333';
const USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const VALID_TOKEN = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';

const startServer = async (app) => {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}` };
};

test('Staff endpoints enforce owner/manager role middleware, validate inputs, map Migration 003 errors, and accept invitations without profile/tenant headers', async () => {
  let callerRole = 'owner';
  let rpcResponder = null;

  const mockSupabase = {
    from(table) {
      const chain = {
        select() { return chain; },
        eq() { return chain; },
        async maybeSingle() {
          if (table === 'profiles') {
            return { data: { id: USER_ID, full_name: 'Owner One', is_active: true }, error: null };
          }
          if (table === 'restaurant_members') {
            return {
              data: { id: 'm-caller', restaurant_id: REST_A, user_id: USER_ID, role: callerRole, is_active: true },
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
      if (rpcResponder) return rpcResponder(fn, params);
      return { data: null, error: null };
    },
  };

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.authUser = { id: USER_ID, email: 'owner@local.test', email_confirmed_at: '2026-01-01T00:00:00Z' };
    req.supabase = mockSupabase;
    next();
  });

  const adminChain = [requireActiveProfile, requireRestaurantRole(['owner', 'manager'])];
  app.get('/api/restaurants/team', ...adminChain, getTeamHandler);
  app.get('/api/restaurants/invitations', ...adminChain, listInvitationsHandler);
  app.post('/api/restaurants/invitations', ...adminChain, createInvitationHandler);
  app.post('/api/restaurants/invitations/:id/revoke', ...adminChain, revokeInvitationHandler);
  app.post('/api/restaurants/invitations/:id/replace', ...adminChain, replaceInvitationHandler);
  app.patch('/api/restaurants/team/:membershipId/role', ...adminChain, updateMemberRoleHandler);
  app.post('/api/restaurants/team/:membershipId/revoke', ...adminChain, revokeMemberHandler);
  app.post('/api/invitations/accept', acceptInvitationHandler);
  app.use(errorHandler);

  const { server, baseUrl } = await startServer(app);
  try {
    // 1. Kitchen & waiter denied access to team administration routes
    callerRole = 'kitchen';
    const kitDenied = await fetch(`${baseUrl}/api/restaurants/team`, {
      headers: { 'X-Restaurant-Id': REST_A },
    });
    assert.equal(kitDenied.status, 403);

    callerRole = 'waiter';
    const wtrDenied = await fetch(`${baseUrl}/api/restaurants/invitations`, {
      headers: { 'X-Restaurant-Id': REST_A },
    });
    assert.equal(wtrDenied.status, 403);

    // 2. Owner loads team directory and invitations
    callerRole = 'owner';
    rpcResponder = async (fn) => {
      if (fn === 'get_restaurant_team') {
        return {
          data: [
            { membership_id: MEM_1, user_id: USER_ID, full_name: 'Owner One', role: 'owner', is_active: true, created_at: '2026-12-10T00:00:00Z', updated_at: '2026-12-10T00:00:00Z' },
          ],
          error: null,
        };
      }
      if (fn === 'list_restaurant_invitations') {
        return {
          data: [
            { id: INV_1, restaurant_id: REST_A, recipient_email: 'chef@local.test', role: 'kitchen', status: 'pending', invited_by: USER_ID, inviter_name: 'Owner One', created_at: '2026-12-10T00:00:00Z', expires_at: '2026-12-13T00:00:00Z', accepted_at: null, revoked_at: null, replaced_by_invitation_id: null },
          ],
          error: null,
        };
      }
      return { data: null, error: null };
    };

    const teamRes = await fetch(`${baseUrl}/api/restaurants/team`, {
      headers: { 'X-Restaurant-Id': REST_A },
    });
    assert.equal(teamRes.status, 200);
    const teamJson = await teamRes.json();
    assert.equal(teamJson.data.counts.active, 1);
    assert.equal(teamJson.data.members[0].fullName, 'Owner One');

    const invListRes = await fetch(`${baseUrl}/api/restaurants/invitations`, {
      headers: { 'X-Restaurant-Id': REST_A },
    });
    assert.equal(invListRes.status, 200);
    const invListJson = await invListRes.json();
    assert.equal(invListJson.data.counts.pending, 1);

    // 3. Invalid invitation payload rejected with 400 VALIDATION_ERROR
    const badInv = await fetch(`${baseUrl}/api/restaurants/invitations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Restaurant-Id': REST_A },
      body: JSON.stringify({ email: 'not-an-email', role: 'owner' }),
    });
    assert.equal(badInv.status, 400);
    assert.equal((await badInv.json()).error.code, 'VALIDATION_ERROR');

    // 4. Error mapping for Migration 003 hints
    const hintCases = [
      [{ code: 'P0001', hint: 'DUPLICATE_PENDING_INVITATION' }, 409, 'DUPLICATE_PENDING_INVITATION'],
      [{ code: 'P0001', hint: 'INVITER_INVITATION_QUOTA_EXCEEDED' }, 429, 'INVITER_INVITATION_QUOTA_EXCEEDED'],
      [{ code: 'P0001', hint: 'INVITATION_EXPIRED' }, 410, 'INVITATION_EXPIRED'],
      [{ code: 'P0001', hint: 'INVITATION_REVOKED' }, 410, 'INVITATION_REVOKED'],
      [{ code: '42501', hint: 'INVITATION_EMAIL_MISMATCH' }, 403, 'INVITATION_EMAIL_MISMATCH'],
      [{ code: '42501', hint: 'INVITER_AUTHORITY_REVOKED' }, 403, 'INVITER_AUTHORITY_REVOKED'],
    ];

    for (const [pgErr, expectedStatus, expectedCode] of hintCases) {
      rpcResponder = async () => ({ data: null, error: pgErr });
      const r = await fetch(`${baseUrl}/api/invitations/accept`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: VALID_TOKEN }),
      });
      assert.equal(r.status, expectedStatus);
      assert.equal((await r.json()).error.code, expectedCode);
    }

    // 5. Invalid malformed token rejected before RPC
    const badTok = await fetch(`${baseUrl}/api/invitations/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'short' }),
    });
    assert.equal(badTok.status, 400);
    assert.equal((await badTok.json()).error.code, 'INVITATION_INVALID');

    // 6. Account-scoped invitation acceptance succeeds without X-Restaurant-Id header (201 fresh, 200 replay)
    rpcResponder = async () => ({
      data: {
        idempotentReplay: false,
        profileProvisioned: true,
        restaurant: { id: REST_A, name: 'Spice Terrace', slug: 'spice-terrace', isActive: true },
        membership: { id: MEM_1, restaurantId: REST_A, role: 'kitchen', isActive: true },
        invitation: { id: INV_1, status: 'accepted', role: 'kitchen' },
      },
      error: null,
    });
    const accFresh = await fetch(`${baseUrl}/api/invitations/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: VALID_TOKEN }),
    });
    assert.equal(accFresh.status, 201);

    rpcResponder = async () => ({
      data: { idempotentReplay: true, restaurant: { id: REST_A }, membership: { id: MEM_1, role: 'kitchen' } },
      error: null,
    });
    const accReplay = await fetch(`${baseUrl}/api/invitations/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: VALID_TOKEN }),
    });
    assert.equal(accReplay.status, 200);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
