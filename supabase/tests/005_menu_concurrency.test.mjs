import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';

const execFileAsync = promisify(execFile);
const LOCAL_DB_URL = process.env.LOCAL_DATABASE_URL || '';
const FORBIDDEN = ['.supabase.co', '.supabase.com', 'amwjxkvvnraoynzkyfta'];

if (!LOCAL_DB_URL) {
  throw new Error('LOCAL_DATABASE_URL is required for 005_menu_concurrency.test.mjs');
}
const parsed = new URL(LOCAL_DB_URL);
if (
  !['127.0.0.1', 'localhost', '::1'].includes(parsed.hostname.toLowerCase()) ||
  FORBIDDEN.some((f) => LOCAL_DB_URL.toLowerCase().includes(f))
) {
  throw new Error('REFUSED: LOCAL_DATABASE_URL must target local loopback PostgreSQL only');
}

const runPsql = async (sql) => {
  const { stdout } = await execFileAsync(
    'psql',
    [LOCAL_DB_URL, '-q', '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c', sql],
    { timeout: 20000 }
  );
  return stdout.trim();
};

const extractUuid = (raw) => {
  const m = String(raw || '').match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/ig);
  if (!m || m.length === 0) throw new Error(`Expected UUID in psql output, got: ${raw}`);
  return m[m.length - 1];
};

const runAsAuth = (userId, isolation, bodySql) =>
  runPsql(`
    BEGIN ISOLATION LEVEL ${isolation};
    SELECT set_config('request.jwt.claim.sub', '${userId}', true);
    SELECT set_config('request.jwt.claim.role', 'authenticated', true);
    SET LOCAL ROLE authenticated;
    ${bodySql}
    COMMIT;
  `).then(
    (out) => ({ ok: true, out }),
    (err) => ({ ok: false, message: err.stderr || err.message })
  );

let ownerId;
let restId;
let cat1Id;
let cat2Id;
let itemId;

test.before(async () => {
  ownerId = randomUUID();
  await runPsql(`
    INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    VALUES ('${ownerId}', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'm005-conc-${ownerId}@local.test', 'x', now(), '{"provider":"email","providers":["email"]}', '{"full_name":"Conc Owner"}', now(), now());
  `);

  const restOut = await runPsql(`
    BEGIN;
    SELECT set_config('request.jwt.claim.sub', '${ownerId}', true);
    SELECT set_config('request.jwt.claim.role', 'authenticated', true);
    SET LOCAL ROLE authenticated;
    SELECT public.onboard_restaurant_owner(
      '${randomUUID()}', 'Conc Owner', 'Conc Bistro', 'conc-bistro-${ownerId.slice(0, 8)}',
      NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'INR', 'Asia/Kolkata', 5
    ) -> 'restaurant' ->> 'id';
    COMMIT;
  `);
  restId = extractUuid(restOut);

  const c1 = await runAsAuth(
    ownerId,
    'READ COMMITTED',
    `SELECT public.create_menu_category('${restId}', 'Starters', NULL, true) ->> 'id';`
  );
  assert.equal(c1.ok, true, `c1 failed: ${c1.message}`);
  cat1Id = extractUuid(c1.out);

  const c2 = await runAsAuth(
    ownerId,
    'READ COMMITTED',
    `SELECT public.create_menu_category('${restId}', 'Mains', NULL, true) ->> 'id';`
  );
  assert.equal(c2.ok, true, `c2 failed: ${c2.message}`);
  cat2Id = extractUuid(c2.out);

  const it = await runAsAuth(
    ownerId,
    'READ COMMITTED',
    `SELECT public.create_menu_item('${restId}', '${cat1Id}', 'Paneer Tikka', NULL, 320) ->> 'id';`
  );
  assert.equal(it.ok, true, `it failed: ${it.message}`);
  itemId = extractUuid(it.out);
});

test.after(async () => {
  if (ownerId) {
    await runPsql(`DELETE FROM public.restaurants WHERE id = '${restId}'; DELETE FROM auth.users WHERE id = '${ownerId}';`).catch(() => {});
  }
});

test('M005-C1: Concurrent edits to the same menu item (version 1) allow exactly 1 winner and 1 conflict across READ COMMITTED', async () => {
  const [r1, r2] = await Promise.all([
    runAsAuth(
      ownerId,
      'READ COMMITTED',
      `SELECT public.update_menu_item('${restId}', '${itemId}', 1, '${cat1Id}', 'Paneer Tikka A', NULL, 340);`
    ),
    runAsAuth(
      ownerId,
      'READ COMMITTED',
      `SELECT public.set_menu_item_availability('${restId}', '${itemId}', 1, 'unavailable');`
    ),
  ]);

  const successes = [r1, r2].filter((r) => r.ok);
  const failures = [r1, r2].filter((r) => !r.ok);
  assert.equal(successes.length, 1, 'Exactly one concurrent v1 mutation must win');
  assert.equal(failures.length, 1, 'Exactly one concurrent v1 mutation must fail with conflict');
  assert.match(failures[0].message, /MENU_VERSION_CONFLICT|another session|could not serialize/i);
});

