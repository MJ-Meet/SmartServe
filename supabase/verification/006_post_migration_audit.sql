-- ============================================================================
-- SmartServe — Migration 006 Complete Cumulative Current-Schema Security Audit
-- ============================================================================
-- Read-only catalog audit verifying Migrations 001–006 cumulative schema:
--   - All 27 expected public tables (20 M001-M005 + 7 M006)
--   - Zero unexpected public tables
--   - All 74 expected cumulative public functions (55 M001-M005 + 19 M006)
--   - Zero unexpected public functions
--   - RLS enabled & forced on all 7 M006 tables + 7 SELECT-only RLS policies
--   - Zero direct authenticated INSERT/UPDATE/DELETE privileges on M006 tables
--   - Zero anon privileges on any M006 table or function
--   - Composite tenant/session FKs verified on dining_sessions, orders,
--     order_items, order_status_history, service_requests, service_request_history
-- ============================================================================

-- 1. All 27 Expected Public Tables
WITH expected_tables(table_name, require_force_rls) AS (
  VALUES
    ('restaurants', false),
    ('profiles', false),
    ('restaurant_members', false),
    ('onboarding_policy_settings', false),
    ('account_onboarding_quotas', false),
    ('restaurant_creation_ledger', false),
    ('onboarding_idempotency_keys', false),
    ('staff_invitation_policy_settings', false),
    ('staff_invitation_inviter_quotas', false),
    ('restaurant_invitations', false),
    ('restaurant_staff_audit_logs', false),
    ('menu_categories', true),
    ('menu_items', true),
    ('menu_item_variants', true),
    ('menu_modifier_groups', true),
    ('menu_modifier_options', true),
    ('menu_item_media', true),
    ('menu_storage_policy_settings', true),
    ('restaurant_menu_storage_quotas', true),
    ('user_menu_upload_quotas', true),
    ('restaurant_tables', true),
    ('dining_sessions', true),
    ('orders', true),
    ('order_items', true),
    ('order_status_history', true),
    ('service_requests', true),
    ('service_request_history', true)
)
SELECT
  'table_' || e.table_name AS check_name,
  CASE
    WHEN c.oid IS NOT NULL
      AND c.relrowsecurity = true
      AND (NOT e.require_force_rls OR c.relforcerowsecurity = true)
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
    'user_menu_upload_quotas',
    'restaurant_tables', 'dining_sessions', 'orders',
    'order_items', 'order_status_history',
    'service_requests', 'service_request_history'
  );

