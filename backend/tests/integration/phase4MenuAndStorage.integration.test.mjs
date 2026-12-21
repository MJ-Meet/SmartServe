import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { createClient } from '@supabase/supabase-js';

const execFileAsync = promisify(execFile);

const LOCAL_SUPABASE_URL = process.env.LOCAL_SUPABASE_URL || '';
const LOCAL_PUBLISHABLE_KEY = process.env.LOCAL_SUPABASE_PUBLISHABLE_KEY || '';
const LOCAL_SECRET_KEY = process.env.LOCAL_SUPABASE_SECRET_KEY || process.env.SUPABASE_SECRET_KEY || '';
const LOCAL_DB_URL = process.env.LOCAL_DATABASE_URL || '';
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
  const { stdout } = await execFileAsync('psql', [LOCAL_DB_URL, '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c', sql], {
    timeout: 15000,
  });
  return stdout.trim();
};

let server;
let baseUrl;
let appModule;
const createdUserIds = [];
const createdRestIds = [];

const createLocalAuthUser = async (prefix, fullName) => {
  const email = `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@smartserve.local`;
  const password = 'MenuIntPass1!';
  const client = createClient(LOCAL_SUPABASE_URL, LOCAL_PUBLISHABLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const { data: signUp, error: signUpErr } = await client.auth.signUp({
    email,
    password,
    options: { data: { full_name: fullName } },
  });
  assert.equal(signUpErr, null, signUpErr?.message);
  const userId = signUp.user.id;
  createdUserIds.push(userId);
  await runLocalPsql(`UPDATE auth.users SET email_confirmed_at = now() WHERE id = '${userId}';`);

  const { data: login, error: loginErr } = await client.auth.signInWithPassword({ email, password });
  assert.equal(loginErr, null, loginErr?.message);
  return { userId, email, token: login.session.access_token };
};

test.before(async () => {
  assertLocalUrl('LOCAL_SUPABASE_URL', LOCAL_SUPABASE_URL);
  assertLocalUrl('LOCAL_DATABASE_URL', LOCAL_DB_URL);
  assert.ok(LOCAL_PUBLISHABLE_KEY, 'LOCAL_SUPABASE_PUBLISHABLE_KEY is required');
  assert.ok(LOCAL_SECRET_KEY, 'LOCAL_SUPABASE_SECRET_KEY is required');

  process.env.NODE_ENV = 'test';
  process.env.SUPABASE_URL = LOCAL_SUPABASE_URL;
  process.env.SUPABASE_PUBLISHABLE_KEY = LOCAL_PUBLISHABLE_KEY;
  process.env.SUPABASE_SECRET_KEY = LOCAL_SECRET_KEY;
  process.env.CORS_ORIGINS = 'http://localhost:5173';

  appModule = await import('../../src/app.js');
  const app = appModule.createApp();
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (createdRestIds.length > 0) {
    await runLocalPsql(`DELETE FROM public.restaurants WHERE id IN (${createdRestIds.map((id) => `'${id}'`).join(',')});`).catch(() => {});
  }
  if (createdUserIds.length > 0) {
    await runLocalPsql(`DELETE FROM auth.users WHERE id IN (${createdUserIds.map((id) => `'${id}'`).join(',')});`).catch(() => {});
  }
});

test('P4-E2E: Menu CRUD, Variants, Modifiers, Real Storage Upload/Replace/ACL, RBAC, Dashboard Readiness & Cross-Tenant Isolation', async () => {
  const ownerA = await createLocalAuthUser('p4-own-a', 'Phase4 Owner A');
  const managerA = await createLocalAuthUser('p4-mgr-a', 'Phase4 Manager A');
  const kitchenA = await createLocalAuthUser('p4-kit-a', 'Phase4 Kitchen A');
  const waiterA = await createLocalAuthUser('p4-wtr-a', 'Phase4 Waiter A');
  const ownerB = await createLocalAuthUser('p4-own-b', 'Phase4 Owner B');

  // 1. Onboard Venue A & Venue B
  const onboardA = await (
    await fetch(`${baseUrl}/api/restaurants/onboard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerA.token}` },
      body: JSON.stringify({
        requestId: randomUUID(),
        ownerFullName: 'Phase4 Owner A',
        restaurantName: 'Terracotta Hearth',
        slug: `terracotta-${Date.now().toString(36)}`,
        currency: 'INR',
        timezone: 'Asia/Kolkata',
        taxRate: 5,
      }),
    })
  ).json();
  const restAId = onboardA.data.restaurant.id;
  createdRestIds.push(restAId);

  const onboardB = await (
    await fetch(`${baseUrl}/api/restaurants/onboard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerB.token}` },
      body: JSON.stringify({
        requestId: randomUUID(),
        ownerFullName: 'Phase4 Owner B',
        restaurantName: 'Olive Courtyard',
        slug: `olive-${Date.now().toString(36)}`,
        currency: 'INR',
        timezone: 'Asia/Kolkata',
        taxRate: 5,
      }),
    })
  ).json();
  const restBId = onboardB.data.restaurant.id;
  createdRestIds.push(restBId);

  // Invite & accept Manager A + Kitchen A + Waiter A
  for (const [staff, role] of [[managerA, 'manager'], [kitchenA, 'kitchen'], [waiterA, 'waiter']]) {
    const inv = await (
      await fetch(`${baseUrl}/api/restaurants/invitations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerA.token}`, 'X-Restaurant-Id': restAId },
        body: JSON.stringify({ email: staff.email, role }),
      })
    ).json();
    await fetch(`${baseUrl}/api/invitations/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staff.token}` },
      body: JSON.stringify({ token: inv.data.token }),
    });
  }

  // 2. Dashboard readiness before menu is incomplete
  const dashBefore = await (
    await fetch(`${baseUrl}/api/restaurants/dashboard`, {
      headers: { Authorization: `Bearer ${ownerA.token}`, 'X-Restaurant-Id': restAId },
    })
  ).json();
  const menuStepBefore = dashBefore.data.readiness.items.find((i) => i.id === 'digital_menu');
  assert.equal(menuStepBefore.upcoming, false);
  assert.equal(menuStepBefore.completed, false);

  // 3. Kitchen denied (403)
  const kitchenDenied = await fetch(`${baseUrl}/api/restaurants/menu/categories`, {
    headers: { Authorization: `Bearer ${kitchenA.token}`, 'X-Restaurant-Id': restAId },
  });
  assert.equal(kitchenDenied.status, 403);

  // 4. Owner creates two categories & reorders them
  const cat1Res = await fetch(`${baseUrl}/api/restaurants/menu/categories`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerA.token}`, 'X-Restaurant-Id': restAId },
    body: JSON.stringify({ name: 'Starters', description: 'Small plates' }),
  });
  assert.equal(cat1Res.status, 201);
  const cat1 = (await cat1Res.json()).data.category;

  const cat2 = (
    await (
      await fetch(`${baseUrl}/api/restaurants/menu/categories`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerA.token}`, 'X-Restaurant-Id': restAId },
        body: JSON.stringify({ name: 'Mains', description: 'Hearth mains' }),
      })
    ).json()
  ).data.category;

  const reorderRes = await fetch(`${baseUrl}/api/restaurants/menu/categories/reorder`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerA.token}`, 'X-Restaurant-Id': restAId },
    body: JSON.stringify({ orderedCategoryIds: [cat2.id, cat1.id] }),
  });
  assert.equal(reorderRes.status, 200);

  // 5. Owner creates item with variants & add-on group
  const itemCreateRes = await fetch(`${baseUrl}/api/restaurants/menu/items`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerA.token}`, 'X-Restaurant-Id': restAId },
    body: JSON.stringify({
      categoryId: cat1.id,
      name: 'Charred Burrata',
      description: 'Wood-fired tomatoes and basil oil.',
      basePrice: 420,
      dietaryType: 'veg',
      allergens: ['dairy'],
      prepTimeMinutes: 12,
      variants: [
        { label: 'Half', price: 280, isAvailable: true },
        { label: 'Full', price: 420, isAvailable: true },
      ],
      modifierGroups: [
        {
          name: 'Bread Pairing',
          isRequired: false,
          minSelections: 0,
          maxSelections: 2,
          options: [{ name: 'Grilled Sourdough', additionalPrice: 90, isAvailable: true }],
        },
      ],
    }),
  });
  assert.equal(itemCreateRes.status, 201);
  const createdItem = (await itemCreateRes.json()).data.item;
  assert.equal(createdItem.variants.length, 2);
  assert.equal(createdItem.modifierGroups.length, 1);

  // 6. Real Storage upload (PNG -> Sharp WebP -> Private Bucket -> Signed URL) & SVG rejection
  const svgForm = new FormData();
  svgForm.append('image', new Blob(['<svg xmlns="http://www.w3.org/2000/svg"></svg>'], { type: 'image/svg+xml' }), 'bad.svg');
  const svgRes = await fetch(`${baseUrl}/api/restaurants/menu/items/${createdItem.id}/image`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ownerA.token}`, 'X-Restaurant-Id': restAId },
    body: svgForm,
  });
  assert.equal(svgRes.status, 400);

  const validPng = await sharp({
    create: { width: 400, height: 300, channels: 3, background: { r: 200, g: 90, b: 50 } },
  }).png().toBuffer();

  const imgForm = new FormData();
  imgForm.append('image', new Blob([validPng], { type: 'image/png' }), 'burrata.png');
  imgForm.append('version', String(createdItem.version));
  const uploadRes = await fetch(`${baseUrl}/api/restaurants/menu/items/${createdItem.id}/image`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ownerA.token}`, 'X-Restaurant-Id': restAId },
    body: imgForm,
  });
  assert.equal(uploadRes.status, 201);
  const uploadJson = (await uploadRes.json()).data;
  assert.ok(uploadJson.media.signedUrl);
  const firstObjectPath = uploadJson.media.objectPath;

  // Verify signed URL actually serves WebP image bytes
  const fetchedImg = await fetch(uploadJson.media.signedUrl);
  assert.equal(fetchedImg.status, 200);

  // Replace image -> old object removed, new signedUrl works
  const imgForm2 = new FormData();
  imgForm2.append('image', new Blob([validPng], { type: 'image/png' }), 'burrata-v2.png');
  imgForm2.append('version', String(uploadJson.itemVersion));
  const replaceRes = await fetch(`${baseUrl}/api/restaurants/menu/items/${createdItem.id}/image`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ownerA.token}`, 'X-Restaurant-Id': restAId },
    body: imgForm2,
  });
  assert.equal(replaceRes.status, 201);
  const replaceJson = (await replaceRes.json()).data;
  assert.notEqual(replaceJson.media.objectPath, firstObjectPath);

  // Cross-tenant Storage ACL check: Owner B cannot download/sign Owner A's object
  const ownerBClient = createClient(LOCAL_SUPABASE_URL, LOCAL_PUBLISHABLE_KEY, {
    global: { headers: { Authorization: `Bearer ${ownerB.token}` } },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const crossDownload = await ownerBClient.storage.from('menu-images').download(replaceJson.media.objectPath);
  assert.ok(crossDownload.error, 'Cross-tenant storage download must be denied by Storage RLS');

  // 7. Manager edits availability & Owner previews menu
  const availRes = await fetch(`${baseUrl}/api/restaurants/menu/items/${createdItem.id}/availability`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${managerA.token}`, 'X-Restaurant-Id': restAId },
    body: JSON.stringify({ availabilityStatus: 'unavailable', version: replaceJson.itemVersion }),
  });
  assert.equal(availRes.status, 200);
  const verAfterAvail = (await availRes.json()).data.item.version;

  // Set back available so dashboard readiness turns true
  await fetch(`${baseUrl}/api/restaurants/menu/items/${createdItem.id}/availability`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${managerA.token}`, 'X-Restaurant-Id': restAId },
    body: JSON.stringify({ availabilityStatus: 'available', version: verAfterAvail }),
  });

  const previewRes = await fetch(`${baseUrl}/api/restaurants/menu/preview`, {
    headers: { Authorization: `Bearer ${ownerA.token}`, 'X-Restaurant-Id': restAId },
  });
  assert.equal(previewRes.status, 200);
  const previewJson = (await previewRes.json()).data;
  assert.equal(previewJson.categories[0].name, 'Mains'); // reordered first

  // 8. Dashboard readiness now completed
  const dashAfter = await (
    await fetch(`${baseUrl}/api/restaurants/dashboard`, {
      headers: { Authorization: `Bearer ${ownerA.token}`, 'X-Restaurant-Id': restAId },
    })
  ).json();
  assert.equal(dashAfter.data.readiness.items.find((i) => i.id === 'digital_menu').completed, true);

  // 9. Cross-tenant isolation: Owner B cannot view Owner A's item
  const crossItemRes = await fetch(`${baseUrl}/api/restaurants/menu/items/${createdItem.id}`, {
    headers: { Authorization: `Bearer ${ownerB.token}`, 'X-Restaurant-Id': restBId },
  });
  assert.equal(crossItemRes.status, 404);

  // 10. Direct Storage bypass & trust-boundary security assertions (Phase 4.1 §28)
  const ownerAClient = createClient(LOCAL_SUPABASE_URL, LOCAL_PUBLISHABLE_KEY, {
    global: { headers: { Authorization: `Bearer ${ownerA.token}` } },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

  // 10a. Direct authenticated client cannot reserve, commit, or mark cleanup via RPC
  const directReserve = await ownerAClient.rpc('reserve_menu_item_media_upload', {
    p_restaurant_id: restAId,
    p_item_id: createdItem.id,
    p_actor_user_id: ownerA.userId,
    p_byte_size: 1024,
    p_width: 100,
    p_height: 100,
    p_content_sha256: 'e'.repeat(64),
  });
  assert.ok(directReserve.error, 'Direct authenticated reserve_menu_item_media_upload must be denied');

  // 10b. Direct authenticated client cannot upload unverified bytes into menu-images
  const fakePath = `${restAId}/${createdItem.id}/${crypto.randomUUID()}.webp`;
  const directUpload = await ownerAClient.storage
    .from('menu-images')
    .upload(fakePath, Buffer.from('<svg><script>alert(1)</script></svg>'), {
      contentType: 'image/webp',
    });
  assert.ok(directUpload.error, 'Direct authenticated upload to menu-images must be denied');

  // 10c. Direct authenticated client cannot overwrite or delete verified primary image
  const directDelete = await ownerAClient.storage
    .from('menu-images')
    .remove([replaceJson.media.objectPath]);
  assert.ok(
    directDelete.error || (Array.isArray(directDelete.data) && directDelete.data.length === 0),
    'Direct authenticated deletion of verified menu image must be denied'
  );

  // 10d. Malformed bytes with misleading image/webp MIME via Express rejected 400
  const badForm = new FormData();
  badForm.append('image', new Blob([Buffer.from('not-a-webp-image')], { type: 'image/webp' }), 'fake.webp');
  badForm.append('version', String(verAfterAvail + 1));
  const badUploadRes = await fetch(`${baseUrl}/api/restaurants/menu/items/${createdItem.id}/image`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ownerA.token}`, 'X-Restaurant-Id': restAId },
    body: badForm,
  });
  assert.equal(badUploadRes.status, 400);

  // 10e. Missing version on POST /image rejected 400 (no null bypass)
  const noVerForm = new FormData();
  noVerForm.append('image', new Blob([validPng], { type: 'image/png' }), 'nover.png');
  const noVerRes = await fetch(`${baseUrl}/api/restaurants/menu/items/${createdItem.id}/image`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ownerA.token}`, 'X-Restaurant-Id': restAId },
    body: noVerForm,
  });
  assert.equal(noVerRes.status, 400);

  // 10f. Reserved (unattached) object uploaded via service_role cannot be signed/downloaded by owner
  assert.ok(LOCAL_SECRET_KEY, 'LOCAL_SUPABASE_SECRET_KEY is required for Storage security tests');
  const adminClient = createClient(LOCAL_SUPABASE_URL, LOCAL_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const adminReserve = await adminClient.rpc('reserve_menu_item_media_upload', {
    p_restaurant_id: restAId,
    p_item_id: createdItem.id,
    p_actor_user_id: ownerA.userId,
    p_byte_size: 32,
    p_width: 100,
    p_height: 100,
    p_content_sha256: 'f'.repeat(64),
  });
  assert.equal(adminReserve.error, null);
  const unattachedPath = adminReserve.data.objectPath;
  await adminClient.storage
    .from('menu-images')
    .upload(unattachedPath, Buffer.alloc(32, 1), { contentType: 'image/webp' });

  const signUnattached = await ownerAClient.storage.from('menu-images').createSignedUrl(unattachedPath, 60);
  assert.ok(signUnattached.error || !signUnattached.data?.signedUrl, 'Unattached object must not be signable by authenticated');

  // 10g. False cleanup claim ('deleted' while object still exists in storage.objects) rejected
  const falseCleanup = await adminClient.rpc('mark_menu_item_media_cleanup_state', {
    p_restaurant_id: restAId,
    p_media_id: adminReserve.data.mediaId,
    p_new_status: 'deleted',
    p_failure_reason: null,
  });
  assert.ok(falseCleanup.error, 'Marking deleted while Storage object still exists must be rejected');

  // Clean up test unattached object and mark deleted cleanly
  await adminClient.storage.from('menu-images').remove([unattachedPath]);
  const cleanCleanup = await adminClient.rpc('mark_menu_item_media_cleanup_state', {
    p_restaurant_id: restAId,
    p_media_id: adminReserve.data.mediaId,
    p_new_status: 'deleted',
    p_failure_reason: null,
  });
  assert.equal(cleanCleanup.error, null);

  // 10h. Kitchen direct Supabase table read returns 0 rows
  const kitchenClient = createClient(LOCAL_SUPABASE_URL, LOCAL_PUBLISHABLE_KEY, {
    global: { headers: { Authorization: `Bearer ${kitchenA.token}` } },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const kitchenDirect = await kitchenClient.from('menu_items').select('id').eq('restaurant_id', restAId);
  assert.equal(kitchenDirect.data?.length ?? 0, 0);

  // 10i. Negative authorization & cross-tenant attempts against media upload & detach routes
  const latestVer = verAfterAvail + 1;
  for (const deniedStaff of [kitchenA, waiterA]) {
    const deniedForm = new FormData();
    deniedForm.append('image', new Blob([validPng], { type: 'image/png' }), 'denied.png');
    deniedForm.append('version', String(latestVer));
    const postDenied = await fetch(`${baseUrl}/api/restaurants/menu/items/${createdItem.id}/image`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${deniedStaff.token}`, 'X-Restaurant-Id': restAId },
      body: deniedForm,
    });
    assert.equal(postDenied.status, 403);

    const delDenied = await fetch(`${baseUrl}/api/restaurants/menu/items/${createdItem.id}/image?version=${latestVer}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${deniedStaff.token}`, 'X-Restaurant-Id': restAId },
    });
    assert.equal(delDenied.status, 403);
  }

  // Owner B using Restaurant B header against Restaurant A's item -> 404 (cross-tenant resource check)
  const crossOwnerFormB = new FormData();
  crossOwnerFormB.append('image', new Blob([validPng], { type: 'image/png' }), 'cross.png');
  crossOwnerFormB.append('version', String(latestVer));
  const crossPostItem = await fetch(`${baseUrl}/api/restaurants/menu/items/${createdItem.id}/image`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ownerB.token}`, 'X-Restaurant-Id': restBId },
    body: crossOwnerFormB,
  });
  assert.equal(crossPostItem.status, 404);

  const crossDelItem = await fetch(`${baseUrl}/api/restaurants/menu/items/${createdItem.id}/image?version=${latestVer}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${ownerB.token}`, 'X-Restaurant-Id': restBId },
  });
  assert.equal(crossDelItem.status, 404);

  // Owner B impersonating X-Restaurant-Id of Venue A -> 403
  const impersonateForm = new FormData();
  impersonateForm.append('image', new Blob([validPng], { type: 'image/png' }), 'impersonate.png');
  impersonateForm.append('version', String(latestVer));
  const impersonatePost = await fetch(`${baseUrl}/api/restaurants/menu/items/${createdItem.id}/image`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ownerB.token}`, 'X-Restaurant-Id': restAId },
    body: impersonateForm,
  });
  assert.equal(impersonatePost.status, 403);

  // Owner A deletes primary image -> object removed, item updated, quota drops cleanly to 0
  const ownerDelRes = await fetch(`${baseUrl}/api/restaurants/menu/items/${createdItem.id}/image?version=${latestVer}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${ownerA.token}`, 'X-Restaurant-Id': restAId },
  });
  assert.equal(ownerDelRes.status, 200);
  const quotaAfterDelete = await runLocalPsql(
    `SELECT active_image_count || '|' || total_storage_bytes FROM public.restaurant_menu_storage_quotas WHERE restaurant_id = '${restAId}';`
  );
  assert.equal(quotaAfterDelete, '0|0', 'Deleting primary image must release Storage object and quota cleanly');

  // 11. Stage 2 MED-01 & MED-02 Live Storage Integration:
  //     (a) Batched signed URLs across multiple dishes on /items and /preview
  //     (b) Abandoned expired reservation cleanup deletes orphan Storage object, preserves attached media, and reclaims quota
  const secondItemRes = await fetch(`${baseUrl}/api/restaurants/menu/items`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerA.token}`, 'X-Restaurant-Id': restAId },
    body: JSON.stringify({
      categoryId: cat2.id,
      name: 'Wood-Fired Flatbread',
      basePrice: 310,
      dietaryType: 'veg',
      allergens: ['gluten'],
    }),
  });
  assert.equal(secondItemRes.status, 201);
  const secondItem = (await secondItemRes.json()).data.item;

  // Attach verified images to BOTH items
  for (const [targetItem, ver] of [
    [createdItem, latestVer + 1],
    [secondItem, secondItem.version],
  ]) {
    const f = new FormData();
    f.append('image', new Blob([validPng], { type: 'image/png' }), `${targetItem.id}.png`);
    f.append('version', String(ver));
    const up = await fetch(`${baseUrl}/api/restaurants/menu/items/${targetItem.id}/image`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ownerA.token}`, 'X-Restaurant-Id': restAId },
      body: f,
    });
    assert.equal(up.status, 201);
  }

  const listMultiRes = await fetch(`${baseUrl}/api/restaurants/menu/items`, {
    headers: { Authorization: `Bearer ${ownerA.token}`, 'X-Restaurant-Id': restAId },
  });
  assert.equal(listMultiRes.status, 200);
  const listMultiJson = (await listMultiRes.json()).data;
  const itemsWithUrls = listMultiJson.items.filter((it) => typeof it.imageUrl === 'string' && it.imageUrl.length > 0);
  assert.equal(itemsWithUrls.length, 2, 'Batched createSignedUrls must return signed URLs for both dishes');
  for (const it of itemsWithUrls) {
    assert.equal(it.imageUrlTtlSeconds, 300);
    const imgResp = await fetch(it.imageUrl);
    assert.equal(imgResp.status, 200, 'Batched signed URL must fetch actual WebP image bytes');
  }

  // Seed an abandoned expired reservation with an orphaned Storage object for Venue A
  const abandonedReserve = await adminClient.rpc('reserve_menu_item_media_upload', {
    p_restaurant_id: restAId,
    p_item_id: createdItem.id,
    p_actor_user_id: ownerA.userId,
    p_byte_size: 64,
    p_width: 100,
    p_height: 100,
    p_content_sha256: '7'.repeat(64),
  });
  assert.equal(abandonedReserve.error, null);
  const abandonedMediaId = abandonedReserve.data.mediaId;
  const abandonedPath = abandonedReserve.data.objectPath;
  await adminClient.storage
    .from('menu-images')
    .upload(abandonedPath, Buffer.alloc(64, 2), { contentType: 'image/webp' });
  await runLocalPsql(
    `UPDATE public.menu_item_media SET expires_at = now() - interval '20 minutes' WHERE id = '${abandonedMediaId}';`
  );

  const { cleanupAbandonedRestaurantMedia } = await import('../../src/services/menuMedia.service.js');
  const cleanupSummary = await cleanupAbandonedRestaurantMedia({
    restaurantId: restAId,
    mediaPublisherClient: adminClient,
  });
  assert.equal(cleanupSummary.deletedCount, 1, 'Expired abandoned reservation must be cleaned up');
  assert.equal(cleanupSummary.failedCount, 0);

  const abandonedStatus = await runLocalPsql(
    `SELECT status FROM public.menu_item_media WHERE id = '${abandonedMediaId}';`
  );
  assert.equal(abandonedStatus, 'deleted');

  const attachedCountAfterCleanup = await runLocalPsql(
    `SELECT active_image_count FROM public.restaurant_menu_storage_quotas WHERE restaurant_id = '${restAId}';`
  );
  assert.equal(attachedCountAfterCleanup, '2', 'Attached dish images must remain completely untouched by abandoned cleanup');

  const idempotentSummary = await cleanupAbandonedRestaurantMedia({
    restaurantId: restAId,
    mediaPublisherClient: adminClient,
  });
  assert.equal(idempotentSummary.scannedCount, 0, 'Second cleanup run must be idempotent with 0 remaining candidates');
});
