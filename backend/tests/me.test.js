import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { TEST_IDS, startMockSupabaseServer } from './helpers/mockSupabaseServer.js';

let mock;
let appServer;
let apiBaseUrl;

test.before(async () => {
  mock = await startMockSupabaseServer();
  process.env.NODE_ENV = 'test';
  process.env.SUPABASE_URL = mock.url;
  process.env.SUPABASE_PUBLISHABLE_KEY = mock.publishableKey;
  process.env.CORS_ORIGINS = 'http://localhost:5173';

  const { createApp } = await import('../src/app.js');
  const app = createApp();
  appServer = http.createServer(app);
  await new Promise((resolve) => appServer.listen(0, '127.0.0.1', resolve));
  apiBaseUrl = `http://127.0.0.1:${appServer.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => appServer.close(resolve));
  await mock.close();
});

test('GET /api/me rejects unauthenticated requests and distinguishes profile_missing, profile_deactivated, active_with_restaurants, and DB errors', async () => {
  const unauth = await fetch(`${apiBaseUrl}/api/me`);
  assert.equal(unauth.status, 401);

  const noProfile = await fetch(`${apiBaseUrl}/api/me`, {
    headers: { Authorization: 'Bearer token-no-profile' },
  });
  assert.equal(noProfile.status, 200);
  const noProfileBody = await noProfile.json();
  assert.equal(noProfileBody.data.accountStatus, 'profile_missing');
  assert.equal(noProfileBody.data.profile, null);
  assert.deepEqual(noProfileBody.data.memberships, []);

  const deactivated = await fetch(`${apiBaseUrl}/api/me`, {
    headers: { Authorization: 'Bearer token-inactive-profile' },
  });
  assert.equal(deactivated.status, 200);
  const deactivatedBody = await deactivated.json();
  assert.equal(deactivatedBody.data.accountStatus, 'profile_deactivated');
  assert.equal(deactivatedBody.data.profile.isActive, false);

  const active = await fetch(`${apiBaseUrl}/api/me`, {
    headers: { Authorization: 'Bearer token-active-manager' },
  });
  assert.equal(active.status, 200);
  const activeBody = await active.json();
  assert.equal(activeBody.data.accountStatus, 'active_with_restaurants');
  assert.equal(activeBody.data.profile.id, TEST_IDS.USER_MANAGER);
  assert.ok(activeBody.data.memberships.length >= 1);

  const dbErr = await fetch(`${apiBaseUrl}/api/me`, {
    headers: { Authorization: 'Bearer token-db-err' },
  });
  assert.equal(dbErr.status, 500);
  const dbErrBody = await dbErr.json();
  assert.equal(dbErrBody.error.code, 'INTERNAL_SERVER_ERROR');
});
