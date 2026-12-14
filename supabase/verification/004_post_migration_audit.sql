-- ============================================================================
-- SmartServe — Post-Migration 004 Complete Current-Schema Security Audit
-- ============================================================================
-- READ-ONLY verification script for the complete M001 + M002 + M003 + M004 schema.
-- Preserves 001, 002, and 003 audits unchanged as historical records.
-- ============================================================================

-- 1. Full 31-Function Exact-Signature Verification Matrix (M001 + M002 + M003 + M004)
WITH expected_funcs(signature, category, expect_secdef, expect_auth_exec) AS (
  VALUES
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
    ('public.compute_onboarding_payload_hash(text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric)', 'M002 Internal helper', false, false),
    ('public.onboard_restaurant_owner(uuid, text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric)', 'M002 RPC', true, true),
    ('public.get_onboarding_request_status(uuid)', 'M002 RPC', true, true),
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
        WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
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

-- 2. Zero Unexpected SECURITY DEFINER Functions in public Schema (Expected: 0 rows)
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

-- 3. Zero Direct Table OR Column Mutation Privileges on restaurants & restaurant_members
SELECT
  'restaurants_and_members_zero_direct_mutations' AS check_name,
  (
    pg_catalog.has_table_privilege('authenticated', 'public.restaurants', 'SELECT')
    AND NOT pg_catalog.has_table_privilege('authenticated', 'public.restaurants', 'INSERT,UPDATE,DELETE')
    AND NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_attribute AS a
      WHERE a.attrelid = 'public.restaurants'::regclass AND a.attnum > 0 AND NOT a.attisdropped
        AND pg_catalog.has_column_privilege('authenticated', a.attrelid, a.attnum, 'INSERT,UPDATE')
    )
    AND pg_catalog.has_table_privilege('authenticated', 'public.restaurant_members', 'SELECT')
    AND NOT pg_catalog.has_table_privilege('authenticated', 'public.restaurant_members', 'INSERT,UPDATE,DELETE')
    AND NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_attribute AS a
      WHERE a.attrelid = 'public.restaurant_members'::regclass AND a.attnum > 0 AND NOT a.attisdropped
        AND pg_catalog.has_column_privilege('authenticated', a.attrelid, a.attnum, 'INSERT,UPDATE')
    )
  ) AS ok,
  CASE
    WHEN (
      pg_catalog.has_table_privilege('authenticated', 'public.restaurants', 'SELECT')
      AND NOT pg_catalog.has_table_privilege('authenticated', 'public.restaurants', 'INSERT,UPDATE,DELETE')
      AND NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_attribute AS a
        WHERE a.attrelid = 'public.restaurants'::regclass AND a.attnum > 0 AND NOT a.attisdropped
          AND pg_catalog.has_column_privilege('authenticated', a.attrelid, a.attnum, 'INSERT,UPDATE')
      )
      AND pg_catalog.has_table_privilege('authenticated', 'public.restaurant_members', 'SELECT')
      AND NOT pg_catalog.has_table_privilege('authenticated', 'public.restaurant_members', 'INSERT,UPDATE,DELETE')
      AND NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_attribute AS a
        WHERE a.attrelid = 'public.restaurant_members'::regclass AND a.attnum > 0 AND NOT a.attisdropped
          AND pg_catalog.has_column_privilege('authenticated', a.attrelid, a.attnum, 'INSERT,UPDATE')
      )
    )
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status;

-- 4. Exact 4 Active RLS Policies (restaurants_update_owner dropped in M004)
SELECT
  'rls_policy_exact_count_m004' AS check_name,
  COUNT(*)::integer AS actual_count,
  4 AS expected_count,
  CASE
    WHEN COUNT(*) = 4
      AND NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_policies
        WHERE schemaname = 'public'
          AND (tablename, policyname) NOT IN (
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

-- 5. settings_version column & positive check constraint verified
SELECT
  'restaurants_settings_version_column' AS check_name,
  EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
    WHERE attrelid = 'public.restaurants'::regclass
      AND attname = 'settings_version'
      AND attnotnull = true
      AND NOT attisdropped
  ) AS column_ok,
  EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.restaurants'::regclass
      AND conname = 'chk_restaurants_settings_version_positive'
      AND contype = 'c'
  ) AS constraint_ok,
  CASE
    WHEN EXISTS (
      SELECT 1 FROM pg_catalog.pg_attribute
      WHERE attrelid = 'public.restaurants'::regclass
        AND attname = 'settings_version'
        AND attnotnull = true
        AND NOT attisdropped
    )
    AND EXISTS (
      SELECT 1 FROM pg_catalog.pg_constraint
      WHERE conrelid = 'public.restaurants'::regclass
        AND conname = 'chk_restaurants_settings_version_positive'
        AND contype = 'c'
    )
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status;
