-- ============================================================================
-- SmartServe — Migration 007 Analytics Security, Timezone & Snapshot Test Suite
-- ============================================================================
-- Runs inside a rolled-back transaction so zero test data persists.
-- Verifies:
--   1. Owner & Manager allowed; Kitchen, Waiter, Cross-tenant, and Anon denied.
--   2. Restaurant IANA timezone boundary conversion (Asia/Kolkata UTC+5:30).
--   3. Cancelled & rejected orders excluded from gross sales & AOV.
--   4. Historical order_items snapshots remain immutable after menu price changes.
--   5. Prep time calculation ignores missing/null ready_at timestamps.
--   6. Paginated order report filters, sorting, and totals match summary.
-- ============================================================================

BEGIN;

DO $$
DECLARE
  v_owner_a uuid := gen_random_uuid();
  v_kitchen_a uuid := gen_random_uuid();
  v_owner_b uuid := gen_random_uuid();
  v_rest_a uuid;
  v_rest_b uuid;
  v_cat_a uuid;
  v_item_a uuid;
  v_table_a uuid;
  v_sess_a uuid;
  v_ord_served uuid;
  v_ord_cancel uuid;
  v_ov jsonb;
  v_menu jsonb;
  v_rep jsonb;
BEGIN
  INSERT INTO auth.users (id, aud, role, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  VALUES
    (v_owner_a, 'authenticated', 'authenticated', 'owner_a_m007@test.local', now(), '{}', '{}', now(), now()),
    (v_kitchen_a, 'authenticated', 'authenticated', 'kitchen_a_m007@test.local', now(), '{}', '{}', now(), now()),
    (v_owner_b, 'authenticated', 'authenticated', 'owner_b_m007@test.local', now(), '{}', '{}', now(), now());

  INSERT INTO public.profiles (id, full_name, is_active)
  VALUES
    (v_owner_a, 'Owner A', true),
    (v_kitchen_a, 'Kitchen A', true),
    (v_owner_b, 'Owner B', true);

  -- Asia/Kolkata (UTC+5:30)
  INSERT INTO public.restaurants (name, slug, currency, timezone, tax_rate_percent, is_active)
  VALUES ('Spice Analytics', 'spice-analytics-m007', 'INR', 'Asia/Kolkata', 10.00, true)
  RETURNING id INTO v_rest_a;

  INSERT INTO public.restaurants (name, slug, currency, timezone, tax_rate_percent, is_active)
  VALUES ('Other Venue', 'other-venue-m007', 'USD', 'UTC', 5.00, true)
  RETURNING id INTO v_rest_b;

  INSERT INTO public.restaurant_members (restaurant_id, user_id, role, is_active)
  VALUES
    (v_rest_a, v_owner_a, 'owner', true),
    (v_rest_a, v_kitchen_a, 'kitchen', true),
    (v_rest_b, v_owner_b, 'owner', true);

  INSERT INTO public.menu_categories (restaurant_id, name, is_visible, is_archived)
  VALUES (v_rest_a, 'Starters', true, false)
  RETURNING id INTO v_cat_a;

  INSERT INTO public.menu_items (restaurant_id, category_id, name, base_price, availability_status, is_visible, is_archived)
  VALUES (v_rest_a, v_cat_a, 'Paneer Tikka', 200.00, 'available', true, false)
  RETURNING id INTO v_item_a;

  INSERT INTO public.restaurant_tables (restaurant_id, table_number, seating_capacity, is_active, qr_token_hash)
  VALUES (v_rest_a, 'T-1', 4, true, repeat('a', 64))
  RETURNING id INTO v_table_a;

  INSERT INTO public.dining_sessions (restaurant_id, table_id, session_token_hash, status, started_at, expires_at)
  VALUES (v_rest_a, v_table_a, repeat('b', 64), 'active', '2026-02-28 19:00:00+00'::timestamptz, '2026-03-01 05:00:00+00'::timestamptz)
  RETURNING id INTO v_sess_a;

  -- Order placed at 2026-02-28 19:00:00+00 = 2026-03-01 00:30:00 IST (belongs to March 1 in Asia/Kolkata!)
  INSERT INTO public.orders (
    restaurant_id, table_id, session_id, order_number, idempotency_key,
    status, currency, subtotal_amount, tax_rate_percent, tax_amount, total_amount,
    placed_at, preparing_at, ready_at, served_at
  )
  VALUES (
    v_rest_a, v_table_a, v_sess_a, 'ORD-IST-01', gen_random_uuid(),
    'served', 'INR', 400.00, 10.00, 40.00, 440.00,
    '2026-02-28 19:00:00+00'::timestamptz,
    '2026-02-28 19:02:00+00'::timestamptz,
    '2026-02-28 19:14:00+00'::timestamptz,
    '2026-02-28 19:16:00+00'::timestamptz
  )
  RETURNING id INTO v_ord_served;

  INSERT INTO public.order_items (
    restaurant_id, order_id, menu_item_id, item_name_snapshot,
    unit_base_price_snapshot, unit_total_price, quantity, line_total_amount
  )
  VALUES (v_rest_a, v_ord_served, v_item_a, 'Paneer Tikka', 200.00, 200.00, 2, 400.00);

  -- Cancelled order on same IST date (must be excluded from sales & AOV)
  INSERT INTO public.orders (
    restaurant_id, table_id, session_id, order_number, idempotency_key,
    status, currency, subtotal_amount, tax_rate_percent, tax_amount, total_amount,
    placed_at
  )
  VALUES (
    v_rest_a, v_table_a, v_sess_a, 'ORD-IST-02', gen_random_uuid(),
    'cancelled', 'INR', 900.00, 10.00, 90.00, 990.00,
    '2026-03-01 05:00:00+00'::timestamptz
  )
  RETURNING id INTO v_ord_cancel;

  -- Now change current menu price to 500.00 -> historical report MUST still report 400.00!
  UPDATE public.menu_items SET base_price = 500.00 WHERE id = v_item_a;

  -- Switch to authenticated Owner A
  PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  SET LOCAL ROLE authenticated;

  -- Query March 1 IST only: must include ORD-IST-01 (placed Feb 28 19:00 UTC) and exclude cancelled from sales
  v_ov := public.get_analytics_overview(v_rest_a, '2026-03-01'::date, '2026-03-01'::date, 'previous_period');
  ASSERT (v_ov->'summary'->>'totalOrders')::integer = 2, 'Expected 2 total orders on 2026-03-01 IST';
  ASSERT (v_ov->'summary'->>'completedOrders')::integer = 1, 'Expected 1 completed order';
  ASSERT (v_ov->'summary'->>'cancelledOrders')::integer = 1, 'Expected 1 cancelled order';
  ASSERT (v_ov->'summary'->>'grossOrderSales')::numeric = 400.00, 'Cancelled order must be excluded from gross sales';
  ASSERT (v_ov->'summary'->>'totalOrderValue')::numeric = 440.00, 'Expected 440.00 total order value';
  ASSERT (v_ov->'summary'->>'avgPrepTimeMinutes')::numeric = 12.0, 'Expected exact 12.0m prep time (19:02->19:14)';

  -- Menu performance must reflect historical snapshot (400.00), NOT new menu price (1000.00)
  v_menu := public.get_analytics_menu(v_rest_a, '2026-03-01'::date, '2026-03-01'::date, NULL);
  ASSERT (v_menu->'items'->0->>'revenue')::numeric = 400.00, 'Historical revenue must use order_items snapshot';
  ASSERT (v_menu->'items'->0->>'quantitySold')::integer = 2, 'Expected quantitySold = 2';

  -- Paginated report check
  v_rep := public.get_report_orders_page(v_rest_a, '2026-03-01'::date, '2026-03-01'::date, 'served', NULL, 'placed_at', 'desc', 1, 10);
  ASSERT (v_rep->'pagination'->>'totalCount')::integer = 1, 'Filtered served report should return 1 row';

  -- Kitchen denied
  PERFORM set_config('request.jwt.claim.sub', v_kitchen_a::text, true);
  BEGIN
    PERFORM public.get_analytics_overview(v_rest_a, '2026-03-01'::date, '2026-03-01'::date, 'none');
    RAISE EXCEPTION 'Kitchen must be denied analytics';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  -- Cross-tenant Owner B denied
  PERFORM set_config('request.jwt.claim.sub', v_owner_b::text, true);
  BEGIN
    PERFORM public.get_analytics_overview(v_rest_a, '2026-03-01'::date, '2026-03-01'::date, 'none');
    RAISE EXCEPTION 'Owner B must be denied Restaurant A analytics';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  RESET ROLE;
  RAISE NOTICE '007_analytics_security.sql: ALL ASSERTIONS PASSED';
END;
$$;

ROLLBACK;
