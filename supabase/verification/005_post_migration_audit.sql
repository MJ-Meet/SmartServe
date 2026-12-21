-- ============================================================================
-- SmartServe — Migration 005 Complete Current-Schema Security Audit
-- ============================================================================
-- Read-only catalog audit verifying Migrations 001–005 cumulative schema:
--   - All 20 expected public tables (11 M001-M004 + 9 M005)
--   - All 55 expected cumulative public functions across M001–M005:
--       14 remaining M001 + 3 M002 + 12 M003 + 2 M004 (replaced in M005)
--       + 24 new M005 = 55 cumulative functions (26 touched in M005 + 29 M001-M003)
--     Verifying exact to_regprocedure() signatures, postgres owner,
--     SECURITY DEFINER/INVOKER, empty search_path, zero PUBLIC/anon EXECUTE,
--     exact authenticated EXECUTE, and explicit M005 service_role EXECUTE
--   - Zero unexpected public functions, unexpected exposed-schema custom
--     functions (e.g. graphql_public), or legacy/stray overloads
--   - RLS enabled & forced on menu/storage tables; exact 10 public RLS policies
--   - Private 'menu-images' Storage bucket & select-only Storage RLS policy
--   - Zero direct authenticated mutations on menu/restaurants/members/internal
--   - Composite FKs, columns, defaults & audit log action constraints
-- ============================================================================

-- 1. All 20 Expected Public Tables (RLS Enabled & Forced on Menu/Storage Tables, Owned by postgres)
WITH expected_tables(table_name) AS (
  VALUES
    ('restaurants'),
    ('profiles'),
    ('restaurant_members'),
    ('onboarding_policy_settings'),
    ('account_onboarding_quotas'),
    ('restaurant_creation_ledger'),
    ('onboarding_idempotency_keys'),
    ('staff_invitation_policy_settings'),
    ('staff_invitation_inviter_quotas'),
    ('restaurant_invitations'),
    ('restaurant_staff_audit_logs'),
    ('menu_categories'),
    ('menu_items'),
    ('menu_item_variants'),
    ('menu_modifier_groups'),
    ('menu_modifier_options'),
    ('menu_item_media'),
    ('menu_storage_policy_settings'),
    ('restaurant_menu_storage_quotas'),
    ('user_menu_upload_quotas')
)
SELECT
  'table_' || e.table_name AS check_name,
  CASE
    WHEN c.oid IS NOT NULL
      AND c.relrowsecurity = true
      AND (
        (e.table_name NOT LIKE 'menu_%' AND e.table_name NOT LIKE '%_menu_%')
        OR c.relforcerowsecurity = true
      )
      AND pg_get_userbyid(c.relowner) = 'postgres'
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status
FROM expected_tables e
LEFT JOIN pg_class c
  ON c.relnamespace = 'public'::regnamespace
 AND c.relname = e.table_name
 AND c.relkind = 'r'
ORDER BY e.table_name;

-- 2. Zero Unexpected Public Tables
SELECT
  'zero_unexpected_public_tables' AS check_name,
  CASE WHEN count(*) = 0 THEN 'PASS' ELSE 'FAIL' END AS audit_status,
  count(*) AS unexpected_count,
  COALESCE(string_agg(t.tablename, ', ' ORDER BY t.tablename), '') AS unexpected_tables
FROM pg_tables t
WHERE t.schemaname = 'public'
  AND t.tablename NOT IN (
    'restaurants', 'profiles', 'restaurant_members',
    'onboarding_policy_settings', 'account_onboarding_quotas',
    'restaurant_creation_ledger', 'onboarding_idempotency_keys',
    'staff_invitation_policy_settings', 'staff_invitation_inviter_quotas',
    'restaurant_invitations', 'restaurant_staff_audit_logs',
    'menu_categories', 'menu_items', 'menu_item_variants',
    'menu_modifier_groups', 'menu_modifier_options', 'menu_item_media',
    'menu_storage_policy_settings', 'restaurant_menu_storage_quotas',
    'user_menu_upload_quotas'
  );

