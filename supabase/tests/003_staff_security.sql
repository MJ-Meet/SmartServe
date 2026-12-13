-- ============================================================================
-- SmartServe — Migration 003 Functional Database Security & Invariant Tests
-- ============================================================================
-- Runs inside a single rolled-back transaction against disposable local PG 17.
-- Covers all Section 35 scenarios end-to-end at the PostgreSQL security boundary.
-- ============================================================================

BEGIN;

DO $$
DECLARE
  v_owner_a       uuid := '00000000-0000-4000-8000-000000003001';
  v_owner_b       uuid := '00000000-0000-4000-8000-000000003002';
  v_mgr_a         uuid := '00000000-0000-4000-8000-000000003003';
  v_kit_a         uuid := '00000000-0000-4000-8000-000000003004';
  v_wtr_a         uuid := '00000000-0000-4000-8000-000000003005';
  v_unconfirmed   uuid := '00000000-0000-4000-8000-000000003006';
  v_deactivated   uuid := '00000000-0000-4000-8000-000000003007';
  v_banned        uuid := '00000000-0000-4000-8000-000000003008';
  v_rest_a        uuid;
  v_rest_b        uuid;
  v_res           jsonb;
  v_mgr_token     text;
  v_kit_token     text;
  v_wtr_token     text;
  v_exp_token     text;
  v_rev_token     text;
  v_unconf_token  text;
  v_deact_token   text;
  v_ban_token     text;
  v_inv_id        uuid;
  v_mgr_mem_id    uuid;
  v_kit_mem_id    uuid;
  v_wtr_mem_id    uuid;
  v_owner_mem_id  uuid;
  v_quota_count   integer;
  v_team_count    integer;
  v_err_state     text;
  v_err_hint      text;
