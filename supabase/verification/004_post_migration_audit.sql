-- ============================================================================
-- SmartServe — Post-Migration 004 Complete Current-Schema Security Audit
-- ============================================================================
-- READ-ONLY verification script for the complete M001 + M002 + M003 + M004 schema.
-- Preserves 001_post_migration_audit.sql, 002_post_migration_audit.sql, and
-- 003_post_migration_audit.sql unchanged as historical records.
--
-- Usage:
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/verification/004_post_migration_audit.sql
--
-- Every check compares actual catalog definitions against expected definitions
-- and emits explicit PASS / FAIL statuses (zero unverified inventory rows).
-- ============================================================================

-- 1. Full 31-Function Exact-Signature Verification Matrix (M001 + M002 + M003 + M004)
WITH expected_funcs(signature, category, expect_secdef, expect_auth_exec) AS (
  VALUES
    -- M001 (14 remaining after M002 dropped legacy 15-arg onboard RPC)
    ('public.is_restaurant_member(uuid)', 'M001 RLS helper', true, true),
    ('public.has_restaurant_role(uuid, text[])', 'M001 RLS helper', true, true),
    ('public.is_restaurant_admin(uuid)', 'M001 RLS helper', true, true),
    ('public.is_restaurant_owner(uuid)', 'M001 RLS helper', true, true),
    ('public.shares_restaurant_with(uuid)', 'M001 RLS helper', true, true),
    ('public.is_admin_of_member(uuid)', 'M001 RLS helper', true, true),
    ('public.get_restaurant_coworkers(uuid)', 'M001 RPC', true, true),
    ('public.leave_restaurant(uuid)', 'M001 RPC', true, true),
    ('public.validate_target_profile_active()', 'M001 Trigger (DEFINER)', true, false),
    ('public.guard_last_active_owner_on_member()', 'M001 Trigger (DEFINER)', true, false),
    ('public.guard_profile_no_active_memberships()', 'M001 Trigger (DEFINER)', true, false),
    ('public.guard_restaurant_reactivation()', 'M001 Trigger (DEFINER)', true, false),
    ('public.set_updated_at()', 'M001 Trigger (INVOKER)', false, false),
    ('public.enforce_restaurant_member_hierarchy()', 'M001 Trigger (INVOKER)', false, false),
    -- M002 (3)
    ('public.compute_onboarding_payload_hash(text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric)', 'M002 Internal helper', false, false),
    ('public.onboard_restaurant_owner(uuid, text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric)', 'M002 RPC', true, true),
    ('public.get_onboarding_request_status(uuid)', 'M002 RPC', true, true),
    -- M003 (12: 4 internal helpers + 8 SECURITY DEFINER RPCs)
    ('public.generate_invitation_token()', 'M003 Internal helper', false, false),
    ('public.hash_invitation_token(text)', 'M003 Internal helper', false, false),
    ('public.can_actor_manage_staff_role(text, text)', 'M003 Internal helper', false, false),
    ('public.assert_eligible_auth_account(uuid, boolean)', 'M003 Internal helper', false, false),
    ('public.create_restaurant_invitation(uuid, text, text)', 'M003 RPC', true, true),
    ('public.revoke_restaurant_invitation(uuid, uuid)', 'M003 RPC', true, true),
    ('public.replace_restaurant_invitation(uuid, uuid)', 'M003 RPC', true, true),
    ('public.accept_restaurant_invitation(text)', 'M003 RPC', true, true),
    ('public.get_restaurant_team(uuid)', 'M003 RPC', true, true),
    ('public.list_restaurant_invitations(uuid)', 'M003 RPC', true, true),
    ('public.update_restaurant_member_role(uuid, uuid, text)', 'M003 RPC', true, true),
    ('public.revoke_restaurant_member(uuid, uuid)', 'M003 RPC', true, true),
    -- M004 (2 SECURITY DEFINER RPCs)
    ('public.get_restaurant_dashboard_summary(uuid)', 'M004 RPC', true, true),
    ('public.update_restaurant_settings(uuid, integer, text, text, text, text, text, text, text, text, text, text, text, numeric)', 'M004 RPC', true, true)
),
resolved AS (
  SELECT
    e.signature,
    e.category,
    e.expect_secdef,
    e.expect_auth_exec,
    pg_catalog.to_regprocedure(e.signature) AS func_oid
  FROM expected_funcs AS e
),
evaluated AS (
  SELECT
    r.signature,
    r.category,
    r.func_oid IS NOT NULL AS exists_ok,
    CASE WHEN r.func_oid IS NOT NULL THEN pg_catalog.pg_get_userbyid(p.proowner) END AS owner_name,
    CASE WHEN r.func_oid IS NOT NULL THEN p.prosecdef END AS is_security_definer,
    CASE
      WHEN r.func_oid IS NOT NULL THEN EXISTS (
        SELECT 1
        FROM pg_catalog.unnest(COALESCE(p.proconfig, ARRAY[]::text[])) AS cfg
        WHERE cfg IN ('search_path=', 'search_path=""')
      )
    END AS has_empty_search_path,
    CASE
      WHEN r.func_oid IS NOT NULL THEN EXISTS (
        SELECT 1
        FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) AS acl
        WHERE acl.grantee = 0
          AND acl.privilege_type = 'EXECUTE'
      )
    END AS public_exec,
    CASE WHEN r.func_oid IS NOT NULL THEN pg_catalog.has_function_privilege('anon', r.func_oid, 'EXECUTE') END AS anon_exec,
    CASE WHEN r.func_oid IS NOT NULL THEN pg_catalog.has_function_privilege('authenticated', r.func_oid, 'EXECUTE') END AS auth_exec,
    r.expect_secdef,
    r.expect_auth_exec
  FROM resolved AS r
  LEFT JOIN pg_catalog.pg_proc AS p ON p.oid = r.func_oid
)
SELECT
  signature,
  category,
  exists_ok,
  owner_name,
  is_security_definer,
  has_empty_search_path,
  public_exec,
  anon_exec,
  auth_exec,
  CASE
    WHEN exists_ok
      AND owner_name = 'postgres'
      AND is_security_definer = expect_secdef
      AND has_empty_search_path = true
      AND public_exec = false
      AND anon_exec = false
      AND auth_exec = expect_auth_exec
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status
FROM evaluated
ORDER BY category, signature;

