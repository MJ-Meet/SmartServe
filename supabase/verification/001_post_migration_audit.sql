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
-- Expected: 3 rows, all status = 'PASS' and rls_enabled = true
-- ----------------------------------------------------------------------------
WITH expected_tables (table_name) AS (
  VALUES ('restaurants'), ('profiles'), ('restaurant_members')
)
SELECT
  'public' AS schema_name,
  e.table_name,
  c.relrowsecurity AS rls_enabled,
  CASE
    WHEN c.oid IS NULL THEN 'FAIL: missing table'
    WHEN c.relrowsecurity IS DISTINCT FROM true THEN 'FAIL: RLS disabled'
    ELSE 'PASS'
  END AS status
FROM expected_tables AS e
LEFT JOIN pg_catalog.pg_class AS c
  ON c.relname = e.table_name
  AND c.relnamespace = 'public'::regnamespace
  AND c.relkind = 'r'
ORDER BY e.table_name;

-- ----------------------------------------------------------------------------
-- Audit Query 5: Verify Expected RLS Policies (Commands & Roles) + Flag Unexpected
-- Expected: 7 rows, every row status = 'PASS' and no unexpected policies
-- ----------------------------------------------------------------------------
WITH expected_policies (tablename, policyname, expected_cmd, expected_roles) AS (
  VALUES
    ('restaurants',        'restaurants_select_member',                 'SELECT', ARRAY['authenticated']::name[]),
    ('restaurants',        'restaurants_update_owner',                  'UPDATE', ARRAY['authenticated']::name[]),
    ('profiles',           'profiles_select_self_or_admin',             'SELECT', ARRAY['authenticated']::name[]),
    ('profiles',           'profiles_update_self',                      'UPDATE', ARRAY['authenticated']::name[]),
    ('restaurant_members', 'restaurant_members_select_self_or_tenant',  'SELECT', ARRAY['authenticated']::name[]),
    ('restaurant_members', 'restaurant_members_insert_by_hierarchy',    'INSERT', ARRAY['authenticated']::name[]),
    ('restaurant_members', 'restaurant_members_update_by_hierarchy',    'UPDATE', ARRAY['authenticated']::name[])
),
actual_policies AS (
  SELECT
    p.tablename,
    p.policyname,
    p.cmd,
    p.roles,
    p.permissive
  FROM pg_catalog.pg_policies AS p
  WHERE p.schemaname = 'public'
    AND p.tablename IN ('restaurants', 'profiles', 'restaurant_members')
)
SELECT
  COALESCE(e.tablename, a.tablename) AS table_name,
  COALESCE(e.policyname, a.policyname) AS policy_name,
  a.cmd AS actual_cmd,
  e.expected_cmd,
  a.roles AS actual_roles,
  e.expected_roles,
  a.permissive,
  CASE
    WHEN e.policyname IS NULL THEN 'FAIL: unexpected extra policy'
    WHEN a.policyname IS NULL THEN 'FAIL: missing expected policy'
    WHEN a.cmd <> e.expected_cmd THEN format('FAIL: cmd=%s (expected %s)', a.cmd, e.expected_cmd)
    WHEN a.roles <> e.expected_roles THEN format('FAIL: roles=%s (expected %s)', a.roles, e.expected_roles)
    WHEN a.permissive <> 'PERMISSIVE' THEN format('FAIL: permissive=%s', a.permissive)
    ELSE 'PASS'
  END AS status
FROM expected_policies AS e
FULL OUTER JOIN actual_policies AS a
  ON a.tablename = e.tablename
 AND a.policyname = e.policyname
ORDER BY table_name, policy_name;

