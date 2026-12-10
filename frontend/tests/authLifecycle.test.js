import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, '..');

let vite;

const makeFakeJwt = (payload) => {
  const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${h}.${p}.sig`;
};

test.before(async () => {
  vite = await createServer({
    root: frontendRoot,
    envDir: os.tmpdir(),
    resolve: { alias: { 'react-router-dom': 'react-router' } },
    ssr: { external: ['react', 'react-dom'] },
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });
});

test.after(async () => {
  await vite.close();
});

test('L1: buildAuthCallbackUrl preserves recovery params, extractSessionBinding binds session_id, and sanitizeRedirectPath blocks open redirects', async () => {
  const { buildAuthCallbackUrl, sanitizeRedirectPath, extractSessionBinding } =
    await vite.ssrLoadModule('/src/utils/authValidation.js');

  const recoveryRel = buildAuthCallbackUrl({ flow: 'recovery', next: '/reset-password' });
  const parsedRecovery = new URL(recoveryRel, 'http://localhost:5173');
  assert.equal(parsedRecovery.pathname, '/auth/callback');
  assert.equal(parsedRecovery.searchParams.get('type'), 'recovery');
  assert.equal(parsedRecovery.searchParams.get('next'), '/reset-password');

  const maliciousRecovery = buildAuthCallbackUrl({
    flow: 'recovery',
    next: 'https://evil.example.com/steal',
  });
  const parsedMalicious = new URL(maliciousRecovery, 'http://localhost:5173');
  assert.equal(parsedMalicious.pathname, '/auth/callback');
  assert.equal(parsedMalicious.searchParams.get('type'), 'recovery');
  assert.equal(parsedMalicious.searchParams.get('next'), '/reset-password');

  assert.equal(sanitizeRedirectPath('/auth/callback?type=recovery', '/account'), '/account');
  assert.equal(sanitizeRedirectPath('//evil.example.com', '/account'), '/account');
  assert.equal(sanitizeRedirectPath('/\\evil.example.com', '/account'), '/account');
  assert.equal(sanitizeRedirectPath('https://evil.example.com', '/account'), '/account');

  // extractSessionBinding extracts `{ userId, sessionId }` and fails closed on missing/mismatched claims
  const validJwt = makeFakeJwt({ sub: 'u-1', session_id: 'sess-123' });
  assert.deepEqual(extractSessionBinding({ user: { id: 'u-1' }, access_token: validJwt }), {
    userId: 'u-1',
    sessionId: 'sess-123',
  });
  const noSidJwt = makeFakeJwt({ sub: 'u-1' });
  assert.equal(extractSessionBinding({ user: { id: 'u-1' }, access_token: noSidJwt }), null);
  const noSubJwt = makeFakeJwt({ session_id: 'sess-123' });
  assert.equal(
    extractSessionBinding({ user: { id: 'u-1' }, access_token: noSubJwt }),
    null,
    'JWT missing sub claim must fail closed'
  );
  const emptySubJwt = makeFakeJwt({ sub: '   ', session_id: 'sess-123' });
  assert.equal(
    extractSessionBinding({ user: { id: 'u-1' }, access_token: emptySubJwt }),
    null,
    'JWT with blank sub claim must fail closed'
  );
  const wrongSubJwt = makeFakeJwt({ sub: 'u-other', session_id: 'sess-123' });
  assert.equal(extractSessionBinding({ user: { id: 'u-1' }, access_token: wrongSubJwt }), null);
});

test('L2: PKCE-only redeemAuthCallback trusts redirectType over tampered URL params, rejects implicit/OTP/conflicting creds, and deduplicates StrictMode', async () => {
  const { redeemAuthCallback } = await vite.ssrLoadModule('/src/services/authService.js');

  let exchangeCalls = 0;
  let getSessionCalls = 0;
  let capturedFlowId = null;

  const createMockClient = (redirectType) => ({
    auth: {
      exchangeCodeForSession: async (code, opts) => {
        exchangeCalls += 1;
        capturedFlowId = opts?.flowId || null;
        await new Promise((r) => setTimeout(r, 15));
        return {
          data: {
            session: {
              user: { id: 'uid-1', email: 'u@test.local' },
              access_token: makeFakeJwt({ sub: 'uid-1', session_id: `sess-${code}` }),
            },
            redirectType,
          },
          error: null,
        };
      },
      getSession: async () => {
        getSessionCalls += 1;
        return { data: { session: { user: { id: 'unrelated-existing-user' } } }, error: null };
      },
    },
  });

  // 1. Valid recovery callback (SDK returns redirectType === 'recovery') + StrictMode deduplication
  exchangeCalls = 0;
  const recoveryParams = {
    search: '?type=recovery&next=%2Freset-password&code=rec-code-1&sb_flow_id=flow_abc',
    hash: '',
  };
  const recClient = createMockClient('recovery');
  const [r1, r2] = await Promise.all([
    redeemAuthCallback(recoveryParams, recClient),
    redeemAuthCallback(recoveryParams, recClient),
  ]);
  assert.equal(exchangeCalls, 1, 'PKCE code must be exchanged once under StrictMode');
  assert.equal(capturedFlowId, 'flow_abc');
  assert.equal(r1.isRecovery, true);
  assert.equal(r2.isRecovery, true);

  // 2. Valid signup callback (SDK returns redirectType === null)
  const signupRes = await redeemAuthCallback(
    { search: '?type=signup&code=signup-code-1', hash: '' },
    createMockClient(null)
  );
  assert.equal(signupRes.isRecovery, false);

  // 3. TAMPERED signup callback with altered `?type=recovery&next=/reset-password`
  //    MUST NOT be classified as recovery because SDK redirectType is null!
  const tamperedSignupRes = await redeemAuthCallback(
    { search: '?type=recovery&next=%2Freset-password&code=signup-code-tampered', hash: '' },
    createMockClient(null)
  );
  assert.equal(
    tamperedSignupRes.isRecovery,
    false,
    'Tampered URL params must never spoof recovery when SDK redirectType is null'
  );

  // 4. Unsupported implicit fragment token pair MUST be rejected
  await assert.rejects(
    () =>
      redeemAuthCallback(
        { search: '', hash: '#access_token=abc&refresh_token=def&type=recovery' },
        recClient
      ),
    (err) => err.code === 'unsupported_callback_flow'
  );

  // 5. Unsupported token_hash OTP callback MUST be rejected
  await assert.rejects(
    () =>
      redeemAuthCallback(
        { search: '?token_hash=xyz&type=recovery', hash: '' },
        recClient
      ),
    (err) => err.code === 'unsupported_callback_flow'
  );

  // 6. Conflicting duplicate `code` parameters MUST be rejected
  await assert.rejects(
    () =>
      redeemAuthCallback(
        { search: '?code=first&code=second', hash: '' },
        recClient
      ),
    (err) => err.code === 'conflicting_callback_credentials'
  );

  // 7. Missing credentials MUST fail closed and never inspect existing session
  await assert.rejects(
    () => redeemAuthCallback({ search: '?type=signup', hash: '' }, recClient),
    (err) => err.code === 'missing_callback_credentials'
  );
  assert.equal(getSessionCalls, 0);
});

test('L3: Registration privacy normalizes obfuscated duplicates and user_already_exists identically while preserving transient errors', async () => {
  const { signUpWithEmail, requestPasswordResetEmail, signOutSession } = await vite.ssrLoadModule(
    '/src/services/authService.js'
  );

  let capturedResetRedirect = null;
  const obfuscatedDupClient = {
    auth: {
      signUp: async () => ({
        data: { user: { id: 'fake', identities: [] }, session: null },
        error: null,
      }),
      resetPasswordForEmail: async (_email, opts) => {
        capturedResetRedirect = opts.redirectTo;
        return { data: {}, error: null };
      },
      signOut: async () => ({ error: new Error('network down') }),
    },
  };

  const explicitDupClient = {
    auth: {
      signUp: async () => ({
        data: { user: null, session: null },
        error: { code: 'user_already_exists', message: 'User already registered', status: 422 },
      }),
    },
  };

  const transientErrClient = {
    auth: {
      signUp: async () => ({
        data: { user: null, session: null },
        error: { status: 429, message: 'Email rate limit exceeded' },
      }),
    },
  };

  const r1 = await signUpWithEmail(
    { fullName: 'Existing User', email: 'dup@local.test', password: 'StrongPassword1' },
    obfuscatedDupClient
  );
  const r2 = await signUpWithEmail(
    { fullName: 'Existing User', email: 'dup@local.test', password: 'StrongPassword1' },
    explicitDupClient
  );
  assert.deepEqual(r1, { user: null, session: null, needsEmailConfirmation: true });
  assert.deepEqual(r2, { user: null, session: null, needsEmailConfirmation: true });

  await assert.rejects(
    () =>
      signUpWithEmail(
        { fullName: 'Rate Limited', email: 'rl@local.test', password: 'StrongPassword1' },
        transientErrClient
      ),
    (err) => err.status === 429
  );

  await requestPasswordResetEmail('user@local.test', obfuscatedDupClient);
  assert.match(capturedResetRedirect, /\/auth\/callback\?type=recovery&next=%2Freset-password$/);

  await assert.rejects(() => signOutSession(obfuscatedDupClient), /network down/);
});

test('L4: Recovery session denial for normal users and fail-closed ProtectedRoute guards', async () => {
  const { StaticRouter, Routes, Route } = await vite.ssrLoadModule('react-router');
  const { AuthContext } = await vite.ssrLoadModule('/src/context/AuthContext.jsx');
  const { ProtectedRoute } = await vite.ssrLoadModule('/src/components/auth/RouteGuards.jsx');
  const { ResetPasswordPage } = await vite.ssrLoadModule('/src/pages/auth/ResetPasswordPage.jsx');

  const baseCtx = {
    initialized: true,
    loading: false,
    supabaseConfigured: true,
    isAuthenticated: true,
    isRecoverySession: false,
    user: { id: 'u-1', email: 'owner@local.test' },
    session: { access_token: makeFakeJwt({ sub: 'u-1', session_id: 's-1' }) },
    account: null,
    accountStatus: null,
    profile: null,
    memberships: [],
    accountLoading: false,
    accountError: null,
    authNotice: '',
    clearAuthNotice: () => {},
    markRecoverySessionVerified: () => true,
    abandonRecovery: async () => {},
    signIn: async () => {},
    signUp: async () => {},
    signOut: async () => {},
    requestPasswordReset: async () => {},
    updatePassword: async () => {},
    resendVerification: async () => {},
    refreshAccount: async () => {},
  };

  const normalResetHtml = renderToStaticMarkup(
    React.createElement(
      StaticRouter,
      { location: '/reset-password' },
      React.createElement(
        AuthContext.Provider,
        { value: { ...baseCtx, isAuthenticated: true, isRecoverySession: false } },
        React.createElement(ResetPasswordPage)
      )
    )
  );
  assert.ok(normalResetHtml.includes('Password recovery requires an email link'));
  assert.equal(normalResetHtml.includes('Update password'), false);

  const verifiedResetHtml = renderToStaticMarkup(
    React.createElement(
      StaticRouter,
      { location: '/reset-password' },
      React.createElement(
        AuthContext.Provider,
        { value: { ...baseCtx, isAuthenticated: true, isRecoverySession: true } },
        React.createElement(ResetPasswordPage)
      )
    )
  );
  assert.ok(verifiedResetHtml.includes('Update password'));
  assert.ok(verifiedResetHtml.includes('Cancel recovery'));

  const failClosedErrHtml = renderToStaticMarkup(
    React.createElement(
      StaticRouter,
      { location: '/workspace' },
      React.createElement(
        AuthContext.Provider,
        { value: { ...baseCtx, accountError: 'API timeout', accountStatus: null } },
        React.createElement(
          Routes,
          null,
          React.createElement(Route, {
            path: '/workspace',
            element: React.createElement(
              ProtectedRoute,
              { requireActiveProfile: true },
              React.createElement('div', null, 'SECRET_WORKSPACE_CONTENT')
            ),
          })
        )
      )
    )
  );
  assert.ok(failClosedErrHtml.includes('Unable to verify account status'));
  assert.equal(failClosedErrHtml.includes('SECRET_WORKSPACE_CONTENT'), false);

  const failClosedFallbackHtml = renderToStaticMarkup(
    React.createElement(
      StaticRouter,
      { location: '/account' },
      React.createElement(
        AuthContext.Provider,
        { value: { ...baseCtx, accountStatus: 'profile_deactivated' } },
        React.createElement(
          Routes,
          null,
          React.createElement(Route, {
            path: '/account',
            element: React.createElement(
              ProtectedRoute,
              { requireActiveProfile: true, fallbackPath: '/account' },
              React.createElement('div', null, 'DEACTIVATED_BYPASS_CONTENT')
            ),
          })
        )
      )
    )
  );
  assert.ok(failClosedFallbackHtml.includes('Access requirements not met'));
  assert.equal(failClosedFallbackHtml.includes('DEACTIVATED_BYPASS_CONTENT'), false);
});