-- 2. Legacy 15-Arg Onboarding RPC Absence & Zero Unexpected Function Overloads
WITH expected_sigs(sig) AS (
  VALUES
    ('public.is_restaurant_member(uuid)'),
    ('public.has_restaurant_role(uuid, text[])'),
    ('public.is_restaurant_admin(uuid)'),
    ('public.is_restaurant_owner(uuid)'),
    ('public.shares_restaurant_with(uuid)'),
    ('public.is_admin_of_member(uuid)'),
    ('public.get_restaurant_coworkers(uuid)'),
    ('public.onboard_restaurant_owner(uuid, text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric)'),
    ('public.get_onboarding_request_status(uuid)'),
    ('public.leave_restaurant(uuid)'),
    ('public.validate_target_profile_active()'),
    ('public.guard_last_active_owner_on_member()'),
    ('public.guard_profile_no_active_memberships()'),
    ('public.guard_restaurant_reactivation()'),
    ('public.set_updated_at()'),
    ('public.enforce_restaurant_member_hierarchy()'),
    ('public.compute_onboarding_payload_hash(text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric)'),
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
    ('public.get_restaurant_dashboard_summary(uuid)'),
    ('public.update_restaurant_settings(uuid, integer, text, text, text, text, text, text, text, text, text, text, text, numeric)')
),
overloads AS (
  SELECT COUNT(*)::integer AS cnt
  FROM pg_catalog.pg_proc AS p
  JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname IN (
      'is_restaurant_member', 'has_restaurant_role', 'is_restaurant_admin',
      'is_restaurant_owner', 'shares_restaurant_with', 'is_admin_of_member',
      'get_restaurant_coworkers', 'onboard_restaurant_owner', 'get_onboarding_request_status',
      'leave_restaurant', 'validate_target_profile_active', 'guard_last_active_owner_on_member',
      'guard_profile_no_active_memberships', 'guard_restaurant_reactivation',
      'set_updated_at', 'enforce_restaurant_member_hierarchy',
      'compute_onboarding_payload_hash',
      'generate_invitation_token', 'hash_invitation_token',
      'can_actor_manage_staff_role', 'assert_eligible_auth_account',
      'create_restaurant_invitation', 'revoke_restaurant_invitation',
      'replace_restaurant_invitation', 'accept_restaurant_invitation',
      'get_restaurant_team', 'list_restaurant_invitations',
      'update_restaurant_member_role', 'revoke_restaurant_member',
      'get_restaurant_dashboard_summary', 'update_restaurant_settings'
    )
    AND p.oid NOT IN (
      SELECT pg_catalog.to_regprocedure(sig)
      FROM expected_sigs
      WHERE pg_catalog.to_regprocedure(sig) IS NOT NULL
    )
)
SELECT
  'legacy_onboard_and_no_overloads' AS check_name,
  pg_catalog.to_regprocedure(
    'public.onboard_restaurant_owner(text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric)'
  ) IS NULL AS legacy_removed,
  overloads.cnt AS unexpected_overload_count,
  CASE
    WHEN pg_catalog.to_regprocedure(
      'public.onboard_restaurant_owner(text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric)'
    ) IS NULL
      AND overloads.cnt = 0
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status
FROM overloads;

