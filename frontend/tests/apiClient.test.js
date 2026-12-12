import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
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
    envDir: os.tmpdir(), // Isolated empty envDir so local frontend/.env is never loaded
    ssr: { external: ['react', 'react-dom'] },
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });
});

test.after(async () => {
  await vite.close();
});

test('apiClient omits missing auth/tenant headers, updates X-Restaurant-Id synchronously, and protects external origins', async () => {
  const { apiClient, registerRestaurantIdProvider, isTrustedApiTarget } =
    await vite.ssrLoadModule('/src/services/apiClient.js');

  const captured = [];
  const mockAdapter = async (config) => {
    captured.push({ url: config.url, headers: { ...config.headers } });
    return { data: { success: true }, status: 200, statusText: 'OK', headers: {}, config };
  };

  // 1. No token and no selected restaurant -> both headers omitted
  await apiClient.get('/health', { adapter: mockAdapter });
  assert.equal(captured.at(-1).headers.Authorization, undefined);
  assert.equal(captured.at(-1).headers['X-Restaurant-Id'], undefined);

  // 2. Synchronous restaurant switching produces zero stale tenant IDs
  let currentRestaurantId = '11111111-1111-4111-8111-111111111111';
  const unregister = registerRestaurantIdProvider(() => currentRestaurantId);

  await apiClient.get('/orders', { adapter: mockAdapter });
  assert.equal(captured.at(-1).headers['X-Restaurant-Id'], '11111111-1111-4111-8111-111111111111');

  currentRestaurantId = '22222222-2222-4222-8222-222222222222';
  await apiClient.get('/orders', { adapter: mockAdapter });
  assert.equal(captured.at(-1).headers['X-Restaurant-Id'], '22222222-2222-4222-8222-222222222222');

  currentRestaurantId = null;
  await apiClient.get('/orders', { adapter: mockAdapter });
  assert.equal(captured.at(-1).headers['X-Restaurant-Id'], undefined);

  // 3. Cross-origin protection: external, protocol-relative, and caller-overridden baseURLs never receive auth or tenant headers
  currentRestaurantId = '11111111-1111-4111-8111-111111111111';
  assert.equal(
    isTrustedApiTarget('/orders', 'http://localhost:5000/api', 'http://localhost:5000/api'),
    true
  );
  assert.equal(
    isTrustedApiTarget(
      'http://localhost:5000/api/orders',
      'http://localhost:5000/api',
      'http://localhost:5000/api'
    ),
    true
  );
  assert.equal(
    isTrustedApiTarget(
      'https://external.example.com/hook',
      'http://localhost:5000/api',
      'http://localhost:5000/api'
    ),
    false
  );
  assert.equal(
    isTrustedApiTarget(
      '//external.example.com/hook',
      'http://localhost:5000/api',
      'http://localhost:5000/api'
    ),
    false
  );
  assert.equal(
    isTrustedApiTarget('/orders', 'https://attacker.example.com/api', 'http://localhost:5000/api'),
    false
  );

  await apiClient.get('https://external.example.com/hook', {
    adapter: mockAdapter,
    headers: { Authorization: 'Bearer should-be-stripped', 'X-Restaurant-Id': 'should-be-stripped' },
  });
  assert.equal(captured.at(-1).headers.Authorization, undefined);
  assert.equal(captured.at(-1).headers['X-Restaurant-Id'], undefined);

  await apiClient.get('//external.example.com/hook', { adapter: mockAdapter });
  assert.equal(captured.at(-1).headers.Authorization, undefined);
  assert.equal(captured.at(-1).headers['X-Restaurant-Id'], undefined);

  unregister();
});

test('SystemHealthSection renders Supabase PostgreSQL, "Schema: Not checked", and supports all 5 health states', async () => {
  const { AppProvider } = await vite.ssrLoadModule('/src/context/AppContext.jsx');
  const { SystemHealthSection } = await vite.ssrLoadModule(
    '/src/components/landing/SystemHealthSection.jsx'
  );

  const html = renderToStaticMarkup(
    React.createElement(AppProvider, null, React.createElement(SystemHealthSection))
  );
  assert.ok(html.includes('Supabase PostgreSQL'));
  assert.ok(html.includes('Schema: Not checked'));
  assert.ok(html.includes('Awaiting Supabase Config'));
  assert.equal(html.includes('Schema: Verified'), false);
  assert.equal(html.includes('MongoDB'), false);

  const source = await fs.readFile(
    path.resolve(frontendRoot, 'src/components/landing/SystemHealthSection.jsx'),
    'utf8'
  );
  for (const [key, label] of [
    ['not_configured', 'Awaiting Supabase Config'],
    ['reachable', 'API Reachable'],
    ['auth_rejected', 'Invalid API Key'],
    ['degraded', 'API Degraded'],
    ['unreachable', 'API Unreachable'],
  ]) {
    assert.ok(source.includes(`${key}:`), `Expected health state key "${key}"`);
    assert.ok(source.includes(label), `Expected health state label "${label}"`);
  }
});