test('M005-C2: Concurrent category reordering under REPEATABLE READ serializes cleanly with exactly 1 winner', async () => {
  const verOut = await runPsql(
    `SELECT jsonb_object_agg(id::text, version)::text FROM public.menu_categories WHERE restaurant_id = '${restId}';`
  );
  const vers = verOut.trim();
  const [r1, r2] = await Promise.all([
    runAsAuth(
      ownerId,
      'REPEATABLE READ',
      `SELECT public.reorder_menu_categories('${restId}', ARRAY['${cat2Id}','${cat1Id}']::uuid[], '${vers}'::jsonb);`
    ),
    runAsAuth(
      ownerId,
      'REPEATABLE READ',
      `SELECT public.reorder_menu_categories('${restId}', ARRAY['${cat1Id}','${cat2Id}']::uuid[], '${vers}'::jsonb);`
    ),
  ]);

  const successes = [r1, r2].filter((r) => r.ok);
  const failures = [r1, r2].filter((r) => !r.ok);
  assert.equal(successes.length, 1);
  assert.equal(failures.length, 1);
});

test('M005-C3: Concurrent item creation vs category archival under SERIALIZABLE never leaves active item in archived category', async () => {
  const emptyCatRes = await runAsAuth(
    ownerId,
    'READ COMMITTED',
    `SELECT public.create_menu_category('${restId}', 'Seasonal', NULL, true) ->> 'id';`
  );
  const emptyCatId = extractUuid(emptyCatRes.out);

  const [rCreate, rArchive] = await Promise.all([
    runAsAuth(
      ownerId,
      'SERIALIZABLE',
      `SELECT public.create_menu_item('${restId}', '${emptyCatId}', 'Mango Tart', NULL, 220);`
    ),
    runAsAuth(
      ownerId,
      'SERIALIZABLE',
      `SELECT public.archive_menu_category('${restId}', '${emptyCatId}', 1);`
    ),
  ]);

  assert.ok(rCreate.ok || rArchive.ok, 'At least one transaction must succeed');
  const invariantCheck = await runPsql(`
    SELECT count(*) FROM public.menu_items mi
    JOIN public.menu_categories mc ON mc.id = mi.category_id
    WHERE mi.category_id = '${emptyCatId}' AND mi.is_archived = false AND mc.is_archived = true;
  `);
  assert.equal(Number(invariantCheck), 0, 'Active item must never reside inside an archived category');
});

test('M005-C4: Concurrent decimal item creation vs 0-decimal JPY currency change never allows JPY venue with fractional item', async () => {
  const newOwner = randomUUID();
  await runPsql(`
    INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    VALUES ('${newOwner}', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'm005-cur-${newOwner}@local.test', 'x', now(), '{"provider":"email","providers":["email"]}', '{"full_name":"Cur Owner"}', now(), now());
  `);
  const restOut = await runPsql(`
    BEGIN;
    SELECT set_config('request.jwt.claim.sub', '${newOwner}', true);
    SELECT set_config('request.jwt.claim.role', 'authenticated', true);
    SET LOCAL ROLE authenticated;
    SELECT public.onboard_restaurant_owner(
      '${randomUUID()}', 'Cur Owner', 'Cur Bistro', 'cur-bistro-${newOwner.slice(0, 8)}',
      NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'INR', 'Asia/Kolkata', 5
    ) -> 'restaurant' ->> 'id';
    COMMIT;
  `);
  const rCurId = extractUuid(restOut);
  const cRes = await runAsAuth(
    newOwner,
    'READ COMMITTED',
    `SELECT public.create_menu_category('${rCurId}', 'Drinks', NULL, true) ->> 'id';`
  );
  const cId = extractUuid(cRes.out);

  const [rItem, rCurr] = await Promise.all([
    runAsAuth(
      newOwner,
      'READ COMMITTED',
      `SELECT public.create_menu_item('${rCurId}', '${cId}', 'Masala Chai', NULL, 60.50);`
    ),
    runAsAuth(
      newOwner,
      'READ COMMITTED',
      `SELECT public.update_restaurant_settings('${rCurId}', 1, 'Cur Bistro', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'JPY', 'Asia/Kolkata', 5);`
    ),
  ]);

  assert.equal(Number(rItem.ok) + Number(rCurr.ok), 1, 'Exactly one of decimal item creation or JPY currency switch must succeed');
  const finalState = await runPsql(`
    SELECT r.currency || ':' || (SELECT count(*) FROM public.menu_items WHERE restaurant_id = r.id)
    FROM public.restaurants r WHERE r.id = '${rCurId}';
  `);
  const [cur, cnt] = finalState.split(':');
  assert.ok(!(cur === 'JPY' && Number(cnt) > 0), 'JPY currency must never coexist with fractional INR menu item');

  await runPsql(`DELETE FROM public.restaurants WHERE id = '${rCurId}'; DELETE FROM auth.users WHERE id = '${newOwner}';`);
});