-- 3. Zero Unexpected SECURITY DEFINER Functions in public Schema (Expected: 0 rows)
SELECT
  p.oid::regprocedure::text AS unexpected_secdef_function,
  pg_catalog.pg_get_userbyid(p.proowner) AS owner_name,
  'FAIL' AS audit_status
FROM pg_catalog.pg_proc AS p
JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.prosecdef = true
  AND p.oid NOT IN (
    SELECT pg_catalog.to_regprocedure(sig)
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
      ('public.onboard_restaurant_owner(uuid, text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric)'),
      ('public.get_onboarding_request_status(uuid)'),
      ('public.create_restaurant_invitation(uuid, text, text)'),
      ('public.revoke_restaurant_invitation(uuid, uuid)'),
      ('public.replace_restaurant_invitation(uuid, uuid)'),
      ('public.accept_restaurant_invitation(text)'),
      ('public.get_restaurant_team(uuid)'),
      ('public.list_restaurant_invitations(uuid)'),
      ('public.update_restaurant_member_role(uuid, uuid, text)'),
      ('public.revoke_restaurant_member(uuid, uuid)'),
      ('public.get_restaurant_dashboard_summary(uuid)'),
      ('public.update_restaurant_settings(uuid, integer, text, text, text, text, text, text, text, text, text, text, text, numeric)')
    ) AS allowed_secdef(sig)
    WHERE pg_catalog.to_regprocedure(sig) IS NOT NULL
  );

-- 4. Exact 11-Table Inventory, RLS, Ownership & Table-Level Privilege Matrix
WITH expected_tables(relname, expect_auth_select, expect_auth_insert, expect_auth_update, expect_auth_delete) AS (
  VALUES
    ('restaurants',                      true,  false, false, false),
    ('profiles',                         true,  false, false, false),
    ('restaurant_members',               true,  false, false, false),
    ('onboarding_policy_settings',       false, false, false, false),
    ('account_onboarding_quotas',        false, false, false, false),
    ('restaurant_creation_ledger',       false, false, false, false),
    ('onboarding_idempotency_keys',      false, false, false, false),
    ('staff_invitation_policy_settings', false, false, false, false),
    ('staff_invitation_inviter_quotas',  false, false, false, false),
    ('restaurant_invitations',           false, false, false, false),
    ('restaurant_staff_audit_logs',      false, false, false, false)
)
SELECT
  e.relname AS table_name,
  c.oid IS NOT NULL AS exists_ok,
  CASE WHEN c.oid IS NOT NULL THEN pg_catalog.pg_get_userbyid(c.relowner) END AS owner_name,
  COALESCE(c.relrowsecurity, false) AS rls_enabled,
  CASE WHEN c.oid IS NOT NULL THEN
    EXISTS (
      SELECT 1
      FROM pg_catalog.aclexplode(COALESCE(c.relacl, pg_catalog.acldefault('r', c.relowner))) AS acl
      WHERE acl.grantee = 0
    )
  END AS public_has_priv,
  CASE WHEN c.oid IS NOT NULL THEN pg_catalog.has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE') END AS anon_has_any_priv,
  CASE WHEN c.oid IS NOT NULL THEN pg_catalog.has_table_privilege('authenticated', c.oid, 'SELECT') END AS auth_select,
  CASE WHEN c.oid IS NOT NULL THEN pg_catalog.has_table_privilege('authenticated', c.oid, 'INSERT') END AS auth_insert,
  CASE WHEN c.oid IS NOT NULL THEN pg_catalog.has_table_privilege('authenticated', c.oid, 'UPDATE') END AS auth_update,
  CASE WHEN c.oid IS NOT NULL THEN pg_catalog.has_table_privilege('authenticated', c.oid, 'DELETE') END AS auth_delete,
  CASE
    WHEN c.oid IS NOT NULL
      AND pg_catalog.pg_get_userbyid(c.relowner) = 'postgres'
      AND c.relrowsecurity = true
      AND NOT EXISTS (
        SELECT 1
        FROM pg_catalog.aclexplode(COALESCE(c.relacl, pg_catalog.acldefault('r', c.relowner))) AS acl
        WHERE acl.grantee = 0
      )
      AND pg_catalog.has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE') = false
      AND pg_catalog.has_table_privilege('authenticated', c.oid, 'SELECT') = e.expect_auth_select
      AND pg_catalog.has_table_privilege('authenticated', c.oid, 'INSERT') = e.expect_auth_insert
      AND pg_catalog.has_table_privilege('authenticated', c.oid, 'UPDATE') = e.expect_auth_update
      AND pg_catalog.has_table_privilege('authenticated', c.oid, 'DELETE') = e.expect_auth_delete
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status
FROM expected_tables AS e
LEFT JOIN pg_catalog.pg_class AS c
  ON c.relname = e.relname
 AND c.relnamespace = 'public'::regnamespace
 AND c.relkind = 'r'