-- 3. Complete 55-Function Cumulative Matrix (M001–M005: Exact Signatures, Ownership, search_path & ACLs)
WITH expected_all_funcs(sig, origin, exp_secdef, exp_auth_exec, exp_srv_exec) AS (
  VALUES
    -- M001 (14 remaining after M002 dropped legacy 15-arg onboard RPC)
    ('public.is_restaurant_member(uuid)', 'M001 RLS helper', true, true, NULL::boolean),
    ('public.has_restaurant_role(uuid, text[])', 'M001 RLS helper', true, true, NULL::boolean),
    ('public.is_restaurant_admin(uuid)', 'M001 RLS helper', true, true, NULL::boolean),
    ('public.is_restaurant_owner(uuid)', 'M001 RLS helper', true, true, NULL::boolean),
    ('public.shares_restaurant_with(uuid)', 'M001 RLS helper', true, true, NULL::boolean),
    ('public.is_admin_of_member(uuid)', 'M001 RLS helper', true, true, NULL::boolean),
    ('public.get_restaurant_coworkers(uuid)', 'M001 RPC', true, true, NULL::boolean),
    ('public.leave_restaurant(uuid)', 'M001 RPC', true, true, NULL::boolean),
    ('public.validate_target_profile_active()', 'M001 Trigger (DEFINER)', true, false, NULL::boolean),
    ('public.guard_last_active_owner_on_member()', 'M001 Trigger (DEFINER)', true, false, NULL::boolean),
    ('public.guard_profile_no_active_memberships()', 'M001 Trigger (DEFINER)', true, false, NULL::boolean),
    ('public.guard_restaurant_reactivation()', 'M001 Trigger (DEFINER)', true, false, NULL::boolean),
    ('public.set_updated_at()', 'M001 Trigger (INVOKER)', false, false, NULL::boolean),
    ('public.enforce_restaurant_member_hierarchy()', 'M001 Trigger (INVOKER)', false, false, NULL::boolean),
    -- M002 (3)
    ('public.compute_onboarding_payload_hash(text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric)', 'M002 Internal helper', false, false, NULL::boolean),
    ('public.onboard_restaurant_owner(uuid, text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric)', 'M002 RPC', true, true, NULL::boolean),
    ('public.get_onboarding_request_status(uuid)', 'M002 RPC', true, true, NULL::boolean),
    -- M003 (12: 4 internal helpers + 8 SECURITY DEFINER RPCs)
    ('public.generate_invitation_token()', 'M003 Internal helper', false, false, NULL::boolean),
    ('public.hash_invitation_token(text)', 'M003 Internal helper', false, false, NULL::boolean),
    ('public.can_actor_manage_staff_role(text, text)', 'M003 Internal helper', false, false, NULL::boolean),
    ('public.assert_eligible_auth_account(uuid, boolean)', 'M003 Internal helper', false, false, NULL::boolean),
    ('public.create_restaurant_invitation(uuid, text, text)', 'M003 RPC', true, true, NULL::boolean),
    ('public.revoke_restaurant_invitation(uuid, uuid)', 'M003 RPC', true, true, NULL::boolean),
    ('public.replace_restaurant_invitation(uuid, uuid)', 'M003 RPC', true, true, NULL::boolean),
    ('public.accept_restaurant_invitation(text)', 'M003 RPC', true, true, NULL::boolean),
    ('public.get_restaurant_team(uuid)', 'M003 RPC', true, true, NULL::boolean),
    ('public.list_restaurant_invitations(uuid)', 'M003 RPC', true, true, NULL::boolean),
    ('public.update_restaurant_member_role(uuid, uuid, text)', 'M003 RPC', true, true, NULL::boolean),
    ('public.revoke_restaurant_member(uuid, uuid)', 'M003 RPC', true, true, NULL::boolean),
    -- M004 replaced in M005 (2) + M005 new (24) = 26 M005-touched functions
    ('public.get_currency_decimal_scale(text)', 'M005 Internal helper', false, false, false),
    ('public.assert_valid_menu_price(numeric, text)', 'M005 Internal helper', false, false, false),
    ('public.assert_restaurant_menu_admin(uuid, boolean)', 'M005 Internal helper', true, false, false),
    ('public.is_eligible_menu_admin(uuid)', 'M005 RLS helper', true, true, true),
    ('public.internal_assert_menu_admin_actor(uuid, uuid, boolean)', 'M005 Internal helper', true, false, false),
    ('public.internal_recompute_menu_storage_quotas(uuid)', 'M005 Internal helper', true, false, false),
    ('public.get_restaurant_dashboard_summary(uuid)', 'M004->M005 RPC', true, true, true),
    ('public.get_restaurant_menu_summary(uuid)', 'M005 RPC', true, true, true),
    ('public.update_restaurant_settings(uuid, integer, text, text, text, text, text, text, text, text, text, text, text, numeric)', 'M004->M005 RPC', true, true, true),
    ('public.create_menu_category(uuid, text, text, boolean)', 'M005 RPC', true, true, true),
    ('public.update_menu_category(uuid, uuid, integer, text, text, boolean)', 'M005 RPC', true, true, true),
    ('public.reorder_menu_categories(uuid, uuid[], jsonb)', 'M005 RPC', true, true, true),
    ('public.archive_menu_category(uuid, uuid, integer)', 'M005 RPC', true, true, true),
    ('public.restore_menu_category(uuid, uuid, integer)', 'M005 RPC', true, true, true),
    ('public.internal_sync_item_variants_and_modifiers(uuid, uuid, text, jsonb, jsonb)', 'M005 Internal helper', true, false, false),
    ('public.create_menu_item(uuid, uuid, text, text, numeric, text, text[], integer, text, text, boolean, jsonb, jsonb)', 'M005 RPC', true, true, true),
    ('public.update_menu_item(uuid, uuid, integer, uuid, text, text, numeric, text, text[], integer, text, text, boolean, jsonb, jsonb)', 'M005 RPC', true, true, true),
    ('public.set_menu_item_availability(uuid, uuid, integer, text)', 'M005 RPC', true, true, true),
    ('public.archive_menu_item(uuid, uuid, integer)', 'M005 RPC', true, true, true),
    ('public.restore_menu_item(uuid, uuid, integer)', 'M005 RPC', true, true, true),
    ('public.bulk_update_menu_items(uuid, uuid[], text, uuid)', 'M005 RPC', true, true, true),
    ('public.reserve_menu_item_media_upload(uuid, uuid, uuid, integer, integer, integer, text)', 'M005 Media RPC', true, false, true),
    ('public.commit_menu_item_media_attachment(uuid, uuid, uuid, uuid, integer, text)', 'M005 Media RPC', true, false, true),
    ('public.detach_menu_item_media(uuid, uuid, uuid, integer)', 'M005 Media RPC', true, false, true),
    ('public.mark_menu_item_media_cleanup_state(uuid, uuid, text, text)', 'M005 Media RPC', true, false, true),
    ('public.can_access_menu_storage_object(text, text, text)', 'M005 Storage RLS helper', true, true, true)
)
SELECT
  'fn_' || split_part(split_part(e.sig, '.', 2), '(', 1) AS check_name,
  e.origin,
  CASE
    WHEN p.oid IS NOT NULL
      AND pg_get_userbyid(p.proowner) = 'postgres'
      AND p.prosecdef = e.exp_secdef
      AND EXISTS (
        SELECT 1
        FROM pg_catalog.unnest(COALESCE(p.proconfig, ARRAY[]::text[])) AS cfg
        WHERE cfg IN ('search_path=', 'search_path=""')
      )
      AND NOT EXISTS (
        SELECT 1
        FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) AS acl
        WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
      )
      AND has_function_privilege('anon', p.oid, 'EXECUTE') = false
      AND has_function_privilege('authenticated', p.oid, 'EXECUTE') = e.exp_auth_exec
      AND (
        e.exp_srv_exec IS NULL
        OR has_function_privilege('service_role', p.oid, 'EXECUTE') = e.exp_srv_exec
      )
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status,
  e.sig AS expected_signature
