import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { TEST_IDS, startMockSupabaseServer } from './helpers/mockSupabaseServer.js';

let uploadAndAttachMenuItemImage;
let removeMenuItemImage;
let createSignedMenuImageUrls;
let cleanupAbandonedRestaurantMedia;
let createApp;
let mock;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

const ITEM_ID = '77777777-7777-4777-8777-777777777777';
const MEDIA_ID = '88888888-8888-4888-8888-888888888888';

const walkFiles = (dir) => {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) results.push(...walkFiles(full));
    else results.push(full);
  }
  return results;
};

const makeSamplePng = () =>
  sharp({
    create: { width: 80, height: 60, channels: 3, background: { r: 210, g: 100, b: 45 } },
  })
    .png()
    .toBuffer();

test.before(async () => {
  mock = await startMockSupabaseServer();
  process.env.NODE_ENV = 'test';
  process.env.SUPABASE_URL = mock.url;
  process.env.SUPABASE_PUBLISHABLE_KEY = mock.publishableKey;
  process.env.SUPABASE_SECRET_KEY = '';
  process.env.CORS_ORIGINS = 'http://localhost:5173';

  ({
    uploadAndAttachMenuItemImage,
    removeMenuItemImage,
    createSignedMenuImageUrls,
    cleanupAbandonedRestaurantMedia,
  } = await import('../src/services/menuMedia.service.js'));
  ({ createApp } = await import('../src/app.js'));
});

test.after(async () => {
  if (mock) await mock.close();
});

test('Issue B Static Hygiene: SUPABASE_SECRET_KEY, createMediaPublisherClient & createGuestGatewayClient stay strictly scoped', () => {
  const forbiddenTokens = [
    'SUPABASE_SECRET_KEY',
    'supabaseSecretKey',
    'createMediaPublisherClient',
    'createGuestGatewayClient',
  ];

  const frontendSrcFiles = walkFiles(path.join(repoRoot, 'frontend', 'src'));
  for (const file of frontendSrcFiles) {
    const content = fs.readFileSync(file, 'utf8');
    for (const token of forbiddenTokens) {
      assert.equal(
        content.includes(token),
        false,
        `Frontend source ${path.relative(repoRoot, file)} must never reference ${token}`
      );
    }
  }

  const allowedMediaFiles = new Set([
    path.normalize(path.join(repoRoot, 'backend', 'src', 'config', 'env.js')),
    path.normalize(path.join(repoRoot, 'backend', 'src', 'config', 'supabase.js')),
    path.normalize(path.join(repoRoot, 'backend', 'src', 'services', 'menuMedia.service.js')),
  ]);

  const allowedGuestGatewayFiles = new Set([
    path.normalize(path.join(repoRoot, 'backend', 'src', 'config', 'supabase.js')),
    path.normalize(path.join(repoRoot, 'backend', 'src', 'services', 'guestQr.service.js')),
    path.normalize(path.join(repoRoot, 'backend', 'src', 'sockets', 'index.js')),
  ]);

  const backendSrcFiles = walkFiles(path.join(repoRoot, 'backend', 'src'));
  for (const file of backendSrcFiles) {
    const normalized = path.normalize(file);
    const content = fs.readFileSync(file, 'utf8');
    for (const token of ['SUPABASE_SECRET_KEY', 'supabaseSecretKey', 'createMediaPublisherClient']) {
      if (content.includes(token)) {
        assert.ok(
          allowedMediaFiles.has(normalized),
          `Unexpected reference to ${token} in ${path.relative(repoRoot, file)}`
        );
      }
    }
    if (content.includes('createGuestGatewayClient')) {
      assert.ok(
        allowedGuestGatewayFiles.has(normalized),
        `Unexpected reference to createGuestGatewayClient in ${path.relative(repoRoot, file)}`
      );
    }
  }
});