ORDER BY e.relname;

-- 4b. Zero Unexpected Application Tables in public Schema (Expected: 0 rows)
SELECT
  c.relname AS unexpected_table,
  'FAIL' AS audit_status
FROM pg_catalog.pg_class AS c
JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relkind = 'r'
  AND c.relname NOT IN (
    'restaurants', 'profiles', 'restaurant_members',
    'onboarding_policy_settings', 'account_onboarding_quotas',
    'restaurant_creation_ledger', 'onboarding_idempotency_keys',
    'staff_invitation_policy_settings', 'staff_invitation_inviter_quotas',
    'restaurant_invitations', 'restaurant_staff_audit_logs'
  );

-- 5. Explicit Column-Level Privilege Audit (All 8 Internal Tables + Core Tables)
SELECT
  'internal_tables_zero_column_privs' AS check_name,
  COUNT(*)::integer AS unauthorized_column_grant_count,
  CASE WHEN COUNT(*) = 0 THEN 'PASS' ELSE 'FAIL' END AS audit_status
FROM pg_catalog.pg_attribute AS a
JOIN pg_catalog.pg_class AS c ON c.oid = a.attrelid
JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN (
    'onboarding_policy_settings',
    'account_onboarding_quotas',
    'restaurant_creation_ledger',
    'onboarding_idempotency_keys',
    'staff_invitation_policy_settings',
    'staff_invitation_inviter_quotas',
    'restaurant_invitations',
    'restaurant_staff_audit_logs'
  )
  AND a.attnum > 0
  AND NOT a.attisdropped
  AND (
    pg_catalog.has_column_privilege('anon', c.oid, a.attnum, 'SELECT,INSERT,UPDATE')
    OR pg_catalog.has_column_privilege('authenticated', c.oid, a.attnum, 'SELECT,INSERT,UPDATE')
    OR (
      a.attacl IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM pg_catalog.aclexplode(a.attacl) AS acl
        WHERE acl.grantee = 0
      )
    )
  );

SELECT
  'restaurants_and_members_zero_direct_column_mutations' AS check_name,
  COUNT(*)::integer AS unauthorized_mutation_column_count,
  CASE WHEN COUNT(*) = 0 THEN 'PASS' ELSE 'FAIL' END AS audit_status
FROM pg_catalog.pg_attribute AS a
WHERE a.attrelid IN ('public.restaurants'::regclass, 'public.restaurant_members'::regclass)
  AND a.attnum > 0
  AND NOT a.attisdropped
  AND (
    pg_catalog.has_column_privilege('authenticated', a.attrelid, a.attnum, 'INSERT,UPDATE')
    OR pg_catalog.has_column_privilege('anon', a.attrelid, a.attnum, 'SELECT,INSERT,UPDATE')
    OR (
      a.attacl IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM pg_catalog.aclexplode(a.attacl) AS acl
        WHERE acl.grantee = 0
      )
    )
  );

SELECT
  'core_tables_exact_column_restrictions_m004' AS check_name,
  (
    pg_catalog.has_table_privilege('authenticated', 'public.restaurant_members', 'SELECT')
    AND NOT pg_catalog.has_table_privilege('authenticated', 'public.restaurant_members', 'INSERT,UPDATE,DELETE')
    AND pg_catalog.has_table_privilege('authenticated', 'public.restaurants', 'SELECT')
    AND NOT pg_catalog.has_table_privilege('authenticated', 'public.restaurants', 'INSERT,UPDATE,DELETE')
    AND NOT pg_catalog.has_column_privilege('authenticated', 'public.restaurants', 'name', 'UPDATE')
    AND NOT pg_catalog.has_column_privilege('authenticated', 'public.restaurants', 'settings_version', 'UPDATE')
    AND NOT pg_catalog.has_column_privilege('authenticated', 'public.profiles', 'is_active', 'UPDATE')
    AND NOT pg_catalog.has_column_privilege('authenticated', 'public.profiles', 'last_login_at', 'UPDATE')
    AND pg_catalog.has_column_privilege('authenticated', 'public.profiles', 'full_name', 'UPDATE')
    AND pg_catalog.has_column_privilege('authenticated', 'public.profiles', 'phone', 'UPDATE')
    AND NOT pg_catalog.has_table_privilege('authenticated', 'public.profiles', 'INSERT,DELETE')
  ) AS restrictions_ok,
  CASE
    WHEN (
      pg_catalog.has_table_privilege('authenticated', 'public.restaurant_members', 'SELECT')
      AND NOT pg_catalog.has_table_privilege('authenticated', 'public.restaurant_members', 'INSERT,UPDATE,DELETE')
      AND pg_catalog.has_table_privilege('authenticated', 'public.restaurants', 'SELECT')
      AND NOT pg_catalog.has_table_privilege('authenticated', 'public.restaurants', 'INSERT,UPDATE,DELETE')
      AND NOT pg_catalog.has_column_privilege('authenticated', 'public.restaurants', 'name', 'UPDATE')
      AND NOT pg_catalog.has_column_privilege('authenticated', 'public.restaurants', 'settings_version', 'UPDATE')
      AND NOT pg_catalog.has_column_privilege('authenticated', 'public.profiles', 'is_active', 'UPDATE')
      AND NOT pg_catalog.has_column_privilege('authenticated', 'public.profiles', 'last_login_at', 'UPDATE')
      AND pg_catalog.has_column_privilege('authenticated', 'public.profiles', 'full_name', 'UPDATE')
      AND pg_catalog.has_column_privilege('authenticated', 'public.profiles', 'phone', 'UPDATE')
      AND NOT pg_catalog.has_table_privilege('authenticated', 'public.profiles', 'INSERT,DELETE')
    )
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status;

