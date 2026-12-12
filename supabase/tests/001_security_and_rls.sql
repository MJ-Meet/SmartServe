-- ============================================================================
-- SmartServe — Stage 4B Comprehensive Database Security & RLS Test Suite
-- ============================================================================
-- DO NOT EXECUTE AGAINST PRODUCTION OR SHARED HOSTED DATABASES.
-- Intended exclusively for an isolated local Supabase PostgreSQL 17 instance
-- after applying supabase/migrations/20261209095000_init_core_schema.sql.
--
-- Execution (Stage 4B only, against local DB):
--   psql "$LOCAL_DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/001_security_and_rls.sql
--
-- Everything runs inside a single transaction ending with ROLLBACK so zero
-- synthetic test data persists. Any failed assertion raises an exception and
-- aborts immediately with a descriptive message.
-- ============================================================================

BEGIN;

DO $$
DECLARE
  -- Deterministic synthetic test UUIDs (never real user IDs)
  v_owner_a1_id     uuid := '10000000-0000-4000-8000-000000000001';
  v_owner_a2_id     uuid := '10000000-0000-4000-8000-000000000002';
  v_manager_a_id    uuid := '10000000-0000-4000-8000-000000000003';
  v_kitchen_a_id    uuid := '10000000-0000-4000-8000-000000000004';
  v_waiter_a_id     uuid := '10000000-0000-4000-8000-000000000005';
  v_owner_b_id      uuid := '10000000-0000-4000-8000-000000000006';
  v_unconfirmed_id  uuid := '10000000-0000-4000-8000-000000000007';
  v_deactivated_id  uuid := '10000000-0000-4000-8000-000000000008';
  v_banned_id       uuid := '10000000-0000-4000-8000-000000000009';
  v_spare_user_id   uuid := '10000000-0000-4000-8000-000000000010';
  v_nonexistent_id  uuid := '99999999-9999-4999-8999-999999999999';

  v_rest_a_id       uuid;
  v_rest_b_id       uuid;
  v_res             jsonb;
  v_count           integer;
  v_errcode         text;
  v_hint            text;
  v_blocked         boolean;
