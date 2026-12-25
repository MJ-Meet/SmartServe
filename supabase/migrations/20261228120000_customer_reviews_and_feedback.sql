-- ============================================================================
-- SmartServe — Migration 010: Phase 14 Customer Reviews, Ratings & Feedback
-- ============================================================================
-- Execution model:
--   ONE-TIME forward migration tracked by Supabase CLI migration history.
--   Explicit BEGIN/COMMIT statements are omitted so Supabase CLI wraps the
--   entire migration in a single transaction cleanly.
--
-- Prerequisites:
--   - Migrations 001 through 009 applied.
--   - Must execute as role "postgres" with BYPASSRLS or SUPERUSER capability.
--
-- Scope:
--   1. Adds 4 review configuration columns to public.restaurants:
--      reviews_enabled, google_review_url, review_auto_publish,
--      review_dimensions_enabled.
--   2. Three tenant-scoped tables (ENABLE + FORCE RLS, composite tenant FKs,
--      zero anon privileges, zero direct authenticated writes, owner/manager
--      SELECT RLS):
--      - public.customer_reviews (verified served-order feedback, 1 per order)
--      - public.review_moderation_history (immutable append-only audit trail)
--      - public.review_responses (auditable restaurant reply)
--   3. Extends public.restaurant_staff_audit_logs.action CHECK constraint.
--   4. Eight hardened SECURITY DEFINER RPCs (postgres-owned, SET search_path='',
--      zero PUBLIC/anon EXECUTE):
--      - Guest gateway (service_role ONLY): guest_get_session_reviews,
--        guest_submit_order_review
--      - Staff administration (authenticated + service_role):
--        get_review_dashboard_summary, list_restaurant_reviews,
--        moderate_restaurant_review, upsert_review_response,
--        get_restaurant_review_settings, update_restaurant_review_settings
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
      'Migration 010 must execute as role "postgres" (current_user is "%"). Aborting safely.',
      current_user
      USING ERRCODE = '42501';
  END IF;

  SELECT (r.rolsuper OR r.rolbypassrls)
  INTO v_can_bypass_rls
  FROM pg_catalog.pg_roles AS r
  WHERE r.rolname = 'postgres';

  IF COALESCE(v_can_bypass_rls, false) = false THEN
    RAISE EXCEPTION
      'Role "postgres" lacks BYPASSRLS/SUPERUSER capability required by Migration 010. Aborting safely.'
      USING ERRCODE = '42501';
  END IF;

  IF to_regclass('public.orders') IS NULL
     OR to_regclass('public.dining_sessions') IS NULL
     OR to_regclass('public.inventory_items') IS NULL
     OR to_regprocedure('public.guest_validate_session(text)') IS NULL
     OR to_regprocedure('public.internal_assert_restaurant_staff_actor(uuid, text[], boolean)') IS NULL THEN
    RAISE EXCEPTION
      'Migrations 001 through 009 are required before applying Migration 010.'
      USING ERRCODE = '42P01';
  END IF;
END;
$$;

-- ----------------------------------------------------------------------------
-- 1. Restaurant Review Settings Columns on public.restaurants
-- ----------------------------------------------------------------------------
ALTER TABLE public.restaurants
  ADD COLUMN IF NOT EXISTS reviews_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS google_review_url text,
  ADD COLUMN IF NOT EXISTS review_auto_publish boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS review_dimensions_enabled jsonb NOT NULL DEFAULT '{"food":true,"service":true,"value":true}'::jsonb;

ALTER TABLE public.restaurants
  DROP CONSTRAINT IF EXISTS chk_restaurants_google_review_url;

ALTER TABLE public.restaurants
  ADD CONSTRAINT chk_restaurants_google_review_url CHECK (
    google_review_url IS NULL
    OR (
      char_length(btrim(google_review_url)) BETWEEN 12 AND 500
      AND btrim(google_review_url) ~ '^https://[A-Za-z0-9.-]+(/[^\s]*)?$'
    )
  );

ALTER TABLE public.restaurants
  DROP CONSTRAINT IF EXISTS chk_restaurants_review_dimensions_obj;

ALTER TABLE public.restaurants
  ADD CONSTRAINT chk_restaurants_review_dimensions_obj CHECK (
    jsonb_typeof(review_dimensions_enabled) = 'object'
  );

