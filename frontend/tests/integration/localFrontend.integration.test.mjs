/**
 * SmartServe — Permanent Local Frontend Integration Test Suite
 *
 * STRICTLY FOR DISPOSABLE LOCAL SUPABASE & LOCAL EXPRESS INSTANCES ONLY.
 * Uses Vite's module runner with an isolated temporary envDir (never reading
 * frontend/.env) to load the real frontend/src/services/supabaseClient.js,
 * apiClient.js, and healthService.js against a real local Supabase Auth instance
 * and local Express API.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, '../..');

const LOCAL_SUPABASE_URL = process.env.LOCAL_SUPABASE_URL || '';
const LOCAL_PUBLISHABLE_KEY = process.env.LOCAL_SUPABASE_PUBLISHABLE_KEY || '';
const LOCAL_DB_URL = process.env.LOCAL_DATABASE_URL || '';

const FORBIDDEN_HOST_FRAGMENTS = ['.supabase.co', '.supabase.com', 'amwjxkvvnraoynzkyfta'];

const assertLocalLoopbackUrl = (label, raw) => {
  if (!raw) throw new Error(`${label} is required for local frontend integration tests.`);
  const parsed = new URL(raw);
  const host = parsed.hostname.toLowerCase();
  if (
    !['127.0.0.1', 'localhost', '::1'].includes(host) ||
    FORBIDDEN_HOST_FRAGMENTS.some((f) => raw.toLowerCase().includes(f))
  ) {
    throw new Error(`REFUSED: ${label} ("${host}") is not a local loopback address.`);
  }
};

const runLocalPsql = async (sql) => {
  await execFileAsync('psql', [LOCAL_DB_URL, '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c', sql], {
    timeout: 15000,
  });
};

const FRONTEND_TEST_EMAIL = 'int.frontend@local.test';
const FRONTEND_TEST_PASSWORD = 'SmartServeFrontend!2026';

let tempEnvDir;
let vite;
let apiServer;
let apiPort;
let healthMode = 'reachable';
const receivedRequests = [];

test.before(async () => {
  assertLocalLoopbackUrl('LOCAL_SUPABASE_URL', LOCAL_SUPABASE_URL);
  assertLocalLoopbackUrl('LOCAL_DATABASE_URL', LOCAL_DB_URL);
  assert.ok(LOCAL_PUBLISHABLE_KEY, 'LOCAL_SUPABASE_PUBLISHABLE_KEY is required');

  // Local test Express-compatible HTTP API echoing verified headers & proxying real local Supabase health
  apiServer = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');

    if (url.pathname === '/api/health') {
      if (healthMode === 'error') {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        return res.end(
          JSON.stringify({
            success: false,
            error: { code: 'SERVICE_UNAVAILABLE', message: 'API temporarily unavailable' },
          })
        );
      }

      const authHealth = await fetch(`${LOCAL_SUPABASE_URL}/auth/v1/health`, {
        headers: { apikey: LOCAL_PUBLISHABLE_KEY },
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(
        JSON.stringify({
          success: true,
          data: {
            service: 'SmartServe API',
            status: 'ok',
            database: {
              provider: 'supabase-postgresql',
              configured: true,
              apiStatus: authHealth.ok ? 'reachable' : 'degraded',
              httpStatus: authHealth.status,
              schemaReady: null,
              schemaStatus: 'not_checked',
            },
          },
        })
      );
    }

    if (url.pathname === '/api/echo') {
      receivedRequests.push({
        authorization: req.headers.authorization || null,
        restaurantId: req.headers['x-restaurant-id'] || null,
      });

      // Independently verify Bearer JWT against real local Supabase GoTrue if present
      let verifiedUserId = null;
      if (req.headers.authorization?.startsWith('Bearer ')) {
        const token = req.headers.authorization.slice(7);
        const userRes = await fetch(`${LOCAL_SUPABASE_URL}/auth/v1/user`, {
          headers: {
            apikey: LOCAL_PUBLISHABLE_KEY,
            Authorization: `Bearer ${token}`,
          },
        });
        if (userRes.ok) {
          const u = await userRes.json();
          verifiedUserId = u.id;
        }
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(
        JSON.stringify({
          success: true,
          verifiedUserId,
          restaurantId: req.headers['x-restaurant-id'] || null,
          hadAuthHeader: Boolean(req.headers.authorization),
        })
      );
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => apiServer.listen(0, '127.0.0.1', resolve));
  apiPort = apiServer.address().port;

  // Create isolated temp envDir with ONLY disposable local Supabase & local API vars
  tempEnvDir = await fs.mkdtemp(path.join(os.tmpdir(), 'smartserve-fe-int-'));
  await fs.writeFile(
    path.join(tempEnvDir, '.env'),
    [
      `VITE_SUPABASE_URL=${LOCAL_SUPABASE_URL}`,
      `VITE_SUPABASE_PUBLISHABLE_KEY=${LOCAL_PUBLISHABLE_KEY}`,
      `VITE_API_BASE_URL=http://127.0.0.1:${apiPort}/api`,
    ].join('\n'),
    'utf8'
  );

  // Polyfill minimal localStorage for @supabase/supabase-js browser session persistence in Node
  const memStore = new Map();
  globalThis.localStorage = {
    getItem: (k) => (memStore.has(k) ? memStore.get(k) : null),
    setItem: (k, v) => memStore.set(k, String(v)),
    removeItem: (k) => memStore.delete(k),
    clear: () => memStore.clear(),
  };

  vite = await createServer({
    root: frontendRoot,
    envDir: tempEnvDir,
    ssr: { external: ['react', 'react-dom'] },
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });

  await runLocalPsql(`DELETE FROM auth.users WHERE email = '${FRONTEND_TEST_EMAIL}';`);
});

test.after(async () => {
  if (vite) await vite.close();
  if (apiServer) await new Promise((resolve) => apiServer.close(resolve));
  if (tempEnvDir) await fs.rm(tempEnvDir, { recursive: true, force: true });
  if (LOCAL_DB_URL) {
    await runLocalPsql(`DELETE FROM auth.users WHERE email = '${FRONTEND_TEST_EMAIL}';`);
  }
});

test('F1: Real local Supabase Auth session, Axios Bearer & X-Restaurant-Id switching, cross-origin stripping, logout, and health states', async () => {
  const { supabase, isSupabaseConfigured, getAccessToken } = await vite.ssrLoadModule(
    '/src/services/supabaseClient.js'
  );
  const { apiClient, registerRestaurantIdProvider } = await vite.ssrLoadModule(
    '/src/services/apiClient.js'
  );
  const { fetchHealthStatus } = await vite.ssrLoadModule('/src/services/healthService.js');

  assert.equal(isSupabaseConfigured, true);
  assert.ok(supabase, 'supabase client should initialize with local env');
  assert.equal(await getAccessToken(), null, 'No token before sign-in');

  // 1. Register & sign in real local Supabase user
  const { data: signUp, error: signUpErr } = await supabase.auth.signUp({
    email: FRONTEND_TEST_EMAIL,
    password: FRONTEND_TEST_PASSWORD,
  });
  assert.equal(signUpErr, null, signUpErr?.message);
  const userId = signUp.user.id;
  await runLocalPsql(
    `UPDATE auth.users SET email_confirmed_at = COALESCE(email_confirmed_at, now()) WHERE id = '${userId}';`
  );

  const { error: signInErr } = await supabase.auth.signInWithPassword({
    email: FRONTEND_TEST_EMAIL,
    password: FRONTEND_TEST_PASSWORD,
  });
  assert.equal(signInErr, null, signInErr?.message);

  const token = await getAccessToken();
  assert.ok(token && token.split('.').length === 3, 'Expected real JWT access token from getSession()');

  // 2. Axios sends real Bearer JWT to trusted local API and omits X-Restaurant-Id when unselected
  let activeRestaurantId = null;
  const unregister = registerRestaurantIdProvider(() => activeRestaurantId);

  const r1 = (await apiClient.get('/echo')).data;
  assert.equal(r1.verifiedUserId, userId);
  assert.equal(r1.hadAuthHeader, true);
  assert.equal(r1.restaurantId, null);

  // 3. Synchronous restaurant switching produces zero stale tenant IDs
  const rest1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const rest2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  activeRestaurantId = rest1;
  const r2 = (await apiClient.get('/echo')).data;
  assert.equal(r2.restaurantId, rest1);

  activeRestaurantId = rest2;
  const r3 = (await apiClient.get('/echo')).data;
  assert.equal(r3.restaurantId, rest2);

  activeRestaurantId = null;
  const r4 = (await apiClient.get('/echo')).data;
  assert.equal(r4.restaurantId, null);

  // 4. Cross-origin credential protection even while logged in with an active restaurant
  activeRestaurantId = rest1;
  let capturedExternalHeaders = null;
  await apiClient.get('https://untrusted.example.com/pixel', {
    adapter: async (config) => {
      capturedExternalHeaders = { ...config.headers };
      return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
    },
  });
  assert.equal(capturedExternalHeaders.Authorization, undefined);
  assert.equal(capturedExternalHeaders['X-Restaurant-Id'], undefined);

  // 5. Logout clears session & subsequent Axios requests omit Authorization
  const { error: signOutErr } = await supabase.auth.signOut();
  assert.equal(signOutErr, null, signOutErr?.message);
  assert.equal(await getAccessToken(), null);

  const rAfterLogout = (await apiClient.get('/echo')).data;
  assert.equal(rAfterLogout.hadAuthHeader, false);
  assert.equal(rAfterLogout.verifiedUserId, null);

  // 6. Health endpoint success & error states through real healthService
  healthMode = 'reachable';
  const healthy = await fetchHealthStatus();
  assert.equal(healthy.success, true);
  assert.equal(healthy.data.database.apiStatus, 'reachable');
  assert.equal(healthy.data.database.schemaReady, null);
  assert.equal(healthy.data.database.schemaStatus, 'not_checked');

  healthMode = 'error';
  await assert.rejects(
    () => fetchHealthStatus(),
    (err) => err.status === 503 && err.code === 'SERVICE_UNAVAILABLE'
  );

  unregister();
});