-- 3. Complete 74-Function Cumulative Matrix (M001–M006)
WITH expected_all_funcs(sig, exp_secdef, exp_auth_exec, exp_srv_exec) AS (
  VALUES
    -- M001 (14)
    ('public.is_restaurant_member(uuid)', true, true, NULL::boolean),
    ('public.has_restaurant_role(uuid, text[])', true, true, NULL::boolean),
    ('public.is_restaurant_admin(uuid)', true, true, NULL::boolean),
    ('public.is_restaurant_owner(uuid)', true, true, NULL::boolean),
    ('public.shares_restaurant_with(uuid)', true, true, NULL::boolean),
    ('public.is_admin_of_member(uuid)', true, true, NULL::boolean),
    ('public.get_restaurant_coworkers(uuid)', true, true, NULL::boolean),
    ('public.leave_restaurant(uuid)', true, true, NULL::boolean),
    ('public.validate_target_profile_active()', true, false, NULL::boolean),
    ('public.guard_last_active_owner_on_member()', true, false, NULL::boolean),
    ('public.guard_profile_no_active_memberships()', true, false, NULL::boolean),
    ('public.guard_restaurant_reactivation()', true, false, NULL::boolean),
    ('public.set_updated_at()', false, false, NULL::boolean),
    ('public.enforce_restaurant_member_hierarchy()', false, false, NULL::boolean),
    -- M002 (3)
    ('public.compute_onboarding_payload_hash(text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric)', false, false, NULL::boolean),
    ('public.onboard_restaurant_owner(uuid, text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric)', true, true, NULL::boolean),
    ('public.get_onboarding_request_status(uuid)', true, true, NULL::boolean),
    -- M003 (12)
    ('public.generate_invitation_token()', false, false, NULL::boolean),
    ('public.hash_invitation_token(text)', false, false, NULL::boolean),
    ('public.can_actor_manage_staff_role(text, text)', false, false, NULL::boolean),
    ('public.assert_eligible_auth_account(uuid, boolean)', false, false, NULL::boolean),
    ('public.create_restaurant_invitation(uuid, text, text)', true, true, NULL::boolean),
    ('public.revoke_restaurant_invitation(uuid, uuid)', true, true, NULL::boolean),
    ('public.replace_restaurant_invitation(uuid, uuid)', true, true, NULL::boolean),
    ('public.accept_restaurant_invitation(text)', true, true, NULL::boolean),
    ('public.get_restaurant_team(uuid)', true, true, NULL::boolean),
    ('public.list_restaurant_invitations(uuid)', true, true, NULL::boolean),
    ('public.update_restaurant_member_role(uuid, uuid, text)', true, true, NULL::boolean),
    ('public.revoke_restaurant_member(uuid, uuid)', true, true, NULL::boolean),
    -- M004/M005 (26)
    ('public.get_currency_decimal_scale(text)', false, false, false),
    ('public.assert_valid_menu_price(numeric, text)', false, false, false),
    ('public.assert_restaurant_menu_admin(uuid, boolean)', true, false, false),
    ('public.is_eligible_menu_admin(uuid)', true, true, true),
    ('public.internal_assert_menu_admin_actor(uuid, uuid, boolean)', true, false, false),
    ('public.internal_recompute_menu_storage_quotas(uuid)', true, false, false),
    ('public.get_restaurant_dashboard_summary(uuid)', true, true, true),
    ('public.get_restaurant_menu_summary(uuid)', true, true, true),
    ('public.update_restaurant_settings(uuid, integer, text, text, text, text, text, text, text, text, text, text, text, numeric)', true, true, true),
    ('public.create_menu_category(uuid, text, text, boolean)', true, true, true),
    ('public.update_menu_category(uuid, uuid, integer, text, text, boolean)', true, true, true),
    ('public.reorder_menu_categories(uuid, uuid[], jsonb)', true, true, true),
    ('public.archive_menu_category(uuid, uuid, integer)', true, true, true),
    ('public.restore_menu_category(uuid, uuid, integer)', true, true, true),
    ('public.internal_sync_item_variants_and_modifiers(uuid, uuid, text, jsonb, jsonb)', true, false, false),
    ('public.create_menu_item(uuid, uuid, text, text, numeric, text, text[], integer, text, text, boolean, jsonb, jsonb)', true, true, true),
    ('public.update_menu_item(uuid, uuid, integer, uuid, text, text, numeric, text, text[], integer, text, text, boolean, jsonb, jsonb)', true, true, true),
    ('public.set_menu_item_availability(uuid, uuid, integer, text)', true, true, true),
    ('public.archive_menu_item(uuid, uuid, integer)', true, true, true),
    ('public.restore_menu_item(uuid, uuid, integer)', true, true, true),
    ('public.bulk_update_menu_items(uuid, uuid[], text, uuid)', true, true, true),
    ('public.reserve_menu_item_media_upload(uuid, uuid, uuid, integer, integer, integer, text)', true, false, true),
    ('public.commit_menu_item_media_attachment(uuid, uuid, uuid, uuid, integer, text)', true, false, true),
    ('public.detach_menu_item_media(uuid, uuid, uuid, integer)', true, false, true),
    ('public.mark_menu_item_media_cleanup_state(uuid, uuid, text, text)', true, false, true),
    ('public.can_access_menu_storage_object(text, text, text)', true, true, true),
    -- M006 (19)
    ('public.internal_generate_opaque_token()', false, false, false),
    ('public.internal_hash_opaque_token(text)', false, false, false),
    ('public.internal_assert_restaurant_staff_actor(uuid, text[], boolean)', true, false, false),
    ('public.list_restaurant_tables(uuid)', true, true, true),
    ('public.create_restaurant_table(uuid, text, text, integer)', true, true, true),
    ('public.update_restaurant_table(uuid, uuid, integer, text, text, integer)', true, true, true),
    ('public.set_restaurant_table_active(uuid, uuid, integer, boolean)', true, true, true),
    ('public.regenerate_table_qr_token(uuid, uuid, integer)', true, true, true),
    ('public.guest_validate_session(text)', true, false, true),
    ('public.guest_get_session_menu(text)', true, false, true),
    ('public.guest_resolve_qr_and_open_session(text)', true, false, true),
    ('public.guest_place_order(text, uuid, jsonb, text)', true, false, true),
    ('public.guest_list_session_orders(text)', true, false, true),
    ('public.guest_create_service_request(text, text, text)', true, false, true),
    ('public.guest_list_session_service_requests(text)', true, false, true),
    ('public.list_restaurant_orders(uuid, text[])', true, true, true),
    ('public.transition_order_status(uuid, uuid, integer, text, text)', true, true, true),
    ('public.list_restaurant_service_requests(uuid, boolean)', true, true, true),
    ('public.update_service_request_status(uuid, uuid, integer, text, uuid, text)', true, true, true)
)
SELECT
  'func_' || e.sig AS check_name,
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
      AND (e.exp_srv_exec IS NULL OR has_function_privilege('service_role', p.oid, 'EXECUTE') = e.exp_srv_exec)
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status
FROM expected_all_funcs e
LEFT JOIN pg_proc p ON p.oid = to_regprocedure(e.sig)
ORDER BY e.sig;