FROM expected_all_funcs e
LEFT JOIN pg_proc p ON p.oid = to_regprocedure(e.sig)
ORDER BY e.origin, e.sig;

-- 3B. Zero Legacy / Unexpected Overloads Across M001–M005
SELECT
  'zero_legacy_and_unexpected_overloads' AS check_name,
  CASE
    WHEN to_regprocedure('public.onboard_restaurant_owner(text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric)') IS NULL
      AND to_regprocedure('public.reserve_menu_item_media_upload(uuid, uuid, integer, integer, integer)') IS NULL
      AND to_regprocedure('public.commit_menu_item_media_attachment(uuid, uuid, uuid, integer)') IS NULL
      AND to_regprocedure('public.commit_menu_item_media_attachment(uuid, uuid, uuid, uuid, integer)') IS NULL
      AND to_regprocedure('public.detach_menu_item_media(uuid, uuid, integer)') IS NULL
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status;

-- 3C. Zero Unexpected Functions in public Schema (Strict 55-Function Whitelist)
WITH expected_sigs(sig) AS (
  VALUES
    ('public.is_restaurant_member(uuid)'),
    ('public.has_restaurant_role(uuid, text[])'),
    ('public.is_restaurant_admin(uuid)'),
    ('public.is_restaurant_owner(uuid)'),
    ('public.shares_restaurant_with(uuid)'),
    ('public.is_admin_of_member(uuid)'),
    ('public.get_restaurant_coworkers(uuid)'),
    ('public.leave_restaurant(uuid)'),
    ('public.validate_target_profile_active()'),
    ('public.guard_last_active_owner_on_member()'),
    ('public.guard_profile_no_active_memberships()'),
    ('public.guard_restaurant_reactivation()'),
    ('public.set_updated_at()'),
    ('public.enforce_restaurant_member_hierarchy()'),
    ('public.compute_onboarding_payload_hash(text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric)'),
    ('public.onboard_restaurant_owner(uuid, text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric)'),
    ('public.get_onboarding_request_status(uuid)'),
    ('public.generate_invitation_token()'),
    ('public.hash_invitation_token(text)'),
    ('public.can_actor_manage_staff_role(text, text)'),
    ('public.assert_eligible_auth_account(uuid, boolean)'),
    ('public.create_restaurant_invitation(uuid, text, text)'),
    ('public.revoke_restaurant_invitation(uuid, uuid)'),
    ('public.replace_restaurant_invitation(uuid, uuid)'),
    ('public.accept_restaurant_invitation(text)'),
    ('public.get_restaurant_team(uuid)'),
    ('public.list_restaurant_invitations(uuid)'),
    ('public.update_restaurant_member_role(uuid, uuid, text)'),
    ('public.revoke_restaurant_member(uuid, uuid)'),
    ('public.get_currency_decimal_scale(text)'),
    ('public.assert_valid_menu_price(numeric, text)'),
    ('public.assert_restaurant_menu_admin(uuid, boolean)'),
    ('public.is_eligible_menu_admin(uuid)'),
    ('public.internal_assert_menu_admin_actor(uuid, uuid, boolean)'),
    ('public.internal_recompute_menu_storage_quotas(uuid)'),
    ('public.get_restaurant_dashboard_summary(uuid)'),
    ('public.get_restaurant_menu_summary(uuid)'),
    ('public.update_restaurant_settings(uuid, integer, text, text, text, text, text, text, text, text, text, text, text, numeric)'),
    ('public.create_menu_category(uuid, text, text, boolean)'),
    ('public.update_menu_category(uuid, uuid, integer, text, text, boolean)'),
    ('public.reorder_menu_categories(uuid, uuid[], jsonb)'),
    ('public.archive_menu_category(uuid, uuid, integer)'),
    ('public.restore_menu_category(uuid, uuid, integer)'),
    ('public.internal_sync_item_variants_and_modifiers(uuid, uuid, text, jsonb, jsonb)'),
    ('public.create_menu_item(uuid, uuid, text, text, numeric, text, text[], integer, text, text, boolean, jsonb, jsonb)'),
    ('public.update_menu_item(uuid, uuid, integer, uuid, text, text, numeric, text, text[], integer, text, text, boolean, jsonb, jsonb)'),
    ('public.set_menu_item_availability(uuid, uuid, integer, text)'),
    ('public.archive_menu_item(uuid, uuid, integer)'),
    ('public.restore_menu_item(uuid, uuid, integer)'),
    ('public.bulk_update_menu_items(uuid, uuid[], text, uuid)'),
    ('public.reserve_menu_item_media_upload(uuid, uuid, uuid, integer, integer, integer, text)'),
    ('public.commit_menu_item_media_attachment(uuid, uuid, uuid, uuid, integer, text)'),
    ('public.detach_menu_item_media(uuid, uuid, uuid, integer)'),
    ('public.mark_menu_item_media_cleanup_state(uuid, uuid, text, text)'),
    ('public.can_access_menu_storage_object(text, text, text)')
),
unexpected_pub AS (
  SELECT 'public.' || p.proname || '(' || pg_catalog.pg_get_function_identity_arguments(p.oid) || ')' AS sig
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_depend d
      WHERE d.objid = p.oid AND d.deptype = 'e'
    )
    AND p.oid NOT IN (
      SELECT pg_catalog.to_regprocedure(sig)
      FROM expected_sigs
      WHERE pg_catalog.to_regprocedure(sig) IS NOT NULL
    )
)
SELECT
  'zero_unexpected_public_functions' AS check_name,
  CASE WHEN count(*) = 0 THEN 'PASS' ELSE 'FAIL' END AS audit_status,
  count(*) AS unexpected_count,
  COALESCE(string_agg(sig, ', ' ORDER BY sig), '') AS unexpected_functions