test('Issue C (Matching bytes): Stored-object read-back verifies SHA-256 and commits attachment via user-scoped signing', async () => {
  const pngBuffer = await makeSamplePng();
  const objectPath = `${TEST_IDS.REST_A}/${ITEM_ID}/${MEDIA_ID}.webp`;
  let uploadedBuffer = null;
  let commitParams = null;
  let signedWithUserClient = false;

  const userScopedClient = {
    storage: {
      from: (bucket) => {
        assert.equal(bucket, 'menu-images');
        return {
          createSignedUrl: async (pathArg, ttl) => {
            signedWithUserClient = true;
            assert.equal(pathArg, objectPath);
            assert.equal(ttl, 300);
            return { data: { signedUrl: 'https://local.signed.test/verified.webp' }, error: null };
          },
        };
      },
    },
  };

  const publisherClient = {
    rpc: async (fn, params) => {
      if (fn === 'reserve_menu_item_media_upload') {
        return { data: { mediaId: MEDIA_ID, objectPath }, error: null };
      }
      if (fn === 'commit_menu_item_media_attachment') {
        commitParams = params;
        return {
          data: {
            itemId: ITEM_ID,
            itemVersion: 2,
            mediaId: MEDIA_ID,
            objectPath,
            previousMediaId: null,
            previousObjectPath: null,
          },
          error: null,
        };
      }
      throw new Error(`Unexpected RPC ${fn}`);
    },
    storage: {
      from: (bucket) => {
        assert.equal(bucket, 'menu-images');
        return {
          upload: async (p, buf) => {
            assert.equal(p, objectPath);
            uploadedBuffer = Buffer.from(buf);
            return { error: null };
          },
          download: async (p) => {
            assert.equal(p, objectPath);
            return { data: new Blob([uploadedBuffer], { type: 'image/webp' }), error: null };
          },
        };
      },
    },
  };

  const result = await uploadAndAttachMenuItemImage({
    supabase: userScopedClient,
    actorUserId: TEST_IDS.USER_MANAGER,
    restaurantId: TEST_IDS.REST_A,
    itemId: ITEM_ID,
    fileBuffer: pngBuffer,
    expectedItemVersion: 1,
    mediaPublisherClient: publisherClient,
  });

  assert.equal(result.itemVersion, 2);
  assert.equal(result.media.signedUrl, 'https://local.signed.test/verified.webp');
  assert.equal(signedWithUserClient, true);
  assert.ok(commitParams, 'commit_menu_item_media_attachment must be invoked');
  assert.equal(
    commitParams.p_verified_sha256,
    createHash('sha256').update(uploadedBuffer).digest('hex')
  );
});

test('Issue C (Mismatched bytes): Corrupted stored bytes abort commit, delete object, and reconcile cleanup state cleanly', async () => {
  const pngBuffer = await makeSamplePng();
  const objectPath = `${TEST_IDS.REST_A}/${ITEM_ID}/${MEDIA_ID}.webp`;
  let commitCalled = false;
  let removedPaths = null;
  let cleanupArgs = null;

  const publisherClient = {
    rpc: async (fn, params) => {
      if (fn === 'reserve_menu_item_media_upload') {
        return { data: { mediaId: MEDIA_ID, objectPath }, error: null };
      }
      if (fn === 'commit_menu_item_media_attachment') {
        commitCalled = true;
        return { data: {}, error: null };
      }
      if (fn === 'mark_menu_item_media_cleanup_state') {
        cleanupArgs = params;
        return { data: { status: params.p_new_status }, error: null };
      }
      throw new Error(`Unexpected RPC ${fn}`);
    },
    storage: {
      from: () => ({
        upload: async () => ({ error: null }),
        download: async () => ({ data: new Blob([Buffer.from('corrupted-bytes')]), error: null }),
        remove: async (paths) => {
          removedPaths = paths;
          return { error: null };
        },
      }),
    },
  };

  await assert.rejects(
    () =>
      uploadAndAttachMenuItemImage({
        supabase: {},
        actorUserId: TEST_IDS.USER_MANAGER,
        restaurantId: TEST_IDS.REST_A,
        itemId: ITEM_ID,
        fileBuffer: pngBuffer,
        expectedItemVersion: 1,
        mediaPublisherClient: publisherClient,
      }),
    (err) => err.statusCode === 502 && err.code === 'STORAGE_INTEGRITY_MISMATCH'
  );

  assert.equal(commitCalled, false);
  assert.deepEqual(removedPaths, [objectPath]);
  assert.equal(cleanupArgs.p_new_status, 'deleted');
  assert.match(cleanupArgs.p_failure_reason, /digest mismatch/i);
});

