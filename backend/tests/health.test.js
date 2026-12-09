import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { startMockSupabaseServer } from './helpers/mockSupabaseServer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverEntry = path.resolve(__dirname, '../src/server.js');

const waitForUrl = async (url, timeoutMs = 10000) => {
  const start = Date.now();
  let lastErr = null;
  while (Date.now() - start < timeoutMs) {
    try {
      return await fetch(url);
    } catch (err) {
      lastErr = err;
    }
    await delay(150);
  }
  throw new Error(`Timed out waiting for ${url}: ${lastErr?.cause?.message || lastErr?.message}`);
};

test('isolated backend boots without Supabase config, enforces CORS/404, and shuts down cleanly', async () => {
  const port = 5190 + Math.floor(Math.random() * 500);
  const proc = spawn(process.execPath, [serverEntry], {
    cwd: os.tmpdir(),
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      NODE_ENV: 'development',
      PORT: String(port),
      CORS_ORIGINS: 'http://localhost:5173',
      SUPABASE_URL: '',
      SUPABASE_PUBLISHABLE_KEY: '',
      APP_NAME: 'SmartServe API',
      APP_VERSION: '0.1.0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stdout = '';
  let stderr = '';
  proc.stdout.on('data', (d) => (stdout += d.toString()));
  proc.stderr.on('data', (d) => (stderr += d.toString()));

  try {
    const healthRes = await waitForUrl(`http://127.0.0.1:${port}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.success, true);
    assert.equal(healthJson.data.database.provider, 'supabase-postgresql');
    assert.equal(healthJson.data.database.configured, false);
    assert.equal(healthJson.data.database.apiStatus, 'not_configured');
    assert.equal(healthJson.data.database.schemaReady, null);
    assert.equal(healthJson.data.database.schemaStatus, 'not_checked');
    assert.equal(healthJson.data.realtime.initialized, true);
    assert.equal('readyState' in healthJson.data.database, false);

    const corsOk = await fetch(`http://127.0.0.1:${port}/api/health`, {
      headers: { Origin: 'http://localhost:5173' },
    });
    assert.equal(corsOk.status, 200);
    assert.equal(corsOk.headers.get('access-control-allow-origin'), 'http://localhost:5173');
    assert.equal(corsOk.headers.get('access-control-allow-credentials'), 'true');

    const corsDenied = await fetch(`http://127.0.0.1:${port}/api/health`, {
      headers: { Origin: 'https://untrusted.example.com' },
    });
    assert.equal(corsDenied.status, 403);
    assert.equal((await corsDenied.json()).error.code, 'CORS_ORIGIN_DENIED');

    const notFound = await fetch(`http://127.0.0.1:${port}/api/unknown-route`);
    assert.equal(notFound.status, 404);
    assert.equal((await notFound.json()).error.code, 'ROUTE_NOT_FOUND');

    const exitPromise = new Promise((resolve) =>
      proc.once('exit', (code, signal) => resolve({ code, signal }))
    );
    proc.kill('SIGTERM');
    const exitInfo = await Promise.race([
      exitPromise,
      delay(4000).then(() => ({ timeout: true })),
    ]);
    assert.notEqual(exitInfo.timeout, true, 'Server should exit cleanly on SIGTERM');
    assert.ok(stdout.includes('running in development mode'));
    assert.ok(stderr.includes('not configured'));
  } finally {
    if (proc.exitCode === null) {
      proc.kill('SIGKILL');
    }
  }
});

test('checkSupabaseHealth reports reachable, auth_rejected, degraded, and unreachable states accurately', async () => {
  const mock = await startMockSupabaseServer();
  process.env.NODE_ENV = 'test';
  process.env.SUPABASE_URL = mock.url;
  process.env.SUPABASE_PUBLISHABLE_KEY = mock.publishableKey;

  const { checkSupabaseHealth } = await import('../src/config/supabase.js');

  try {
    mock.setHealthMode('reachable');
    const reachable = await checkSupabaseHealth();
    assert.equal(reachable.apiStatus, 'reachable');
    assert.equal(reachable.httpStatus, 200);
    assert.equal(reachable.schemaReady, null);
    assert.equal(reachable.schemaStatus, 'not_checked');

    mock.setHealthMode('auth_rejected');
    const rejected = await checkSupabaseHealth();
    assert.equal(rejected.apiStatus, 'auth_rejected');
    assert.equal(rejected.httpStatus, 401);
    assert.equal(rejected.schemaReady, null);

    mock.setHealthMode('degraded');
    const degraded = await checkSupabaseHealth();
    assert.equal(degraded.apiStatus, 'degraded');
    assert.equal(degraded.httpStatus, 503);
    assert.equal(degraded.schemaReady, null);

    await mock.close();
    const unreachable = await checkSupabaseHealth();
    assert.equal(unreachable.apiStatus, 'unreachable');
    assert.equal(unreachable.httpStatus, null);
    assert.equal(unreachable.schemaReady, null);
  } finally {
    await mock.close().catch(() => {});
  }
});