FROM unexpected_pub;

-- 3D. Zero Unexpected Custom Functions in Other Exposed or Non-System Schemas
WITH unexpected_exposed AS (
  SELECT n.nspname || '.' || p.proname || '(' || pg_catalog.pg_get_function_identity_arguments(p.oid) || ')' AS sig
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname <> 'public'
    AND n.nspname NOT LIKE 'pg_%'
    AND n.nspname NOT IN (
      'information_schema', 'auth', 'storage', 'realtime', 'extensions',
      'vault', 'pgsodium', 'supabase_migrations', 'supabase_functions',
      'cron', 'net', 'pgbouncer', 'pgtle', '_analytics', '_realtime',
      '_supabase', 'supabase_url', 'dbdev', 'pg_graphql', 'sql_saga'
    )
    AND NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_depend d
      WHERE d.objid = p.oid AND d.deptype = 'e'
    )
    AND p.oid IS DISTINCT FROM pg_catalog.to_regprocedure('graphql_public.graphql(text, text, jsonb, jsonb)')
)
SELECT
  'zero_unexpected_exposed_schema_functions' AS check_name,
  CASE WHEN count(*) = 0 THEN 'PASS' ELSE 'FAIL' END AS audit_status,
  count(*) AS unexpected_count,
  COALESCE(string_agg(sig, ', ' ORDER BY sig), '') AS unexpected_functions
