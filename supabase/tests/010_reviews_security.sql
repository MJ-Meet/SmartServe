-- ============================================================================
-- SmartServe — Migration 010 Transactional Customer Reviews Security Suite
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
  v_qr_a text;
  v_sess_token text;
  v_order_served uuid;
  v_order_cancelled uuid;
  v_review_id uuid;
  v_res jsonb;
  v_caught boolean;
  v_idem uuid := gen_random_uuid();
BEGIN
  -- 1. Seed synthetic Auth users, profiles, restaurants, memberships
  INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_user_meta_data, created_at, updated_at)
  VALUES
    (v_owner_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rev_owner_a@test.local', 'x', now(), '{"full_name":"Owner A"}'::jsonb, now(), now()),
    (v_kitchen_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rev_kitchen_a@test.local', 'x', now(), '{"full_name":"Kitchen A"}'::jsonb, now(), now()),
    (v_waiter_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rev_waiter_a@test.local', 'x', now(), '{"full_name":"Waiter A"}'::jsonb, now(), now()),
    (v_owner_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rev_owner_b@test.local', 'x', now(), '{"full_name":"Owner B"}'::jsonb, now(), now());

  INSERT INTO public.profiles (id, full_name, is_active)
  VALUES
    (v_owner_a, 'Owner A', true),
    (v_kitchen_a, 'Kitchen A', true),
    (v_waiter_a, 'Waiter A', true),
    (v_owner_b, 'Owner B', true);

  INSERT INTO public.restaurants (name, slug, currency, timezone, tax_rate_percent, is_active)
  VALUES ('Reviews Bistro A', 'rev-bistro-a-' || substr(v_owner_a::text, 1, 6), 'INR', 'Asia/Kolkata', 5.00, true)
  RETURNING id INTO v_rest_a;

  INSERT INTO public.restaurants (name, slug, currency, timezone, tax_rate_percent, is_active)
  VALUES ('Reviews Bistro B', 'rev-bistro-b-' || substr(v_owner_b::text, 1, 6), 'INR', 'Asia/Kolkata', 5.00, true)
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
  VALUES (v_rest_a, v_cat_a, 'Masala Dosa', 180.00, true)
  RETURNING id INTO v_dish_a;

  -- Act as Owner A
  PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

  -- 2. Configure Google review URL & verify insecure http:// URL is rejected
  v_caught := false;
  BEGIN
    PERFORM public.update_restaurant_review_settings(v_rest_a, true, 'http://insecure.example.com', false, '{"food":true,"service":true,"value":true}'::jsonb);
  EXCEPTION WHEN OTHERS THEN
    v_caught := true;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'Expected non-HTTPS Google review URL to be rejected';
  END IF;

  v_res := public.update_restaurant_review_settings(
    v_rest_a,
    true,
    'https://g.page/r/smartserve-bistro-a/review',
    false,
    '{"food":true,"service":true,"value":true}'::jsonb
  );
  IF v_res->'settings'->>'googleReviewUrl' <> 'https://g.page/r/smartserve-bistro-a/review' THEN
    RAISE EXCEPTION 'Expected Google review URL to be saved';
  END IF;

  -- 3. Create table + guest session + 2 orders
  v_res := public.create_restaurant_table(v_rest_a, 'T-01', 'Main Hall', 4);
  v_qr_a := v_res->>'qrToken';

  v_res := public.guest_resolve_qr_and_open_session(v_qr_a);
  v_sess_token := v_res->>'sessionToken';

  v_res := public.guest_place_order(
    v_sess_token,
    gen_random_uuid(),
    jsonb_build_array(jsonb_build_object('menuItemId', v_dish_a, 'quantity', 1)),
    NULL
  );
  v_order_served := (v_res->'order'->>'id')::uuid;

  v_res := public.guest_place_order(
    v_sess_token,
    gen_random_uuid(),
    jsonb_build_array(jsonb_build_object('menuItemId', v_dish_a, 'quantity', 1)),
    NULL
  );
  v_order_cancelled := (v_res->'order'->>'id')::uuid;

  -- 4. Reject review on placed (not yet served) order
  v_caught := false;
  BEGIN
    PERFORM public.guest_submit_order_review(v_sess_token, v_order_served, gen_random_uuid(), 5::smallint, 5::smallint, 5::smallint, 5::smallint, 'Early', 'Too early');
  EXCEPTION WHEN OTHERS THEN
    v_caught := true;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'Expected review on placed order to be rejected';
  END IF;

  -- Cancel second order and reject review on cancelled order
  PERFORM public.transition_order_status(v_rest_a, v_order_cancelled, 1, 'cancelled', 'Changed mind');
  v_caught := false;
  BEGIN
    PERFORM public.guest_submit_order_review(v_sess_token, v_order_cancelled, gen_random_uuid(), 2::smallint, NULL, NULL, NULL, 'Cancelled', 'Should fail');
  EXCEPTION WHEN OTHERS THEN
    v_caught := true;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'Expected review on cancelled order to be rejected';
  END IF;

  -- Complete first order: placed -> accepted -> preparing -> ready -> served
  PERFORM public.transition_order_status(v_rest_a, v_order_served, 1, 'accepted', NULL);
  PERFORM public.transition_order_status(v_rest_a, v_order_served, 2, 'preparing', NULL);
  PERFORM public.transition_order_status(v_rest_a, v_order_served, 3, 'ready', NULL);
  PERFORM public.transition_order_status(v_rest_a, v_order_served, 4, 'served', NULL);

  -- 5. Submit valid review on served order (starts as pending since auto_publish = false)
  v_res := public.guest_submit_order_review(
    v_sess_token,
    v_order_served,
    v_idem,
    4::smallint,
    5::smallint,
    4::smallint,
    4::smallint,
    'Crispy dosa!',
    'Fast kitchen service and warm staff.'
  );
  v_review_id := (v_res->'review'->>'id')::uuid;
  IF (v_res->>'replayed')::boolean <> false
     OR v_res->'review'->>'reviewStatus' <> 'pending'
     OR v_res->>'googleReviewUrl' <> 'https://g.page/r/smartserve-bistro-a/review' THEN
    RAISE EXCEPTION 'Unexpected review submission response: %', v_res;
  END IF;

  -- Idempotent replay returns replayed = true
  v_res := public.guest_submit_order_review(
    v_sess_token, v_order_served, v_idem, 4::smallint, 5::smallint, 4::smallint, 4::smallint, 'Crispy dosa!', 'Fast kitchen service and warm staff.'
  );
  IF (v_res->>'replayed')::boolean <> true THEN
    RAISE EXCEPTION 'Expected idempotent replay';
  END IF;

  -- Duplicate review on same order with new idempotency key is rejected
  v_caught := false;
  BEGIN
    PERFORM public.guest_submit_order_review(
      v_sess_token, v_order_served, gen_random_uuid(), 1::smallint, NULL, NULL, NULL, 'Duplicate', 'Second attempt'
    );
  EXCEPTION WHEN unique_violation THEN
    v_caught := true;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'Expected duplicate order review to be rejected';
  END IF;

  -- 6. Owner moderates review (pending -> published) & adds response
  v_res := public.moderate_restaurant_review(v_rest_a, v_review_id, 1, 'published', 'Verified dine-in feedback approved');
  IF v_res->'review'->>'reviewStatus' <> 'published' OR (v_res->'review'->>'version')::integer <> 2 THEN
    RAISE EXCEPTION 'Expected review status published v2';
  END IF;

  v_res := public.upsert_review_response(v_rest_a, v_review_id, 'Thank you for dining with us!');
  IF v_res->'response'->>'responseText' <> 'Thank you for dining with us!' THEN
    RAISE EXCEPTION 'Expected saved restaurant response';
  END IF;

  -- Dashboard summary reflects published review
  v_res := public.get_review_dashboard_summary(v_rest_a, CURRENT_DATE - 7, CURRENT_DATE, 'published', NULL);
  IF (v_res->'metrics'->>'totalReviews')::integer <> 1
     OR (v_res->'metrics'->>'averageOverallRating')::numeric <> 4.00 THEN
    RAISE EXCEPTION 'Unexpected dashboard summary: %', v_res->'metrics';
  END IF;

  -- 7. Role & cross-tenant isolation
  PERFORM set_config('request.jwt.claim.sub', v_kitchen_a::text, true);
  v_caught := false;
  BEGIN
    PERFORM public.list_restaurant_reviews(v_rest_a, NULL, NULL, 'all', NULL, NULL, 20);
  EXCEPTION WHEN insufficient_privilege THEN
    v_caught := true;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'Expected kitchen to be denied review access';
  END IF;

  PERFORM set_config('request.jwt.claim.sub', v_waiter_a::text, true);
  v_caught := false;
  BEGIN
    PERFORM public.moderate_restaurant_review(v_rest_a, v_review_id, 2, 'hidden', 'Unauthorized');
  EXCEPTION WHEN insufficient_privilege THEN
    v_caught := true;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'Expected waiter to be denied review moderation';
  END IF;

  PERFORM set_config('request.jwt.claim.sub', v_owner_b::text, true);
  v_caught := false;
  BEGIN
    PERFORM public.list_restaurant_reviews(v_rest_a, NULL, NULL, 'all', NULL, NULL, 20);
  EXCEPTION WHEN insufficient_privilege THEN
    v_caught := true;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'Expected cross-tenant owner B to be denied';
  END IF;

  RAISE NOTICE '010_reviews_security.sql: ALL ASSERTIONS PASSED';
END;
$$;

ROLLBACK;
