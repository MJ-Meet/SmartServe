-- ============================================================================
-- SmartServe — Migration 005 Transactional Menu & Storage Security Tests
-- ============================================================================
BEGIN;

DO $$
DECLARE
  v_owner_a uuid := gen_random_uuid();
  v_mgr_a uuid := gen_random_uuid();
  v_kit_a uuid := gen_random_uuid();
  v_owner_b uuid := gen_random_uuid();
  v_rest_a uuid;
  v_rest_b uuid;
  v_cat_a uuid;
  v_cat_b uuid;
  v_item_a uuid;
  v_ver integer;
  v_jpy_rest uuid;
  v_cat_jpy uuid;
  v_err_hint text;
  v_sqlstate text;
BEGIN
  -- Seed synthetic Auth users
  INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  VALUES
    (v_owner_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'm005-own-a@local.test', 'x', now(), '{"provider":"email","providers":["email"]}', '{"full_name":"Owner A"}', now(), now()),
    (v_mgr_a,   '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'm005-mgr-a@local.test', 'x', now(), '{"provider":"email","providers":["email"]}', '{"full_name":"Manager A"}', now(), now()),
    (v_kit_a,   '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'm005-kit-a@local.test', 'x', now(), '{"provider":"email","providers":["email"]}', '{"full_name":"Kitchen A"}', now(), now()),
    (v_owner_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'm005-own-b@local.test', 'x', now(), '{"provider":"email","providers":["email"]}', '{"full_name":"Owner B"}', now(), now());

  -- Onboard Owner A (INR) & Owner B (INR)
  PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  SET LOCAL ROLE authenticated;

  SELECT (public.onboard_restaurant_owner(
    gen_random_uuid(), 'Owner A', 'Venue A', 'm005-venue-a-' || substr(v_owner_a::text,1,6),
    NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'INR', 'Asia/Kolkata', 5
  ) -> 'restaurant' ->> 'id')::uuid INTO v_rest_a;

  SELECT (public.onboard_restaurant_owner(
    gen_random_uuid(), 'Owner A', 'Venue JPY', 'm005-venue-jpy-' || substr(v_owner_a::text,1,6),
    NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'JPY', 'Asia/Tokyo', 10
  ) -> 'restaurant' ->> 'id')::uuid INTO v_jpy_rest;

  RESET ROLE;

  PERFORM set_config('request.jwt.claim.sub', v_owner_b::text, true);
  SET LOCAL ROLE authenticated;
  SELECT (public.onboard_restaurant_owner(
    gen_random_uuid(), 'Owner B', 'Venue B', 'm005-venue-b-' || substr(v_owner_b::text,1,6),
    NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'INR', 'Asia/Kolkata', 5
  ) -> 'restaurant' ->> 'id')::uuid INTO v_rest_b;
  RESET ROLE;

  -- Add Manager A & Kitchen A to Venue A
  INSERT INTO public.profiles (id, full_name) VALUES (v_mgr_a, 'Manager A'), (v_kit_a, 'Kitchen A');
  INSERT INTO public.restaurant_members (restaurant_id, user_id, role)
  VALUES (v_rest_a, v_mgr_a, 'manager'), (v_rest_a, v_kit_a, 'kitchen');

  -- 1. Owner A creates category & dish
  PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true);
  SET LOCAL ROLE authenticated;
  SELECT (public.create_menu_category(v_rest_a, 'Starters', 'Small plates', true) ->> 'id')::uuid INTO v_cat_a;
  SELECT (public.create_menu_item(
    v_rest_a, v_cat_a, 'Herb Burrata', 'Fresh burrata', 450, 'veg', ARRAY['dairy'], 10, NULL, 'available', true,
    '[{"label":"Half","price":300},{"label":"Full","price":450}]'::jsonb,
    '[{"name":"Add-ons","isRequired":false,"minSelections":0,"maxSelections":2,"options":[{"name":"Truffle Oil","additionalPrice":90,"isAvailable":true}]}]'::jsonb
  ) ->> 'id')::uuid INTO v_item_a;

  -- 2. Currency change after menu creation MUST fail with CURRENCY_CHANGE_RESTRICTED
  BEGIN
    PERFORM public.update_restaurant_settings(
      v_rest_a, 1, 'Venue A', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
      'USD', 'Asia/Kolkata', 5
    );
    RAISE EXCEPTION 'Expected CURRENCY_CHANGE_RESTRICTED';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    IF v_err_hint <> 'CURRENCY_CHANGE_RESTRICTED' THEN
      RAISE EXCEPTION 'Unexpected hint on currency change: % (%)', v_err_hint, SQLERRM;
    END IF;
  END;

  -- 3. JPY fractional price MUST fail with INVALID_CURRENCY_PRECISION
  SELECT (public.create_menu_category(v_jpy_rest, 'Ramen', NULL, true) ->> 'id')::uuid INTO v_cat_jpy;
  BEGIN
    PERFORM public.create_menu_item(v_jpy_rest, v_cat_jpy, 'Shoyu Ramen', NULL, 950.50);
    RAISE EXCEPTION 'Expected INVALID_CURRENCY_PRECISION';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    IF v_err_hint <> 'INVALID_CURRENCY_PRECISION' THEN
      RAISE EXCEPTION 'Unexpected hint on JPY precision: %', v_err_hint;
    END IF;
  END;

  -- 4. Archiving populated category MUST fail with CATEGORY_CONTAINS_ACTIVE_ITEMS
  BEGIN
    PERFORM public.archive_menu_category(v_rest_a, v_cat_a, 1);
    RAISE EXCEPTION 'Expected CATEGORY_CONTAINS_ACTIVE_ITEMS';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    IF v_err_hint <> 'CATEGORY_CONTAINS_ACTIVE_ITEMS' THEN
      RAISE EXCEPTION 'Unexpected hint on populated category archive: %', v_err_hint;
    END IF;
  END;

  -- 5. Direct INSERT/UPDATE on menu_items MUST fail with 42501
  BEGIN
    UPDATE public.menu_items SET base_price = 1 WHERE id = v_item_a;
    RAISE EXCEPTION 'Expected 42501 on direct UPDATE';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE;
    IF v_sqlstate <> '42501' THEN
      RAISE EXCEPTION 'Expected 42501, got %', v_sqlstate;
    END IF;
  END;
  RESET ROLE;

  -- 6. Manager A can toggle availability
  PERFORM set_config('request.jwt.claim.sub', v_mgr_a::text, true);
  SET LOCAL ROLE authenticated;
  PERFORM public.set_menu_item_availability(v_rest_a, v_item_a, 1, 'unavailable');
  RESET ROLE;

  -- 7. Kitchen A is denied all menu mutations
  PERFORM set_config('request.jwt.claim.sub', v_kit_a::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.create_menu_category(v_rest_a, 'Kitchen Hack', NULL, true);
    RAISE EXCEPTION 'Expected INSUFFICIENT_ROLE for kitchen';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    IF v_err_hint <> 'INSUFFICIENT_ROLE' THEN
      RAISE EXCEPTION 'Unexpected kitchen hint: %', v_err_hint;
    END IF;
  END;
  RESET ROLE;

  -- 8. Owner B cross-tenant category association MUST fail
  PERFORM set_config('request.jwt.claim.sub', v_owner_b::text, true);
  SET LOCAL ROLE authenticated;
  SELECT (public.create_menu_category(v_rest_b, 'Venue B Mains', NULL, true) ->> 'id')::uuid INTO v_cat_b;
  BEGIN
    PERFORM public.create_menu_item(v_rest_b, v_cat_a, 'Cross Tenant Dish', NULL, 100);
    RAISE EXCEPTION 'Expected cross-tenant category rejection';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    IF v_err_hint <> 'MENU_CATEGORY_NOT_FOUND' THEN
      RAISE EXCEPTION 'Unexpected cross-tenant hint: %', v_err_hint;
    END IF;
  END;
  RESET ROLE;

  -- 9. Version conflict on stale item version MUST fail with MENU_VERSION_CONFLICT
  PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.set_menu_item_availability(v_rest_a, v_item_a, 1, 'available');
    RAISE EXCEPTION 'Expected MENU_VERSION_CONFLICT';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
    IF v_err_hint <> 'MENU_VERSION_CONFLICT' THEN
      RAISE EXCEPTION 'Unexpected version conflict hint: %', v_err_hint;
    END IF;
  END;
  RESET ROLE;

  -- 10. Direct authenticated clients are denied EXECUTE on service_role-only media RPCs
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true);
  BEGIN
    PERFORM public.reserve_menu_item_media_upload(v_rest_a, v_item_a, v_owner_a, 1024, 100, 100, repeat('a', 64));
    RAISE EXCEPTION 'Authenticated reserve_menu_item_media_upload must be denied';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  BEGIN
    PERFORM public.commit_menu_item_media_attachment(v_rest_a, v_item_a, gen_random_uuid(), v_owner_a, 1, repeat('a', 64));
    RAISE EXCEPTION 'Authenticated commit_menu_item_media_attachment must be denied';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  BEGIN
    PERFORM public.detach_menu_item_media(v_rest_a, v_item_a, v_owner_a, 1);
    RAISE EXCEPTION 'Authenticated detach_menu_item_media must be denied';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  BEGIN
    PERFORM public.mark_menu_item_media_cleanup_state(v_rest_a, gen_random_uuid(), 'deleted', NULL);
    RAISE EXCEPTION 'Authenticated mark_menu_item_media_cleanup_state must be denied';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  -- 11. Exact PostgreSQL aggregate menu summary & Storage select restriction on unattached media
  IF (public.get_restaurant_menu_summary(v_rest_a) -> 'summary' ->> 'activeItemsCount')::integer <> 1 THEN
    RAISE EXCEPTION 'Expected activeItemsCount = 1 in get_restaurant_menu_summary';
  END IF;
  RESET ROLE;

  -- Verify can_access_menu_storage_object blocks non-attached states even for owner
  DECLARE
    v_test_media uuid;
    v_test_path text;
  BEGIN
    v_test_media := (
      public.reserve_menu_item_media_upload(v_rest_a, v_item_a, v_owner_a, 1024, 100, 100, repeat('b', 64))
    ) ->> 'mediaId';
    v_test_path := v_rest_a::text || '/' || v_item_a::text || '/' || v_test_media::text || '.webp';
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true);
    IF public.can_access_menu_storage_object('menu-images', v_test_path, 'select') THEN
      RAISE EXCEPTION 'Reserved unattached object must not be selectable by authenticated';
    END IF;
    IF public.can_access_menu_storage_object('menu-images', v_test_path, 'insert') THEN
      RAISE EXCEPTION 'Insert mode must return false for authenticated';
    END IF;
    RESET ROLE;

    -- 12. Verify commit_menu_item_media_attachment rejects mismatched p_verified_sha256
    INSERT INTO storage.objects (bucket_id, name, metadata)
    VALUES ('menu-images', v_test_path, '{"size":1024,"mimetype":"image/webp"}'::jsonb);

    BEGIN
      PERFORM public.commit_menu_item_media_attachment(v_rest_a, v_item_a, v_test_media, v_owner_a, 2, repeat('9', 64));
      RAISE EXCEPTION 'Mismatched verified sha256 must fail commit_menu_item_media_attachment';
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
      IF v_err_hint <> 'STORAGE_OBJECT_MISMATCH' THEN
        RAISE EXCEPTION 'Unexpected sha256 mismatch hint: %', v_err_hint;
      END IF;
    END;
  END;

  RAISE NOTICE 'ALL M005 SECURITY SQL ASSERTIONS PASSED';
END;
$$;

ROLLBACK;