-- ----------------------------------------------------------------------------
-- Audit Query 6a: Effective Table-Level Privileges (PUBLIC, anon, authenticated)
-- Expected: 3 rows, every row status = 'PASS'
--   - PUBLIC (grantee = 0): zero privileges on all 3 tables
--   - anon: zero privileges on all 3 tables
--   - authenticated: SELECT only at table level; table-level INSERT/UPDATE/DELETE
--     must be false (INSERT/UPDATE are granted column-specifically only)
-- ----------------------------------------------------------------------------
WITH expected_tables (table_name) AS (
  VALUES ('restaurants'), ('profiles'), ('restaurant_members')
),
inspected AS (
  SELECT
    e.table_name,
    c.oid,
    EXISTS (
      SELECT 1
      FROM pg_catalog.aclexplode(
        COALESCE(c.relacl, pg_catalog.acldefault('r', c.relowner))
      ) AS acl
      WHERE acl.grantee = 0
    ) AS public_has_any_priv,
    (
      pg_catalog.has_table_privilege('anon', c.oid, 'SELECT')
      OR pg_catalog.has_table_privilege('anon', c.oid, 'INSERT')
      OR pg_catalog.has_table_privilege('anon', c.oid, 'UPDATE')
      OR pg_catalog.has_table_privilege('anon', c.oid, 'DELETE')
      OR pg_catalog.has_table_privilege('anon', c.oid, 'TRUNCATE')
    ) AS anon_has_any_priv,
    pg_catalog.has_table_privilege('authenticated', c.oid, 'SELECT') AS auth_select,
    pg_catalog.has_table_privilege('authenticated', c.oid, 'INSERT') AS auth_table_insert,
    pg_catalog.has_table_privilege('authenticated', c.oid, 'UPDATE') AS auth_table_update,
    pg_catalog.has_table_privilege('authenticated', c.oid, 'DELETE') AS auth_delete,
    pg_catalog.has_table_privilege('authenticated', c.oid, 'TRUNCATE') AS auth_truncate
  FROM expected_tables AS e
  LEFT JOIN pg_catalog.pg_class AS c
    ON c.relname = e.table_name
   AND c.relnamespace = 'public'::regnamespace
   AND c.relkind = 'r'
)
SELECT
  table_name,
  public_has_any_priv,
  anon_has_any_priv,
  auth_select,
  auth_table_insert,
  auth_table_update,
  auth_delete,
  auth_truncate,
  CASE
    WHEN oid IS NULL THEN 'FAIL: missing table'
    WHEN public_has_any_priv THEN 'FAIL: PUBLIC has table privilege'
    WHEN anon_has_any_priv THEN 'FAIL: anon has table privilege'
    WHEN NOT auth_select THEN 'FAIL: authenticated missing SELECT'
    WHEN auth_table_insert THEN 'FAIL: authenticated has table-level INSERT (must be column-restricted or revoked)'
    WHEN auth_table_update THEN 'FAIL: authenticated has table-level UPDATE (must be column-restricted)'
    WHEN auth_delete OR auth_truncate THEN 'FAIL: authenticated has DELETE or TRUNCATE'
    ELSE 'PASS'
  END AS status
FROM inspected
ORDER BY table_name;

-- ----------------------------------------------------------------------------
-- Audit Query 6b: Column-Level INSERT & UPDATE Privileges for authenticated
-- Expected: Every column of restaurants, profiles, and restaurant_members
--           reports status = 'PASS' (blocks overriding id/created_at/updated_at
--           and system-managed fields like profiles.is_active/last_login_at)
-- ----------------------------------------------------------------------------
WITH expected_column_privs (table_name, column_name, expect_insert, expect_update) AS (
  VALUES
    -- public.restaurants
    ('restaurants', 'id',                  false, false),
    ('restaurants', 'name',                false, true),
    ('restaurants', 'slug',                false, true),
    ('restaurants', 'description',         false, true),
    ('restaurants', 'contact_email',       false, true),
    ('restaurants', 'contact_phone',       false, true),
    ('restaurants', 'address_line1',       false, true),
    ('restaurants', 'address_city',        false, true),
    ('restaurants', 'address_state',       false, true),
    ('restaurants', 'address_postal_code', false, true),
    ('restaurants', 'address_country',     false, true),
    ('restaurants', 'currency',            false, true),
    ('restaurants', 'timezone',            false, true),
    ('restaurants', 'tax_rate_percent',    false, true),
    ('restaurants', 'is_active',           false, true),
    ('restaurants', 'created_at',          false, false),
    ('restaurants', 'updated_at',          false, false),
    -- public.profiles
    ('profiles', 'id',            false, false),
    ('profiles', 'full_name',     false, true),
    ('profiles', 'phone',         false, true),
    ('profiles', 'is_active',     false, false),
    ('profiles', 'last_login_at', false, false),
    ('profiles', 'created_at',    false, false),
    ('profiles', 'updated_at',    false, false),
    -- public.restaurant_members
    ('restaurant_members', 'id',            false, false),
    ('restaurant_members', 'restaurant_id', true,  false),
    ('restaurant_members', 'user_id',       true,  false),
    ('restaurant_members', 'role',          true,  true),
    ('restaurant_members', 'is_active',     true,  true),
    ('restaurant_members', 'created_at',    false, false),
    ('restaurant_members', 'updated_at',    false, false)
),
actual_columns AS (
  SELECT
    c.relname AS table_name,
    a.attname AS column_name,
    pg_catalog.has_column_privilege('authenticated', c.oid, a.attnum, 'INSERT') AS actual_insert,
    pg_catalog.has_column_privilege('authenticated', c.oid, a.attnum, 'UPDATE') AS actual_update,
    pg_catalog.has_column_privilege('anon', c.oid, a.attnum, 'SELECT')
      OR pg_catalog.has_column_privilege('anon', c.oid, a.attnum, 'INSERT')
      OR pg_catalog.has_column_privilege('anon', c.oid, a.attnum, 'UPDATE') AS anon_any_col_priv
  FROM pg_catalog.pg_class AS c
  JOIN pg_catalog.pg_attribute AS a
    ON a.attrelid = c.oid
   AND a.attnum > 0
   AND NOT a.attisdropped
  WHERE c.relnamespace = 'public'::regnamespace
    AND c.relname IN ('restaurants', 'profiles', 'restaurant_members')
)
SELECT
  COALESCE(e.table_name, a.table_name) AS table_name,
  COALESCE(e.column_name, a.column_name) AS column_name,
  a.actual_insert,
  e.expect_insert,
  a.actual_update,
  e.expect_update,
  a.anon_any_col_priv,
  CASE
    WHEN e.column_name IS NULL THEN 'FAIL: unexpected column in core table'
    WHEN a.column_name IS NULL THEN 'FAIL: missing expected column'
    WHEN a.anon_any_col_priv THEN 'FAIL: anon has column privilege'
    WHEN a.actual_insert IS DISTINCT FROM e.expect_insert THEN format('FAIL: INSERT=%s (expected %s)', a.actual_insert, e.expect_insert)
    WHEN a.actual_update IS DISTINCT FROM e.expect_update THEN format('FAIL: UPDATE=%s (expected %s)', a.actual_update, e.expect_update)
    ELSE 'PASS'
  END AS status
