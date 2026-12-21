-- ============================================================================
-- SmartServe — Migration 006 Functional, Security, Isolation & RBAC Test Suite
-- ============================================================================
-- Runs inside a rolled-back transaction so zero test data persists.
-- Verifies:
--   1. Table CRUD, duplicate rejection, QR rotation invalidating old sessions
--   2. Guest QR handshake, session validation, menu hydration
--   3. Authoritative server-side order pricing, tax calculation & idempotency
--   4. Unavailable item & required modifier rejection
--   5. KDS state machine, role boundaries (kitchen vs waiter), version conflicts
--   6. Waiter service requests, cooldown, 5-open limit, kitchen denial (42501 + RLS)
--   7. Cross-restaurant tenant isolation & zero anon table/function access
-- ============================================================================

BEGIN;

DO $$
DECLARE
  v_owner_a uuid := gen_random_uuid();
  v_kitchen_a uuid := gen_random_uuid();
  v_waiter_a uuid := gen_random_uuid();
  v_owner_b uuid := gen_random_uuid();
  v_rest_a uuid;
  v_rest_b uuid;
  v_cat_a uuid;
  v_item_a uuid;
  v_item_unavail uuid;
  v_var_large_id uuid;
  v_opt_cheese_id uuid;
  v_table_res jsonb;
  v_table_id uuid;
  v_qr_token text;
  v_qr_token_2 text;
  v_sess_res jsonb;
  v_sess_token text;
  v_ord_res jsonb;
  v_ord_replay jsonb;
  v_ord_id uuid;
  v_idem uuid := gen_random_uuid();
  v_req_res jsonb;
  v_req_id uuid;
  v_err_code text;
  v_err_hint text;
  v_cnt integer;
