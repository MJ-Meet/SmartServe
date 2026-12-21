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

const runAsServiceRole = (isolation, bodySql) =>
  runPsql(`
    BEGIN ISOLATION LEVEL ${isolation};
    SELECT set_config('request.jwt.claim.role', 'service_role', true);
    SET LOCAL ROLE service_role;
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

test('M005-C5: Earlier REPEATABLE READ settings snapshot aborts with serialization_failure when a concurrent item commits before currency change', async () => {
  const rrOwner = randomUUID();
  await runPsql(`
    INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    VALUES ('${rrOwner}', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'm005-rr-${rrOwner}@local.test', 'x', now(), '{"provider":"email","providers":["email"]}', '{"full_name":"RR Owner"}', now(), now());
  `);
  const restOut = await runPsql(`
    BEGIN;
    SELECT set_config('request.jwt.claim.sub', '${rrOwner}', true);
    SELECT set_config('request.jwt.claim.role', 'authenticated', true);
    SET LOCAL ROLE authenticated;
    SELECT public.onboard_restaurant_owner(
      '${randomUUID()}', 'RR Owner', 'RR Bistro', 'rr-bistro-${rrOwner.slice(0, 8)}',
      NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'INR', 'Asia/Kolkata', 5
    ) -> 'restaurant' ->> 'id';
    COMMIT;
  `);
  const rRrId = extractUuid(restOut);
  const cRes = await runAsAuth(
    rrOwner,
    'READ COMMITTED',
    `SELECT public.create_menu_category('${rRrId}', 'Mains', NULL, true) ->> 'id';`
  );
  const cId = extractUuid(cRes.out);

  // Tx1 starts REPEATABLE READ, takes snapshot before any item exists, waits 0.6s, then attempts JPY switch.
  // Tx2 waits 0.2s, creates & commits an INR item (bumping menu_currency_lock_version).
  const [rSettings, rItem] = await Promise.all([
    runAsAuth(
      rrOwner,
      'REPEATABLE READ',
      `
      SELECT count(*) FROM public.menu_items WHERE restaurant_id = '${rRrId}';
      SELECT pg_sleep(0.6);
      SELECT public.update_restaurant_settings('${rRrId}', 1, 'RR Bistro', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'JPY', 'Asia/Kolkata', 5);
      `
    ),
    (async () => {
      await new Promise((r) => setTimeout(r, 200));
      return runAsAuth(
        rrOwner,
        'READ COMMITTED',
        `SELECT public.create_menu_item('${rRrId}', '${cId}', 'Butter Naan', NULL, 85.50);`
      );
    })(),
  ]);

  assert.equal(rItem.ok, true, 'Item creation must succeed');
  assert.equal(rSettings.ok, false, 'Earlier REPEATABLE READ settings update must abort');
  assert.match(rSettings.message, /serialize|concurrent update|CURRENCY_CHANGE_RESTRICTED/i);

  const finalState = await runPsql(`
    SELECT r.currency || ':' || r.settings_version || ':' || (SELECT count(*) FROM public.menu_items WHERE restaurant_id = r.id)
    FROM public.restaurants r WHERE r.id = '${rRrId}';
  `);
  assert.equal(finalState, 'INR:1:1', 'Venue must remain INR with settings_version=1 and 1 item');
  await runPsql(`DELETE FROM public.restaurants WHERE id = '${rRrId}'; DELETE FROM auth.users WHERE id = '${rrOwner}';`);
});

test('M005-C6: Concurrent menu creation vs membership revocation enforces post-lock authorization cleanly', async () => {
  const mgrId = randomUUID();
  await runPsql(`
    INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    VALUES ('${mgrId}', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'm005-mgr-${mgrId}@local.test', 'x', now(), '{"provider":"email","providers":["email"]}', '{"full_name":"Mgr"}', now(), now());
    INSERT INTO public.profiles (id, full_name, is_active) VALUES ('${mgrId}', 'Mgr', true);
    INSERT INTO public.restaurant_members (restaurant_id, user_id, role, is_active) VALUES ('${restId}', '${mgrId}', 'manager', true);
  `);

  const [rRevoke, rCreate] = await Promise.all([
    runPsql(`
      BEGIN ISOLATION LEVEL READ COMMITTED;
      SELECT id FROM public.restaurants WHERE id = '${restId}' FOR UPDATE;
      SELECT pg_sleep(0.3);
      UPDATE public.restaurant_members SET is_active = false WHERE restaurant_id = '${restId}' AND user_id = '${mgrId}';
      COMMIT;
    `).then(() => ({ ok: true }), (err) => ({ ok: false, message: err.message })),
    (async () => {
      await new Promise((r) => setTimeout(r, 100));
      return runAsAuth(
        mgrId,
        'READ COMMITTED',
        `SELECT public.create_menu_item('${restId}', '${cat1Id}', 'Post-Revoke Item', NULL, 99);`
      );
    })(),
  ]);

  assert.equal(rRevoke.ok, true);
  assert.equal(rCreate.ok, false, 'Manager waiting on restaurant lock must be rejected after revocation commits');
  await runPsql(`DELETE FROM public.restaurant_members WHERE user_id = '${mgrId}'; DELETE FROM public.profiles WHERE id = '${mgrId}'; DELETE FROM auth.users WHERE id = '${mgrId}';`);
});

test('M005-C7: Concurrent Storage upload reservations never exceed byte quota limit', async () => {
  // Temporarily tighten max_total_storage_bytes_per_restaurant in test-only transaction? No, test with 3 parallel 40MB?
  // Note: max_image_bytes is 5MB, max_pending_reservations is 20, so test 25 concurrent 100KB reservations -> at most 20 succeed!
  const results = await Promise.all(
    Array.from({ length: 22 }, (_, i) =>
      runAsServiceRole(
        'READ COMMITTED',
        `SELECT public.reserve_menu_item_media_upload('${restId}', '${itemId}', '${ownerId}', 102400, 400, 300, '${String(i).padStart(64, 'a')}');`
      )
    )
  );
  const wins = results.filter((r) => r.ok).length;
  assert.ok(wins <= 20 && wins >= 1, `Pending reservations must stay <= 20 (got ${wins})`);
  const quotaRow = await runPsql(`
    SELECT total_storage_bytes FROM public.restaurant_menu_storage_quotas WHERE restaurant_id = '${restId}';
  `);
  assert.equal(Number(quotaRow), wins * 102400, 'Reserved bytes must be reflected immediately in restaurant_menu_storage_quotas');
  await runPsql(`
    DELETE FROM public.menu_item_media WHERE restaurant_id = '${restId}' AND status = 'reserved';
    SELECT public.internal_recompute_menu_storage_quotas('${restId}');
  `);
});

test('M005-C8: Concurrent attachment vs attachment on the same expected_item_version allows exactly 1 winner', async () => {
  const m1 = extractUuid(
    (
      await runAsServiceRole(
        'READ COMMITTED',
        `SELECT public.reserve_menu_item_media_upload('${restId}', '${itemId}', '${ownerId}', 2048, 400, 300, '${'c'.repeat(64)}') ->> 'mediaId';`
      )
    ).out
  );
  const m2 = extractUuid(
    (
      await runAsServiceRole(
        'READ COMMITTED',
        `SELECT public.reserve_menu_item_media_upload('${restId}', '${itemId}', '${ownerId}', 2048, 400, 300, '${'d'.repeat(64)}') ->> 'mediaId';`
      )
    ).out
  );
  const p1 = `${restId}/${itemId}/${m1}.webp`;
  const p2 = `${restId}/${itemId}/${m2}.webp`;
  const curVer = Number(await runPsql(`SELECT version FROM public.menu_items WHERE id = '${itemId}';`));

  // Seed physical storage.objects rows matching reserved metadata for pure DB concurrency test
  await runPsql(`
    INSERT INTO storage.objects (bucket_id, name, metadata)
    VALUES
      ('menu-images', '${p1}', '{"size":2048,"mimetype":"image/webp"}'::jsonb),
      ('menu-images', '${p2}', '{"size":2048,"mimetype":"image/webp"}'::jsonb);
  `);

  const [a1, a2] = await Promise.all([
    runAsServiceRole(
      'READ COMMITTED',
      `SELECT public.commit_menu_item_media_attachment('${restId}', '${itemId}', '${m1}', '${ownerId}', ${curVer}, '${'c'.repeat(64)}');`
    ),
    runAsServiceRole(
      'READ COMMITTED',
      `SELECT public.commit_menu_item_media_attachment('${restId}', '${itemId}', '${m2}', '${ownerId}', ${curVer}, '${'d'.repeat(64)}');`
    ),
  ]);

  assert.equal(Number(a1.ok) + Number(a2.ok), 1, 'Exactly one attachment must win for the same item version');
  const loserMsg = a1.ok ? a2.message : a1.message;
  assert.match(loserMsg, /MENU_VERSION_CONFLICT|updated by another session/i);

  await runPsql(`
    UPDATE public.menu_items SET primary_media_id = NULL WHERE id = '${itemId}';
    DELETE FROM public.menu_item_media WHERE id IN ('${m1}', '${m2}');
    SELECT public.internal_recompute_menu_storage_quotas('${restId}');
  `);
});

test('M005-C9: Concurrent restore_menu_item vs archive_menu_category serializes cleanly without active items in archived categories, and concurrent availability toggles audit exact winner only', async () => {
  const cRes = await runAsAuth(
    ownerId,
    'READ COMMITTED',
    `SELECT public.create_menu_category('${restId}', 'Restore Race Cat', NULL, true) ->> 'id';`
  );
  assert.equal(cRes.ok, true, cRes.message);
  const raceCatId = extractUuid(cRes.out);

  const iRes = await runAsAuth(
    ownerId,
    'READ COMMITTED',
    `SELECT public.create_menu_item('${restId}', '${raceCatId}', 'Restore Race Dish', NULL, 210, 'veg', ARRAY['dairy']::text[], NULL, NULL, 'available', true) ->> 'id';`
  );
  assert.equal(iRes.ok, true, iRes.message);
  const raceItemId = extractUuid(iRes.out);

  const archRes = await runAsAuth(
    ownerId,
    'READ COMMITTED',
    `SELECT public.archive_menu_item('${restId}', '${raceItemId}', 1);`
  );
  assert.equal(archRes.ok, true, archRes.message);

  // Race restoring the archived item (version 2) against archiving its empty parent category (version 1)
  const [rRestore, rArchCat] = await Promise.all([
    runAsAuth(
      ownerId,
      'READ COMMITTED',
      `SELECT public.restore_menu_item('${restId}', '${raceItemId}', 2);`
    ),
    runAsAuth(
      ownerId,
      'READ COMMITTED',
      `SELECT public.archive_menu_category('${restId}', '${raceCatId}', 1);`
    ),
  ]);

  assert.equal(
    Number(rRestore.ok) + Number(rArchCat.ok),
    1,
    'Exactly one of restore_menu_item or archive_menu_category must win under restaurant lock'
  );

  const orphanActive = await runPsql(`
    SELECT count(*)
    FROM public.menu_items mi
    JOIN public.menu_categories mc ON mc.restaurant_id = mi.restaurant_id AND mc.id = mi.category_id
    WHERE mi.id = '${raceItemId}' AND mi.is_archived = false AND mc.is_archived = true;
  `);
  assert.equal(Number(orphanActive), 0, 'Active item must never reside inside an archived category');

  // Ensure dish is active & visible, then race two availability toggles (available -> unavailable) on same version
  if (rArchCat.ok) {
    await runAsAuth(ownerId, 'READ COMMITTED', `SELECT public.restore_menu_category('${restId}', '${raceCatId}', 2);`);
    await runAsAuth(ownerId, 'READ COMMITTED', `SELECT public.restore_menu_item('${restId}', '${raceItemId}', 2);`);
  }

  const stateSnap = await runPsql(
    `SELECT is_archived || ':' || is_visible || ':' || version FROM public.menu_items WHERE id = '${raceItemId}';`
  );
  assert.equal(stateSnap, 'false:true:3', `Restored dish must recover is_visible=true at v3, got ${stateSnap}`);

  const [t1, t2] = await Promise.all([
    runAsAuth(
      ownerId,
      'READ COMMITTED',
      `SELECT public.set_menu_item_availability('${restId}', '${raceItemId}', 3, 'unavailable');`
    ),
    runAsAuth(
      ownerId,
      'READ COMMITTED',
      `SELECT public.set_menu_item_availability('${restId}', '${raceItemId}', 3, 'unavailable');`
    ),
  ]);

  assert.equal(Number(t1.ok) + Number(t2.ok), 1, 'Exactly one concurrent v3 availability toggle must commit');
  const auditRows = await runPsql(`
    SELECT count(*) || ':' || COALESCE(max(previous_availability_status || '->' || new_availability_status), '')
    FROM public.restaurant_staff_audit_logs
    WHERE restaurant_id = '${restId}'
      AND target_menu_item_id = '${raceItemId}'
      AND action = 'menu_item_availability_changed';
  `);
  assert.equal(auditRows, '1:available->unavailable', `Expected exactly 1 availability audit log, got ${auditRows}`);
});