FROM expected_column_privs AS e
FULL OUTER JOIN actual_columns AS a
  ON a.table_name = e.table_name
 AND a.column_name = e.column_name
ORDER BY table_name, column_name;

-- ----------------------------------------------------------------------------
-- Audit Query 7: Expected Triggers, Timing, Events, Functions & Enabled Status
-- Expected: 8 rows, every row status = 'PASS' and tgenabled = 'O' (origin/enabled)
-- ----------------------------------------------------------------------------
WITH expected_triggers (table_name, trigger_name, expect_timing, expect_events, expect_function) AS (
  VALUES
    ('restaurants',        'trg_10_restaurants_guard_reactivation',          'BEFORE', 'UPDATE',        'public.guard_restaurant_reactivation'),
    ('restaurants',        'trg_20_restaurants_set_updated_at',              'BEFORE', 'UPDATE',        'public.set_updated_at'),
    ('profiles',           'trg_10_profiles_block_with_active_memberships',  'BEFORE', 'DELETE,UPDATE', 'public.guard_profile_no_active_memberships'),
    ('profiles',           'trg_20_profiles_set_updated_at',                 'BEFORE', 'UPDATE',        'public.set_updated_at'),
    ('restaurant_members', 'trg_10_restaurant_members_enforce_hierarchy',    'BEFORE', 'INSERT,UPDATE', 'public.enforce_restaurant_member_hierarchy'),
    ('restaurant_members', 'trg_20_restaurant_members_validate_target_profile', 'BEFORE', 'INSERT,UPDATE', 'public.validate_target_profile_active'),
    ('restaurant_members', 'trg_30_restaurant_members_last_owner',           'AFTER',  'DELETE,UPDATE', 'public.guard_last_active_owner_on_member'),
    ('restaurant_members', 'trg_40_restaurant_members_set_updated_at',       'BEFORE', 'UPDATE',        'public.set_updated_at')
),
actual_triggers AS (
  SELECT
    c.relname AS table_name,
    t.tgname AS trigger_name,
    t.tgenabled,
    CASE
      WHEN (t.tgtype & 2) <> 0 THEN 'BEFORE'
      WHEN (t.tgtype & 64) <> 0 THEN 'INSTEAD OF'
      ELSE 'AFTER'
    END AS actual_timing,
    array_to_string(
      array_remove(ARRAY[
        CASE WHEN (t.tgtype & 8) <> 0 THEN 'DELETE' END,
        CASE WHEN (t.tgtype & 4) <> 0 THEN 'INSERT' END,
        CASE WHEN (t.tgtype & 16) <> 0 THEN 'UPDATE' END
      ], NULL),
      ','
    ) AS actual_events,
    format('%I.%I', fn_ns.nspname, fn.proname) AS actual_function
  FROM pg_catalog.pg_trigger AS t
  JOIN pg_catalog.pg_class AS c ON c.oid = t.tgrelid
  JOIN pg_catalog.pg_proc AS fn ON fn.oid = t.tgfoid
  JOIN pg_catalog.pg_namespace AS fn_ns ON fn_ns.oid = fn.pronamespace
  WHERE c.relnamespace = 'public'::regnamespace
    AND c.relname IN ('restaurants', 'profiles', 'restaurant_members')
    AND NOT t.tgisinternal
)
SELECT
  COALESCE(e.table_name, a.table_name) AS table_name,
  COALESCE(e.trigger_name, a.trigger_name) AS trigger_name,
  a.tgenabled,
  a.actual_timing,
  e.expect_timing,
  a.actual_events,
  e.expect_events,
  a.actual_function,
  e.expect_function,
  CASE
    WHEN e.trigger_name IS NULL THEN 'FAIL: unexpected trigger'
    WHEN a.trigger_name IS NULL THEN 'FAIL: missing trigger'
    WHEN a.tgenabled <> 'O' THEN format('FAIL: tgenabled=%s (expected O)', a.tgenabled)
    WHEN a.actual_timing <> e.expect_timing THEN format('FAIL: timing=%s (expected %s)', a.actual_timing, e.expect_timing)
    WHEN a.actual_events <> e.expect_events THEN format('FAIL: events=%s (expected %s)', a.actual_events, e.expect_events)
    WHEN a.actual_function <> e.expect_function THEN format('FAIL: fn=%s (expected %s)', a.actual_function, e.expect_function)
    ELSE 'PASS'
  END AS status