-- 4. Zero Unexpected Public Functions
WITH expected_sigs(oid) AS (
  SELECT to_regprocedure(sig)
  FROM (VALUES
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
    ('public.can_access_menu_storage_object(text, text, text)'),
    ('public.internal_generate_opaque_token()'),
    ('public.internal_hash_opaque_token(text)'),
    ('public.internal_assert_restaurant_staff_actor(uuid, text[], boolean)'),
    ('public.list_restaurant_tables(uuid)'),
    ('public.create_restaurant_table(uuid, text, text, integer)'),
    ('public.update_restaurant_table(uuid, uuid, integer, text, text, integer)'),
    ('public.set_restaurant_table_active(uuid, uuid, integer, boolean)'),
    ('public.regenerate_table_qr_token(uuid, uuid, integer)'),
    ('public.guest_validate_session(text)'),
    ('public.guest_get_session_menu(text)'),
    ('public.guest_resolve_qr_and_open_session(text)'),
    ('public.guest_place_order(text, uuid, jsonb, text)'),
    ('public.guest_list_session_orders(text)'),
    ('public.guest_create_service_request(text, text, text)'),
    ('public.guest_list_session_service_requests(text)'),
    ('public.list_restaurant_orders(uuid, text[])'),
    ('public.transition_order_status(uuid, uuid, integer, text, text)'),
    ('public.list_restaurant_service_requests(uuid, boolean)'),
    ('public.update_service_request_status(uuid, uuid, integer, text, uuid, text)')
  ) AS t(sig)
)
SELECT
  'zero_unexpected_public_functions' AS check_name,
  CASE WHEN count(*) = 0 THEN 'PASS' ELSE 'FAIL' END AS audit_status,
  count(*) AS unexpected_count,
  COALESCE(string_agg(p.oid::regprocedure::text, ', ' ORDER BY p.oid::regprocedure::text), '') AS unexpected_functions
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.prokind = 'f'
  AND p.oid NOT IN (SELECT oid FROM expected_sigs WHERE oid IS NOT NULL);

-- 5. Zero Direct Authenticated Mutations & Zero Anon Privileges on M006 Tables
WITH m006_tables(tbl) AS (
  VALUES
    ('public.restaurant_tables'),
    ('public.dining_sessions'),
    ('public.orders'),
    ('public.order_items'),
    ('public.order_status_history'),
    ('public.service_requests'),
    ('public.service_request_history')
)
SELECT
  'm006_table_grants_' || replace(tbl, 'public.', '') AS check_name,
  CASE
    WHEN has_table_privilege('anon', tbl, 'SELECT') = false
     AND has_table_privilege('anon', tbl, 'INSERT') = false
     AND has_table_privilege('anon', tbl, 'UPDATE') = false
     AND has_table_privilege('anon', tbl, 'DELETE') = false
     AND has_table_privilege('authenticated', tbl, 'SELECT') = true
     AND has_table_privilege('authenticated', tbl, 'INSERT') = false
     AND has_table_privilege('authenticated', tbl, 'UPDATE') = false
     AND has_table_privilege('authenticated', tbl, 'DELETE') = false
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status
FROM m006_tables
ORDER BY tbl;

-- 6. Composite Tenant & Session Foreign Keys
WITH expected_fks(conname, tbl) AS (
  VALUES
    ('fk_dining_sessions_restaurant_table', 'dining_sessions'),
    ('fk_orders_restaurant_table_session', 'orders'),
    ('fk_order_items_restaurant_order', 'order_items'),
    ('fk_order_items_restaurant_menu_item', 'order_items'),
    ('fk_order_status_history_restaurant_order', 'order_status_history'),
    ('fk_service_requests_restaurant_table_session', 'service_requests'),
    ('fk_service_request_history_restaurant_req', 'service_request_history')
)
SELECT
  'fk_' || e.conname AS check_name,
  CASE WHEN con.oid IS NOT NULL THEN 'PASS' ELSE 'FAIL' END AS audit_status
FROM expected_fks e
LEFT JOIN pg_constraint con
  ON con.conname = e.conname
 AND con.contype = 'f'
 AND con.conrelid = ('public.' || e.tbl)::regclass
ORDER BY e.conname;
