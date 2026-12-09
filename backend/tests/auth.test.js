import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import {
  TEST_IDS,
  runMiddlewareChain,
  startMockSupabaseServer,
} from './helpers/mockSupabaseServer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const requireAuthUrl = pathToFileURL(path.resolve(__dirname, '../src/middleware/requireAuth.js')).href;

let mock;
let requireAuth;
let errorHandler;

test.before(async () => {
  mock = await startMockSupabaseServer();
  process.env.NODE_ENV = 'test';
  process.env.SUPABASE_URL = mock.url;
  process.env.SUPABASE_PUBLISHABLE_KEY = mock.publishableKey;

  ({ requireAuth } = await import('../src/middleware/requireAuth.js'));
  ({ errorHandler } = await import('../src/middleware/errorHandler.js'));
});

test.after(async () => {
  await mock.close();
});

test('requireAuth rejects missing and malformed Authorization headers with 401', async () => {
  const missing = await runMiddlewareChain([requireAuth], errorHandler);
  assert.equal(missing.response.statusCode, 401);
  assert.equal(missing.response.body.error.code, 'AUTH_TOKEN_MISSING');

  const malformed = await runMiddlewareChain([requireAuth], errorHandler, {
    Authorization: 'Basic abc123',
  });
  assert.equal(malformed.response.statusCode, 401);
  assert.equal(malformed.response.body.error.code, 'AUTH_TOKEN_MISSING');
});

test('requireAuth rejects invalid and expired tokens with 401', async () => {
  const invalid = await runMiddlewareChain([requireAuth], errorHandler, {
    Authorization: 'Bearer invalid-token',
  });
  assert.equal(invalid.response.statusCode, 401);
  assert.equal(invalid.response.body.error.code, 'AUTH_TOKEN_INVALID');

  const expired = await runMiddlewareChain([requireAuth], errorHandler, {
    Authorization: 'Bearer token-expired',
  });
  assert.equal(expired.response.statusCode, 401);
  assert.equal(expired.response.body.error.code, 'AUTH_TOKEN_INVALID');
});

test('requireAuth returns 503 on upstream auth service outage (not 401)', async () => {
  const upstream = await runMiddlewareChain([requireAuth], errorHandler, {
    Authorization: 'Bearer token-upstream-503',
  });
  assert.equal(upstream.response.statusCode, 503);
  assert.equal(upstream.response.body.error.code, 'AUTH_SERVICE_UNAVAILABLE');
});

test('requireAuth creates isolated per-request user-scoped Supabase clients and allows profile-less onboarding users', async () => {
  const first = await runMiddlewareChain([requireAuth], errorHandler, {
    Authorization: 'Bearer token-active-manager',
  });
  const second = await runMiddlewareChain([requireAuth], errorHandler, {
    Authorization: 'Bearer token-active-waiter',
  });

  assert.equal(first.response.statusCode, 200);
  assert.equal(second.response.statusCode, 200);
  assert.equal(first.req.authUser.id, TEST_IDS.USER_MANAGER);
  assert.notEqual(first.req.supabase, second.req.supabase);
  assert.equal(first.req.supabase.rest.headers.get('Authorization'), 'Bearer token-active-manager');
  assert.equal(second.req.supabase.rest.headers.get('Authorization'), 'Bearer token-active-waiter');

  // Newly signed-up Auth user without a public.profiles row still passes requireAuth for onboarding
  const newUser = await runMiddlewareChain([requireAuth], errorHandler, {
    Authorization: 'Bearer token-no-profile',
  });
  assert.equal(newUser.response.statusCode, 200);
  assert.equal(newUser.req.authUser.id, TEST_IDS.USER_NO_PROFILE);
});

test('requireAuth returns 503 SUPABASE_NOT_CONFIGURED when Supabase env vars are missing', async () => {
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
      import assert from 'node:assert/strict';
      import { requireAuth } from '${requireAuthUrl}';
      await new Promise((resolve) => {
        requireAuth({ get: () => 'Bearer any-token' }, {}, (err) => {
          assert.equal(err.statusCode, 503);
          assert.equal(err.code, 'SUPABASE_NOT_CONFIGURED');
          resolve();
        });
      });
      `,
    ],
    {
      cwd: os.tmpdir(),
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        NODE_ENV: 'test',
        SUPABASE_URL: '',
        SUPABASE_PUBLISHABLE_KEY: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );

  let stderr = '';
  child.stderr.on('data', (d) => (stderr += d.toString()));
  const exitCode = await new Promise((resolve) => child.once('exit', resolve));
  assert.equal(exitCode, 0, stderr);
});