test('Issue C (Missing object & failed remove): Read-back returning empty marks cleanup failed when storage remove errors', async () => {
  const pngBuffer = await makeSamplePng();
  const objectPath = `${TEST_IDS.REST_A}/${ITEM_ID}/${MEDIA_ID}.webp`;
  let commitCalled = false;
  let cleanupArgs = null;

  const publisherClient = {
    rpc: async (fn, params) => {
      if (fn === 'reserve_menu_item_media_upload') {
        return { data: { mediaId: MEDIA_ID, objectPath }, error: null };
      }
      if (fn === 'commit_menu_item_media_attachment') {
        commitCalled = true;
        return { data: {}, error: null };
      }
      if (fn === 'mark_menu_item_media_cleanup_state') {
        cleanupArgs = params;
        return { data: { status: params.p_new_status }, error: null };
      }
      throw new Error(`Unexpected RPC ${fn}`);
    },
    storage: {
      from: () => ({
        upload: async () => ({ error: null }),
        download: async () => ({ data: null, error: { message: 'Object not found' } }),
        remove: async () => ({ error: { message: 'Storage delete transient failure' } }),
      }),
    },
  };

  await assert.rejects(
    () =>
      uploadAndAttachMenuItemImage({
        supabase: {},
        actorUserId: TEST_IDS.USER_MANAGER,
        restaurantId: TEST_IDS.REST_A,
        itemId: ITEM_ID,
        fileBuffer: pngBuffer,
        expectedItemVersion: 1,
        mediaPublisherClient: publisherClient,
      }),
    (err) => err.statusCode === 502 && err.code === 'STORAGE_VERIFICATION_FAILED'
  );

  assert.equal(commitCalled, false);
  assert.equal(cleanupArgs.p_new_status, 'failed');
  assert.match(cleanupArgs.p_failure_reason, /Object not found/i);
});

test('Issue C (Read-back rejection): Rejected download stream never leaves attached media and reconciles cleanup', async () => {
  const pngBuffer = await makeSamplePng();
  const objectPath = `${TEST_IDS.REST_A}/${ITEM_ID}/${MEDIA_ID}.webp`;
  let commitCalled = false;
  let cleanupArgs = null;

  const publisherClient = {
    rpc: async (fn, params) => {
      if (fn === 'reserve_menu_item_media_upload') {
        return { data: { mediaId: MEDIA_ID, objectPath }, error: null };
      }
      if (fn === 'commit_menu_item_media_attachment') {
        commitCalled = true;
        return { data: {}, error: null };
      }
      if (fn === 'mark_menu_item_media_cleanup_state') {
        cleanupArgs = params;
        return { data: { status: params.p_new_status }, error: null };
      }
      throw new Error(`Unexpected RPC ${fn}`);
    },
    storage: {
      from: () => ({
        upload: async () => ({ error: null }),
        download: async () => {
          throw new Error('ECONNRESET during read-back');
        },
        remove: async () => ({ error: null }),
      }),
    },
  };

  await assert.rejects(
    () =>
      uploadAndAttachMenuItemImage({
        supabase: {},
        actorUserId: TEST_IDS.USER_MANAGER,
        restaurantId: TEST_IDS.REST_A,
        itemId: ITEM_ID,
        fileBuffer: pngBuffer,
        expectedItemVersion: 1,
        mediaPublisherClient: publisherClient,
      }),
    (err) => err.statusCode === 502 && err.code === 'STORAGE_VERIFICATION_FAILED'
  );

  assert.equal(commitCalled, false);
  assert.equal(cleanupArgs.p_new_status, 'deleted');
  assert.match(cleanupArgs.p_failure_reason, /ECONNRESET/i);
});

