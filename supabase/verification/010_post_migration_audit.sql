-- ============================================================================
-- SmartServe — Post-Migration 010 Read-Only Security & Schema Audit
-- ============================================================================
-- Verifies Migration 010 (Phase 14 Customer Reviews, Ratings & Feedback):
--   - All 3 new tenant tables with ENABLE + FORCE RLS and zero anon/write grants
--   - All 8 new hardened SECURITY DEFINER functions (postgres-owned, search_path='')
--   - Exact cumulative counts: 38 public tables, 109 public functions
-- ============================================================================

WITH expected_tables(tbl) AS (
  VALUES
    ('customer_reviews'),
    ('review_moderation_history'),
    ('review_responses')
)
SELECT
  'm010_table_' || e.tbl AS check_name,
  CASE
    WHEN c.oid IS NOT NULL
     AND c.relrowsecurity = true
     AND c.relforcerowsecurity = true
     AND NOT has_table_privilege('anon', c.oid, 'SELECT')
     AND NOT has_table_privilege('authenticated', c.oid, 'INSERT')
     AND NOT has_table_privilege('authenticated', c.oid, 'UPDATE')
     AND NOT has_table_privilege('authenticated', c.oid, 'DELETE')
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status
FROM expected_tables AS e
LEFT JOIN pg_catalog.pg_class AS c
  ON c.relname = e.tbl
 AND c.relnamespace = 'public'::regnamespace
 AND c.relkind = 'r'
ORDER BY e.tbl;

WITH expected_funcs(sig, allow_auth) AS (
  VALUES
    ('public.guest_get_session_reviews(text)', false),
    ('public.guest_submit_order_review(text, uuid, uuid, smallint, smallint, smallint, smallint, text, text)', false),
    ('public.get_review_dashboard_summary(uuid, date, date, text, smallint)', true),
    ('public.list_restaurant_reviews(uuid, date, date, text, smallint, text, integer)', true),
    ('public.moderate_restaurant_review(uuid, uuid, integer, text, text)', true),
    ('public.upsert_review_response(uuid, uuid, text)', true),
    ('public.get_restaurant_review_settings(uuid)', true),
    ('public.update_restaurant_review_settings(uuid, boolean, text, boolean, jsonb)', true)
)
SELECT
  'm010_func_' || e.sig AS check_name,
  CASE
    WHEN p.oid IS NOT NULL
     AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
     AND p.prosecdef = true
     AND EXISTS (
       SELECT 1 FROM unnest(COALESCE(p.proconfig, ARRAY[]::text[])) AS cfg
       WHERE cfg IN ('search_path=', 'search_path=""')
     )
     AND NOT has_function_privilege('public', p.oid, 'EXECUTE')
     AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
     AND has_function_privilege('authenticated', p.oid, 'EXECUTE') = e.allow_auth
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status
FROM expected_funcs AS e
LEFT JOIN pg_catalog.pg_proc AS p
  ON p.oid = to_regprocedure(e.sig)
ORDER BY e.sig;

SELECT
  'cumulative_public_table_count_38' AS check_name,
  CASE WHEN COUNT(*) = 38 THEN 'PASS' ELSE 'FAIL' END AS audit_status,
  COUNT(*) AS actual_count
FROM pg_catalog.pg_class AS c
WHERE c.relnamespace = 'public'::regnamespace
  AND c.relkind = 'r';

SELECT
  'cumulative_public_function_count_109' AS check_name,
  CASE WHEN COUNT(*) = 109 THEN 'PASS' ELSE 'FAIL' END AS audit_status,
  COUNT(*) AS actual_count
FROM pg_catalog.pg_proc AS p
WHERE p.pronamespace = 'public'::regnamespace
  AND p.prokind = 'f';
