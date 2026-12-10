/**
 * SmartServe — Phase 2.1.1 Real Email Confirmation & Password Recovery Integration Tests
 *
 * STRICTLY FOR DISPOSABLE LOCAL SUPABASE INSTANCES WITH:
 *   - auth.email.enable_confirmations = true
 *   - local Mailpit SMTP enabled (default http://127.0.0.1:54324)
 *
 * ZERO direct SQL email_confirmed_at shortcuts and ZERO normal-login substitutions:
 *   E1. Full real email confirmation flow via Mailpit + PKCE code exchange + consumed/invalid link denial
 *   E2. Full real password recovery flow via Mailpit + preserved recovery callback params +
 *       PKCE recovery redemption + password update + old/new login check + consumed link denial
 */

import test from 'node:test';
import assert from 'node:assert/strict';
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
  await execFileAsync('psql', [LOCAL_DB_URL, '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c', sql], {
    timeout: 15000,
  });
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

const clearMailpit = async () => {
  await fetch(`${LOCAL_MAILPIT_URL}/api/v1/messages`, { method: 'DELETE' });
};

const waitForEmailTo = async (recipientEmail, subjectRegex = null, timeoutMs = 10000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await fetch(`${LOCAL_MAILPIT_URL}/api/v1/messages`);
    if (res.ok) {
      const payload = await res.json();
      const messages = payload.messages || [];
      const match = messages.find((m) => {
        const toAddrs = (m.To || []).map((t) => (t.Address || '').toLowerCase());
        const matchesRecipient = toAddrs.includes(recipientEmail.toLowerCase());
        const matchesSubject = !subjectRegex || subjectRegex.test(m.Subject || '');
        return matchesRecipient && matchesSubject;
      });
      if (match) {
        const detailRes = await fetch(`${LOCAL_MAILPIT_URL}/api/v1/message/${match.ID}`);
        return detailRes.json();
      }
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for email to ${recipientEmail} in Mailpit`);
};

const extractVerifyUrl = (mailMessage) => {
  const body = `${mailMessage.HTML || ''}\n${mailMessage.Text || ''}`;
  const decoded = body.replace(/&amp;/g, '&');
  const match = decoded.match(/https?:\/\/(?:127\.0\.0\.1|localhost):\d+\/auth\/v1\/verify[^\s"'<>]+/i);
  assert.ok(match, `Could not find /auth/v1/verify link in Mailpit email body: ${body.slice(0, 300)}`);
  return match[0];
};

const EMAIL_USER = 'mailpit.flow@local.test';
const INITIAL_PASSWORD = 'ConfirmFlowPass1!';
const RECOVERED_PASSWORD = 'RecoveredFlowPass2!';

const cleanup = async () => {
  await runLocalPsql(`DELETE FROM auth.users WHERE email = '${EMAIL_USER}';`);
  await clearMailpit();
};

test.before(async () => {
  assertLocalUrl('LOCAL_SUPABASE_URL', LOCAL_SUPABASE_URL);
  assertLocalUrl('LOCAL_DATABASE_URL', LOCAL_DB_URL);
  assertLocalUrl('LOCAL_MAILPIT_URL', LOCAL_MAILPIT_URL);
  assert.ok(LOCAL_PUBLISHABLE_KEY, 'LOCAL_SUPABASE_PUBLISHABLE_KEY is required');

  const mpRes = await fetch(`${LOCAL_MAILPIT_URL}/api/v1/messages`);
  assert.equal(mpRes.ok, true, 'Local Mailpit API must be reachable on LOCAL_MAILPIT_URL');

  await cleanup();
});

test.after(async () => {
  if (LOCAL_DB_URL) await cleanup();
});

test('E1: Real email confirmation via Mailpit (unconfirmed login blocked -> real link redeemed -> login works -> reuse denied)', async () => {
  const signupClient = createPkceClient();

  // 1. Register new account with email confirmation enabled (NO SQL update)
  const { data: signUpData, error: signUpErr } = await signupClient.auth.signUp({
    email: EMAIL_USER,
    password: INITIAL_PASSWORD,
    options: {
      data: { full_name: 'Mailpit Confirm User' },
      emailRedirectTo: 'http://localhost:5173/auth/callback?type=signup',
    },
  });
  assert.equal(signUpErr, null, signUpErr?.message);
  assert.equal(signUpData.session, null, 'Unconfirmed account must not receive an active session');

  // 2. Confirm login fails BEFORE clicking confirmation email
  const preConfirmLogin = await createPkceClient().auth.signInWithPassword({
    email: EMAIL_USER,
    password: INITIAL_PASSWORD,
  });
  assert.ok(preConfirmLogin.error, 'Login before email verification must fail');
  assert.match(preConfirmLogin.error.message, /email not confirmed/i);

  // 3. Retrieve actual confirmation email from local Mailpit
  const confirmMail = await waitForEmailTo(EMAIL_USER, /confirm/i);
  const verifyLink = extractVerifyUrl(confirmMail);

  // 4. Redeem real confirmation link against GoTrue & capture callback redirect
  const verifyRes = await fetch(verifyLink, { redirect: 'manual' });
  const redirectLocation = verifyRes.headers.get('location');
  assert.ok(redirectLocation, `Expected redirect Location header from ${verifyLink}`);
  const callbackUrl = new URL(redirectLocation);
  assert.equal(callbackUrl.pathname, '/auth/callback');
  assert.equal(callbackUrl.searchParams.get('type'), 'signup');

  const code = callbackUrl.searchParams.get('code');
  assert.ok(code, `Expected PKCE authorization code in callback redirect: ${redirectLocation}`);

  const flowId = callbackUrl.searchParams.get('sb_flow_id') || undefined;
  const { data: exchanged, error: exchangeErr } = await signupClient.auth.exchangeCodeForSession(
    code,
    flowId ? { flowId } : undefined
  );
  assert.equal(exchangeErr, null, exchangeErr?.message);
  assert.ok(exchanged.session?.access_token);
  assert.notEqual(
    exchanged.redirectType,
    'recovery',
    'Real signup PKCE exchange must never classify as recovery'
  );
  assert.ok(exchanged.session.user.email_confirmed_at, 'email_confirmed_at must be populated by real verification');
  const signupJwtPayload = JSON.parse(
    Buffer.from(exchanged.session.access_token.split('.')[1], 'base64url').toString('utf8')
  );
  assert.ok(
    typeof signupJwtPayload.session_id === 'string' && signupJwtPayload.session_id.length > 0,
    'Real Supabase session JWT must include a non-empty session_id claim'
  );

  // 5. Login now succeeds cleanly
  const postConfirmLogin = await createPkceClient().auth.signInWithPassword({
    email: EMAIL_USER,
    password: INITIAL_PASSWORD,
  });
  assert.equal(postConfirmLogin.error, null, postConfirmLogin.error?.message);
  assert.ok(postConfirmLogin.data.session?.access_token);

  // 6. Reusing the already-consumed confirmation link fails safely
  const reuseRes = await fetch(verifyLink, { redirect: 'manual' });
  const reuseLocation = reuseRes.headers.get('location') || '';
  assert.match(reuseLocation, /error=/i, 'Consumed confirmation link must redirect with an error');

  // 7. Reusing the already-consumed PKCE code fails safely
  const replayCode = await signupClient.auth.exchangeCodeForSession(code);
  assert.ok(replayCode.error, 'Replayed PKCE code must be rejected');
});

test('E2: Real password recovery via Mailpit (recovery params preserved -> real recovery redeemed -> password updated -> old fails, new works -> reuse denied)', async () => {
  await clearMailpit();
  const recoveryClient = createPkceClient();

  // 1. Request password recovery using corrected trusted callback URL
  const { error: resetReqErr } = await recoveryClient.auth.resetPasswordForEmail(EMAIL_USER, {
    redirectTo: 'http://localhost:5173/auth/callback?type=recovery&next=%2Freset-password',
  });
  assert.equal(resetReqErr, null, resetReqErr?.message);

  // 2. Retrieve actual recovery email from local Mailpit
  const recoveryMail = await waitForEmailTo(EMAIL_USER, /reset|recover/i);
  const recoveryVerifyLink = extractVerifyUrl(recoveryMail);

  // 3. Redeem real recovery link and confirm callback preserves type=recovery & next=/reset-password
  const verifyRes = await fetch(recoveryVerifyLink, { redirect: 'manual' });
  const redirectLocation = verifyRes.headers.get('location');
  assert.ok(redirectLocation, 'Expected redirect Location header from recovery link');
  const callbackUrl = new URL(redirectLocation);
  assert.equal(callbackUrl.pathname, '/auth/callback');
  assert.equal(callbackUrl.searchParams.get('type'), 'recovery');
  assert.equal(callbackUrl.searchParams.get('next'), '/reset-password');

  const code = callbackUrl.searchParams.get('code');
  assert.ok(code, `Expected PKCE code on recovery redirect: ${redirectLocation}`);

  // 4. Exchange real recovery PKCE code to establish the recovered session
  const recFlowId = callbackUrl.searchParams.get('sb_flow_id') || undefined;
  const { data: recData, error: recErr } = await recoveryClient.auth.exchangeCodeForSession(
    code,
    recFlowId ? { flowId: recFlowId } : undefined
  );
  assert.equal(recErr, null, recErr?.message);
  assert.ok(recData.session?.access_token);
  assert.equal(
    recData.redirectType,
    'recovery',
    'Real password recovery PKCE exchange must return redirectType="recovery"'
  );
  const recoveryJwtPayload = JSON.parse(
    Buffer.from(recData.session.access_token.split('.')[1], 'base64url').toString('utf8')
  );
  assert.ok(
    typeof recoveryJwtPayload.session_id === 'string' && recoveryJwtPayload.session_id.length > 0,
    'Recovery session JWT must include a non-empty session_id claim'
  );

  // 5. Update password through the actual recovered session
  const { error: updateErr } = await recoveryClient.auth.updateUser({
    password: RECOVERED_PASSWORD,
  });
  assert.equal(updateErr, null, updateErr?.message);

  // 6. Verify old password fails and new password succeeds
  const oldLogin = await createPkceClient().auth.signInWithPassword({
    email: EMAIL_USER,
    password: INITIAL_PASSWORD,
  });
  assert.ok(oldLogin.error, 'Old password must fail after recovery update');

  const newLogin = await createPkceClient().auth.signInWithPassword({
    email: EMAIL_USER,
    password: RECOVERED_PASSWORD,
  });
  assert.equal(newLogin.error, null, newLogin.error?.message);
  assert.ok(newLogin.data.session?.access_token);
  const newLoginJwtPayload = JSON.parse(
    Buffer.from(newLogin.data.session.access_token.split('.')[1], 'base64url').toString('utf8')
  );
  assert.notEqual(
    newLoginJwtPayload.session_id,
    recoveryJwtPayload.session_id,
    'A subsequent ordinary login for the same user must mint a distinct session_id'
  );

  // 7. Reusing the already-consumed recovery link fails safely
  const reuseRes = await fetch(recoveryVerifyLink, { redirect: 'manual' });
  const reuseLocation = reuseRes.headers.get('location') || '';
  assert.match(reuseLocation, /error=/i, 'Consumed recovery link must redirect with an error');
});