test('Issue B HTTP Authorization: Express enforces auth, role, tenant, and venue gates before touching media publisher or leaking secret key', async () => {
  const prevSecret = process.env.SUPABASE_SECRET_KEY;
  process.env.SUPABASE_SECRET_KEY = '';

  const app = createApp();
  const srv = http.createServer(app);
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${srv.address().port}`;
  const validPng = await makeSamplePng();

  try {
    // 1. Unauthenticated upload & detach rejected 401
    const unauthForm = new FormData();
    unauthForm.append('image', new Blob([validPng], { type: 'image/png' }), 'dish.png');
    unauthForm.append('version', '1');
    const unauthPost = await fetch(`${baseUrl}/api/restaurants/menu/items/${ITEM_ID}/image`, {
      method: 'POST',
      headers: {
        'X-Restaurant-Id': TEST_IDS.REST_A,
        'X-Supabase-Secret-Key': 'forged-secret-attempt',
      },
      body: unauthForm,
    });
    assert.equal(unauthPost.status, 401);

    const unauthDel = await fetch(`${baseUrl}/api/restaurants/menu/items/${ITEM_ID}/image?version=1`, {
      method: 'DELETE',
      headers: { 'X-Restaurant-Id': TEST_IDS.REST_A },
    });
    assert.equal(unauthDel.status, 401);

    // 2. Kitchen & Waiter roles denied 403 on both upload & detach
    for (const token of ['token-active-kitchen', 'token-active-waiter']) {
      const form = new FormData();
      form.append('image', new Blob([validPng], { type: 'image/png' }), 'dish.png');
      form.append('version', '1');
      const postRes = await fetch(`${baseUrl}/api/restaurants/menu/items/${ITEM_ID}/image`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'X-Restaurant-Id': TEST_IDS.REST_A },
        body: form,
      });
      assert.equal(postRes.status, 403);
      assert.equal((await postRes.json()).error.code, 'INSUFFICIENT_ROLE');

      const delRes = await fetch(`${baseUrl}/api/restaurants/menu/items/${ITEM_ID}/image?version=1`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}`, 'X-Restaurant-Id': TEST_IDS.REST_A },
      });
      assert.equal(delRes.status, 403);
      assert.equal((await delRes.json()).error.code, 'INSUFFICIENT_ROLE');
    }

    // 3. Cross-tenant access denied 403 before controller/media service
    const crossForm = new FormData();
    crossForm.append('image', new Blob([validPng], { type: 'image/png' }), 'dish.png');
    crossForm.append('version', '1');
    const crossPost = await fetch(`${baseUrl}/api/restaurants/menu/items/${ITEM_ID}/image`, {
      method: 'POST',
      headers: { Authorization: 'Bearer token-active-manager', 'X-Restaurant-Id': TEST_IDS.REST_B },
      body: crossForm,
    });
    assert.equal(crossPost.status, 403);
    assert.equal((await crossPost.json()).error.code, 'RESTAURANT_ACCESS_DENIED');

    // 4. Inactive venue denied 403
    const inactiveDel = await fetch(`${baseUrl}/api/restaurants/menu/items/${ITEM_ID}/image?version=1`, {
      method: 'DELETE',
      headers: {
        Authorization: 'Bearer token-active-manager',
        'X-Restaurant-Id': TEST_IDS.REST_INACTIVE_VENUE,
      },
    });
    assert.equal(inactiveDel.status, 403);
    assert.equal((await inactiveDel.json()).error.code, 'RESTAURANT_INACTIVE');

    // 5. Missing media publisher secret key fails closed with 503 when authorized owner/manager reaches media service
    const missingKeyForm = new FormData();
    missingKeyForm.append('image', new Blob([validPng], { type: 'image/png' }), 'dish.png');
    missingKeyForm.append('version', '1');
    const missingKeyPost = await fetch(`${baseUrl}/api/restaurants/menu/items/${ITEM_ID}/image`, {
      method: 'POST',
      headers: { Authorization: 'Bearer token-active-manager', 'X-Restaurant-Id': TEST_IDS.REST_A },
      body: missingKeyForm,
    });
    assert.equal(missingKeyPost.status, 503);
    const missingKeyBody = await missingKeyPost.json();
    assert.equal(missingKeyBody.error.code, 'MEDIA_STORAGE_NOT_CONFIGURED');
    assert.equal(JSON.stringify(missingKeyBody).includes('service_role'), false);

    // 6. Ordinary non-media authenticated & public endpoints still function cleanly without SUPABASE_SECRET_KEY
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const currentRes = await fetch(`${baseUrl}/api/restaurants/current`, {
      headers: { Authorization: 'Bearer token-active-manager', 'X-Restaurant-Id': TEST_IDS.REST_A },
    });
    assert.equal(currentRes.status, 200);

    // 7. Invalid version on detach throws clean 400 without creating publisher client
    await assert.rejects(
      () =>
        removeMenuItemImage({
          actorUserId: TEST_IDS.USER_MANAGER,
          restaurantId: TEST_IDS.REST_A,
          itemId: ITEM_ID,
          expectedItemVersion: 0,
        }),
      (err) => err.statusCode === 400 && err.code === 'INVALID_VERSION'
    );
  } finally {
    if (prevSecret === undefined) delete process.env.SUPABASE_SECRET_KEY;
    else process.env.SUPABASE_SECRET_KEY = prevSecret;
    await new Promise((resolve) => srv.close(resolve));
  }
});

