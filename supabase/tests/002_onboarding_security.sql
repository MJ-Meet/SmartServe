-- ============================================================================
-- SmartServe — Migration 002 Functional Database Security Test Suite
-- ============================================================================
-- Runs exclusively against a disposable local PostgreSQL 17 Supabase instance.
-- Covers all 20 security & quota scenarios in Phase 2.2 Section 19:
--   S1.  Legacy 15-arg onboarding RPC bypass denial & anon denial
--   S2.  Unconfirmed, banned, and deactivated account denial
--   S3.  First-time owner onboarding (atomic profile, restaurant, owner role, ledger, idem)
--   S4.  Invalid input rejection at DB boundary (no quota consumed, no orphans)
--   S5.  Duplicate slug denial (no quota consumed, no orphans)
--   S6.  Unauthorized direct mutation of quota/ledger/idempotency/policy tables
--   S7.  Idempotent successful retry (identical & equivalent normalized payload, 0 extra quota)
--   S8.  Conflicting payload with reused request_id -> IDEMPOTENCY_KEY_CONFLICT
--   S9.  Existing owner creating second restaurant + rolling 24h quota enforcement (max 2/24h)
--   S10. Rolling-window boundary: after oldest creation ages > 24h, 3rd creation succeeds
--   S11. Lifetime creation limit (max 3 lifetime) enforced even after leaving/deleting restaurants
--   S12. Replay at quota cap succeeds for committed request; replay after membership revocation
--        denied (ONBOARDING_REPLAY_UNAUTHORIZED); replay after restaurant deletion -> 410 hint
-- ============================================================================

\set ON_ERROR_STOP on

BEGIN;

DO $$
DECLARE
  v_unconf_id     uuid := '20000000-0000-4000-8000-000000000001';
  v_banned_id     uuid := '20000000-0000-4000-8000-000000000002';
  v_deact_id      uuid := '20000000-0000-4000-8000-000000000003';
  v_owner1_id     uuid := '20000000-0000-4000-8000-000000000004';
  v_owner2_id     uuid := '20000000-0000-4000-8000-000000000005';
  v_coowner_id    uuid := '20000000-0000-4000-8000-000000000006';

  v_req1          uuid := '30000000-0000-4000-8000-000000000001';
  v_req2          uuid := '30000000-0000-4000-8000-000000000002';
  v_req3          uuid := '30000000-0000-4000-8000-000000000003';
  v_req4          uuid := '30000000-0000-4000-8000-000000000004';
  v_req_fail      uuid := '30000000-0000-4000-8000-000000000099';
  v_req_o2        uuid := '30000000-0000-4000-8000-000000000010';

  v_res           jsonb;
  v_res_replay    jsonb;
  v_rest1_id      uuid;
  v_rest2_id      uuid;
  v_rest3_id      uuid;
  v_sqlstate      text;
  v_hint          text;
  v_detail        text;
  v_cnt           integer;
  v_blocked       boolean;