-- 6. Exact RLS Policies Matrix (Expected: 4 exact policies, 0 unexpected, 0 obsolete)
WITH expected_policies(tablename, policyname, expected_cmd, expected_qual_substr, expected_with_check_substr) AS (
  VALUES
    ('profiles',           'profiles_select_self_or_admin',            'SELECT', 'is_admin_of_member',   NULL),
    ('profiles',           'profiles_update_self',                     'UPDATE', 'is_active = true',     'is_active = true'),
    ('restaurant_members', 'restaurant_members_select_self_or_tenant', 'SELECT', 'is_restaurant_member', NULL),
    ('restaurants',        'restaurants_select_member',                'SELECT', 'is_restaurant_member', NULL)
)
SELECT
  e.tablename,
  e.policyname,
  p.cmd AS actual_cmd,
  p.roles AS actual_roles,
  p.qual AS actual_qual,
  p.with_check AS actual_with_check,
  CASE
    WHEN p.policyname IS NOT NULL
      AND p.cmd = e.expected_cmd
      AND p.roles = ARRAY['authenticated']::name[]
      AND (e.expected_qual_substr IS NULL OR COALESCE(p.qual, '') LIKE '%' || e.expected_qual_substr || '%')
      AND (e.expected_with_check_substr IS NULL OR COALESCE(p.with_check, '') LIKE '%' || e.expected_with_check_substr || '%')
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status
FROM expected_policies AS e
LEFT JOIN pg_catalog.pg_policies AS p
  ON p.schemaname = 'public'
 AND p.tablename = e.tablename
 AND p.policyname = e.policyname
ORDER BY e.tablename, e.policyname;

SELECT
  'rls_policy_exact_count_and_no_extra_m004' AS check_name,
  COUNT(*)::integer AS actual_count,
  4 AS expected_count,
  CASE
    WHEN COUNT(*) = 4
      AND NOT EXISTS (
        SELECT 1
        FROM pg_catalog.pg_policies AS p
        WHERE p.schemaname = 'public'
          AND (p.tablename, p.policyname) NOT IN (
            ('profiles',           'profiles_select_self_or_admin'),
            ('profiles',           'profiles_update_self'),
            ('restaurant_members', 'restaurant_members_select_self_or_tenant'),
            ('restaurants',        'restaurants_select_member')
          )
      )
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status
FROM pg_catalog.pg_policies
WHERE schemaname = 'public';