-- ----------------------------------------------------------------------------
-- 2. Customer Reviews Table
-- ----------------------------------------------------------------------------
CREATE TABLE public.customer_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  table_id uuid NOT NULL,
  order_id uuid NOT NULL,
  dining_session_id uuid NOT NULL,
  idempotency_key uuid NOT NULL,
  overall_rating smallint NOT NULL,
  food_rating smallint,
  service_rating smallint,
  value_rating smallint,
  review_title text,
  review_text text,
  review_status text NOT NULL DEFAULT 'pending',
  is_verified_order boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_reviews_restaurant_order
    FOREIGN KEY (restaurant_id, order_id)
    REFERENCES public.orders(restaurant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT fk_reviews_restaurant_table_session
    FOREIGN KEY (restaurant_id, table_id, dining_session_id)
    REFERENCES public.dining_sessions(restaurant_id, table_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT uq_reviews_restaurant_id UNIQUE (restaurant_id, id),
  CONSTRAINT uq_reviews_restaurant_order UNIQUE (restaurant_id, order_id),
  CONSTRAINT uq_reviews_restaurant_idempotency UNIQUE (restaurant_id, idempotency_key),
  CONSTRAINT chk_reviews_overall_rating CHECK (overall_rating BETWEEN 1 AND 5),
  CONSTRAINT chk_reviews_food_rating CHECK (food_rating IS NULL OR food_rating BETWEEN 1 AND 5),
  CONSTRAINT chk_reviews_service_rating CHECK (service_rating IS NULL OR service_rating BETWEEN 1 AND 5),
  CONSTRAINT chk_reviews_value_rating CHECK (value_rating IS NULL OR value_rating BETWEEN 1 AND 5),
  CONSTRAINT chk_reviews_title_len CHECK (review_title IS NULL OR char_length(btrim(review_title)) BETWEEN 1 AND 120),
  CONSTRAINT chk_reviews_text_len CHECK (review_text IS NULL OR char_length(btrim(review_text)) BETWEEN 1 AND 1000),
  CONSTRAINT chk_reviews_status CHECK (review_status IN ('pending', 'published', 'hidden', 'flagged')),
  CONSTRAINT chk_reviews_version CHECK (version >= 1)
);

CREATE INDEX idx_reviews_restaurant_status_submitted
  ON public.customer_reviews (restaurant_id, review_status, submitted_at DESC);

CREATE INDEX idx_reviews_restaurant_rating
  ON public.customer_reviews (restaurant_id, overall_rating, submitted_at DESC);

CREATE INDEX idx_reviews_session
  ON public.customer_reviews (restaurant_id, dining_session_id);

CREATE TRIGGER trg_10_customer_reviews_set_updated_at
  BEFORE UPDATE ON public.customer_reviews
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 3. Review Moderation History (Immutable Append-Only Audit Trail)
-- ----------------------------------------------------------------------------
CREATE TABLE public.review_moderation_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  review_id uuid NOT NULL,
  previous_status text NOT NULL,
  new_status text NOT NULL,
  reason text NOT NULL,
  moderated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_review_mod_history_review
    FOREIGN KEY (restaurant_id, review_id)
    REFERENCES public.customer_reviews(restaurant_id, id)
    ON DELETE CASCADE,
  CONSTRAINT chk_review_mod_prev CHECK (previous_status IN ('pending', 'published', 'hidden', 'flagged')),
  CONSTRAINT chk_review_mod_new CHECK (new_status IN ('pending', 'published', 'hidden', 'flagged')),
  CONSTRAINT chk_review_mod_reason_len CHECK (char_length(btrim(reason)) BETWEEN 2 AND 250)
);

CREATE INDEX idx_review_mod_history_review
  ON public.review_moderation_history (restaurant_id, review_id, created_at ASC);

-- ----------------------------------------------------------------------------
-- 4. Review Responses (Auditable Restaurant Reply)
-- ----------------------------------------------------------------------------
CREATE TABLE public.review_responses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  review_id uuid NOT NULL,
  response_text text NOT NULL,
  responded_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_review_responses_review
    FOREIGN KEY (restaurant_id, review_id)
    REFERENCES public.customer_reviews(restaurant_id, id)
    ON DELETE CASCADE,
  CONSTRAINT uq_review_responses_review UNIQUE (restaurant_id, review_id),
  CONSTRAINT chk_review_responses_text_len CHECK (char_length(btrim(response_text)) BETWEEN 2 AND 1000)
);

CREATE TRIGGER trg_10_review_responses_set_updated_at
  BEFORE UPDATE ON public.review_responses
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 5. Extend restaurant_staff_audit_logs.action CHECK Constraint
-- ----------------------------------------------------------------------------
ALTER TABLE public.restaurant_staff_audit_logs
  DROP CONSTRAINT IF EXISTS restaurant_staff_audit_logs_action_check;

ALTER TABLE public.restaurant_staff_audit_logs
  ADD CONSTRAINT restaurant_staff_audit_logs_action_check CHECK (
    action IN (
      'invitation_created',
      'invitation_revoked',
      'invitation_replaced',
      'invitation_accepted',
      'member_role_changed',
      'member_revoked',
      'restaurant_settings_updated',
      'menu_category_created',
      'menu_category_updated',
      'menu_category_archived',
      'menu_category_restored',
      'menu_categories_reordered',
      'menu_item_created',
      'menu_item_updated',
      'menu_item_availability_changed',
      'menu_item_archived',
      'menu_item_restored',
      'menu_items_bulk_updated',
      'menu_item_media_attached',
      'menu_item_media_removed',
      'table_created',
      'table_updated',
      'table_status_changed',
      'table_qr_regenerated',
      'order_status_changed',
      'service_request_updated',
      'bill_generated',
      'bill_cancelled',
      'payment_recorded',
      'refund_created',
      'inventory_item_created',
      'inventory_item_updated',
      'inventory_item_archived',
      'inventory_stock_adjusted',
      'recipe_updated',
      'review_moderated',
      'review_responded',
      'review_settings_updated'
    )
  );

