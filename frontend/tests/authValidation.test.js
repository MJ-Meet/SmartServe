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

test('authValidation blocks open redirects, validates form fields, and maps errors safely', async () => {
  const {
    sanitizeRedirectPath,
    validateEmail,
    validateFullName,
    evaluatePassword,
    mapAuthError,
  } = await vite.ssrLoadModule('/src/utils/authValidation.js');

  // Open redirect payloads MUST fall back to /account
  for (const unsafe of [
    'https://evil.example.com/phish',
    'http://evil.example.com',
    '//evil.example.com/path',
    '/\\evil.example.com',
    'javascript:alert(1)',
    '/login',
    '/register',
    '/auth/callback',
    '/reset-password',
    '/account\r\nSet-Cookie: x=1',
    '',
    null,
  ]) {
    assert.equal(
      sanitizeRedirectPath(unsafe, '/account'),
      '/account',
      `Failed to block unsafe redirect: ${String(unsafe)}`
    );
  }

  // Legitimate internal paths pass
  assert.equal(sanitizeRedirectPath('/account', '/account'), '/account');
  assert.equal(sanitizeRedirectPath('/account?tab=profile', '/account'), '/account?tab=profile');
  assert.equal(
    sanitizeRedirectPath('/reset-password', '/account', { allowResetPassword: true }),
    '/reset-password'
  );

  // Field validation
  assert.ok(validateFullName(''));
  assert.ok(validateFullName('A'));
  assert.equal(validateFullName('Aarav Mehta'), null);

  assert.ok(validateEmail(''));
  assert.ok(validateEmail('not-an-email'));
  assert.equal(validateEmail('owner@smartserve.app'), null);

  assert.equal(evaluatePassword('short1A').isValid, false);
  assert.equal(evaluatePassword('alllowercase1').isValid, false);
  assert.equal(evaluatePassword('ALLUPPERCASE1').isValid, false);
  assert.equal(evaluatePassword('NoDigitsHere').isValid, false);
  assert.equal(evaluatePassword('StrongPass1').isValid, true);

  // Safe error mapping
  assert.match(
    mapAuthError({ message: 'Invalid login credentials', status: 400 }, 'login'),
    /Incorrect email address or password/i
  );
  assert.match(
    mapAuthError({ message: 'Email not confirmed', code: 'email_not_confirmed' }, 'login'),
    /not confirmed/i
  );
  assert.match(
    mapAuthError({ status: 429, message: 'Rate limit exceeded' }, 'login'),
    /Too many attempts/i
  );
  assert.match(
    mapAuthError({ code: 'otp_expired', message: 'Token expired' }, 'reset'),
    /invalid or has expired/i
  );
});

test('Authentication screens render cleanly with accessible labels and safe unconfigured notices', async () => {
  const { StaticRouter } = await vite.ssrLoadModule('react-router');
  const { AuthProvider } = await vite.ssrLoadModule('/src/context/AuthContext.jsx');
  const { LoginPage } = await vite.ssrLoadModule('/src/pages/auth/LoginPage.jsx');
  const { RegisterPage } = await vite.ssrLoadModule('/src/pages/auth/RegisterPage.jsx');
  const { VerifyEmailPage } = await vite.ssrLoadModule('/src/pages/auth/VerifyEmailPage.jsx');
  const { ForgotPasswordPage } = await vite.ssrLoadModule('/src/pages/auth/ForgotPasswordPage.jsx');
  const { ResetPasswordPage } = await vite.ssrLoadModule('/src/pages/auth/ResetPasswordPage.jsx');

  const renderPage = (Component, route) =>
    renderToStaticMarkup(
      React.createElement(
        StaticRouter,
        { location: route },
        React.createElement(AuthProvider, null, React.createElement(Component))
      )
    );

  const loginHtml = renderPage(LoginPage, '/login');
  assert.ok(loginHtml.includes('Sign in to SmartServe'));
  assert.match(loginHtml, /autocomplete="email"/i);
  assert.match(loginHtml, /autocomplete="current-password"/i);
  assert.ok(loginHtml.includes('Forgot password?'));

  const regHtml = renderPage(RegisterPage, '/register');
  assert.ok(regHtml.includes('Create your SmartServe account'));
  assert.ok(regHtml.includes('At least 8 characters'));
  assert.ok(regHtml.includes('Terms of Service'));

  const verifyHtml = renderPage(VerifyEmailPage, '/verify-email');
  assert.ok(verifyHtml.includes('Check your inbox'));
  assert.ok(verifyHtml.includes('Resend verification email'));

  const forgotHtml = renderPage(ForgotPasswordPage, '/forgot-password');
  assert.ok(forgotHtml.includes('Reset your password'));
  assert.ok(forgotHtml.includes('Send recovery link'));

  const resetHtml = renderPage(ResetPasswordPage, '/reset-password');
  assert.ok(resetHtml.includes('Invalid or expired recovery link'));
});
