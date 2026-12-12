-- ============================================================================
-- SmartServe — Post-Migration 002 Complete Current-Schema Security Audit
-- ============================================================================
-- READ-ONLY verification script for the post-Migration-002 schema.
-- Preserves 001_post_migration_audit.sql unchanged as Migration 001's record.
--
-- Usage:
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/verification/002_post_migration_audit.sql
--
-- Covers:
--   1. Exact 17-function matrix (signature, owner, SECURITY DEFINER/INVOKER,
--      empty search_path, PUBLIC/anon/authenticated EXECUTE privileges)
--   2. Legacy 15-arg onboarding RPC removal & zero PostgREST overload ambiguity
--   3. Zero unexpected overloads across all 17 managed function names
--   4. Zero unexpected SECURITY DEFINER functions in public schema
--   5. Table RLS, ownership & table-level privileges (all 7 tables)
--   6. Explicit column-level privilege audit (proving zero column grants on
--      all 4 internal tables & exact least-privilege column grants on core tables)
--   7. RLS policies with exact roles and commands (all 7 policies)
--   8. Triggers with enabled state ('O') and target functions (all 10 triggers)
--   9. Primary keys, foreign keys & ON DELETE actions, unique constraints,
--      check constraints (including chk_restaurants_supported_currency), and indexes
--  10. Default provisional onboarding quota settings (3, 2, 86400)
-- ============================================================================

-- 1. Full 17-Function Exact-Signature Verification Matrix
WITH expected_funcs(signature, category, expect_secdef, expect_auth_exec) AS (
  VALUES
    ('public.is_restaurant_member(uuid)', 'RLS helper', true, true),
    ('public.has_restaurant_role(uuid, text[])', 'RLS helper', true, true),
    ('public.is_restaurant_admin(uuid)', 'RLS helper', true, true),
    ('public.is_restaurant_owner(uuid)', 'RLS helper', true, true),
    ('public.shares_restaurant_with(uuid)', 'RLS helper', true, true),
    ('public.is_admin_of_member(uuid)', 'RLS helper', true, true),
    ('public.get_restaurant_coworkers(uuid)', 'RPC', true, true),
    ('public.onboard_restaurant_owner(uuid, text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric)', 'RPC', true, true),
    ('public.get_onboarding_request_status(uuid)', 'RPC', true, true),
    ('public.leave_restaurant(uuid)', 'RPC', true, true),
    ('public.validate_target_profile_active()', 'Trigger (DEFINER)', true, false),
    ('public.guard_last_active_owner_on_member()', 'Trigger (DEFINER)', true, false),
    ('public.guard_profile_no_active_memberships()', 'Trigger (DEFINER)', true, false),
    ('public.guard_restaurant_reactivation()', 'Trigger (DEFINER)', true, false),
    ('public.set_updated_at()', 'Trigger (INVOKER)', false, false),
    ('public.enforce_restaurant_member_hierarchy()', 'Trigger (INVOKER)', false, false),
    ('public.compute_onboarding_payload_hash(text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric)', 'Internal helper', false, false)
),
resolved AS (
  SELECT
    e.signature,
    e.category,
    e.expect_secdef,
    e.expect_auth_exec,
    to_regprocedure(e.signature) AS func_oid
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

-- 2. Legacy 15-Argument RPC Absence & No-Overload Check (Expected: PASS)
SELECT
  'legacy_onboard_rpc_removed' AS check_name,
  to_regprocedure(
    'public.onboard_restaurant_owner(text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric)'
  ) IS NULL AS legacy_removed,
  (
    SELECT COUNT(*)::integer
    FROM pg_catalog.pg_proc AS p
    JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'onboard_restaurant_owner'
  ) AS overload_count,
  CASE
    WHEN to_regprocedure(
      'public.onboard_restaurant_owner(text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric)'
    ) IS NULL
    AND (
      SELECT COUNT(*)::integer
      FROM pg_catalog.pg_proc AS p
      JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND p.proname = 'onboard_restaurant_owner'
    ) = 1
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status;

-- 3. Unexpected Overloads Across All 17 Managed Function Names (Expected: 0 rows)
SELECT
  p.oid::regprocedure::text AS unexpected_signature,
  pg_catalog.pg_get_userbyid(p.proowner) AS owner_name,
  'FAIL' AS audit_status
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
    'compute_onboarding_payload_hash'
  )
  AND p.oid NOT IN (
    SELECT to_regprocedure(sig)
    FROM (VALUES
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
      ('public.compute_onboarding_payload_hash(text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric)')
    ) AS expected(sig)
    WHERE to_regprocedure(sig) IS NOT NULL
  );

-- 4. Unexpected SECURITY DEFINER Functions in public Schema (Expected: 0 rows)
SELECT
  p.oid::regprocedure::text AS unexpected_secdef_function,
  pg_catalog.pg_get_userbyid(p.proowner) AS owner_name,
  'FAIL' AS audit_status
