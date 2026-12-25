-- ============================================================================
-- SmartServe — Migration 008 Billing, Payment, Webhook & RBAC Security Suite
-- ============================================================================
BEGIN;

DO $$
DECLARE
  v_owner_a uuid := gen_random_uuid();
  v_waiter_a uuid := gen_random_uuid();
  v_kitchen_a uuid := gen_random_uuid();
  v_owner_b uuid := gen_random_uuid();
  v_rest_a uuid;
  v_rest_b uuid;
  v_cat_a uuid;
  v_item_a uuid;
  v_table_a uuid;
  v_qr_a text;
  v_sess_res jsonb;
  v_sess_token text;
  v_sess_id uuid;
  v_bill_res jsonb;
  v_bill_id uuid;
  v_bill_idem uuid := gen_random_uuid();
  v_pay_res jsonb;
  v_pay_id uuid;
  v_online_res jsonb;
  v_online_ref text;
  v_wh_res jsonb;
  v_rf_res jsonb;
  v_guest_bills jsonb;
  v_err_hint text;
  v_cnt integer;
BEGIN
  INSERT INTO auth.users (id, aud, role, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  VALUES
    (v_owner_a, 'authenticated', 'authenticated', 'owner_a_m008@test.local', now(), '{}', '{}', now(), now()),
    (v_waiter_a, 'authenticated', 'authenticated', 'waiter_a_m008@test.local', now(), '{}', '{}', now(), now()),
    (v_kitchen_a, 'authenticated', 'authenticated', 'kitchen_a_m008@test.local', now(), '{}', '{}', now(), now()),
    (v_owner_b, 'authenticated', 'authenticated', 'owner_b_m008@test.local', now(), '{}', '{}', now(), now());

  INSERT INTO public.profiles (id, full_name, is_active)
  VALUES
    (v_owner_a, 'Owner A', true),
    (v_waiter_a, 'Waiter A', true),
    (v_kitchen_a, 'Kitchen A', true),
    (v_owner_b, 'Owner B', true);

  INSERT INTO public.restaurants (name, slug, currency, timezone, tax_rate_percent, is_active)
  VALUES ('Bistro Billing', 'bistro-billing-m008', 'USD', 'UTC', 10.00, true)
  RETURNING id INTO v_rest_a;

  INSERT INTO public.restaurants (name, slug, currency, timezone, tax_rate_percent, is_active)
  VALUES ('Foreign Cafe', 'foreign-cafe-m008', 'USD', 'UTC', 5.00, true)
  RETURNING id INTO v_rest_b;

  INSERT INTO public.restaurant_members (restaurant_id, user_id, role, is_active)
  VALUES
    (v_rest_a, v_owner_a, 'owner', true),
    (v_rest_a, v_waiter_a, 'waiter', true),
    (v_rest_a, v_kitchen_a, 'kitchen', true),
    (v_rest_b, v_owner_b, 'owner', true);

  INSERT INTO public.menu_categories (restaurant_id, name, is_visible, is_archived)
  VALUES (v_rest_a, 'Mains', true, false)
  RETURNING id INTO v_cat_a;

  INSERT INTO public.menu_items (restaurant_id, category_id, name, base_price, availability_status, is_visible, is_archived)
  VALUES (v_rest_a, v_cat_a, 'Pasta Primavera', 50.00, 'available', true, false)
  RETURNING id INTO v_item_a;

  -- Create table, guest session, and order ($100 subtotal)
  PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  SET LOCAL ROLE authenticated;

  v_qr_a := (public.create_restaurant_table(v_rest_a, 'B-1', NULL, 4)->>'qrToken');

  RESET ROLE;
  SET LOCAL ROLE service_role;
  v_sess_res := public.guest_resolve_qr_and_open_session(v_qr_a);
  v_sess_token := v_sess_res->>'sessionToken';
  v_sess_id := (v_sess_res->'session'->>'sessionId')::uuid;

  PERFORM public.guest_place_order(
    v_sess_token,
    gen_random_uuid(),
    jsonb_build_array(jsonb_build_object('menuItemId', v_item_a, 'quantity', 2)),
    NULL
  );

  -- Waiter cannot apply discount > 0
  RESET ROLE;
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', v_waiter_a::text, true);
  BEGIN
    PERFORM public.generate_session_bill(v_rest_a, v_sess_id, gen_random_uuid(), 10.00, 'Promo', 0);
    RAISE EXCEPTION 'Waiter must not apply discounts';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  -- Owner generates bill with $10 discount & 5% service charge:
  -- subtotal=$100, discount=$10 -> taxable=$90, tax(10%)=$9, service(5%)=$4.50 -> total=$103.50
  PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true);
  v_bill_res := public.generate_session_bill(v_rest_a, v_sess_id, v_bill_idem, 10.00, 'VIP', 5.00);
  v_bill_id := (v_bill_res->'bill'->>'id')::uuid;
  ASSERT (v_bill_res->>'replayed')::boolean = false;
  ASSERT (v_bill_res->'bill'->>'totalAmount')::numeric = 103.50, 'Expected exact $103.50 bill total';

  -- Idempotent replay returns same bill
  v_bill_res := public.generate_session_bill(v_rest_a, v_sess_id, v_bill_idem, 10.00, 'VIP', 5.00);
  ASSERT (v_bill_res->>'replayed')::boolean = true;
  ASSERT (v_bill_res->'bill'->>'id')::uuid = v_bill_id;

  -- Second distinct bill for same session rejected (NO_UNBILLED_ORDERS)
  BEGIN
    PERFORM public.generate_session_bill(v_rest_a, v_sess_id, gen_random_uuid(), 0, NULL, 0);
    RAISE EXCEPTION 'Duplicate bill must fail';
  EXCEPTION WHEN others THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    ASSERT v_err_hint = 'NO_UNBILLED_ORDERS', format('Expected NO_UNBILLED_ORDERS, got %s', v_err_hint);
  END;

  -- Kitchen denied both RLS SELECT and RPC
  PERFORM set_config('request.jwt.claim.sub', v_kitchen_a::text, true);
  SELECT count(*) INTO v_cnt FROM public.bills WHERE restaurant_id = v_rest_a;
  ASSERT v_cnt = 0, 'Kitchen RLS must hide bills';
  BEGIN
    PERFORM public.list_restaurant_bills(v_rest_a, NULL);
    RAISE EXCEPTION 'Kitchen must be denied billing RPC';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  -- Cross-tenant Owner B denied
  PERFORM set_config('request.jwt.claim.sub', v_owner_b::text, true);
  BEGIN
    PERFORM public.get_restaurant_bill_detail(v_rest_a, v_bill_id);
    RAISE EXCEPTION 'Owner B must be denied Restaurant A bill';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  -- Waiter records partial cash payment ($53.50 -> balance $50.00, partially_paid)
  PERFORM set_config('request.jwt.claim.sub', v_waiter_a::text, true);
  v_pay_res := public.record_manual_payment(v_rest_a, v_bill_id, gen_random_uuid(), 'cash', 53.50, NULL, 'Cash split 1', false);
  v_pay_id := (v_pay_res->>'paymentId')::uuid;
  ASSERT (v_pay_res->'bill'->>'status') = 'partially_paid';
  ASSERT (v_pay_res->'bill'->>'balanceDue')::numeric = 50.00;

  -- Overpayment ($51.00 > $50.00) rejected
  BEGIN
    PERFORM public.record_manual_payment(v_rest_a, v_bill_id, gen_random_uuid(), 'cash', 51.00, NULL, NULL, false);
    RAISE EXCEPTION 'Overpayment must be rejected';
  EXCEPTION WHEN others THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    ASSERT v_err_hint = 'OVERPAYMENT_NOT_ALLOWED';
  END;

  -- Initiate online payment for remaining $50.00, then verify via webhook (with replay check)
  v_online_res := public.initiate_online_payment(v_rest_a, v_bill_id, gen_random_uuid(), 'webhook_generic', 50.00);
  v_online_ref := v_online_res->'payment'->>'providerReference';

  RESET ROLE;
  SET LOCAL ROLE service_role;
  v_wh_res := public.process_payment_webhook_event('webhook_generic', 'evt_123', v_online_ref, 'successful', 50.00, 'USD', 'Verified');
  ASSERT (v_wh_res->>'processed')::boolean = true;

  -- Replay same webhook event ID -> no-op
  v_wh_res := public.process_payment_webhook_event('webhook_generic', 'evt_123', v_online_ref, 'successful', 50.00, 'USD', 'Duplicate');
  ASSERT (v_wh_res->>'replayed')::boolean = true;

  -- Guest views their own bill securely
  v_guest_bills := public.guest_get_session_bills(v_sess_token);
  ASSERT (v_guest_bills->'bills'->0->>'status') = 'paid';
  ASSERT (v_guest_bills->'bills'->0->>'balanceDue')::numeric = 0;

  -- Owner issues cash refund of $20.00; over-refund ($40.00 > remaining $33.50) rejected
  RESET ROLE;
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true);
  v_rf_res := public.create_bill_refund(v_rest_a, v_pay_id, gen_random_uuid(), 20.00, 'Spilled dish');
  ASSERT (v_rf_res->>'refundStatus') = 'confirmed';
  ASSERT (v_rf_res->'bill'->>'refundedAmount')::numeric = 20.00;

  BEGIN
    PERFORM public.create_bill_refund(v_rest_a, v_pay_id, gen_random_uuid(), 40.00, 'Too much');
    RAISE EXCEPTION 'Over-refund must fail';
  EXCEPTION WHEN others THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    ASSERT v_err_hint = 'REFUND_EXCEEDS_BALANCE';
  END;

  RESET ROLE;
  RAISE NOTICE '008_billing_security.sql: ALL ASSERTIONS PASSED';
END;
$$;

ROLLBACK;
