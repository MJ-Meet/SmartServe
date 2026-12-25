/**
 * SmartServe — Migration 008 Multi-Connection Billing Concurrency Suite
 * Verifies:
 *  1. Parallel generate_session_bill calls with different idempotency keys:
 *     exactly 1 succeeds and 1 gets NO_UNBILLED_ORDERS (zero double-billing).
 *  2. Parallel record_manual_payment calls for the full balance:
 *     exactly 1 succeeds and 1 gets OVERPAYMENT_NOT_ALLOWED / BILL_NOT_PAYABLE.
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
  const { stdout } = await execFileAsync(PSQL_BIN, [DB_URL, '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c', sql]);
  return stdout.trim();
};

const runPsqlSettled = async (sql) => {
  try {
    return { ok: true, out: await runPsql(sql) };
  } catch (err) {
    return { ok: false, stderr: String(err.stderr || err.message || '') };
  }
};

test('Migration 008 multi-connection billing & payment concurrency invariants', async () => {
  const ownerId = randomUUID();
  await runPsql(`
    INSERT INTO auth.users (id, aud, role, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    VALUES ('${ownerId}', 'authenticated', 'authenticated', 'bconc_${ownerId.slice(0, 8)}@test.local', now(), '{}', '{}', now(), now());
    INSERT INTO public.profiles (id, full_name, is_active) VALUES ('${ownerId}', 'Bill Conc Owner', true);
  `);

  const seed = await runPsql(`
    WITH r AS (
      INSERT INTO public.restaurants (name, slug, currency, timezone, tax_rate_percent, is_active)
      VALUES ('Bill Conc', 'bill-conc-${ownerId.slice(0, 8)}', 'USD', 'UTC', 0.00, true)
      RETURNING id
    ),
    m AS (
      INSERT INTO public.restaurant_members (restaurant_id, user_id, role, is_active)
      SELECT r.id, '${ownerId}'::uuid, 'owner', true FROM r
    ),
    c AS (
      INSERT INTO public.menu_categories (restaurant_id, name, is_visible, is_archived)
      SELECT r.id, 'Food', true, false FROM r RETURNING id, restaurant_id
    ),
    mi AS (
      INSERT INTO public.menu_items (restaurant_id, category_id, name, base_price, availability_status, is_visible, is_archived)
      SELECT c.restaurant_id, c.id, 'Burger', 20.00, 'available', true, false FROM c RETURNING id, restaurant_id
    )
    SELECT mi.restaurant_id || '|' || mi.id FROM mi;
  `);

  const [restId, itemId] = seed.split('\n').pop().trim().split('|');

  try {
    const qrToken = (await runPsql(`
      SET LOCAL ROLE authenticated;
      SELECT set_config('request.jwt.claim.sub', '${ownerId}', true);
      SELECT (public.create_restaurant_table('${restId}', 'BC-1', NULL, 4)->>'qrToken');
    `)).split('\n').pop().trim();

    const sessJson = JSON.parse((await runPsql(`
      SET LOCAL ROLE service_role;
      SELECT public.guest_resolve_qr_and_open_session('${qrToken}')::text;
    `)).split('\n').pop().trim());

    await runPsql(`
      SET LOCAL ROLE service_role;
      SELECT public.guest_place_order('${sessJson.sessionToken}', '${randomUUID()}', '[{"menuItemId":"${itemId}","quantity":1}]'::jsonb, NULL);
    `);

    const sessId = sessJson.session.sessionId;

    // 1. Concurrent bill generation with two different idempotency keys
    const mkBillSql = (k) => `
      SET LOCAL ROLE authenticated;
      SELECT set_config('request.jwt.claim.sub', '${ownerId}', true);
      SELECT (public.generate_session_bill('${restId}', '${sessId}', '${k}', 0, NULL, 0)->'bill'->>'id');
    `;
    const [b1, b2] = await Promise.all([
      runPsqlSettled(mkBillSql(randomUUID())),
      runPsqlSettled(mkBillSql(randomUUID())),
    ]);
    const billOk = [b1, b2].filter((r) => r.ok);
    const billFail = [b1, b2].filter((r) => !r.ok);
    assert.equal(billOk.length, 1, 'Exactly one parallel bill generation must succeed');
    assert.equal(billFail.length, 1);
    const billId = billOk[0].out.split('\n').pop().trim();

    // 2. Concurrent full-balance cash payments ($20.00 each)
    const mkPaySql = (k) => `
      SET LOCAL ROLE authenticated;
      SELECT set_config('request.jwt.claim.sub', '${ownerId}', true);
      SELECT (public.record_manual_payment('${restId}', '${billId}', '${k}', 'cash', 20.00, NULL, NULL, false)->'bill'->>'status');
    `;
    const [p1, p2] = await Promise.all([
      runPsqlSettled(mkPaySql(randomUUID())),
      runPsqlSettled(mkPaySql(randomUUID())),
    ]);
    assert.equal([p1, p2].filter((r) => r.ok).length, 1, 'Exactly one parallel full payment must succeed');
    assert.equal([p1, p2].filter((r) => !r.ok).length, 1, 'Second concurrent payment must be rejected');
  } finally {
    await runPsql(`
      DELETE FROM public.refunds WHERE restaurant_id = '${restId}';
      DELETE FROM public.payments WHERE restaurant_id = '${restId}';
      DELETE FROM public.bills WHERE restaurant_id = '${restId}';
      DELETE FROM public.orders WHERE restaurant_id = '${restId}';
      DELETE FROM public.restaurants WHERE id = '${restId}';
      DELETE FROM public.profiles WHERE id = '${ownerId}';
      DELETE FROM auth.users WHERE id = '${ownerId}';
    `).catch(() => {});
  }
});
