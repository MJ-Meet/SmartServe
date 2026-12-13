/**
 * SmartServe — Phase 2.4 Staff Identity, Invitations & Permissions E2E Integration Suite (Section 37)
 *
 * Runs exclusively against disposable local Supabase PG 17 + GoTrue (enable_confirmations = true) + Mailpit.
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

test('P24-E2E: Full Owner -> Manager -> Kitchen invitation, role update, revocation, replacement, and cross-restaurant isolation', async () => {
  const owner = await registerConfirmedUser('p24-owner', 'Priya Owner');
  const manager = await registerConfirmedUser('p24-mgr', 'Kabir Manager');
  const kitchen = await registerConfirmedUser('p24-kit', 'Dev Chef');

  // 1. Owner creates Restaurant 1 & enters workspace
  const r1Onboard = await fetch(`${baseUrl}/api/restaurants/onboard`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.token}` },
    body: JSON.stringify({
      requestId: randomUUID(),
      ownerFullName: 'Priya Owner',
      restaurantName: 'Spice Courtyard',
      slug: `spice-courtyard-${Date.now()}`,
      currency: 'INR',
      timezone: 'Asia/Kolkata',
      taxRatePercent: 5,
    }),
  });
  assert.equal(r1Onboard.status, 201);
  const rest1Id = (await r1Onboard.json()).data.restaurant.id;

  // 2. Owner invites Manager
  const invMgrRes = await fetch(`${baseUrl}/api/restaurants/invitations`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${owner.token}`,
      'X-Restaurant-Id': rest1Id,
    },
    body: JSON.stringify({ email: manager.email, role: 'manager' }),
  });
  assert.equal(invMgrRes.status, 201);
  const invMgrToken = (await invMgrRes.json()).data.token;

  // 3. Wrong user (Kitchen) cannot accept Manager's invitation -> 403 INVITATION_EMAIL_MISMATCH
  const wrongAccept = await fetch(`${baseUrl}/api/invitations/accept`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${kitchen.token}` },
    body: JSON.stringify({ token: invMgrToken }),
  });
  assert.equal(wrongAccept.status, 403);
  assert.equal((await wrongAccept.json()).error.code, 'INVITATION_EMAIL_MISMATCH');

  // 4. Manager accepts invitation (provisions profile atomically, zero restaurant creation quota consumed)
  const mgrAccept = await fetch(`${baseUrl}/api/invitations/accept`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${manager.token}` },
    body: JSON.stringify({ token: invMgrToken }),
  });
  assert.equal(mgrAccept.status, 201);
  const mgrAcceptJson = await mgrAccept.json();
  assert.equal(mgrAcceptJson.data.membership.role, 'manager');
  assert.equal(mgrAcceptJson.data.profileProvisioned, true);

  // Manager enters workspace & sees 'manager' role
  const mgrWs = await fetch(`${baseUrl}/api/restaurants/current`, {
    headers: { Authorization: `Bearer ${manager.token}`, 'X-Restaurant-Id': rest1Id },
  });
  assert.equal(mgrWs.status, 200);
  assert.equal((await mgrWs.json()).data.membership.role, 'manager');

  // 5. Manager CANNOT invite another manager -> 403
  const mgrEscalation = await fetch(`${baseUrl}/api/restaurants/invitations`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${manager.token}`,
      'X-Restaurant-Id': rest1Id,
    },
    body: JSON.stringify({ email: 'another-mgr@smartserve.local', role: 'manager' }),
  });
  assert.equal(mgrEscalation.status, 403);

  // 6. Manager invites Kitchen staff -> then replaces link -> old token rejected, new token accepted!
  const invKitRes = await fetch(`${baseUrl}/api/restaurants/invitations`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${manager.token}`,
      'X-Restaurant-Id': rest1Id,
    },
    body: JSON.stringify({ email: kitchen.email, role: 'kitchen' }),
  });
  assert.equal(invKitRes.status, 201);
  const invKitBody = (await invKitRes.json()).data;

  const repKitRes = await fetch(
    `${baseUrl}/api/restaurants/invitations/${invKitBody.invitation.id}/replace`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${manager.token}`, 'X-Restaurant-Id': rest1Id },
    }
  );
  assert.equal(repKitRes.status, 201);
  const newKitToken = (await repKitRes.json()).data.token;

  const oldTokenAttempt = await fetch(`${baseUrl}/api/invitations/accept`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${kitchen.token}` },
    body: JSON.stringify({ token: invKitBody.token }),
  });
  assert.equal(oldTokenAttempt.status, 410);
  assert.equal((await oldTokenAttempt.json()).error.code, 'INVITATION_REVOKED');

  const kitAccept = await fetch(`${baseUrl}/api/invitations/accept`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${kitchen.token}` },
    body: JSON.stringify({ token: newKitToken }),
  });
  assert.equal(kitAccept.status, 201);
  const kitMembershipId = (await kitAccept.json()).data.membership.id;

  // 7. Kitchen staff accesses workspace with role='kitchen' but is denied Team directory (403)
  const kitWs = await fetch(`${baseUrl}/api/restaurants/current`, {
    headers: { Authorization: `Bearer ${kitchen.token}`, 'X-Restaurant-Id': rest1Id },
  });
  assert.equal(kitWs.status, 200);
  assert.equal((await kitWs.json()).data.membership.role, 'kitchen');

  const kitTeamDenied = await fetch(`${baseUrl}/api/restaurants/team`, {
    headers: { Authorization: `Bearer ${kitchen.token}`, 'X-Restaurant-Id': rest1Id },
  });
  assert.equal(kitTeamDenied.status, 403);

  // 8. Owner updates Kitchen -> Waiter, then revokes membership -> Waiter immediately loses access!
  const rolePatch = await fetch(`${baseUrl}/api/restaurants/team/${kitMembershipId}/role`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${owner.token}`,
      'X-Restaurant-Id': rest1Id,
    },
    body: JSON.stringify({ role: 'waiter' }),
  });
  assert.equal(rolePatch.status, 200);
  assert.equal((await rolePatch.json()).data.role, 'waiter');

  const revokeMem = await fetch(`${baseUrl}/api/restaurants/team/${kitMembershipId}/revoke`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${owner.token}`, 'X-Restaurant-Id': rest1Id },
  });
  assert.equal(revokeMem.status, 200);

  const revokedWs = await fetch(`${baseUrl}/api/restaurants/current`, {
    headers: { Authorization: `Bearer ${kitchen.token}`, 'X-Restaurant-Id': rest1Id },
  });
  assert.equal(revokedWs.status, 403);

  // 8b. Phase 2.4.1 — Replaying an already-accepted invitation AFTER membership revocation
  //     MUST fail with 409 INVITATION_ALREADY_ACCEPTED and NEVER reactivate membership!
  const replayAfterRevoke = await fetch(`${baseUrl}/api/invitations/accept`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${kitchen.token}` },
    body: JSON.stringify({ token: newKitToken }),
  });
  assert.equal(replayAfterRevoke.status, 409);
  assert.equal((await replayAfterRevoke.json()).error.code, 'INVITATION_ALREADY_ACCEPTED');

  // 8c. Phase 2.4.1 — Safe idempotent replay for an ACTIVE recipient (simulating lost response + retry)
  const mgrReplay = await fetch(`${baseUrl}/api/invitations/accept`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${manager.token}` },
    body: JSON.stringify({ token: invMgrToken }),
  });
  assert.equal(mgrReplay.status, 200);
  const mgrReplayJson = await mgrReplay.json();
  assert.equal(mgrReplayJson.data.idempotentReplay, true);
  assert.equal(mgrReplayJson.data.membership.role, 'manager');

  // 9. Owner creates Restaurant 2 -> Restaurant 2 team directory is strictly isolated (only Owner!)
  const r2Onboard = await fetch(`${baseUrl}/api/restaurants/onboard`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.token}` },
    body: JSON.stringify({
      requestId: randomUUID(),
      ownerFullName: 'Priya Owner',
      restaurantName: 'Harbor Grill',
      slug: `harbor-grill-${Date.now()}`,
      currency: 'USD',
      timezone: 'America/New_York',
      taxRatePercent: 8,
    }),
  });
  assert.equal(r2Onboard.status, 201);
  const rest2Id = (await r2Onboard.json()).data.restaurant.id;

  const rest2Team = await fetch(`${baseUrl}/api/restaurants/team`, {
    headers: { Authorization: `Bearer ${owner.token}`, 'X-Restaurant-Id': rest2Id },
  });
  assert.equal(rest2Team.status, 200);
  const rest2TeamJson = await rest2Team.json();
  assert.equal(rest2TeamJson.data.counts.active, 1);
  assert.equal(rest2TeamJson.data.members[0].userId, owner.userId);
});
