-- ============================================================================
-- SmartServe — Read-Only Post-Migration 003 Current-Schema Audit
-- ============================================================================
-- Safe read-only verification of the complete M001 + M002 + M003 schema.
-- Execute with: psql <DB_URL> -v ON_ERROR_STOP=1 -f supabase/verification/003_post_migration_audit.sql
-- ============================================================================

-- 1. All SmartServe public tables, RLS status & privilege matrix
SELECT
  c.relname AS table_name,
  r.rolname AS owner_role,
  c.relrowsecurity AS rls_enabled,
  has_table_privilege('anon', c.oid, 'SELECT') AS anon_select,
  has_table_privilege('authenticated', c.oid, 'SELECT') AS auth_select,
  has_table_privilege('authenticated', c.oid, 'INSERT') AS auth_insert,
  has_table_privilege('authenticated', c.oid, 'UPDATE') AS auth_update,
  has_table_privilege('authenticated', c.oid, 'DELETE') AS auth_delete
FROM pg_catalog.pg_class AS c
JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
JOIN pg_catalog.pg_roles AS r ON r.oid = c.relowner
WHERE n.nspname = 'public'
  AND c.relkind = 'r'
ORDER BY c.relname;

-- 2. Complete exact-signature function security matrix (M001 + M002 + M003)
WITH expected (signature, expect_secdef, expect_auth_exec) AS (
  VALUES
    -- M001
    ('public.is_restaurant_member(uuid)', true, true),
    ('public.has_restaurant_role(uuid, text[])', true, true),
    ('public.is_restaurant_admin(uuid)', true, true),
    ('public.is_restaurant_owner(uuid)', true, true),
    ('public.shares_restaurant_with(uuid)', true, true),
    ('public.is_admin_of_member(uuid)', true, true),
    ('public.get_restaurant_coworkers(uuid)', true, true),
    ('public.leave_restaurant(uuid)', true, true),
    ('public.validate_target_profile_active()', true, false),
    ('public.guard_last_active_owner_on_member()', true, false),
    ('public.guard_profile_no_active_memberships()', true, false),
    ('public.guard_restaurant_reactivation()', true, false),
    ('public.set_updated_at()', false, false),
    ('public.enforce_restaurant_member_hierarchy()', false, false),
    -- M002
    ('public.compute_onboarding_payload_hash(text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric)', false, false),
    ('public.onboard_restaurant_owner(uuid, text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric)', true, true),
    ('public.get_onboarding_request_status(uuid)', true, true),
    -- M003
    ('public.generate_invitation_token()', false, false),
    ('public.hash_invitation_token(text)', false, false),
    ('public.can_actor_manage_staff_role(text, text)', false, false),
    ('public.create_restaurant_invitation(uuid, text, text)', true, true),
    ('public.revoke_restaurant_invitation(uuid, uuid)', true, true),
    ('public.replace_restaurant_invitation(uuid, uuid)', true, true),
    ('public.accept_restaurant_invitation(text)', true, true),
    ('public.get_restaurant_team(uuid)', true, true),
    ('public.list_restaurant_invitations(uuid)', true, true),
    ('public.update_restaurant_member_role(uuid, uuid, text)', true, true),
    ('public.revoke_restaurant_member(uuid, uuid)', true, true)
)
SELECT
  e.signature,
  (p.oid IS NOT NULL) AS exists_ok,
  r.rolname AS owner_role,
  p.prosecdef AS is_secdef,
  (p.proconfig IS NOT NULL AND ('search_path=""' = ANY (p.proconfig) OR 'search_path=' = ANY (p.proconfig))) AS empty_search_path,
  EXISTS (
    SELECT 1
    FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) AS acl
    WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
  ) AS public_exec,
  has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
  CASE
    WHEN p.oid IS NOT NULL
      AND r.rolname = 'postgres'
      AND p.prosecdef = e.expect_secdef
      AND (p.proconfig IS NOT NULL AND ('search_path=""' = ANY (p.proconfig) OR 'search_path=' = ANY (p.proconfig)))
      AND NOT EXISTS (
        SELECT 1
        FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) AS acl
        WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
      )
      AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
      AND has_function_privilege('authenticated', p.oid, 'EXECUTE') = e.expect_auth_exec
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status
FROM expected AS e
LEFT JOIN pg_catalog.pg_proc AS p ON p.oid = to_regprocedure(e.signature)
LEFT JOIN pg_catalog.pg_roles AS r ON r.oid = p.proowner
ORDER BY e.signature;

-- 3. Active RLS policies in public schema
SELECT schemaname, tablename, policyname, cmd, roles
FROM pg_catalog.pg_policies
WHERE schemaname = 'public'
ORDER BY tablename, policyname;

-- 4. Active triggers on SmartServe public tables
SELECT
  c.relname AS table_name,
  t.tgname AS trigger_name,
  t.tgenabled AS enabled_state,
  p.oid::regprocedure AS trigger_function
FROM pg_catalog.pg_trigger AS t
JOIN pg_catalog.pg_class AS c ON c.oid = t.tgrelid
JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
JOIN pg_catalog.pg_proc AS p ON p.oid = t.tgfoid
WHERE n.nspname = 'public'
  AND NOT t.tgisinternal
ORDER BY c.relname, t.tgname;

-- 5. Zero unexpected public SECURITY DEFINER functions
SELECT p.oid::regprocedure AS unexpected_secdef_function
FROM pg_catalog.pg_proc AS p
JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.prosecdef = true
  AND p.oid::regprocedure::text NOT IN (
    'is_restaurant_member(uuid)',
    'has_restaurant_role(uuid,text[])',
    'is_restaurant_admin(uuid)',
    'is_restaurant_owner(uuid)',
    'shares_restaurant_with(uuid)',
    'is_admin_of_member(uuid)',
    'get_restaurant_coworkers(uuid)',
    'leave_restaurant(uuid)',
    'validate_target_profile_active()',
    'guard_last_active_owner_on_member()',
    'guard_profile_no_active_memberships()',
    'guard_restaurant_reactivation()',
    'onboard_restaurant_owner(uuid,text,text,text,text,text,text,text,text,text,text,text,text,text,text,numeric)',
    'get_onboarding_request_status(uuid)',
    'create_restaurant_invitation(uuid,text,text)',
    'revoke_restaurant_invitation(uuid,uuid)',
    'replace_restaurant_invitation(uuid,uuid)',
    'accept_restaurant_invitation(text)',
    'get_restaurant_team(uuid)',
    'list_restaurant_invitations(uuid)',
    'update_restaurant_member_role(uuid,uuid,text)',
    'revoke_restaurant_member(uuid,uuid)'
  );
