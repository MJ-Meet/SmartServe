-- ============================================================================
-- SmartServe — Migration 009 Transactional Inventory & Recipe Security Suite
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
  v_dish_a uuid;
  v_table_a uuid;
  v_qr_a text;
  v_sess_token text;
  v_order1_id uuid;
  v_order2_id uuid;
  v_order3_id uuid;
  v_inv_paneer uuid;
  v_inv_milk uuid;
  v_res jsonb;
  v_caught boolean;
BEGIN
  -- 1. Seed synthetic Auth users
  INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_user_meta_data, created_at, updated_at)
  VALUES
    (v_owner_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'inv_owner_a@test.local', 'x', now(), '{"full_name":"Owner A"}'::jsonb, now(), now()),
    (v_kitchen_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'inv_kitchen_a@test.local', 'x', now(), '{"full_name":"Kitchen A"}'::jsonb, now(), now()),
    (v_waiter_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'inv_waiter_a@test.local', 'x', now(), '{"full_name":"Waiter A"}'::jsonb, now(), now()),
    (v_owner_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'inv_owner_b@test.local', 'x', now(), '{"full_name":"Owner B"}'::jsonb, now(), now());

  INSERT INTO public.profiles (id, full_name, is_active)
  VALUES
    (v_owner_a, 'Owner A', true),
    (v_kitchen_a, 'Kitchen A', true),
    (v_waiter_a, 'Waiter A', true),
    (v_owner_b, 'Owner B', true);

  INSERT INTO public.restaurants (name, slug, currency, timezone, tax_rate_percent, is_active)
  VALUES ('Inventory Bistro A', 'inv-bistro-a-' || substr(v_owner_a::text, 1, 6), 'INR', 'Asia/Kolkata', 5.00, true)
  RETURNING id INTO v_rest_a;

  INSERT INTO public.restaurants (name, slug, currency, timezone, tax_rate_percent, is_active)
  VALUES ('Inventory Bistro B', 'inv-bistro-b-' || substr(v_owner_b::text, 1, 6), 'INR', 'Asia/Kolkata', 5.00, true)
  RETURNING id INTO v_rest_b;

  INSERT INTO public.restaurant_members (restaurant_id, user_id, role, is_active)
  VALUES
    (v_rest_a, v_owner_a, 'owner', true),
    (v_rest_a, v_kitchen_a, 'kitchen', true),
    (v_rest_a, v_waiter_a, 'waiter', true),
    (v_rest_b, v_owner_b, 'owner', true);

  INSERT INTO public.menu_categories (restaurant_id, name, sort_order, is_visible)
  VALUES (v_rest_a, 'Mains', 1, true)
  RETURNING id INTO v_cat_a;

  INSERT INTO public.menu_items (restaurant_id, category_id, name, base_price, is_visible)
  VALUES (v_rest_a, v_cat_a, 'Paneer Tikka', 250.00, true)
  RETURNING id INTO v_dish_a;

  -- Act as Owner A
  PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

  -- 2. Create table + open guest session
  v_res := public.create_restaurant_table(v_rest_a, 'T-01', 'Patio 1', 4);
  v_table_a := (v_res->'table'->>'id')::uuid;
  v_qr_a := v_res->>'qrToken';

  -- 3. Create inventory items: Paneer (1.000 kg, min 0.400 kg) & Milk (2.000 l)
  v_res := public.create_inventory_item(v_rest_a, 'Fresh Paneer', 'ING-01', 'Dairy', 'kg', 1.000, 0.400, 400.00, 'DairyCo', '9999999999', false);
  v_inv_paneer := (v_res->'item'->>'id')::uuid;
  IF (v_res->'item'->>'currentQuantity')::numeric <> 1.000 THEN
    RAISE EXCEPTION 'Expected initial paneer quantity 1.000';
  END IF;

  v_res := public.create_inventory_item(v_rest_a, 'Whole Milk', 'ING-02', 'Dairy', 'l', 2.000, 0.500, 60.00, 'DairyCo', NULL, false);
  v_inv_milk := (v_res->'item'->>'id')::uuid;

  -- 4. Test incompatible unit rejection in recipe (ml against kg item)
  v_caught := false;
  BEGIN
    PERFORM public.save_menu_item_recipe(
      v_rest_a,
      v_dish_a,
      jsonb_build_array(jsonb_build_object('inventoryItemId', v_inv_paneer, 'quantityRequired', 200, 'unit', 'ml'))
    );
  EXCEPTION WHEN OTHERS THEN
    v_caught := true;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'Expected incompatible unit (ml vs kg) to be rejected';
  END IF;

  -- 5. Save valid recipe with unit conversion: 250 g Paneer (0.250 kg) + 100 ml Milk (0.100 l)
  v_res := public.save_menu_item_recipe(
    v_rest_a,
    v_dish_a,
    jsonb_build_array(
      jsonb_build_object('inventoryItemId', v_inv_paneer, 'quantityRequired', 250, 'unit', 'g'),
      jsonb_build_object('inventoryItemId', v_inv_milk, 'quantityRequired', 100, 'unit', 'ml')
    )
  );
  IF (v_res->>'canPrepare')::boolean <> true THEN
    RAISE EXCEPTION 'Expected canPrepare = true';
  END IF;

  -- 6. Guest places Order 1 (qty 2 -> needs 0.500 kg Paneer, 0.200 l Milk). Stock must NOT deduct while placed!
  v_res := public.guest_resolve_qr_and_open_session(v_qr_a);
  v_sess_token := v_res->>'sessionToken';

  v_res := public.guest_place_order(
    v_sess_token,
    gen_random_uuid(),
    jsonb_build_array(jsonb_build_object('menuItemId', v_dish_a, 'quantity', 2)),
    NULL
  );
  v_order1_id := (v_res->'order'->>'id')::uuid;

  IF (SELECT current_quantity FROM public.inventory_items WHERE id = v_inv_paneer) <> 1.000 THEN
    RAISE EXCEPTION 'Stock must not be deducted while order is only placed';
  END IF;

  -- 7. Kitchen accepts Order 1 -> automatic deduction (1.000 - 0.500 = 0.500 kg; 2.000 - 0.200 = 1.800 l)
  PERFORM set_config('request.jwt.claim.sub', v_kitchen_a::text, true);
  PERFORM public.transition_order_status(v_rest_a, v_order1_id, 1, 'accepted', NULL);

  IF (SELECT current_quantity FROM public.inventory_items WHERE id = v_inv_paneer) <> 0.500 THEN
    RAISE EXCEPTION 'Expected Paneer stock 0.500 kg after acceptance';
  END IF;
  IF (SELECT current_quantity FROM public.inventory_items WHERE id = v_inv_milk) <> 1.800 THEN
    RAISE EXCEPTION 'Expected Milk stock 1.800 l after acceptance';
  END IF;

  -- Moving accepted -> preparing -> ready must NOT double deduct
  PERFORM public.transition_order_status(v_rest_a, v_order1_id, 2, 'preparing', NULL);
  PERFORM public.transition_order_status(v_rest_a, v_order1_id, 3, 'ready', NULL);
  IF (SELECT current_quantity FROM public.inventory_items WHERE id = v_inv_paneer) <> 0.500 THEN
    RAISE EXCEPTION 'Order progression must not double-deduct stock';
  END IF;

  -- 8. Guest places Order 2 (qty 1 -> needs 0.250 kg Paneer). Kitchen accepts (0.250 kg left -> low_stock!), Owner cancels -> reverses back to 0.500 kg!
  v_res := public.guest_place_order(
    v_sess_token,
    gen_random_uuid(),
    jsonb_build_array(jsonb_build_object('menuItemId', v_dish_a, 'quantity', 1)),
    NULL
  );
  v_order2_id := (v_res->'order'->>'id')::uuid;

  PERFORM public.transition_order_status(v_rest_a, v_order2_id, 1, 'accepted', NULL);
  IF (SELECT current_quantity FROM public.inventory_items WHERE id = v_inv_paneer) <> 0.250 THEN
    RAISE EXCEPTION 'Expected Paneer stock 0.250 kg after Order 2 acceptance';
  END IF;

  PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true);
  PERFORM public.transition_order_status(v_rest_a, v_order2_id, 2, 'cancelled', 'Guest changed mind');
  IF (SELECT current_quantity FROM public.inventory_items WHERE id = v_inv_paneer) <> 0.500 THEN
    RAISE EXCEPTION 'Expected Paneer stock restored to 0.500 kg after cancellation reversal';
  END IF;

  -- 9. Insufficient stock protection: Order 3 (qty 3 -> needs 0.750 kg > 0.500 kg) must fail acceptance cleanly
  v_res := public.guest_place_order(
    v_sess_token,
    gen_random_uuid(),
    jsonb_build_array(jsonb_build_object('menuItemId', v_dish_a, 'quantity', 3)),
    NULL
  );
  v_order3_id := (v_res->'order'->>'id')::uuid;

  v_caught := false;
  BEGIN
    PERFORM public.transition_order_status(v_rest_a, v_order3_id, 1, 'accepted', NULL);
  EXCEPTION WHEN OTHERS THEN
    v_caught := true;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'Expected insufficient stock error on Order 3 acceptance';
  END IF;

  -- Rejecting unaccepted Order 3 must NOT add phantom reversal stock
  PERFORM public.transition_order_status(v_rest_a, v_order3_id, 1, 'rejected', 'Out of paneer');
  IF (SELECT current_quantity FROM public.inventory_items WHERE id = v_inv_paneer) <> 0.500 THEN
    RAISE EXCEPTION 'Rejecting unaccepted order must not alter stock';
  END IF;

  -- 10. Manual wastage + idempotency replay
  DECLARE
    v_idem uuid := gen_random_uuid();
  BEGIN
    v_res := public.record_inventory_movement(v_rest_a, v_inv_paneer, v_idem, 'wastage', 0.150, 'Trimmed spoiled edge', NULL);
    IF (v_res->>'replayed')::boolean <> false OR (v_res->'item'->>'currentQuantity')::numeric <> 0.350 THEN
      RAISE EXCEPTION 'Expected wastage to reduce stock to 0.350 kg';
    END IF;
    -- Replay same idempotency key -> no second deduction
    v_res := public.record_inventory_movement(v_rest_a, v_inv_paneer, v_idem, 'wastage', 0.150, 'Trimmed spoiled edge', NULL);
    IF (v_res->>'replayed')::boolean <> true OR (v_res->'item'->>'currentQuantity')::numeric <> 0.350 THEN
      RAISE EXCEPTION 'Expected idempotent replay without second deduction';
    END IF;
  END;

  -- 11. Dashboard summary: Paneer is now 0.350 kg <= 0.400 kg (low_stockCount = 1)
  v_res := public.get_inventory_dashboard_summary(v_rest_a);
  IF (v_res->'metrics'->>'totalItems')::integer <> 2
     OR (v_res->'metrics'->>'lowStockCount')::integer <> 1
     OR (v_res->'metrics'->>'outOfStockCount')::integer <> 0 THEN
    RAISE EXCEPTION 'Unexpected dashboard metrics: %', v_res->'metrics';
  END IF;

  -- 12. Role & cross-tenant enforcement
  -- Waiter denied reading inventory
  PERFORM set_config('request.jwt.claim.sub', v_waiter_a::text, true);
  v_caught := false;
  BEGIN
    PERFORM public.list_inventory_items(v_rest_a, NULL, NULL, false);
  EXCEPTION WHEN insufficient_privilege THEN
    v_caught := true;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'Expected waiter to be denied inventory access';
  END IF;

  -- Kitchen denied mutating inventory
  PERFORM set_config('request.jwt.claim.sub', v_kitchen_a::text, true);
  v_caught := false;
  BEGIN
    PERFORM public.create_inventory_item(v_rest_a, 'Salt', NULL, 'Spices', 'kg', 1, 0, 10, NULL, NULL, false);
  EXCEPTION WHEN insufficient_privilege THEN
    v_caught := true;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'Expected kitchen to be denied creating inventory items';
  END IF;

  -- Owner B denied accessing Restaurant A inventory
  PERFORM set_config('request.jwt.claim.sub', v_owner_b::text, true);
  v_caught := false;
  BEGIN
    PERFORM public.list_inventory_items(v_rest_a, NULL, NULL, false);
  EXCEPTION WHEN insufficient_privilege THEN
    v_caught := true;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'Expected cross-tenant owner B to be denied';
  END IF;

  RAISE NOTICE '009_inventory_security.sql: ALL ASSERTIONS PASSED';
END;
$$;

ROLLBACK;