-- 7. Exact Triggers Matrix (Expected: 13 exact enabled 'O' triggers, 0 missing, 0 unexpected)
WITH expected_triggers(table_name, trigger_name, expected_func) AS (
  VALUES
    ('account_onboarding_quotas',        'trg_01_account_onboarding_quotas_updated_at',        'set_updated_at'),
    ('onboarding_policy_settings',       'trg_01_onboarding_policy_settings_updated_at',       'set_updated_at'),
    ('profiles',                         'trg_10_profiles_block_with_active_memberships',      'guard_profile_no_active_memberships'),
    ('profiles',                         'trg_20_profiles_set_updated_at',                     'set_updated_at'),
    ('restaurant_invitations',           'trg_01_restaurant_invitations_updated_at',           'set_updated_at'),
    ('restaurant_members',               'trg_10_restaurant_members_enforce_hierarchy',        'enforce_restaurant_member_hierarchy'),
    ('restaurant_members',               'trg_20_restaurant_members_validate_target_profile',  'validate_target_profile_active'),
    ('restaurant_members',               'trg_30_restaurant_members_last_owner',               'guard_last_active_owner_on_member'),
    ('restaurant_members',               'trg_40_restaurant_members_set_updated_at',           'set_updated_at'),
    ('restaurants',                      'trg_10_restaurants_guard_reactivation',              'guard_restaurant_reactivation'),
    ('restaurants',                      'trg_20_restaurants_set_updated_at',                  'set_updated_at'),
    ('staff_invitation_inviter_quotas',  'trg_01_staff_invitation_inviter_quotas_updated_at',  'set_updated_at'),
    ('staff_invitation_policy_settings', 'trg_01_staff_invitation_policy_settings_updated_at', 'set_updated_at')
)
SELECT
  e.table_name,
  e.trigger_name,
  t.tgenabled AS enabled_state,
  p.proname AS actual_func,
  pg_catalog.pg_get_triggerdef(t.oid) AS trigger_def,
  CASE
    WHEN t.tgname IS NOT NULL
      AND t.tgenabled = 'O'
      AND p.proname = e.expected_func
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status
FROM expected_triggers AS e
LEFT JOIN pg_catalog.pg_class AS c
  ON c.relname = e.table_name
 AND c.relnamespace = 'public'::regnamespace
LEFT JOIN pg_catalog.pg_trigger AS t
  ON t.tgrelid = c.oid
 AND t.tgname = e.trigger_name
 AND NOT t.tgisinternal
LEFT JOIN pg_catalog.pg_proc AS p
  ON p.oid = t.tgfoid
ORDER BY e.table_name, e.trigger_name;

SELECT
  'trigger_exact_count' AS check_name,
  COUNT(*)::integer AS actual_count,
  13 AS expected_count,
  CASE WHEN COUNT(*) = 13 THEN 'PASS' ELSE 'FAIL' END AS audit_status
FROM pg_catalog.pg_trigger AS t
JOIN pg_catalog.pg_class AS c ON c.oid = t.tgrelid
JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND NOT t.tgisinternal;

-- 8. Primary Keys, Foreign Keys (Exact Columns & ON DELETE Rules), Constraints & Indexes
SELECT
  'primary_keys_count' AS check_name,
  COUNT(*)::integer AS actual_count,
  11 AS expected_count,
  CASE WHEN COUNT(*) = 11 THEN 'PASS' ELSE 'FAIL' END AS audit_status
FROM pg_catalog.pg_constraint AS con
JOIN pg_catalog.pg_class AS c ON c.oid = con.conrelid
JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND con.contype = 'p';

WITH expected_fks(table_name, src_col, ref_schema, ref_table, ref_col, expected_on_delete) AS (
  VALUES
    ('profiles',                        'id',                        'auth',   'users',                  'id', 'c'),
    ('restaurant_members',              'restaurant_id',             'public', 'restaurants',            'id', 'c'),
    ('restaurant_members',              'user_id',                   'public', 'profiles',               'id', 'c'),
    ('account_onboarding_quotas',       'user_id',                   'auth',   'users',                  'id', 'c'),
    ('restaurant_creation_ledger',      'user_id',                   'auth',   'users',                  'id', 'c'),
    ('restaurant_creation_ledger',      'restaurant_id',             'public', 'restaurants',            'id', 'n'),
    ('onboarding_idempotency_keys',     'user_id',                   'auth',   'users',                  'id', 'c'),
    ('onboarding_idempotency_keys',     'restaurant_id',             'public', 'restaurants',            'id', 'n'),
    ('staff_invitation_inviter_quotas', 'user_id',                   'auth',   'users',                  'id', 'c'),
    ('restaurant_invitations',          'restaurant_id',             'public', 'restaurants',            'id', 'c'),
    ('restaurant_invitations',          'invited_by',                'auth',   'users',                  'id', 'n'),
    ('restaurant_invitations',          'replaced_by_invitation_id', 'public', 'restaurant_invitations', 'id', 'n'),
    ('restaurant_staff_audit_logs',     'restaurant_id',             'public', 'restaurants',            'id', 'c'),
    ('restaurant_staff_audit_logs',     'actor_user_id',             'auth',   'users',                  'id', 'n'),
    ('restaurant_staff_audit_logs',     'target_user_id',            'auth',   'users',                  'id', 'n'),
    ('restaurant_staff_audit_logs',     'target_membership_id',      'public', 'restaurant_members',     'id', 'n'),
    ('restaurant_staff_audit_logs',     'target_invitation_id',      'public', 'restaurant_invitations', 'id', 'n')
)
SELECT
  e.table_name,
  e.src_col,
  e.ref_schema || '.' || e.ref_table || '(' || e.ref_col || ')' AS references_target,
  e.expected_on_delete,
  EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint AS con
    JOIN pg_catalog.pg_class AS c ON c.oid = con.conrelid
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_class AS rc ON rc.oid = con.confrelid
    JOIN pg_catalog.pg_namespace AS rn ON rn.oid = rc.relnamespace
    JOIN pg_catalog.pg_attribute AS sa ON sa.attrelid = c.oid AND sa.attnum = con.conkey[1]
    JOIN pg_catalog.pg_attribute AS ra ON ra.attrelid = rc.oid AND ra.attnum = con.confkey[1]
    WHERE n.nspname = 'public'
      AND c.relname = e.table_name
      AND con.contype = 'f'
      AND sa.attname = e.src_col
      AND rn.nspname = e.ref_schema
      AND rc.relname = e.ref_table
      AND ra.attname = e.ref_col
      AND con.confdeltype = e.expected_on_delete
  ) AS fk_rule_ok,
  CASE
    WHEN EXISTS (
      SELECT 1
      FROM pg_catalog.pg_constraint AS con
      JOIN pg_catalog.pg_class AS c ON c.oid = con.conrelid
      JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
      JOIN pg_catalog.pg_class AS rc ON rc.oid = con.confrelid
      JOIN pg_catalog.pg_namespace AS rn ON rn.oid = rc.relnamespace
      JOIN pg_catalog.pg_attribute AS sa ON sa.attrelid = c.oid AND sa.attnum = con.conkey[1]
      JOIN pg_catalog.pg_attribute AS ra ON ra.attrelid = rc.oid AND ra.attnum = con.confkey[1]
      WHERE n.nspname = 'public'
        AND c.relname = e.table_name
        AND con.contype = 'f'
        AND sa.attname = e.src_col
        AND rn.nspname = e.ref_schema
        AND rc.relname = e.ref_table
        AND ra.attname = e.ref_col
        AND con.confdeltype = e.expected_on_delete
    )
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status
FROM expected_fks AS e
ORDER BY e.table_name, e.src_col;

