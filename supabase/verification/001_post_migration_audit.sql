-- ============================================================================
-- SmartServe — Migration 001 Standalone Post-Migration Audit Queries
-- ============================================================================
-- Read-only verification queries to execute AFTER Migration 001 is applied.
-- Uses exact-signature resolution via pg_catalog.to_regprocedure() and checks
-- PUBLIC EXECUTE grants via pg_catalog.aclexplode() (grantee = 0).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Audit Query 1: Full 15-Function Exact-Signature Verification Matrix
-- Expected: 15 rows, every row status = 'PASS' and failure_reasons = '{}'
-- ----------------------------------------------------------------------------
WITH expected_functions (signature, category, expect_secdef, expect_auth_exec) AS (
  VALUES
    ('public.is_restaurant_member(uuid)',                                                                         'RLS helper',    true,  true),
    ('public.has_restaurant_role(uuid, text[])',                                                                  'RLS helper',    true,  true),
    ('public.is_restaurant_admin(uuid)',                                                                          'RLS helper',    true,  true),
    ('public.is_restaurant_owner(uuid)',                                                                          'RLS helper',    true,  true),
    ('public.shares_restaurant_with(uuid)',                                                                       'RLS helper',    true,  true),
    ('public.is_admin_of_member(uuid)',                                                                           'RLS helper',    true,  true),
    ('public.get_restaurant_coworkers(uuid)',                                                                     'RPC',           true,  true),
    ('public.onboard_restaurant_owner(text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric)', 'RPC', true, true),
    ('public.leave_restaurant(uuid)',                                                                             'RPC',           true,  true),
    ('public.validate_target_profile_active()',                                                                   'Trigger (DEF)', true,  false),
    ('public.guard_last_active_owner_on_member()',                                                                'Trigger (DEF)', true,  false),
    ('public.guard_profile_no_active_memberships()',                                                              'Trigger (DEF)', true,  false),
    ('public.guard_restaurant_reactivation()',                                                                    'Trigger (DEF)', true,  false),
    ('public.set_updated_at()',                                                                                   'Trigger (INV)', false, false),
    ('public.enforce_restaurant_member_hierarchy()',                                                              'Trigger (INV)', false, false)
),
resolved AS (
  SELECT
    e.signature,
    e.category,
    e.expect_secdef,
    e.expect_auth_exec,
    p.oid,
    r.rolname AS owner_role,
    p.prosecdef AS is_security_definer,
    CASE
      WHEN p.oid IS NULL THEN NULL
      ELSE EXISTS (
        SELECT 1
        FROM pg_catalog.unnest(COALESCE(p.proconfig, ARRAY[]::text[])) AS cfg
        WHERE cfg IN ('search_path=', 'search_path=""')
      )
    END AS has_empty_search_path,
    CASE
      WHEN p.oid IS NULL THEN NULL
      ELSE EXISTS (
        SELECT 1
        FROM pg_catalog.aclexplode(
          COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))
        ) AS acl
        WHERE acl.grantee = 0
          AND acl.privilege_type = 'EXECUTE'
      )
    END AS public_can_execute,
    CASE
      WHEN p.oid IS NULL THEN NULL
      ELSE pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
    END AS anon_can_execute,
    CASE
      WHEN p.oid IS NULL THEN NULL
      ELSE pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
    END AS authenticated_can_execute
  FROM expected_functions AS e
  LEFT JOIN pg_catalog.pg_proc AS p
    ON p.oid = pg_catalog.to_regprocedure(e.signature)::oid
  LEFT JOIN pg_catalog.pg_roles AS r
    ON r.oid = p.proowner
),
evaluated AS (
  SELECT
    *,
    array_remove(ARRAY[
      CASE WHEN oid IS NULL THEN 'missing exact signature' END,
      CASE WHEN oid IS NOT NULL AND expect_secdef = true  AND is_security_definer = false THEN 'prosecdef=false (expected true)' END,
      CASE WHEN oid IS NOT NULL AND expect_secdef = false AND is_security_definer = true  THEN 'prosecdef=true (expected false)' END,
      CASE WHEN oid IS NOT NULL AND owner_role <> 'postgres' THEN format('owner=%s (expected postgres)', owner_role) END,
      CASE WHEN oid IS NOT NULL AND NOT has_empty_search_path THEN 'search_path not empty' END,
      CASE WHEN oid IS NOT NULL AND public_can_execute THEN 'PUBLIC has EXECUTE' END,
      CASE WHEN oid IS NOT NULL AND anon_can_execute THEN 'anon has EXECUTE' END,
      CASE WHEN oid IS NOT NULL AND expect_auth_exec = true  AND NOT authenticated_can_execute THEN 'authenticated missing EXECUTE' END,
      CASE WHEN oid IS NOT NULL AND expect_auth_exec = false AND authenticated_can_execute     THEN 'authenticated has EXECUTE on trigger' END
    ], NULL) AS failure_reasons
  FROM resolved
)
SELECT
  signature,
  category,
  owner_role,
  is_security_definer,
  has_empty_search_path,
  public_can_execute,
  anon_can_execute,
  authenticated_can_execute,
  expect_auth_exec AS expected_authenticated_exec,
  CASE WHEN cardinality(failure_reasons) = 0 THEN 'PASS' ELSE 'FAIL' END AS status,
  failure_reasons