test('MED-01: createSignedMenuImageUrls batches requests (300s TTL), filters cross-tenant paths, handles empty/missing/errors, and chunks large menus', async () => {
  // 1. Empty list makes zero Storage calls
  let calls = [];
  const emptyClient = {
    storage: {
      from: () => ({
        createSignedUrls: async (paths, ttl) => {
          calls.push({ paths, ttl });
          return { data: [], error: null };
        },
      }),
    },
  };
  const emptyResult = await createSignedMenuImageUrls(emptyClient, [], { restaurantId: TEST_IDS.REST_A });
  assert.equal(emptyResult.size, 0);
  assert.equal(calls.length, 0);

  // 2. Multiple images, duplicates, missing object error, and foreign tenant path filtering
  const pathA1 = `${TEST_IDS.REST_A}/${ITEM_ID}/a1.webp`;
  const pathA2 = `${TEST_IDS.REST_A}/${ITEM_ID}/a2.webp`;
  const pathMissing = `${TEST_IDS.REST_A}/${ITEM_ID}/missing.webp`;
  const pathForeignB = `${TEST_IDS.REST_B}/${ITEM_ID}/foreign.webp`;

  calls = [];
  const batchClient = {
    storage: {
      from: (bucket) => {
        assert.equal(bucket, 'menu-images');
        return {
          createSignedUrls: async (paths, ttl) => {
            calls.push({ paths, ttl });
            return {
              data: [
                { path: pathA1, signedUrl: 'https://signed.local/a1.webp?token=1', error: null },
                { path: pathA2, signedUrl: 'https://signed.local/a2.webp?token=2', error: null },
                { path: pathMissing, signedUrl: null, error: 'Object not found' },
              ],
              error: null,
            };
          },
        };
      },
    },
  };

  const batchMap = await createSignedMenuImageUrls(
    batchClient,
    [pathA1, pathA1, pathA2, pathMissing, pathForeignB, null, ''],
    { restaurantId: TEST_IDS.REST_A }
  );
  assert.equal(calls.length, 1, 'All same-restaurant images should be signed in a single batch call');
  assert.equal(calls[0].ttl, 300);
  assert.deepEqual(calls[0].paths, [pathA1, pathA2, pathMissing]);
  assert.equal(batchMap.get(pathA1), 'https://signed.local/a1.webp?token=1');
  assert.equal(batchMap.get(pathA2), 'https://signed.local/a2.webp?token=2');
  assert.equal(batchMap.has(pathMissing), false);
  assert.equal(batchMap.has(pathForeignB), false);

  // 3. Large menu (250 items) chunks into 3 batched calls (100, 100, 50)
  const largePaths = Array.from({ length: 250 }, (_, i) => `${TEST_IDS.REST_A}/${ITEM_ID}/dish-${i}.webp`);
  const chunkSizes = [];
  const largeClient = {
    storage: {
      from: () => ({
        createSignedUrls: async (paths, ttl) => {
          assert.equal(ttl, 300);
          chunkSizes.push(paths.length);
          return {
            data: paths.map((p, idx) => ({ path: p, signedUrl: `https://signed.local/${idx}`, error: null })),
            error: null,
          };
        },
      }),
    },
  };
  const largeMap = await createSignedMenuImageUrls(largeClient, largePaths, { restaurantId: TEST_IDS.REST_A });
  assert.deepEqual(chunkSizes, [100, 100, 50]);
  assert.equal(largeMap.size, 250);

  // 4. Storage error / thrown exception degrades gracefully to empty map without crashing
  const errorClient = {
    storage: {
      from: () => ({
        createSignedUrls: async () => {
          throw new Error('Storage temporarily unavailable');
        },
      }),
    },
  };
  const errMap = await createSignedMenuImageUrls(errorClient, [pathA1], { restaurantId: TEST_IDS.REST_A });
  assert.equal(errMap.size, 0);
});