-- 8b. Migration 004 settings_version Column & Updated Audit Action Constraint
SELECT
  'restaurants_settings_version_and_audit_action_m004' AS check_name,
  EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'restaurants'
      AND column_name = 'settings_version'
      AND data_type = 'integer'
      AND is_nullable = 'NO'
      AND column_default = '1'
  ) AS settings_version_col_ok,
  EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.restaurants'::regclass
      AND conname = 'chk_restaurants_settings_version_positive'
      AND contype = 'c'
      AND pg_catalog.pg_get_constraintdef(oid) LIKE '%settings_version >= 1%'
  ) AS settings_version_check_ok,
  EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.restaurant_staff_audit_logs'::regclass
      AND conname = 'restaurant_staff_audit_logs_action_check'
      AND contype = 'c'
      AND pg_catalog.pg_get_constraintdef(oid) LIKE '%restaurant_settings_updated%'
  ) AS audit_action_check_ok,
  CASE
    WHEN EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'restaurants'
        AND column_name = 'settings_version'
        AND data_type = 'integer'
        AND is_nullable = 'NO'
        AND column_default = '1'
    )
    AND EXISTS (
      SELECT 1
      FROM pg_catalog.pg_constraint
      WHERE conrelid = 'public.restaurants'::regclass
        AND conname = 'chk_restaurants_settings_version_positive'
        AND contype = 'c'
        AND pg_catalog.pg_get_constraintdef(oid) LIKE '%settings_version >= 1%'
    )
    AND EXISTS (
      SELECT 1
      FROM pg_catalog.pg_constraint
      WHERE conrelid = 'public.restaurant_staff_audit_logs'::regclass
        AND conname = 'restaurant_staff_audit_logs_action_check'
        AND contype = 'c'
        AND pg_catalog.pg_get_constraintdef(oid) LIKE '%restaurant_settings_updated%'
    )
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status;

