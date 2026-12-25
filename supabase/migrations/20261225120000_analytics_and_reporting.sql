-- ============================================================================
-- SmartServe — Migration 007: Phase 10 Advanced Analytics & Reporting Engine
-- ============================================================================
-- Execution model:
--   ONE-TIME forward migration tracked by Supabase CLI migration history.
--   Explicit BEGIN/COMMIT statements are omitted so Supabase CLI wraps the
--   entire migration in a single transaction cleanly.
--
-- Prerequisites:
--   - Migrations 001 through 006 applied.
--   - Must execute as role "postgres" with BYPASSRLS or SUPERUSER capability.
--
-- Scope:
--   1. Five tenant-scoped composite analytics indexes for efficient date-range
--      aggregations without full-table scans.
--   2. Six hardened SECURITY DEFINER analytics & reporting RPCs (owned by
--      postgres, SET search_path = '', owner/manager ONLY, zero PUBLIC/anon):
--      - public.get_analytics_overview(uuid, date, date, text)
--      - public.get_analytics_sales(uuid, date, date, text)
--      - public.get_analytics_orders(uuid, date, date)
--      - public.get_analytics_menu(uuid, date, date, uuid)
--      - public.get_analytics_sessions_and_service(uuid, date, date)
--      - public.get_report_orders_page(uuid, date, date, text, text, text, text, integer, integer)
--   3. All date ranges convert boundaries using public.restaurants.timezone
--      (IANA timezone, DST-aware) and respect public.restaurants.currency scale.
--   4. Historical menu metrics read exclusively from public.order_items snapshots
--      so current menu price edits never rewrite historical reports.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 0. Migration-Start Role, Capability & Prerequisite Guard
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_can_bypass_rls boolean;
BEGIN
  IF current_user <> 'postgres' THEN
    RAISE EXCEPTION
      'Migration 007 must execute as role "postgres" (current_user is "%"). Aborting safely.',
      current_user
      USING ERRCODE = '42501';
  END IF;

  SELECT (r.rolsuper OR r.rolbypassrls)
  INTO v_can_bypass_rls
  FROM pg_catalog.pg_roles AS r
  WHERE r.rolname = 'postgres';

  IF COALESCE(v_can_bypass_rls, false) = false THEN
    RAISE EXCEPTION
      'Role "postgres" lacks BYPASSRLS/SUPERUSER capability required by Migration 007. Aborting safely.'
      USING ERRCODE = '42501';
  END IF;

  IF to_regclass('public.orders') IS NULL
     OR to_regclass('public.order_items') IS NULL
     OR to_regclass('public.dining_sessions') IS NULL
     OR to_regclass('public.service_requests') IS NULL
     OR to_regprocedure('public.internal_assert_restaurant_staff_actor(uuid, text[], boolean)') IS NULL
     OR to_regprocedure('public.get_currency_decimal_scale(text)') IS NULL THEN
    RAISE EXCEPTION
      'Migrations 001 through 006 are required before applying Migration 007.'
      USING ERRCODE = '42P01';
  END IF;
END;
$$;

-- ----------------------------------------------------------------------------
-- 1. Composite Tenant-Scoped Analytics Indexes
-- ----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_orders_restaurant_placed_desc
  ON public.orders (restaurant_id, placed_at DESC);

CREATE INDEX IF NOT EXISTS idx_order_items_restaurant_order
  ON public.order_items (restaurant_id, order_id);

