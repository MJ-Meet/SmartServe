-- ============================================================================
-- SmartServe — Migration 007 Cumulative Catalog & Analytics Audit
-- ============================================================================
-- Verifies:
--   - All 6 new Migration 007 analytics RPCs (exact signatures, postgres owner,
--     SECURITY DEFINER, search_path = '', zero PUBLIC/anon EXECUTE, authenticated
--     & service_role EXECUTE)
--   - Exact cumulative public function count = 80 (74 M001-M006 + 6 M007)
--   - All 5 new composite analytics indexes present
-- ============================================================================

-- 1. All 6 Migration 007 Analytics Functions
WITH expected_m007_funcs(sig) AS (
  VALUES
    ('public.get_analytics_overview(uuid, date, date, text)'),
    ('public.get_analytics_sales(uuid, date, date, text)'),
    ('public.get_analytics_orders(uuid, date, date)'),
    ('public.get_analytics_menu(uuid, date, date, uuid)'),
    ('public.get_analytics_sessions_and_service(uuid, date, date)'),
    ('public.get_report_orders_page(uuid, date, date, text, text, text, text, integer, integer)')
)
SELECT
  'm007_func_' || e.sig AS check_name,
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
      AND has_function_privilege('authenticated', p.oid, 'EXECUTE') = true
      AND has_function_privilege('service_role', p.oid, 'EXECUTE') = true
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status
FROM expected_m007_funcs e
LEFT JOIN pg_proc p ON p.oid = to_regprocedure(e.sig)
ORDER BY e.sig;

-- 2. Exact Cumulative Public Function Count (80)
SELECT
  'cumulative_public_function_count_80' AS check_name,
  CASE WHEN count(*) = 80 THEN 'PASS' ELSE 'FAIL' END AS audit_status,
  count(*) AS actual_count
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.prokind = 'f';

-- 3. All 5 Composite Analytics Indexes
WITH expected_idx(idx_name) AS (
  VALUES
    ('idx_orders_restaurant_placed_desc'),
    ('idx_order_items_restaurant_order'),
    ('idx_order_items_restaurant_menu_item'),
    ('idx_dining_sessions_restaurant_started'),
    ('idx_service_requests_restaurant_created')
)
SELECT
  'm007_index_' || e.idx_name AS check_name,
  CASE WHEN i.indexname IS NOT NULL THEN 'PASS' ELSE 'FAIL' END AS audit_status
FROM expected_idx e
LEFT JOIN pg_indexes i
  ON i.schemaname = 'public' AND i.indexname = e.idx_name
ORDER BY e.idx_name;
