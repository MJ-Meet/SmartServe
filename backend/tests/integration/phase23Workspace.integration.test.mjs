/**
 * SmartServe — Phase 2.3 Multi-Restaurant Workspace & Authorization Integration Suite
 *
 * Runs exclusively against a disposable local Supabase PG 17 + GoTrue
 * (enable_confirmations = true) + Mailpit instance and the real Express app.
 *
 * Covers Section 20 & Section 23:
 *   W-INT-1: Register -> Mailpit confirm -> Sign in -> Create 1st restaurant -> Enter workspace
 *            (GET /api/restaurants/current) -> Create 2nd restaurant -> Switch workspace ->
 *            GET /api/me verifies both memberships -> Logout -> Rejected token.
 *   W-INT-2: All 4 roles (owner, manager, kitchen, waiter) + multi-restaurant distinct roles
 *            (owner in A, kitchen in B) + cross-restaurant denial + missing/malformed header +
 *            revoked membership + deactivated profile + inactive restaurant (403 RESTAURANT_INACTIVE).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createClient } from '@supabase/supabase-js';

const execFileAsync = promisify(execFile);

const LOCAL_SUPABASE_URL = process.env.LOCAL_SUPABASE_URL || '';
const LOCAL_PUBLISHABLE_KEY = process.env.LOCAL_SUPABASE_PUBLISHABLE_KEY || '';
const LOCAL_DB_URL = process.env.LOCAL_DATABASE_URL || '';
const LOCAL_MAILPIT_URL = process.env.LOCAL_MAILPIT_URL || 'http://127.0.0.1:54324';

const FORBIDDEN = ['.supabase.co', '.supabase.com', 'amwjxkvvnraoynzkyfta'];

const assertLocalUrl = (label, raw) => {
  if (!raw) throw new Error(`${label} is required`);
  const parsed = new URL(raw);
  if (
    !['127.0.0.1', 'localhost', '::1'].includes(parsed.hostname.toLowerCase()) ||
    FORBIDDEN.some((f) => raw.toLowerCase().includes(f))
  ) {
    throw new Error(`REFUSED: ${label} must target a local loopback address`);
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

const createPkceClient = () => {
  const storage = new Map();
  return createClient(LOCAL_SUPABASE_URL, LOCAL_PUBLISHABLE_KEY, {
    auth: {
      flowType: 'pkce',
      persistSession: true,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      storage: {
        getItem: (k) => (storage.has(k) ? storage.get(k) : null),
        setItem: (k, v) => storage.set(k, v),
        removeItem: (k) => storage.delete(k),
      },
    },
  });
};

const waitForMailpitMessage = async (recipientEmail, timeoutMs = 15000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await fetch(`${LOCAL_MAILPIT_URL}/api/v1/messages`);
    if (res.ok) {
      const json = await res.json();
      const match = (json.messages || []).find((m) =>
        (m.To || []).some((t) => String(t.Address || '').toLowerCase() === recipientEmail.toLowerCase())
      );
      if (match?.ID) {
        const msgRes = await fetch(`${LOCAL_MAILPIT_URL}/api/v1/message/${match.ID}`);
        return await msgRes.json();
      }
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for Mailpit email to ${recipientEmail}`);
};

const confirmUserViaMailpit = async (client, email) => {
  const msg = await waitForMailpitMessage(email);
  const body = msg.Text || msg.HTML || '';
  const urlMatch = body.match(/https?:\/\/[^\s"'<>]+/i);
  assert.ok(urlMatch, 'Confirmation email must contain verification link');
  const verifyRes = await fetch(urlMatch[0], { redirect: 'manual' });
  const loc = verifyRes.headers.get('location');
  assert.ok(loc, 'Verification link must redirect with PKCE code');
  const code = new URL(loc).searchParams.get('code');
  assert.ok(code, 'Redirect URL must contain PKCE code');
  const { data, error } = await client.auth.exchangeCodeForSession(code);
  assert.equal(error, null);
  return data.session;
};

const registerConfirmedUser = async (prefix, fullName) => {
  const email = `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@smartserve.local`;
  const password = 'ValidPassword123!';
  const client = createPkceClient();
  const { error } = await client.auth.signUp({
    email,
    password,
    options: {
      data: { full_name: fullName },
      emailRedirectTo: 'http://localhost:5173/auth/callback',
    },
  });
  assert.equal(error, null, `signUp failed for ${email}: ${error?.message}`);
  const session = await confirmUserViaMailpit(client, email);
  return { client, email, password, userId: session.user.id, accessToken: session.access_token };
};

let server;
let baseUrl;

test.before(async () => {
  assertLocalUrl('LOCAL_SUPABASE_URL', LOCAL_SUPABASE_URL);
  assertLocalUrl('LOCAL_DATABASE_URL', LOCAL_DB_URL);
  assertLocalUrl('LOCAL_MAILPIT_URL', LOCAL_MAILPIT_URL);
  assert.ok(LOCAL_PUBLISHABLE_KEY, 'LOCAL_SUPABASE_PUBLISHABLE_KEY is required');

  process.env.SUPABASE_URL = LOCAL_SUPABASE_URL;
  process.env.SUPABASE_PUBLISHABLE_KEY = LOCAL_PUBLISHABLE_KEY;
  process.env.CORS_ORIGINS = 'http://localhost:5173';

  const { createApp } = await import('../../src/app.js');
  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  const addr = server.address();
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

test.after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('W-INT-1: Real E2E onboarding -> enter workspace -> create 2nd restaurant -> switch workspace -> logout rejection', async () => {
  const owner = await registerConfirmedUser('p23-owner', 'Rohan Sharma');

  // 1. Create 1st restaurant
  const slug1 = `spice-house-${Date.now()}`;
  const res1 = await fetch(`${baseUrl}/api/restaurants/onboard`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${owner.accessToken}`,
    },
    body: JSON.stringify({
      requestId: randomUUID(),
      ownerFullName: 'Rohan Sharma',
      restaurantName: 'Spice House',
      slug: slug1,
      currency: 'INR',
      timezone: 'Asia/Kolkata',
      taxRatePercent: 5,
    }),
  });
  assert.equal(res1.status, 201);
  const body1 = await res1.json();
  const rest1Id = body1.data.restaurant.id;

  // 2. Enter 1st workspace via GET /api/restaurants/current
  const ws1 = await fetch(`${baseUrl}/api/restaurants/current`, {
    headers: {
      Authorization: `Bearer ${owner.accessToken}`,
      'X-Restaurant-Id': rest1Id,
    },
  });
  assert.equal(ws1.status, 200);
  const ws1Body = await ws1.json();
  assert.equal(ws1Body.data.restaurant.id, rest1Id);
  assert.equal(ws1Body.data.restaurant.slug, slug1);
  assert.equal(ws1Body.data.membership.role, 'owner');
  assert.equal(ws1Body.data.operationalStatus, 'active');

  // 3. Create 2nd restaurant
  const slug2 = `coastal-bistro-${Date.now()}`;
  const res2 = await fetch(`${baseUrl}/api/restaurants/onboard`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${owner.accessToken}`,
    },
    body: JSON.stringify({
      requestId: randomUUID(),
      ownerFullName: 'Rohan Sharma',
      restaurantName: 'Coastal Bistro',
      slug: slug2,
      currency: 'USD',
      timezone: 'America/New_York',
      taxRatePercent: 8.5,
    }),
  });
  assert.equal(res2.status, 201);
  const body2 = await res2.json();
  const rest2Id = body2.data.restaurant.id;

  // 4. Switch to 2nd workspace
  const ws2 = await fetch(`${baseUrl}/api/restaurants/current`, {
    headers: {
      Authorization: `Bearer ${owner.accessToken}`,
      'X-Restaurant-Id': rest2Id,
    },
  });
  assert.equal(ws2.status, 200);
  const ws2Body = await ws2.json();
  assert.equal(ws2Body.data.restaurant.id, rest2Id);
  assert.equal(ws2Body.data.restaurant.name, 'Coastal Bistro');
  assert.equal(ws2Body.data.membership.role, 'owner');

  // 5. GET /api/me reflects both memberships
  const meRes = await fetch(`${baseUrl}/api/me`, {
    headers: { Authorization: `Bearer ${owner.accessToken}` },
  });
  assert.equal(meRes.status, 200);
  const meBody = await meRes.json();
  assert.equal(meBody.data.accountStatus, 'active_with_restaurants');
  assert.equal(meBody.data.memberships.length, 2);

  // 6. Logout revokes session so subsequent calls fail with 401
  const { error: signOutErr } = await owner.client.auth.signOut();
  assert.equal(signOutErr, null);

  const postLogout = await fetch(`${baseUrl}/api/restaurants/current`, {
    headers: {
      Authorization: `Bearer ${owner.accessToken}`,
      'X-Restaurant-Id': rest1Id,
    },
  });
  assert.equal(postLogout.status, 401);
});

test('W-INT-2: All 4 roles, multi-restaurant distinct roles, cross-tenant denial, malformed header, revocation, deactivated profile, and inactive restaurant', async () => {
  const ownerA = await registerConfirmedUser('p23-ownera', 'Owner Alpha');
  const ownerB = await registerConfirmedUser('p23-ownerb', 'Owner Beta');
  const managerUser = await registerConfirmedUser('p23-mgr', 'Manager One');
  const kitchenUser = await registerConfirmedUser('p23-kit', 'Chef One');
  const waiterUser = await registerConfirmedUser('p23-wtr', 'Waiter One');

  // Provision Restaurant A (Owner A) & Restaurant B (Owner B)
  const onboard = async (token, name, slug) => {
    const r = await fetch(`${baseUrl}/api/restaurants/onboard`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        requestId: randomUUID(),
        ownerFullName: 'Venue Owner',
        restaurantName: name,
        slug,
        currency: 'INR',
        timezone: 'Asia/Kolkata',
        taxRatePercent: 5,
      }),
    });
    assert.equal(r.status, 201);
    return (await r.json()).data.restaurant.id;
  };

  const restAId = await onboard(ownerA.accessToken, 'Alpha Kitchen', `alpha-${Date.now()}`);
  const restBId = await onboard(ownerB.accessToken, 'Beta Grill', `beta-${Date.now()}`);

  // Seed active profiles + staff memberships in local PG 17:
  // - managerUser -> manager in A
  // - kitchenUser -> kitchen in A
  // - waiterUser  -> waiter in A
  // - ownerA      -> ALSO kitchen in B (multi-restaurant distinct roles!)
  await runLocalPsql(`
    INSERT INTO public.profiles (id, full_name, is_active) VALUES
      ('${managerUser.userId}', 'Manager One', true),
      ('${kitchenUser.userId}', 'Chef One', true),
      ('${waiterUser.userId}', 'Waiter One', true)
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO public.restaurant_members (restaurant_id, user_id, role, is_active) VALUES
      ('${restAId}', '${managerUser.userId}', 'manager', true),
      ('${restAId}', '${kitchenUser.userId}', 'kitchen', true),
      ('${restAId}', '${waiterUser.userId}', 'waiter', true),
      ('${restBId}', '${ownerA.userId}', 'kitchen', true);
  `);

  const fetchWs = (token, rid) =>
    fetch(`${baseUrl}/api/restaurants/current`, {
      headers: {
        Authorization: `Bearer ${token}`,
        ...(rid !== undefined ? { 'X-Restaurant-Id': rid } : {}),
      },
    });

  // 1. All 4 roles succeed on Restaurant A with exact role
  for (const [label, user, expectedRole] of [
    ['owner', ownerA, 'owner'],
    ['manager', managerUser, 'manager'],
    ['kitchen', kitchenUser, 'kitchen'],
    ['waiter', waiterUser, 'waiter'],
  ]) {
    const r = await fetchWs(user.accessToken, restAId);
    assert.equal(r.status, 200, `${label} should access Restaurant A`);
    const b = await r.json();
    assert.equal(b.data.membership.role, expectedRole);
    assert.equal(b.data.restaurant.id, restAId);
  }

  // 2. Multi-restaurant distinct roles: ownerA is 'owner' in A and 'kitchen' in B
  const ownerAInB = await fetchWs(ownerA.accessToken, restBId);
  assert.equal(ownerAInB.status, 200);
  assert.equal((await ownerAInB.json()).data.membership.role, 'kitchen');

  // 3. Cross-restaurant denial: waiterUser (A only) calling with Restaurant B -> 403
  const crossTenant = await fetchWs(waiterUser.accessToken, restBId);
  assert.equal(crossTenant.status, 403);

  // 4. Missing & malformed X-Restaurant-Id header -> 400
  const missingHdr = await fetchWs(ownerA.accessToken, undefined);
  assert.equal(missingHdr.status, 400);
  const badHdr = await fetchWs(ownerA.accessToken, 'not-a-uuid');
  assert.equal(badHdr.status, 400);

  // 5. Revoked membership -> 403
  await runLocalPsql(`
    UPDATE public.restaurant_members
    SET is_active = false
    WHERE restaurant_id = '${restAId}' AND user_id = '${waiterUser.userId}';
  `);
  const revokedRes = await fetchWs(waiterUser.accessToken, restAId);
  assert.equal(revokedRes.status, 403);

  // 6. Deactivated profile -> 403 (deactivate kitchen membership first to respect M001 guard, then profile)
  await runLocalPsql(`
    UPDATE public.restaurant_members SET is_active = false WHERE user_id = '${kitchenUser.userId}';
    UPDATE public.profiles SET is_active = false WHERE id = '${kitchenUser.userId}';
  `);
  const deactProfileRes = await fetchWs(kitchenUser.accessToken, restAId);
  assert.equal(deactProfileRes.status, 403);

  // 7. Inactive restaurant -> 403 RESTAURANT_INACTIVE even for its active owner
  await runLocalPsql(`UPDATE public.restaurants SET is_active = false WHERE id = '${restBId}';`);
  const inactiveRestRes = await fetchWs(ownerB.accessToken, restBId);
  assert.equal(inactiveRestRes.status, 403);
  const inactiveBody = await inactiveRestRes.json();
  assert.equal(inactiveBody.error?.code, 'RESTAURANT_INACTIVE');
});