FROM evaluated
ORDER BY expect_auth_exec DESC, category, signature;

-- ----------------------------------------------------------------------------
-- Audit Query 2: Report ANY SECURITY DEFINER function in public NOT owned by
--                postgres (catches stray or overloaded functions)
-- Expected: 0 rows
-- ----------------------------------------------------------------------------
SELECT
  format('%I.%I(%s)', n.nspname, p.proname, pg_catalog.pg_get_function_identity_arguments(p.oid)) AS signature,
  r.rolname AS actual_owner,
  p.proconfig AS function_config
FROM pg_catalog.pg_proc AS p
JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
JOIN pg_catalog.pg_roles AS r ON r.oid = p.proowner
WHERE n.nspname = 'public'
  AND p.prosecdef = true
  AND r.rolname <> 'postgres'
ORDER BY signature;

-- ----------------------------------------------------------------------------
-- Audit Query 3: Report ANY unexpected overload sharing a Migration 001
--                function name in public
-- Expected: 0 rows
-- ----------------------------------------------------------------------------
SELECT
  format('%I.%I(%s)', n.nspname, p.proname, pg_catalog.pg_get_function_identity_arguments(p.oid)) AS unexpected_signature,
  r.rolname AS owner_role,
  p.prosecdef AS is_security_definer
FROM pg_catalog.pg_proc AS p
JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
JOIN pg_catalog.pg_roles AS r ON r.oid = p.proowner
WHERE n.nspname = 'public'
  AND p.proname IN (
    'is_restaurant_member', 'has_restaurant_role', 'is_restaurant_admin',
    'is_restaurant_owner', 'shares_restaurant_with', 'is_admin_of_member',
    'get_restaurant_coworkers', 'onboard_restaurant_owner', 'leave_restaurant',
    'validate_target_profile_active', 'guard_last_active_owner_on_member',
    'guard_profile_no_active_memberships', 'guard_restaurant_reactivation',
    'set_updated_at', 'enforce_restaurant_member_hierarchy'
  )
  AND p.oid NOT IN (
    SELECT pg_catalog.to_regprocedure(sig)::oid
    FROM unnest(ARRAY[
      'public.is_restaurant_member(uuid)',
      'public.has_restaurant_role(uuid, text[])',
      'public.is_restaurant_admin(uuid)',
      'public.is_restaurant_owner(uuid)',
      'public.shares_restaurant_with(uuid)',
      'public.is_admin_of_member(uuid)',
      'public.get_restaurant_coworkers(uuid)',
      'public.onboard_restaurant_owner(text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric)',
      'public.leave_restaurant(uuid)',
      'public.validate_target_profile_active()',
      'public.guard_last_active_owner_on_member()',
      'public.guard_profile_no_active_memberships()',
      'public.guard_restaurant_reactivation()',
      'public.set_updated_at()',
      'public.enforce_restaurant_member_hierarchy()'
    ]) AS sig
    WHERE pg_catalog.to_regprocedure(sig) IS NOT NULL
  )
ORDER BY unexpected_signature;

-- ----------------------------------------------------------------------------
-- Audit Query 4: Confirm RLS is enabled on all three core tables
-- Expected: 3 rows, all relrowsecurity = true
-- ----------------------------------------------------------------------------
SELECT
  n.nspname AS schema_name,
  c.relname AS table_name,
  c.relrowsecurity AS rls_enabled
FROM pg_catalog.pg_class AS c
JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN ('restaurants', 'profiles', 'restaurant_members')
ORDER BY c.relname;