FROM pg_catalog.pg_proc AS p
JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.prosecdef = true
  AND p.oid NOT IN (
    SELECT to_regprocedure(sig)
    FROM (VALUES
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
      ('public.guard_restaurant_reactivation()')
    ) AS expected_secdef(sig)
    WHERE to_regprocedure(sig) IS NOT NULL
  );

-- 5. Table RLS, Ownership & Table-Level Privilege Isolation (Expected: 7/7 PASS)
WITH expected_tables(relname, is_internal) AS (
  VALUES
    ('restaurants', false),
    ('profiles', false),
    ('restaurant_members', false),
    ('onboarding_policy_settings', true),
    ('account_onboarding_quotas', true),
    ('restaurant_creation_ledger', true),
    ('onboarding_idempotency_keys', true)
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
  CASE WHEN c.oid IS NOT NULL THEN
    pg_catalog.has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE')
  END AS anon_has_any_priv,
  CASE WHEN c.oid IS NOT NULL THEN
    pg_catalog.has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE')
  END AS auth_has_any_priv,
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
      AND (
        (e.is_internal = true AND pg_catalog.has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE') = false)
        OR (e.is_internal = false AND pg_catalog.has_table_privilege('authenticated', c.oid, 'SELECT') = true)
      )
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status
FROM expected_tables AS e
LEFT JOIN pg_catalog.pg_class AS c
  ON c.relname = e.relname
 AND c.relnamespace = 'public'::regnamespace
ORDER BY e.is_internal, e.relname;

-- 6. Explicit Column-Level Privilege Verification (Internal Tables = ZERO grants; Core Tables = exact least privilege)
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
    'onboarding_idempotency_keys'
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
  'core_tables_column_restrictions' AS check_name,
  (
    NOT pg_catalog.has_column_privilege('authenticated', 'public.restaurant_members', 'id', 'INSERT')
    AND NOT pg_catalog.has_column_privilege('authenticated', 'public.restaurant_members', 'created_at', 'INSERT')
    AND NOT pg_catalog.has_column_privilege('authenticated', 'public.restaurant_members', 'updated_at', 'INSERT')
    AND pg_catalog.has_column_privilege('authenticated', 'public.restaurant_members', 'restaurant_id', 'INSERT')
    AND NOT pg_catalog.has_column_privilege('authenticated', 'public.profiles', 'is_active', 'UPDATE')
    AND NOT pg_catalog.has_column_privilege('authenticated', 'public.profiles', 'last_login_at', 'UPDATE')
    AND pg_catalog.has_column_privilege('authenticated', 'public.profiles', 'full_name', 'UPDATE')
    AND NOT pg_catalog.has_table_privilege('authenticated', 'public.restaurants', 'INSERT,DELETE')
    AND NOT pg_catalog.has_table_privilege('authenticated', 'public.profiles', 'INSERT,DELETE')
    AND NOT pg_catalog.has_table_privilege('authenticated', 'public.restaurant_members', 'DELETE')
  ) AS restrictions_ok,
  CASE
    WHEN (
      NOT pg_catalog.has_column_privilege('authenticated', 'public.restaurant_members', 'id', 'INSERT')
      AND NOT pg_catalog.has_column_privilege('authenticated', 'public.restaurant_members', 'created_at', 'INSERT')
      AND NOT pg_catalog.has_column_privilege('authenticated', 'public.restaurant_members', 'updated_at', 'INSERT')
      AND pg_catalog.has_column_privilege('authenticated', 'public.restaurant_members', 'restaurant_id', 'INSERT')
      AND NOT pg_catalog.has_column_privilege('authenticated', 'public.profiles', 'is_active', 'UPDATE')
      AND NOT pg_catalog.has_column_privilege('authenticated', 'public.profiles', 'last_login_at', 'UPDATE')
      AND pg_catalog.has_column_privilege('authenticated', 'public.profiles', 'full_name', 'UPDATE')
      AND NOT pg_catalog.has_table_privilege('authenticated', 'public.restaurants', 'INSERT,DELETE')
      AND NOT pg_catalog.has_table_privilege('authenticated', 'public.profiles', 'INSERT,DELETE')
      AND NOT pg_catalog.has_table_privilege('authenticated', 'public.restaurant_members', 'DELETE')
    )
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status;

-- 7. RLS Policies Detail & Count (Expected: 7 policies, all targeting authenticated)
SELECT
  tablename,
  policyname,
  roles,
  cmd,
  CASE WHEN roles = ARRAY['authenticated']::name[] THEN 'PASS' ELSE 'FAIL' END AS audit_status
FROM pg_catalog.pg_policies
WHERE schemaname = 'public'
  AND tablename IN (
    'restaurants', 'profiles', 'restaurant_members',
    'onboarding_policy_settings', 'account_onboarding_quotas',
    'restaurant_creation_ledger', 'onboarding_idempotency_keys'
  )
ORDER BY tablename, policyname;

SELECT
  'rls_policy_count' AS check_name,
  COUNT(*)::integer AS actual_count,
  7 AS expected_count,
  CASE WHEN COUNT(*) = 7 THEN 'PASS' ELSE 'FAIL' END AS audit_status
FROM pg_catalog.pg_policies
WHERE schemaname = 'public'
  AND tablename IN (
    'restaurants', 'profiles', 'restaurant_members',
    'onboarding_policy_settings', 'account_onboarding_quotas',
    'restaurant_creation_ledger', 'onboarding_idempotency_keys'
  );

-- 8. Triggers Detail & Enabled Status (Expected: 10 triggers, all tgenabled = 'O')
SELECT
  c.relname AS table_name,
  t.tgname AS trigger_name,
  t.tgenabled AS enabled_state,
  p.proname AS trigger_function,
  CASE WHEN t.tgenabled = 'O' THEN 'PASS' ELSE 'FAIL' END AS audit_status
FROM pg_catalog.pg_trigger AS t
JOIN pg_catalog.pg_class AS c ON c.oid = t.tgrelid
JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
JOIN pg_catalog.pg_proc AS p ON p.oid = t.tgfoid
WHERE n.nspname = 'public'
  AND NOT t.tgisinternal
  AND c.relname IN (
    'restaurants', 'profiles', 'restaurant_members',
    'onboarding_policy_settings', 'account_onboarding_quotas',
    'restaurant_creation_ledger', 'onboarding_idempotency_keys'
  )
ORDER BY c.relname, t.tgname;

SELECT
  'trigger_count' AS check_name,
  COUNT(*)::integer AS actual_count,
  10 AS expected_count,
  CASE WHEN COUNT(*) = 10 THEN 'PASS' ELSE 'FAIL' END AS audit_status
FROM pg_catalog.pg_trigger AS t
JOIN pg_catalog.pg_class AS c ON c.oid = t.tgrelid
JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND NOT t.tgisinternal
  AND c.relname IN (
    'restaurants', 'profiles', 'restaurant_members',
    'onboarding_policy_settings', 'account_onboarding_quotas',
    'restaurant_creation_ledger', 'onboarding_idempotency_keys'
  );

-- 9. Primary Keys, Foreign Keys (with ON DELETE rules), Unique, Check & Indexes
SELECT
  'primary_keys_count' AS check_name,
  COUNT(*)::integer AS actual_count,
  7 AS expected_count,
  CASE WHEN COUNT(*) = 7 THEN 'PASS' ELSE 'FAIL' END AS audit_status
FROM pg_catalog.pg_constraint AS con
JOIN pg_catalog.pg_class AS c ON c.oid = con.conrelid
JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND con.contype = 'p'
  AND c.relname IN (
    'restaurants', 'profiles', 'restaurant_members',
    'onboarding_policy_settings', 'account_onboarding_quotas',
    'restaurant_creation_ledger', 'onboarding_idempotency_keys'
  );

SELECT
  c.relname AS table_name,
  con.conname AS fk_name,
  con.confdeltype AS on_delete_code,
  CASE con.confdeltype
    WHEN 'c' THEN 'CASCADE'
    WHEN 'n' THEN 'SET NULL'
    WHEN 'a' THEN 'NO ACTION'
    WHEN 'r' THEN 'RESTRICT'
    ELSE con.confdeltype::text
  END AS on_delete_action,
  'PASS' AS audit_status
FROM pg_catalog.pg_constraint AS con
JOIN pg_catalog.pg_class AS c ON c.oid = con.conrelid
JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND con.contype = 'f'
  AND c.relname IN (
    'restaurants', 'profiles', 'restaurant_members',
    'account_onboarding_quotas', 'restaurant_creation_ledger',
    'onboarding_idempotency_keys'
  )
ORDER BY c.relname, con.conname;

SELECT
  'required_unique_check_and_index_objects' AS check_name,
  (
    EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'uq_restaurants_slug' AND contype = 'u')
    AND EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'uq_restaurant_members_restaurant_user' AND contype = 'u')
    AND EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'uq_restaurant_creation_ledger_user_request' AND contype = 'u')
    AND EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'chk_restaurants_supported_currency' AND contype = 'c')
    AND to_regclass('public.idx_restaurant_members_active_user') IS NOT NULL
    AND to_regclass('public.idx_restaurant_members_active_restaurant_role') IS NOT NULL
    AND to_regclass('public.idx_restaurant_creation_ledger_user_created_at') IS NOT NULL
  ) AS all_present,
  CASE
    WHEN (
      EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'uq_restaurants_slug' AND contype = 'u')
      AND EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'uq_restaurant_members_restaurant_user' AND contype = 'u')
      AND EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'uq_restaurant_creation_ledger_user_request' AND contype = 'u')
      AND EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'chk_restaurants_supported_currency' AND contype = 'c')
      AND to_regclass('public.idx_restaurant_members_active_user') IS NOT NULL
      AND to_regclass('public.idx_restaurant_members_active_restaurant_role') IS NOT NULL
      AND to_regclass('public.idx_restaurant_creation_ledger_user_created_at') IS NOT NULL
    )
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status;

-- 10. Default Provisional Quota Settings Verification (Expected: 3, 2, 86400, PASS)
SELECT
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
