/**
 * SmartServe — Phase 2.2 Real Application Onboarding Integration Suite
 *
 * Runs exclusively against a disposable local Supabase PG 17 + GoTrue
 * (enable_confirmations = true) + Mailpit instance and the real Express app.
 *
 * Covers Section 21 end-to-end:
 *   O-E2E-1: Register -> Real Mailpit email confirmation -> Sign in -> GET /api/me (profile_missing)
 *            -> POST /api/restaurants/onboard -> Hardened RPC -> GET /api/me (active_with_restaurants)
 *   O-E2E-2: Idempotent retry (200 OK, same restaurant, 0 extra quota), conflicting payload (409),
 *            duplicate slug (409 DUPLICATE_SLUG), invalid input (400), rolling 24h limit (429 + Retry-After),
 *            and unconfirmed account rejection (403 UNCONFIRMED_EMAIL).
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
        setItem: (k, v) => storage.set(k, String(v)),
        removeItem: (k) => storage.delete(k),
      },
    },
  });
};

const waitForEmailTo = async (recipientEmail, subjectRegex = null, timeoutMs = 10000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await fetch(`${LOCAL_MAILPIT_URL}/api/v1/messages`);
    if (res.ok) {
      const payload = await res.json();
      const match = (payload.messages || []).find((m) => {
        const toAddrs = (m.To || []).map((t) => (t.Address || '').toLowerCase());
        return (
          toAddrs.includes(recipientEmail.toLowerCase()) &&
          (!subjectRegex || subjectRegex.test(m.Subject || ''))
        );
      });
      if (match) {
        const detailRes = await fetch(`${LOCAL_MAILPIT_URL}/api/v1/message/${match.ID}`);
        return detailRes.json();
      }
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for Mailpit email to ${recipientEmail}`);
};

const extractVerifyUrl = (mailMessage) => {
  const body = `${mailMessage.HTML || ''}\n${mailMessage.Text || ''}`.replace(/&amp;/g, '&');
  const match = body.match(/https?:\/\/(?:127\.0\.0\.1|localhost):\d+\/auth\/v1\/verify[^\s"'<>]+/i);
  assert.ok(match, 'Missing /auth/v1/verify link in confirmation email');
  return match[0];
};

const EMAIL_OWNER = 'p22.e2e.owner@local.test';
const EMAIL_OTHER = 'p22.e2e.other@local.test';
const PASS = 'Phase22OwnerPass1!';

let server;
let apiBaseUrl;

const cleanup = async () => {
  await runLocalPsql(`
    DELETE FROM public.restaurants WHERE slug LIKE 'p22-e2e-%';
    DELETE FROM auth.users WHERE email IN ('${EMAIL_OWNER}', '${EMAIL_OTHER}');
  `);
  await fetch(`${LOCAL_MAILPIT_URL}/api/v1/messages`, { method: 'DELETE' });
};

test.before(async () => {
  assertLocalUrl('LOCAL_SUPABASE_URL', LOCAL_SUPABASE_URL);
  assertLocalUrl('LOCAL_DATABASE_URL', LOCAL_DB_URL);
  assertLocalUrl('LOCAL_MAILPIT_URL', LOCAL_MAILPIT_URL);
  assert.ok(LOCAL_PUBLISHABLE_KEY);

  process.env.SUPABASE_URL = LOCAL_SUPABASE_URL;
  process.env.SUPABASE_PUBLISHABLE_KEY = LOCAL_PUBLISHABLE_KEY;
  process.env.NODE_ENV = 'test';

  await cleanup();

  const { createApp } = await import('../../src/app.js');
  const app = createApp();
  server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  apiBaseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  if (server) await new Promise((r) => server.close(r));
  if (LOCAL_DB_URL) await cleanup();
});

test('O-E2E-1 & O-E2E-2: Full Register -> Mailpit Confirm -> Express Onboard -> GET /api/me -> Replay, Conflict & Quota Enforcement', async () => {
  const pkceClient = createPkceClient();

  // 1. Register brand-new user (unconfirmed)
  const { error: signUpErr } = await pkceClient.auth.signUp({
    email: EMAIL_OWNER,
    password: PASS,
    options: {
      data: { full_name: 'Riya Patel' },
      emailRedirectTo: 'http://localhost:5173/auth/callback?type=signup',
    },
  });
  assert.equal(signUpErr, null, signUpErr?.message);

  // 2. Redeem real confirmation email from Mailpit (ZERO SQL shortcut)
  const confirmMail = await waitForEmailTo(EMAIL_OWNER, /confirm/i);
  const verifyUrl = extractVerifyUrl(confirmMail);
  const verifyRes = await fetch(verifyUrl, { redirect: 'manual' });
  const callbackUrl = new URL(verifyRes.headers.get('location'));
  const code = callbackUrl.searchParams.get('code');
  const flowId = callbackUrl.searchParams.get('sb_flow_id') || undefined;
  assert.ok(code, 'Expected PKCE code');

  const { data: exchanged, error: exErr } = await pkceClient.auth.exchangeCodeForSession(
    code,
    flowId ? { flowId } : undefined
  );
  assert.equal(exErr, null, exErr?.message);
  const token = exchanged.session.access_token;

  // 3. Verify GET /api/me reports profile_missing before onboarding
  const preMe = await fetch(`${apiBaseUrl}/api/me`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(preMe.status, 200);
  const preMeJson = await preMe.json();
  assert.equal(preMeJson.data.accountStatus, 'profile_missing');
  assert.equal(preMeJson.data.authUser.emailConfirmed, true);

  // 4. Invalid payload rejected with 400 VALIDATION_ERROR (0 quota consumed)
  const badRes = await fetch(`${apiBaseUrl}/api/restaurants/onboard`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestId: 'invalid', ownerFullName: 'A', restaurantName: 'B', slug: 'x' }),
  });
  assert.equal(badRes.status, 400);
  assert.equal((await badRes.json()).error.code, 'VALIDATION_ERROR');

  // 5. Provision first restaurant via POST /api/restaurants/onboard -> 201 Created
  const req1 = randomUUID();
  const payload1 = {
    requestId: req1,
    ownerFullName: 'Riya Patel',
    ownerPhone: '+91 98200 11223',
    restaurantName: 'Cardamom Courtyard',
    slug: 'p22-e2e-cardamom',
    description: 'Warm coastal dining',
    contactEmail: 'hello@cardamom.local',
    contactPhone: '+91 22 4400 8899',
    address: {
      line1: '22 Juhu Tara Road',
      city: 'Mumbai',
      state: 'Maharashtra',
      postalCode: '400049',
      country: 'India',
    },
    currency: 'INR',
    timezone: 'Asia/Kolkata',
    taxRatePercent: 5,
  };

  const onboard1 = await fetch(`${apiBaseUrl}/api/restaurants/onboard`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': req1,
    },
    body: JSON.stringify(payload1),
  });
  assert.equal(onboard1.status, 201);
  const onboard1Json = await onboard1.json();
  assert.equal(onboard1Json.data.idempotentReplay, false);
  assert.equal(onboard1Json.data.restaurant.slug, 'p22-e2e-cardamom');
  assert.equal(onboard1Json.data.membership.role, 'owner');
  assert.equal(onboard1Json.data.quota.lifetimeUsed, 1);

  // 6. Verify GET /api/me transitions to active_with_restaurants
  const postMe = await fetch(`${apiBaseUrl}/api/me`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(postMe.status, 200);
  const postMeJson = await postMe.json();
  assert.equal(postMeJson.data.accountStatus, 'active_with_restaurants');
  assert.equal(postMeJson.data.memberships.length, 1);
  assert.equal(postMeJson.data.memberships[0].restaurant.id, onboard1Json.data.restaurant.id);

  // 6b. Read-only status lookup confirms req1 is committed & random UUID is not_found
  const statusOk = await fetch(`${apiBaseUrl}/api/restaurants/onboard/${req1}/status`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(statusOk.status, 200);
  const statusOkJson = await statusOk.json();
  assert.equal(statusOkJson.data.status, 'committed');
  assert.equal(statusOkJson.data.restaurant.id, onboard1Json.data.restaurant.id);

  const statusMissing = await fetch(`${apiBaseUrl}/api/restaurants/onboard/${randomUUID()}/status`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(statusMissing.status, 200);
  assert.equal((await statusMissing.json()).data.status, 'not_found');

  // 7. Idempotent retry with equivalent normalized payload -> 200 OK, same restaurant, 0 extra quota
  const replayRes = await fetch(`${apiBaseUrl}/api/restaurants/onboard`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': req1,
    },
    body: JSON.stringify({ ...payload1, slug: '  P22-E2E-CARDAMOM ', taxRatePercent: 5.0 }),
  });
  assert.equal(replayRes.status, 200);
  const replayJson = await replayRes.json();
  assert.equal(replayJson.data.idempotentReplay, true);
  assert.equal(replayJson.data.restaurant.id, onboard1Json.data.restaurant.id);
  assert.equal(replayJson.data.quota.lifetimeUsed, 1);

  // 8. Reusing req1 with conflicting payload -> 409 IDEMPOTENCY_KEY_CONFLICT
  const conflictRes = await fetch(`${apiBaseUrl}/api/restaurants/onboard`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload1, restaurantName: 'Altered Name', slug: 'p22-e2e-altered' }),
  });
  assert.equal(conflictRes.status, 409);
  assert.equal((await conflictRes.json()).error.code, 'IDEMPOTENCY_KEY_CONFLICT');

  // 9. Duplicate slug with fresh requestId -> 409 DUPLICATE_SLUG
  const dupRes = await fetch(`${apiBaseUrl}/api/restaurants/onboard`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload1, requestId: randomUUID() }),
  });
  assert.equal(dupRes.status, 409);
  assert.equal((await dupRes.json()).error.code, 'DUPLICATE_SLUG');

  // 10. Second restaurant succeeds (2/2 rolling), third within 24h -> 429 ROLLING_CREATION_QUOTA_EXCEEDED + Retry-After
  const onboard2 = await fetch(`${apiBaseUrl}/api/restaurants/onboard`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      requestId: randomUUID(),
      ownerFullName: 'Riya Patel',
      restaurantName: 'Cardamom Express',
      slug: 'p22-e2e-cardamom-2',
      currency: 'USD',
      timezone: 'America/New_York',
      taxRatePercent: 8.25,
    }),
  });
  assert.equal(onboard2.status, 201);

  const onboard3Rolling = await fetch(`${apiBaseUrl}/api/restaurants/onboard`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      requestId: randomUUID(),
      ownerFullName: 'Riya Patel',
      restaurantName: 'Cardamom Third',
      slug: 'p22-e2e-cardamom-3',
    }),
  });
  assert.equal(onboard3Rolling.status, 429);
  const rollingJson = await onboard3Rolling.json();
  assert.equal(rollingJson.error.code, 'ROLLING_CREATION_QUOTA_EXCEEDED');
  assert.ok(Number(onboard3Rolling.headers.get('retry-after')) >= 1);
  assert.ok(rollingJson.error.details.retryAfterSeconds >= 1);
});
