/**
 * SmartServe — Migration 006 Multi-Connection Concurrency Verification Suite
 *
 * Verifies:
 *  1. Parallel identical guest_place_order calls with the same idempotency_key
 *     serialize cleanly and produce exactly 1 order row (1 created, 1 replayed).
 *  2. Parallel transition_order_status calls at the same optimistic version:
 *     exactly 1 succeeds, 1 fails with 40001 (ORDER_VERSION_CONFLICT).
 *  3. Parallel update_service_request_status calls at the same optimistic version:
 *     exactly 1 succeeds, 1 fails with 40001 (SERVICE_REQUEST_VERSION_CONFLICT).
 *
 * Requires local disposable PostgreSQL URL via TEST_DATABASE_URL.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';

const execFileAsync = promisify(execFile);
const DB_URL = process.env.TEST_DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const PSQL_BIN = process.env.PSQL_BIN || 'psql';

const runPsql = async (sql) => {
  const { stdout } = await execFileAsync(PSQL_BIN, [
    DB_URL,
    '-v', 'ON_ERROR_STOP=1',
    '-t', '-A',
    '-c', sql,
  ]);
  return stdout.trim();
};

const runPsqlSettled = async (sql) => {
  try {
    const out = await runPsql(sql);
    return { ok: true, out };
  } catch (err) {
    return { ok: false, stderr: String(err.stderr || err.message || '') };
  }
};

test('Migration 006 multi-connection concurrency invariants', async () => {
  const ownerId = randomUUID();
  const waiterId = randomUUID();
  const idemKey = randomUUID();

  // Seed isolated fixtures across sequential statements so triggers see committed profiles
  await runPsql(`
    INSERT INTO auth.users (id, aud, role, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    VALUES
      ('${ownerId}', 'authenticated', 'authenticated', 'conc_o_${ownerId.slice(0, 8)}@test.local', now(), '{}', '{}', now(), now()),
      ('${waiterId}', 'authenticated', 'authenticated', 'conc_w_${waiterId.slice(0, 8)}@test.local', now(), '{}', '{}', now(), now());
    INSERT INTO public.profiles (id, full_name, is_active)
    VALUES ('${ownerId}', 'Conc Owner', true), ('${waiterId}', 'Conc Waiter', true);
  `);

  const seedOut = await runPsql(`
    WITH r AS (
      INSERT INTO public.restaurants (name, slug, currency, timezone, tax_rate_percent, is_active)
      VALUES ('Conc Cafe', 'conc-cafe-${ownerId.slice(0, 8)}', 'USD', 'UTC', 5.00, true)
      RETURNING id
    ),
    m AS (
      INSERT INTO public.restaurant_members (restaurant_id, user_id, role, is_active)
      SELECT r.id, '${ownerId}'::uuid, 'owner', true FROM r
      UNION ALL
      SELECT r.id, '${waiterId}'::uuid, 'waiter', true FROM r
    ),
    c AS (
      INSERT INTO public.menu_categories (restaurant_id, name, is_visible, is_archived)
      SELECT r.id, 'Drinks', true, false FROM r
      RETURNING id, restaurant_id
    ),
    mi AS (
      INSERT INTO public.menu_items (restaurant_id, category_id, name, base_price, availability_status, is_visible, is_archived)
      SELECT c.restaurant_id, c.id, 'Espresso', 4.00, 'available', true, false FROM c
      RETURNING id, restaurant_id
    )
    SELECT mi.restaurant_id || '|' || mi.id FROM mi;
  `);

  const [restId, itemId] = seedOut.split('\n').pop().trim().split('|');
  assert.ok(restId && itemId, 'Seed fixtures created');

  try {
    // Create table & guest session
    const qrToken = await runPsql(`
      SET LOCAL ROLE authenticated;
      SELECT set_config('request.jwt.claim.sub', '${ownerId}', true);
      SELECT (public.create_restaurant_table('${restId}', 'C-1', NULL, 4)->>'qrToken');
    `);
    const sessToken = await runPsql(`
      SET LOCAL ROLE service_role;
      SELECT (public.guest_resolve_qr_and_open_session('${qrToken.split('\n').pop().trim()}')->>'sessionToken');
    `);
    const cleanSess = sessToken.split('\n').pop().trim();

    // 1. Parallel identical guest_place_order calls with same idempotency_key
    const orderSql = `
      SET LOCAL ROLE service_role;
      SELECT public.guest_place_order(
        '${cleanSess}',
        '${idemKey}',
        '[{"menuItemId":"${itemId}","quantity":1}]'::jsonb,
        NULL
      )::text;
    `;
    const [o1, o2] = await Promise.all([runPsqlSettled(orderSql), runPsqlSettled(orderSql)]);
    assert.equal(o1.ok, true, `Order 1 failed: ${o1.stderr}`);
    assert.equal(o2.ok, true, `Order 2 failed: ${o2.stderr}`);

    const parsed1 = JSON.parse(o1.out.split('\n').pop());
    const parsed2 = JSON.parse(o2.out.split('\n').pop());
    assert.equal(parsed1.order.id, parsed2.order.id, 'Both parallel calls must return same order ID');
    assert.notEqual(parsed1.replayed, parsed2.replayed, 'Exactly one must be replayed');

    const orderId = parsed1.order.id;

    // 2. Parallel transition_order_status at version 1
    const transSql = `
      SET LOCAL ROLE authenticated;
      SELECT set_config('request.jwt.claim.sub', '${ownerId}', true);
      SELECT (public.transition_order_status('${restId}', '${orderId}', 1, 'accepted', NULL)->'order'->>'version');
    `;
    const [t1, t2] = await Promise.all([runPsqlSettled(transSql), runPsqlSettled(transSql)]);
    const transSuccesses = [t1, t2].filter((r) => r.ok).length;
    const transFailures = [t1, t2].filter((r) => !r.ok);
    assert.equal(transSuccesses, 1, 'Exactly one parallel order transition must succeed');
    assert.equal(transFailures.length, 1);
    assert.match(transFailures[0].stderr, /ORDER_VERSION_CONFLICT|another staff member/i);

    // 3. Parallel update_service_request_status at version 1
    const reqId = (
      await runPsql(`
        SET LOCAL ROLE service_role;
        SELECT (public.guest_create_service_request('${cleanSess}', 'call_waiter', NULL)->'serviceRequest'->>'id');
      `)
    ).split('\n').pop().trim();

    const srSql = `
      SET LOCAL ROLE authenticated;
      SELECT set_config('request.jwt.claim.sub', '${waiterId}', true);
      SELECT (public.update_service_request_status('${restId}', '${reqId}', 1, 'acknowledged', NULL, NULL)->'serviceRequest'->>'version');
    `;
    const [s1, s2] = await Promise.all([runPsqlSettled(srSql), runPsqlSettled(srSql)]);
    const srSuccesses = [s1, s2].filter((r) => r.ok).length;
    const srFailures = [s1, s2].filter((r) => !r.ok);
    assert.equal(srSuccesses, 1, 'Exactly one parallel service request update must succeed');
    assert.equal(srFailures.length, 1);
    assert.match(srFailures[0].stderr, /SERVICE_REQUEST_VERSION_CONFLICT|another staff member/i);
  } finally {
    // Clean up test fixtures
    await runPsql(`
      DELETE FROM public.orders WHERE restaurant_id = '${restId}';
      DELETE FROM public.service_requests WHERE restaurant_id = '${restId}';
      DELETE FROM public.restaurants WHERE id = '${restId}';
      DELETE FROM public.profiles WHERE id IN ('${ownerId}', '${waiterId}');
      DELETE FROM auth.users WHERE id IN ('${ownerId}', '${waiterId}');
    `).catch(() => {});
  }
});
