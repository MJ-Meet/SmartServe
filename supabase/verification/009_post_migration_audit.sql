-- ============================================================================
-- SmartServe — Post-Migration 009 Read-Only Security & Schema Audit
-- ============================================================================
-- Verifies Migration 009 (Phase 9 Inventory & Recipe Management):
--   - All 3 new tenant tables with ENABLE + FORCE RLS and zero anon grants
--   - All 11 new hardened functions (postgres-owned, search_path='', zero PUBLIC/anon)
--   - Order inventory sync trigger present & enabled
--   - Exact cumulative counts: 35 public tables, 101 public functions
-- ============================================================================

WITH expected_tables(tbl) AS (
  VALUES
    ('inventory_items'),
    ('menu_item_recipes'),
    ('inventory_movements')
)
SELECT
  'm009_table_' || e.tbl AS check_name,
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

WITH expected_funcs(sig, require_definer, allow_auth) AS (
  VALUES
    ('public.internal_convert_inventory_quantity(numeric, text, text)', false, false),
    ('public.handle_order_inventory_transition()', true, false),
    ('public.list_inventory_items(uuid, text, text, boolean)', true, true),
    ('public.create_inventory_item(uuid, text, text, text, text, numeric, numeric, numeric, text, text, boolean)', true, true),
    ('public.update_inventory_item(uuid, uuid, integer, text, text, text, numeric, numeric, text, text, boolean)', true, true),
    ('public.set_inventory_item_archived(uuid, uuid, integer, boolean)', true, true),
    ('public.record_inventory_movement(uuid, uuid, uuid, text, numeric, text, numeric)', true, true),
    ('public.get_menu_item_recipe(uuid, uuid)', true, true),
    ('public.save_menu_item_recipe(uuid, uuid, jsonb)', true, true),
    ('public.list_inventory_movements(uuid, uuid, text, integer)', true, true),
    ('public.get_inventory_dashboard_summary(uuid)', true, true)
)
SELECT
  'm009_func_' || e.sig AS check_name,
  CASE
    WHEN p.oid IS NOT NULL
     AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
     AND (NOT e.require_definer OR p.prosecdef = true)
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
  'm009_trigger_orders_inventory_sync' AS check_name,
  CASE
    WHEN EXISTS (
      SELECT 1
      FROM pg_catalog.pg_trigger AS t
      WHERE t.tgname = 'trg_30_orders_inventory_sync'
        AND t.tgrelid = 'public.orders'::regclass
        AND t.tgenabled = 'O'
    )
    THEN 'PASS'
    ELSE 'FAIL'
  END AS audit_status;

SELECT
  'cumulative_public_table_count_35' AS check_name,
  CASE WHEN COUNT(*) = 35 THEN 'PASS' ELSE 'FAIL' END AS audit_status,
  COUNT(*) AS actual_count
FROM pg_catalog.pg_class AS c
WHERE c.relnamespace = 'public'::regnamespace
  AND c.relkind = 'r';

SELECT
  'cumulative_public_function_count_101' AS check_name,
  CASE WHEN COUNT(*) = 101 THEN 'PASS' ELSE 'FAIL' END AS audit_status,
  COUNT(*) AS actual_count
FROM pg_catalog.pg_proc AS p
WHERE p.pronamespace = 'public'::regnamespace
  AND p.prokind = 'f';
