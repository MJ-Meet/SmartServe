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

test('L1: buildAuthCallbackUrl preserves recovery params while sanitizeRedirectPath blocks auth loops & open redirects', async () => {
  const { buildAuthCallbackUrl, sanitizeRedirectPath } = await vite.ssrLoadModule(
    '/src/utils/authValidation.js'
  );

  // Regression test for Phase 2.1 confirmed defect:
  // recovery parameters MUST be preserved on /auth/callback
  const recoveryRel = buildAuthCallbackUrl({ flow: 'recovery', next: '/reset-password' });
  const parsedRecovery = new URL(recoveryRel, 'http://localhost:5173');
  assert.equal(parsedRecovery.pathname, '/auth/callback');
  assert.equal(parsedRecovery.searchParams.get('type'), 'recovery');
  assert.equal(parsedRecovery.searchParams.get('next'), '/reset-password');

  // Untrusted external `next` passed into buildAuthCallbackUrl is neutralized
  const maliciousRecovery = buildAuthCallbackUrl({
    flow: 'recovery',
    next: 'https://evil.example.com/steal',
  });
  const parsedMalicious = new URL(maliciousRecovery, 'http://localhost:5173');
  assert.equal(parsedMalicious.pathname, '/auth/callback');
  assert.equal(parsedMalicious.searchParams.get('type'), 'recovery');
  assert.equal(parsedMalicious.searchParams.get('next'), '/reset-password');

  const signupUrl = buildAuthCallbackUrl({ flow: 'signup' });
  const parsedSignup = new URL(signupUrl, 'http://localhost:5173');
  assert.equal(parsedSignup.pathname, '/auth/callback');
  assert.equal(parsedSignup.searchParams.get('type'), 'signup');

  // sanitizeRedirectPath still strictly blocks /auth/callback & open redirects
  assert.equal(sanitizeRedirectPath('/auth/callback?type=recovery', '/account'), '/account');
  assert.equal(sanitizeRedirectPath('//evil.example.com', '/account'), '/account');
  assert.equal(sanitizeRedirectPath('/\\evil.example.com', '/account'), '/account');
  assert.equal(sanitizeRedirectPath('https://evil.example.com', '/account'), '/account');
});

test('L2: redeemAuthCallback deduplicates StrictMode double calls, fails closed without credentials, and handles errors', async () => {
  const { redeemAuthCallback } = await vite.ssrLoadModule('/src/services/authService.js');

  // 1. StrictMode / concurrent duplicate invocation calls exchangeCodeForSession ONCE
  let exchangeCalls = 0;
  let getSessionCalls = 0;
  const mockClient = {
    auth: {
      exchangeCodeForSession: async (code) => {
        exchangeCalls += 1;
        await new Promise((r) => setTimeout(r, 20));
        return {
          data: { session: { user: { id: 'uid-rec-1', email: 'u@test.local' } } },
          error: null,
          code,
        };
      },
      getSession: async () => {
        getSessionCalls += 1;
        return { data: { session: { user: { id: 'unrelated-existing-user' } } }, error: null };
      },
    },
  };

  const params = { search: '?type=recovery&next=%2Freset-password&code=pkce-code-123', hash: '' };
  const [res1, res2] = await Promise.all([
    redeemAuthCallback(params, mockClient),
    redeemAuthCallback(params, mockClient),
  ]);

  assert.equal(exchangeCalls, 1, 'PKCE code must be exchanged exactly once under StrictMode');
  assert.equal(res1.isRecovery, true);
  assert.equal(res1.user.id, 'uid-rec-1');
  assert.equal(res2.user.id, 'uid-rec-1');

  // 2. Missing credentials MUST fail closed and NEVER inspect unrelated pre-existing session
  await assert.rejects(
    () => redeemAuthCallback({ search: '?type=signup', hash: '' }, mockClient),
    (err) => err.code === 'missing_callback_credentials'
  );
  assert.equal(getSessionCalls, 0, 'Callback must never accept unrelated getSession() as verification');

  // 3. Explicit URL error params fail immediately
  await assert.rejects(
    () =>
      redeemAuthCallback(
        { search: '?type=recovery&error=access_denied&error_code=otp_expired', hash: '' },
        mockClient
      ),
    (err) => err.code === 'otp_expired' && err.isRecovery === true
  );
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

  // Verify requestPasswordResetEmail preserves recovery params in redirectTo
  await requestPasswordResetEmail('user@local.test', obfuscatedDupClient);
  assert.match(capturedResetRedirect, /\/auth\/callback\?type=recovery&next=%2Freset-password$/);

  // Verify signOutSession propagates errors honestly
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
    session: { access_token: 'tok' },
    account: null,
    accountStatus: null,
    profile: null,
    memberships: [],
    accountLoading: false,
    accountError: null,
    authNotice: '',
    clearAuthNotice: () => {},
    markRecoverySessionVerified: () => {},
    abandonRecovery: async () => {},
    signIn: async () => {},
    signUp: async () => {},
    signOut: async () => {},
    requestPasswordReset: async () => {},
    updatePassword: async () => {},
    resendVerification: async () => {},
    refreshAccount: async () => {},
  };

  // 1. Ordinary authenticated session MUST NOT see the password recovery form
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

  // 2. Verified recovery session CAN access ResetPasswordPage (including Cancel recovery button)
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

  // 3. ProtectedRoute MUST fail closed on account verification error (never renders children)
  const failClosedErrHtml = renderToStaticMarkup(
    React.createElement(
      StaticRouter,
      { location: '/workspace' },
      React.createElement(
        AuthContext.Provider,
        {
          value: {
            ...baseCtx,
            accountError: 'API timeout',
            accountStatus: null,
          },
        },
        React.createElement(
          Routes,
          null,
          React.createElement(
            Route,
            {
              path: '/workspace',
              element: React.createElement(
                ProtectedRoute,
                { requireActiveProfile: true },
                React.createElement('div', null, 'SECRET_WORKSPACE_CONTENT')
              ),
            }
          )
        )
      )
    )
  );
  assert.ok(failClosedErrHtml.includes('Unable to verify account status'));
  assert.equal(failClosedErrHtml.includes('SECRET_WORKSPACE_CONTENT'), false);

  // 4. ProtectedRoute MUST fail closed even when fallbackPath === location.pathname
  const failClosedFallbackHtml = renderToStaticMarkup(
    React.createElement(
      StaticRouter,
      { location: '/account' },
      React.createElement(
        AuthContext.Provider,
        {
          value: {
            ...baseCtx,
            accountStatus: 'profile_deactivated',
          },
        },
        React.createElement(
          Routes,
          null,
          React.createElement(
            Route,
            {
              path: '/account',
              element: React.createElement(
                ProtectedRoute,
                { requireActiveProfile: true, fallbackPath: '/account' },
                React.createElement('div', null, 'DEACTIVATED_BYPASS_CONTENT')
              ),
            }
          )
        )
      )
    )
  );
  assert.ok(failClosedFallbackHtml.includes('Access requirements not met'));
  assert.equal(failClosedFallbackHtml.includes('DEACTIVATED_BYPASS_CONTENT'), false);
});
