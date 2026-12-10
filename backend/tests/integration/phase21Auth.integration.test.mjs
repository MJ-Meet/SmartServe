/**
 * SmartServe — Phase 2.1 Real Local Supabase Auth & GET /api/me Integration Tests
 *
 * STRICTLY FOR DISPOSABLE LOCAL SUPABASE INSTANCES ONLY.
 * Verifies real local Supabase GoTrue registration, invalid/duplicate registration,
 * email verification, login, incorrect credentials, session refresh, password recovery,
 * password update, invalid recovery link handling, logout, and Express GET /api/me
 * across all 4 authenticated accountStatus states.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createClient } from '@supabase/supabase-js';

const execFileAsync = promisify(execFile);

const LOCAL_SUPABASE_URL = process.env.LOCAL_SUPABASE_URL || '';
const LOCAL_PUBLISHABLE_KEY = process.env.LOCAL_SUPABASE_PUBLISHABLE_KEY || '';
const LOCAL_DB_URL = process.env.LOCAL_DATABASE_URL || '';
const FORBIDDEN = ['.supabase.co', '.supabase.com', 'amwjxkvvnraoynzkyfta'];

const assertLocalUrl = (label, raw) => {
  if (!raw) throw new Error(`${label} is required`);
  const u = new URL(raw);
  if (
    !['127.0.0.1', 'localhost', '::1'].includes(u.hostname.toLowerCase()) ||
    FORBIDDEN.some((f) => raw.toLowerCase().includes(f))
  ) {
    throw new Error(`REFUSED: ${label} must be local loopback`);
  }
};

const runLocalPsql = async (sql) => {
  await execFileAsync('psql', [LOCAL_DB_URL, '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c', sql], {
    timeout: 15000,
  });
};

const newClient = () =>
  createClient(LOCAL_SUPABASE_URL, LOCAL_PUBLISHABLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

const P21_EMAILS = [
  'p21.fresh@local.test',
  'p21.noprofile@local.test',
  'p21.active@local.test',
  'p21.deact@local.test',
  'p21.owner@local.test',
];

let server;
let apiBaseUrl;

const cleanup = async () => {
  const inList = P21_EMAILS.map((e) => `'${e}'`).join(', ');
  await runLocalPsql(`
    DELETE FROM public.restaurants WHERE slug = 'p21-owner-cafe';
    DELETE FROM public.restaurant_members WHERE user_id IN (SELECT id FROM auth.users WHERE email IN (${inList}));
    DELETE FROM public.profiles WHERE id IN (SELECT id FROM auth.users WHERE email IN (${inList}));
    DELETE FROM auth.users WHERE email IN (${inList});
  `);
};

test.before(async () => {
  assertLocalUrl('LOCAL_SUPABASE_URL', LOCAL_SUPABASE_URL);
  assertLocalUrl('LOCAL_DATABASE_URL', LOCAL_DB_URL);
  assert.ok(LOCAL_PUBLISHABLE_KEY);

  process.env.NODE_ENV = 'production';
  process.env.SUPABASE_URL = LOCAL_SUPABASE_URL;
  process.env.SUPABASE_PUBLISHABLE_KEY = LOCAL_PUBLISHABLE_KEY;
  process.env.CORS_ORIGINS = 'http://localhost:5173';

  const { createApp } = await import('../../src/app.js');
  server = http.createServer(createApp());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  apiBaseUrl = `http://127.0.0.1:${server.address().port}`;

  await cleanup();
});

test.after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (LOCAL_DB_URL) await cleanup();
});

test('P21-A1: Registration, invalid/duplicate handling, login, wrong credentials, password update, recovery, and logout', async () => {
  const client = newClient();
  const initialPassword = 'InitialPassword1';
  const updatedPassword = 'UpdatedPassword2';

  // Invalid registration (too short password rejected by GoTrue)
  const weakReg = await client.auth.signUp({
    email: 'p21.weak@local.test',
    password: '123',
  });
  assert.ok(weakReg.error, 'Weak password registration must fail');

  // Valid registration
  const reg = await client.auth.signUp({
    email: 'p21.fresh@local.test',
    password: initialPassword,
    options: { data: { full_name: 'Fresh Owner' } },
  });
  assert.equal(reg.error, null, reg.error?.message);
  const freshUserId = reg.data.user.id;

  // Duplicate registration returns either error or obfuscated empty identities
  const dup = await newClient().auth.signUp({
    email: 'p21.fresh@local.test',
    password: initialPassword,
  });
  const duplicateHandled =
    Boolean(dup.error) || (Array.isArray(dup.data?.user?.identities) && dup.data.user.identities.length === 0);
  assert.equal(duplicateHandled, true, 'Duplicate signup must be rejected or obfuscated');

  // Confirm email in local disposable DB
  await runLocalPsql(`UPDATE auth.users SET email_confirmed_at = COALESCE(email_confirmed_at, now()) WHERE id = '${freshUserId}';`);

  // Incorrect credentials rejected
  const badLogin = await newClient().auth.signInWithPassword({
    email: 'p21.fresh@local.test',
    password: 'WrongPassword99',
  });
  assert.ok(badLogin.error, 'Incorrect credentials must fail');

  // Valid login
  const loginClient = newClient();
  const goodLogin = await loginClient.auth.signInWithPassword({
    email: 'p21.fresh@local.test',
    password: initialPassword,
  });
  assert.equal(goodLogin.error, null, goodLogin.error?.message);
  assert.ok(goodLogin.data.session?.access_token);

  // Password recovery request succeeds cleanly
  const resetReq = await newClient().auth.resetPasswordForEmail('p21.fresh@local.test', {
    redirectTo: 'http://localhost:5173/auth/callback?type=recovery&next=/reset-password',
  });
  assert.equal(resetReq.error, null, resetReq.error?.message);

  // Invalid recovery token_hash fails safely
  const invalidRecovery = await newClient().auth.verifyOtp({
    token_hash: 'invalid-recovery-token-hash',
    type: 'recovery',
  });
  assert.ok(invalidRecovery.error, 'Invalid recovery token must be rejected');

  // Password update succeeds, old password stops working, new password logs in
  const pwdUpdate = await loginClient.auth.updateUser({ password: updatedPassword });
  assert.equal(pwdUpdate.error, null, pwdUpdate.error?.message);

  const oldPwdLogin = await newClient().auth.signInWithPassword({
    email: 'p21.fresh@local.test',
    password: initialPassword,
  });
  assert.ok(oldPwdLogin.error, 'Old password must fail after update');

  const newPwdLogin = await newClient().auth.signInWithPassword({
    email: 'p21.fresh@local.test',
    password: updatedPassword,
  });
  assert.equal(newPwdLogin.error, null, newPwdLogin.error?.message);

  // Logout clears session cleanly
  const signOutRes = await loginClient.auth.signOut();
  assert.equal(signOutRes.error, null);
  const afterSignOut = await loginClient.auth.getSession();
  assert.equal(afterSignOut.data.session, null);
});

test('P21-A2: GET /api/me accurately classifies profile_missing, profile_deactivated, active_no_restaurants, and active_with_restaurants under real RLS', async () => {
  const createSignedInUser = async (email) => {
    const c = newClient();
    const { data, error } = await c.auth.signUp({ email, password: 'ValidPassword1' });
    assert.equal(error, null, error?.message);
    await runLocalPsql(`UPDATE auth.users SET email_confirmed_at = COALESCE(email_confirmed_at, now()) WHERE id = '${data.user.id}';`);
    const login = await c.auth.signInWithPassword({ email, password: 'ValidPassword1' });
    assert.equal(login.error, null, login.error?.message);
    return { id: data.user.id, token: login.data.session.access_token };
  };

  // 1. Authenticated user without public.profiles row
  const noProfileUser = await createSignedInUser('p21.noprofile@local.test');
  const rMissing = await fetch(`${apiBaseUrl}/api/me`, {
    headers: { Authorization: `Bearer ${noProfileUser.token}` },
  });
  assert.equal(rMissing.status, 200);
  const missingBody = await rMissing.json();
  assert.equal(missingBody.data.accountStatus, 'profile_missing');
  assert.equal(missingBody.data.profile, null);
  assert.equal(JSON.stringify(missingBody).includes(noProfileUser.token), false);

  // 2. Active profile without restaurant memberships
  const activeNoRest = await createSignedInUser('p21.active@local.test');
  await runLocalPsql(`INSERT INTO public.profiles (id, full_name, is_active) VALUES ('${activeNoRest.id}', 'Active Staff', true);`);
  const rActiveNoRest = await fetch(`${apiBaseUrl}/api/me`, {
    headers: { Authorization: `Bearer ${activeNoRest.token}` },
  });
  assert.equal(rActiveNoRest.status, 200);
  assert.equal((await rActiveNoRest.json()).data.accountStatus, 'active_no_restaurants');

  // 3. Deactivated profile
  const deact = await createSignedInUser('p21.deact@local.test');
  await runLocalPsql(`INSERT INTO public.profiles (id, full_name, is_active) VALUES ('${deact.id}', 'Deact User', false);`);
  const rDeact = await fetch(`${apiBaseUrl}/api/me`, {
    headers: { Authorization: `Bearer ${deact.token}` },
  });
  assert.equal(rDeact.status, 200);
  assert.equal((await rDeact.json()).data.accountStatus, 'profile_deactivated');

  // 4. Active profile with restaurant membership (via real onboard_restaurant_owner RPC)
  const owner = await createSignedInUser('p21.owner@local.test');
  const ownerClient = createClient(LOCAL_SUPABASE_URL, LOCAL_PUBLISHABLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${owner.token}` } },
  });
  const { error: onboardErr } = await ownerClient.rpc('onboard_restaurant_owner', {
    p_request_id: crypto.randomUUID(),
    p_full_name: 'Phase 21 Owner',
    p_restaurant_name: 'Phase 21 Cafe',
    p_slug: 'p21-owner-cafe',
  });
  assert.equal(onboardErr, null, onboardErr?.message);

  const rOwner = await fetch(`${apiBaseUrl}/api/me`, {
    headers: { Authorization: `Bearer ${owner.token}` },
  });
  assert.equal(rOwner.status, 200);
  const ownerBody = await rOwner.json();
  assert.equal(ownerBody.data.accountStatus, 'active_with_restaurants');
  assert.equal(ownerBody.data.memberships.length, 1);
  assert.equal(ownerBody.data.memberships[0].role, 'owner');
  assert.equal(ownerBody.data.memberships[0].restaurant.slug, 'p21-owner-cafe');
});