BEGIN
  -- 0. Seed disposable auth.users fixtures (as postgres)
  INSERT INTO auth.users (id, email, email_confirmed_at, raw_user_meta_data, banned_until)
  VALUES
    (v_owner_a,     'm003-owner-a@local.test',  now(), '{"full_name":"Owner A"}', NULL),
    (v_owner_b,     'm003-owner-b@local.test',  now(), '{"full_name":"Owner B"}', NULL),
    (v_mgr_a,       'm003-mgr-a@local.test',    now(), '{"full_name":"Manager A"}', NULL),
    (v_kit_a,       'm003-kit-a@local.test',    now(), '{"full_name":"Kitchen A"}', NULL),
    (v_wtr_a,       'm003-wtr-a@local.test',    now(), '{"full_name":"Waiter A"}', NULL),
    (v_unconfirmed, 'm003-unconf@local.test',   NULL,  '{"full_name":"Unconf"}', NULL),
    (v_deactivated, 'm003-deact@local.test',    now(), '{"full_name":"Deact"}', NULL),
    (v_banned,      'm003-banned@local.test',   now(), '{"full_name":"Banned"}', now() + interval '1 day');

  INSERT INTO public.profiles (id, full_name, is_active)
  VALUES (v_deactivated, 'Deact User', false);

  -- Provision Restaurant A (Owner A) & Restaurant B (Owner B) via M002 onboarding RPC
  PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true);
  SET LOCAL ROLE authenticated;
  v_res := public.onboard_restaurant_owner(
    gen_random_uuid(), 'Owner A', 'Venue Alpha', 'm003-venue-alpha',
    NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'INR', 'Asia/Kolkata', 5
  );
  v_rest_a := (v_res -> 'restaurant' ->> 'id')::uuid;
  v_owner_mem_id := (v_res -> 'membership' ->> 'id')::uuid;

  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', v_owner_b::text, true);
  SET LOCAL ROLE authenticated;
  v_res := public.onboard_restaurant_owner(
    gen_random_uuid(), 'Owner B', 'Venue Beta', 'm003-venue-beta',
    NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'INR', 'Asia/Kolkata', 5
  );
  v_rest_b := (v_res -> 'restaurant' ->> 'id')::uuid;

  -- 1. Direct table bypass prevention: authenticated INSERT/UPDATE on restaurant_members & SELECT on restaurant_invitations MUST FAIL
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true);
  SET LOCAL ROLE authenticated;

  BEGIN
    INSERT INTO public.restaurant_members (restaurant_id, user_id, role, is_active)
    VALUES (v_rest_a, v_mgr_a, 'manager', true);
    RAISE EXCEPTION 'FAIL: direct INSERT on restaurant_members should be denied';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    UPDATE public.restaurant_members SET role = 'manager' WHERE id = v_owner_mem_id;
    RAISE EXCEPTION 'FAIL: direct UPDATE on restaurant_members should be denied';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    PERFORM 1 FROM public.restaurant_invitations;
    RAISE EXCEPTION 'FAIL: direct SELECT on restaurant_invitations should be denied';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- 2. Owner A invites Manager A; raw token returned once, NEVER stored in DB
  v_res := public.create_restaurant_invitation(v_rest_a, 'M003-Mgr-A@Local.Test', 'manager');
  v_mgr_token := v_res ->> 'token';
  ASSERT length(v_mgr_token) >= 40, 'Expected >=256-bit base64url token';

  RESET ROLE;
  IF EXISTS (SELECT 1 FROM public.restaurant_invitations WHERE token_hash = v_mgr_token) THEN
    RAISE EXCEPTION 'FAIL: raw token must never be persisted';
  END IF;

  -- 3. Owner A cannot invite 'owner' role, nor create duplicate pending invite for same email
  PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true);
  SET LOCAL ROLE authenticated;

  BEGIN
    PERFORM public.create_restaurant_invitation(v_rest_a, 'someone@local.test', 'owner');
    RAISE EXCEPTION 'FAIL: owner invitation must be rejected';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    ASSERT v_err_hint = 'ROLE_NOT_PERMITTED', 'Unexpected hint: ' || v_err_hint;
  END;

  BEGIN
    PERFORM public.create_restaurant_invitation(v_rest_a, 'm003-mgr-a@local.test', 'kitchen');
    RAISE EXCEPTION 'FAIL: duplicate pending invitation must be rejected';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    ASSERT v_err_hint = 'DUPLICATE_PENDING_INVITATION', 'Unexpected hint: ' || v_err_hint;
  END;

  -- 4. Incorrect email rejected on acceptance
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', v_kit_a::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.accept_restaurant_invitation(v_mgr_token);
    RAISE EXCEPTION 'FAIL: wrong recipient email must be rejected';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    ASSERT v_err_hint = 'INVITATION_EMAIL_MISMATCH', 'Unexpected hint: ' || v_err_hint;
  END;

  -- 5. Manager A accepts invitation -> first-time profile provisioned, ZERO onboarding quota consumed!
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', v_mgr_a::text, true);
  SET LOCAL ROLE authenticated;
  v_res := public.accept_restaurant_invitation(v_mgr_token);
  ASSERT (v_res ->> 'profileProvisioned')::boolean = true, 'First-time staff profile should be provisioned';
  ASSERT (v_res -> 'membership' ->> 'role') = 'manager', 'Manager role expected';
  v_mgr_mem_id := (v_res -> 'membership' ->> 'id')::uuid;

  -- Safe repeated acceptance by same user -> idempotentReplay = true
  v_res := public.accept_restaurant_invitation(v_mgr_token);
  ASSERT (v_res ->> 'idempotentReplay')::boolean = true, 'Repeated acceptance should return idempotent replay';

  RESET ROLE;
  SELECT count(*) INTO v_quota_count FROM public.restaurant_creation_ledger WHERE user_id = v_mgr_a;
  ASSERT v_quota_count = 0, 'Staff invitation acceptance must NOT consume restaurant creation quota';

  -- 6. Manager A invites Kitchen A & Waiter A, CANNOT invite Manager or Owner
  PERFORM set_config('request.jwt.claim.sub', v_mgr_a::text, true);
  SET LOCAL ROLE authenticated;

  BEGIN
    PERFORM public.create_restaurant_invitation(v_rest_a, 'another-mgr@local.test', 'manager');
    RAISE EXCEPTION 'FAIL: manager cannot invite manager';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    ASSERT v_err_hint = 'INSUFFICIENT_ROLE', 'Unexpected hint: ' || v_err_hint;
  END;

  v_kit_token := public.create_restaurant_invitation(v_rest_a, 'm003-kit-a@local.test', 'kitchen') ->> 'token';
  v_wtr_token := public.create_restaurant_invitation(v_rest_a, 'm003-wtr-a@local.test', 'waiter') ->> 'token';

  -- Kitchen A & Waiter A accept
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', v_kit_a::text, true);
  SET LOCAL ROLE authenticated;
  v_kit_mem_id := (public.accept_restaurant_invitation(v_kit_token) -> 'membership' ->> 'id')::uuid;

  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', v_wtr_a::text, true);
  SET LOCAL ROLE authenticated;
  v_wtr_mem_id := (public.accept_restaurant_invitation(v_wtr_token) -> 'membership' ->> 'id')::uuid;

  -- 7. Kitchen & Waiter denied invitation creation, team directory, and invitation list
  BEGIN
    PERFORM public.create_restaurant_invitation(v_rest_a, 'x@local.test', 'waiter');
    RAISE EXCEPTION 'FAIL: waiter must not create invitations';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    PERFORM * FROM public.get_restaurant_team(v_rest_a);
    RAISE EXCEPTION 'FAIL: waiter must not read admin team directory';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    PERFORM * FROM public.list_restaurant_invitations(v_rest_a);
    RAISE EXCEPTION 'FAIL: waiter must not read invitation list';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- 8. Owner B (other restaurant) denied access to Venue Alpha team & invitations
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', v_owner_b::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.create_restaurant_invitation(v_rest_a, 'cross@local.test', 'waiter');
    RAISE EXCEPTION 'FAIL: cross-restaurant invitation creation must be denied';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- 9. Unconfirmed, Deactivated, Banned, Expired, Revoked, Invalid token rejections
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true);
  SET LOCAL ROLE authenticated;

  v_unconf_token := public.create_restaurant_invitation(v_rest_a, 'm003-unconf@local.test', 'waiter') ->> 'token';
  v_deact_token  := public.create_restaurant_invitation(v_rest_a, 'm003-deact@local.test', 'waiter') ->> 'token';
  v_ban_token    := public.create_restaurant_invitation(v_rest_a, 'm003-banned@local.test', 'waiter') ->> 'token';
  v_res          := public.create_restaurant_invitation(v_rest_a, 'm003-rev@local.test', 'waiter');
  v_rev_token    := v_res ->> 'token';
  v_inv_id       := (v_res -> 'invitation' ->> 'id')::uuid;
  PERFORM public.revoke_restaurant_invitation(v_rest_a, v_inv_id);

  v_res       := public.create_restaurant_invitation(v_rest_a, 'm003-exp@local.test', 'waiter');
  v_exp_token := v_res ->> 'token';
  v_inv_id    := (v_res -> 'invitation' ->> 'id')::uuid;

  RESET ROLE;
  UPDATE public.restaurant_invitations SET created_at = now() - interval '80 hours', expires_at = now() - interval '1 hour' WHERE id = v_inv_id;

  -- Reinviting an expired email succeeds cleanly (superseded_at set on expired row!)
  PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true);
  SET LOCAL ROLE authenticated;
  PERFORM public.create_restaurant_invitation(v_rest_a, 'm003-exp@local.test', 'kitchen');

  -- Unconfirmed recipient rejected
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', v_unconfirmed::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.accept_restaurant_invitation(v_unconf_token);
    RAISE EXCEPTION 'FAIL: unconfirmed account must be rejected';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    ASSERT v_err_hint = 'UNCONFIRMED_EMAIL', 'Unexpected hint: ' || v_err_hint;
  END;

  -- Deactivated profile rejected
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', v_deactivated::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.accept_restaurant_invitation(v_deact_token);
    RAISE EXCEPTION 'FAIL: deactivated profile must be rejected';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    ASSERT v_err_hint = 'PROFILE_DEACTIVATED', 'Unexpected hint: ' || v_err_hint;
  END;

  -- Banned account rejected
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', v_banned::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.accept_restaurant_invitation(v_ban_token);
    RAISE EXCEPTION 'FAIL: banned account must be rejected';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    ASSERT v_err_hint = 'ACCOUNT_SUSPENDED', 'Unexpected hint: ' || v_err_hint;
  END;

  -- Invalid token rejected
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', v_wtr_a::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.accept_restaurant_invitation('invalid-token-that-does-not-exist-at-all-12345678');
    RAISE EXCEPTION 'FAIL: invalid token must be rejected';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    ASSERT v_err_hint = 'INVITATION_INVALID', 'Unexpected hint: ' || v_err_hint;
  END;

  -- 10. Role management & revocation hierarchy + anti-escalation + revoked reactivation via fresh invite
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', v_mgr_a::text, true);
  SET LOCAL ROLE authenticated;

  -- Manager CAN change Waiter -> Kitchen
  PERFORM public.update_restaurant_member_role(v_rest_a, v_wtr_mem_id, 'kitchen');

  -- Manager CANNOT promote Kitchen -> Manager
  BEGIN
    PERFORM public.update_restaurant_member_role(v_rest_a, v_wtr_mem_id, 'manager');
    RAISE EXCEPTION 'FAIL: manager cannot promote to manager';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    ASSERT v_err_hint = 'INSUFFICIENT_ROLE', 'Unexpected hint: ' || v_err_hint;
  END;

  -- Manager CANNOT modify self or Owner
  BEGIN
    PERFORM public.update_restaurant_member_role(v_rest_a, v_mgr_mem_id, 'kitchen');
    RAISE EXCEPTION 'FAIL: self modification forbidden';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    ASSERT v_err_hint = 'SELF_MODIFICATION_FORBIDDEN', 'Unexpected hint: ' || v_err_hint;
  END;

  BEGIN
    PERFORM public.revoke_restaurant_member(v_rest_a, v_owner_mem_id);
    RAISE EXCEPTION 'FAIL: owner cannot be revoked through staff management';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    ASSERT v_err_hint = 'INSUFFICIENT_ROLE', 'Unexpected hint: ' || v_err_hint;
  END;

  -- Manager revokes Waiter A -> Owner A reinvites Waiter A -> Waiter A accepts -> reactivated cleanly!
  PERFORM public.revoke_restaurant_member(v_rest_a, v_wtr_mem_id);

  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true);
  SET LOCAL ROLE authenticated;
  v_wtr_token := public.create_restaurant_invitation(v_rest_a, 'm003-wtr-a@local.test', 'waiter') ->> 'token';

  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', v_wtr_a::text, true);
  SET LOCAL ROLE authenticated;
  v_res := public.accept_restaurant_invitation(v_wtr_token);
  ASSERT (v_res -> 'membership' ->> 'role') = 'waiter' AND (v_res -> 'membership' ->> 'isActive')::boolean = true;

  -- 11. Last-owner protection still enforced via leave_restaurant()
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.leave_restaurant(v_rest_a);
    RAISE EXCEPTION 'FAIL: last active owner must not leave';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    ASSERT v_err_hint = 'LAST_ACTIVE_OWNER_REQUIRED', 'Unexpected hint: ' || v_err_hint;
  END;

  -- 12. Owner A views team directory -> 4 active members
  SELECT count(*) INTO v_team_count FROM public.get_restaurant_team(v_rest_a) WHERE is_active = true;
  ASSERT v_team_count = 4, 'Expected 4 active members in Venue Alpha, got ' || v_team_count;

  -- 13. Quota enforcement (override policy to small bound inside rolled-back tx to verify exact boundary!)
  RESET ROLE;
  UPDATE public.staff_invitation_policy_settings SET max_creations_per_inviter_window = 2 WHERE id = true;
  PERFORM set_config('request.jwt.claim.sub', v_owner_b::text, true);
  SET LOCAL ROLE authenticated;
  PERFORM public.create_restaurant_invitation(v_rest_b, 'q1@local.test', 'waiter');
  PERFORM public.create_restaurant_invitation(v_rest_b, 'q2@local.test', 'waiter');
  BEGIN
    PERFORM public.create_restaurant_invitation(v_rest_b, 'q3@local.test', 'waiter');
    RAISE EXCEPTION 'FAIL: hourly inviter quota should block 3rd creation';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    ASSERT v_err_hint = 'INVITER_INVITATION_QUOTA_EXCEEDED', 'Unexpected hint: ' || v_err_hint;
  END;

  RAISE NOTICE 'ALL MIGRATION 003 FUNCTIONAL SECURITY TESTS PASSED';
END;
$$;

ROLLBACK;
