/**
 * SmartServe — Permanent Local Supabase Integration Test Suite (Backend + Auth + RLS + Socket.IO)
 *
 * STRICTLY FOR DISPOSABLE LOCAL SUPABASE INSTANCES ONLY.
 * Refuses to execute unless LOCAL_SUPABASE_URL, LOCAL_SUPABASE_PUBLISHABLE_KEY,
 * and LOCAL_DATABASE_URL are explicitly set to localhost / 127.0.0.1 loopback addresses.
 *
 * Verifies against real local GoTrue + PostgREST + PostgreSQL 17:
 *   I1. Real Supabase Auth sessions, JWT verification, invalid/expired token rejection, refreshSession()
 *   I2. Full Express chain: requireAuth -> requireActiveProfile -> requireRestaurantRole -> PostgreSQL RLS
 *       (onboarding without profile, deactivated profile, owner/manager/kitchen/waiter roles,
 *        cross-restaurant denial, concurrent session isolation, inactive restaurant gating,
 *        and real PostgreSQL error normalization without leaking SQL/JWTs)
 *   I3. Real Socket.IO handshake auth, role-scoped rooms, cross-tenant denial, arbitrary room-join denial
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import { createClient } from '@supabase/supabase-js';

const execFileAsync = promisify(execFile);

const LOCAL_SUPABASE_URL = process.env.LOCAL_SUPABASE_URL || '';
const LOCAL_PUBLISHABLE_KEY = process.env.LOCAL_SUPABASE_PUBLISHABLE_KEY || '';
const LOCAL_DB_URL = process.env.LOCAL_DATABASE_URL || '';
const LOCAL_JWT_SECRET =
  process.env.LOCAL_SUPABASE_JWT_SECRET ||
  'super-secret-jwt-token-with-at-least-32-characters-long';

const FORBIDDEN_HOST_FRAGMENTS = ['.supabase.co', '.supabase.com', 'amwjxkvvnraoynzkyfta'];

const assertLocalLoopbackUrl = (label, raw) => {
  if (!raw) {
    throw new Error(`${label} must be set explicitly for local integration tests.`);
  }
  const parsed = new URL(raw);
  const host = parsed.hostname.toLowerCase();
  if (
    !['127.0.0.1', 'localhost', '::1'].includes(host) ||
    FORBIDDEN_HOST_FRAGMENTS.some((f) => raw.toLowerCase().includes(f))
  ) {
    throw new Error(`REFUSED: ${label} ("${host}") is not a local loopback address.`);
  }
};

const runLocalPsql = async (sql) => {
  const { stdout } = await execFileAsync(
    'psql',
    [LOCAL_DB_URL, '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c', sql],
    { timeout: 15000 }
  );
  return stdout.trim();
};

const createLocalAuthClient = () =>
  createClient(LOCAL_SUPABASE_URL, LOCAL_PUBLISHABLE_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

const createExpiredLocalJwt = (userId, email) => {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(
    JSON.stringify({
      aud: 'authenticated',
      exp: nowSec - 3600,
      iat: nowSec - 7200,
      sub: userId,
      email,
      role: 'authenticated',
    })
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', LOCAL_JWT_SECRET)
    .update(`${header}.${payload}`)
    .digest('base64url');
  return `${header}.${payload}.${sig}`;
};

const TEST_PASSWORD = 'SmartServeLocalTest!2026';
const EMAILS = Object.freeze({
  NEW_USER: 'int.newuser@local.test',
  OWNER_A: 'int.ownera@local.test',
  MANAGER_A: 'int.managera@local.test',
  KITCHEN_A: 'int.kitchena@local.test',
  WAITER_A: 'int.waitera@local.test',
  OWNER_B: 'int.ownerb@local.test',
  DEACTIVATED: 'int.deact@local.test',
});

const sessions = {};
let restAId;
let restBId;
let restInactiveId;

let httpServer;
let baseUrl;
let io;
let closeSocketServer;
let socketRooms;

const cleanupLocalData = async () => {
  const emailList = Object.values(EMAILS)
    .map((e) => `'${e}'`)
    .join(', ');
  await runLocalPsql(`
    DELETE FROM public.restaurants WHERE slug IN ('int-alpha-cafe', 'int-beta-bistro', 'int-gamma-inactive');
    DELETE FROM public.restaurant_members WHERE user_id IN (SELECT id FROM auth.users WHERE email IN (${emailList}));
    DELETE FROM public.profiles WHERE id IN (SELECT id FROM auth.users WHERE email IN (${emailList}));
    DELETE FROM auth.users WHERE email IN (${emailList});
  `);
};

const registerAndSignIn = async (email) => {
  const client = createLocalAuthClient();
  const { data: signUpData, error: signUpErr } = await client.auth.signUp({
    email,
    password: TEST_PASSWORD,
  });
  assert.equal(signUpErr, null, `signUp failed for ${email}: ${signUpErr?.message}`);
  const userId = signUpData.user.id;

  // Ensure email_confirmed_at is set on local disposable DB for onboarding RPC
  await runLocalPsql(
    `UPDATE auth.users SET email_confirmed_at = COALESCE(email_confirmed_at, now()) WHERE id = '${userId}';`
  );

  const { data: signInData, error: signInErr } = await client.auth.signInWithPassword({
    email,
    password: TEST_PASSWORD,
  });
  assert.equal(signInErr, null, `signIn failed for ${email}: ${signInErr?.message}`);
  assert.ok(signInData.session?.access_token, `missing access_token for ${email}`);
  assert.ok(signInData.session?.refresh_token, `missing refresh_token for ${email}`);

  return {
    id: userId,
    email,
    accessToken: signInData.session.access_token,
    refreshToken: signInData.session.refresh_token,
    client,
  };
};

const connectSocketEIO = async (authPayload) => {
  const openRes = await fetch(`${baseUrl}/socket.io/?EIO=4&transport=polling`);
  const openText = await openRes.text();
  const { sid } = JSON.parse(openText.slice(1));

  await fetch(`${baseUrl}/socket.io/?EIO=4&transport=polling&sid=${sid}`, {
    method: 'POST',
    body: `40${JSON.stringify(authPayload)}`,
  });

  const pollRes = await fetch(`${baseUrl}/socket.io/?EIO=4&transport=polling&sid=${sid}`);
  const packet = await pollRes.text();
  return { sid, packet };
};

test.before(async () => {
  assertLocalLoopbackUrl('LOCAL_SUPABASE_URL', LOCAL_SUPABASE_URL);
  assertLocalLoopbackUrl('LOCAL_DATABASE_URL', LOCAL_DB_URL);
  assert.ok(LOCAL_PUBLISHABLE_KEY, 'LOCAL_SUPABASE_PUBLISHABLE_KEY is required');

  // Pin process.env BEFORE importing backend modules so backend/.env is never inherited
  process.env.NODE_ENV = 'production';
  process.env.SUPABASE_URL = LOCAL_SUPABASE_URL;
  process.env.SUPABASE_PUBLISHABLE_KEY = LOCAL_PUBLISHABLE_KEY;
  process.env.CORS_ORIGINS = 'http://localhost:5173';

  const { env } = await import('../../src/config/env.js');
  assert.equal(env.supabaseUrl, LOCAL_SUPABASE_URL, 'Backend env must point strictly to local Supabase');

  const { requireAuth } = await import('../../src/middleware/requireAuth.js');
  const { requireActiveProfile } = await import('../../src/middleware/requireActiveProfile.js');
  const { requireRestaurantRole } = await import('../../src/middleware/requireRestaurantRole.js');
  const { errorHandler } = await import('../../src/middleware/errorHandler.js');
  const { checkSupabaseHealth } = await import('../../src/config/supabase.js');
  const socketMod = await import('../../src/sockets/index.js');
  closeSocketServer = socketMod.closeSocketServer;
  socketRooms = socketMod.socketRooms;

  const health = await checkSupabaseHealth();
  assert.equal(health.apiStatus, 'reachable', `Local Supabase health check failed: ${JSON.stringify(health)}`);

  await cleanupLocalData();

  // Create real local Supabase Auth identities
  for (const [key, email] of Object.entries(EMAILS)) {
    sessions[key] = await registerAndSignIn(email);
  }

  // Onboard Restaurant A + Inactive Restaurant C as OWNER_A via real RPC
  const ownerAClient = createClient(LOCAL_SUPABASE_URL, LOCAL_PUBLISHABLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${sessions.OWNER_A.accessToken}` } },
  });
  const { data: onboardA, error: errA } = await ownerAClient.rpc('onboard_restaurant_owner', {
    p_request_id: crypto.randomUUID(),
    p_full_name: 'Alice Owner A',
    p_restaurant_name: 'Alpha Int Cafe',
    p_slug: 'int-alpha-cafe',
    p_phone: '+919900000001',
  });
  assert.equal(errA, null, `Owner A onboarding failed: ${errA?.message}`);
  restAId = onboardA.restaurant.id;

  const { data: onboardC, error: errC } = await ownerAClient.rpc('onboard_restaurant_owner', {
    p_request_id: crypto.randomUUID(),
    p_full_name: 'Alice Owner A',
    p_restaurant_name: 'Gamma Inactive Cafe',
    p_slug: 'int-gamma-inactive',
  });
  assert.equal(errC, null, `Inactive venue onboarding failed: ${errC?.message}`);
  restInactiveId = onboardC.restaurant.id;

  const { error: deactivateRestErr } = await ownerAClient
    .from('restaurants')
    .update({ is_active: false })
    .eq('id', restInactiveId);
  assert.equal(deactivateRestErr, null, `Could not deactivate Restaurant C: ${deactivateRestErr?.message}`);

  // Onboard Restaurant B as OWNER_B via real RPC
  const ownerBClient = createClient(LOCAL_SUPABASE_URL, LOCAL_PUBLISHABLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${sessions.OWNER_B.accessToken}` } },
  });
  const { data: onboardB, error: errB } = await ownerBClient.rpc('onboard_restaurant_owner', {
    p_request_id: crypto.randomUUID(),
    p_full_name: 'Bob Owner B',
    p_restaurant_name: 'Beta Int Bistro',
    p_slug: 'int-beta-bistro',
    p_phone: '+919900000002',
  });
  assert.equal(errB, null, `Owner B onboarding failed: ${errB?.message}`);
  restBId = onboardB.restaurant.id;

  // Provision staff profiles & deactivated profile in local DB, then appoint roles under real RLS
  await runLocalPsql(`
    INSERT INTO public.profiles (id, full_name, is_active) VALUES
      ('${sessions.MANAGER_A.id}', 'Maya Manager A', true),
      ('${sessions.KITCHEN_A.id}', 'Ken Kitchen A', true),
      ('${sessions.WAITER_A.id}',  'Will Waiter A', true),
      ('${sessions.DEACTIVATED.id}', 'Dan Deactivated', false);
  `);

  const { error: appointMgrErr } = await ownerAClient
    .from('restaurant_members')
    .insert({ restaurant_id: restAId, user_id: sessions.MANAGER_A.id, role: 'manager', is_active: true });
  assert.equal(appointMgrErr, null, `Owner A appointing Manager A failed: ${appointMgrErr?.message}`);

  const mgrAClient = createClient(LOCAL_SUPABASE_URL, LOCAL_PUBLISHABLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${sessions.MANAGER_A.accessToken}` } },
  });
  const { error: appointStaffErr } = await mgrAClient.from('restaurant_members').insert([
    { restaurant_id: restAId, user_id: sessions.KITCHEN_A.id, role: 'kitchen', is_active: true },
    { restaurant_id: restAId, user_id: sessions.WAITER_A.id, role: 'waiter', is_active: true },
  ]);
  assert.equal(appointStaffErr, null, `Manager A appointing staff failed: ${appointStaffErr?.message}`);

  // Isolated test-only Express app (never exposed on production router)
  const testApp = express();
  testApp.use(express.json());

  testApp.get('/_test/onboarding-probe', requireAuth, (req, res) => {
    res.json({ success: true, userId: req.authUser.id, email: req.authUser.email });
  });

  testApp.get('/_test/profile-probe', requireAuth, requireActiveProfile, (req, res) => {
    res.json({ success: true, profileId: req.profile.id });
  });

  testApp.get(
    '/_test/rls-restaurants',
    requireAuth,
    requireActiveProfile,
    async (req, res, next) => {
      const { data, error } = await req.supabase.from('restaurants').select('id, slug, is_active');
      if (error) return next(error);
      return res.json({ success: true, userId: req.authUser.id, restaurants: data });
    }
  );

  testApp.get(
    '/_test/admin-ops',
    requireAuth,
    requireActiveProfile,
    requireRestaurantRole(['owner', 'manager']),
    (req, res) => {
      res.json({
        success: true,
        userId: req.authUser.id,
        restaurantId: req.restaurantId,
        role: req.membership.role,
      });
    }
  );

  testApp.get(
    '/_test/owner-only',
    requireAuth,
    requireActiveProfile,
    requireRestaurantRole(['owner']),
    (req, res) => {
      res.json({ success: true, restaurantId: req.restaurantId, role: req.membership.role });
    }
  );

  testApp.get(
    '/_test/owner-recovery',
    requireAuth,
    requireActiveProfile,
    requireRestaurantRole(['owner'], { allowInactiveRestaurant: true }),
    (req, res) => {
      res.json({ success: true, restaurantId: req.restaurantId, role: req.membership.role });
    }
  );

  testApp.post('/_test/trigger-dup-slug', requireAuth, async (req, res, next) => {
    const { error } = await req.supabase.rpc('onboard_restaurant_owner', {
      p_request_id: crypto.randomUUID(),
      p_full_name: 'Dup Test',
      p_restaurant_name: 'Dup Cafe',
      p_slug: 'int-alpha-cafe',
    });
    if (error) return next(error);
    return res.json({ success: true });
  });

  testApp.post('/_test/trigger-last-owner', requireAuth, requireActiveProfile, async (req, res, next) => {
    const { error } = await req.supabase.rpc('leave_restaurant', {
      p_restaurant_id: req.body.restaurantId,
    });
    if (error) return next(error);
    return res.json({ success: true });
  });

  testApp.use(errorHandler);

  httpServer = http.createServer(testApp);
  io = socketMod.initSocketServer(httpServer);
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${httpServer.address().port}`;
});

test.after(async () => {
  if (closeSocketServer) await closeSocketServer();
  if (httpServer) await new Promise((resolve) => httpServer.close(resolve));
  if (LOCAL_DB_URL) await cleanupLocalData();
});

test('I1: Real Supabase Auth JWT verification, invalid/expired token rejection, and session refresh', async () => {
  // Valid real JWT
  const okRes = await fetch(`${baseUrl}/_test/onboarding-probe`, {
    headers: { Authorization: `Bearer ${sessions.NEW_USER.accessToken}` },
  });
  assert.equal(okRes.status, 200);
  const okBody = await okRes.json();
  assert.equal(okBody.userId, sessions.NEW_USER.id);

  // Invalid JWT
  const invalidRes = await fetch(`${baseUrl}/_test/onboarding-probe`, {
    headers: { Authorization: 'Bearer not-a-real-jwt' },
  });
  assert.equal(invalidRes.status, 401);
  const invalidBody = await invalidRes.json();
  assert.equal(invalidBody.error.code, 'AUTH_TOKEN_INVALID');

  // Expired JWT
  const expiredJwt = createExpiredLocalJwt(sessions.OWNER_A.id, sessions.OWNER_A.email);
  const expiredRes = await fetch(`${baseUrl}/_test/onboarding-probe`, {
    headers: { Authorization: `Bearer ${expiredJwt}` },
  });
  assert.equal(expiredRes.status, 401);
  const expiredBody = await expiredRes.json();
  assert.equal(expiredBody.error.code, 'AUTH_TOKEN_INVALID');

  // Real refreshSession()
  const { data: refreshed, error: refreshErr } = await sessions.NEW_USER.client.auth.refreshSession({
    refresh_token: sessions.NEW_USER.refreshToken,
  });
  assert.equal(refreshErr, null, `refreshSession failed: ${refreshErr?.message}`);
  assert.ok(refreshed.session?.access_token);

  const afterRefreshRes = await fetch(`${baseUrl}/_test/onboarding-probe`, {
    headers: { Authorization: `Bearer ${refreshed.session.access_token}` },
  });
  assert.equal(afterRefreshRes.status, 200);
});

test('I2: Full Express -> PostgreSQL RLS authorization chain, isolation, inactive venue, and error normalization', async () => {
  // Profile-less user blocked on requireActiveProfile
  const noProfileRes = await fetch(`${baseUrl}/_test/profile-probe`, {
    headers: { Authorization: `Bearer ${sessions.NEW_USER.accessToken}` },
  });
  assert.equal(noProfileRes.status, 403);
  assert.equal((await noProfileRes.json()).error.code, 'PROFILE_REQUIRED');

  // Deactivated profile blocked
  const deactRes = await fetch(`${baseUrl}/_test/profile-probe`, {
    headers: { Authorization: `Bearer ${sessions.DEACTIVATED.accessToken}` },
  });
  assert.equal(deactRes.status, 403);
  assert.equal((await deactRes.json()).error.code, 'PROFILE_DEACTIVATED');

  // Role enforcement on Restaurant A
  for (const [label, token, route, expectedStatus, expectedCode] of [
    ['Owner A on admin-ops', sessions.OWNER_A.accessToken, '/_test/admin-ops', 200, null],
    ['Manager A on admin-ops', sessions.MANAGER_A.accessToken, '/_test/admin-ops', 200, null],
    ['Kitchen A on admin-ops', sessions.KITCHEN_A.accessToken, '/_test/admin-ops', 403, 'INSUFFICIENT_ROLE'],
    ['Waiter A on admin-ops', sessions.WAITER_A.accessToken, '/_test/admin-ops', 403, 'INSUFFICIENT_ROLE'],
    ['Owner A on owner-only', sessions.OWNER_A.accessToken, '/_test/owner-only', 200, null],
    ['Manager A on owner-only', sessions.MANAGER_A.accessToken, '/_test/owner-only', 403, 'INSUFFICIENT_ROLE'],
  ]) {
    const res = await fetch(`${baseUrl}${route}`, {
      headers: { Authorization: `Bearer ${token}`, 'X-Restaurant-Id': restAId },
    });
    assert.equal(res.status, expectedStatus, label);
    if (expectedCode) {
      assert.equal((await res.json()).error.code, expectedCode, label);
    }
  }

  // Cross-restaurant tampering denied by Express
  const crossRes = await fetch(`${baseUrl}/_test/admin-ops`, {
    headers: { Authorization: `Bearer ${sessions.OWNER_A.accessToken}`, 'X-Restaurant-Id': restBId },
  });
  assert.equal(crossRes.status, 403);
  assert.equal((await crossRes.json()).error.code, 'RESTAURANT_ACCESS_DENIED');

  // Concurrent requests never leak user-scoped Supabase clients; PostgreSQL RLS isolates rows independently
  const [rlsA, rlsB] = await Promise.all([
    fetch(`${baseUrl}/_test/rls-restaurants`, {
      headers: { Authorization: `Bearer ${sessions.OWNER_A.accessToken}` },
    }).then((r) => r.json()),
    fetch(`${baseUrl}/_test/rls-restaurants`, {
      headers: { Authorization: `Bearer ${sessions.OWNER_B.accessToken}` },
    }).then((r) => r.json()),
  ]);
  assert.equal(rlsA.userId, sessions.OWNER_A.id);
  assert.equal(rlsB.userId, sessions.OWNER_B.id);
  assert.deepEqual(
    rlsA.restaurants.map((r) => r.slug).sort(),
    ['int-alpha-cafe', 'int-gamma-inactive']
  );
  assert.deepEqual(
    rlsB.restaurants.map((r) => r.slug),
    ['int-beta-bistro']
  );

  // Inactive restaurant blocked on default operational route, allowed on recovery route
  const inactiveOpsRes = await fetch(`${baseUrl}/_test/owner-only`, {
    headers: { Authorization: `Bearer ${sessions.OWNER_A.accessToken}`, 'X-Restaurant-Id': restInactiveId },
  });
  assert.equal(inactiveOpsRes.status, 403);
  assert.equal((await inactiveOpsRes.json()).error.code, 'RESTAURANT_INACTIVE');

  const inactiveRecRes = await fetch(`${baseUrl}/_test/owner-recovery`, {
    headers: { Authorization: `Bearer ${sessions.OWNER_A.accessToken}`, 'X-Restaurant-Id': restInactiveId },
  });
  assert.equal(inactiveRecRes.status, 200);

  // Real PostgreSQL errors normalized safely without leaking SQL or JWTs
  const dupRes = await fetch(`${baseUrl}/_test/trigger-dup-slug`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${sessions.OWNER_B.accessToken}`,
      'Content-Type': 'application/json',
    },
  });
  assert.equal(dupRes.status, 409);
  const dupBody = await dupRes.json();
  assert.equal(dupBody.error.code, 'DUPLICATE_SLUG');
  assert.equal(JSON.stringify(dupBody).includes('uq_restaurants_slug'), false);

  const lastOwnerRes = await fetch(`${baseUrl}/_test/trigger-last-owner`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${sessions.OWNER_B.accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ restaurantId: restBId }),
  });
  assert.equal(lastOwnerRes.status, 409);
  const lastOwnerBody = await lastOwnerRes.json();
  assert.equal(lastOwnerBody.error.code, 'LAST_ACTIVE_OWNER_REQUIRED');
  assert.equal('stack' in lastOwnerBody, false);
});

test('I3: Real Socket.IO handshake auth, role room assignment, cross-tenant denial, and arbitrary join rejection', async () => {
  // Rejections
  const missing = await connectSocketEIO({ restaurantId: restAId });
  assert.ok(missing.packet.startsWith('44') && missing.packet.includes('AUTH_TOKEN_MISSING'));

  const invalid = await connectSocketEIO({ token: 'invalid-jwt', restaurantId: restAId });
  assert.ok(invalid.packet.startsWith('44') && invalid.packet.includes('AUTH_TOKEN_INVALID'));

  const expired = await connectSocketEIO({
    token: createExpiredLocalJwt(sessions.OWNER_A.id, sessions.OWNER_A.email),
    restaurantId: restAId,
  });
  assert.ok(expired.packet.startsWith('44') && expired.packet.includes('AUTH_TOKEN_INVALID'));

  const deact = await connectSocketEIO({
    token: sessions.DEACTIVATED.accessToken,
    restaurantId: restAId,
  });
  assert.ok(deact.packet.startsWith('44') && deact.packet.includes('ACTIVE_PROFILE_REQUIRED'));

  const crossTenant = await connectSocketEIO({
    token: sessions.OWNER_A.accessToken,
    restaurantId: restBId,
  });
  assert.ok(crossTenant.packet.startsWith('44') && crossTenant.packet.includes('RESTAURANT_ACCESS_DENIED'));

  // Authorized role rooms for all 4 roles + Restaurant B owner
  const roleChecks = [
    ['Owner A', sessions.OWNER_A.accessToken, restAId, [socketRooms.restaurant(restAId), socketRooms.kitchen(restAId), socketRooms.waiter(restAId)], [socketRooms.restaurant(restBId)]],
    ['Manager A', sessions.MANAGER_A.accessToken, restAId, [socketRooms.restaurant(restAId), socketRooms.kitchen(restAId), socketRooms.waiter(restAId)], [socketRooms.restaurant(restBId)]],
    ['Kitchen A', sessions.KITCHEN_A.accessToken, restAId, [socketRooms.restaurant(restAId), socketRooms.kitchen(restAId)], [socketRooms.waiter(restAId), socketRooms.restaurant(restBId)]],
    ['Waiter A', sessions.WAITER_A.accessToken, restAId, [socketRooms.restaurant(restAId), socketRooms.waiter(restAId)], [socketRooms.kitchen(restAId), socketRooms.restaurant(restBId)]],
    ['Owner B', sessions.OWNER_B.accessToken, restBId, [socketRooms.restaurant(restBId), socketRooms.kitchen(restBId), socketRooms.waiter(restBId)], [socketRooms.restaurant(restAId)]],
  ];

  let kitchenConn;
  let kitchenSocket;
  for (const [label, token, restId, expectedRooms, forbiddenRooms] of roleChecks) {
    const conn = await connectSocketEIO({ token, restaurantId: restId });
    assert.ok(conn.packet.startsWith('40'), `${label} failed handshake: ${conn.packet}`);
    const socketId = JSON.parse(conn.packet.slice(2)).sid;
    const sock = io.sockets.sockets.get(socketId);
    for (const r of expectedRooms) {
      assert.ok(sock.rooms.has(r), `${label} missing expected room ${r}`);
    }
    for (const f of forbiddenRooms) {
      assert.equal(sock.rooms.has(f), false, `${label} unexpectedly joined forbidden room ${f}`);
    }
    if (label === 'Kitchen A') {
      kitchenConn = conn;
      kitchenSocket = sock;
    }
  }

  // Arbitrary client room-join attempt ignored
  await fetch(`${baseUrl}/socket.io/?EIO=4&transport=polling&sid=${kitchenConn.sid}`, {
    method: 'POST',
    body: `42${JSON.stringify(['join', socketRooms.restaurant(restBId)])}`,
  });
  await delay(100);
  assert.equal(kitchenSocket.rooms.has(socketRooms.restaurant(restBId)), false);
});