BEGIN
  -- --------------------------------------------------------------------------
  -- Guard: require execution as postgres on a test instance
  -- --------------------------------------------------------------------------
  IF current_user <> 'postgres' THEN
    RAISE EXCEPTION '001_security_and_rls.sql must execute as postgres (actual: %)', current_user;
  END IF;

  -- --------------------------------------------------------------------------
  -- Seed synthetic auth.users fixtures (rolled back at end of script)
  -- --------------------------------------------------------------------------
  INSERT INTO auth.users (id, email, email_confirmed_at, banned_until, deleted_at, aud, role, created_at, updated_at)
  VALUES
    (v_owner_a1_id,    'owner.a1@test.local',    now(), NULL,                 NULL,  'authenticated', 'authenticated', now(), now()),
    (v_owner_a2_id,    'owner.a2@test.local',    now(), NULL,                 NULL,  'authenticated', 'authenticated', now(), now()),
    (v_manager_a_id,   'manager.a@test.local',   now(), NULL,                 NULL,  'authenticated', 'authenticated', now(), now()),
    (v_kitchen_a_id,   'kitchen.a@test.local',   now(), NULL,                 NULL,  'authenticated', 'authenticated', now(), now()),
    (v_waiter_a_id,    'waiter.a@test.local',    now(), NULL,                 NULL,  'authenticated', 'authenticated', now(), now()),
    (v_owner_b_id,     'owner.b@test.local',     now(), NULL,                 NULL,  'authenticated', 'authenticated', now(), now()),
    (v_unconfirmed_id, 'unconf@test.local',      NULL,  NULL,                 NULL,  'authenticated', 'authenticated', now(), now()),
    (v_deactivated_id, 'deact@test.local',       now(), NULL,                 NULL,  'authenticated', 'authenticated', now(), now()),
    (v_banned_id,      'banned@test.local',      now(), now() + interval '1d', NULL, 'authenticated', 'authenticated', now(), now()),
    (v_spare_user_id,  'spare@test.local',       now(), NULL,                 NULL,  'authenticated', 'authenticated', now(), now());

  -- Seed staff profiles (simulate future invited-staff profiles) + one inactive profile
  INSERT INTO public.profiles (id, full_name, phone, is_active)
  VALUES
    (v_owner_a2_id,    'Olivia Co-Owner',   '+919800000002', true),
    (v_manager_a_id,   'Maya Manager',      '+919800000003', true),
    (v_kitchen_a_id,   'Ken Kitchen',       '+919800000004', true),
    (v_waiter_a_id,    'Will Waiter',       '+919800000005', true),
    (v_deactivated_id, 'Dora Deactivated',  '+919800000008', false),
    (v_spare_user_id,  'Sam Spare',         '+919800000010', true);

  -- ==========================================================================
  -- TEST 1: Anonymous (anon) access denial across all tables & RPCs
  -- ==========================================================================
  SET LOCAL ROLE anon;
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{}', true);

  v_blocked := false;
  BEGIN
    PERFORM * FROM public.restaurants;
  EXCEPTION WHEN SQLSTATE '42501' THEN v_blocked := true;
  END;
  IF NOT v_blocked THEN RAISE EXCEPTION 'FAIL [T1]: anon SELECT on restaurants was not denied'; END IF;

  v_blocked := false;
  BEGIN
    PERFORM * FROM public.profiles;
  EXCEPTION WHEN SQLSTATE '42501' THEN v_blocked := true;
  END;
  IF NOT v_blocked THEN RAISE EXCEPTION 'FAIL [T1]: anon SELECT on profiles was not denied'; END IF;

  v_blocked := false;
  BEGIN
    PERFORM * FROM public.restaurant_members;
  EXCEPTION WHEN SQLSTATE '42501' THEN v_blocked := true;
  END;
  IF NOT v_blocked THEN RAISE EXCEPTION 'FAIL [T1]: anon SELECT on restaurant_members was not denied'; END IF;

  v_blocked := false;
  BEGIN
    PERFORM public.onboard_restaurant_owner(gen_random_uuid(), 'Anon', 'Anon Cafe', 'anon-cafe');
  EXCEPTION WHEN SQLSTATE '42501' THEN v_blocked := true;
  END;
  IF NOT v_blocked THEN RAISE EXCEPTION 'FAIL [T1]: anon EXECUTE on onboard_restaurant_owner was not denied'; END IF;

  v_blocked := false;
  BEGIN
    PERFORM public.leave_restaurant(v_nonexistent_id);
  EXCEPTION WHEN SQLSTATE '42501' THEN v_blocked := true;
  END;
  IF NOT v_blocked THEN RAISE EXCEPTION 'FAIL [T1]: anon EXECUTE on leave_restaurant was not denied'; END IF;

  RESET ROLE;

  -- ==========================================================================
  -- TEST 2: Unconfirmed, banned, and deactivated account onboarding denial
  -- ==========================================================================
  SET LOCAL ROLE authenticated;

  -- 2a. Unconfirmed email
  PERFORM set_config('request.jwt.claim.sub', v_unconfirmed_id::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_unconfirmed_id)::text, true);
  v_blocked := false;
  BEGIN
    PERFORM public.onboard_restaurant_owner(gen_random_uuid(), 'Una Unconfirmed', 'Unconf Cafe', 'unconf-cafe');
  EXCEPTION WHEN SQLSTATE '42501' THEN v_blocked := true;
  END;
  IF NOT v_blocked THEN RAISE EXCEPTION 'FAIL [T2a]: unconfirmed user was allowed to onboard'; END IF;

  -- 2b. Banned auth user
  PERFORM set_config('request.jwt.claim.sub', v_banned_id::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_banned_id)::text, true);
  v_blocked := false;
  BEGIN
    PERFORM public.onboard_restaurant_owner(gen_random_uuid(), 'Ben Banned', 'Banned Cafe', 'banned-cafe');
  EXCEPTION WHEN SQLSTATE '42501' THEN v_blocked := true;
  END;
  IF NOT v_blocked THEN RAISE EXCEPTION 'FAIL [T2b]: banned user was allowed to onboard'; END IF;

  -- 2c. Deactivated profile
  PERFORM set_config('request.jwt.claim.sub', v_deactivated_id::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_deactivated_id)::text, true);
  v_blocked := false;
  BEGIN
    PERFORM public.onboard_restaurant_owner(gen_random_uuid(), 'Dora Deactivated', 'Deact Cafe', 'deact-cafe');
  EXCEPTION WHEN SQLSTATE '42501' THEN v_blocked := true;
  END;
  IF NOT v_blocked THEN RAISE EXCEPTION 'FAIL [T2c]: deactivated profile was allowed to onboard'; END IF;

  -- ==========================================================================
  -- TEST 3: Atomic onboarding success, duplicate slug & atomic rollback
  -- ==========================================================================
  -- 3a. Valid onboarding for Owner A1 (creates profile + restaurant A + owner membership)
  PERFORM set_config('request.jwt.claim.sub', v_owner_a1_id::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner_a1_id)::text, true);

  v_res := public.onboard_restaurant_owner(
    p_request_id      => gen_random_uuid(),
    p_full_name       => 'Aarav Owner A1',
    p_restaurant_name => 'Alpha Bistro',
    p_slug            => 'alpha-bistro',
    p_phone           => '+919800000001'
  );
  v_rest_a_id := (v_res -> 'restaurant' ->> 'id')::uuid;
  IF v_rest_a_id IS NULL THEN RAISE EXCEPTION 'FAIL [T3a]: onboarding did not return restaurant id'; END IF;
  IF (v_res -> 'membership' ->> 'role') <> 'owner' THEN RAISE EXCEPTION 'FAIL [T3a]: onboarding role must be owner'; END IF;
  IF (v_res -> 'profile' ->> 'email') <> 'owner.a1@test.local' THEN RAISE EXCEPTION 'FAIL [T3a]: onboarding did not return auth email'; END IF;

  -- 3b. Duplicate slug fails with 23505 AND rolls back profile creation atomically for Owner B
  PERFORM set_config('request.jwt.claim.sub', v_owner_b_id::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner_b_id)::text, true);

  v_blocked := false;
  BEGIN
    PERFORM public.onboard_restaurant_owner(gen_random_uuid(), 'Bina Owner B', 'Duplicate Alpha', 'alpha-bistro');
  EXCEPTION WHEN SQLSTATE '23505' THEN v_blocked := true;
  END;
  IF NOT v_blocked THEN RAISE EXCEPTION 'FAIL [T3b]: duplicate slug did not raise 23505'; END IF;

  -- Confirm Owner B has NO orphaned profile row after failed onboarding
  RESET ROLE;
  SELECT COUNT(*) INTO v_count FROM public.profiles WHERE id = v_owner_b_id;
  IF v_count <> 0 THEN RAISE EXCEPTION 'FAIL [T3b]: failed onboarding left orphaned profile row'; END IF;

  -- 3c. Valid onboarding for Owner B (Restaurant B)
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', v_owner_b_id::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner_b_id)::text, true);

  v_res := public.onboard_restaurant_owner(gen_random_uuid(), 'Bina Owner B', 'Beta Kitchen', 'beta-kitchen', '+919800000006');
  v_rest_b_id := (v_res -> 'restaurant' ->> 'id')::uuid;

  -- ==========================================================================
  -- TEST 4: System-managed column INSERT & UPDATE prevention (least privilege)
  -- ==========================================================================
  PERFORM set_config('request.jwt.claim.sub', v_owner_a1_id::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner_a1_id)::text, true);

  -- 4a. Overriding restaurant_members.id on INSERT must fail with 42501
  v_blocked := false;
  BEGIN
    INSERT INTO public.restaurant_members (id, restaurant_id, user_id, role, is_active)
    VALUES (gen_random_uuid(), v_rest_a_id, v_manager_a_id, 'manager', true);
  EXCEPTION WHEN SQLSTATE '42501' THEN v_blocked := true;
  END;
  IF NOT v_blocked THEN RAISE EXCEPTION 'FAIL [T4a]: authenticated was allowed to specify id on restaurant_members INSERT'; END IF;

  -- 4b. Overriding restaurant_members.created_at on INSERT must fail with 42501
  v_blocked := false;
  BEGIN
    INSERT INTO public.restaurant_members (restaurant_id, user_id, role, is_active, created_at)
    VALUES (v_rest_a_id, v_manager_a_id, 'manager', true, '2020-01-01T00:00:00Z');
  EXCEPTION WHEN SQLSTATE '42501' THEN v_blocked := true;
  END;
  IF NOT v_blocked THEN RAISE EXCEPTION 'FAIL [T4b]: authenticated was allowed to specify created_at on restaurant_members INSERT'; END IF;

  -- 4c. Modifying profiles.is_active directly must fail with 42501
  v_blocked := false;
  BEGIN
    UPDATE public.profiles SET is_active = false WHERE id = v_owner_a1_id;
  EXCEPTION WHEN SQLSTATE '42501' THEN v_blocked := true;
  END;
  IF NOT v_blocked THEN RAISE EXCEPTION 'FAIL [T4c]: authenticated was allowed to UPDATE profiles.is_active'; END IF;

  -- 4d. Modifying restaurants.created_at directly must fail with 42501
  v_blocked := false;
  BEGIN
    UPDATE public.restaurants SET created_at = '2020-01-01T00:00:00Z' WHERE id = v_rest_a_id;
  EXCEPTION WHEN SQLSTATE '42501' THEN v_blocked := true;
  END;
  IF NOT v_blocked THEN RAISE EXCEPTION 'FAIL [T4d]: authenticated was allowed to UPDATE restaurants.created_at'; END IF;

  -- ==========================================================================
  -- TEST 5: Owner permissions + deactivated target profile denial
  -- ==========================================================================
  -- 5a. Owner A1 appoints co-owner A2 and manager A using allowed columns only
  INSERT INTO public.restaurant_members (restaurant_id, user_id, role, is_active)
  VALUES
    (v_rest_a_id, v_owner_a2_id,  'owner',   true),
    (v_rest_a_id, v_manager_a_id, 'manager', true);

  -- 5b. Owner A1 cannot appoint a deactivated profile as active member
  v_blocked := false;
  BEGIN
    INSERT INTO public.restaurant_members (restaurant_id, user_id, role, is_active)
    VALUES (v_rest_a_id, v_deactivated_id, 'waiter', true);
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    GET STACKED DIAGNOSTICS v_hint = PG_EXCEPTION_HINT;
    v_blocked := (v_hint = 'TARGET_PROFILE_INACTIVE');
  END;
  IF NOT v_blocked THEN RAISE EXCEPTION 'FAIL [T5b]: active membership allowed for deactivated profile'; END IF;

  -- ==========================================================================
  -- TEST 6: Manager permissions & privilege escalation prevention
  -- ==========================================================================
  PERFORM set_config('request.jwt.claim.sub', v_manager_a_id::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_manager_a_id)::text, true);

  -- 6a. Manager A can appoint kitchen & waiter
  INSERT INTO public.restaurant_members (restaurant_id, user_id, role, is_active)
  VALUES
    (v_rest_a_id, v_kitchen_a_id, 'kitchen', true),
    (v_rest_a_id, v_waiter_a_id,  'waiter',  true);

  -- 6b. Manager A CANNOT appoint another manager
  v_blocked := false;
  BEGIN
    INSERT INTO public.restaurant_members (restaurant_id, user_id, role, is_active)
    VALUES (v_rest_a_id, v_spare_user_id, 'manager', true);
  EXCEPTION WHEN SQLSTATE '42501' THEN v_blocked := true;
  END;
  IF NOT v_blocked THEN RAISE EXCEPTION 'FAIL [T6b]: manager was allowed to appoint another manager'; END IF;

  -- 6c. Manager A CANNOT appoint an owner
  v_blocked := false;
  BEGIN
    INSERT INTO public.restaurant_members (restaurant_id, user_id, role, is_active)
    VALUES (v_rest_a_id, v_spare_user_id, 'owner', true);
  EXCEPTION WHEN SQLSTATE '42501' THEN v_blocked := true;
  END;
  IF NOT v_blocked THEN RAISE EXCEPTION 'FAIL [T6c]: manager was allowed to appoint an owner'; END IF;

  -- 6d. Manager A CANNOT promote waiter to manager
  v_blocked := false;
  BEGIN
    UPDATE public.restaurant_members
    SET role = 'manager'
    WHERE restaurant_id = v_rest_a_id AND user_id = v_waiter_a_id;
  EXCEPTION WHEN SQLSTATE '42501' THEN v_blocked := true;
  END;
  IF NOT v_blocked THEN RAISE EXCEPTION 'FAIL [T6d]: manager was allowed to promote waiter to manager'; END IF;

  -- 6e. Manager A CANNOT modify/deactivate owner A2 (RLS filters to 0 rows)
  UPDATE public.restaurant_members
  SET is_active = false
  WHERE restaurant_id = v_rest_a_id AND user_id = v_owner_a2_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> 0 THEN RAISE EXCEPTION 'FAIL [T6e]: manager was allowed to deactivate owner'; END IF;

  -- 6f. Manager A CANNOT directly self-UPDATE own membership (RLS filters to 0 rows)
  UPDATE public.restaurant_members
  SET role = 'owner'
  WHERE restaurant_id = v_rest_a_id AND user_id = v_manager_a_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> 0 THEN RAISE EXCEPTION 'FAIL [T6f]: manager was allowed to self-promote'; END IF;

  -- 6g. Manager A CAN swap waiter to kitchen and back
  UPDATE public.restaurant_members
  SET role = 'kitchen'
  WHERE restaurant_id = v_rest_a_id AND user_id = v_waiter_a_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> 1 THEN RAISE EXCEPTION 'FAIL [T6g]: manager could not update waiter role to kitchen'; END IF;
  UPDATE public.restaurant_members
  SET role = 'waiter'
  WHERE restaurant_id = v_rest_a_id AND user_id = v_waiter_a_id;

  -- ==========================================================================
  -- TEST 7: Kitchen & Waiter least-privilege privacy & write denial
  -- ==========================================================================
  PERFORM set_config('request.jwt.claim.sub', v_waiter_a_id::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_waiter_a_id)::text, true);

  -- 7a. Waiter sees ONLY own profile in public.profiles (cannot read coworker phones)
  SELECT COUNT(*) INTO v_count FROM public.profiles;
  IF v_count <> 1 THEN RAISE EXCEPTION 'FAIL [T7a]: waiter saw % profiles (expected 1: self only)', v_count; END IF;

  -- 7b. Waiter CAN read non-PII coworker directory via get_restaurant_coworkers()
  SELECT COUNT(*) INTO v_count FROM public.get_restaurant_coworkers(v_rest_a_id);
  IF v_count <> 5 THEN RAISE EXCEPTION 'FAIL [T7b]: waiter saw % coworkers in Restaurant A (expected 5)', v_count; END IF;

  -- 7c. Waiter CANNOT insert staff or update restaurant
  v_blocked := false;
  BEGIN
    INSERT INTO public.restaurant_members (restaurant_id, user_id, role, is_active)
    VALUES (v_rest_a_id, v_spare_user_id, 'waiter', true);
  EXCEPTION WHEN SQLSTATE '42501' THEN v_blocked := true;
  END;
  IF NOT v_blocked THEN RAISE EXCEPTION 'FAIL [T7c]: waiter was allowed to insert staff'; END IF;

  UPDATE public.restaurants SET name = 'Hacked Bistro' WHERE id = v_rest_a_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> 0 THEN RAISE EXCEPTION 'FAIL [T7c]: waiter was allowed to update restaurant'; END IF;

  -- ==========================================================================
  -- TEST 8: Cross-restaurant tenant isolation & RPC existence oracle prevention
  -- ==========================================================================
  PERFORM set_config('request.jwt.claim.sub', v_owner_a1_id::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner_a1_id)::text, true);

  -- 8a. Owner A1 cannot see Restaurant B
  SELECT COUNT(*) INTO v_count FROM public.restaurants WHERE id = v_rest_b_id;
  IF v_count <> 0 THEN RAISE EXCEPTION 'FAIL [T8a]: Owner A1 could SELECT Restaurant B'; END IF;

  -- 8b. Owner A1 cannot see Restaurant B coworkers via RPC
  SELECT COUNT(*) INTO v_count FROM public.get_restaurant_coworkers(v_rest_b_id);
  IF v_count <> 0 THEN RAISE EXCEPTION 'FAIL [T8b]: Owner A1 could read Restaurant B coworkers'; END IF;

  -- 8c. Owner A1 cannot appoint staff in Restaurant B
  v_blocked := false;
  BEGIN
    INSERT INTO public.restaurant_members (restaurant_id, user_id, role, is_active)
    VALUES (v_rest_b_id, v_spare_user_id, 'waiter', true);
  EXCEPTION WHEN SQLSTATE '42501' THEN v_blocked := true;
  END;
  IF NOT v_blocked THEN RAISE EXCEPTION 'FAIL [T8c]: Owner A1 was allowed to insert staff into Restaurant B'; END IF;

  -- 8d. leave_restaurant() returns identical error for Restaurant B and nonexistent UUID (no oracle)
  v_hint := NULL;
  BEGIN
    PERFORM public.leave_restaurant(v_rest_b_id);
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    GET STACKED DIAGNOSTICS v_hint = PG_EXCEPTION_HINT;
  END;
  IF v_hint IS DISTINCT FROM 'ACTIVE_MEMBERSHIP_NOT_FOUND' THEN
    RAISE EXCEPTION 'FAIL [T8d]: leave_restaurant(other_tenant) returned hint=% (expected ACTIVE_MEMBERSHIP_NOT_FOUND)', v_hint;
  END IF;

  v_hint := NULL;
  BEGIN
    PERFORM public.leave_restaurant(v_nonexistent_id);
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    GET STACKED DIAGNOSTICS v_hint = PG_EXCEPTION_HINT;
  END;
  IF v_hint IS DISTINCT FROM 'ACTIVE_MEMBERSHIP_NOT_FOUND' THEN
    RAISE EXCEPTION 'FAIL [T8d]: leave_restaurant(nonexistent) returned hint=% (expected ACTIVE_MEMBERSHIP_NOT_FOUND)', v_hint;
  END IF;

  -- 8e. Direct RPC calls to RLS helpers return false identically for other tenant & nonexistent IDs
  IF public.is_restaurant_member(v_rest_b_id) IS DISTINCT FROM false
     OR public.is_restaurant_member(v_nonexistent_id) IS DISTINCT FROM false
     OR public.is_restaurant_owner(v_rest_b_id) IS DISTINCT FROM false
     OR public.is_restaurant_admin(v_rest_b_id) IS DISTINCT FROM false
     OR public.shares_restaurant_with(v_owner_b_id) IS DISTINCT FROM false
     OR public.is_admin_of_member(v_owner_b_id) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'FAIL [T8e]: RLS helper returned true for cross-tenant or nonexistent target';
  END IF;
  IF public.is_restaurant_owner(v_rest_a_id) IS DISTINCT FROM true
     OR public.shares_restaurant_with(v_waiter_a_id) IS DISTINCT FROM true
     OR public.is_admin_of_member(v_waiter_a_id) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'FAIL [T8e]: RLS helper returned false for legitimate own-tenant target';
  END IF;

  -- ==========================================================================
  -- TEST 9: Multi-row & single-row last-active-owner protection + inactive venue
  -- ==========================================================================
  -- 9a. Multi-row UPDATE attempting to deactivate BOTH owners of Restaurant A must FAIL!
  RESET ROLE;
  v_blocked := false;
  BEGIN
    UPDATE public.restaurant_members
    SET is_active = false
    WHERE restaurant_id = v_rest_a_id AND role = 'owner';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    GET STACKED DIAGNOSTICS v_hint = PG_EXCEPTION_HINT;
    v_blocked := (v_hint = 'LAST_ACTIVE_OWNER_REQUIRED');
  END;
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'FAIL [T9a]: multi-row UPDATE deactivated both active owners simultaneously!';
  END IF;

  -- 9b. Multi-row DELETE attempting to delete BOTH owners of Restaurant A must FAIL!
  v_blocked := false;
  BEGIN
    DELETE FROM public.restaurant_members
    WHERE restaurant_id = v_rest_a_id AND role = 'owner';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    GET STACKED DIAGNOSTICS v_hint = PG_EXCEPTION_HINT;
    v_blocked := (v_hint = 'LAST_ACTIVE_OWNER_REQUIRED');
  END;
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'FAIL [T9b]: multi-row DELETE deleted both active owners simultaneously!';
  END IF;

  -- 9c. Owner A2 CAN voluntarily leave via leave_restaurant() while Owner A1 remains active
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', v_owner_a2_id::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner_a2_id)::text, true);
  v_res := public.leave_restaurant(v_rest_a_id);
  IF (v_res ->> 'is_active')::boolean <> false THEN
    RAISE EXCEPTION 'FAIL [T9c]: co-owner A2 leave_restaurant did not set is_active=false';
  END IF;

  -- 9d. Manager A CAN voluntarily leave via leave_restaurant()
  PERFORM set_config('request.jwt.claim.sub', v_manager_a_id::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_manager_a_id)::text, true);
  v_res := public.leave_restaurant(v_rest_a_id);
  IF (v_res ->> 'is_active')::boolean <> false THEN
    RAISE EXCEPTION 'FAIL [T9d]: manager A leave_restaurant did not set is_active=false';
  END IF;

  -- 9e. Owner A1 (now last active owner) CANNOT leave active Restaurant A
  PERFORM set_config('request.jwt.claim.sub', v_owner_a1_id::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner_a1_id)::text, true);
  v_blocked := false;
  BEGIN
    PERFORM public.leave_restaurant(v_rest_a_id);
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    GET STACKED DIAGNOSTICS v_hint = PG_EXCEPTION_HINT;
    v_blocked := (v_hint = 'LAST_ACTIVE_OWNER_REQUIRED');
  END;
  IF NOT v_blocked THEN RAISE EXCEPTION 'FAIL [T9e]: last active owner was allowed to leave active restaurant'; END IF;

  -- 9f. Owner A1 deactivates Restaurant A, STILL CANNOT leave inactive Restaurant A,
  --     and CAN still reactivate Restaurant A
  UPDATE public.restaurants SET is_active = false WHERE id = v_rest_a_id;
  v_blocked := false;
  BEGIN
    PERFORM public.leave_restaurant(v_rest_a_id);
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    GET STACKED DIAGNOSTICS v_hint = PG_EXCEPTION_HINT;
    v_blocked := (v_hint = 'LAST_ACTIVE_OWNER_REQUIRED');
  END;
  IF NOT v_blocked THEN RAISE EXCEPTION 'FAIL [T9f]: last active owner was allowed to leave INACTIVE restaurant'; END IF;

  UPDATE public.restaurants SET is_active = true WHERE id = v_rest_a_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> 1 THEN RAISE EXCEPTION 'FAIL [T9f]: owner could not reactivate own inactive restaurant'; END IF;

  -- ==========================================================================
  -- TEST 10: Profile deactivation & auth.users cascade deletion protection
  -- ==========================================================================
  RESET ROLE;

  -- 10a. Deactivating Waiter A while active membership exists MUST fail
  v_blocked := false;
  BEGIN
    UPDATE public.profiles SET is_active = false WHERE id = v_waiter_a_id;
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    GET STACKED DIAGNOSTICS v_hint = PG_EXCEPTION_HINT;
    v_blocked := (v_hint = 'ACTIVE_MEMBERSHIPS_EXIST');
  END;
  IF NOT v_blocked THEN RAISE EXCEPTION 'FAIL [T10a]: profile deactivation succeeded with active membership'; END IF;

  -- 10b. Deleting auth.users row for Waiter A (cascading to profiles) MUST fail
  v_blocked := false;
  BEGIN
    DELETE FROM auth.users WHERE id = v_waiter_a_id;
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    GET STACKED DIAGNOSTICS v_hint = PG_EXCEPTION_HINT;
    v_blocked := (v_hint = 'ACTIVE_MEMBERSHIPS_EXIST');
  END;
  IF NOT v_blocked THEN RAISE EXCEPTION 'FAIL [T10b]: auth.users cascade deletion bypassed active membership guard'; END IF;

  -- 10c. After Waiter A leaves Restaurant A, profile deactivation & auth.users delete succeed
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', v_waiter_a_id::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_waiter_a_id)::text, true);
  PERFORM public.leave_restaurant(v_rest_a_id);
  RESET ROLE;

  UPDATE public.profiles SET is_active = false WHERE id = v_waiter_a_id;
  DELETE FROM auth.users WHERE id = v_waiter_a_id;

  -- ==========================================================================
  -- TEST 11: Administrative restaurant deletion cascades cleanly
  -- ==========================================================================
  DELETE FROM public.restaurants WHERE id = v_rest_b_id;
  SELECT COUNT(*) INTO v_count FROM public.restaurant_members WHERE restaurant_id = v_rest_b_id;
  IF v_count <> 0 THEN RAISE EXCEPTION 'FAIL [T11]: restaurant deletion did not cascade memberships'; END IF;

  RAISE NOTICE 'ALL STAGE 4B SECURITY & RLS TESTS PASSED (T1-T11)';
END;
$$;

ROLLBACK;
