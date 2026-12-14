/**
 * SmartServe — Phase 3 Owner Dashboard & Restaurant Settings Real Local Supabase Integration Suite
 *
 * Runs exclusively against disposable local Supabase PG 17 + GoTrue + Mailpit (Migrations 001–004).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const LOCAL_SUPABASE_URL = process.env.LOCAL_SUPABASE_URL || '';
const LOCAL_PUBLISHABLE_KEY = process.env.LOCAL_SUPABASE_PUBLISHABLE_KEY || '';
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

const registerConfirmedUser = async (prefix, fullName) => {
  const email = `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@smartserve.local`;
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
  assert.equal(error, null, error?.message);
  const msg = await waitForMailpitMessage(email);
  const urlMatch = (msg.Text || msg.HTML || '').match(/https?:\/\/[^\s"'<>]+/i);
  assert.ok(urlMatch);
  const verifyRes = await fetch(urlMatch[0], { redirect: 'manual' });
  const code = new URL(verifyRes.headers.get('location')).searchParams.get('code');
  const { data, error: exErr } = await client.auth.exchangeCodeForSession(code);
  assert.equal(exErr, null, exErr?.message);
  return { email, userId: data.session.user.id, token: data.session.access_token };
};

let server;
let baseUrl;

test.before(async () => {
  assertLocalUrl('LOCAL_SUPABASE_URL', LOCAL_SUPABASE_URL);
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
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('P3-E2E: Owner & Manager dashboard metrics, Kitchen/Waiter denial, Owner-only settings persistence, optimistic conflict, and cross-tenant isolation', async () => {
  const ownerA = await registerConfirmedUser('p3-own-a', 'Meera Owner');
  const ownerB = await registerConfirmedUser('p3-own-b', 'Arjun Other');
  const manager = await registerConfirmedUser('p3-mgr', 'Rohan Manager');
  const kitchen = await registerConfirmedUser('p3-kit', 'Kiran Chef');

  // 1. Onboard Venue A (Owner A) & Venue B (Owner B)
  const obA = await fetch(`${baseUrl}/api/restaurants/onboard`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerA.token}` },
    body: JSON.stringify({
      requestId: randomUUID(),
      ownerFullName: 'Meera Owner',
      restaurantName: 'Terracotta Table',
      slug: `terracotta-table-${Date.now()}`,
      currency: 'INR',
      timezone: 'Asia/Kolkata',
      taxRatePercent: 5,
    }),
  });
  assert.equal(obA.status, 201);
  const restAId = (await obA.json()).data.restaurant.id;

  const obB = await fetch(`${baseUrl}/api/restaurants/onboard`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerB.token}` },
    body: JSON.stringify({
      requestId: randomUUID(),
      ownerFullName: 'Arjun Other',
      restaurantName: 'Coastal House',
      slug: `coastal-house-${Date.now()}`,
      currency: 'USD',
      timezone: 'America/New_York',
      taxRatePercent: 8,
    }),
  });
  assert.equal(obB.status, 201);

  // 2. Invite & accept Manager & Kitchen into Venue A, plus 1 pending invite
  const invMgr = await (
    await fetch(`${baseUrl}/api/restaurants/invitations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerA.token}`, 'X-Restaurant-Id': restAId },
      body: JSON.stringify({ email: manager.email, role: 'manager' }),
    })
  ).json();
  assert.equal(
    (
      await fetch(`${baseUrl}/api/invitations/accept`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${manager.token}` },
        body: JSON.stringify({ token: invMgr.data.token }),
      })
    ).status,
    201
  );

  const invKit = await (
    await fetch(`${baseUrl}/api/restaurants/invitations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerA.token}`, 'X-Restaurant-Id': restAId },
      body: JSON.stringify({ email: kitchen.email, role: 'kitchen' }),
    })
  ).json();
  assert.equal(
    (
      await fetch(`${baseUrl}/api/invitations/accept`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${kitchen.token}` },
        body: JSON.stringify({ token: invKit.data.token }),
      })
    ).status,
    201
  );

  await fetch(`${baseUrl}/api/restaurants/invitations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerA.token}`, 'X-Restaurant-Id': restAId },
    body: JSON.stringify({ email: 'pending-waiter@smartserve.local', role: 'waiter' }),
  });

  // 3. Owner & Manager fetch genuine metrics; Kitchen & Owner B denied (403)
  const ownerDashRes = await fetch(`${baseUrl}/api/restaurants/dashboard`, {
    headers: { Authorization: `Bearer ${ownerA.token}`, 'X-Restaurant-Id': restAId },
  });
  assert.equal(ownerDashRes.status, 200);
  const ownerDash = (await ownerDashRes.json()).data;
  assert.equal(ownerDash.metrics.activeTeamCount, 3);
  assert.equal(ownerDash.metrics.ownerCount, 1);
  assert.equal(ownerDash.metrics.managerCount, 1);
  assert.equal(ownerDash.metrics.kitchenCount, 1);
  assert.equal(ownerDash.metrics.waiterCount, 0);
  assert.equal(ownerDash.metrics.pendingInvitationsCount, 1);
  assert.equal(ownerDash.restaurant.settingsVersion, 1);
  assert.ok(ownerDash.recentActivity.length >= 1);

  const mgrDashRes = await fetch(`${baseUrl}/api/restaurants/dashboard`, {
    headers: { Authorization: `Bearer ${manager.token}`, 'X-Restaurant-Id': restAId },
  });
  assert.equal(mgrDashRes.status, 200);

  const kitDashRes = await fetch(`${baseUrl}/api/restaurants/dashboard`, {
    headers: { Authorization: `Bearer ${kitchen.token}`, 'X-Restaurant-Id': restAId },
  });
  assert.equal(kitDashRes.status, 403);

  const crossDashRes = await fetch(`${baseUrl}/api/restaurants/dashboard`, {
    headers: { Authorization: `Bearer ${ownerB.token}`, 'X-Restaurant-Id': restAId },
  });
  assert.equal(crossDashRes.status, 403);

  // 4. Manager & Kitchen & Owner B denied settings PATCH
  for (const actorToken of [manager.token, kitchen.token, ownerB.token]) {
    const res = await fetch(`${baseUrl}/api/restaurants/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${actorToken}`, 'X-Restaurant-Id': restAId },
      body: JSON.stringify({
        settingsVersion: 1,
        name: 'Unauthorized Edit',
        currency: 'INR',
        timezone: 'Asia/Kolkata',
        taxRatePercent: 5,
      }),
    });
    assert.equal(res.status, 403);
  }

  // 5. Forbidden field rejected (400 FORBIDDEN_SETTINGS_FIELD)
  const badFieldRes = await fetch(`${baseUrl}/api/restaurants/settings`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerA.token}`, 'X-Restaurant-Id': restAId },
    body: JSON.stringify({
      settingsVersion: 1,
      name: 'Terracotta Table',
      slug: 'hacked-slug',
      currency: 'INR',
      timezone: 'Asia/Kolkata',
      taxRatePercent: 5,
    }),
  });
  assert.equal(badFieldRes.status, 400);
  assert.equal((await badFieldRes.json()).error.code, 'FORBIDDEN_SETTINGS_FIELD');

  // 6. Owner A updates business profile & preferences -> persists and increments settingsVersion 1 -> 2
  const patchRes = await fetch(`${baseUrl}/api/restaurants/settings`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerA.token}`, 'X-Restaurant-Id': restAId },
    body: JSON.stringify({
      settingsVersion: 1,
      name: 'Terracotta Table Bistro',
      description: 'Seasonal hearth cooking and botanical dining room.',
      contactEmail: 'reservations@terracottatable.test',
      contactPhone: '+91 98200 54321',
      address: {
        line1: '18 Kala Ghoda Lane',
        city: 'Mumbai',
        state: 'Maharashtra',
        postalCode: '400001',
        country: 'India',
      },
      currency: 'INR',
      timezone: 'Asia/Kolkata',
      taxRatePercent: 5.5,
    }),
  });
  assert.equal(patchRes.status, 200);
  const patched = (await patchRes.json()).data.restaurant;
  assert.equal(patched.settingsVersion, 2);
  assert.equal(patched.name, 'Terracotta Table Bistro');
  assert.equal(patched.taxRatePercent, 5.5);

  // Verify persistence & 100% readiness on fresh GET /api/restaurants/dashboard
  const dashAfter = (
    await (
      await fetch(`${baseUrl}/api/restaurants/dashboard`, {
        headers: { Authorization: `Bearer ${ownerA.token}`, 'X-Restaurant-Id': restAId },
      })
    ).json()
  ).data;
  assert.equal(dashAfter.restaurant.name, 'Terracotta Table Bistro');
  assert.equal(dashAfter.restaurant.settingsVersion, 2);
  assert.equal(dashAfter.readiness.percent, 100);

  // 7. Stale settingsVersion=1 rejected with 409 SETTINGS_VERSION_CONFLICT
  const staleRes = await fetch(`${baseUrl}/api/restaurants/settings`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerA.token}`, 'X-Restaurant-Id': restAId },
    body: JSON.stringify({
      settingsVersion: 1,
      name: 'Stale Overwrite Attempt',
      currency: 'INR',
      timezone: 'Asia/Kolkata',
      taxRatePercent: 5,
    }),
  });
  assert.equal(staleRes.status, 409);
  assert.equal((await staleRes.json()).error.code, 'SETTINGS_VERSION_CONFLICT');
});