BEGIN
  -- Seed local synthetic auth.users fixtures
  INSERT INTO auth.users (
    id, instance_id, aud, role, email, encrypted_password,
    email_confirmed_at, banned_until, raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at
  ) VALUES
    (v_unconf_id,  '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'm2.unconf@local.test',  'x', NULL,  NULL, '{}'::jsonb, '{}'::jsonb, now(), now()),
    (v_banned_id,  '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'm2.banned@local.test',  'x', now(), now() + interval '1 day', '{}'::jsonb, '{}'::jsonb, now(), now()),
    (v_deact_id,   '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'm2.deact@local.test',   'x', now(), NULL, '{}'::jsonb, '{}'::jsonb, now(), now()),
    (v_owner1_id,  '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'm2.owner1@local.test',  'x', now(), NULL, '{}'::jsonb, '{}'::jsonb, now(), now()),
    (v_owner2_id,  '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'm2.owner2@local.test',  'x', now(), NULL, '{}'::jsonb, '{}'::jsonb, now(), now()),
    (v_coowner_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'm2.coowner@local.test', 'x', now(), NULL, '{}'::jsonb, '{}'::jsonb, now(), now());

  INSERT INTO public.profiles (id, full_name, is_active) VALUES
    (v_deact_id,   'Deactivated Owner', false),
    (v_coowner_id, 'Co Owner', true);

  -- --------------------------------------------------------------------------
  -- S1: Legacy 15-arg onboarding RPC bypass denial & anon denial
  -- --------------------------------------------------------------------------
  IF to_regprocedure('public.onboard_restaurant_owner(text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric)') IS NOT NULL THEN
    RAISE EXCEPTION 'FAIL [S1]: Legacy 15-arg onboard_restaurant_owner still exists';
  END IF;

  SET LOCAL ROLE anon;
  v_blocked := false;
  BEGIN
    PERFORM public.onboard_restaurant_owner(v_req1, 'Anon', 'Anon Cafe', 'anon-m2-cafe');
  EXCEPTION WHEN insufficient_privilege THEN
    v_blocked := true;
  END;
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'FAIL [S1]: anon EXECUTE on 16-arg onboard_restaurant_owner was not denied';
  END IF;
  RESET ROLE;

  -- Legacy positional call without uuid request_id fails
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', v_owner1_id::text, true);
  v_blocked := false;
  BEGIN
    EXECUTE 'SELECT public.onboard_restaurant_owner($1, $2, $3)'
      USING 'Owner One', 'Bypass Cafe', 'bypass-cafe';
  EXCEPTION WHEN undefined_function THEN
    v_blocked := true;
  END;
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'FAIL [S1]: Legacy 3/15-arg call succeeded unexpectedly';
  END IF;
  RESET ROLE;

  -- --------------------------------------------------------------------------
  -- S2: Unconfirmed, banned, and deactivated account denial
  -- --------------------------------------------------------------------------
  SET LOCAL ROLE authenticated;

  -- Unconfirmed
  PERFORM set_config('request.jwt.claim.sub', v_unconf_id::text, true);
  v_hint := NULL;
  BEGIN
    PERFORM public.onboard_restaurant_owner(v_req1, 'Una', 'Una Cafe', 'una-m2-cafe');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_hint = PG_EXCEPTION_HINT;
  END;
  IF v_sqlstate <> '42501' OR v_hint <> 'UNCONFIRMED_EMAIL' THEN
    RAISE EXCEPTION 'FAIL [S2]: Unconfirmed expected 42501/UNCONFIRMED_EMAIL, got %/%', v_sqlstate, v_hint;
  END IF;

  -- Banned
  PERFORM set_config('request.jwt.claim.sub', v_banned_id::text, true);
  v_hint := NULL;
  BEGIN
    PERFORM public.onboard_restaurant_owner(v_req1, 'Ben', 'Ben Cafe', 'ben-m2-cafe');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_hint = PG_EXCEPTION_HINT;
  END;
  IF v_sqlstate <> '42501' OR v_hint <> 'ACCOUNT_SUSPENDED' THEN
    RAISE EXCEPTION 'FAIL [S2]: Banned expected 42501/ACCOUNT_SUSPENDED, got %/%', v_sqlstate, v_hint;
  END IF;

  -- Deactivated profile
  PERFORM set_config('request.jwt.claim.sub', v_deact_id::text, true);
  v_hint := NULL;
  BEGIN
    PERFORM public.onboard_restaurant_owner(v_req1, 'Dora', 'Dora Cafe', 'dora-m2-cafe');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_hint = PG_EXCEPTION_HINT;
  END;
  IF v_sqlstate <> '42501' OR v_hint <> 'PROFILE_DEACTIVATED' THEN
    RAISE EXCEPTION 'FAIL [S2]: Deactivated expected 42501/PROFILE_DEACTIVATED, got %/%', v_sqlstate, v_hint;
  END IF;
  RESET ROLE;

  -- --------------------------------------------------------------------------
  -- S3: First-time owner onboarding (atomic profile, restaurant, owner role, ledger)
  -- --------------------------------------------------------------------------
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', v_owner1_id::text, true);

  v_res := public.onboard_restaurant_owner(
    p_request_id          => v_req1,
    p_full_name           => '  Aarav Mehta  ',
    p_restaurant_name     => 'Saffron Hearth',
    p_slug                => '  Saffron   Hearth  ',
    p_phone               => '+91 98765 43210',
    p_description         => 'Modern Indian hospitality',
    p_contact_email       => 'HELLO@SAFFRON.IN',
    p_contact_phone       => '+91 22 4000 1234',
    p_address_line1       => '14 Bandra West',
    p_address_city        => 'Mumbai',
    p_address_state       => 'Maharashtra',
    p_address_postal_code => '400050',
    p_address_country     => 'India',
    p_currency            => 'inr',
    p_timezone            => 'Asia/Kolkata',
    p_tax_rate_percent    => 5
  );
  v_rest1_id := (v_res->'restaurant'->>'id')::uuid;
  IF v_rest1_id IS NULL
     OR v_res->'restaurant'->>'slug' <> 'saffron-hearth'
     OR v_res->'membership'->>'role' <> 'owner'
     OR (v_res->>'idempotentReplay')::boolean <> false
     OR (v_res->'quota'->>'lifetimeUsed')::integer <> 1 THEN
    RAISE EXCEPTION 'FAIL [S3]: Unexpected first onboarding payload: %', v_res;
  END IF;
  RESET ROLE;

  -- --------------------------------------------------------------------------
  -- S4: Invalid input rejection at DB boundary (zero quota consumed, zero orphans)
  -- --------------------------------------------------------------------------
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', v_owner1_id::text, true);

  -- Invalid timezone
  v_sqlstate := NULL;
  BEGIN
    PERFORM public.onboard_restaurant_owner(
      v_req_fail, 'Aarav Mehta', 'Bad TZ Venue', 'bad-tz-venue',
      p_timezone => 'Mars/Olympus'
    );
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_hint = PG_EXCEPTION_HINT;
  END;
  IF v_sqlstate <> '22023' OR v_hint <> 'INVALID_INPUT' THEN
    RAISE EXCEPTION 'FAIL [S4]: Invalid timezone expected 22023/INVALID_INPUT, got %/%', v_sqlstate, v_hint;
  END IF;

  -- Unsupported 3-letter currency code (format valid, not in supported allow-list)
  v_sqlstate := NULL; v_hint := NULL;
  BEGIN
    PERFORM public.onboard_restaurant_owner(
      v_req_fail, 'Aarav Mehta', 'Bad Currency Venue', 'bad-currency-venue',
      p_currency => 'ZZZ'
    );
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_hint = PG_EXCEPTION_HINT;
  END;
  IF v_sqlstate <> '22023' OR v_hint <> 'INVALID_INPUT' THEN
    RAISE EXCEPTION 'FAIL [S4]: Unsupported currency expected 22023/INVALID_INPUT, got %/%', v_sqlstate, v_hint;
  END IF;

  -- Direct UPDATE of public.restaurants to unsupported currency is blocked by CHECK constraint
  -- (Executed as postgres so this check remains valid after Migration 004 revokes direct authenticated UPDATE)
  RESET ROLE;
  v_sqlstate := NULL;
  BEGIN
    UPDATE public.restaurants SET currency = 'ZZZ' WHERE id = v_rest1_id;
  EXCEPTION WHEN check_violation THEN
    v_sqlstate := '23514';
  END;
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', v_owner1_id::text, true);
  IF v_sqlstate <> '23514' THEN
    RAISE EXCEPTION 'FAIL [S4]: Direct restaurants.currency UPDATE to ZZZ was not rejected by chk_restaurants_supported_currency';
  END IF;

  -- Short slug (<3 chars)
  v_sqlstate := NULL;
  BEGIN
    PERFORM public.onboard_restaurant_owner(v_req_fail, 'Aarav Mehta', 'Short Slug', 'ab');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_hint = PG_EXCEPTION_HINT;
  END;
  IF v_sqlstate <> '22023' THEN
    RAISE EXCEPTION 'FAIL [S4]: Short slug expected 22023, got %', v_sqlstate;
  END IF;

  -- NULL request_id
  v_sqlstate := NULL;
  BEGIN
    PERFORM public.onboard_restaurant_owner(NULL, 'Aarav Mehta', 'No Req', 'no-req-id');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_hint = PG_EXCEPTION_HINT;
  END;
  IF v_sqlstate <> '22023' OR v_hint <> 'INVALID_REQUEST_ID' THEN
    RAISE EXCEPTION 'FAIL [S4]: NULL request_id expected 22023/INVALID_REQUEST_ID, got %/%', v_sqlstate, v_hint;
  END IF;
  RESET ROLE;

  SELECT lifetime_creations_count INTO v_cnt
  FROM public.account_onboarding_quotas WHERE user_id = v_owner1_id;
  IF v_cnt <> 1 THEN
    RAISE EXCEPTION 'FAIL [S4]: Failed validations consumed quota (count=%)', v_cnt;
  END IF;

  -- --------------------------------------------------------------------------
  -- S5: Duplicate slug denial (no quota consumed, no orphaned profile for owner2)
  -- --------------------------------------------------------------------------
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', v_owner2_id::text, true);
  v_sqlstate := NULL; v_hint := NULL;
  BEGIN
    PERFORM public.onboard_restaurant_owner(v_req_o2, 'Bob Owner', 'Saffron Copy', 'saffron-hearth');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_hint = PG_EXCEPTION_HINT;
  END;
  IF v_sqlstate <> '23505' OR v_hint <> 'DUPLICATE_SLUG' THEN
    RAISE EXCEPTION 'FAIL [S5]: Duplicate slug expected 23505/DUPLICATE_SLUG, got %/%', v_sqlstate, v_hint;
  END IF;
  RESET ROLE;

  SELECT COUNT(*) INTO v_cnt FROM public.profiles WHERE id = v_owner2_id;
  IF v_cnt <> 0 THEN
    RAISE EXCEPTION 'FAIL [S5]: Duplicate slug left orphaned profile for owner2';
  END IF;
  SELECT COUNT(*) INTO v_cnt FROM public.restaurant_creation_ledger WHERE user_id = v_owner2_id;
  IF v_cnt <> 0 THEN
    RAISE EXCEPTION 'FAIL [S5]: Duplicate slug consumed creation ledger row for owner2';
  END IF;

  -- --------------------------------------------------------------------------
  -- S6: Unauthorized direct access/mutation of internal quota/ledger/idem tables
  -- --------------------------------------------------------------------------
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', v_owner1_id::text, true);

  FOR v_hint IN SELECT unnest(ARRAY[
    'SELECT * FROM public.onboarding_policy_settings',
    'SELECT * FROM public.account_onboarding_quotas',
    'SELECT * FROM public.restaurant_creation_ledger',
    'SELECT * FROM public.onboarding_idempotency_keys',
    'UPDATE public.account_onboarding_quotas SET lifetime_creations_count = 0',
    'DELETE FROM public.restaurant_creation_ledger',
    'DELETE FROM public.onboarding_idempotency_keys'
  ]) LOOP
    v_blocked := false;
    BEGIN
      EXECUTE v_hint;
    EXCEPTION WHEN insufficient_privilege THEN
      v_blocked := true;
    END;
    IF NOT v_blocked THEN
      RAISE EXCEPTION 'FAIL [S6]: Authenticated caller was NOT blocked on: %', v_hint;
    END IF;
  END LOOP;
  RESET ROLE;

  -- --------------------------------------------------------------------------
  -- S7: Idempotent successful retry (equivalent normalized payload -> same result, 0 extra quota)
  -- --------------------------------------------------------------------------
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', v_owner1_id::text, true);

  v_res_replay := public.onboard_restaurant_owner(
    p_request_id          => v_req1,
    p_full_name           => 'Aarav Mehta',
    p_restaurant_name     => 'Saffron Hearth',
    p_slug                => 'saffron-hearth',
    p_phone               => '+91 98765 43210',
    p_description         => 'Modern Indian hospitality',
    p_contact_email       => 'hello@saffron.in',
    p_contact_phone       => '+91 22 4000 1234',
    p_address_line1       => '14 Bandra West',
    p_address_city        => 'Mumbai',
    p_address_state       => 'Maharashtra',
    p_address_postal_code => '400050',
    p_address_country     => 'India',
    p_currency            => 'INR',
    p_timezone            => 'Asia/Kolkata',
    p_tax_rate_percent    => 5.00
  );
  IF (v_res_replay->'restaurant'->>'id')::uuid <> v_rest1_id
     OR (v_res_replay->>'idempotentReplay')::boolean <> true
     OR (v_res_replay->'quota'->>'lifetimeUsed')::integer <> 1 THEN
    RAISE EXCEPTION 'FAIL [S7]: Idempotent replay returned unexpected payload: %', v_res_replay;
  END IF;

  -- --------------------------------------------------------------------------
  -- S8: Reusing request_id with conflicting payload -> IDEMPOTENCY_KEY_CONFLICT
  -- --------------------------------------------------------------------------
  v_sqlstate := NULL; v_hint := NULL;
  BEGIN
    PERFORM public.onboard_restaurant_owner(
      p_request_id      => v_req1,
      p_full_name       => 'Aarav Mehta',
      p_restaurant_name => 'Different Venue Name',
      p_slug            => 'different-venue'
    );
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_hint = PG_EXCEPTION_HINT;
  END;
  IF v_sqlstate <> 'P0001' OR v_hint <> 'IDEMPOTENCY_KEY_CONFLICT' THEN
    RAISE EXCEPTION 'FAIL [S8]: Expected P0001/IDEMPOTENCY_KEY_CONFLICT, got %/%', v_sqlstate, v_hint;
  END IF;

  -- --------------------------------------------------------------------------
  -- S9: Second creation succeeds; 3rd creation within 24h blocked by rolling quota (max 2/24h)
  -- --------------------------------------------------------------------------
  v_res := public.onboard_restaurant_owner(v_req2, 'Aarav Mehta', 'Copper Tandoor', 'copper-tandoor');
  v_rest2_id := (v_res->'restaurant'->>'id')::uuid;
  IF (v_res->'quota'->>'rollingUsed')::integer <> 2 THEN
    RAISE EXCEPTION 'FAIL [S9]: Expected rollingUsed=2, got %', v_res->'quota';
  END IF;

  v_sqlstate := NULL; v_hint := NULL; v_detail := NULL;
  BEGIN
    PERFORM public.onboard_restaurant_owner(v_req3, 'Aarav Mehta', 'Third In Window', 'third-in-window');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_hint = PG_EXCEPTION_HINT, v_detail = PG_EXCEPTION_DETAIL;
  END;
  IF v_sqlstate <> 'P0001' OR v_hint <> 'ROLLING_CREATION_QUOTA_EXCEEDED' OR v_detail NOT LIKE '%retry_after_seconds=%' THEN
    RAISE EXCEPTION 'FAIL [S9]: Expected P0001/ROLLING_CREATION_QUOTA_EXCEEDED with retry_after_seconds, got %/%/%',
      v_sqlstate, v_hint, v_detail;
  END IF;
  RESET ROLE;

  -- --------------------------------------------------------------------------
  -- S10: Rolling-window boundary (age oldest ledger entry > 24h -> 3rd creation succeeds)
  -- --------------------------------------------------------------------------
  UPDATE public.restaurant_creation_ledger
  SET created_at = now() - interval '25 hours'
  WHERE user_id = v_owner1_id AND request_id = v_req1;

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', v_owner1_id::text, true);

  v_res := public.onboard_restaurant_owner(v_req3, 'Aarav Mehta', 'Third After Window', 'third-after-window');
  v_rest3_id := (v_res->'restaurant'->>'id')::uuid;
  IF (v_res->'quota'->>'lifetimeUsed')::integer <> 3 THEN
    RAISE EXCEPTION 'FAIL [S10]: Expected lifetimeUsed=3, got %', v_res->'quota';
  END IF;

  -- Replay of v_req3 at lifetime cap (3/3) MUST still succeed (lost response recovery!)
  v_res_replay := public.onboard_restaurant_owner(v_req3, 'Aarav Mehta', 'Third After Window', 'third-after-window');
  IF (v_res_replay->'restaurant'->>'id')::uuid <> v_rest3_id
     OR (v_res_replay->>'idempotentReplay')::boolean <> true THEN
    RAISE EXCEPTION 'FAIL [S10]: Replay at lifetime cap failed: %', v_res_replay;
  END IF;
  RESET ROLE;

  -- --------------------------------------------------------------------------
  -- S11: Leaving & deleting restaurants NEVER resets lifetime quota (3/3 remains enforced)
  -- --------------------------------------------------------------------------
  -- Appoint co-owner on rest2 so owner1 can leave rest2 cleanly; delete rest3 via admin cascade
  INSERT INTO public.restaurant_members (restaurant_id, user_id, role, is_active)
  VALUES (v_rest2_id, v_coowner_id, 'owner', true);

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', v_owner1_id::text, true);
  PERFORM public.leave_restaurant(v_rest2_id);
  RESET ROLE;

  DELETE FROM public.restaurants WHERE id = v_rest3_id;

  -- Even after aging ALL ledger rows > 25h, leaving rest2, and deleting rest3, 4th creation MUST fail!
  UPDATE public.restaurant_creation_ledger
  SET created_at = now() - interval '30 hours'
  WHERE user_id = v_owner1_id;

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', v_owner1_id::text, true);
  v_sqlstate := NULL; v_hint := NULL;
  BEGIN
    PERFORM public.onboard_restaurant_owner(v_req4, 'Aarav Mehta', 'Fourth Over Cap', 'fourth-over-cap');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_hint = PG_EXCEPTION_HINT;
  END;
  IF v_sqlstate <> 'P0001' OR v_hint <> 'LIFETIME_CREATION_QUOTA_EXCEEDED' THEN
    RAISE EXCEPTION 'FAIL [S11]: Expected LIFETIME_CREATION_QUOTA_EXCEEDED after leave/delete, got %/%', v_sqlstate, v_hint;
  END IF;

  -- --------------------------------------------------------------------------
  -- S12: Replay after membership revocation (rest2) & replay after deletion (rest3)
  -- --------------------------------------------------------------------------
  -- Replay of v_req2 after owner1 left rest2 -> 42501 / ONBOARDING_REPLAY_UNAUTHORIZED
  v_sqlstate := NULL; v_hint := NULL;
  BEGIN
    PERFORM public.onboard_restaurant_owner(v_req2, 'Aarav Mehta', 'Copper Tandoor', 'copper-tandoor');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_hint = PG_EXCEPTION_HINT;
  END;
  IF v_sqlstate <> '42501' OR v_hint <> 'ONBOARDING_REPLAY_UNAUTHORIZED' THEN
    RAISE EXCEPTION 'FAIL [S12]: Replay after revocation expected 42501/ONBOARDING_REPLAY_UNAUTHORIZED, got %/%',
      v_sqlstate, v_hint;
  END IF;

  -- Replay of v_req3 after rest3 was deleted -> P0001 / ONBOARDING_RESTAURANT_DELETED
  v_sqlstate := NULL; v_hint := NULL;
  BEGIN
    PERFORM public.onboard_restaurant_owner(v_req3, 'Aarav Mehta', 'Third After Window', 'third-after-window');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_hint = PG_EXCEPTION_HINT;
  END;
  IF v_sqlstate <> 'P0001' OR v_hint <> 'ONBOARDING_RESTAURANT_DELETED' THEN
    RAISE EXCEPTION 'FAIL [S12]: Replay after deletion expected P0001/ONBOARDING_RESTAURANT_DELETED, got %/%',
      v_sqlstate, v_hint;
  END IF;

  -- --------------------------------------------------------------------------
  -- S13: Read-only get_onboarding_request_status(uuid) isolation & authorization
  -- --------------------------------------------------------------------------
  -- Own active restaurant (v_req1) -> committed
  v_res := public.get_onboarding_request_status(v_req1);
  IF v_res->>'status' <> 'committed' OR (v_res->'restaurant'->>'id')::uuid <> v_rest1_id THEN
    RAISE EXCEPTION 'FAIL [S13]: Expected committed for own active restaurant, got %', v_res;
  END IF;

  -- Own revoked membership (v_req2) -> unauthorized (ZERO restaurant details disclosed)
  v_res := public.get_onboarding_request_status(v_req2);
  IF v_res->>'status' <> 'unauthorized' OR (v_res ? 'restaurant') THEN
    RAISE EXCEPTION 'FAIL [S13]: Expected unauthorized with no restaurant data, got %', v_res;
  END IF;

  -- Own deleted restaurant (v_req3) -> deleted
  v_res := public.get_onboarding_request_status(v_req3);
  IF v_res->>'status' <> 'deleted' OR (v_res ? 'restaurant') THEN
    RAISE EXCEPTION 'FAIL [S13]: Expected deleted with no restaurant data, got %', v_res;
  END IF;

  -- Cross-account isolation: owner2 querying owner1's v_req1 -> not_found (zero disclosure!)
  PERFORM set_config('request.jwt.claim.sub', v_owner2_id::text, true);
  v_res := public.get_onboarding_request_status(v_req1);
  IF v_res->>'status' <> 'not_found' OR (v_res ? 'restaurant') THEN
    RAISE EXCEPTION 'FAIL [S13]: Cross-account status lookup leaked data: %', v_res;
  END IF;

  -- Anon denied EXECUTE on get_onboarding_request_status
  RESET ROLE;
  SET LOCAL ROLE anon;
  v_blocked := false;
  BEGIN
    PERFORM public.get_onboarding_request_status(v_req1);
  EXCEPTION WHEN insufficient_privilege THEN
    v_blocked := true;
  END;
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'FAIL [S13]: anon EXECUTE on get_onboarding_request_status was not denied';
  END IF;

  RESET ROLE;

  RAISE NOTICE 'PASS [S1-S13]: All Migration 002 functional database security, currency, quota, idempotency, and status RPC tests passed.';
END;
$$;

ROLLBACK;