CREATE INDEX IF NOT EXISTS idx_order_items_restaurant_menu_item
  ON public.order_items (restaurant_id, menu_item_id)
  WHERE menu_item_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_dining_sessions_restaurant_started
  ON public.dining_sessions (restaurant_id, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_service_requests_restaurant_created
  ON public.service_requests (restaurant_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- 2. RPC 1: Overview Analytics (Summary KPIs, Comparison, Trends, Top Items)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_analytics_overview(
  p_restaurant_id uuid,
  p_start_date date,
  p_end_date date,
  p_compare_mode text DEFAULT 'previous_period'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_rest record;
  v_scale integer;
  v_span_days integer;
  v_start_ts timestamptz;
  v_end_ts timestamptz;
  v_comp_start_date date;
  v_comp_end_date date;
  v_comp_start_ts timestamptz;
  v_comp_end_ts timestamptz;
  v_clean_compare text := lower(btrim(COALESCE(p_compare_mode, 'previous_period')));
  v_curr record;
  v_prev record;
  v_daily_trend jsonb;
  v_status_dist jsonb;
  v_peak_hours jsonb;
  v_top_items jsonb;
  v_sessions_rec record;
  v_service_rec record;
BEGIN
  PERFORM public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager'],
    false
  );

  IF p_start_date IS NULL OR p_end_date IS NULL OR p_end_date < p_start_date THEN
    RAISE EXCEPTION 'Invalid analytics date range.'
      USING ERRCODE = '22023', HINT = 'INVALID_DATE_RANGE';
  END IF;

  v_span_days := (p_end_date - p_start_date) + 1;
  IF v_span_days > 366 THEN
    RAISE EXCEPTION 'Analytics date range cannot exceed 366 days.'
      USING ERRCODE = '22023', HINT = 'DATE_RANGE_TOO_LARGE';
  END IF;

  IF v_clean_compare NOT IN ('previous_period', 'previous_month', 'previous_year', 'none') THEN
    RAISE EXCEPTION 'Unsupported comparison mode.'
      USING ERRCODE = '22023', HINT = 'INVALID_COMPARE_MODE';
  END IF;

  SELECT r.id, r.name, r.currency, r.timezone
  INTO v_rest
  FROM public.restaurants AS r
  WHERE r.id = p_restaurant_id;

  v_scale := public.get_currency_decimal_scale(v_rest.currency);
  v_start_ts := (p_start_date::timestamp AT TIME ZONE v_rest.timezone);
  v_end_ts := ((p_end_date + 1)::timestamp AT TIME ZONE v_rest.timezone);

  IF v_clean_compare = 'previous_month' THEN
    v_comp_start_date := (p_start_date - interval '1 month')::date;
    v_comp_end_date := (p_end_date - interval '1 month')::date;
  ELSIF v_clean_compare = 'previous_year' THEN
    v_comp_start_date := (p_start_date - interval '1 year')::date;
    v_comp_end_date := (p_end_date - interval '1 year')::date;
  ELSIF v_clean_compare = 'previous_period' THEN
    v_comp_end_date := p_start_date - 1;
    v_comp_start_date := v_comp_end_date - (v_span_days - 1);
  ELSE
    v_comp_start_date := NULL;
    v_comp_end_date := NULL;
  END IF;

  IF v_comp_start_date IS NOT NULL THEN
    v_comp_start_ts := (v_comp_start_date::timestamp AT TIME ZONE v_rest.timezone);
    v_comp_end_ts := ((v_comp_end_date + 1)::timestamp AT TIME ZONE v_rest.timezone);
  END IF;

  -- Current period order KPIs
  SELECT
    count(*)::integer AS total_orders,
    count(*) FILTER (WHERE o.status = 'served')::integer AS completed_orders,
    count(*) FILTER (WHERE o.status IN ('cancelled', 'rejected'))::integer AS cancelled_orders,
    count(*) FILTER (WHERE o.status NOT IN ('cancelled', 'rejected'))::integer AS valid_orders,
    COALESCE(round(sum(o.subtotal_amount) FILTER (WHERE o.status NOT IN ('cancelled', 'rejected')), v_scale), 0) AS gross_order_sales,
    COALESCE(round(sum(o.tax_amount) FILTER (WHERE o.status NOT IN ('cancelled', 'rejected')), v_scale), 0) AS tax_charged,
    COALESCE(round(sum(o.total_amount) FILTER (WHERE o.status NOT IN ('cancelled', 'rejected')), v_scale), 0) AS total_order_value,
    COALESCE(round(sum(o.total_amount) FILTER (WHERE o.status = 'served'), v_scale), 0) AS completed_order_value,
    COALESCE(
      round(
        avg(o.total_amount) FILTER (WHERE o.status NOT IN ('cancelled', 'rejected')),
        v_scale
      ),
      0
    ) AS average_order_value,
    round(
      avg(
        EXTRACT(EPOCH FROM (o.ready_at - COALESCE(o.preparing_at, o.accepted_at, o.placed_at))) / 60.0
      ) FILTER (
        WHERE o.ready_at IS NOT NULL
          AND o.ready_at >= COALESCE(o.preparing_at, o.accepted_at, o.placed_at)
      )::numeric,
      1
    ) AS avg_prep_time_minutes,
    round(
      (
        percentile_cont(0.5) WITHIN GROUP (
          ORDER BY EXTRACT(EPOCH FROM (o.ready_at - COALESCE(o.preparing_at, o.accepted_at, o.placed_at))) / 60.0
        ) FILTER (
          WHERE o.ready_at IS NOT NULL
            AND o.ready_at >= COALESCE(o.preparing_at, o.accepted_at, o.placed_at)
        )
      )::numeric,
      1
    ) AS median_prep_time_minutes
  INTO v_curr
  FROM public.orders AS o
  WHERE o.restaurant_id = p_restaurant_id
    AND o.placed_at >= v_start_ts
    AND o.placed_at < v_end_ts;

  -- Comparison period KPIs
  IF v_comp_start_ts IS NOT NULL THEN
    SELECT
      count(*)::integer AS total_orders,
      count(*) FILTER (WHERE o.status = 'served')::integer AS completed_orders,
      COALESCE(round(sum(o.subtotal_amount) FILTER (WHERE o.status NOT IN ('cancelled', 'rejected')), v_scale), 0) AS gross_order_sales,
      COALESCE(round(sum(o.total_amount) FILTER (WHERE o.status NOT IN ('cancelled', 'rejected')), v_scale), 0) AS total_order_value,
      COALESCE(
        round(
          avg(o.total_amount) FILTER (WHERE o.status NOT IN ('cancelled', 'rejected')),
          v_scale
        ),
        0
      ) AS average_order_value
    INTO v_prev
    FROM public.orders AS o
    WHERE o.restaurant_id = p_restaurant_id
      AND o.placed_at >= v_comp_start_ts
      AND o.placed_at < v_comp_end_ts;
  END IF;

  -- Daily sales & orders trend (dense date series in restaurant timezone)
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'date', to_char(d.day_date, 'YYYY-MM-DD'),
        'orderCount', COALESCE(agg.valid_orders, 0),
        'cancelledCount', COALESCE(agg.cancelled_orders, 0),
        'grossOrderSales', COALESCE(agg.gross_sales, 0),
        'taxCharged', COALESCE(agg.tax_charged, 0),
        'totalOrderValue', COALESCE(agg.total_value, 0)
      )
      ORDER BY d.day_date ASC
    ),
    '[]'::jsonb
  )
  INTO v_daily_trend
  FROM generate_series(p_start_date, p_end_date, interval '1 day') AS d(day_date)
  LEFT JOIN (
    SELECT
      (o.placed_at AT TIME ZONE v_rest.timezone)::date AS local_date,
      count(*) FILTER (WHERE o.status NOT IN ('cancelled', 'rejected'))::integer AS valid_orders,
      count(*) FILTER (WHERE o.status IN ('cancelled', 'rejected'))::integer AS cancelled_orders,
      round(COALESCE(sum(o.subtotal_amount) FILTER (WHERE o.status NOT IN ('cancelled', 'rejected')), 0), v_scale) AS gross_sales,
      round(COALESCE(sum(o.tax_amount) FILTER (WHERE o.status NOT IN ('cancelled', 'rejected')), 0), v_scale) AS tax_charged,
      round(COALESCE(sum(o.total_amount) FILTER (WHERE o.status NOT IN ('cancelled', 'rejected')), 0), v_scale) AS total_value
    FROM public.orders AS o
    WHERE o.restaurant_id = p_restaurant_id
      AND o.placed_at >= v_start_ts
      AND o.placed_at < v_end_ts
    GROUP BY 1
  ) AS agg ON agg.local_date = d.day_date::date;

  -- Order status distribution
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object('status', s.status, 'count', s.cnt)
      ORDER BY s.cnt DESC, s.status ASC
    ),
    '[]'::jsonb
  )
  INTO v_status_dist
  FROM (
    SELECT o.status, count(*)::integer AS cnt
    FROM public.orders AS o
    WHERE o.restaurant_id = p_restaurant_id
      AND o.placed_at >= v_start_ts
      AND o.placed_at < v_end_ts
    GROUP BY o.status
  ) AS s;

  -- Peak ordering hours (0..23 in restaurant timezone)
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'hour', h.hr,
        'orderCount', COALESCE(agg.cnt, 0),
        'totalOrderValue', COALESCE(agg.val, 0)
      )
      ORDER BY h.hr ASC
    ),
    '[]'::jsonb
  )
  INTO v_peak_hours
  FROM generate_series(0, 23) AS h(hr)
  LEFT JOIN (
    SELECT
      EXTRACT(HOUR FROM (o.placed_at AT TIME ZONE v_rest.timezone))::integer AS local_hr,
      count(*)::integer AS cnt,
      round(COALESCE(sum(o.total_amount), 0), v_scale) AS val
    FROM public.orders AS o
    WHERE o.restaurant_id = p_restaurant_id
      AND o.placed_at >= v_start_ts
      AND o.placed_at < v_end_ts
      AND o.status NOT IN ('cancelled', 'rejected')
    GROUP BY 1
  ) AS agg ON agg.local_hr = h.hr;

  -- Top 5 best-selling menu items (strictly from order_items snapshots)
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'menuItemId', t.menu_item_id,
        'itemName', t.item_name,
        'quantitySold', t.qty_sold,
        'revenue', t.revenue,
        'orderCount', t.order_cnt
      )
      ORDER BY t.qty_sold DESC, t.revenue DESC
    ),
    '[]'::jsonb
  )
  INTO v_top_items
  FROM (
    SELECT
      oi.menu_item_id,
      max(oi.item_name_snapshot) AS item_name,
      sum(oi.quantity)::integer AS qty_sold,
      round(sum(oi.line_total_amount), v_scale) AS revenue,
      count(DISTINCT oi.order_id)::integer AS order_cnt
    FROM public.order_items AS oi
    JOIN public.orders AS o
      ON o.restaurant_id = oi.restaurant_id AND o.id = oi.order_id
    WHERE oi.restaurant_id = p_restaurant_id
      AND o.placed_at >= v_start_ts
      AND o.placed_at < v_end_ts
      AND o.status NOT IN ('cancelled', 'rejected')
    GROUP BY oi.menu_item_id, oi.item_name_snapshot
    ORDER BY qty_sold DESC, revenue DESC
    LIMIT 5
  ) AS t;

  -- Anonymous dining sessions summary
  SELECT
    count(*)::integer AS total_sessions,
    count(*) FILTER (WHERE ds.status = 'active' AND ds.expires_at > now())::integer AS active_sessions
  INTO v_sessions_rec
  FROM public.dining_sessions AS ds
  WHERE ds.restaurant_id = p_restaurant_id
    AND ds.started_at >= v_start_ts
    AND ds.started_at < v_end_ts;

  -- Waiter service requests summary
  SELECT
    count(*)::integer AS total_requests,
    count(*) FILTER (WHERE sr.status = 'completed')::integer AS completed_requests,
    round(
      avg(EXTRACT(EPOCH FROM (sr.completed_at - sr.created_at)) / 60.0)
      FILTER (WHERE sr.completed_at IS NOT NULL AND sr.completed_at >= sr.created_at)::numeric,
      1
    ) AS avg_resolution_minutes
  INTO v_service_rec
  FROM public.service_requests AS sr
  WHERE sr.restaurant_id = p_restaurant_id
    AND sr.created_at >= v_start_ts
    AND sr.created_at < v_end_ts;

  RETURN jsonb_build_object(
    'restaurant', jsonb_build_object(
      'id', v_rest.id,
      'name', v_rest.name,
      'currency', v_rest.currency,
      'timezone', v_rest.timezone
    ),
    'period', jsonb_build_object(
      'startDate', to_char(p_start_date, 'YYYY-MM-DD'),
      'endDate', to_char(p_end_date, 'YYYY-MM-DD'),
      'days', v_span_days,
      'compareMode', v_clean_compare,
      'compareStartDate', CASE WHEN v_comp_start_date IS NOT NULL THEN to_char(v_comp_start_date, 'YYYY-MM-DD') ELSE NULL END,
      'compareEndDate', CASE WHEN v_comp_end_date IS NOT NULL THEN to_char(v_comp_end_date, 'YYYY-MM-DD') ELSE NULL END
    ),
    'summary', jsonb_build_object(
      'grossOrderSales', v_curr.gross_order_sales,
      'taxCharged', v_curr.tax_charged,
      'totalOrderValue', v_curr.total_order_value,
      'completedOrderValue', v_curr.completed_order_value,
      'totalOrders', v_curr.total_orders,
      'validOrders', v_curr.valid_orders,
      'completedOrders', v_curr.completed_orders,
      'cancelledOrders', v_curr.cancelled_orders,
      'completionRatePercent', CASE
        WHEN v_curr.total_orders > 0 THEN round((100.0 * v_curr.completed_orders / v_curr.total_orders)::numeric, 1)
        ELSE 0
      END,
      'averageOrderValue', v_curr.average_order_value,
      'avgPrepTimeMinutes', v_curr.avg_prep_time_minutes,
      'medianPrepTimeMinutes', v_curr.median_prep_time_minutes,
      'totalSessions', v_sessions_rec.total_sessions,
      'activeSessions', v_sessions_rec.active_sessions,
      'totalServiceRequests', v_service_rec.total_requests,
      'completedServiceRequests', v_service_rec.completed_requests,
      'avgServiceResolutionMinutes', v_service_rec.avg_resolution_minutes
    ),
    'comparison', CASE
      WHEN v_comp_start_ts IS NULL THEN NULL
      ELSE jsonb_build_object(
        'grossOrderSales', v_prev.gross_order_sales,
        'totalOrderValue', v_prev.total_order_value,
        'totalOrders', v_prev.total_orders,
        'completedOrders', v_prev.completed_orders,
        'averageOrderValue', v_prev.average_order_value
      )
    END,
    'dailyTrend', v_daily_trend,
    'statusDistribution', v_status_dist,
    'peakHours', v_peak_hours,
    'topItems', v_top_items,
    'moduleAvailability', jsonb_build_object(
      'ordersAndSales', true,
      'menuPerformance', true,
      'kitchenPrepTime', true,
      'anonymousSessions', true,
      'serviceRequests', true,
      'billingAndPayments', false,
      'inventoryAndRecipes', false,
      'customerIdentity', false
    )
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. RPC 2: Sales Analytics (Daily / Weekly / Monthly Breakdown)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_analytics_sales(
  p_restaurant_id uuid,
  p_start_date date,
  p_end_date date,
  p_granularity text DEFAULT 'day'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_rest record;
  v_scale integer;
  v_clean_gran text := lower(btrim(COALESCE(p_granularity, 'day')));
  v_start_ts timestamptz;
  v_end_ts timestamptz;
  v_series jsonb;
  v_totals record;
BEGIN
  PERFORM public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager'],
    false
  );

  IF p_start_date IS NULL OR p_end_date IS NULL OR p_end_date < p_start_date
     OR ((p_end_date - p_start_date) + 1) > 366 THEN
    RAISE EXCEPTION 'Invalid analytics date range.'
      USING ERRCODE = '22023', HINT = 'INVALID_DATE_RANGE';
  END IF;

  IF v_clean_gran NOT IN ('day', 'week', 'month') THEN
    RAISE EXCEPTION 'Granularity must be day, week, or month.'
      USING ERRCODE = '22023', HINT = 'INVALID_GRANULARITY';
  END IF;

  SELECT r.id, r.currency, r.timezone
  INTO v_rest
  FROM public.restaurants AS r
  WHERE r.id = p_restaurant_id;

  v_scale := public.get_currency_decimal_scale(v_rest.currency);
  v_start_ts := (p_start_date::timestamp AT TIME ZONE v_rest.timezone);
  v_end_ts := ((p_end_date + 1)::timestamp AT TIME ZONE v_rest.timezone);

  SELECT
    count(*) FILTER (WHERE o.status NOT IN ('cancelled', 'rejected'))::integer AS valid_orders,
    count(*) FILTER (WHERE o.status = 'served')::integer AS completed_orders,
    count(*) FILTER (WHERE o.status IN ('cancelled', 'rejected'))::integer AS cancelled_orders,
    COALESCE(round(sum(o.subtotal_amount) FILTER (WHERE o.status NOT IN ('cancelled', 'rejected')), v_scale), 0) AS gross_order_sales,
    COALESCE(round(sum(o.tax_amount) FILTER (WHERE o.status NOT IN ('cancelled', 'rejected')), v_scale), 0) AS tax_charged,
    COALESCE(round(sum(o.total_amount) FILTER (WHERE o.status NOT IN ('cancelled', 'rejected')), v_scale), 0) AS total_order_value,
    COALESCE(round(sum(o.total_amount) FILTER (WHERE o.status = 'served'), v_scale), 0) AS completed_order_value,
    COALESCE(round(sum(o.total_amount) FILTER (WHERE o.status IN ('cancelled', 'rejected')), v_scale), 0) AS cancelled_order_value
  INTO v_totals
  FROM public.orders AS o
  WHERE o.restaurant_id = p_restaurant_id
    AND o.placed_at >= v_start_ts
    AND o.placed_at < v_end_ts;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'bucketDate', to_char(b.bucket_date, 'YYYY-MM-DD'),
        'orderCount', b.valid_orders,
        'completedOrders', b.completed_orders,
        'cancelledOrders', b.cancelled_orders,
        'grossOrderSales', b.gross_sales,
        'taxCharged', b.tax_charged,
        'totalOrderValue', b.total_value,
        'completedOrderValue', b.completed_value
      )
      ORDER BY b.bucket_date ASC
    ),
    '[]'::jsonb
  )
  INTO v_series
  FROM (
    SELECT
      date_trunc(v_clean_gran, (o.placed_at AT TIME ZONE v_rest.timezone))::date AS bucket_date,
      count(*) FILTER (WHERE o.status NOT IN ('cancelled', 'rejected'))::integer AS valid_orders,
      count(*) FILTER (WHERE o.status = 'served')::integer AS completed_orders,
      count(*) FILTER (WHERE o.status IN ('cancelled', 'rejected'))::integer AS cancelled_orders,
      round(COALESCE(sum(o.subtotal_amount) FILTER (WHERE o.status NOT IN ('cancelled', 'rejected')), 0), v_scale) AS gross_sales,
      round(COALESCE(sum(o.tax_amount) FILTER (WHERE o.status NOT IN ('cancelled', 'rejected')), 0), v_scale) AS tax_charged,
      round(COALESCE(sum(o.total_amount) FILTER (WHERE o.status NOT IN ('cancelled', 'rejected')), 0), v_scale) AS total_value,
      round(COALESCE(sum(o.total_amount) FILTER (WHERE o.status = 'served'), 0), v_scale) AS completed_value
    FROM public.orders AS o
    WHERE o.restaurant_id = p_restaurant_id
      AND o.placed_at >= v_start_ts
      AND o.placed_at < v_end_ts
    GROUP BY 1
  ) AS b;

  RETURN jsonb_build_object(
    'currency', v_rest.currency,
    'timezone', v_rest.timezone,
    'granularity', v_clean_gran,
    'totals', jsonb_build_object(
      'validOrders', v_totals.valid_orders,
      'completedOrders', v_totals.completed_orders,
      'cancelledOrders', v_totals.cancelled_orders,
      'grossOrderSales', v_totals.gross_order_sales,
      'taxCharged', v_totals.tax_charged,
      'totalOrderValue', v_totals.total_order_value,
      'completedOrderValue', v_totals.completed_order_value,
      'cancelledOrderValue', v_totals.cancelled_order_value,
      'discounts', NULL,
      'serviceCharges', NULL,
      'refunds', NULL,
      'collectedRevenue', NULL,
      'pendingBalance', NULL
    ),
    'series', v_series,
    'billingAvailable', false
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. RPC 3: Order & Kitchen Preparation Analytics
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_analytics_orders(
  p_restaurant_id uuid,
  p_start_date date,
  p_end_date date
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_rest record;
  v_scale integer;
  v_start_ts timestamptz;
  v_end_ts timestamptz;
  v_status_counts jsonb;
  v_hourly jsonb;
  v_dow jsonb;
  v_prep record;
BEGIN
  PERFORM public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager'],
    false
  );

  IF p_start_date IS NULL OR p_end_date IS NULL OR p_end_date < p_start_date
     OR ((p_end_date - p_start_date) + 1) > 366 THEN
    RAISE EXCEPTION 'Invalid analytics date range.'
      USING ERRCODE = '22023', HINT = 'INVALID_DATE_RANGE';
  END IF;

  SELECT r.id, r.currency, r.timezone
  INTO v_rest
  FROM public.restaurants AS r
  WHERE r.id = p_restaurant_id;

  v_scale := public.get_currency_decimal_scale(v_rest.currency);
  v_start_ts := (p_start_date::timestamp AT TIME ZONE v_rest.timezone);
  v_end_ts := ((p_end_date + 1)::timestamp AT TIME ZONE v_rest.timezone);

  SELECT COALESCE(
    jsonb_object_agg(s.status, s.cnt),
    '{}'::jsonb
  )
  INTO v_status_counts
  FROM (
    SELECT o.status, count(*)::integer AS cnt
    FROM public.orders AS o
    WHERE o.restaurant_id = p_restaurant_id
      AND o.placed_at >= v_start_ts
      AND o.placed_at < v_end_ts
    GROUP BY o.status
  ) AS s;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'hour', h.hr,
        'orderCount', COALESCE(agg.cnt, 0),
        'avgPrepMinutes', agg.avg_prep
      )
      ORDER BY h.hr ASC
    ),
    '[]'::jsonb
  )
  INTO v_hourly
  FROM generate_series(0, 23) AS h(hr)
  LEFT JOIN (
    SELECT
      EXTRACT(HOUR FROM (o.placed_at AT TIME ZONE v_rest.timezone))::integer AS local_hr,
      count(*)::integer AS cnt,
      round(
        avg(EXTRACT(EPOCH FROM (o.ready_at - COALESCE(o.preparing_at, o.accepted_at, o.placed_at))) / 60.0)
        FILTER (WHERE o.ready_at IS NOT NULL AND o.ready_at >= COALESCE(o.preparing_at, o.accepted_at, o.placed_at))::numeric,
        1
      ) AS avg_prep
    FROM public.orders AS o
    WHERE o.restaurant_id = p_restaurant_id
      AND o.placed_at >= v_start_ts
      AND o.placed_at < v_end_ts
      AND o.status NOT IN ('cancelled', 'rejected')
    GROUP BY 1
  ) AS agg ON agg.local_hr = h.hr;

  -- Day-of-week breakdown (0 = Sunday .. 6 = Saturday)
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'dayOfWeek', d.dow,
        'isWeekend', d.dow IN (0, 6),
        'orderCount', COALESCE(agg.cnt, 0),
        'totalOrderValue', COALESCE(agg.val, 0)
      )
      ORDER BY d.dow ASC
    ),
    '[]'::jsonb
  )
  INTO v_dow
  FROM generate_series(0, 6) AS d(dow)
  LEFT JOIN (
    SELECT
      EXTRACT(DOW FROM (o.placed_at AT TIME ZONE v_rest.timezone))::integer AS local_dow,
      count(*)::integer AS cnt,
      round(COALESCE(sum(o.total_amount), 0), v_scale) AS val
    FROM public.orders AS o
    WHERE o.restaurant_id = p_restaurant_id
      AND o.placed_at >= v_start_ts
      AND o.placed_at < v_end_ts
      AND o.status NOT IN ('cancelled', 'rejected')
    GROUP BY 1
  ) AS agg ON agg.local_dow = d.dow;

  SELECT
    count(*) FILTER (WHERE o.ready_at IS NOT NULL AND o.ready_at >= COALESCE(o.preparing_at, o.accepted_at, o.placed_at))::integer AS measured_orders,
    round(
      avg(EXTRACT(EPOCH FROM (o.ready_at - COALESCE(o.preparing_at, o.accepted_at, o.placed_at))) / 60.0)
      FILTER (WHERE o.ready_at IS NOT NULL AND o.ready_at >= COALESCE(o.preparing_at, o.accepted_at, o.placed_at))::numeric,
      1
    ) AS avg_prep_minutes,
    round(
      (
        percentile_cont(0.5) WITHIN GROUP (
          ORDER BY EXTRACT(EPOCH FROM (o.ready_at - COALESCE(o.preparing_at, o.accepted_at, o.placed_at))) / 60.0
        ) FILTER (WHERE o.ready_at IS NOT NULL AND o.ready_at >= COALESCE(o.preparing_at, o.accepted_at, o.placed_at))
      )::numeric,
      1
    ) AS median_prep_minutes,
    round(
      max(EXTRACT(EPOCH FROM (o.ready_at - COALESCE(o.preparing_at, o.accepted_at, o.placed_at))) / 60.0)
      FILTER (WHERE o.ready_at IS NOT NULL AND o.ready_at >= COALESCE(o.preparing_at, o.accepted_at, o.placed_at))::numeric,
      1
    ) AS max_prep_minutes
  INTO v_prep
  FROM public.orders AS o
  WHERE o.restaurant_id = p_restaurant_id
    AND o.placed_at >= v_start_ts
    AND o.placed_at < v_end_ts;

  RETURN jsonb_build_object(
    'currency', v_rest.currency,
    'timezone', v_rest.timezone,
    'statusCounts', v_status_counts,
    'hourlyBreakdown', v_hourly,
    'dayOfWeekBreakdown', v_dow,
    'preparation', jsonb_build_object(
      'measuredOrders', v_prep.measured_orders,
      'avgPrepMinutes', v_prep.avg_prep_minutes,
      'medianPrepMinutes', v_prep.median_prep_minutes,
      'maxPrepMinutes', v_prep.max_prep_minutes
    )
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. RPC 4: Menu Performance Analytics (Snapshot-Based, New-Item Aware)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_analytics_menu(
  p_restaurant_id uuid,
  p_start_date date,
  p_end_date date,
  p_category_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_rest record;
  v_scale integer;
  v_start_ts timestamptz;
  v_end_ts timestamptz;
  v_items jsonb;
  v_categories jsonb;
  v_variants jsonb;
BEGIN
  PERFORM public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager'],
    false
  );

  IF p_start_date IS NULL OR p_end_date IS NULL OR p_end_date < p_start_date
     OR ((p_end_date - p_start_date) + 1) > 366 THEN
    RAISE EXCEPTION 'Invalid analytics date range.'
      USING ERRCODE = '22023', HINT = 'INVALID_DATE_RANGE';
  END IF;

  SELECT r.id, r.currency, r.timezone
  INTO v_rest
  FROM public.restaurants AS r
  WHERE r.id = p_restaurant_id;

  v_scale := public.get_currency_decimal_scale(v_rest.currency);
  v_start_ts := (p_start_date::timestamp AT TIME ZONE v_rest.timezone);
  v_end_ts := ((p_end_date + 1)::timestamp AT TIME ZONE v_rest.timezone);

  -- Item performance strictly from order_items historical snapshots
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'menuItemId', r.menu_item_id,
        'itemName', r.item_name,
        'categoryId', r.category_id,
        'categoryName', r.category_name,
        'isArchivedOrDeleted', r.is_archived_or_deleted,
        'isNewItem', r.is_new_item,
        'quantitySold', r.qty_sold,
        'revenue', r.revenue,
        'averageSellingPrice', r.avg_price,
        'orderCount', r.order_cnt
      )
      ORDER BY r.qty_sold DESC, r.revenue DESC
    ),
    '[]'::jsonb
  )
  INTO v_items
  FROM (
    SELECT
      oi.menu_item_id,
      max(oi.item_name_snapshot) AS item_name,
      mi.category_id,
      COALESCE(mc.name, 'Uncategorized / Deleted') AS category_name,
      (mi.id IS NULL OR mi.is_archived = true) AS is_archived_or_deleted,
      (mi.created_at IS NOT NULL AND mi.created_at > (v_end_ts - interval '7 days')) AS is_new_item,
      sum(oi.quantity)::integer AS qty_sold,
      round(sum(oi.line_total_amount), v_scale) AS revenue,
      round(sum(oi.line_total_amount) / NULLIF(sum(oi.quantity), 0), v_scale) AS avg_price,
      count(DISTINCT oi.order_id)::integer AS order_cnt
    FROM public.order_items AS oi
    JOIN public.orders AS o
      ON o.restaurant_id = oi.restaurant_id AND o.id = oi.order_id
    LEFT JOIN public.menu_items AS mi
      ON mi.restaurant_id = oi.restaurant_id AND mi.id = oi.menu_item_id
    LEFT JOIN public.menu_categories AS mc
      ON mc.restaurant_id = mi.restaurant_id AND mc.id = mi.category_id
    WHERE oi.restaurant_id = p_restaurant_id
      AND o.placed_at >= v_start_ts
      AND o.placed_at < v_end_ts
      AND o.status NOT IN ('cancelled', 'rejected')
      AND (p_category_id IS NULL OR mi.category_id = p_category_id)
    GROUP BY oi.menu_item_id, oi.item_name_snapshot, mi.category_id, mc.name, mi.id, mi.is_archived, mi.created_at
  ) AS r;

  -- Category performance
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'categoryId', c.category_id,
        'categoryName', c.category_name,
        'quantitySold', c.qty_sold,
        'revenue', c.revenue,
        'orderCount', c.order_cnt
      )
      ORDER BY c.revenue DESC, c.qty_sold DESC
    ),
    '[]'::jsonb
  )
  INTO v_categories
  FROM (
    SELECT
      mi.category_id,
      COALESCE(mc.name, 'Uncategorized / Deleted') AS category_name,
      sum(oi.quantity)::integer AS qty_sold,
      round(sum(oi.line_total_amount), v_scale) AS revenue,
      count(DISTINCT oi.order_id)::integer AS order_cnt
    FROM public.order_items AS oi
    JOIN public.orders AS o
      ON o.restaurant_id = oi.restaurant_id AND o.id = oi.order_id
    LEFT JOIN public.menu_items AS mi
      ON mi.restaurant_id = oi.restaurant_id AND mi.id = oi.menu_item_id
    LEFT JOIN public.menu_categories AS mc
      ON mc.restaurant_id = mi.restaurant_id AND mc.id = mi.category_id
    WHERE oi.restaurant_id = p_restaurant_id
      AND o.placed_at >= v_start_ts
      AND o.placed_at < v_end_ts
      AND o.status NOT IN ('cancelled', 'rejected')
    GROUP BY mi.category_id, mc.name
  ) AS c;

  -- Variant snapshot breakdown (top 20 variants sold)
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'itemName', v.item_name,
        'variantLabel', v.variant_label,
        'quantitySold', v.qty_sold,
        'revenue', v.revenue
      )
      ORDER BY v.qty_sold DESC, v.revenue DESC
    ),
    '[]'::jsonb
  )
  INTO v_variants
  FROM (
    SELECT
      oi.item_name_snapshot AS item_name,
      oi.variant_label_snapshot AS variant_label,
      sum(oi.quantity)::integer AS qty_sold,
      round(sum(oi.line_total_amount), v_scale) AS revenue
    FROM public.order_items AS oi
    JOIN public.orders AS o
      ON o.restaurant_id = oi.restaurant_id AND o.id = oi.order_id
    WHERE oi.restaurant_id = p_restaurant_id
      AND o.placed_at >= v_start_ts
      AND o.placed_at < v_end_ts
      AND o.status NOT IN ('cancelled', 'rejected')
      AND oi.variant_label_snapshot IS NOT NULL
    GROUP BY oi.item_name_snapshot, oi.variant_label_snapshot
    ORDER BY qty_sold DESC, revenue DESC
    LIMIT 20
  ) AS v;

  RETURN jsonb_build_object(
    'currency', v_rest.currency,
    'timezone', v_rest.timezone,
    'items', v_items,
    'categories', v_categories,
    'variants', v_variants
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. RPC 5: Anonymous Dining Sessions, Table Utilization & Service Requests
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_analytics_sessions_and_service(
  p_restaurant_id uuid,
  p_start_date date,
  p_end_date date
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_rest record;
  v_scale integer;
  v_start_ts timestamptz;
  v_end_ts timestamptz;
  v_sess record;
  v_tables jsonb;
  v_sr_types jsonb;
BEGIN
  PERFORM public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager'],
    false
  );

  IF p_start_date IS NULL OR p_end_date IS NULL OR p_end_date < p_start_date
     OR ((p_end_date - p_start_date) + 1) > 366 THEN
    RAISE EXCEPTION 'Invalid analytics date range.'
      USING ERRCODE = '22023', HINT = 'INVALID_DATE_RANGE';
  END IF;

  SELECT r.id, r.currency, r.timezone
  INTO v_rest
  FROM public.restaurants AS r
  WHERE r.id = p_restaurant_id;

  v_scale := public.get_currency_decimal_scale(v_rest.currency);
  v_start_ts := (p_start_date::timestamp AT TIME ZONE v_rest.timezone);
  v_end_ts := ((p_end_date + 1)::timestamp AT TIME ZONE v_rest.timezone);

  SELECT
    count(*)::integer AS total_sessions,
    count(*) FILTER (WHERE sub.order_cnt > 0)::integer AS ordering_sessions,
    COALESCE(round(avg(sub.order_cnt)::numeric, 2), 0) AS avg_orders_per_session,
    COALESCE(round(avg(sub.session_spend) FILTER (WHERE sub.order_cnt > 0), v_scale), 0) AS avg_spend_per_ordering_session
  INTO v_sess
  FROM (
    SELECT
      ds.id,
      count(o.id) FILTER (WHERE o.status NOT IN ('cancelled', 'rejected'))::integer AS order_cnt,
      COALESCE(sum(o.total_amount) FILTER (WHERE o.status NOT IN ('cancelled', 'rejected')), 0) AS session_spend
    FROM public.dining_sessions AS ds
    LEFT JOIN public.orders AS o
      ON o.restaurant_id = ds.restaurant_id AND o.session_id = ds.id
    WHERE ds.restaurant_id = p_restaurant_id
      AND ds.started_at >= v_start_ts
      AND ds.started_at < v_end_ts
    GROUP BY ds.id
  ) AS sub;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'tableId', t.id,
        'tableNumber', t.table_number,
        'displayName', t.display_name,
        'sessionCount', t.sess_cnt,
        'orderCount', t.ord_cnt,
        'totalOrderValue', t.ord_val
      )
      ORDER BY t.ord_val DESC, t.sess_cnt DESC
    ),
    '[]'::jsonb
  )
  INTO v_tables
  FROM (
    SELECT
      rt.id,
      rt.table_number,
      rt.display_name,
      count(DISTINCT ds.id)::integer AS sess_cnt,
      count(DISTINCT o.id) FILTER (WHERE o.status NOT IN ('cancelled', 'rejected'))::integer AS ord_cnt,
      round(COALESCE(sum(o.total_amount) FILTER (WHERE o.status NOT IN ('cancelled', 'rejected')), 0), v_scale) AS ord_val
    FROM public.restaurant_tables AS rt
    LEFT JOIN public.dining_sessions AS ds
      ON ds.restaurant_id = rt.restaurant_id
     AND ds.table_id = rt.id
     AND ds.started_at >= v_start_ts
     AND ds.started_at < v_end_ts
    LEFT JOIN public.orders AS o
      ON o.restaurant_id = rt.restaurant_id
     AND o.table_id = rt.id
     AND o.placed_at >= v_start_ts
     AND o.placed_at < v_end_ts
    WHERE rt.restaurant_id = p_restaurant_id
    GROUP BY rt.id, rt.table_number, rt.display_name
  ) AS t;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'requestType', sr.request_type,
        'totalCount', sr.cnt,
        'completedCount', sr.comp_cnt,
        'avgResolutionMinutes', sr.avg_min
      )
      ORDER BY sr.cnt DESC
    ),
    '[]'::jsonb
  )
  INTO v_sr_types
  FROM (
    SELECT
      s.request_type,
      count(*)::integer AS cnt,
      count(*) FILTER (WHERE s.status = 'completed')::integer AS comp_cnt,
      round(
        avg(EXTRACT(EPOCH FROM (s.completed_at - s.created_at)) / 60.0)
        FILTER (WHERE s.completed_at IS NOT NULL AND s.completed_at >= s.created_at)::numeric,
        1
      ) AS avg_min
    FROM public.service_requests AS s
    WHERE s.restaurant_id = p_restaurant_id
      AND s.created_at >= v_start_ts
      AND s.created_at < v_end_ts
    GROUP BY s.request_type
  ) AS sr;

  RETURN jsonb_build_object(
    'currency', v_rest.currency,
    'timezone', v_rest.timezone,
    'customerIdentityAvailable', false,
    'note', 'Dining sessions are anonymous QR table sessions and do not represent uniquely identified individuals.',
    'sessions', jsonb_build_object(
      'totalSessions', v_sess.total_sessions,
      'orderingSessions', v_sess.ordering_sessions,
      'avgOrdersPerSession', v_sess.avg_orders_per_session,
      'avgSpendPerOrderingSession', v_sess.avg_spend_per_ordering_session
    ),
    'tables', v_tables,
    'serviceRequestsByType', v_sr_types
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. RPC 6: Paginated Orders Report (Filters, Sorting, Summary Totals & CSV)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_report_orders_page(
  p_restaurant_id uuid,
  p_start_date date,
  p_end_date date,
  p_status text DEFAULT NULL,
  p_search text DEFAULT NULL,
  p_sort_by text DEFAULT 'placed_at',
  p_sort_dir text DEFAULT 'desc',
  p_page integer DEFAULT 1,
  p_page_size integer DEFAULT 25
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_rest record;
  v_scale integer;
  v_start_ts timestamptz;
  v_end_ts timestamptz;
  v_clean_status text := NULLIF(lower(btrim(COALESCE(p_status, ''))), '');
  v_clean_search text := NULLIF(btrim(COALESCE(p_search, '')), '');
  v_clean_sort text := lower(btrim(COALESCE(p_sort_by, 'placed_at')));
  v_clean_dir text := lower(btrim(COALESCE(p_sort_dir, 'desc')));
  v_page integer := GREATEST(1, COALESCE(p_page, 1));
  v_page_size integer := LEAST(500, GREATEST(1, COALESCE(p_page_size, 25)));
  v_offset integer := (v_page - 1) * v_page_size;
  v_summary record;
  v_rows jsonb;
BEGIN
  PERFORM public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager'],
    false
  );

  IF p_start_date IS NULL OR p_end_date IS NULL OR p_end_date < p_start_date
     OR ((p_end_date - p_start_date) + 1) > 366 THEN
    RAISE EXCEPTION 'Invalid report date range.'
      USING ERRCODE = '22023', HINT = 'INVALID_DATE_RANGE';
  END IF;

  IF v_clean_status IS NOT NULL
     AND v_clean_status NOT IN ('placed', 'accepted', 'preparing', 'ready', 'served', 'rejected', 'cancelled') THEN
    RAISE EXCEPTION 'Invalid order status filter.'
      USING ERRCODE = '22023', HINT = 'INVALID_ORDER_STATUS';
  END IF;

  IF v_clean_sort NOT IN ('placed_at', 'total_amount', 'status', 'order_number') THEN
    v_clean_sort := 'placed_at';
  END IF;
  IF v_clean_dir NOT IN ('asc', 'desc') THEN
    v_clean_dir := 'desc';
  END IF;

  SELECT r.id, r.currency, r.timezone
  INTO v_rest
  FROM public.restaurants AS r
  WHERE r.id = p_restaurant_id;

  v_scale := public.get_currency_decimal_scale(v_rest.currency);
  v_start_ts := (p_start_date::timestamp AT TIME ZONE v_rest.timezone);
  v_end_ts := ((p_end_date + 1)::timestamp AT TIME ZONE v_rest.timezone);

  SELECT
    count(*)::integer AS total_count,
    COALESCE(round(sum(o.subtotal_amount) FILTER (WHERE o.status NOT IN ('cancelled', 'rejected')), v_scale), 0) AS gross_order_sales,
    COALESCE(round(sum(o.tax_amount) FILTER (WHERE o.status NOT IN ('cancelled', 'rejected')), v_scale), 0) AS tax_charged,
    COALESCE(round(sum(o.total_amount) FILTER (WHERE o.status NOT IN ('cancelled', 'rejected')), v_scale), 0) AS total_order_value
  INTO v_summary
  FROM public.orders AS o
  JOIN public.restaurant_tables AS t
    ON t.restaurant_id = o.restaurant_id AND t.id = o.table_id
  WHERE o.restaurant_id = p_restaurant_id
    AND o.placed_at >= v_start_ts
    AND o.placed_at < v_end_ts
    AND (v_clean_status IS NULL OR o.status = v_clean_status)
    AND (
      v_clean_search IS NULL
      OR o.order_number ILIKE ('%' || v_clean_search || '%')
      OR t.table_number ILIKE ('%' || v_clean_search || '%')
    );

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', q.id,
        'orderNumber', q.order_number,
        'tableNumber', q.table_number,
        'status', q.status,
        'itemCount', q.item_count,
        'subtotalAmount', q.subtotal_amount,
        'taxAmount', q.tax_amount,
        'totalAmount', q.total_amount,
        'currency', q.currency,
        'prepMinutes', q.prep_minutes,
        'placedAt', q.placed_at,
        'servedAt', q.served_at
      )
    ),
    '[]'::jsonb
  )
  INTO v_rows
  FROM (
    SELECT
      o.id,
      o.order_number,
      t.table_number,
      o.status,
      COALESCE((SELECT sum(oi.quantity)::integer FROM public.order_items AS oi WHERE oi.order_id = o.id), 0) AS item_count,
      o.subtotal_amount,
      o.tax_amount,
      o.total_amount,
      o.currency,
      CASE
        WHEN o.ready_at IS NOT NULL AND o.ready_at >= COALESCE(o.preparing_at, o.accepted_at, o.placed_at)
        THEN round((EXTRACT(EPOCH FROM (o.ready_at - COALESCE(o.preparing_at, o.accepted_at, o.placed_at))) / 60.0)::numeric, 1)
        ELSE NULL
      END AS prep_minutes,
      o.placed_at,
      o.served_at
    FROM public.orders AS o
    JOIN public.restaurant_tables AS t
      ON t.restaurant_id = o.restaurant_id AND t.id = o.table_id
    WHERE o.restaurant_id = p_restaurant_id
      AND o.placed_at >= v_start_ts
      AND o.placed_at < v_end_ts
      AND (v_clean_status IS NULL OR o.status = v_clean_status)
      AND (
        v_clean_search IS NULL
        OR o.order_number ILIKE ('%' || v_clean_search || '%')
        OR t.table_number ILIKE ('%' || v_clean_search || '%')
      )
    ORDER BY
      CASE WHEN v_clean_sort = 'placed_at'    AND v_clean_dir = 'asc'  THEN o.placed_at END ASC,
      CASE WHEN v_clean_sort = 'placed_at'    AND v_clean_dir = 'desc' THEN o.placed_at END DESC,
      CASE WHEN v_clean_sort = 'total_amount' AND v_clean_dir = 'asc'  THEN o.total_amount END ASC,
      CASE WHEN v_clean_sort = 'total_amount' AND v_clean_dir = 'desc' THEN o.total_amount END DESC,
      CASE WHEN v_clean_sort = 'status'       AND v_clean_dir = 'asc'  THEN o.status END ASC,
      CASE WHEN v_clean_sort = 'status'       AND v_clean_dir = 'desc' THEN o.status END DESC,
      CASE WHEN v_clean_sort = 'order_number' AND v_clean_dir = 'asc'  THEN o.order_number END ASC,
      CASE WHEN v_clean_sort = 'order_number' AND v_clean_dir = 'desc' THEN o.order_number END DESC,
      o.placed_at DESC
    LIMIT v_page_size
    OFFSET v_offset
  ) AS q;

  RETURN jsonb_build_object(
    'currency', v_rest.currency,
    'timezone', v_rest.timezone,
    'pagination', jsonb_build_object(
      'page', v_page,
      'pageSize', v_page_size,
      'totalCount', v_summary.total_count,
      'totalPages', GREATEST(1, ceil(v_summary.total_count::numeric / v_page_size)::integer)
    ),
    'summary', jsonb_build_object(
      'totalOrders', v_summary.total_count,
      'grossOrderSales', v_summary.gross_order_sales,
      'taxCharged', v_summary.tax_charged,
      'totalOrderValue', v_summary.total_order_value
    ),
    'rows', v_rows
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 8. Ownership & Strict EXECUTE Grants
-- ----------------------------------------------------------------------------
ALTER FUNCTION public.get_analytics_overview(uuid, date, date, text) OWNER TO postgres;
ALTER FUNCTION public.get_analytics_sales(uuid, date, date, text) OWNER TO postgres;
ALTER FUNCTION public.get_analytics_orders(uuid, date, date) OWNER TO postgres;
ALTER FUNCTION public.get_analytics_menu(uuid, date, date, uuid) OWNER TO postgres;
ALTER FUNCTION public.get_analytics_sessions_and_service(uuid, date, date) OWNER TO postgres;
ALTER FUNCTION public.get_report_orders_page(uuid, date, date, text, text, text, text, integer, integer) OWNER TO postgres;

REVOKE ALL ON FUNCTION
  public.get_analytics_overview(uuid, date, date, text),
  public.get_analytics_sales(uuid, date, date, text),
  public.get_analytics_orders(uuid, date, date),
  public.get_analytics_menu(uuid, date, date, uuid),
  public.get_analytics_sessions_and_service(uuid, date, date),
  public.get_report_orders_page(uuid, date, date, text, text, text, text, integer, integer)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  public.get_analytics_overview(uuid, date, date, text),
  public.get_analytics_sales(uuid, date, date, text),
  public.get_analytics_orders(uuid, date, date),
  public.get_analytics_menu(uuid, date, date, uuid),
  public.get_analytics_sessions_and_service(uuid, date, date),
  public.get_report_orders_page(uuid, date, date, text, text, text, text, integer, integer)
TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 9. Pre-Commit Verification Block (All Public Functions)
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_bad_count integer;
BEGIN
  SELECT count(*)
  INTO v_bad_count
  FROM pg_catalog.pg_proc AS p
  JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND (
      pg_catalog.pg_get_userbyid(p.proowner) <> 'postgres'
      OR NOT EXISTS (
        SELECT 1
        FROM pg_catalog.unnest(COALESCE(p.proconfig, ARRAY[]::text[])) AS cfg
        WHERE cfg IN ('search_path=', 'search_path=""')
      )
      OR EXISTS (
        SELECT 1
        FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) AS acl
        WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
      )
      OR has_function_privilege('anon', p.oid, 'EXECUTE')
    );

  IF v_bad_count > 0 THEN
    RAISE EXCEPTION
      'Migration 007 pre-commit verification failed: % public function(s) violate ownership, search_path, or PUBLIC/anon ACL policy.',
      v_bad_count
      USING ERRCODE = '42501';
  END IF;
END;
$$;