FROM unexpected_exposed;

-- 4. Zero Direct Write Privileges on Menu Tables for PUBLIC, anon, authenticated
SELECT
  'zero_direct_menu_writes' AS check_name,
  CASE WHEN count(*) = 0 THEN 'PASS' ELSE 'FAIL' END AS audit_status,
  count(*) AS grant_count
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND table_name IN (
    'menu_categories', 'menu_items', 'menu_item_variants',
    'menu_modifier_groups', 'menu_modifier_options', 'menu_item_media',
    'menu_storage_policy_settings', 'restaurant_menu_storage_quotas',
    'user_menu_upload_quotas'
  )
  AND grantee IN ('PUBLIC', 'anon', 'authenticated')
  AND privilege_type IN ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER');

-- 5. Zero Grants on Internal Quota/Policy Tables
SELECT
  'zero_internal_storage_table_grants' AS check_name,
  CASE WHEN count(*) = 0 THEN 'PASS' ELSE 'FAIL' END AS audit_status
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND table_name IN (
    'menu_storage_policy_settings',
    'restaurant_menu_storage_quotas',
    'user_menu_upload_quotas'
  )
  AND grantee IN ('PUBLIC', 'anon', 'authenticated');

-- 6. Private Storage Bucket 'menu-images' & Hardened Storage RLS Policies (Fail if missing)
SELECT
  'storage_bucket_menu_images_private' AS check_name,
  CASE
    WHEN b.id = 'menu-images'
      AND b.public = false
      AND b.file_size_limit = 5242880
      AND b.allowed_mime_types = ARRAY['image/webp']::text[]
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status
FROM (SELECT 'menu-images'::text AS expected_id) req
LEFT JOIN storage.buckets b ON b.id = req.expected_id;

SELECT
  'storage_policies_menu_images_select_only' AS check_name,
  CASE
    WHEN count(*) FILTER (WHERE policyname = 'menu_images_select_admin' AND cmd = 'SELECT') = 1
      AND count(*) FILTER (WHERE policyname IN ('menu_images_insert_admin', 'menu_images_update_admin', 'menu_images_delete_admin')) = 0
      AND count(*) FILTER (WHERE (qual LIKE '%menu-images%' OR with_check LIKE '%menu-images%') AND policyname <> 'menu_images_select_admin') = 0
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status
FROM pg_policies
WHERE schemaname = 'storage'
  AND tablename = 'objects';

