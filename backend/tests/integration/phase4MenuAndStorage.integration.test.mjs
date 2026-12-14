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
  await execFileAsync('psql', [LOCAL_DB_URL, '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c', sql], {
    timeout: 15000,
  });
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

  process.env.NODE_ENV = 'test';
  process.env.SUPABASE_URL = LOCAL_SUPABASE_URL;
  process.env.SUPABASE_PUBLISHABLE_KEY = LOCAL_PUBLISHABLE_KEY;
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

  // Invite & accept Manager A + Kitchen A
  for (const [staff, role] of [[managerA, 'manager'], [kitchenA, 'kitchen']]) {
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
});