FROM expected_triggers AS e
FULL OUTER JOIN actual_triggers AS a
  ON a.table_name = e.table_name
 AND a.trigger_name = e.trigger_name
ORDER BY table_name, trigger_name;

-- ----------------------------------------------------------------------------
-- Audit Query 8: Core Primary Keys, Foreign Keys & Required Uniqueness Constraints
-- Expected: 8 rows, every row status = 'PASS'
-- ----------------------------------------------------------------------------
WITH expected_constraints (table_name, contype, expected_definition) AS (
  VALUES
    ('restaurants',        'p', 'PRIMARY KEY (id)'),
    ('restaurants',        'u', 'UNIQUE (slug)'),
    ('profiles',           'p', 'PRIMARY KEY (id)'),
    ('profiles',           'f', 'FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE'),
    ('restaurant_members', 'p', 'PRIMARY KEY (id)'),
    ('restaurant_members', 'u', 'UNIQUE (restaurant_id, user_id)'),
    ('restaurant_members', 'f', 'FOREIGN KEY (restaurant_id) REFERENCES public.restaurants(id) ON DELETE CASCADE'),
    ('restaurant_members', 'f', 'FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE')
),
actual_constraints AS (
  SELECT
    c.relname AS table_name,
    con.conname AS constraint_name,
    con.contype::text AS contype,
    pg_catalog.pg_get_constraintdef(con.oid) AS constraint_definition,
    replace(
      replace(
        pg_catalog.pg_get_constraintdef(con.oid),
        'REFERENCES restaurants(',
        'REFERENCES public.restaurants('
      ),
      'REFERENCES profiles(',
      'REFERENCES public.profiles('
    ) AS normalized_definition,
    con.convalidated
  FROM pg_catalog.pg_constraint AS con
  JOIN pg_catalog.pg_class AS c ON c.oid = con.conrelid
  WHERE c.relnamespace = 'public'::regnamespace
    AND c.relname IN ('restaurants', 'profiles', 'restaurant_members')
    AND con.contype IN ('p', 'f', 'u')
)
SELECT
  e.table_name,
  e.contype,
  e.expected_definition,
  a.constraint_name,
  a.constraint_definition,
  a.convalidated,
  CASE
    WHEN a.constraint_name IS NULL THEN 'FAIL: missing expected constraint'
    WHEN a.convalidated IS DISTINCT FROM true THEN 'FAIL: constraint not validated'
    ELSE 'PASS'
  END AS status
FROM expected_constraints AS e
LEFT JOIN actual_constraints AS a
  ON a.table_name = e.table_name
 AND a.contype = e.contype
 AND a.normalized_definition = e.expected_definition
ORDER BY e.table_name, e.contype, e.expected_definition;

-- ----------------------------------------------------------------------------
-- Audit Query 9: Required Partial Indexes on public.restaurant_members
-- Expected: 2 rows, both status = 'PASS'
-- ----------------------------------------------------------------------------
WITH expected_indexes (table_name, index_name) AS (
  VALUES
    ('restaurant_members', 'idx_restaurant_members_active_user'),
    ('restaurant_members', 'idx_restaurant_members_active_restaurant_role')
)
SELECT
  e.table_name,
  e.index_name,
  i.indexdef,
  CASE
    WHEN i.indexname IS NULL THEN 'FAIL: missing expected index'
    ELSE 'PASS'
  END AS status
FROM expected_indexes AS e
LEFT JOIN pg_catalog.pg_indexes AS i
  ON i.schemaname = 'public'
 AND i.tablename = e.table_name
 AND i.indexname = e.index_name
ORDER BY e.index_name;
