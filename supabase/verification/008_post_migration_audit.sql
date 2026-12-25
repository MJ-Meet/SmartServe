-- ============================================================================
-- SmartServe — Migration 008 Billing & Payment Cumulative Security Audit
-- ============================================================================
-- Verifies:
--   - All 5 new Phase 8 tables (ENABLE + FORCE RLS, postgres owner, zero anon,
--     zero direct authenticated writes)
--   - All 10 new Phase 8 RPCs (exact signatures, postgres owner, SECURITY DEFINER,
--     search_path = '', zero PUBLIC/anon EXECUTE, exact authenticated/service_role)
--   - Exact cumulative counts: 32 public tables, 90 public functions
-- ============================================================================

-- 1. All 5 Phase 8 Tables (RLS Enabled & Forced, Zero Direct Writes)
WITH m008_tables(table_name) AS (
  VALUES ('bills'), ('bill_items'), ('payments'), ('payment_events'), ('refunds')
)
SELECT
  'm008_table_' || e.table_name AS check_name,
  CASE
    WHEN c.oid IS NOT NULL
      AND c.relrowsecurity = true
      AND c.relforcerowsecurity = true
      AND pg_get_userbyid(c.relowner) = 'postgres'
      AND has_table_privilege('anon', 'public.' || e.table_name, 'SELECT') = false
      AND has_table_privilege('anon', 'public.' || e.table_name, 'INSERT') = false
      AND has_table_privilege('authenticated', 'public.' || e.table_name, 'SELECT') = true
      AND has_table_privilege('authenticated', 'public.' || e.table_name, 'INSERT') = false
      AND has_table_privilege('authenticated', 'public.' || e.table_name, 'UPDATE') = false
      AND has_table_privilege('authenticated', 'public.' || e.table_name, 'DELETE') = false
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status
FROM m008_tables e
LEFT JOIN pg_class c
  ON c.relnamespace = 'public'::regnamespace
 AND c.relname = e.table_name
 AND c.relkind = 'r'
ORDER BY e.table_name;

-- 2. All 10 Migration 008 Functions
WITH m008_funcs(sig, exp_auth_exec) AS (
  VALUES
    ('public.list_unbilled_sessions(uuid)', true),
    ('public.generate_session_bill(uuid, uuid, uuid, numeric, text, numeric)', true),
    ('public.list_restaurant_bills(uuid, text)', true),
    ('public.get_restaurant_bill_detail(uuid, uuid)', true),
    ('public.cancel_restaurant_bill(uuid, uuid, integer, text)', true),
    ('public.record_manual_payment(uuid, uuid, uuid, text, numeric, text, text, boolean)', true),
    ('public.initiate_online_payment(uuid, uuid, uuid, text, numeric)', true),
    ('public.create_bill_refund(uuid, uuid, uuid, numeric, text)', true),
    ('public.process_payment_webhook_event(text, text, text, text, numeric, text, text)', false),
    ('public.guest_get_session_bills(text)', false)
)
SELECT
  'm008_func_' || e.sig AS check_name,
  CASE
    WHEN p.oid IS NOT NULL
      AND pg_get_userbyid(p.proowner) = 'postgres'
      AND p.prosecdef = true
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
      AND has_function_privilege('service_role', p.oid, 'EXECUTE') = true
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status
FROM m008_funcs e
LEFT JOIN pg_proc p ON p.oid = to_regprocedure(e.sig)
ORDER BY e.sig;

-- 3. Cumulative Totals (32 Public Tables, 90 Public Functions)
SELECT
  'cumulative_public_table_count_32' AS check_name,
  CASE WHEN count(*) = 32 THEN 'PASS' ELSE 'FAIL' END AS audit_status,
  count(*) AS actual_count
FROM pg_tables
WHERE schemaname = 'public';

SELECT
  'cumulative_public_function_count_90' AS check_name,
  CASE WHEN count(*) = 90 THEN 'PASS' ELSE 'FAIL' END AS audit_status,
  count(*) AS actual_count
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.prokind = 'f';
