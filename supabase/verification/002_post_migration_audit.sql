-- ============================================================================
-- SmartServe — Post-Migration 002 Security, Ownership & Privilege Audit
-- ============================================================================
-- READ-ONLY verification script for the post-Migration-002 schema.
-- Preserves 001_post_migration_audit.sql as Migration 001's historical record.
--
-- Usage:
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/verification/002_post_migration_audit.sql
--
-- Expected outcome:
--   Every audit query returns PASS for all objects and ZERO violation rows.
-- ============================================================================

-- 1. Full 16-Function Exact-Signature Verification Matrix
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

-- 3. Unexpected Overloads Across All 16 Managed Function Names (Expected: 0 rows)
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
    'get_restaurant_coworkers', 'onboard_restaurant_owner', 'leave_restaurant',
    'validate_target_profile_active', 'guard_last_active_owner_on_member',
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

-- 4. Table RLS, Ownership & Internal Quota/Idempotency Isolation (Expected: all PASS)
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
    pg_catalog.has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE')
  END AS anon_has_any_priv,
  CASE WHEN c.oid IS NOT NULL THEN
    pg_catalog.has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE')
  END AS auth_has_any_priv,
  CASE
    WHEN c.oid IS NOT NULL
      AND pg_catalog.pg_get_userbyid(c.relowner) = 'postgres'
      AND c.relrowsecurity = true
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

-- 5. Core Policy & Trigger Presence Check (Expected: 7 RLS policies, 10 triggers, all PASS)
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

-- 6. Default Provisional Quota Settings Verification (Expected: 3 lifetime, 2 rolling / 86400s, PASS)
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
