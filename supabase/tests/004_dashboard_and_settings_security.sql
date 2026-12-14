-- ============================================================================
-- SmartServe — Migration 004 Functional Database Security & Settings Tests
-- ============================================================================
-- Runs inside a single rolled-back transaction against disposable local PG 17.
-- ============================================================================

BEGIN;

DO $$
DECLARE
  v_owner_a   uuid := '00000000-0000-4000-8000-000000004101';
  v_owner_b   uuid := '00000000-0000-4000-8000-000000004102';
  v_mgr_a     uuid := '00000000-0000-4000-8000-000000004103';
  v_kit_a     uuid := '00000000-0000-4000-8000-000000004104';
  v_wtr_a     uuid := '00000000-0000-4000-8000-000000004105';
  v_rest_a    uuid;
  v_rest_b    uuid;
  v_res       jsonb;
  v_tok       text;
  v_err_hint  text;
BEGIN
  INSERT INTO auth.users (id, email, email_confirmed_at, raw_user_meta_data)
  VALUES
    (v_owner_a, 'm004-owner-a@local.test', now(), '{"full_name":"Owner A"}'),
    (v_owner_b, 'm004-owner-b@local.test', now(), '{"full_name":"Owner B"}'),
    (v_mgr_a,   'm004-mgr-a@local.test',   now(), '{"full_name":"Manager A"}'),
    (v_kit_a,   'm004-kit-a@local.test',   now(), '{"full_name":"Kitchen A"}'),
    (v_wtr_a,   'm004-wtr-a@local.test',   now(), '{"full_name":"Waiter A"}');

  -- Onboard Restaurant A & Restaurant B
  PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true);
  SET LOCAL ROLE authenticated;
  v_rest_a := (public.onboard_restaurant_owner(
    gen_random_uuid(), 'Owner A', 'Saffron Hearth', 'm004-saffron-hearth',
    NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'INR', 'Asia/Kolkata', 5
  ) -> 'restaurant' ->> 'id')::uuid;

  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', v_owner_b::text, true);
  SET LOCAL ROLE authenticated;
  v_rest_b := (public.onboard_restaurant_owner(
    gen_random_uuid(), 'Owner B', 'Harbor House', 'm004-harbor-house',
    NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'USD', 'America/New_York', 8
  ) -> 'restaurant' ->> 'id')::uuid;

  -- Invite & accept Manager, Kitchen, Waiter into Restaurant A, plus 1 pending invitation
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true);
  SET LOCAL ROLE authenticated;

  v_tok := public.create_restaurant_invitation(v_rest_a, 'm004-mgr-a@local.test', 'manager') ->> 'token';
  RESET ROLE; PERFORM set_config('request.jwt.claim.sub', v_mgr_a::text, true); SET LOCAL ROLE authenticated;
  PERFORM public.accept_restaurant_invitation(v_tok);

  RESET ROLE; PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true); SET LOCAL ROLE authenticated;
  v_tok := public.create_restaurant_invitation(v_rest_a, 'm004-kit-a@local.test', 'kitchen') ->> 'token';
  RESET ROLE; PERFORM set_config('request.jwt.claim.sub', v_kit_a::text, true); SET LOCAL ROLE authenticated;
  PERFORM public.accept_restaurant_invitation(v_tok);

  RESET ROLE; PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true); SET LOCAL ROLE authenticated;
  v_tok := public.create_restaurant_invitation(v_rest_a, 'm004-wtr-a@local.test', 'waiter') ->> 'token';
  RESET ROLE; PERFORM set_config('request.jwt.claim.sub', v_wtr_a::text, true); SET LOCAL ROLE authenticated;
  PERFORM public.accept_restaurant_invitation(v_tok);

  -- Leave 1 active pending invitation
  RESET ROLE; PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true); SET LOCAL ROLE authenticated;
  PERFORM public.create_restaurant_invitation(v_rest_a, 'm004-pending@local.test', 'waiter');

  -- 1. Direct UPDATE on public.restaurants as authenticated MUST FAIL (closed in M004)
  BEGIN
    UPDATE public.restaurants SET name = 'Bypassed Name' WHERE id = v_rest_a;
    RAISE EXCEPTION 'FAIL: direct UPDATE on public.restaurants should be denied';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    UPDATE public.restaurants SET slug = 'bypassed-slug' WHERE id = v_rest_a;
    RAISE EXCEPTION 'FAIL: direct UPDATE(slug) on public.restaurants should be denied';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- 2. Owner & Manager CAN call get_restaurant_dashboard_summary with exact untruncated counts
  v_res := public.get_restaurant_dashboard_summary(v_rest_a);
  ASSERT (v_res -> 'metrics' ->> 'activeTeamCount')::integer = 4, 'Expected 4 active members';
  ASSERT (v_res -> 'metrics' ->> 'ownerCount')::integer = 1, 'Expected 1 owner';
  ASSERT (v_res -> 'metrics' ->> 'managerCount')::integer = 1, 'Expected 1 manager';
  ASSERT (v_res -> 'metrics' ->> 'kitchenCount')::integer = 1, 'Expected 1 kitchen';
  ASSERT (v_res -> 'metrics' ->> 'waiterCount')::integer = 1, 'Expected 1 waiter';
  ASSERT (v_res -> 'metrics' ->> 'pendingInvitationsCount')::integer = 1, 'Expected 1 pending invite';
  ASSERT (v_res -> 'restaurant' ->> 'settingsVersion')::integer = 1, 'Expected initial settingsVersion=1 even after staff invitations touched updated_at!';

  -- Manager can also read dashboard summary
  RESET ROLE; PERFORM set_config('request.jwt.claim.sub', v_mgr_a::text, true); SET LOCAL ROLE authenticated;
  v_res := public.get_restaurant_dashboard_summary(v_rest_a);
  ASSERT (v_res ->> 'callerRole') = 'manager';

  -- Kitchen & Waiter MUST be denied dashboard summary
  RESET ROLE; PERFORM set_config('request.jwt.claim.sub', v_kit_a::text, true); SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.get_restaurant_dashboard_summary(v_rest_a);
    RAISE EXCEPTION 'FAIL: kitchen must not read admin dashboard summary';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    ASSERT v_err_hint = 'INSUFFICIENT_ROLE', 'Kitchen dashboard hint: ' || v_err_hint;
  END;

  RESET ROLE; PERFORM set_config('request.jwt.claim.sub', v_wtr_a::text, true); SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.get_restaurant_dashboard_summary(v_rest_a);
    RAISE EXCEPTION 'FAIL: waiter must not read admin dashboard summary';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    ASSERT v_err_hint = 'INSUFFICIENT_ROLE', 'Waiter dashboard hint: ' || v_err_hint;
  END;

  -- Cross-tenant Owner B denied dashboard summary & settings update on Restaurant A
  RESET ROLE; PERFORM set_config('request.jwt.claim.sub', v_owner_b::text, true); SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.get_restaurant_dashboard_summary(v_rest_a);
    RAISE EXCEPTION 'FAIL: Owner B must not read Restaurant A dashboard';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    PERFORM public.update_restaurant_settings(
      v_rest_a, 1, 'Hacked', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'INR', 'Asia/Kolkata', 5
    );
    RAISE EXCEPTION 'FAIL: Owner B must not update Restaurant A settings';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- 3. Manager, Kitchen, Waiter DENIED update_restaurant_settings
  RESET ROLE; PERFORM set_config('request.jwt.claim.sub', v_mgr_a::text, true); SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.update_restaurant_settings(
      v_rest_a, 1, 'Manager Edit', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'INR', 'Asia/Kolkata', 5
    );
    RAISE EXCEPTION 'FAIL: manager must not update restaurant settings';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    ASSERT v_err_hint = 'INSUFFICIENT_ROLE', 'Manager settings hint: ' || v_err_hint;
  END;

  -- 4. Validation at DB boundary: invalid currency, invalid timezone, invalid tax rate
  RESET ROLE; PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true); SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.update_restaurant_settings(
      v_rest_a, 1, 'Saffron Hearth', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'ZZZ', 'Asia/Kolkata', 5
    );
    RAISE EXCEPTION 'FAIL: unsupported currency must fail';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    ASSERT v_err_hint = 'UNSUPPORTED_CURRENCY';
  END;

  BEGIN
    PERFORM public.update_restaurant_settings(
      v_rest_a, 1, 'Saffron Hearth', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'INR', 'Mars/Olympus', 5
    );
    RAISE EXCEPTION 'FAIL: invalid timezone must fail';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    ASSERT v_err_hint = 'INVALID_TIMEZONE';
  END;

  BEGIN
    PERFORM public.update_restaurant_settings(
      v_rest_a, 1, 'Saffron Hearth', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'INR', 'Asia/Kolkata', 120
    );
    RAISE EXCEPTION 'FAIL: tax > 100 must fail';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    ASSERT v_err_hint = 'INVALID_TAX_RATE';
  END;

  -- 5. Valid owner settings update increments settings_version 1 -> 2, preserves slug, logs audit event
  v_res := public.update_restaurant_settings(
    v_rest_a, 1, 'Saffron Hearth Bistro', 'Contemporary wood-fired Indian kitchen',
    'hello@saffronhearth.test', '+91 98200 12345', '42 Pali Hill Rd', 'Mumbai', 'Maharashtra', '400050', 'India',
    'INR', 'Asia/Kolkata', 5.5
  );
  ASSERT (v_res ->> 'settingsVersion')::integer = 2, 'Expected settingsVersion=2';
  ASSERT (v_res ->> 'slug') = 'm004-saffron-hearth', 'Slug must remain immutable';
  ASSERT (v_res ->> 'name') = 'Saffron Hearth Bistro';

  -- 6. Stale settingsVersion=1 rejected with SETTINGS_VERSION_CONFLICT
  BEGIN
    PERFORM public.update_restaurant_settings(
      v_rest_a, 1, 'Stale Overwrite', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'INR', 'Asia/Kolkata', 5
    );
    RAISE EXCEPTION 'FAIL: stale settings_version must be rejected';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    ASSERT v_err_hint = 'SETTINGS_VERSION_CONFLICT', 'Expected SETTINGS_VERSION_CONFLICT, got ' || v_err_hint;
  END;

  -- 7. Banned owner denied both M004 RPCs directly at DB boundary
  RESET ROLE;
  UPDATE auth.users SET banned_until = now() + interval '1 day' WHERE id = v_owner_a;
  PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true);
  SET LOCAL ROLE authenticated;

  BEGIN
    PERFORM public.get_restaurant_dashboard_summary(v_rest_a);
    RAISE EXCEPTION 'FAIL: banned owner must not read dashboard summary';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    ASSERT v_err_hint = 'ACCOUNT_SUSPENDED';
  END;

  BEGIN
    PERFORM public.update_restaurant_settings(
      v_rest_a, 2, 'Banned Edit', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'INR', 'Asia/Kolkata', 5
    );
    RAISE EXCEPTION 'FAIL: banned owner must not update settings';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    ASSERT v_err_hint = 'ACCOUNT_SUSPENDED';
  END;

  RAISE NOTICE 'ALL MIGRATION 004 FUNCTIONAL SECURITY TESTS PASSED';
END;
$$;

ROLLBACK;
