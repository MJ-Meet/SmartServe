-- ============================================================================
-- SmartServe — Migration 005 Transactional Menu & Storage Security Tests
-- ============================================================================
BEGIN;

DO $$
DECLARE
  v_owner_a uuid := gen_random_uuid();
  v_mgr_a uuid := gen_random_uuid();
  v_kit_a uuid := gen_random_uuid();
  v_wtr_a uuid := gen_random_uuid();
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
    (v_wtr_a,   '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'm005-wtr-a@local.test', 'x', now(), '{"provider":"email","providers":["email"]}', '{"full_name":"Waiter A"}', now(), now()),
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

  -- Add Manager A, Kitchen A & Waiter A to Venue A
  INSERT INTO public.profiles (id, full_name)
  VALUES (v_mgr_a, 'Manager A'), (v_kit_a, 'Kitchen A'), (v_wtr_a, 'Waiter A');
  INSERT INTO public.restaurant_members (restaurant_id, user_id, role)
  VALUES (v_rest_a, v_mgr_a, 'manager'), (v_rest_a, v_kit_a, 'kitchen'), (v_rest_a, v_wtr_a, 'waiter');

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

  -- ==========================================================================
  -- 13. DB-01 Regression Suite: Visibility Preservation & Parent-Child Restore
  -- ==========================================================================
  DECLARE
    v_cat_vis uuid;
    v_cat_hid uuid;
    v_cat_parent uuid;
    v_cat_unrel uuid;
    v_dish_vis uuid;
    v_dish_hid uuid;
    v_dish_unavail uuid;
    v_dish_child uuid;
    v_dish_unrel uuid;
    v_unrel_cat_snap text;
    v_unrel_dish_snap text;
    v_vis boolean;
    v_arch boolean;
    v_avail text;
  BEGIN
    PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true);
    SET LOCAL ROLE authenticated;

    -- Unrelated baseline category & dish that must never be mutated
    v_cat_unrel := (public.create_menu_category(v_rest_a, 'Unrelated Section', NULL, true) ->> 'id')::uuid;
    v_dish_unrel := (public.create_menu_item(v_rest_a, v_cat_unrel, 'Unrelated Dish', NULL, 199, 'veg', '{}'::text[], NULL, NULL, 'available', false) ->> 'id')::uuid;

    -- 13a. Archive and restore a visible category -> is_visible restored to true
    v_cat_vis := (public.create_menu_category(v_rest_a, 'Visible Archive Cat', NULL, true) ->> 'id')::uuid;
    PERFORM public.archive_menu_category(v_rest_a, v_cat_vis, 1);
    SELECT is_archived, is_visible INTO v_arch, v_vis FROM public.menu_categories WHERE id = v_cat_vis;
    ASSERT v_arch = true AND v_vis = false, 'DB-01: Archived category must be hidden while archived';

    PERFORM public.restore_menu_category(v_rest_a, v_cat_vis, 2);
    SELECT is_archived, is_visible INTO v_arch, v_vis FROM public.menu_categories WHERE id = v_cat_vis;
    ASSERT v_arch = false AND v_vis = true, 'DB-01: Restored visible category must recover is_visible = true';

    -- 13b. Archive and restore an intentionally hidden category -> remains is_visible = false
    v_cat_hid := (public.create_menu_category(v_rest_a, 'Hidden Archive Cat', NULL, false) ->> 'id')::uuid;
    PERFORM public.archive_menu_category(v_rest_a, v_cat_hid, 1);
    PERFORM public.restore_menu_category(v_rest_a, v_cat_hid, 2);
    SELECT is_archived, is_visible INTO v_arch, v_vis FROM public.menu_categories WHERE id = v_cat_hid;
    ASSERT v_arch = false AND v_vis = false, 'DB-01: Intentionally hidden category must stay hidden on restore';

    -- 13c. Archive and restore visible dish, intentionally hidden dish, and unavailable dish
    v_dish_vis := (public.create_menu_item(v_rest_a, v_cat_vis, 'Visible Dish', NULL, 250, 'veg', '{}'::text[], NULL, NULL, 'available', true) ->> 'id')::uuid;
    v_dish_hid := (public.create_menu_item(v_rest_a, v_cat_vis, 'Hidden Dish', NULL, 260, 'veg', '{}'::text[], NULL, NULL, 'available', false) ->> 'id')::uuid;
    v_dish_unavail := (public.create_menu_item(v_rest_a, v_cat_vis, 'Sold Out Dish', NULL, 270, 'veg', '{}'::text[], NULL, NULL, 'unavailable', true) ->> 'id')::uuid;

    PERFORM public.archive_menu_item(v_rest_a, v_dish_vis, 1);
    SELECT is_archived, is_visible INTO v_arch, v_vis FROM public.menu_items WHERE id = v_dish_vis;
    ASSERT v_arch = true AND v_vis = false, 'DB-01: Archived dish must be hidden while archived';

    PERFORM public.restore_menu_item(v_rest_a, v_dish_vis, 2);
    SELECT is_archived, is_visible, availability_status INTO v_arch, v_vis, v_avail FROM public.menu_items WHERE id = v_dish_vis;
    ASSERT v_arch = false AND v_vis = true AND v_avail = 'available', 'DB-01: Restored visible dish must recover is_visible = true';

    -- Bulk archive both hidden dish and unavailable visible dish, then restore each
    PERFORM public.bulk_update_menu_items(v_rest_a, ARRAY[v_dish_hid, v_dish_unavail], 'archive', NULL);

    PERFORM public.restore_menu_item(v_rest_a, v_dish_hid, 2);
    SELECT is_archived, is_visible, availability_status INTO v_arch, v_vis, v_avail FROM public.menu_items WHERE id = v_dish_hid;
    ASSERT v_arch = false AND v_vis = false AND v_avail = 'available', 'DB-01: Intentionally hidden dish must stay hidden after bulk-archive & restore';

    PERFORM public.restore_menu_item(v_rest_a, v_dish_unavail, 2);
    SELECT is_archived, is_visible, availability_status INTO v_arch, v_vis, v_avail FROM public.menu_items WHERE id = v_dish_unavail;
    ASSERT v_arch = false AND v_vis = true AND v_avail = 'unavailable', 'DB-01: Unavailable dish must remain unavailable on restore';

    -- 13d. Parent-child restoration: category containing archived dish
    v_cat_parent := (public.create_menu_category(v_rest_a, 'Seasonal Specials', NULL, true) ->> 'id')::uuid;
    v_dish_child := (public.create_menu_item(v_rest_a, v_cat_parent, 'Winter Soup', NULL, 180, 'veg', '{}'::text[], NULL, NULL, 'available', true) ->> 'id')::uuid;

    PERFORM public.archive_menu_item(v_rest_a, v_dish_child, 1);
    PERFORM public.archive_menu_category(v_rest_a, v_cat_parent, 1);

    -- Restoring child dish while parent category is archived MUST fail
    BEGIN
      PERFORM public.restore_menu_item(v_rest_a, v_dish_child, 2);
      RAISE EXCEPTION 'DB-01: Restoring dish under archived category must fail';
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
      ASSERT v_err_hint = 'MENU_CATEGORY_ARCHIVED', 'DB-01: Expected MENU_CATEGORY_ARCHIVED, got ' || COALESCE(v_err_hint, '<null>');
    END;

    -- Restoring parent category restores category visibility without silently unarchiving child dish
    PERFORM public.restore_menu_category(v_rest_a, v_cat_parent, 2);
    SELECT is_archived, is_visible INTO v_arch, v_vis FROM public.menu_categories WHERE id = v_cat_parent;
    ASSERT v_arch = false AND v_vis = true, 'DB-01: Parent category must restore cleanly';

    SELECT is_archived, is_visible INTO v_arch, v_vis FROM public.menu_items WHERE id = v_dish_child;
    ASSERT v_arch = true AND v_vis = false, 'DB-01: Child archived dish must remain archived when parent category is restored';

    -- Now child dish can be explicitly restored with its original visibility
    PERFORM public.restore_menu_item(v_rest_a, v_dish_child, 2);
    SELECT is_archived, is_visible INTO v_arch, v_vis FROM public.menu_items WHERE id = v_dish_child;
    ASSERT v_arch = false AND v_vis = true, 'DB-01: Child dish must restore visibility once parent category is active';

    -- 13e. Unrelated category and dish must remain completely untouched
    SELECT is_archived::text || ':' || is_visible::text || ':' || version::text
      INTO v_unrel_cat_snap
      FROM public.menu_categories WHERE id = v_cat_unrel;
    ASSERT v_unrel_cat_snap = 'false:true:1', 'DB-01: Unrelated category was mutated: ' || v_unrel_cat_snap;

    SELECT is_archived::text || ':' || is_visible::text || ':' || availability_status || ':' || version::text
      INTO v_unrel_dish_snap
      FROM public.menu_items WHERE id = v_dish_unrel;
    ASSERT v_unrel_dish_snap = 'false:false:available:1', 'DB-01: Unrelated dish was mutated: ' || v_unrel_dish_snap;

    RESET ROLE;
  END;

  -- ==========================================================================
  -- 14. DB-02 Regression Suite: Cross-Tenant UUID Probing & Uniform Denial
  -- ==========================================================================
  DECLARE
    v_var_a_id uuid;
    v_grp_a_id uuid;
    v_opt_a_id uuid;
    v_item_b uuid;
    v_item_b_ver integer;
    v_random_uuid uuid := gen_random_uuid();
    v_inactive_rest_a uuid;
    v_sqlstate_foreign text;
    v_sqlstate_missing text;
    v_hint_foreign text;
    v_hint_missing text;
    v_sqlstate_inactive text;
    v_hint_inactive text;
    v_rls_leak_count integer;
  BEGIN
    -- Fetch actual Variant, Modifier Group, and Modifier Option UUIDs from Restaurant A
    SELECT id INTO v_var_a_id FROM public.menu_item_variants WHERE restaurant_id = v_rest_a AND item_id = v_item_a ORDER BY sort_order LIMIT 1;
    SELECT id INTO v_grp_a_id FROM public.menu_modifier_groups WHERE restaurant_id = v_rest_a AND item_id = v_item_a ORDER BY sort_order LIMIT 1;
    SELECT id INTO v_opt_a_id FROM public.menu_modifier_options WHERE restaurant_id = v_rest_a AND group_id = v_grp_a_id ORDER BY sort_order LIMIT 1;
    ASSERT v_var_a_id IS NOT NULL AND v_grp_a_id IS NOT NULL AND v_opt_a_id IS NOT NULL, 'DB-02: Expected seeded variant/modifier IDs on v_item_a';

    -- Mark v_jpy_rest (owned by Owner A) inactive to test inactive-restaurant UUID probing by Owner B
    UPDATE public.restaurants SET is_active = false WHERE id = v_jpy_rest;
    v_inactive_rest_a := v_jpy_rest;

    -- 14a. Owner B probing active v_rest_a, inactive v_inactive_rest_a, and nonexistent v_random_uuid
    -- MUST receive identical 42501 / INSUFFICIENT_ROLE across menu & dashboard/settings RPCs
    PERFORM set_config('request.jwt.claim.sub', v_owner_b::text, true);
    SET LOCAL ROLE authenticated;

    BEGIN
      PERFORM public.get_restaurant_menu_summary(v_rest_a);
      RAISE EXCEPTION 'DB-02: Expected denial on active foreign restaurant';
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_sqlstate_foreign = RETURNED_SQLSTATE, v_hint_foreign = PG_EXCEPTION_HINT;
    END;

    BEGIN
      PERFORM public.get_restaurant_menu_summary(v_inactive_rest_a);
      RAISE EXCEPTION 'DB-02: Expected denial on inactive foreign restaurant';
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_sqlstate_inactive = RETURNED_SQLSTATE, v_hint_inactive = PG_EXCEPTION_HINT;
    END;

    BEGIN
      PERFORM public.get_restaurant_menu_summary(v_random_uuid);
      RAISE EXCEPTION 'DB-02: Expected denial on nonexistent restaurant';
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_sqlstate_missing = RETURNED_SQLSTATE, v_hint_missing = PG_EXCEPTION_HINT;
    END;

    ASSERT v_sqlstate_foreign = '42501' AND v_hint_foreign = 'INSUFFICIENT_ROLE', 'DB-02: Unexpected active foreign error';
    ASSERT v_sqlstate_inactive = v_sqlstate_foreign AND v_hint_inactive = v_hint_foreign, 'DB-02: Inactive foreign restaurant leaked distinct error';
    ASSERT v_sqlstate_missing = v_sqlstate_foreign AND v_hint_missing = v_hint_foreign, 'DB-02: Nonexistent restaurant leaked distinct error';

    -- Same uniform check on write RPC (create_menu_category) and settings RPC (update_restaurant_settings)
    BEGIN
      PERFORM public.create_menu_category(v_random_uuid, 'Probe', NULL, true);
      RAISE EXCEPTION 'DB-02: Expected denial';
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_err_hint = PG_EXCEPTION_HINT;
      ASSERT v_sqlstate = '42501' AND v_err_hint = 'INSUFFICIENT_ROLE', 'DB-02: create_menu_category leaked restaurant existence';
    END;

    BEGIN
      PERFORM public.update_restaurant_settings(v_random_uuid, 1, 'Probe', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'INR', 'Asia/Kolkata', 5);
      RAISE EXCEPTION 'DB-02: Expected denial';
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_err_hint = PG_EXCEPTION_HINT;
      ASSERT v_sqlstate = '42501' AND v_err_hint = 'INSUFFICIENT_ROLE', 'DB-02: update_restaurant_settings leaked restaurant existence';
    END;

    -- 14b. Direct RLS SELECT probing by Owner B against Restaurant A entities returns 0 rows
    SELECT
      (SELECT count(*) FROM public.menu_categories WHERE id = v_cat_a) +
      (SELECT count(*) FROM public.menu_items WHERE id = v_item_a) +
      (SELECT count(*) FROM public.menu_item_variants WHERE id = v_var_a_id) +
      (SELECT count(*) FROM public.menu_modifier_groups WHERE id = v_grp_a_id) +
      (SELECT count(*) FROM public.menu_modifier_options WHERE id = v_opt_a_id)
    INTO v_rls_leak_count;
    ASSERT v_rls_leak_count = 0, 'DB-02: Cross-tenant RLS leaked rows to Owner B';

    -- 14c. Cross-tenant item & category UUID probing inside Owner B's own restaurant returns uniform NOT_FOUND
    BEGIN
      PERFORM public.set_menu_item_availability(v_rest_b, v_item_a, 1, 'unavailable');
      RAISE EXCEPTION 'DB-02: Expected MENU_ITEM_NOT_FOUND';
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_sqlstate_foreign = RETURNED_SQLSTATE, v_hint_foreign = PG_EXCEPTION_HINT;
    END;
    BEGIN
      PERFORM public.set_menu_item_availability(v_rest_b, v_random_uuid, 1, 'unavailable');
      RAISE EXCEPTION 'DB-02: Expected MENU_ITEM_NOT_FOUND';
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_sqlstate_missing = RETURNED_SQLSTATE, v_hint_missing = PG_EXCEPTION_HINT;
    END;
    ASSERT v_sqlstate_foreign = 'P0001' AND v_hint_foreign = 'MENU_ITEM_NOT_FOUND'
       AND v_sqlstate_missing = v_sqlstate_foreign AND v_hint_missing = v_hint_foreign,
       'DB-02: Cross-tenant item probe differed from nonexistent item probe';

    -- 14d. Cross-tenant Variant, Modifier Group & Modifier Option PK UUID probing MUST NOT leak 23505
    v_item_b := (public.create_menu_item(v_rest_b, v_cat_b, 'Venue B Dish', NULL, 200) ->> 'id')::uuid;

    -- Variant ID probe: foreign v_var_a_id vs random nonexistent UUID
    BEGIN
      PERFORM public.update_menu_item(
        v_rest_b, v_item_b, 1, v_cat_b, 'Venue B Dish', NULL, 200, 'veg', '{}'::text[], NULL, NULL, 'available', true,
        jsonb_build_array(jsonb_build_object('id', v_var_a_id, 'label', 'Probe', 'price', 200)),
        '[]'::jsonb
      );
      RAISE EXCEPTION 'DB-02: Foreign variant UUID must be rejected';
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_sqlstate_foreign = RETURNED_SQLSTATE, v_hint_foreign = PG_EXCEPTION_HINT;
    END;
    BEGIN
      PERFORM public.update_menu_item(
        v_rest_b, v_item_b, 1, v_cat_b, 'Venue B Dish', NULL, 200, 'veg', '{}'::text[], NULL, NULL, 'available', true,
        jsonb_build_array(jsonb_build_object('id', v_random_uuid, 'label', 'Probe', 'price', 200)),
        '[]'::jsonb
      );
      RAISE EXCEPTION 'DB-02: Unowned random variant UUID must be rejected';
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_sqlstate_missing = RETURNED_SQLSTATE, v_hint_missing = PG_EXCEPTION_HINT;
    END;
    ASSERT v_sqlstate_foreign = '22023' AND v_hint_foreign = 'INVALID_VARIANT_CONFIGURATION'
       AND v_sqlstate_missing = v_sqlstate_foreign AND v_hint_missing = v_hint_foreign,
       'DB-02: Variant UUID probe leaked cross-tenant existence';

    -- Modifier group & option ID probe: foreign v_grp_a_id / v_opt_a_id vs random nonexistent UUID
    BEGIN
      PERFORM public.update_menu_item(
        v_rest_b, v_item_b, 1, v_cat_b, 'Venue B Dish', NULL, 200, 'veg', '{}'::text[], NULL, NULL, 'available', true,
        '[]'::jsonb,
        jsonb_build_array(jsonb_build_object(
          'id', v_grp_a_id, 'name', 'Probe Group', 'isRequired', false, 'minSelections', 0, 'maxSelections', 1,
          'options', jsonb_build_array(jsonb_build_object('name', 'Opt', 'additionalPrice', 0))
        ))
      );
      RAISE EXCEPTION 'DB-02: Foreign modifier group UUID must be rejected';
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_sqlstate_foreign = RETURNED_SQLSTATE, v_hint_foreign = PG_EXCEPTION_HINT;
    END;
    BEGIN
      PERFORM public.update_menu_item(
        v_rest_b, v_item_b, 1, v_cat_b, 'Venue B Dish', NULL, 200, 'veg', '{}'::text[], NULL, NULL, 'available', true,
        '[]'::jsonb,
        jsonb_build_array(jsonb_build_object(
          'name', 'Probe Group', 'isRequired', false, 'minSelections', 0, 'maxSelections', 1,
          'options', jsonb_build_array(jsonb_build_object('id', v_opt_a_id, 'name', 'Opt', 'additionalPrice', 0))
        ))
      );
      RAISE EXCEPTION 'DB-02: Foreign modifier option UUID must be rejected';
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_sqlstate_missing = RETURNED_SQLSTATE, v_hint_missing = PG_EXCEPTION_HINT;
    END;
    ASSERT v_sqlstate_foreign = '22023' AND v_hint_foreign = 'INVALID_MODIFIER_CONFIGURATION'
       AND v_sqlstate_missing = '22023' AND v_hint_missing = 'INVALID_MODIFIER_CONFIGURATION',
       'DB-02: Modifier UUID probe leaked cross-tenant existence';

    RESET ROLE;

    -- 14e. Valid same-tenant update preserving existing Variant, Modifier Group & Option UUIDs works
    SELECT version INTO v_item_b_ver FROM public.menu_items WHERE id = v_item_a;
    PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true);
    SET LOCAL ROLE authenticated;

    PERFORM public.update_menu_item(
      v_rest_a, v_item_a, v_item_b_ver, v_cat_a, 'Herb Burrata', 'Fresh burrata', 450, 'veg', ARRAY['dairy'], 10, NULL, 'unavailable', true,
      jsonb_build_array(
        jsonb_build_object('id', v_var_a_id, 'label', 'Half Portion', 'price', 310, 'isAvailable', true),
        jsonb_build_object('label', 'Family Portion', 'price', 620, 'isAvailable', true)
      ),
      jsonb_build_array(jsonb_build_object(
        'id', v_grp_a_id, 'name', 'Add-ons', 'isRequired', false, 'minSelections', 0, 'maxSelections', 2, 'isAvailable', true,
        'options', jsonb_build_array(jsonb_build_object('id', v_opt_a_id, 'name', 'Truffle Oil', 'additionalPrice', 95, 'isAvailable', true))
      ))
    );
    ASSERT EXISTS (SELECT 1 FROM public.menu_item_variants WHERE id = v_var_a_id AND label = 'Half Portion'),
      'DB-02: Legitimate same-item variant ID should be preserved';
    ASSERT EXISTS (SELECT 1 FROM public.menu_modifier_options WHERE id = v_opt_a_id AND additional_price = 95),
      'DB-02: Legitimate same-item modifier option ID should be preserved';

    RESET ROLE;

    -- Waiter A is denied menu mutations while preserving legitimate restaurant membership
    PERFORM set_config('request.jwt.claim.sub', v_wtr_a::text, true);
    SET LOCAL ROLE authenticated;
    ASSERT public.is_restaurant_member(v_rest_a) = true, 'DB-02: Waiter membership check must remain true';
    ASSERT public.is_eligible_menu_admin(v_rest_a) = false, 'DB-02: Waiter must not be menu admin';
    BEGIN
      PERFORM public.create_menu_category(v_rest_a, 'Waiter Cat', NULL, true);
      RAISE EXCEPTION 'DB-02: Waiter must be denied menu category creation';
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT;
      ASSERT v_err_hint = 'INSUFFICIENT_ROLE', 'DB-02: Expected INSUFFICIENT_ROLE for waiter';
    END;
    RESET ROLE;
  END;

  -- ==========================================================================
  -- 15. DB-03 Regression Suite: Canonical Allergen Allow-List in PostgreSQL
  -- ==========================================================================
  DECLARE
    v_allergen_item uuid;
    v_cur_ver integer;
  BEGIN
    PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true);
    SET LOCAL ROLE authenticated;

    -- 15a. Positive: All 12 canonical allergens accepted
    v_allergen_item := (public.create_menu_item(
      v_rest_a,
      v_cat_a,
      'Twelve Allergen Platter',
      NULL,
      500,
      'non_veg',
      ARRAY['dairy', 'nuts', 'peanuts', 'gluten', 'soy', 'eggs', 'shellfish', 'fish', 'sesame', 'mustard', 'sulfites', 'celery']
    ) ->> 'id')::uuid;
    ASSERT v_allergen_item IS NOT NULL, 'DB-03: Canonical 12 allergens must succeed';

    -- 15b. Negative RPC: Unknown allergen, uppercase non-canonical, NULL element, and duplicates rejected
    BEGIN
      PERFORM public.create_menu_item(v_rest_a, v_cat_a, 'Bad Allergen 1', NULL, 100, 'veg', ARRAY['lupin']);
      RAISE EXCEPTION 'DB-03: Unknown allergen lupin must be rejected';
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_err_hint = PG_EXCEPTION_HINT;
      ASSERT v_sqlstate = '22023' AND v_err_hint = 'INVALID_ALLERGEN', 'DB-03: Expected 22023 INVALID_ALLERGEN for lupin';
    END;

    BEGIN
      PERFORM public.create_menu_item(v_rest_a, v_cat_a, 'Bad Allergen 2', NULL, 100, 'veg', ARRAY['DAIRY']);
      RAISE EXCEPTION 'DB-03: Non-canonical uppercase allergen must be rejected';
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_err_hint = PG_EXCEPTION_HINT;
      ASSERT v_sqlstate = '22023' AND v_err_hint = 'INVALID_ALLERGEN', 'DB-03: Expected 22023 INVALID_ALLERGEN for uppercase';
    END;

    BEGIN
      PERFORM public.create_menu_item(v_rest_a, v_cat_a, 'Bad Allergen 3', NULL, 100, 'veg', ARRAY['dairy', NULL]::text[]);
      RAISE EXCEPTION 'DB-03: NULL allergen element must be rejected';
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_err_hint = PG_EXCEPTION_HINT;
      ASSERT v_sqlstate = '22023' AND v_err_hint = 'INVALID_ALLERGEN', 'DB-03: Expected 22023 INVALID_ALLERGEN for NULL element';
    END;

    SELECT version INTO v_cur_ver FROM public.menu_items WHERE id = v_allergen_item;
    BEGIN
      PERFORM public.update_menu_item(
        v_rest_a, v_allergen_item, v_cur_ver, v_cat_a, 'Twelve Allergen Platter', NULL, 500, 'non_veg',
        ARRAY['dairy', 'dairy']
      );
      RAISE EXCEPTION 'DB-03: Duplicate allergen in update_menu_item must be rejected';
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_err_hint = PG_EXCEPTION_HINT;
      ASSERT v_sqlstate = '22023' AND v_err_hint = 'INVALID_ALLERGEN', 'DB-03: Expected 22023 INVALID_ALLERGEN for duplicate';
    END;

    RESET ROLE;

    -- 15c. Direct database write as superuser/postgres CANNOT bypass table CHECK constraint
    BEGIN
      UPDATE public.menu_items SET allergens = ARRAY['msg'] WHERE id = v_allergen_item;
      RAISE EXCEPTION 'DB-03: Direct SQL write with invalid allergen must fail table CHECK';
    EXCEPTION WHEN check_violation THEN
      NULL;
    END;

    BEGIN
      UPDATE public.menu_items SET allergens = ARRAY['dairy', NULL]::text[] WHERE id = v_allergen_item;
      RAISE EXCEPTION 'DB-03: Direct SQL write with NULL allergen element must fail table CHECK';
    EXCEPTION WHEN check_violation THEN
      NULL;
    END;
  END;

  -- ==========================================================================
  -- 16. DB-04 Regression Suite: Individual Availability Audit Logging & Security
  -- ==========================================================================
  DECLARE
    v_audit_dish uuid;
    v_audit_count_before integer;
    v_audit_count_after integer;
    v_audit_rec public.restaurant_staff_audit_logs%ROWTYPE;
    v_dash_b jsonb;
  BEGIN
    PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true);
    SET LOCAL ROLE authenticated;
    v_audit_dish := (public.create_menu_item(
      v_rest_a, v_cat_a, 'Audited Risotto', 'Saffron risotto', 540, 'veg', ARRAY['dairy'], 18, NULL, 'available', true
    ) ->> 'id')::uuid;
    RESET ROLE;

    SELECT count(*)::integer INTO v_audit_count_before
    FROM public.restaurant_staff_audit_logs
    WHERE restaurant_id = v_rest_a
      AND target_menu_item_id = v_audit_dish
      AND action = 'menu_item_availability_changed';
    ASSERT v_audit_count_before = 0, 'DB-04: Freshly created dish should have 0 availability-change logs';

    -- 16a. Manager A changes availability: available -> unavailable
    PERFORM set_config('request.jwt.claim.sub', v_mgr_a::text, true);
    SET LOCAL ROLE authenticated;
    PERFORM public.set_menu_item_availability(v_rest_a, v_audit_dish, 1, 'unavailable');
    RESET ROLE;

    SELECT * INTO v_audit_rec
    FROM public.restaurant_staff_audit_logs
    WHERE restaurant_id = v_rest_a
      AND target_menu_item_id = v_audit_dish
      AND action = 'menu_item_availability_changed'
    ORDER BY created_at DESC
    LIMIT 1;

    ASSERT v_audit_rec.id IS NOT NULL, 'DB-04: Missing audit entry for available -> unavailable';
    ASSERT v_audit_rec.actor_user_id = v_mgr_a, 'DB-04: Incorrect actor on available -> unavailable';
    ASSERT v_audit_rec.restaurant_id = v_rest_a, 'DB-04: Incorrect restaurant on available -> unavailable';
    ASSERT v_audit_rec.previous_availability_status = 'available' AND v_audit_rec.new_availability_status = 'unavailable',
      'DB-04: Incorrect previous/new availability on available -> unavailable';
    ASSERT v_audit_rec.created_at IS NOT NULL, 'DB-04: Missing timestamp on audit record';

    -- 16b. Owner A changes availability: unavailable -> available
    PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true);
    SET LOCAL ROLE authenticated;
    PERFORM public.set_menu_item_availability(v_rest_a, v_audit_dish, 2, 'available');
    RESET ROLE;

    SELECT count(*)::integer INTO v_audit_count_after
    FROM public.restaurant_staff_audit_logs
    WHERE restaurant_id = v_rest_a
      AND target_menu_item_id = v_audit_dish
      AND action = 'menu_item_availability_changed';
    ASSERT v_audit_count_after = 2, 'DB-04: Expected 2 availability audit entries';

    SELECT * INTO v_audit_rec
    FROM public.restaurant_staff_audit_logs
    WHERE restaurant_id = v_rest_a
      AND target_menu_item_id = v_audit_dish
      AND action = 'menu_item_availability_changed'
      AND previous_availability_status = 'unavailable'
      AND new_availability_status = 'available';
    ASSERT v_audit_rec.id IS NOT NULL AND v_audit_rec.actor_user_id = v_owner_a,
      'DB-04: Missing or mismatched unavailable -> available audit entry';

    -- 16c. Unrelated field updates (name/price/notes/visibility) & same-status call generate NO availability audit record
    PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true);
    SET LOCAL ROLE authenticated;
    PERFORM public.update_menu_item(
      v_rest_a, v_audit_dish, 3, v_cat_a, 'Audited Risotto Reserve', 'Aged parmesan', 590,
      'veg', ARRAY['dairy'], 20, 'Chef table garnish', 'available', false
    );
    PERFORM public.set_menu_item_availability(v_rest_a, v_audit_dish, 4, 'available');
    RESET ROLE;

    SELECT count(*)::integer INTO v_audit_count_after
    FROM public.restaurant_staff_audit_logs
    WHERE restaurant_id = v_rest_a
      AND target_menu_item_id = v_audit_dish
      AND action = 'menu_item_availability_changed';
    ASSERT v_audit_count_after = 2,
      'DB-04: Unrelated field update or idempotent availability call must not create false availability audit entries';

    -- Availability changed through update_menu_item IS recorded accurately
    PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true);
    SET LOCAL ROLE authenticated;
    PERFORM public.update_menu_item(
      v_rest_a, v_audit_dish, 5, v_cat_a, 'Audited Risotto Reserve', 'Aged parmesan', 590,
      'veg', ARRAY['dairy'], 20, 'Chef table garnish', 'unavailable', false
    );
    RESET ROLE;

    SELECT count(*)::integer INTO v_audit_count_after
    FROM public.restaurant_staff_audit_logs
    WHERE restaurant_id = v_rest_a
      AND target_menu_item_id = v_audit_dish
      AND action = 'menu_item_availability_changed';
    ASSERT v_audit_count_after = 3,
      'DB-04: Availability change performed via update_menu_item must be audited';

    -- 16d. Unauthorized users (including authenticated owners/staff and anon) CANNOT forge, read, update, or delete audit entries directly
    SET LOCAL ROLE anon;
    BEGIN
      INSERT INTO public.restaurant_staff_audit_logs (
        restaurant_id, actor_user_id, action, target_menu_item_id, previous_availability_status, new_availability_status
      ) VALUES (v_rest_a, v_owner_a, 'menu_item_availability_changed', v_audit_dish, 'unavailable', 'available');
      RAISE EXCEPTION 'DB-04: anon must not forge audit entries';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    RESET ROLE;

    PERFORM set_config('request.jwt.claim.sub', v_owner_b::text, true);
    SET LOCAL ROLE authenticated;
    BEGIN
      INSERT INTO public.restaurant_staff_audit_logs (
        restaurant_id, actor_user_id, action, target_menu_item_id, previous_availability_status, new_availability_status
      ) VALUES (v_rest_a, v_owner_b, 'menu_item_availability_changed', v_audit_dish, 'unavailable', 'available');
      RAISE EXCEPTION 'DB-04: authenticated user must not directly insert audit entries';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;

    BEGIN
      PERFORM count(*) FROM public.restaurant_staff_audit_logs WHERE restaurant_id = v_rest_a;
      RAISE EXCEPTION 'DB-04: authenticated user must not directly SELECT restaurant_staff_audit_logs';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;

    -- 16e. Cross-tenant audit access via get_restaurant_dashboard_summary is rejected & Venue B feed is isolated
    BEGIN
      PERFORM public.get_restaurant_dashboard_summary(v_rest_a);
      RAISE EXCEPTION 'DB-04: Owner B must be denied Venue A dashboard audit feed';
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_err_hint = PG_EXCEPTION_HINT;
      ASSERT v_sqlstate = '42501' AND v_err_hint = 'INSUFFICIENT_ROLE', 'DB-04: Expected 42501 INSUFFICIENT_ROLE on cross-tenant audit feed';
    END;

    v_dash_b := public.get_restaurant_dashboard_summary(v_rest_b);
    ASSERT NOT ((v_dash_b -> 'recentActivity')::text LIKE '%' || v_audit_dish::text || '%'),
      'DB-04: Venue B recentActivity must never contain Venue A item audit records';
    RESET ROLE;

    -- Composite FK rejects cross-tenant (v_rest_b, v_audit_dish) even for privileged writes
    BEGIN
      INSERT INTO public.restaurant_staff_audit_logs (
        restaurant_id, actor_user_id, action, target_menu_item_id, previous_availability_status, new_availability_status
      ) VALUES (v_rest_b, v_owner_b, 'menu_item_availability_changed', v_audit_dish, 'available', 'unavailable');
      RAISE EXCEPTION 'DB-04: Composite FK must block cross-tenant target_menu_item_id in audit log';
    EXCEPTION WHEN foreign_key_violation THEN NULL;
    END;
  END;

  RAISE NOTICE 'ALL M005 SECURITY SQL ASSERTIONS PASSED';
END;
$$;

ROLLBACK;