-- ----------------------------------------------------------------------------
-- 6. Enable & Force RLS + Strict Privileges (Owner & Manager SELECT Only)
-- ----------------------------------------------------------------------------
ALTER TABLE public.customer_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_reviews FORCE ROW LEVEL SECURITY;
ALTER TABLE public.review_moderation_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.review_moderation_history FORCE ROW LEVEL SECURITY;
ALTER TABLE public.review_responses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.review_responses FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.customer_reviews,
  public.review_moderation_history,
  public.review_responses
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE
  public.customer_reviews,
  public.review_moderation_history,
  public.review_responses
TO authenticated;

CREATE POLICY customer_reviews_select_admin
  ON public.customer_reviews FOR SELECT TO authenticated
  USING (public.has_restaurant_role(restaurant_id, ARRAY['owner', 'manager']));

CREATE POLICY review_moderation_history_select_admin
  ON public.review_moderation_history FOR SELECT TO authenticated
  USING (public.has_restaurant_role(restaurant_id, ARRAY['owner', 'manager']));

CREATE POLICY review_responses_select_admin
  ON public.review_responses FOR SELECT TO authenticated
  USING (public.has_restaurant_role(restaurant_id, ARRAY['owner', 'manager']));

-- ----------------------------------------------------------------------------
-- 7. Guest Gateway RPCs (2 Functions — service_role ONLY)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guest_get_session_reviews(p_session_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx jsonb;
  v_restaurant_id uuid;
  v_session_id uuid;
  v_rest record;
  v_eligible_orders jsonb;
  v_reviews jsonb;
BEGIN
  v_ctx := public.guest_validate_session(p_session_token);
  v_restaurant_id := (v_ctx->>'restaurantId')::uuid;
  v_session_id := (v_ctx->>'sessionId')::uuid;

  SELECT
    r.reviews_enabled,
    r.google_review_url,
    r.review_dimensions_enabled
  INTO v_rest
  FROM public.restaurants AS r
  WHERE r.id = v_restaurant_id;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'orderId', o.id,
        'orderNumber', o.order_number,
        'servedAt', o.served_at,
        'totalAmount', o.total_amount,
        'currency', o.currency,
        'hasReview', EXISTS (
          SELECT 1
          FROM public.customer_reviews AS cr
          WHERE cr.restaurant_id = o.restaurant_id
            AND cr.order_id = o.id
        )
      )
      ORDER BY o.served_at DESC NULLS LAST, o.placed_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_eligible_orders
  FROM public.orders AS o
  WHERE o.restaurant_id = v_restaurant_id
    AND o.session_id = v_session_id
    AND o.status = 'served';

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', cr.id,
        'orderId', cr.order_id,
        'overallRating', cr.overall_rating,
        'foodRating', cr.food_rating,
        'serviceRating', cr.service_rating,
        'valueRating', cr.value_rating,
        'reviewTitle', cr.review_title,
        'reviewText', cr.review_text,
        'reviewStatus', cr.review_status,
        'submittedAt', cr.submitted_at
      )
      ORDER BY cr.submitted_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_reviews
  FROM public.customer_reviews AS cr
  WHERE cr.restaurant_id = v_restaurant_id
    AND cr.dining_session_id = v_session_id;

  RETURN jsonb_build_object(
    'config', jsonb_build_object(
      'reviewsEnabled', COALESCE(v_rest.reviews_enabled, true),
      'googleReviewUrl', v_rest.google_review_url,
      'dimensionsEnabled', COALESCE(v_rest.review_dimensions_enabled, '{"food":true,"service":true,"value":true}'::jsonb)
    ),
    'eligibleOrders', v_eligible_orders,
    'reviews', v_reviews
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.guest_submit_order_review(
  p_session_token text,
  p_order_id uuid,
  p_idempotency_key uuid,
  p_overall_rating smallint,
  p_food_rating smallint DEFAULT NULL,
  p_service_rating smallint DEFAULT NULL,
  p_value_rating smallint DEFAULT NULL,
  p_review_title text DEFAULT NULL,
  p_review_text text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx jsonb;
  v_restaurant_id uuid;
  v_session_id uuid;
  v_rest record;
  v_order public.orders%ROWTYPE;
  v_existing public.customer_reviews%ROWTYPE;
  v_row public.customer_reviews%ROWTYPE;
  v_clean_title text := NULLIF(btrim(COALESCE(p_review_title, '')), '');
  v_clean_text text := NULLIF(btrim(COALESCE(p_review_text, '')), '');
  v_initial_status text;
  v_dims jsonb;
  v_food smallint := p_food_rating;
  v_service smallint := p_service_rating;
  v_value smallint := p_value_rating;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'Idempotency key is required.'
      USING ERRCODE = '22023', HINT = 'INVALID_IDEMPOTENCY_KEY';
  END IF;

  IF p_overall_rating IS NULL OR p_overall_rating < 1 OR p_overall_rating > 5 THEN
    RAISE EXCEPTION 'Overall rating must be an integer between 1 and 5.'
      USING ERRCODE = '22023', HINT = 'INVALID_REVIEW_RATING';
  END IF;

  IF (v_food IS NOT NULL AND (v_food < 1 OR v_food > 5))
     OR (v_service IS NOT NULL AND (v_service < 1 OR v_service > 5))
     OR (v_value IS NOT NULL AND (v_value < 1 OR v_value > 5)) THEN
    RAISE EXCEPTION 'Optional category ratings must be between 1 and 5.'
      USING ERRCODE = '22023', HINT = 'INVALID_REVIEW_RATING';
  END IF;

  IF v_clean_title IS NOT NULL AND char_length(v_clean_title) > 120 THEN
    RAISE EXCEPTION 'Review title cannot exceed 120 characters.'
      USING ERRCODE = '22023', HINT = 'INVALID_REVIEW_TEXT';
  END IF;

  IF v_clean_text IS NOT NULL AND char_length(v_clean_text) > 1000 THEN
    RAISE EXCEPTION 'Review feedback cannot exceed 1000 characters.'
      USING ERRCODE = '22023', HINT = 'INVALID_REVIEW_TEXT';
  END IF;

  v_ctx := public.guest_validate_session(p_session_token);
  v_restaurant_id := (v_ctx->>'restaurantId')::uuid;
  v_session_id := (v_ctx->>'sessionId')::uuid;

  SELECT
    r.reviews_enabled,
    r.google_review_url,
    r.review_auto_publish,
    r.review_dimensions_enabled
  INTO v_rest
  FROM public.restaurants AS r
  WHERE r.id = v_restaurant_id;

  IF COALESCE(v_rest.reviews_enabled, true) = false THEN
    RAISE EXCEPTION 'Customer feedback is currently disabled for this restaurant.'
      USING ERRCODE = '42501', HINT = 'REVIEWS_DISABLED';
  END IF;

  -- Lock order row to serialize duplicate submission attempts
  SELECT *
  INTO v_order
  FROM public.orders AS o
  WHERE o.restaurant_id = v_restaurant_id
    AND o.id = p_order_id
    AND o.session_id = v_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found in your dining session.'
      USING ERRCODE = 'P0002', HINT = 'ORDER_NOT_FOUND';
  END IF;

  -- Idempotent replay check
  SELECT *
  INTO v_existing
  FROM public.customer_reviews AS cr
  WHERE cr.restaurant_id = v_restaurant_id
    AND cr.idempotency_key = p_idempotency_key
    AND cr.dining_session_id = v_session_id;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'replayed', true,
      'review', jsonb_build_object(
        'id', v_existing.id,
        'restaurantId', v_existing.restaurant_id,
        'orderId', v_existing.order_id,
        'orderNumber', v_order.order_number,
        'overallRating', v_existing.overall_rating,
        'foodRating', v_existing.food_rating,
        'serviceRating', v_existing.service_rating,
        'valueRating', v_existing.value_rating,
        'reviewTitle', v_existing.review_title,
        'reviewText', v_existing.review_text,
        'reviewStatus', v_existing.review_status,
        'submittedAt', v_existing.submitted_at
      ),
      'googleReviewUrl', v_rest.google_review_url
    );
  END IF;

  -- Only served orders qualify for reviews
  IF v_order.status <> 'served' THEN
    RAISE EXCEPTION 'Reviews can only be submitted after an order has been served.'
      USING ERRCODE = 'P0001', HINT = 'ORDER_NOT_ELIGIBLE_FOR_REVIEW';
  END IF;

  -- Prevent duplicate review on the same order
  IF EXISTS (
    SELECT 1
    FROM public.customer_reviews AS cr
    WHERE cr.restaurant_id = v_restaurant_id
      AND cr.order_id = v_order.id
  ) THEN
    RAISE EXCEPTION 'A review has already been submitted for this order.'
      USING ERRCODE = '23505', HINT = 'DUPLICATE_ORDER_REVIEW';
  END IF;

  v_dims := COALESCE(v_rest.review_dimensions_enabled, '{"food":true,"service":true,"value":true}'::jsonb);
  IF COALESCE((v_dims->>'food')::boolean, true) = false THEN v_food := NULL; END IF;
  IF COALESCE((v_dims->>'service')::boolean, true) = false THEN v_service := NULL; END IF;
  IF COALESCE((v_dims->>'value')::boolean, true) = false THEN v_value := NULL; END IF;

  v_initial_status := CASE WHEN COALESCE(v_rest.review_auto_publish, false) THEN 'published' ELSE 'pending' END;

  INSERT INTO public.customer_reviews (
    restaurant_id,
    table_id,
    order_id,
    dining_session_id,
    idempotency_key,
    overall_rating,
    food_rating,
    service_rating,
    value_rating,
    review_title,
    review_text,
    review_status,
    is_verified_order
  )
  VALUES (
    v_restaurant_id,
    v_order.table_id,
    v_order.id,
    v_session_id,
    p_idempotency_key,
    p_overall_rating,
    v_food,
    v_service,
    v_value,
    v_clean_title,
    v_clean_text,
    v_initial_status,
    true
  )
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'replayed', false,
    'review', jsonb_build_object(
      'id', v_row.id,
      'restaurantId', v_row.restaurant_id,
      'orderId', v_row.order_id,
      'orderNumber', v_order.order_number,
      'overallRating', v_row.overall_rating,
      'foodRating', v_row.food_rating,
      'serviceRating', v_row.service_rating,
      'valueRating', v_row.value_rating,
      'reviewTitle', v_row.review_title,
      'reviewText', v_row.review_text,
      'reviewStatus', v_row.review_status,
      'submittedAt', v_row.submitted_at
    ),
    'googleReviewUrl', v_rest.google_review_url
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 8. Owner & Manager Review Analytics, Listing, Moderation & Response RPCs (6)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_review_dashboard_summary(
  p_restaurant_id uuid,
  p_start_date date DEFAULT NULL,
  p_end_date date DEFAULT NULL,
  p_status text DEFAULT 'published',
  p_rating smallint DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tz text;
  v_start date := COALESCE(p_start_date, (CURRENT_DATE - 29));
  v_end date := COALESCE(p_end_date, CURRENT_DATE);
  v_status text := lower(btrim(COALESCE(p_status, 'published')));
  v_metrics record;
  v_distribution jsonb;
  v_trend jsonb;
  v_pending_count integer := 0;
BEGIN
  PERFORM public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager'],
    false
  );

  IF v_end < v_start OR (v_end - v_start) > 366 THEN
    RAISE EXCEPTION 'Invalid date range.'
      USING ERRCODE = '22023', HINT = 'INVALID_DATE_RANGE';
  END IF;

  SELECT COALESCE(r.timezone, 'UTC')
  INTO v_tz
  FROM public.restaurants AS r
  WHERE r.id = p_restaurant_id;

  SELECT COUNT(*)::integer
  INTO v_pending_count
  FROM public.customer_reviews AS cr
  WHERE cr.restaurant_id = p_restaurant_id
    AND cr.review_status = 'pending';

  -- Exclude hidden reviews from averages unless explicitly queried
  SELECT
    COUNT(*)::integer AS total_reviews,
    COALESCE(round(AVG(cr.overall_rating)::numeric, 2), 0) AS avg_overall,
    COALESCE(round(AVG(cr.food_rating)::numeric, 2), 0) AS avg_food,
    COALESCE(round(AVG(cr.service_rating)::numeric, 2), 0) AS avg_service,
    COALESCE(round(AVG(cr.value_rating)::numeric, 2), 0) AS avg_value
  INTO v_metrics
  FROM public.customer_reviews AS cr
  WHERE cr.restaurant_id = p_restaurant_id
    AND (cr.submitted_at AT TIME ZONE v_tz)::date BETWEEN v_start AND v_end
    AND (
      (v_status = 'all' AND cr.review_status <> 'hidden')
      OR (v_status <> 'all' AND cr.review_status = v_status)
    )
    AND (p_rating IS NULL OR cr.overall_rating = p_rating);

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'stars', s.star,
        'count', COALESCE(c.cnt, 0)
      )
      ORDER BY s.star DESC
    ),
    '[]'::jsonb
  )
  INTO v_distribution
  FROM generate_series(1, 5) AS s(star)
  LEFT JOIN (
    SELECT cr.overall_rating, COUNT(*)::integer AS cnt
    FROM public.customer_reviews AS cr
    WHERE cr.restaurant_id = p_restaurant_id
      AND (cr.submitted_at AT TIME ZONE v_tz)::date BETWEEN v_start AND v_end
      AND (
        (v_status = 'all' AND cr.review_status <> 'hidden')
        OR (v_status <> 'all' AND cr.review_status = v_status)
      )
    GROUP BY cr.overall_rating
  ) AS c ON c.overall_rating = s.star;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'date', t.day_bucket,
        'reviewCount', t.cnt,
        'avgRating', t.avg_rating
      )
      ORDER BY t.day_bucket ASC
    ),
    '[]'::jsonb
  )
  INTO v_trend
  FROM (
    SELECT
      (cr.submitted_at AT TIME ZONE v_tz)::date AS day_bucket,
      COUNT(*)::integer AS cnt,
      round(AVG(cr.overall_rating)::numeric, 2) AS avg_rating
    FROM public.customer_reviews AS cr
    WHERE cr.restaurant_id = p_restaurant_id
      AND (cr.submitted_at AT TIME ZONE v_tz)::date BETWEEN v_start AND v_end
      AND (
        (v_status = 'all' AND cr.review_status <> 'hidden')
        OR (v_status <> 'all' AND cr.review_status = v_status)
      )
      AND (p_rating IS NULL OR cr.overall_rating = p_rating)
    GROUP BY day_bucket
    ORDER BY day_bucket ASC
  ) AS t;

  RETURN jsonb_build_object(
    'range', jsonb_build_object('startDate', v_start, 'endDate', v_end, 'timezone', v_tz),
    'metrics', jsonb_build_object(
      'totalReviews', COALESCE(v_metrics.total_reviews, 0),
      'pendingModerationCount', v_pending_count,
      'averageOverallRating', COALESCE(v_metrics.avg_overall, 0),
      'averageFoodRating', COALESCE(v_metrics.avg_food, 0),
      'averageServiceRating', COALESCE(v_metrics.avg_service, 0),
      'averageValueRating', COALESCE(v_metrics.avg_value, 0)
    ),
    'distribution', v_distribution,
    'trend', v_trend
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.list_restaurant_reviews(
  p_restaurant_id uuid,
  p_start_date date DEFAULT NULL,
  p_end_date date DEFAULT NULL,
  p_status text DEFAULT 'all',
  p_rating smallint DEFAULT NULL,
  p_search text DEFAULT NULL,
  p_limit integer DEFAULT 50
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tz text;
  v_status text := lower(btrim(COALESCE(p_status, 'all')));
  v_search text := NULLIF(lower(btrim(COALESCE(p_search, ''))), '');
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);
  v_reviews jsonb;
BEGIN
  PERFORM public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager'],
    false
  );

  SELECT COALESCE(r.timezone, 'UTC')
  INTO v_tz
  FROM public.restaurants AS r
  WHERE r.id = p_restaurant_id;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', sub.id,
        'orderId', sub.order_id,
        'orderNumber', sub.order_number,
        'overallRating', sub.overall_rating,
        'foodRating', sub.food_rating,
        'serviceRating', sub.service_rating,
        'valueRating', sub.value_rating,
        'reviewTitle', sub.review_title,
        'reviewText', sub.review_text,
        'reviewStatus', sub.review_status,
        'isVerifiedOrder', sub.is_verified_order,
        'version', sub.version,
        'submittedAt', sub.submitted_at,
        'updatedAt', sub.updated_at,
        'response', sub.response_obj,
        'moderationHistory', sub.history_arr
      )
      ORDER BY sub.submitted_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_reviews
  FROM (
    SELECT
      cr.*,
      o.order_number,
      (
        SELECT jsonb_build_object(
          'id', rr.id,
          'responseText', rr.response_text,
          'respondedBy', rr.responded_by,
          'createdAt', rr.created_at,
          'updatedAt', rr.updated_at
        )
        FROM public.review_responses AS rr
        WHERE rr.restaurant_id = cr.restaurant_id
          AND rr.review_id = cr.id
      ) AS response_obj,
      COALESCE(
        (
          SELECT jsonb_agg(
            jsonb_build_object(
              'id', mh.id,
              'previousStatus', mh.previous_status,
              'newStatus', mh.new_status,
              'reason', mh.reason,
              'moderatedBy', mh.moderated_by,
              'createdAt', mh.created_at
            )
            ORDER BY mh.created_at DESC
          )
          FROM public.review_moderation_history AS mh
          WHERE mh.restaurant_id = cr.restaurant_id
            AND mh.review_id = cr.id
        ),
        '[]'::jsonb
      ) AS history_arr
    FROM public.customer_reviews AS cr
    JOIN public.orders AS o
      ON o.restaurant_id = cr.restaurant_id
     AND o.id = cr.order_id
    WHERE cr.restaurant_id = p_restaurant_id
      AND (p_start_date IS NULL OR (cr.submitted_at AT TIME ZONE v_tz)::date >= p_start_date)
      AND (p_end_date IS NULL OR (cr.submitted_at AT TIME ZONE v_tz)::date <= p_end_date)
      AND (v_status = 'all' OR cr.review_status = v_status)
      AND (p_rating IS NULL OR cr.overall_rating = p_rating)
      AND (
        v_search IS NULL
        OR lower(COALESCE(cr.review_title, '')) LIKE '%' || v_search || '%'
        OR lower(COALESCE(cr.review_text, '')) LIKE '%' || v_search || '%'
        OR lower(o.order_number) LIKE '%' || v_search || '%'
      )
    ORDER BY cr.submitted_at DESC
    LIMIT v_limit
  ) AS sub;

  RETURN jsonb_build_object('reviews', v_reviews);