test('MED-02: cleanupAbandonedRestaurantMedia safely cleans expired/failed rows, preserves attached/active reservations, isolates tenants, handles partial failures, and is idempotent', async () => {
  const nowIso = '2026-12-21T12:00:00.000Z';
  const expiredReservedId = '11111111-1111-4111-8111-000000000001';
  const failedRetryId = '11111111-1111-4111-8111-000000000002';
  const pendingDeleteFailId = '11111111-1111-4111-8111-000000000003';
  const attachedProtectedId = '11111111-1111-4111-8111-000000000004';
  const activeUnexpiredId = '11111111-1111-4111-8111-000000000005';
  const crossTenantForeignId = '11111111-1111-4111-8111-000000000006';

  const mockRows = [
    {
      id: expiredReservedId,
      restaurant_id: TEST_IDS.REST_A,
      object_path: `${TEST_IDS.REST_A}/${ITEM_ID}/${expiredReservedId}.webp`,
      status: 'reserved',
      expires_at: '2026-12-21T11:30:00.000Z',
    },
    {
      id: failedRetryId,
      restaurant_id: TEST_IDS.REST_A,
      object_path: `${TEST_IDS.REST_A}/${ITEM_ID}/${failedRetryId}.webp`,
      status: 'failed',
      expires_at: '2026-12-21T11:00:00.000Z',
    },
    {
      id: pendingDeleteFailId,
      restaurant_id: TEST_IDS.REST_A,
      object_path: `${TEST_IDS.REST_A}/${ITEM_ID}/${pendingDeleteFailId}.webp`,
      status: 'deletion_pending',
      expires_at: '2026-12-21T11:00:00.000Z',
    },
    // Defense-in-depth rows that MUST be skipped even if returned by storage/query layer
    {
      id: attachedProtectedId,
      restaurant_id: TEST_IDS.REST_A,
      object_path: `${TEST_IDS.REST_A}/${ITEM_ID}/${attachedProtectedId}.webp`,
      status: 'attached',
      expires_at: '2026-12-21T11:00:00.000Z',
    },
    {
      id: activeUnexpiredId,
      restaurant_id: TEST_IDS.REST_A,
      object_path: `${TEST_IDS.REST_A}/${ITEM_ID}/${activeUnexpiredId}.webp`,
      status: 'reserved',
      expires_at: '2026-12-21T12:14:00.000Z',
    },
    {
      id: crossTenantForeignId,
      restaurant_id: TEST_IDS.REST_B,
      object_path: `${TEST_IDS.REST_B}/${ITEM_ID}/${crossTenantForeignId}.webp`,
      status: 'expired',
      expires_at: '2026-12-21T11:00:00.000Z',
    },
  ];

  const removedPaths = [];
  const rpcCalls = [];
  let runNumber = 0;

  const publisherMock = {
    from: (table) => {
      assert.equal(table, 'menu_item_media');
      const chain = {
        select: () => chain,
        eq: (col, val) => {
          assert.equal(col, 'restaurant_id');
          assert.equal(val, TEST_IDS.REST_A);
          return chain;
        },
        or: () => chain,
        order: () => chain,
        limit: async () => {
          runNumber += 1;
          return { data: runNumber === 1 ? mockRows : [], error: null };
        },
      };
      return chain;
    },
    storage: {
      from: (bucket) => {
        assert.equal(bucket, 'menu-images');
        return {
          remove: async (paths) => {
            removedPaths.push(...paths);
            if (paths[0].includes(pendingDeleteFailId)) {
              return { error: { message: 'Transient Storage remove error' } };
            }
            return { error: null };
          },
        };
      },
    },
    rpc: async (fn, params) => {
      assert.equal(fn, 'mark_menu_item_media_cleanup_state');
      rpcCalls.push(params);
      return { data: { status: params.p_new_status }, error: null };
    },
  };

  const firstRun = await cleanupAbandonedRestaurantMedia({
    restaurantId: TEST_IDS.REST_A,
    mediaPublisherClient: publisherMock,
    nowIso,
  });

  assert.equal(firstRun.scannedCount, 6);
  assert.equal(firstRun.deletedCount, 2);
  assert.equal(firstRun.failedCount, 1);
  assert.equal(firstRun.skippedCount, 3);

  assert.deepEqual(removedPaths, [
    `${TEST_IDS.REST_A}/${ITEM_ID}/${expiredReservedId}.webp`,
    `${TEST_IDS.REST_A}/${ITEM_ID}/${failedRetryId}.webp`,
    `${TEST_IDS.REST_A}/${ITEM_ID}/${pendingDeleteFailId}.webp`,
  ]);
  assert.equal(
    rpcCalls.find((c) => c.p_media_id === expiredReservedId)?.p_new_status,
    'deleted'
  );
  assert.equal(
    rpcCalls.find((c) => c.p_media_id === failedRetryId)?.p_new_status,
    'deleted'
  );
  assert.equal(
    rpcCalls.find((c) => c.p_media_id === pendingDeleteFailId)?.p_new_status,
    'failed'
  );

  // Second idempotent run when no abandoned rows remain performs zero Storage removes
  const secondRun = await cleanupAbandonedRestaurantMedia({
    restaurantId: TEST_IDS.REST_A,
    mediaPublisherClient: publisherMock,
    nowIso,
  });
  assert.deepEqual(secondRun, { scannedCount: 0, deletedCount: 0, failedCount: 0, skippedCount: 0 });
  assert.equal(removedPaths.length, 3);
});