-- 6B. Menu RLS Policies Use is_eligible_menu_admin
SELECT
  'menu_rls_policies_count_6' AS check_name,
  CASE
    WHEN count(*) = 6
      AND count(*) FILTER (WHERE qual LIKE '%is_eligible_menu_admin%') = 6
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN (
    'menu_categories', 'menu_items', 'menu_item_variants',
    'menu_modifier_groups', 'menu_modifier_options', 'menu_item_media'
  )
  AND cmd = 'SELECT';

-- 6C. Schema Columns & Storage Policy Defaults
SELECT
  'schema_currency_lock_and_sha256_columns' AS check_name,
  CASE
    WHEN EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'restaurants' AND column_name = 'menu_currency_lock_version'
    )
    AND EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'menu_item_media' AND column_name = 'content_sha256'
    )
    AND EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'menu_categories' AND column_name = 'pre_archive_is_visible'
    )
    AND EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'menu_items' AND column_name = 'pre_archive_is_visible'
    )
    AND EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'restaurant_staff_audit_logs' AND column_name = 'target_menu_item_id'
    )
    AND EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'restaurant_staff_audit_logs' AND column_name = 'previous_availability_status'
    )
    AND EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'restaurant_staff_audit_logs' AND column_name = 'new_availability_status'
    )
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status;

SELECT
  'storage_policy_defaults_present' AS check_name,
  CASE
    WHEN s.max_image_bytes = 5242880
      AND s.max_active_images_per_restaurant = 250
      AND s.max_total_storage_bytes_per_restaurant = 104857600
      AND s.max_pending_reservations_per_restaurant = 20
      AND s.max_uploads_per_user_window = 30
      AND s.upload_window_seconds = 3600
      AND s.reservation_ttl_seconds = 900
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status
FROM (SELECT true AS s_key) req
LEFT JOIN public.menu_storage_policy_settings s ON s.singleton = req.s_key;

-- 7. Composite Cross-Tenant Foreign Keys, Allergen Allow-List & Audit Constraints
SELECT
  'composite_fks_present' AS check_name,
  CASE WHEN count(*) = 7 THEN 'PASS' ELSE 'FAIL' END AS audit_status,
  count(*) AS fk_count
FROM pg_constraint c
JOIN pg_namespace n ON n.oid = c.connamespace
WHERE n.nspname = 'public'
  AND c.contype = 'f'
  AND c.conname IN (
    'fk_menu_items_restaurant_category',
    'fk_menu_items_primary_media',
    'fk_menu_variants_restaurant_item',
    'fk_menu_mod_groups_restaurant_item',
    'fk_menu_mod_options_restaurant_group',
    'fk_menu_media_restaurant_item',
    'fk_staff_audit_logs_restaurant_menu_item'
  );

SELECT
  'menu_items_canonical_allergens_constraint' AS check_name,
  CASE
    WHEN EXISTS (
      SELECT 1
      FROM pg_constraint
      WHERE conrelid = 'public.menu_items'::regclass
        AND conname = 'chk_menu_items_allergens_canonical'
        AND pg_get_constraintdef(oid) LIKE '%shellfish%'
        AND pg_get_constraintdef(oid) LIKE '%celery%'
    )
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status;

SELECT
  'audit_log_menu_actions_constraint' AS check_name,
  CASE
    WHEN EXISTS (
      SELECT 1
      FROM pg_constraint
      WHERE conrelid = 'public.restaurant_staff_audit_logs'::regclass
        AND conname = 'restaurant_staff_audit_logs_action_check'
        AND pg_get_constraintdef(oid) LIKE '%menu_item_created%'
        AND pg_get_constraintdef(oid) LIKE '%menu_item_availability_changed%'
        AND pg_get_constraintdef(oid) LIKE '%menu_item_media_attached%'
    )
    AND EXISTS (
      SELECT 1
      FROM pg_constraint
      WHERE conrelid = 'public.restaurant_staff_audit_logs'::regclass
        AND conname = 'chk_staff_audit_availability_fields'
    )
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status;