END;
$$;

CREATE OR REPLACE FUNCTION public.moderate_restaurant_review(
  p_restaurant_id uuid,
  p_review_id uuid,
  p_expected_version integer,
  p_new_status text,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_status text := lower(btrim(COALESCE(p_new_status, '')));
  v_reason text := btrim(COALESCE(p_reason, ''));
  v_row public.customer_reviews%ROWTYPE;
  v_prev text;
BEGIN
  PERFORM public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager'],
    true
  );

  IF v_status NOT IN ('published', 'hidden', 'flagged') THEN
    RAISE EXCEPTION 'Moderation target status must be published, hidden, or flagged.'
      USING ERRCODE = '22023', HINT = 'INVALID_REVIEW_STATUS';
  END IF;

  IF char_length(v_reason) < 2 OR char_length(v_reason) > 250 THEN
    RAISE EXCEPTION 'A moderation reason (2-250 characters) is required.'
      USING ERRCODE = '22023', HINT = 'MODERATION_REASON_REQUIRED';
  END IF;

  SELECT *
  INTO v_row
  FROM public.customer_reviews AS cr
  WHERE cr.restaurant_id = p_restaurant_id
    AND cr.id = p_review_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Review not found.'
      USING ERRCODE = 'P0002', HINT = 'REVIEW_NOT_FOUND';
  END IF;

  IF v_row.version <> p_expected_version THEN
    RAISE EXCEPTION 'Review was updated in another session.'
      USING ERRCODE = '40001', HINT = 'REVIEW_VERSION_CONFLICT';
  END IF;

  v_prev := v_row.review_status;
  IF v_prev = v_status THEN
    RAISE EXCEPTION 'Review is already in status "%".', v_status
      USING ERRCODE = 'P0001', HINT = 'INVALID_REVIEW_TRANSITION';
  END IF;

  UPDATE public.customer_reviews
  SET
    review_status = v_status,
    version = version + 1
  WHERE id = v_row.id
  RETURNING * INTO v_row;

  INSERT INTO public.review_moderation_history (
    restaurant_id,
    review_id,
    previous_status,
    new_status,
    reason,
    moderated_by
  )
  VALUES (
    p_restaurant_id,
    v_row.id,
    v_prev,
    v_status,
    v_reason,
    v_user_id
  );

  INSERT INTO public.restaurant_staff_audit_logs (
    restaurant_id,
    actor_user_id,
    action
  )
  VALUES (
    p_restaurant_id,
    v_user_id,
    'review_moderated'
  );

  RETURN jsonb_build_object(
    'review', jsonb_build_object(
      'id', v_row.id,
      'restaurantId', v_row.restaurant_id,
      'reviewStatus', v_row.review_status,
      'previousStatus', v_prev,
      'version', v_row.version,
      'updatedAt', v_row.updated_at
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.upsert_review_response(
  p_restaurant_id uuid,
  p_review_id uuid,
  p_response_text text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_clean_text text := btrim(COALESCE(p_response_text, ''));
  v_resp public.review_responses%ROWTYPE;
BEGIN
  PERFORM public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager'],
    true
  );

  IF char_length(v_clean_text) < 2 OR char_length(v_clean_text) > 1000 THEN
    RAISE EXCEPTION 'Response text must be between 2 and 1000 characters.'
      USING ERRCODE = '22023', HINT = 'INVALID_REVIEW_TEXT';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.customer_reviews AS cr
    WHERE cr.restaurant_id = p_restaurant_id
      AND cr.id = p_review_id
  ) THEN
    RAISE EXCEPTION 'Review not found.'
      USING ERRCODE = 'P0002', HINT = 'REVIEW_NOT_FOUND';
  END IF;

  INSERT INTO public.review_responses (
    restaurant_id,
    review_id,
    response_text,
    responded_by
  )
  VALUES (
    p_restaurant_id,
    p_review_id,
    v_clean_text,
    v_user_id
  )
  ON CONFLICT (restaurant_id, review_id)
  DO UPDATE SET
    response_text = EXCLUDED.response_text,
    responded_by = EXCLUDED.responded_by
  RETURNING * INTO v_resp;

  INSERT INTO public.restaurant_staff_audit_logs (
    restaurant_id,
    actor_user_id,
    action
  )
  VALUES (
    p_restaurant_id,
    v_user_id,
    'review_responded'
  );

  RETURN jsonb_build_object(
    'response', jsonb_build_object(
      'id', v_resp.id,
      'reviewId', v_resp.review_id,
      'responseText', v_resp.response_text,
      'respondedBy', v_resp.responded_by,
      'createdAt', v_resp.created_at,
      'updatedAt', v_resp.updated_at
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.get_restaurant_review_settings(p_restaurant_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_rest record;
BEGIN
  PERFORM public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager'],
    false
  );

  SELECT
    r.reviews_enabled,
    r.google_review_url,
    r.review_auto_publish,
    r.review_dimensions_enabled
  INTO v_rest
  FROM public.restaurants AS r
  WHERE r.id = p_restaurant_id;

  RETURN jsonb_build_object(
    'settings', jsonb_build_object(
      'reviewsEnabled', COALESCE(v_rest.reviews_enabled, true),
      'googleReviewUrl', v_rest.google_review_url,
      'reviewAutoPublish', COALESCE(v_rest.review_auto_publish, false),
      'dimensionsEnabled', COALESCE(v_rest.review_dimensions_enabled, '{"food":true,"service":true,"value":true}'::jsonb)
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.update_restaurant_review_settings(
  p_restaurant_id uuid,
  p_reviews_enabled boolean,
  p_google_review_url text DEFAULT NULL,
  p_review_auto_publish boolean DEFAULT false,
  p_review_dimensions_enabled jsonb DEFAULT '{"food":true,"service":true,"value":true}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_clean_url text := NULLIF(btrim(COALESCE(p_google_review_url, '')), '');
  v_dims jsonb;
BEGIN
  -- Owner ONLY for restaurant review & Google link configuration
  PERFORM public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner'],
    true
  );

  IF v_clean_url IS NOT NULL THEN
    IF char_length(v_clean_url) < 12 OR char_length(v_clean_url) > 500
       OR v_clean_url !~ '^https://[A-Za-z0-9.-]+(/[^\s]*)?$' THEN
      RAISE EXCEPTION 'Google review URL must be a valid HTTPS URL.'
        USING ERRCODE = '22023', HINT = 'INVALID_GOOGLE_REVIEW_URL';
    END IF;
  END IF;

  v_dims := jsonb_build_object(
    'food', COALESCE((p_review_dimensions_enabled->>'food')::boolean, true),
    'service', COALESCE((p_review_dimensions_enabled->>'service')::boolean, true),
    'value', COALESCE((p_review_dimensions_enabled->>'value')::boolean, true)
  );

  UPDATE public.restaurants
  SET
    reviews_enabled = COALESCE(p_reviews_enabled, true),
    google_review_url = v_clean_url,
    review_auto_publish = COALESCE(p_review_auto_publish, false),
    review_dimensions_enabled = v_dims
  WHERE id = p_restaurant_id;

  INSERT INTO public.restaurant_staff_audit_logs (
    restaurant_id,
    actor_user_id,
    action
  )
  VALUES (
    p_restaurant_id,
    v_user_id,
    'review_settings_updated'
  );

  RETURN public.get_restaurant_review_settings(p_restaurant_id);
END;
$$;

-- ----------------------------------------------------------------------------
-- 9. Explicit Ownership & Hardened Function Grants
-- ----------------------------------------------------------------------------
ALTER FUNCTION public.guest_get_session_reviews(text) OWNER TO postgres;
ALTER FUNCTION public.guest_submit_order_review(text, uuid, uuid, smallint, smallint, smallint, smallint, text, text) OWNER TO postgres;
ALTER FUNCTION public.get_review_dashboard_summary(uuid, date, date, text, smallint) OWNER TO postgres;
ALTER FUNCTION public.list_restaurant_reviews(uuid, date, date, text, smallint, text, integer) OWNER TO postgres;
ALTER FUNCTION public.moderate_restaurant_review(uuid, uuid, integer, text, text) OWNER TO postgres;
ALTER FUNCTION public.upsert_review_response(uuid, uuid, text) OWNER TO postgres;
ALTER FUNCTION public.get_restaurant_review_settings(uuid) OWNER TO postgres;
ALTER FUNCTION public.update_restaurant_review_settings(uuid, boolean, text, boolean, jsonb) OWNER TO postgres;

REVOKE ALL ON FUNCTION
  public.guest_get_session_reviews(text),
  public.guest_submit_order_review(text, uuid, uuid, smallint, smallint, smallint, smallint, text, text),
  public.get_review_dashboard_summary(uuid, date, date, text, smallint),
  public.list_restaurant_reviews(uuid, date, date, text, smallint, text, integer),
  public.moderate_restaurant_review(uuid, uuid, integer, text, text),
  public.upsert_review_response(uuid, uuid, text),
  public.get_restaurant_review_settings(uuid),
  public.update_restaurant_review_settings(uuid, boolean, text, boolean, jsonb)
FROM PUBLIC, anon, authenticated;

-- Guest gateway RPCs: service_role ONLY
GRANT EXECUTE ON FUNCTION
  public.guest_get_session_reviews(text),
  public.guest_submit_order_review(text, uuid, uuid, smallint, smallint, smallint, smallint, text, text)
TO service_role;

-- Staff review administration RPCs: authenticated + service_role
GRANT EXECUTE ON FUNCTION
  public.get_review_dashboard_summary(uuid, date, date, text, smallint),
  public.list_restaurant_reviews(uuid, date, date, text, smallint, text, integer),
  public.moderate_restaurant_review(uuid, uuid, integer, text, text),
  public.upsert_review_response(uuid, uuid, text),
  public.get_restaurant_review_settings(uuid),
  public.update_restaurant_review_settings(uuid, boolean, text, boolean, jsonb)
TO authenticated, service_role;