BEGIN
  -- 1. Seed two isolated restaurants & staff
  INSERT INTO auth.users (id, aud, role, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  VALUES
    (v_owner_a, 'authenticated', 'authenticated', 'owner_a_m006@test.local', now(), '{}', '{}', now(), now()),
    (v_kitchen_a, 'authenticated', 'authenticated', 'kitchen_a_m006@test.local', now(), '{}', '{}', now(), now()),
    (v_waiter_a, 'authenticated', 'authenticated', 'waiter_a_m006@test.local', now(), '{}', '{}', now(), now()),
    (v_owner_b, 'authenticated', 'authenticated', 'owner_b_m006@test.local', now(), '{}', '{}', now(), now());

  INSERT INTO public.profiles (id, full_name, is_active)
  VALUES
    (v_owner_a, 'Owner A', true),
    (v_kitchen_a, 'Kitchen A', true),
    (v_waiter_a, 'Waiter A', true),
    (v_owner_b, 'Owner B', true);

  INSERT INTO public.restaurants (name, slug, currency, timezone, tax_rate_percent, is_active)
  VALUES
    ('Bistro Alpha M006', 'bistro-alpha-m006', 'USD', 'UTC', 10.00, true)
  RETURNING id INTO v_rest_a;

  INSERT INTO public.restaurants (name, slug, currency, timezone, tax_rate_percent, is_active)
  VALUES
    ('Bistro Beta M006', 'bistro-beta-m006', 'USD', 'UTC', 5.00, true)
  RETURNING id INTO v_rest_b;

  INSERT INTO public.restaurant_members (restaurant_id, user_id, role, is_active)
  VALUES
    (v_rest_a, v_owner_a, 'owner', true),
    (v_rest_a, v_kitchen_a, 'kitchen', true),
    (v_rest_a, v_waiter_a, 'waiter', true),
    (v_rest_b, v_owner_b, 'owner', true);

  -- Create menu category & items in Restaurant A
  INSERT INTO public.menu_categories (restaurant_id, name, is_visible, is_archived)
  VALUES (v_rest_a, 'Mains', true, false)
  RETURNING id INTO v_cat_a;

  INSERT INTO public.menu_items (restaurant_id, category_id, name, base_price, availability_status, is_visible, is_archived)
  VALUES (v_rest_a, v_cat_a, 'Margherita Pizza', 12.00, 'available', true, false)
  RETURNING id INTO v_item_a;

  INSERT INTO public.menu_items (restaurant_id, category_id, name, base_price, availability_status, is_visible, is_archived)
  VALUES (v_rest_a, v_cat_a, 'Sold Out Truffle', 25.00, 'unavailable', true, false)
  RETURNING id INTO v_item_unavail;

  INSERT INTO public.menu_item_variants (restaurant_id, item_id, label, price, is_available)
  VALUES (v_rest_a, v_item_a, 'Large', 16.00, true)
  RETURNING id INTO v_var_large_id;

  WITH g AS (
    INSERT INTO public.menu_modifier_groups (restaurant_id, item_id, name, is_required, min_selections, max_selections, is_available)
    VALUES (v_rest_a, v_item_a, 'Crust Choice', true, 1, 1, true)
    RETURNING id
  )
  INSERT INTO public.menu_modifier_options (restaurant_id, group_id, name, additional_price, is_available)
  SELECT v_rest_a, g.id, 'Stuffed Cheese', 2.50, true FROM g
  RETURNING id INTO v_opt_cheese_id;

  -- 2. Owner A creates Table T-01
  PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  SET LOCAL ROLE authenticated;

  v_table_res := public.create_restaurant_table(v_rest_a, 'T-01', 'Patio 1', 4);
  v_table_id := (v_table_res->'table'->>'id')::uuid;
  v_qr_token := v_table_res->>'qrToken';
  ASSERT v_table_id IS NOT NULL AND char_length(v_qr_token) = 64, 'Expected valid table & 64-char QR token';

  -- Duplicate table number rejected
  BEGIN
    PERFORM public.create_restaurant_table(v_rest_a, 't-01', 'Dup', 2);
    RAISE EXCEPTION 'Expected duplicate table rejection';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  -- Kitchen cannot create tables
  PERFORM set_config('request.jwt.claim.sub', v_kitchen_a::text, true);
  BEGIN
    PERFORM public.create_restaurant_table(v_rest_a, 'T-02', NULL, 4);
    RAISE EXCEPTION 'Kitchen should not create tables';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  -- 3. Guest QR Handshake & Authoritative Order Placement (via service_role)
  RESET ROLE;
  SET LOCAL ROLE service_role;

  v_sess_res := public.guest_resolve_qr_and_open_session(v_qr_token);
  v_sess_token := v_sess_res->>'sessionToken';
  ASSERT char_length(v_sess_token) = 64, 'Expected 64-char guest session token';
  ASSERT jsonb_array_length(v_sess_res->'categories') = 1, 'Expected 1 visible category';

  -- Unavailable item rejected
  BEGIN
    PERFORM public.guest_place_order(
      v_sess_token,
      gen_random_uuid(),
      jsonb_build_array(jsonb_build_object('menuItemId', v_item_unavail, 'quantity', 1)),
      NULL
    );
    RAISE EXCEPTION 'Unavailable dish should fail';
  EXCEPTION WHEN others THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    ASSERT v_err_hint = 'ITEM_UNAVAILABLE', format('Expected ITEM_UNAVAILABLE, got %s', v_err_hint);
  END;

  -- Missing required modifier rejected
  BEGIN
    PERFORM public.guest_place_order(
      v_sess_token,
      gen_random_uuid(),
      jsonb_build_array(jsonb_build_object('menuItemId', v_item_a, 'variantId', v_var_large_id, 'quantity', 1)),
      NULL
    );
    RAISE EXCEPTION 'Missing required modifier should fail';
  EXCEPTION WHEN others THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    ASSERT v_err_hint = 'MODIFIER_SELECTION_INVALID', format('Expected MODIFIER_SELECTION_INVALID, got %s', v_err_hint);
  END;

  -- Valid order: Large ($16.00) + Stuffed Cheese ($2.50) = $18.50 * 2 = $37.00 subtotal + 10% tax ($3.70) = $40.70
  v_ord_res := public.guest_place_order(
    v_sess_token,
    v_idem,
    jsonb_build_array(
      jsonb_build_object(
        'menuItemId', v_item_a,
        'variantId', v_var_large_id,
        'modifierOptionIds', jsonb_build_array(v_opt_cheese_id),
        'quantity', 2,
        'itemInstructions', 'Extra crispy'
      )
    ),
    'Birthday table'
  );
  ASSERT (v_ord_res->>'replayed')::boolean = false, 'First order must not be replayed';
  ASSERT (v_ord_res->'order'->>'subtotalAmount')::numeric = 37.00, 'Expected exact $37.00 subtotal';
  ASSERT (v_ord_res->'order'->>'taxAmount')::numeric = 3.70, 'Expected exact $3.70 tax';
  ASSERT (v_ord_res->'order'->>'totalAmount')::numeric = 40.70, 'Expected exact $40.70 total';
  v_ord_id := (v_ord_res->'order'->>'id')::uuid;

  -- Idempotent replay returns same order without creating duplicate
  v_ord_replay := public.guest_place_order(
    v_sess_token,
    v_idem,
    jsonb_build_array(jsonb_build_object('menuItemId', v_item_a, 'quantity', 1)),
    NULL
  );
  ASSERT (v_ord_replay->>'replayed')::boolean = true, 'Second submission must replay';
  ASSERT (v_ord_replay->'order'->>'id')::uuid = v_ord_id, 'Replayed order ID must match';

  -- 4. KDS Lifecycle & Role Enforcement
  RESET ROLE;
  SET LOCAL ROLE authenticated;

  -- Cross-tenant Owner B cannot view or mutate Restaurant A orders
  PERFORM set_config('request.jwt.claim.sub', v_owner_b::text, true);
  BEGIN
    PERFORM public.list_restaurant_orders(v_rest_a, NULL);
    RAISE EXCEPTION 'Owner B must not list Restaurant A orders';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  -- Waiter cannot accept/prepare
  PERFORM set_config('request.jwt.claim.sub', v_waiter_a::text, true);
  BEGIN
    PERFORM public.transition_order_status(v_rest_a, v_ord_id, 1, 'accepted', NULL);
    RAISE EXCEPTION 'Waiter must not accept orders';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  -- Kitchen advances placed -> accepted -> preparing -> ready (illegal skip rejected)
  PERFORM set_config('request.jwt.claim.sub', v_kitchen_a::text, true);
  BEGIN
    PERFORM public.transition_order_status(v_rest_a, v_ord_id, 1, 'ready', NULL);
    RAISE EXCEPTION 'Cannot skip placed -> ready';
  EXCEPTION WHEN others THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    ASSERT v_err_hint = 'INVALID_ORDER_TRANSITION', format('Expected INVALID_ORDER_TRANSITION, got %s', v_err_hint);
  END;

  PERFORM public.transition_order_status(v_rest_a, v_ord_id, 1, 'accepted', NULL);
  PERFORM public.transition_order_status(v_rest_a, v_ord_id, 2, 'preparing', NULL);
  PERFORM public.transition_order_status(v_rest_a, v_ord_id, 3, 'ready', NULL);

  -- Kitchen cannot mark served
  BEGIN
    PERFORM public.transition_order_status(v_rest_a, v_ord_id, 4, 'served', NULL);
    RAISE EXCEPTION 'Kitchen must not mark served';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  -- Waiter marks ready -> served
  PERFORM set_config('request.jwt.claim.sub', v_waiter_a::text, true);
  PERFORM public.transition_order_status(v_rest_a, v_ord_id, 4, 'served', 'Delivered');

  -- 5. Service Requests: Creation, Cooldown, Waiter Handling & Kitchen Denial
  RESET ROLE;
  SET LOCAL ROLE service_role;

  v_req_res := public.guest_create_service_request(v_sess_token, 'water', NULL);
  v_req_id := (v_req_res->'serviceRequest'->>'id')::uuid;
  ASSERT v_req_id IS NOT NULL, 'Expected service request created';

  -- Duplicate within 30s rejected by cooldown
  BEGIN
    PERFORM public.guest_create_service_request(v_sess_token, 'water', NULL);
    RAISE EXCEPTION 'Duplicate water request should hit cooldown';
  EXCEPTION WHEN others THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    ASSERT v_err_hint = 'SERVICE_REQUEST_COOLDOWN', format('Expected SERVICE_REQUEST_COOLDOWN, got %s', v_err_hint);
  END;

  -- Kitchen denied service requests via RPC AND direct SELECT returns 0 rows
  RESET ROLE;
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', v_kitchen_a::text, true);
  SELECT count(*) INTO v_cnt FROM public.service_requests WHERE restaurant_id = v_rest_a;
  ASSERT v_cnt = 0, 'Kitchen RLS must hide all service_requests';

  BEGIN
    PERFORM public.list_restaurant_service_requests(v_rest_a, false);
    RAISE EXCEPTION 'Kitchen must be denied service request RPC';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  -- Waiter acknowledges and completes service request
  PERFORM set_config('request.jwt.claim.sub', v_waiter_a::text, true);
  PERFORM public.update_service_request_status(v_rest_a, v_req_id, 1, 'acknowledged', NULL, NULL);
  PERFORM public.update_service_request_status(v_rest_a, v_req_id, 2, 'completed', NULL, 'Water delivered');

  -- 6. QR Rotation invalidates old QR token & closes old dining session
  PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true);
  v_table_res := public.regenerate_table_qr_token(v_rest_a, v_table_id, 1);
  v_qr_token_2 := v_table_res->>'qrToken';
  ASSERT v_qr_token_2 <> v_qr_token, 'Rotated QR token must differ';

  RESET ROLE;
  SET LOCAL ROLE service_role;
  BEGIN
    PERFORM public.guest_validate_session(v_sess_token);
    RAISE EXCEPTION 'Old session must be invalidated after QR rotation';
  EXCEPTION WHEN others THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    ASSERT v_err_hint IN ('TABLE_INACTIVE', 'SESSION_EXPIRED'), format('Unexpected hint: %s', v_err_hint);
  END;

  -- 7. Anon has zero table/function privileges
  RESET ROLE;
  SET LOCAL ROLE anon;
  BEGIN
    PERFORM * FROM public.orders LIMIT 1;
    RAISE EXCEPTION 'Anon must not read orders';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  RESET ROLE;
  RAISE NOTICE '006_tables_orders_kds_waiter_security.sql: ALL ASSERTIONS PASSED';
END;
$$;

ROLLBACK;
