import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const DB_URL = process.env.LOCAL_DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

const runPsql = async (sql) => {
  const { stdout } = await execFileAsync('psql', [DB_URL, '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c', sql]);
  return stdout.trim();
};

test('Migration 009 multi-connection concurrent order acceptance prevents negative stock and lost updates', async () => {
  const tag = `m009c-${Date.now()}`;
  const setupSql = `
    WITH u AS (
      INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_user_meta_data, created_at, updated_at)
      VALUES (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '${tag}@test.local', 'x', now(), '{"full_name":"Conc Owner"}'::jsonb, now(), now())
      RETURNING id
    ),
    p AS (
      INSERT INTO public.profiles (id, full_name, is_active)
      SELECT id, 'Conc Owner', true FROM u
      RETURNING id
    ),
    r AS (
      INSERT INTO public.restaurants (name, slug, currency, timezone, tax_rate_percent, is_active)
      VALUES ('Conc Inventory', '${tag}', 'INR', 'Asia/Kolkata', 5.00, true)
      RETURNING id
    ),
    m AS (
      INSERT INTO public.restaurant_members (restaurant_id, user_id, role, is_active)
      SELECT r.id, p.id, 'owner', true FROM r, p
    ),
    cat AS (
      INSERT INTO public.menu_categories (restaurant_id, name, sort_order, is_visible)
      SELECT r.id, 'Mains', 1, true FROM r
      RETURNING id, restaurant_id
    ),
    dish AS (
      INSERT INTO public.menu_items (restaurant_id, category_id, name, base_price, is_visible)
      SELECT cat.restaurant_id, cat.id, 'Truffle Pasta', 400.00, true FROM cat
      RETURNING id, restaurant_id
    ),
    inv AS (
      INSERT INTO public.inventory_items (restaurant_id, name, category, unit, current_quantity, min_stock_level, unit_cost, allow_negative_stock)
      SELECT r.id, 'Truffle Oil', 'Specialty', 'kg', 0.500, 0.100, 2000.00, false FROM r
      RETURNING id, restaurant_id
    ),
    rec AS (
      INSERT INTO public.menu_item_recipes (restaurant_id, menu_item_id, inventory_item_id, quantity_required, unit)
      SELECT dish.restaurant_id, dish.id, inv.id, 300, 'g' FROM dish, inv
    ),
    tbl AS (
      INSERT INTO public.restaurant_tables (restaurant_id, table_number, seating_capacity, is_active, qr_token_hash)
      SELECT r.id, 'C-1', 4, true, encode(extensions.digest('${tag}_qr', 'sha256'), 'hex') FROM r
      RETURNING id, restaurant_id
    ),
    sess AS (
      INSERT INTO public.dining_sessions (restaurant_id, table_id, session_token_hash, status, expires_at)
      SELECT tbl.restaurant_id, tbl.id, encode(extensions.digest('${tag}_sess', 'sha256'), 'hex'), 'active', now() + interval '4 hours' FROM tbl
      RETURNING id, restaurant_id, table_id
    ),
    o1 AS (
      INSERT INTO public.orders (restaurant_id, table_id, session_id, order_number, idempotency_key, status, currency, subtotal_amount, tax_rate_percent, tax_amount, total_amount)
      SELECT sess.restaurant_id, sess.table_id, sess.id, 'ORD-C1', gen_random_uuid(), 'placed', 'INR', 400.00, 5.00, 20.00, 420.00 FROM sess
      RETURNING id
    ),
    o2 AS (
      INSERT INTO public.orders (restaurant_id, table_id, session_id, order_number, idempotency_key, status, currency, subtotal_amount, tax_rate_percent, tax_amount, total_amount)
      SELECT sess.restaurant_id, sess.table_id, sess.id, 'ORD-C2', gen_random_uuid(), 'placed', 'INR', 400.00, 5.00, 20.00, 420.00 FROM sess
      RETURNING id
    ),
    oi1 AS (
      INSERT INTO public.order_items (restaurant_id, order_id, menu_item_id, item_name_snapshot, dietary_type_snapshot, unit_base_price_snapshot, unit_total_price, quantity, line_total_amount)
      SELECT dish.restaurant_id, o1.id, dish.id, 'Truffle Pasta', 'veg', 400.00, 400.00, 1, 400.00 FROM dish, o1
    ),
    oi2 AS (
      INSERT INTO public.order_items (restaurant_id, order_id, menu_item_id, item_name_snapshot, dietary_type_snapshot, unit_base_price_snapshot, unit_total_price, quantity, line_total_amount)
      SELECT dish.restaurant_id, o2.id, dish.id, 'Truffle Pasta', 'veg', 400.00, 400.00, 1, 400.00 FROM dish, o2
    )
    SELECT json_build_object(
      'userId', (SELECT id FROM p),
      'restaurantId', (SELECT id FROM r),
      'invId', (SELECT id FROM inv),
      'order1Id', (SELECT id FROM o1),
      'order2Id', (SELECT id FROM o2)
    )::text;
  `;

  const fixture = JSON.parse(await runPsql(setupSql));

  try {
    const acceptOrder = (orderId) =>
      runPsql(`
        BEGIN;
        SELECT set_config('request.jwt.claim.sub', '${fixture.userId}', true);
        SELECT set_config('request.jwt.claim.role', 'authenticated', true);
        SELECT public.transition_order_status('${fixture.restaurantId}'::uuid, '${orderId}'::uuid, 1, 'accepted', NULL);
        COMMIT;
      `);

    // Launch both acceptances in parallel: stock is 0.500 kg, each needs 0.300 kg
    const results = await Promise.allSettled([
      acceptOrder(fixture.order1Id),
      acceptOrder(fixture.order2Id),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    assert.equal(fulfilled.length, 1, 'Exactly one concurrent order acceptance should succeed');
    assert.equal(rejected.length, 1, 'Second concurrent order acceptance must fail due to insufficient stock');

    const finalQty = Number(
      await runPsql(`SELECT current_quantity FROM public.inventory_items WHERE id = '${fixture.invId}';`)
    );
    assert.equal(finalQty, 0.2, 'Final Truffle Oil balance must be exactly 0.200 kg');

    const movementCount = Number(
      await runPsql(
        `SELECT COUNT(*) FROM public.inventory_movements WHERE inventory_item_id = '${fixture.invId}' AND movement_type = 'order_deduction';`
      )
    );
    assert.equal(movementCount, 1, 'Exactly one order_deduction movement should exist');
  } finally {
    await runPsql(`
      DELETE FROM public.restaurants WHERE id = '${fixture.restaurantId}';
      DELETE FROM auth.users WHERE id = '${fixture.userId}';
    `);
  }
});