-- 8c. Required Unique Constraints, Check Constraints & Index Definitions / Predicates
SELECT
  'required_unique_check_and_index_objects' AS check_name,
  (
    EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'uq_restaurants_slug' AND contype = 'u')
    AND EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'uq_restaurant_members_restaurant_user' AND contype = 'u')
    AND EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'uq_restaurant_creation_ledger_user_request' AND contype = 'u')
    AND EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'restaurant_invitations_token_hash_key' AND contype = 'u')
    AND EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'chk_restaurants_supported_currency' AND contype = 'c')
    AND EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'chk_restaurant_invitations_mutually_exclusive_terminal' AND contype = 'c')
    AND EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'chk_restaurant_invitations_accepted_after_created' AND contype = 'c')
    AND EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'chk_restaurant_invitations_revoked_after_created' AND contype = 'c')
    AND EXISTS (
      SELECT 1 FROM pg_catalog.pg_indexes
      WHERE schemaname = 'public'
        AND indexname = 'uq_restaurant_invitations_open_email'
        AND indexdef LIKE '%UNIQUE INDEX%'
        AND indexdef LIKE '%accepted_at IS NULL%'
        AND indexdef LIKE '%revoked_at IS NULL%'
        AND indexdef LIKE '%superseded_at IS NULL%'
    )
    AND EXISTS (
      SELECT 1 FROM pg_catalog.pg_indexes
      WHERE schemaname = 'public' AND indexname = 'idx_restaurant_invitations_restaurant_created'
    )
    AND EXISTS (
      SELECT 1 FROM pg_catalog.pg_indexes
      WHERE schemaname = 'public'
        AND indexname = 'idx_restaurant_invitations_inviter_created'
        AND indexdef LIKE '%invited_by IS NOT NULL%'
    )
    AND EXISTS (
      SELECT 1 FROM pg_catalog.pg_indexes
      WHERE schemaname = 'public' AND indexname = 'idx_restaurant_staff_audit_logs_restaurant_created'
    )
    AND EXISTS (
      SELECT 1 FROM pg_catalog.pg_indexes
      WHERE schemaname = 'public'
        AND indexname = 'idx_restaurant_members_active_user'
        AND indexdef LIKE '%is_active = true%'
    )
    AND EXISTS (
      SELECT 1 FROM pg_catalog.pg_indexes
      WHERE schemaname = 'public'
        AND indexname = 'idx_restaurant_members_active_restaurant_role'
        AND indexdef LIKE '%is_active = true%'
    )
    AND pg_catalog.to_regclass('public.idx_restaurant_creation_ledger_user_created_at') IS NOT NULL
  ) AS all_present,
  CASE
    WHEN (
      EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'uq_restaurants_slug' AND contype = 'u')
      AND EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'uq_restaurant_members_restaurant_user' AND contype = 'u')
      AND EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'uq_restaurant_creation_ledger_user_request' AND contype = 'u')
      AND EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'restaurant_invitations_token_hash_key' AND contype = 'u')
      AND EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'chk_restaurants_supported_currency' AND contype = 'c')
      AND EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'chk_restaurant_invitations_mutually_exclusive_terminal' AND contype = 'c')
      AND EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'chk_restaurant_invitations_accepted_after_created' AND contype = 'c')
      AND EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'chk_restaurant_invitations_revoked_after_created' AND contype = 'c')
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_indexes
        WHERE schemaname = 'public'
          AND indexname = 'uq_restaurant_invitations_open_email'
          AND indexdef LIKE '%UNIQUE INDEX%'
          AND indexdef LIKE '%accepted_at IS NULL%'
          AND indexdef LIKE '%revoked_at IS NULL%'
          AND indexdef LIKE '%superseded_at IS NULL%'
      )
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_indexes
        WHERE schemaname = 'public' AND indexname = 'idx_restaurant_invitations_restaurant_created'
      )
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_indexes
        WHERE schemaname = 'public'
          AND indexname = 'idx_restaurant_invitations_inviter_created'
          AND indexdef LIKE '%invited_by IS NOT NULL%'
      )
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_indexes
        WHERE schemaname = 'public' AND indexname = 'idx_restaurant_staff_audit_logs_restaurant_created'
      )
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_indexes
        WHERE schemaname = 'public'
          AND indexname = 'idx_restaurant_members_active_user'
          AND indexdef LIKE '%is_active = true%'
      )
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_indexes
        WHERE schemaname = 'public'
          AND indexname = 'idx_restaurant_members_active_restaurant_role'
          AND indexdef LIKE '%is_active = true%'
      )
      AND pg_catalog.to_regclass('public.idx_restaurant_creation_ledger_user_created_at') IS NOT NULL
    )
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status;

-- 9. Unchanged Default Provisional Policy Settings (M002 Onboarding + M003 Staff Invitations)
SELECT
  'm002_onboarding_policy_defaults' AS check_name,
  max_lifetime_creations,
  max_rolling_creations,
  rolling_window_seconds,
  CASE
    WHEN max_lifetime_creations = 3
      AND max_rolling_creations = 2
      AND rolling_window_seconds = 86400
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status
FROM public.onboarding_policy_settings
WHERE id = true;

SELECT
  'm003_staff_invitation_policy_defaults' AS check_name,
  default_expiry_hours,
  max_pending_per_restaurant,
  max_creations_per_inviter_window,
  inviter_window_seconds,
  CASE
    WHEN default_expiry_hours = 72
      AND max_pending_per_restaurant = 25
      AND max_creations_per_inviter_window = 10
      AND inviter_window_seconds = 3600
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status
FROM public.staff_invitation_policy_settings
WHERE id = true;
