-- ============================================================================
-- SmartServe — Migration 006: Tables, QR Sessions, Guest Ordering, KDS & Waiter
-- ============================================================================
-- Execution model:
--   ONE-TIME forward migration tracked by Supabase CLI migration history.
--   Explicit BEGIN/COMMIT statements are omitted so Supabase CLI wraps the
--   entire migration in a single transaction cleanly.
--
-- Prerequisites:
--   - Migrations 001 through 005 applied.
--   - Must execute as role "postgres" with BYPASSRLS or SUPERUSER capability.
--
-- Scope:
--   1. Phase 5 (Tables, QR Tokens, Dining Sessions & Guest Ordering):
--      - public.restaurant_tables
--      - public.dining_sessions
--      - public.orders
--      - public.order_items
--      - public.order_status_history
--   2. Phase 7 (Waiter & Customer Service Requests):
--      - public.service_requests
--      - public.service_request_history
--   3. Extends public.restaurant_staff_audit_logs.action CHECK constraint.
--   4. Hardened RLS (ENABLE + FORCE) with zero direct writes and zero anon
--      table/function access.
--   5. 19 hardened functions (postgres-owned, SET search_path = ''):
--      - 3 internal helpers (revoked from all client roles)
--      - 5 authenticated staff table & QR RPCs
--      - 7 service_role-only guest gateway RPCs (behind Express rate limits)
--      - 2 authenticated KDS & order lifecycle RPCs
--      - 2 authenticated waiter & service request RPCs (kitchen denied)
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
      'Migration 006 must execute as role "postgres" (current_user is "%"). Aborting safely.',
      current_user
      USING ERRCODE = '42501';
  END IF;

  SELECT (r.rolsuper OR r.rolbypassrls)
  INTO v_can_bypass_rls
  FROM pg_catalog.pg_roles AS r
  WHERE r.rolname = 'postgres';

  IF COALESCE(v_can_bypass_rls, false) = false THEN
    RAISE EXCEPTION
      'Role "postgres" lacks BYPASSRLS/SUPERUSER capability required by Migration 006. Aborting safely.'
      USING ERRCODE = '42501';
  END IF;

  IF to_regclass('public.restaurants') IS NULL
     OR to_regclass('public.profiles') IS NULL
     OR to_regclass('public.restaurant_members') IS NULL
     OR to_regclass('public.restaurant_staff_audit_logs') IS NULL
     OR to_regclass('public.menu_categories') IS NULL
     OR to_regclass('public.menu_items') IS NULL
     OR to_regclass('public.menu_item_variants') IS NULL
     OR to_regclass('public.menu_modifier_groups') IS NULL
     OR to_regclass('public.menu_modifier_options') IS NULL
     OR to_regclass('public.menu_item_media') IS NULL
     OR to_regprocedure('public.assert_eligible_auth_account(uuid, boolean)') IS NULL
     OR to_regprocedure('public.get_currency_decimal_scale(text)') IS NULL
     OR to_regprocedure('public.set_updated_at()') IS NULL THEN
    RAISE EXCEPTION
      'Migrations 001 through 005 are required before applying Migration 006.'
      USING ERRCODE = '42P01';
  END IF;
END;
$$;

-- ----------------------------------------------------------------------------
-- 1. Restaurant Tables (QR-Enabled Dining Tables)
-- ----------------------------------------------------------------------------
CREATE TABLE public.restaurant_tables (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  table_number text NOT NULL,
  display_name text,
  seating_capacity integer NOT NULL DEFAULT 4,
  is_active boolean NOT NULL DEFAULT true,
  qr_token_hash text NOT NULL UNIQUE,
  qr_version integer NOT NULL DEFAULT 1,
  qr_rotated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_restaurant_tables_restaurant_id UNIQUE (restaurant_id, id),
  CONSTRAINT chk_restaurant_tables_number_len CHECK (char_length(btrim(table_number)) BETWEEN 1 AND 30),
  CONSTRAINT chk_restaurant_tables_display_len CHECK (
    display_name IS NULL OR char_length(btrim(display_name)) BETWEEN 1 AND 60
  ),
  CONSTRAINT chk_restaurant_tables_capacity CHECK (seating_capacity BETWEEN 1 AND 50),
  CONSTRAINT chk_restaurant_tables_qr_hash CHECK (qr_token_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT chk_restaurant_tables_qr_version CHECK (qr_version >= 1),
  CONSTRAINT chk_restaurant_tables_version CHECK (version >= 1)
);

CREATE UNIQUE INDEX uq_restaurant_tables_number_per_restaurant
  ON public.restaurant_tables (restaurant_id, lower(btrim(table_number)));

CREATE INDEX idx_restaurant_tables_restaurant_active
  ON public.restaurant_tables (restaurant_id, is_active, table_number);

CREATE TRIGGER trg_10_restaurant_tables_set_updated_at
  BEFORE UPDATE ON public.restaurant_tables
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 2. Dining Sessions (Opaque Guest QR Sessions Scoped to Restaurant + Table)
-- ----------------------------------------------------------------------------
CREATE TABLE public.dining_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  table_id uuid NOT NULL,
  session_token_hash text NOT NULL UNIQUE,
  qr_version integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'active',
  started_at timestamptz NOT NULL DEFAULT now(),
  last_activity_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  closed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_dining_sessions_restaurant_table
    FOREIGN KEY (restaurant_id, table_id)
    REFERENCES public.restaurant_tables(restaurant_id, id)
    ON DELETE CASCADE,
  CONSTRAINT uq_dining_sessions_restaurant_table_id UNIQUE (restaurant_id, table_id, id),
  CONSTRAINT chk_dining_sessions_token_hash CHECK (session_token_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT chk_dining_sessions_qr_version CHECK (qr_version >= 1),
  CONSTRAINT chk_dining_sessions_status CHECK (status IN ('active', 'closed', 'expired')),
  CONSTRAINT chk_dining_sessions_expiry CHECK (expires_at > started_at)
);

CREATE INDEX idx_dining_sessions_restaurant_table_status
  ON public.dining_sessions (restaurant_id, table_id, status, expires_at DESC);

CREATE TRIGGER trg_10_dining_sessions_set_updated_at
  BEFORE UPDATE ON public.dining_sessions
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 3. Orders (Composite Tenant + Table + Session Consistency)
-- ----------------------------------------------------------------------------
CREATE TABLE public.orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  table_id uuid NOT NULL,
  session_id uuid NOT NULL,
  order_number text NOT NULL,
  idempotency_key uuid NOT NULL,
  status text NOT NULL DEFAULT 'placed',
  currency text NOT NULL,
  subtotal_amount numeric(12, 2) NOT NULL,
  tax_rate_percent numeric(5, 2) NOT NULL DEFAULT 0,
  tax_amount numeric(12, 2) NOT NULL DEFAULT 0,
  total_amount numeric(12, 2) NOT NULL,
  customer_notes text,
  rejection_reason text,
  version integer NOT NULL DEFAULT 1,
  placed_at timestamptz NOT NULL DEFAULT now(),
  accepted_at timestamptz,
  preparing_at timestamptz,
  ready_at timestamptz,
  served_at timestamptz,
  closed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_orders_restaurant_table_session
    FOREIGN KEY (restaurant_id, table_id, session_id)
    REFERENCES public.dining_sessions(restaurant_id, table_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT uq_orders_restaurant_id UNIQUE (restaurant_id, id),
  CONSTRAINT uq_orders_restaurant_order_number UNIQUE (restaurant_id, order_number),
  CONSTRAINT uq_orders_session_idempotency UNIQUE (restaurant_id, session_id, idempotency_key),
  CONSTRAINT chk_orders_order_number_len CHECK (char_length(btrim(order_number)) BETWEEN 3 AND 32),
  CONSTRAINT chk_orders_status CHECK (
    status IN ('placed', 'accepted', 'preparing', 'ready', 'served', 'rejected', 'cancelled')
  ),
  CONSTRAINT chk_orders_currency CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT chk_orders_subtotal CHECK (subtotal_amount >= 0),
  CONSTRAINT chk_orders_tax_rate CHECK (tax_rate_percent >= 0 AND tax_rate_percent <= 100),
  CONSTRAINT chk_orders_tax_amount CHECK (tax_amount >= 0),
  CONSTRAINT chk_orders_total_amount CHECK (total_amount >= 0),
  CONSTRAINT chk_orders_customer_notes_len CHECK (
    customer_notes IS NULL OR char_length(btrim(customer_notes)) BETWEEN 1 AND 300
  ),
  CONSTRAINT chk_orders_rejection_reason_len CHECK (
    rejection_reason IS NULL OR char_length(btrim(rejection_reason)) BETWEEN 1 AND 250
  ),
  CONSTRAINT chk_orders_version CHECK (version >= 1)
);

CREATE INDEX idx_orders_restaurant_status_placed
  ON public.orders (restaurant_id, status, placed_at ASC);

CREATE INDEX idx_orders_session_placed
  ON public.orders (session_id, placed_at DESC);

CREATE TRIGGER trg_10_orders_set_updated_at
  BEFORE UPDATE ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 4. Order Items (Immutable Price & Customization Snapshots)
-- ----------------------------------------------------------------------------
CREATE TABLE public.order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  order_id uuid NOT NULL,
  menu_item_id uuid,
  item_name_snapshot text NOT NULL,
  dietary_type_snapshot text NOT NULL DEFAULT 'unspecified',
  allergens_snapshot text[] NOT NULL DEFAULT '{}'::text[],
  unit_base_price_snapshot numeric(12, 2) NOT NULL,
  variant_id uuid,
  variant_label_snapshot text,
  variant_price_snapshot numeric(12, 2),
  modifiers_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
  unit_total_price numeric(12, 2) NOT NULL,
  quantity integer NOT NULL,
  line_total_amount numeric(12, 2) NOT NULL,
  item_instructions text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_order_items_restaurant_order
    FOREIGN KEY (restaurant_id, order_id)
    REFERENCES public.orders(restaurant_id, id)
    ON DELETE CASCADE,
  CONSTRAINT fk_order_items_restaurant_menu_item
    FOREIGN KEY (restaurant_id, menu_item_id)
    REFERENCES public.menu_items(restaurant_id, id)
    ON DELETE SET NULL (menu_item_id),
  CONSTRAINT chk_order_items_name_len CHECK (char_length(btrim(item_name_snapshot)) BETWEEN 1 AND 120),
  CONSTRAINT chk_order_items_dietary CHECK (
    dietary_type_snapshot IN ('veg', 'vegan', 'egg', 'non_veg', 'unspecified')
  ),
  CONSTRAINT chk_order_items_base_price CHECK (unit_base_price_snapshot >= 0),
  CONSTRAINT chk_order_items_variant_price CHECK (
    variant_price_snapshot IS NULL OR variant_price_snapshot >= 0
  ),
  CONSTRAINT chk_order_items_modifiers_array CHECK (jsonb_typeof(modifiers_snapshot) = 'array'),
  CONSTRAINT chk_order_items_unit_total CHECK (unit_total_price >= 0),
  CONSTRAINT chk_order_items_quantity CHECK (quantity BETWEEN 1 AND 50),
  CONSTRAINT chk_order_items_line_total CHECK (line_total_amount >= 0),
  CONSTRAINT chk_order_items_instructions_len CHECK (
    item_instructions IS NULL OR char_length(btrim(item_instructions)) BETWEEN 1 AND 250
  )
);

CREATE INDEX idx_order_items_order
  ON public.order_items (order_id, created_at ASC);

-- ----------------------------------------------------------------------------
-- 5. Order Status History (Audit Trail for Every Lifecycle Transition)
-- ----------------------------------------------------------------------------
CREATE TABLE public.order_status_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  order_id uuid NOT NULL,
  previous_status text,
  new_status text NOT NULL,
  changed_by_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  changed_by_role text NOT NULL,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_order_status_history_restaurant_order
    FOREIGN KEY (restaurant_id, order_id)
    REFERENCES public.orders(restaurant_id, id)
    ON DELETE CASCADE,
  CONSTRAINT chk_order_status_history_prev CHECK (
    previous_status IS NULL
    OR previous_status IN ('placed', 'accepted', 'preparing', 'ready', 'served', 'rejected', 'cancelled')
  ),
  CONSTRAINT chk_order_status_history_new CHECK (
    new_status IN ('placed', 'accepted', 'preparing', 'ready', 'served', 'rejected', 'cancelled')
  ),
  CONSTRAINT chk_order_status_history_role CHECK (
    changed_by_role IN ('guest', 'owner', 'manager', 'kitchen', 'waiter', 'system')
  ),
  CONSTRAINT chk_order_status_history_note_len CHECK (
    note IS NULL OR char_length(btrim(note)) BETWEEN 1 AND 250
  )
);

CREATE INDEX idx_order_status_history_order
  ON public.order_status_history (order_id, created_at ASC);

-- ----------------------------------------------------------------------------
-- 6. Service Requests (Phase 7 — Guest-to-Waiter Table Requests)
-- ----------------------------------------------------------------------------
CREATE TABLE public.service_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  table_id uuid NOT NULL,
  session_id uuid NOT NULL,
  request_type text NOT NULL,
  custom_message text,
  status text NOT NULL DEFAULT 'pending',
  assigned_to_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  acknowledged_at timestamptz,
  in_progress_at timestamptz,
  completed_at timestamptz,
  expires_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_service_requests_restaurant_table_session
    FOREIGN KEY (restaurant_id, table_id, session_id)
    REFERENCES public.dining_sessions(restaurant_id, table_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT uq_service_requests_restaurant_id UNIQUE (restaurant_id, id),
  CONSTRAINT chk_service_requests_type CHECK (
    request_type IN ('call_waiter', 'water', 'cutlery', 'napkins', 'bill', 'assistance', 'custom')
  ),
  CONSTRAINT chk_service_requests_custom_msg CHECK (
    custom_message IS NULL OR char_length(btrim(custom_message)) BETWEEN 1 AND 200
  ),
  CONSTRAINT chk_service_requests_status CHECK (
    status IN ('pending', 'acknowledged', 'in_progress', 'completed', 'cancelled', 'expired')
  ),
  CONSTRAINT chk_service_requests_version CHECK (version >= 1)
);

CREATE INDEX idx_service_requests_restaurant_status
  ON public.service_requests (restaurant_id, status, created_at ASC);

CREATE INDEX idx_service_requests_session
  ON public.service_requests (session_id, created_at DESC);

CREATE TRIGGER trg_10_service_requests_set_updated_at
  BEFORE UPDATE ON public.service_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 7. Service Request History (Audit Trail for Waiter Handling)
-- ----------------------------------------------------------------------------
CREATE TABLE public.service_request_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  service_request_id uuid NOT NULL,
  previous_status text,
  new_status text NOT NULL,
  assigned_to_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  changed_by_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  changed_by_role text NOT NULL,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_service_request_history_restaurant_req
    FOREIGN KEY (restaurant_id, service_request_id)
    REFERENCES public.service_requests(restaurant_id, id)
    ON DELETE CASCADE,
  CONSTRAINT chk_service_request_history_prev CHECK (
    previous_status IS NULL
    OR previous_status IN ('pending', 'acknowledged', 'in_progress', 'completed', 'cancelled', 'expired')
  ),
  CONSTRAINT chk_service_request_history_new CHECK (
    new_status IN ('pending', 'acknowledged', 'in_progress', 'completed', 'cancelled', 'expired')
  ),
  CONSTRAINT chk_service_request_history_role CHECK (
    changed_by_role IN ('guest', 'owner', 'manager', 'waiter', 'system')
  ),
  CONSTRAINT chk_service_request_history_note_len CHECK (
    note IS NULL OR char_length(btrim(note)) BETWEEN 1 AND 250
  )
);

CREATE INDEX idx_service_request_history_req
  ON public.service_request_history (service_request_id, created_at ASC);

-- ----------------------------------------------------------------------------
-- 8. Extend restaurant_staff_audit_logs.action CHECK Constraint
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
      'service_request_updated'
    )
  );

-- ----------------------------------------------------------------------------
-- 9. Enable & Force RLS + Strict Privileges on All New Tables
-- ----------------------------------------------------------------------------
ALTER TABLE public.restaurant_tables ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.restaurant_tables FORCE ROW LEVEL SECURITY;
ALTER TABLE public.dining_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dining_sessions FORCE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders FORCE ROW LEVEL SECURITY;
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items FORCE ROW LEVEL SECURITY;
ALTER TABLE public.order_status_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_status_history FORCE ROW LEVEL SECURITY;
ALTER TABLE public.service_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.service_requests FORCE ROW LEVEL SECURITY;
ALTER TABLE public.service_request_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.service_request_history FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.restaurant_tables,
  public.dining_sessions,
  public.orders,
  public.order_items,
  public.order_status_history,
  public.service_requests,
  public.service_request_history
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE
  public.restaurant_tables,
  public.dining_sessions,
  public.orders,
  public.order_items,
  public.order_status_history,
  public.service_requests,
  public.service_request_history
TO authenticated;

CREATE POLICY restaurant_tables_select_member
  ON public.restaurant_tables
  FOR SELECT
  TO authenticated
  USING (public.is_restaurant_member(restaurant_id));

CREATE POLICY dining_sessions_select_member
  ON public.dining_sessions
  FOR SELECT
  TO authenticated
  USING (public.is_restaurant_member(restaurant_id));

CREATE POLICY orders_select_member
  ON public.orders
  FOR SELECT
  TO authenticated
  USING (public.is_restaurant_member(restaurant_id));

CREATE POLICY order_items_select_member
  ON public.order_items
  FOR SELECT
  TO authenticated
  USING (public.is_restaurant_member(restaurant_id));

CREATE POLICY order_status_history_select_member
  ON public.order_status_history
  FOR SELECT
  TO authenticated
  USING (public.is_restaurant_member(restaurant_id));

CREATE POLICY service_requests_select_floor_staff
  ON public.service_requests
  FOR SELECT
  TO authenticated
  USING (public.has_restaurant_role(restaurant_id, ARRAY['owner', 'manager', 'waiter']));

CREATE POLICY service_request_history_select_floor_staff
  ON public.service_request_history
  FOR SELECT
  TO authenticated
  USING (public.has_restaurant_role(restaurant_id, ARRAY['owner', 'manager', 'waiter']));

-- ----------------------------------------------------------------------------
-- 10. Internal Token & Actor Authorization Helpers (3 functions)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.internal_generate_opaque_token()
RETURNS text
LANGUAGE sql
VOLATILE
SET search_path = ''
AS $$
  SELECT encode(extensions.gen_random_bytes(32), 'hex');
$$;

CREATE OR REPLACE FUNCTION public.internal_hash_opaque_token(p_raw_token text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT encode(extensions.digest(btrim(COALESCE(p_raw_token, '')), 'sha256'), 'hex');
$$;

CREATE OR REPLACE FUNCTION public.internal_assert_restaurant_staff_actor(
  p_restaurant_id uuid,
  p_allowed_roles text[],
  p_lock_restaurant boolean DEFAULT false
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_profile_active boolean;
  v_rest_active boolean;
  v_actor_role text;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required.'
      USING ERRCODE = '42501', HINT = 'AUTH_REQUIRED';
  END IF;

  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'Restaurant ID is required.'
      USING ERRCODE = '22023', HINT = 'INVALID_RESTAURANT_ID';
  END IF;

  PERFORM public.assert_eligible_auth_account(v_user_id, true);

  SELECT p.is_active
  INTO v_profile_active
  FROM public.profiles AS p
  WHERE p.id = v_user_id;

  IF v_profile_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Active user profile is required.'
      USING ERRCODE = '42501', HINT = 'PROFILE_INACTIVE';
  END IF;

  IF p_lock_restaurant THEN
    SELECT r.is_active
    INTO v_rest_active
    FROM public.restaurants AS r
    WHERE r.id = p_restaurant_id
    FOR UPDATE;
  ELSE
    SELECT r.is_active
    INTO v_rest_active
    FROM public.restaurants AS r
    WHERE r.id = p_restaurant_id;
  END IF;

  IF v_rest_active IS NULL THEN
    RAISE EXCEPTION 'Restaurant not found.'
      USING ERRCODE = 'P0002', HINT = 'RESTAURANT_NOT_FOUND';
  END IF;

  IF v_rest_active = false THEN
    RAISE EXCEPTION 'Restaurant is inactive.'
      USING ERRCODE = '42501', HINT = 'RESTAURANT_INACTIVE';
  END IF;

  SELECT rm.role
  INTO v_actor_role
  FROM public.restaurant_members AS rm
  WHERE rm.restaurant_id = p_restaurant_id
    AND rm.user_id = v_user_id
    AND rm.is_active = true;

  IF v_actor_role IS NULL OR NOT (v_actor_role = ANY(p_allowed_roles)) THEN
    RAISE EXCEPTION 'You do not have permission for this restaurant operation.'
      USING ERRCODE = '42501', HINT = 'INSUFFICIENT_ROLE';
  END IF;

  RETURN v_actor_role;
END;
$$;

-- ----------------------------------------------------------------------------
-- 11. Staff Table & QR Management RPCs (5 functions)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.list_restaurant_tables(p_restaurant_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tables jsonb;
BEGIN
  PERFORM public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager', 'waiter', 'kitchen'],
    false
  );

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', t.id,
        'restaurantId', t.restaurant_id,
        'tableNumber', t.table_number,
        'displayName', t.display_name,
        'seatingCapacity', t.seating_capacity,
        'isActive', t.is_active,
        'qrVersion', t.qr_version,
        'qrRotatedAt', t.qr_rotated_at,
        'version', t.version,
        'activeSessionCount', (
          SELECT count(*)::integer
          FROM public.dining_sessions AS ds
          WHERE ds.restaurant_id = t.restaurant_id
            AND ds.table_id = t.id
            AND ds.status = 'active'
            AND ds.expires_at > now()
        ),
        'createdAt', t.created_at,
        'updatedAt', t.updated_at
      )
      ORDER BY t.is_active DESC, t.table_number ASC
    ),
    '[]'::jsonb
  )
  INTO v_tables
  FROM public.restaurant_tables AS t
  WHERE t.restaurant_id = p_restaurant_id;

  RETURN jsonb_build_object('tables', v_tables);
END;
$$;

CREATE OR REPLACE FUNCTION public.create_restaurant_table(
  p_restaurant_id uuid,
  p_table_number text,
  p_display_name text DEFAULT NULL,
  p_seating_capacity integer DEFAULT 4
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_actor_role text;
  v_clean_number text := btrim(COALESCE(p_table_number, ''));
  v_clean_display text := NULLIF(btrim(COALESCE(p_display_name, '')), '');
  v_raw_token text;
  v_token_hash text;
  v_row public.restaurant_tables%ROWTYPE;
BEGIN
  v_actor_role := public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager'],
    true
  );

  IF char_length(v_clean_number) < 1 OR char_length(v_clean_number) > 30 THEN
    RAISE EXCEPTION 'Table number must be between 1 and 30 characters.'
      USING ERRCODE = '22023', HINT = 'INVALID_TABLE_NUMBER';
  END IF;

  IF v_clean_display IS NOT NULL AND char_length(v_clean_display) > 60 THEN
    RAISE EXCEPTION 'Table display name cannot exceed 60 characters.'
      USING ERRCODE = '22023', HINT = 'INVALID_TABLE_DISPLAY_NAME';
  END IF;

  IF p_seating_capacity IS NULL OR p_seating_capacity < 1 OR p_seating_capacity > 50 THEN
    RAISE EXCEPTION 'Seating capacity must be between 1 and 50.'
      USING ERRCODE = '22023', HINT = 'INVALID_SEATING_CAPACITY';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.restaurant_tables AS t
    WHERE t.restaurant_id = p_restaurant_id
      AND lower(btrim(t.table_number)) = lower(v_clean_number)
  ) THEN
    RAISE EXCEPTION 'A table with this number already exists in this restaurant.'
      USING ERRCODE = '23505', HINT = 'TABLE_NUMBER_DUPLICATE';
  END IF;

  v_raw_token := public.internal_generate_opaque_token();
  v_token_hash := public.internal_hash_opaque_token(v_raw_token);

  INSERT INTO public.restaurant_tables (
    restaurant_id,
    table_number,
    display_name,
    seating_capacity,
    is_active,
    qr_token_hash,
    qr_version,
    qr_rotated_at
  )
  VALUES (
    p_restaurant_id,
    v_clean_number,
    v_clean_display,
    p_seating_capacity,
    true,
    v_token_hash,
    1,
    now()
  )
  RETURNING * INTO v_row;

  INSERT INTO public.restaurant_staff_audit_logs (
    restaurant_id,
    actor_user_id,
    action
  )
  VALUES (
    p_restaurant_id,
    v_user_id,
    'table_created'
  );

  RETURN jsonb_build_object(
    'table', jsonb_build_object(
      'id', v_row.id,
      'restaurantId', v_row.restaurant_id,
      'tableNumber', v_row.table_number,
      'displayName', v_row.display_name,
      'seatingCapacity', v_row.seating_capacity,
      'isActive', v_row.is_active,
      'qrVersion', v_row.qr_version,
      'qrRotatedAt', v_row.qr_rotated_at,
      'version', v_row.version,
      'activeSessionCount', 0,
      'createdAt', v_row.created_at,
      'updatedAt', v_row.updated_at
    ),
    'qrToken', v_raw_token
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.update_restaurant_table(
  p_restaurant_id uuid,
  p_table_id uuid,
  p_expected_version integer,
  p_table_number text,
  p_display_name text DEFAULT NULL,
  p_seating_capacity integer DEFAULT 4
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_actor_role text;
  v_clean_number text := btrim(COALESCE(p_table_number, ''));
  v_clean_display text := NULLIF(btrim(COALESCE(p_display_name, '')), '');
  v_row public.restaurant_tables%ROWTYPE;
BEGIN
  v_actor_role := public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager'],
    true
  );

  IF char_length(v_clean_number) < 1 OR char_length(v_clean_number) > 30 THEN
    RAISE EXCEPTION 'Table number must be between 1 and 30 characters.'
      USING ERRCODE = '22023', HINT = 'INVALID_TABLE_NUMBER';
  END IF;

  IF v_clean_display IS NOT NULL AND char_length(v_clean_display) > 60 THEN
    RAISE EXCEPTION 'Table display name cannot exceed 60 characters.'
      USING ERRCODE = '22023', HINT = 'INVALID_TABLE_DISPLAY_NAME';
  END IF;

  IF p_seating_capacity IS NULL OR p_seating_capacity < 1 OR p_seating_capacity > 50 THEN
    RAISE EXCEPTION 'Seating capacity must be between 1 and 50.'
      USING ERRCODE = '22023', HINT = 'INVALID_SEATING_CAPACITY';
  END IF;

  SELECT *
  INTO v_row
  FROM public.restaurant_tables AS t
  WHERE t.restaurant_id = p_restaurant_id
    AND t.id = p_table_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Table not found.'
      USING ERRCODE = 'P0002', HINT = 'TABLE_NOT_FOUND';
  END IF;

  IF v_row.version <> p_expected_version THEN
    RAISE EXCEPTION 'Table was updated in another session.'
      USING ERRCODE = '40001', HINT = 'TABLE_VERSION_CONFLICT';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.restaurant_tables AS t
    WHERE t.restaurant_id = p_restaurant_id
      AND t.id <> p_table_id
      AND lower(btrim(t.table_number)) = lower(v_clean_number)
  ) THEN
    RAISE EXCEPTION 'A table with this number already exists in this restaurant.'
      USING ERRCODE = '23505', HINT = 'TABLE_NUMBER_DUPLICATE';
  END IF;

  UPDATE public.restaurant_tables
  SET
    table_number = v_clean_number,
    display_name = v_clean_display,
    seating_capacity = p_seating_capacity,
    version = version + 1
  WHERE id = v_row.id
  RETURNING * INTO v_row;

  INSERT INTO public.restaurant_staff_audit_logs (
    restaurant_id,
    actor_user_id,
    action
  )
  VALUES (
    p_restaurant_id,
    v_user_id,
    'table_updated'
  );

  RETURN jsonb_build_object(
    'table', jsonb_build_object(
      'id', v_row.id,
      'restaurantId', v_row.restaurant_id,
      'tableNumber', v_row.table_number,
      'displayName', v_row.display_name,
      'seatingCapacity', v_row.seating_capacity,
      'isActive', v_row.is_active,
      'qrVersion', v_row.qr_version,
      'qrRotatedAt', v_row.qr_rotated_at,
      'version', v_row.version,
      'createdAt', v_row.created_at,
      'updatedAt', v_row.updated_at
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.set_restaurant_table_active(
  p_restaurant_id uuid,
  p_table_id uuid,
  p_expected_version integer,
  p_is_active boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_actor_role text;
  v_row public.restaurant_tables%ROWTYPE;
  v_closed_sessions integer := 0;
BEGIN
  v_actor_role := public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager'],
    true
  );

  IF p_is_active IS NULL THEN
    RAISE EXCEPTION 'Active status is required.'
      USING ERRCODE = '22023', HINT = 'INVALID_TABLE_STATUS';
  END IF;

  SELECT *
  INTO v_row
  FROM public.restaurant_tables AS t
  WHERE t.restaurant_id = p_restaurant_id
    AND t.id = p_table_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Table not found.'
      USING ERRCODE = 'P0002', HINT = 'TABLE_NOT_FOUND';
  END IF;

  IF v_row.version <> p_expected_version THEN
    RAISE EXCEPTION 'Table was updated in another session.'
      USING ERRCODE = '40001', HINT = 'TABLE_VERSION_CONFLICT';
  END IF;

  UPDATE public.restaurant_tables
  SET
    is_active = p_is_active,
    version = version + 1
  WHERE id = v_row.id
  RETURNING * INTO v_row;

  IF p_is_active = false THEN
    UPDATE public.dining_sessions
    SET status = 'closed', closed_at = now()
    WHERE restaurant_id = p_restaurant_id
      AND table_id = v_row.id
      AND status = 'active';
    GET DIAGNOSTICS v_closed_sessions = ROW_COUNT;
  END IF;

  INSERT INTO public.restaurant_staff_audit_logs (
    restaurant_id,
    actor_user_id,
    action
  )
  VALUES (
    p_restaurant_id,
    v_user_id,
    'table_status_changed'
  );

  RETURN jsonb_build_object(
    'table', jsonb_build_object(
      'id', v_row.id,
      'restaurantId', v_row.restaurant_id,
      'tableNumber', v_row.table_number,
      'displayName', v_row.display_name,
      'seatingCapacity', v_row.seating_capacity,
      'isActive', v_row.is_active,
      'qrVersion', v_row.qr_version,
      'qrRotatedAt', v_row.qr_rotated_at,
      'version', v_row.version,
      'createdAt', v_row.created_at,
      'updatedAt', v_row.updated_at
    ),
    'closedSessions', v_closed_sessions
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.regenerate_table_qr_token(
  p_restaurant_id uuid,
  p_table_id uuid,
  p_expected_version integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_actor_role text;
  v_row public.restaurant_tables%ROWTYPE;
  v_raw_token text;
  v_token_hash text;
  v_closed_sessions integer := 0;
BEGIN
  v_actor_role := public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager'],
    true
  );

  SELECT *
  INTO v_row
  FROM public.restaurant_tables AS t
  WHERE t.restaurant_id = p_restaurant_id
    AND t.id = p_table_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Table not found.'
      USING ERRCODE = 'P0002', HINT = 'TABLE_NOT_FOUND';
  END IF;

  IF v_row.version <> p_expected_version THEN
    RAISE EXCEPTION 'Table was updated in another session.'
      USING ERRCODE = '40001', HINT = 'TABLE_VERSION_CONFLICT';
  END IF;

  v_raw_token := public.internal_generate_opaque_token();
  v_token_hash := public.internal_hash_opaque_token(v_raw_token);

  UPDATE public.restaurant_tables
  SET
    qr_token_hash = v_token_hash,
    qr_version = qr_version + 1,
    qr_rotated_at = now(),
    version = version + 1
  WHERE id = v_row.id
  RETURNING * INTO v_row;

  UPDATE public.dining_sessions
  SET status = 'closed', closed_at = now()
  WHERE restaurant_id = p_restaurant_id
    AND table_id = v_row.id
    AND status = 'active';
  GET DIAGNOSTICS v_closed_sessions = ROW_COUNT;

  INSERT INTO public.restaurant_staff_audit_logs (
    restaurant_id,
    actor_user_id,
    action
  )
  VALUES (
    p_restaurant_id,
    v_user_id,
    'table_qr_regenerated'
  );

  RETURN jsonb_build_object(
    'table', jsonb_build_object(
      'id', v_row.id,
      'restaurantId', v_row.restaurant_id,
      'tableNumber', v_row.table_number,
      'displayName', v_row.display_name,
      'seatingCapacity', v_row.seating_capacity,
      'isActive', v_row.is_active,
      'qrVersion', v_row.qr_version,
      'qrRotatedAt', v_row.qr_rotated_at,
      'version', v_row.version,
      'createdAt', v_row.created_at,
      'updatedAt', v_row.updated_at
    ),
    'qrToken', v_raw_token,
    'closedSessions', v_closed_sessions
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 12. Guest Gateway RPCs (7 functions — service_role ONLY via Express)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guest_validate_session(p_session_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_clean text := btrim(COALESCE(p_session_token, ''));
  v_hash text;
  v_rec record;
BEGIN
  IF char_length(v_clean) < 32 OR char_length(v_clean) > 128 THEN
    RAISE EXCEPTION 'Invalid dining session token.'
      USING ERRCODE = '42501', HINT = 'INVALID_GUEST_SESSION';
  END IF;

  v_hash := public.internal_hash_opaque_token(v_clean);

  SELECT
    ds.id AS session_id,
    ds.restaurant_id,
    ds.table_id,
    ds.status AS session_status,
    ds.expires_at,
    ds.qr_version AS session_qr_version,
    t.table_number,
    t.display_name AS table_display_name,
    t.is_active AS table_active,
    t.qr_version AS table_qr_version,
    r.name AS restaurant_name,
    r.slug AS restaurant_slug,
    r.currency,
    r.tax_rate_percent,
    r.is_active AS restaurant_active
  INTO v_rec
  FROM public.dining_sessions AS ds
  JOIN public.restaurant_tables AS t
    ON t.restaurant_id = ds.restaurant_id AND t.id = ds.table_id
  JOIN public.restaurants AS r
    ON r.id = ds.restaurant_id
  WHERE ds.session_token_hash = v_hash;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invalid dining session token.'
      USING ERRCODE = '42501', HINT = 'INVALID_GUEST_SESSION';
  END IF;

  IF v_rec.restaurant_active = false THEN
    RAISE EXCEPTION 'This restaurant is currently unavailable.'
      USING ERRCODE = '42501', HINT = 'RESTAURANT_INACTIVE';
  END IF;

  IF v_rec.table_active = false OR v_rec.session_qr_version <> v_rec.table_qr_version THEN
    RAISE EXCEPTION 'This table QR code is no longer active. Please scan the latest table QR code.'
      USING ERRCODE = '42501', HINT = 'TABLE_INACTIVE';
  END IF;

  IF v_rec.session_status <> 'active' OR v_rec.expires_at <= now() THEN
    IF v_rec.session_status = 'active' AND v_rec.expires_at <= now() THEN
      UPDATE public.dining_sessions
      SET status = 'expired', closed_at = COALESCE(closed_at, now())
      WHERE id = v_rec.session_id;
    END IF;
    RAISE EXCEPTION 'Your dining session has expired. Please scan the table QR code again.'
      USING ERRCODE = '42501', HINT = 'SESSION_EXPIRED';
  END IF;

  UPDATE public.dining_sessions
  SET last_activity_at = now()
  WHERE id = v_rec.session_id;

  RETURN jsonb_build_object(
    'sessionId', v_rec.session_id,
    'restaurantId', v_rec.restaurant_id,
    'tableId', v_rec.table_id,
    'tableNumber', v_rec.table_number,
    'tableDisplayName', v_rec.table_display_name,
    'expiresAt', v_rec.expires_at,
    'restaurant', jsonb_build_object(
      'id', v_rec.restaurant_id,
      'name', v_rec.restaurant_name,
      'slug', v_rec.restaurant_slug,
      'currency', v_rec.currency,
      'taxRatePercent', v_rec.tax_rate_percent
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.guest_get_session_menu(p_session_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx jsonb;
  v_restaurant_id uuid;
  v_categories jsonb;
BEGIN
  v_ctx := public.guest_validate_session(p_session_token);
  v_restaurant_id := (v_ctx->>'restaurantId')::uuid;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', c.id,
        'name', c.name,
        'description', c.description,
        'sortOrder', c.sort_order,
        'items', COALESCE(
          (
            SELECT jsonb_agg(
              jsonb_build_object(
                'id', mi.id,
                'categoryId', mi.category_id,
                'name', mi.name,
                'description', mi.description,
                'basePrice', mi.base_price,
                'dietaryType', mi.dietary_type,
                'allergens', mi.allergens,
                'prepTimeMinutes', mi.prep_time_minutes,
                'itemNotes', mi.item_notes,
                'availabilityStatus', mi.availability_status,
                'imageStoragePath', (
                  SELECT mm.object_path
                  FROM public.menu_item_media AS mm
                  WHERE mm.restaurant_id = mi.restaurant_id
                    AND mm.item_id = mi.id
                    AND mm.status = 'attached'
                  ORDER BY mm.attached_at DESC NULLS LAST, mm.created_at DESC
                  LIMIT 1
                ),
                'variants', COALESCE(
                  (
                    SELECT jsonb_agg(
                      jsonb_build_object(
                        'id', mv.id,
                        'label', mv.label,
                        'price', mv.price,
                        'isAvailable', mv.is_available
                      )
                      ORDER BY mv.sort_order ASC, mv.created_at ASC
                    )
                    FROM public.menu_item_variants AS mv
                    WHERE mv.restaurant_id = mi.restaurant_id
                      AND mv.item_id = mi.id
                      AND mv.is_available = true
                  ),
                  '[]'::jsonb
                ),
                'modifierGroups', COALESCE(
                  (
                    SELECT jsonb_agg(
                      jsonb_build_object(
                        'id', mg.id,
                        'name', mg.name,
                        'isRequired', mg.is_required,
                        'minSelections', mg.min_selections,
                        'maxSelections', mg.max_selections,
                        'options', COALESCE(
                          (
                            SELECT jsonb_agg(
                              jsonb_build_object(
                                'id', mo.id,
                                'name', mo.name,
                                'additionalPrice', mo.additional_price
                              )
                              ORDER BY mo.sort_order ASC, mo.created_at ASC
                            )
                            FROM public.menu_modifier_options AS mo
                            WHERE mo.restaurant_id = mg.restaurant_id
                              AND mo.group_id = mg.id
                              AND mo.is_available = true
                          ),
                          '[]'::jsonb
                        )
                      )
                      ORDER BY mg.sort_order ASC, mg.created_at ASC
                    )
                    FROM public.menu_modifier_groups AS mg
                    WHERE mg.restaurant_id = mi.restaurant_id
                      AND mg.item_id = mi.id
                      AND mg.is_available = true
                  ),
                  '[]'::jsonb
                )
              )
              ORDER BY mi.sort_order ASC, mi.name ASC
            )
            FROM public.menu_items AS mi
            WHERE mi.restaurant_id = c.restaurant_id
              AND mi.category_id = c.id
              AND mi.is_archived = false
              AND mi.is_visible = true
          ),
          '[]'::jsonb
        )
      )
      ORDER BY c.sort_order ASC, c.name ASC
    ),
    '[]'::jsonb
  )
  INTO v_categories
  FROM public.menu_categories AS c
  WHERE c.restaurant_id = v_restaurant_id
    AND c.is_archived = false
    AND c.is_visible = true;

  RETURN jsonb_build_object(
    'session', jsonb_build_object(
      'sessionId', v_ctx->>'sessionId',
      'expiresAt', v_ctx->>'expiresAt'
    ),
    'restaurant', v_ctx->'restaurant',
    'table', jsonb_build_object(
      'id', v_ctx->>'tableId',
      'tableNumber', v_ctx->>'tableNumber',
      'displayName', v_ctx->>'tableDisplayName'
    ),
    'categories', v_categories
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.guest_resolve_qr_and_open_session(p_qr_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_clean text := btrim(COALESCE(p_qr_token, ''));
  v_qr_hash text;
  v_rec record;
  v_raw_session_token text;
  v_session_hash text;
  v_session_id uuid;
  v_expires_at timestamptz := now() + interval '4 hours';
  v_menu_payload jsonb;
BEGIN
  IF char_length(v_clean) < 32 OR char_length(v_clean) > 128 THEN
    RAISE EXCEPTION 'Invalid or unrecognized table QR code.'
      USING ERRCODE = '42501', HINT = 'INVALID_QR_TOKEN';
  END IF;

  v_qr_hash := public.internal_hash_opaque_token(v_clean);

  SELECT
    t.id AS table_id,
    t.restaurant_id,
    t.table_number,
    t.display_name,
    t.is_active AS table_active,
    t.qr_version,
    r.is_active AS restaurant_active
  INTO v_rec
  FROM public.restaurant_tables AS t
  JOIN public.restaurants AS r
    ON r.id = t.restaurant_id
  WHERE t.qr_token_hash = v_qr_hash;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invalid or unrecognized table QR code.'
      USING ERRCODE = '42501', HINT = 'INVALID_QR_TOKEN';
  END IF;

  IF v_rec.restaurant_active = false THEN
    RAISE EXCEPTION 'This restaurant is currently unavailable.'
      USING ERRCODE = '42501', HINT = 'RESTAURANT_INACTIVE';
  END IF;

  IF v_rec.table_active = false THEN
    RAISE EXCEPTION 'This table is currently inactive.'
      USING ERRCODE = '42501', HINT = 'TABLE_INACTIVE';
  END IF;

  v_raw_session_token := public.internal_generate_opaque_token();
  v_session_hash := public.internal_hash_opaque_token(v_raw_session_token);

  INSERT INTO public.dining_sessions (
    restaurant_id,
    table_id,
    session_token_hash,
    qr_version,
    status,
    started_at,
    last_activity_at,
    expires_at
  )
  VALUES (
    v_rec.restaurant_id,
    v_rec.table_id,
    v_session_hash,
    v_rec.qr_version,
    'active',
    now(),
    now(),
    v_expires_at
  )
  RETURNING id INTO v_session_id;

  v_menu_payload := public.guest_get_session_menu(v_raw_session_token);

  RETURN jsonb_build_object(
    'sessionToken', v_raw_session_token,
    'session', jsonb_build_object(
      'sessionId', v_session_id,
      'expiresAt', v_expires_at
    ),
    'restaurant', v_menu_payload->'restaurant',
    'table', v_menu_payload->'table',
    'categories', v_menu_payload->'categories'
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.guest_place_order(
  p_session_token text,
  p_idempotency_key uuid,
  p_items jsonb,
  p_customer_notes text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx jsonb;
  v_restaurant_id uuid;
  v_table_id uuid;
  v_session_id uuid;
  v_currency text;
  v_scale integer;
  v_tax_rate numeric(5, 2);
  v_clean_notes text := NULLIF(btrim(COALESCE(p_customer_notes, '')), '');
  v_existing_order_id uuid;
  v_order_id uuid;
  v_order_number text;
  v_item_elem jsonb;
  v_menu_item_id uuid;
  v_variant_id uuid;
  v_qty integer;
  v_instructions text;
  v_item_rec record;
  v_var_rec record;
  v_var_label text;
  v_var_price numeric(12, 2);
  v_group_rec record;
  v_opt_ids uuid[];
  v_opt_count integer;
  v_mod_total numeric(12, 2);
  v_mod_snapshot jsonb;
  v_opt_rec record;
  v_unit_base numeric(12, 2);
  v_unit_total numeric(12, 2);
  v_line_total numeric(12, 2);
  v_subtotal numeric(12, 2) := 0;
  v_tax_amount numeric(12, 2) := 0;
  v_total numeric(12, 2) := 0;
  v_order_json jsonb;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'An idempotency key is required to submit an order.'
      USING ERRCODE = '22023', HINT = 'INVALID_IDEMPOTENCY_KEY';
  END IF;

  IF v_clean_notes IS NOT NULL AND char_length(v_clean_notes) > 300 THEN
    RAISE EXCEPTION 'Order notes cannot exceed 300 characters.'
      USING ERRCODE = '22023', HINT = 'INVALID_CUSTOMER_NOTES';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array'
     OR jsonb_array_length(p_items) < 1 OR jsonb_array_length(p_items) > 30 THEN
    RAISE EXCEPTION 'Order must contain between 1 and 30 line items.'
      USING ERRCODE = '22023', HINT = 'INVALID_ORDER_ITEMS';
  END IF;

  v_ctx := public.guest_validate_session(p_session_token);
  v_restaurant_id := (v_ctx->>'restaurantId')::uuid;
  v_table_id := (v_ctx->>'tableId')::uuid;
  v_session_id := (v_ctx->>'sessionId')::uuid;
  v_currency := v_ctx->'restaurant'->>'currency';
  v_scale := public.get_currency_decimal_scale(v_currency);
  v_tax_rate := COALESCE((v_ctx->'restaurant'->>'taxRatePercent')::numeric(5, 2), 0);

  -- Lock the dining session row to serialize concurrent submissions & idempotency checks
  PERFORM 1
  FROM public.dining_sessions AS ds
  WHERE ds.id = v_session_id
    AND ds.status = 'active'
    AND ds.expires_at > now()
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Your dining session is no longer active.'
      USING ERRCODE = '42501', HINT = 'SESSION_EXPIRED';
  END IF;

  -- Idempotent replay check
  SELECT o.id
  INTO v_existing_order_id
  FROM public.orders AS o
  WHERE o.restaurant_id = v_restaurant_id
    AND o.session_id = v_session_id
    AND o.idempotency_key = p_idempotency_key;

  IF v_existing_order_id IS NOT NULL THEN
    SELECT jsonb_build_object(
      'id', o.id,
      'restaurantId', o.restaurant_id,
      'tableId', o.table_id,
      'tableNumber', v_ctx->>'tableNumber',
      'tableDisplayName', v_ctx->>'tableDisplayName',
      'sessionId', o.session_id,
      'orderNumber', o.order_number,
      'status', o.status,
      'currency', o.currency,
      'subtotalAmount', o.subtotal_amount,
      'taxRatePercent', o.tax_rate_percent,
      'taxAmount', o.tax_amount,
      'totalAmount', o.total_amount,
      'customerNotes', o.customer_notes,
      'rejectionReason', o.rejection_reason,
      'version', o.version,
      'placedAt', o.placed_at,
      'items', COALESCE(
        (
          SELECT jsonb_agg(
            jsonb_build_object(
              'id', oi.id,
              'menuItemId', oi.menu_item_id,
              'name', oi.item_name_snapshot,
              'dietaryType', oi.dietary_type_snapshot,
              'allergens', oi.allergens_snapshot,
              'variantLabel', oi.variant_label_snapshot,
              'modifiers', oi.modifiers_snapshot,
              'unitTotalPrice', oi.unit_total_price,
              'quantity', oi.quantity,
              'lineTotalAmount', oi.line_total_amount,
              'itemInstructions', oi.item_instructions
            )
            ORDER BY oi.created_at ASC
          )
          FROM public.order_items AS oi
          WHERE oi.order_id = o.id
        ),
        '[]'::jsonb
      )
    )
    INTO v_order_json
    FROM public.orders AS o
    WHERE o.id = v_existing_order_id;

    RETURN jsonb_build_object('order', v_order_json, 'replayed', true);
  END IF;

  v_order_number := 'ORD-' || upper(substr(encode(extensions.gen_random_bytes(4), 'hex'), 1, 8));

  INSERT INTO public.orders (
    restaurant_id,
    table_id,
    session_id,
    order_number,
    idempotency_key,
    status,
    currency,
    subtotal_amount,
    tax_rate_percent,
    tax_amount,
    total_amount,
    customer_notes
  )
  VALUES (
    v_restaurant_id,
    v_table_id,
    v_session_id,
    v_order_number,
    p_idempotency_key,
    'placed',
    v_currency,
    0,
    v_tax_rate,
    0,
    0,
    v_clean_notes
  )
  RETURNING id INTO v_order_id;

  FOR v_item_elem IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    BEGIN
      v_menu_item_id := (v_item_elem->>'menuItemId')::uuid;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'Invalid menu item identifier in order.'
        USING ERRCODE = '22023', HINT = 'INVALID_ORDER_ITEMS';
    END;

    v_qty := COALESCE((v_item_elem->>'quantity')::integer, 0);
    IF v_qty < 1 OR v_qty > 50 THEN
      RAISE EXCEPTION 'Item quantity must be between 1 and 50.'
        USING ERRCODE = '22023', HINT = 'INVALID_ITEM_QUANTITY';
    END IF;

    v_instructions := NULLIF(btrim(COALESCE(v_item_elem->>'itemInstructions', '')), '');
    IF v_instructions IS NOT NULL AND char_length(v_instructions) > 250 THEN
      RAISE EXCEPTION 'Item instructions cannot exceed 250 characters.'
        USING ERRCODE = '22023', HINT = 'INVALID_ITEM_INSTRUCTIONS';
    END IF;

    SELECT
      mi.id,
      mi.name,
      mi.base_price,
      mi.dietary_type,
      mi.allergens,
      mi.availability_status,
      mi.is_visible,
      mi.is_archived,
      mc.is_visible AS cat_visible,
      mc.is_archived AS cat_archived
    INTO v_item_rec
    FROM public.menu_items AS mi
    JOIN public.menu_categories AS mc
      ON mc.restaurant_id = mi.restaurant_id AND mc.id = mi.category_id
    WHERE mi.restaurant_id = v_restaurant_id
      AND mi.id = v_menu_item_id;

    IF NOT FOUND
       OR v_item_rec.is_archived = true
       OR v_item_rec.is_visible = false
       OR v_item_rec.cat_archived = true
       OR v_item_rec.cat_visible = false
       OR v_item_rec.availability_status <> 'available' THEN
      RAISE EXCEPTION 'One or more selected menu items are currently unavailable.'
        USING ERRCODE = '22023', HINT = 'ITEM_UNAVAILABLE';
    END IF;

    v_variant_id := NULL;
    v_var_label := NULL;
    v_var_price := NULL;
    IF NULLIF(btrim(COALESCE(v_item_elem->>'variantId', '')), '') IS NOT NULL THEN
      BEGIN
        v_variant_id := (v_item_elem->>'variantId')::uuid;
      EXCEPTION WHEN others THEN
        RAISE EXCEPTION 'Invalid variant identifier.'
          USING ERRCODE = '22023', HINT = 'INVALID_VARIANT';
      END;

      SELECT mv.id, mv.label, mv.price, mv.is_available
      INTO v_var_rec
      FROM public.menu_item_variants AS mv
      WHERE mv.restaurant_id = v_restaurant_id
        AND mv.item_id = v_item_rec.id
        AND mv.id = v_variant_id;

      IF NOT FOUND OR v_var_rec.is_available = false THEN
        RAISE EXCEPTION 'Selected dish portion variant is unavailable.'
          USING ERRCODE = '22023', HINT = 'VARIANT_UNAVAILABLE';
      END IF;
      v_var_label := v_var_rec.label;
      v_var_price := v_var_rec.price;
      v_unit_base := v_var_rec.price;
    ELSE
      v_unit_base := v_item_rec.base_price;
    END IF;

    -- Parse selected modifier option IDs
    v_opt_ids := '{}'::uuid[];
    IF v_item_elem ? 'modifierOptionIds' AND jsonb_typeof(v_item_elem->'modifierOptionIds') = 'array' THEN
      SELECT COALESCE(array_agg(DISTINCT elem::uuid), '{}'::uuid[])
      INTO v_opt_ids
      FROM jsonb_array_elements_text(v_item_elem->'modifierOptionIds') AS elem;
    END IF;

    -- Verify every supplied modifier option belongs to an available group on this dish
    IF COALESCE(array_length(v_opt_ids, 1), 0) > 0 THEN
      SELECT count(*)
      INTO v_opt_count
      FROM public.menu_modifier_options AS mo
      JOIN public.menu_modifier_groups AS mg
        ON mg.restaurant_id = mo.restaurant_id AND mg.id = mo.group_id
      WHERE mo.restaurant_id = v_restaurant_id
        AND mg.item_id = v_item_rec.id
        AND mg.is_available = true
        AND mo.is_available = true
        AND mo.id = ANY(v_opt_ids);

      IF v_opt_count <> array_length(v_opt_ids, 1) THEN
        RAISE EXCEPTION 'One or more selected add-on options are unavailable.'
          USING ERRCODE = '22023', HINT = 'MODIFIER_UNAVAILABLE';
      END IF;
    END IF;

    -- Validate group min/max constraints for all available modifier groups on this item
    FOR v_group_rec IN
      SELECT mg.id, mg.name, mg.is_required, mg.min_selections, mg.max_selections
      FROM public.menu_modifier_groups AS mg
      WHERE mg.restaurant_id = v_restaurant_id
        AND mg.item_id = v_item_rec.id
        AND mg.is_available = true
    LOOP
      SELECT count(*)
      INTO v_opt_count
      FROM public.menu_modifier_options AS mo
      WHERE mo.restaurant_id = v_restaurant_id
        AND mo.group_id = v_group_rec.id
        AND mo.id = ANY(v_opt_ids);

      IF v_group_rec.is_required AND v_opt_count < v_group_rec.min_selections THEN
        RAISE EXCEPTION 'Required add-on selection missing for "%".', v_group_rec.name
          USING ERRCODE = '22023', HINT = 'MODIFIER_SELECTION_INVALID';
      END IF;

      IF v_opt_count > v_group_rec.max_selections THEN
        RAISE EXCEPTION 'Too many add-ons selected for "%".', v_group_rec.name
          USING ERRCODE = '22023', HINT = 'MODIFIER_SELECTION_INVALID';
      END IF;
    END LOOP;

    -- Compute authoritative modifier snapshot & sum
    v_mod_total := 0;
    v_mod_snapshot := '[]'::jsonb;
    IF COALESCE(array_length(v_opt_ids, 1), 0) > 0 THEN
      FOR v_opt_rec IN
        SELECT
          mo.id AS option_id,
          mo.name AS option_name,
          mo.additional_price,
          mg.id AS group_id,
          mg.name AS group_name
        FROM public.menu_modifier_options AS mo
        JOIN public.menu_modifier_groups AS mg
          ON mg.restaurant_id = mo.restaurant_id AND mg.id = mo.group_id
        WHERE mo.restaurant_id = v_restaurant_id
          AND mo.id = ANY(v_opt_ids)
        ORDER BY mg.sort_order ASC, mo.sort_order ASC
      LOOP
        v_mod_total := v_mod_total + v_opt_rec.additional_price;
        v_mod_snapshot := v_mod_snapshot || jsonb_build_array(
          jsonb_build_object(
            'groupId', v_opt_rec.group_id,
            'groupName', v_opt_rec.group_name,
            'optionId', v_opt_rec.option_id,
            'optionName', v_opt_rec.option_name,
            'additionalPrice', v_opt_rec.additional_price
          )
        );
      END LOOP;
    END IF;

    v_unit_total := round(v_unit_base + v_mod_total, v_scale);
    v_line_total := round(v_unit_total * v_qty, v_scale);
    v_subtotal := v_subtotal + v_line_total;

    INSERT INTO public.order_items (
      restaurant_id,
      order_id,
      menu_item_id,
      item_name_snapshot,
      dietary_type_snapshot,
      allergens_snapshot,
      unit_base_price_snapshot,
      variant_id,
      variant_label_snapshot,
      variant_price_snapshot,
      modifiers_snapshot,
      unit_total_price,
      quantity,
      line_total_amount,
      item_instructions
    )
    VALUES (
      v_restaurant_id,
      v_order_id,
      v_item_rec.id,
      v_item_rec.name,
      v_item_rec.dietary_type,
      v_item_rec.allergens,
      v_item_rec.base_price,
      v_variant_id,
      v_var_label,
      v_var_price,
      v_mod_snapshot,
      v_unit_total,
      v_qty,
      v_line_total,
      v_instructions
    );
  END LOOP;

  v_tax_amount := round(v_subtotal * (v_tax_rate / 100.0), v_scale);
  v_total := round(v_subtotal + v_tax_amount, v_scale);

  UPDATE public.orders
  SET
    subtotal_amount = v_subtotal,
    tax_amount = v_tax_amount,
    total_amount = v_total
  WHERE id = v_order_id;

  INSERT INTO public.order_status_history (
    restaurant_id,
    order_id,
    previous_status,
    new_status,
    changed_by_user_id,
    changed_by_role,
    note
  )
  VALUES (
    v_restaurant_id,
    v_order_id,
    NULL,
    'placed',
    NULL,
    'guest',
    'Order submitted via table QR'
  );

  SELECT jsonb_build_object(
    'id', o.id,
    'restaurantId', o.restaurant_id,
    'tableId', o.table_id,
    'tableNumber', v_ctx->>'tableNumber',
    'tableDisplayName', v_ctx->>'tableDisplayName',
    'sessionId', o.session_id,
    'orderNumber', o.order_number,
    'status', o.status,
    'currency', o.currency,
    'subtotalAmount', o.subtotal_amount,
    'taxRatePercent', o.tax_rate_percent,
    'taxAmount', o.tax_amount,
    'totalAmount', o.total_amount,
    'customerNotes', o.customer_notes,
    'rejectionReason', o.rejection_reason,
    'version', o.version,
    'placedAt', o.placed_at,
    'items', COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'id', oi.id,
            'menuItemId', oi.menu_item_id,
            'name', oi.item_name_snapshot,
            'dietaryType', oi.dietary_type_snapshot,
            'allergens', oi.allergens_snapshot,
            'variantLabel', oi.variant_label_snapshot,
            'modifiers', oi.modifiers_snapshot,
            'unitTotalPrice', oi.unit_total_price,
            'quantity', oi.quantity,
            'lineTotalAmount', oi.line_total_amount,
            'itemInstructions', oi.item_instructions
          )
          ORDER BY oi.created_at ASC
        )
        FROM public.order_items AS oi
        WHERE oi.order_id = o.id
      ),
      '[]'::jsonb
    )
  )
  INTO v_order_json
  FROM public.orders AS o
  WHERE o.id = v_order_id;

  RETURN jsonb_build_object('order', v_order_json, 'replayed', false);
END;
$$;

CREATE OR REPLACE FUNCTION public.guest_list_session_orders(p_session_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx jsonb;
  v_session_id uuid;
  v_orders jsonb;
BEGIN
  v_ctx := public.guest_validate_session(p_session_token);
  v_session_id := (v_ctx->>'sessionId')::uuid;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', o.id,
        'orderNumber', o.order_number,
        'status', o.status,
        'currency', o.currency,
        'subtotalAmount', o.subtotal_amount,
        'taxRatePercent', o.tax_rate_percent,
        'taxAmount', o.tax_amount,
        'totalAmount', o.total_amount,
        'customerNotes', o.customer_notes,
        'rejectionReason', o.rejection_reason,
        'placedAt', o.placed_at,
        'acceptedAt', o.accepted_at,
        'preparingAt', o.preparing_at,
        'readyAt', o.ready_at,
        'servedAt', o.served_at,
        'items', COALESCE(
          (
            SELECT jsonb_agg(
              jsonb_build_object(
                'id', oi.id,
                'name', oi.item_name_snapshot,
                'dietaryType', oi.dietary_type_snapshot,
                'allergens', oi.allergens_snapshot,
                'variantLabel', oi.variant_label_snapshot,
                'modifiers', oi.modifiers_snapshot,
                'unitTotalPrice', oi.unit_total_price,
                'quantity', oi.quantity,
                'lineTotalAmount', oi.line_total_amount,
                'itemInstructions', oi.item_instructions
              )
              ORDER BY oi.created_at ASC
            )
            FROM public.order_items AS oi
            WHERE oi.order_id = o.id
          ),
          '[]'::jsonb
        ),
        'history', COALESCE(
          (
            SELECT jsonb_agg(
              jsonb_build_object(
                'status', h.new_status,
                'note', h.note,
                'createdAt', h.created_at
              )
              ORDER BY h.created_at ASC
            )
            FROM public.order_status_history AS h
            WHERE h.order_id = o.id
          ),
          '[]'::jsonb
        )
      )
      ORDER BY o.placed_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_orders
  FROM public.orders AS o
  WHERE o.session_id = v_session_id;

  RETURN jsonb_build_object('orders', v_orders);
END;
$$;

CREATE OR REPLACE FUNCTION public.guest_create_service_request(
  p_session_token text,
  p_request_type text,
  p_custom_message text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx jsonb;
  v_restaurant_id uuid;
  v_table_id uuid;
  v_session_id uuid;
  v_clean_type text := lower(btrim(COALESCE(p_request_type, '')));
  v_clean_msg text := NULLIF(btrim(COALESCE(p_custom_message, '')), '');
  v_open_count integer;
  v_recent_same boolean;
  v_row public.service_requests%ROWTYPE;
BEGIN
  IF v_clean_type NOT IN ('call_waiter', 'water', 'cutlery', 'napkins', 'bill', 'assistance', 'custom') THEN
    RAISE EXCEPTION 'Invalid service request type.'
      USING ERRCODE = '22023', HINT = 'INVALID_SERVICE_REQUEST_TYPE';
  END IF;

  IF v_clean_type = 'custom' AND v_clean_msg IS NULL THEN
    RAISE EXCEPTION 'A message is required for custom service requests.'
      USING ERRCODE = '22023', HINT = 'CUSTOM_MESSAGE_REQUIRED';
  END IF;

  IF v_clean_msg IS NOT NULL AND char_length(v_clean_msg) > 200 THEN
    RAISE EXCEPTION 'Service request message cannot exceed 200 characters.'
      USING ERRCODE = '22023', HINT = 'INVALID_CUSTOM_MESSAGE';
  END IF;

  v_ctx := public.guest_validate_session(p_session_token);
  v_restaurant_id := (v_ctx->>'restaurantId')::uuid;
  v_table_id := (v_ctx->>'tableId')::uuid;
  v_session_id := (v_ctx->>'sessionId')::uuid;

  -- Lock session row to enforce concurrency-safe cooldown and open-request cap
  PERFORM 1
  FROM public.dining_sessions AS ds
  WHERE ds.id = v_session_id
    AND ds.status = 'active'
    AND ds.expires_at > now()
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Your dining session has expired.'
      USING ERRCODE = '42501', HINT = 'SESSION_EXPIRED';
  END IF;

  SELECT count(*)
  INTO v_open_count
  FROM public.service_requests AS sr
  WHERE sr.session_id = v_session_id
    AND sr.status IN ('pending', 'acknowledged', 'in_progress');

  IF v_open_count >= 5 THEN
    RAISE EXCEPTION 'You already have 5 active service requests. Please wait for staff to assist you.'
      USING ERRCODE = 'P0001', HINT = 'SERVICE_REQUEST_LIMIT_EXCEEDED';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.service_requests AS sr
    WHERE sr.session_id = v_session_id
      AND sr.request_type = v_clean_type
      AND sr.status IN ('pending', 'acknowledged', 'in_progress')
      AND sr.created_at > now() - interval '30 seconds'
  )
  INTO v_recent_same;

  IF v_recent_same THEN
    RAISE EXCEPTION 'A similar request was just sent. Our team has been notified.'
      USING ERRCODE = 'P0001', HINT = 'SERVICE_REQUEST_COOLDOWN';
  END IF;

  INSERT INTO public.service_requests (
    restaurant_id,
    table_id,
    session_id,
    request_type,
    custom_message,
    status,
    expires_at
  )
  VALUES (
    v_restaurant_id,
    v_table_id,
    v_session_id,
    v_clean_type,
    v_clean_msg,
    'pending',
    now() + interval '2 hours'
  )
  RETURNING * INTO v_row;

  INSERT INTO public.service_request_history (
    restaurant_id,
    service_request_id,
    previous_status,
    new_status,
    changed_by_role,
    note
  )
  VALUES (
    v_restaurant_id,
    v_row.id,
    NULL,
    'pending',
    'guest',
    'Requested by guest from table QR'
  );

  RETURN jsonb_build_object(
    'serviceRequest', jsonb_build_object(
      'id', v_row.id,
      'restaurantId', v_row.restaurant_id,
      'tableId', v_row.table_id,
      'tableNumber', v_ctx->>'tableNumber',
      'tableDisplayName', v_ctx->>'tableDisplayName',
      'sessionId', v_row.session_id,
      'requestType', v_row.request_type,
      'customMessage', v_row.custom_message,
      'status', v_row.status,
      'version', v_row.version,
      'createdAt', v_row.created_at,
      'expiresAt', v_row.expires_at
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.guest_list_session_service_requests(p_session_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx jsonb;
  v_session_id uuid;
  v_requests jsonb;
BEGIN
  v_ctx := public.guest_validate_session(p_session_token);
  v_session_id := (v_ctx->>'sessionId')::uuid;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', sr.id,
        'requestType', sr.request_type,
        'customMessage', sr.custom_message,
        'status', sr.status,
        'acknowledgedAt', sr.acknowledged_at,
        'inProgressAt', sr.in_progress_at,
        'completedAt', sr.completed_at,
        'createdAt', sr.created_at
      )
      ORDER BY sr.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_requests
  FROM public.service_requests AS sr
  WHERE sr.session_id = v_session_id;

  RETURN jsonb_build_object('serviceRequests', v_requests);
END;
$$;

-- ----------------------------------------------------------------------------
-- 13. Kitchen & Staff Order Lifecycle RPCs (2 functions)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.list_restaurant_orders(
  p_restaurant_id uuid,
  p_status_filter text[] DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_orders jsonb;
BEGIN
  PERFORM public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager', 'kitchen', 'waiter'],
    false
  );

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', o.id,
        'restaurantId', o.restaurant_id,
        'tableId', o.table_id,
        'tableNumber', t.table_number,
        'tableDisplayName', t.display_name,
        'sessionId', o.session_id,
        'orderNumber', o.order_number,
        'status', o.status,
        'currency', o.currency,
        'subtotalAmount', o.subtotal_amount,
        'taxRatePercent', o.tax_rate_percent,
        'taxAmount', o.tax_amount,
        'totalAmount', o.total_amount,
        'customerNotes', o.customer_notes,
        'rejectionReason', o.rejection_reason,
        'version', o.version,
        'placedAt', o.placed_at,
        'acceptedAt', o.accepted_at,
        'preparingAt', o.preparing_at,
        'readyAt', o.ready_at,
        'servedAt', o.served_at,
        'closedAt', o.closed_at,
        'items', COALESCE(
          (
            SELECT jsonb_agg(
              jsonb_build_object(
                'id', oi.id,
                'menuItemId', oi.menu_item_id,
                'name', oi.item_name_snapshot,
                'dietaryType', oi.dietary_type_snapshot,
                'allergens', oi.allergens_snapshot,
                'variantLabel', oi.variant_label_snapshot,
                'modifiers', oi.modifiers_snapshot,
                'unitTotalPrice', oi.unit_total_price,
                'quantity', oi.quantity,
                'lineTotalAmount', oi.line_total_amount,
                'itemInstructions', oi.item_instructions
              )
              ORDER BY oi.created_at ASC
            )
            FROM public.order_items AS oi
            WHERE oi.order_id = o.id
          ),
          '[]'::jsonb
        )
      )
      ORDER BY o.placed_at ASC
    ),
    '[]'::jsonb
  )
  INTO v_orders
  FROM public.orders AS o
  JOIN public.restaurant_tables AS t
    ON t.restaurant_id = o.restaurant_id AND t.id = o.table_id
  WHERE o.restaurant_id = p_restaurant_id
    AND (
      p_status_filter IS NULL
      OR array_length(p_status_filter, 1) IS NULL
      OR o.status = ANY(p_status_filter)
    );

  RETURN jsonb_build_object('orders', v_orders);
END;
$$;

CREATE OR REPLACE FUNCTION public.transition_order_status(
  p_restaurant_id uuid,
  p_order_id uuid,
  p_expected_version integer,
  p_new_status text,
  p_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_actor_role text;
  v_clean_status text := lower(btrim(COALESCE(p_new_status, '')));
  v_clean_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_row public.orders%ROWTYPE;
  v_prev_status text;
  v_valid boolean := false;
  v_table_number text;
  v_table_display text;
BEGIN
  v_actor_role := public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager', 'kitchen', 'waiter'],
    false
  );

  IF v_clean_status NOT IN ('accepted', 'preparing', 'ready', 'served', 'rejected', 'cancelled') THEN
    RAISE EXCEPTION 'Invalid target order status.'
      USING ERRCODE = '22023', HINT = 'INVALID_ORDER_STATUS';
  END IF;

  IF v_clean_note IS NOT NULL AND char_length(v_clean_note) > 250 THEN
    RAISE EXCEPTION 'Status note cannot exceed 250 characters.'
      USING ERRCODE = '22023', HINT = 'INVALID_ORDER_NOTE';
  END IF;

  IF v_clean_status = 'rejected' AND v_clean_note IS NULL THEN
    RAISE EXCEPTION 'A reason is required when rejecting an order.'
      USING ERRCODE = '22023', HINT = 'REJECTION_REASON_REQUIRED';
  END IF;

  -- Role-specific transition authorization
  IF v_actor_role = 'kitchen' AND v_clean_status NOT IN ('accepted', 'preparing', 'ready', 'rejected') THEN
    RAISE EXCEPTION 'Kitchen staff cannot set order status to "%".', v_clean_status
      USING ERRCODE = '42501', HINT = 'INSUFFICIENT_ROLE';
  END IF;

  IF v_actor_role = 'waiter' AND v_clean_status <> 'served' THEN
    RAISE EXCEPTION 'Waiters can only mark ready orders as served.'
      USING ERRCODE = '42501', HINT = 'INSUFFICIENT_ROLE';
  END IF;

  SELECT *
  INTO v_row
  FROM public.orders AS o
  WHERE o.restaurant_id = p_restaurant_id
    AND o.id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found.'
      USING ERRCODE = 'P0002', HINT = 'ORDER_NOT_FOUND';
  END IF;

  IF v_row.version <> p_expected_version THEN
    RAISE EXCEPTION 'Order was updated by another staff member. Refreshing latest state.'
      USING ERRCODE = '40001', HINT = 'ORDER_VERSION_CONFLICT';
  END IF;

  v_prev_status := v_row.status;

  v_valid := CASE
    WHEN v_prev_status = 'placed'    AND v_clean_status IN ('accepted', 'rejected', 'cancelled') THEN true
    WHEN v_prev_status = 'accepted'  AND v_clean_status IN ('preparing', 'cancelled') THEN true
    WHEN v_prev_status = 'preparing' AND v_clean_status IN ('ready', 'cancelled') THEN true
    WHEN v_prev_status = 'ready'     AND v_clean_status = 'served' THEN true
    ELSE false
  END;

  IF NOT v_valid THEN
    RAISE EXCEPTION 'Cannot transition order from "%" to "%".', v_prev_status, v_clean_status
      USING ERRCODE = 'P0001', HINT = 'INVALID_ORDER_TRANSITION';
  END IF;

  UPDATE public.orders
  SET
    status = v_clean_status,
    rejection_reason = CASE WHEN v_clean_status = 'rejected' THEN v_clean_note ELSE rejection_reason END,
    accepted_at = CASE WHEN v_clean_status = 'accepted' THEN COALESCE(accepted_at, now()) ELSE accepted_at END,
    preparing_at = CASE WHEN v_clean_status = 'preparing' THEN COALESCE(preparing_at, now()) ELSE preparing_at END,
    ready_at = CASE WHEN v_clean_status = 'ready' THEN COALESCE(ready_at, now()) ELSE ready_at END,
    served_at = CASE WHEN v_clean_status = 'served' THEN COALESCE(served_at, now()) ELSE served_at END,
    closed_at = CASE WHEN v_clean_status IN ('served', 'rejected', 'cancelled') THEN COALESCE(closed_at, now()) ELSE closed_at END,
    version = version + 1
  WHERE id = v_row.id
  RETURNING * INTO v_row;

  INSERT INTO public.order_status_history (
    restaurant_id,
    order_id,
    previous_status,
    new_status,
    changed_by_user_id,
    changed_by_role,
    note
  )
  VALUES (
    p_restaurant_id,
    v_row.id,
    v_prev_status,
    v_clean_status,
    v_user_id,
    v_actor_role,
    v_clean_note
  );

  INSERT INTO public.restaurant_staff_audit_logs (
    restaurant_id,
    actor_user_id,
    action
  )
  VALUES (
    p_restaurant_id,
    v_user_id,
    'order_status_changed'
  );

  SELECT t.table_number, t.display_name
  INTO v_table_number, v_table_display
  FROM public.restaurant_tables AS t
  WHERE t.restaurant_id = v_row.restaurant_id
    AND t.id = v_row.table_id;

  RETURN jsonb_build_object(
    'order', jsonb_build_object(
      'id', v_row.id,
      'restaurantId', v_row.restaurant_id,
      'tableId', v_row.table_id,
      'tableNumber', v_table_number,
      'tableDisplayName', v_table_display,
      'sessionId', v_row.session_id,
      'orderNumber', v_row.order_number,
      'status', v_row.status,
      'currency', v_row.currency,
      'subtotalAmount', v_row.subtotal_amount,
      'taxRatePercent', v_row.tax_rate_percent,
      'taxAmount', v_row.tax_amount,
      'totalAmount', v_row.total_amount,
      'customerNotes', v_row.customer_notes,
      'rejectionReason', v_row.rejection_reason,
      'version', v_row.version,
      'placedAt', v_row.placed_at,
      'acceptedAt', v_row.accepted_at,
      'preparingAt', v_row.preparing_at,
      'readyAt', v_row.ready_at,
      'servedAt', v_row.served_at,
      'closedAt', v_row.closed_at
    )
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 14. Waiter & Service Request RPCs (2 functions — Owner, Manager, Waiter ONLY)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.list_restaurant_service_requests(
  p_restaurant_id uuid,
  p_include_closed boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_requests jsonb;
BEGIN
  PERFORM public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager', 'waiter'],
    false
  );

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', sr.id,
        'restaurantId', sr.restaurant_id,
        'tableId', sr.table_id,
        'tableNumber', t.table_number,
        'tableDisplayName', t.display_name,
        'sessionId', sr.session_id,
        'requestType', sr.request_type,
        'customMessage', sr.custom_message,
        'status', sr.status,
        'assignedToUserId', sr.assigned_to_user_id,
        'assignedToName', p.full_name,
        'acknowledgedAt', sr.acknowledged_at,
        'inProgressAt', sr.in_progress_at,
        'completedAt', sr.completed_at,
        'expiresAt', sr.expires_at,
        'version', sr.version,
        'createdAt', sr.created_at,
        'updatedAt', sr.updated_at
      )
      ORDER BY
        CASE sr.status
          WHEN 'pending' THEN 1
          WHEN 'acknowledged' THEN 2
          WHEN 'in_progress' THEN 3
          ELSE 4
        END,
        sr.created_at ASC
    ),
    '[]'::jsonb
  )
  INTO v_requests
  FROM public.service_requests AS sr
  JOIN public.restaurant_tables AS t
    ON t.restaurant_id = sr.restaurant_id AND t.id = sr.table_id
  LEFT JOIN public.profiles AS p
    ON p.id = sr.assigned_to_user_id
  WHERE sr.restaurant_id = p_restaurant_id
    AND (
      p_include_closed = true
      OR sr.status IN ('pending', 'acknowledged', 'in_progress')
    );

  RETURN jsonb_build_object('serviceRequests', v_requests);
END;
$$;

CREATE OR REPLACE FUNCTION public.update_service_request_status(
  p_restaurant_id uuid,
  p_request_id uuid,
  p_expected_version integer,
  p_new_status text,
  p_assign_to_user_id uuid DEFAULT NULL,
  p_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_actor_role text;
  v_clean_status text := lower(btrim(COALESCE(p_new_status, '')));
  v_clean_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_row public.service_requests%ROWTYPE;
  v_prev_status text;
  v_assignee uuid;
  v_assignee_name text;
  v_valid boolean := false;
  v_table_number text;
  v_table_display text;
BEGIN
  v_actor_role := public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager', 'waiter'],
    false
  );

  IF v_clean_status NOT IN ('acknowledged', 'in_progress', 'completed', 'cancelled') THEN
    RAISE EXCEPTION 'Invalid service request status.'
      USING ERRCODE = '22023', HINT = 'INVALID_SERVICE_REQUEST_STATUS';
  END IF;

  IF v_clean_note IS NOT NULL AND char_length(v_clean_note) > 250 THEN
    RAISE EXCEPTION 'Note cannot exceed 250 characters.'
      USING ERRCODE = '22023', HINT = 'INVALID_SERVICE_REQUEST_NOTE';
  END IF;

  SELECT *
  INTO v_row
  FROM public.service_requests AS sr
  WHERE sr.restaurant_id = p_restaurant_id
    AND sr.id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Service request not found.'
      USING ERRCODE = 'P0002', HINT = 'SERVICE_REQUEST_NOT_FOUND';
  END IF;

  IF v_row.version <> p_expected_version THEN
    RAISE EXCEPTION 'Service request was updated by another staff member.'
      USING ERRCODE = '40001', HINT = 'SERVICE_REQUEST_VERSION_CONFLICT';
  END IF;

  v_prev_status := v_row.status;

  v_valid := CASE
    WHEN v_prev_status = 'pending'      AND v_clean_status IN ('acknowledged', 'in_progress', 'cancelled') THEN true
    WHEN v_prev_status = 'acknowledged' AND v_clean_status IN ('in_progress', 'completed', 'cancelled') THEN true
    WHEN v_prev_status = 'in_progress'  AND v_clean_status IN ('completed', 'cancelled') THEN true
    ELSE false
  END;

  IF NOT v_valid THEN
    RAISE EXCEPTION 'Cannot transition service request from "%" to "%".', v_prev_status, v_clean_status
      USING ERRCODE = 'P0001', HINT = 'INVALID_SERVICE_REQUEST_TRANSITION';
  END IF;

  v_assignee := COALESCE(p_assign_to_user_id, v_row.assigned_to_user_id, v_user_id);

  IF p_assign_to_user_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.restaurant_members AS rm
      JOIN public.profiles AS p ON p.id = rm.user_id
      WHERE rm.restaurant_id = p_restaurant_id
        AND rm.user_id = p_assign_to_user_id
        AND rm.is_active = true
        AND p.is_active = true
        AND rm.role IN ('owner', 'manager', 'waiter')
    ) THEN
      RAISE EXCEPTION 'Assigned staff member must be an active waiter, manager, or owner of this restaurant.'
        USING ERRCODE = '22023', HINT = 'INVALID_ASSIGNEE';
    END IF;
  END IF;

  UPDATE public.service_requests
  SET
    status = v_clean_status,
    assigned_to_user_id = v_assignee,
    acknowledged_at = CASE WHEN v_clean_status = 'acknowledged' THEN COALESCE(acknowledged_at, now()) ELSE acknowledged_at END,
    in_progress_at = CASE WHEN v_clean_status = 'in_progress' THEN COALESCE(in_progress_at, now()) ELSE in_progress_at END,
    completed_at = CASE WHEN v_clean_status IN ('completed', 'cancelled') THEN COALESCE(completed_at, now()) ELSE completed_at END,
    version = version + 1
  WHERE id = v_row.id
  RETURNING * INTO v_row;

  INSERT INTO public.service_request_history (
    restaurant_id,
    service_request_id,
    previous_status,
    new_status,
    assigned_to_user_id,
    changed_by_user_id,
    changed_by_role,
    note
  )
  VALUES (
    p_restaurant_id,
    v_row.id,
    v_prev_status,
    v_clean_status,
    v_assignee,
    v_user_id,
    v_actor_role,
    v_clean_note
  );

  INSERT INTO public.restaurant_staff_audit_logs (
    restaurant_id,
    actor_user_id,
    action
  )
  VALUES (
    p_restaurant_id,
    v_user_id,
    'service_request_updated'
  );

  SELECT t.table_number, t.display_name
  INTO v_table_number, v_table_display
  FROM public.restaurant_tables AS t
  WHERE t.restaurant_id = v_row.restaurant_id
    AND t.id = v_row.table_id;

  SELECT p.full_name
  INTO v_assignee_name
  FROM public.profiles AS p
  WHERE p.id = v_row.assigned_to_user_id;

  RETURN jsonb_build_object(
    'serviceRequest', jsonb_build_object(
      'id', v_row.id,
      'restaurantId', v_row.restaurant_id,
      'tableId', v_row.table_id,
      'tableNumber', v_table_number,
      'tableDisplayName', v_table_display,
      'sessionId', v_row.session_id,
      'requestType', v_row.request_type,
      'customMessage', v_row.custom_message,
      'status', v_row.status,
      'assignedToUserId', v_row.assigned_to_user_id,
      'assignedToName', v_assignee_name,
      'acknowledgedAt', v_row.acknowledged_at,
      'inProgressAt', v_row.in_progress_at,
      'completedAt', v_row.completed_at,
      'expiresAt', v_row.expires_at,
      'version', v_row.version,
      'createdAt', v_row.created_at,
      'updatedAt', v_row.updated_at
    )
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 15. Explicit Function Ownership & Principle-of-Least-Privilege EXECUTE Grants
-- ----------------------------------------------------------------------------
ALTER FUNCTION public.internal_generate_opaque_token() OWNER TO postgres;
ALTER FUNCTION public.internal_hash_opaque_token(text) OWNER TO postgres;
ALTER FUNCTION public.internal_assert_restaurant_staff_actor(uuid, text[], boolean) OWNER TO postgres;
ALTER FUNCTION public.list_restaurant_tables(uuid) OWNER TO postgres;
ALTER FUNCTION public.create_restaurant_table(uuid, text, text, integer) OWNER TO postgres;
ALTER FUNCTION public.update_restaurant_table(uuid, uuid, integer, text, text, integer) OWNER TO postgres;
ALTER FUNCTION public.set_restaurant_table_active(uuid, uuid, integer, boolean) OWNER TO postgres;
ALTER FUNCTION public.regenerate_table_qr_token(uuid, uuid, integer) OWNER TO postgres;
ALTER FUNCTION public.guest_validate_session(text) OWNER TO postgres;
ALTER FUNCTION public.guest_get_session_menu(text) OWNER TO postgres;
ALTER FUNCTION public.guest_resolve_qr_and_open_session(text) OWNER TO postgres;
ALTER FUNCTION public.guest_place_order(text, uuid, jsonb, text) OWNER TO postgres;
ALTER FUNCTION public.guest_list_session_orders(text) OWNER TO postgres;
ALTER FUNCTION public.guest_create_service_request(text, text, text) OWNER TO postgres;
ALTER FUNCTION public.guest_list_session_service_requests(text) OWNER TO postgres;
ALTER FUNCTION public.list_restaurant_orders(uuid, text[]) OWNER TO postgres;
ALTER FUNCTION public.transition_order_status(uuid, uuid, integer, text, text) OWNER TO postgres;
ALTER FUNCTION public.list_restaurant_service_requests(uuid, boolean) OWNER TO postgres;
ALTER FUNCTION public.update_service_request_status(uuid, uuid, integer, text, uuid, text) OWNER TO postgres;

-- Revoke ALL from PUBLIC, anon, authenticated, service_role on all 19 functions first
REVOKE ALL ON FUNCTION
  public.internal_generate_opaque_token(),
  public.internal_hash_opaque_token(text),
  public.internal_assert_restaurant_staff_actor(uuid, text[], boolean),
  public.list_restaurant_tables(uuid),
  public.create_restaurant_table(uuid, text, text, integer),
  public.update_restaurant_table(uuid, uuid, integer, text, text, integer),
  public.set_restaurant_table_active(uuid, uuid, integer, boolean),
  public.regenerate_table_qr_token(uuid, uuid, integer),
  public.guest_validate_session(text),
  public.guest_get_session_menu(text),
  public.guest_resolve_qr_and_open_session(text),
  public.guest_place_order(text, uuid, jsonb, text),
  public.guest_list_session_orders(text),
  public.guest_create_service_request(text, text, text),
  public.guest_list_session_service_requests(text),
  public.list_restaurant_orders(uuid, text[]),
  public.transition_order_status(uuid, uuid, integer, text, text),
  public.list_restaurant_service_requests(uuid, boolean),
  public.update_service_request_status(uuid, uuid, integer, text, uuid, text)
FROM PUBLIC, anon, authenticated, service_role;

-- Authenticated Staff RPCs (9 functions): authenticated + service_role
GRANT EXECUTE ON FUNCTION
  public.list_restaurant_tables(uuid),
  public.create_restaurant_table(uuid, text, text, integer),
  public.update_restaurant_table(uuid, uuid, integer, text, text, integer),
  public.set_restaurant_table_active(uuid, uuid, integer, boolean),
  public.regenerate_table_qr_token(uuid, uuid, integer),
  public.list_restaurant_orders(uuid, text[]),
  public.transition_order_status(uuid, uuid, integer, text, text),
  public.list_restaurant_service_requests(uuid, boolean),
  public.update_service_request_status(uuid, uuid, integer, text, uuid, text)
TO authenticated, service_role;

-- Guest Gateway RPCs (7 functions): service_role ONLY (invoked strictly by Express)
GRANT EXECUTE ON FUNCTION
  public.guest_validate_session(text),
  public.guest_get_session_menu(text),
  public.guest_resolve_qr_and_open_session(text),
  public.guest_place_order(text, uuid, jsonb, text),
  public.guest_list_session_orders(text),
  public.guest_create_service_request(text, text, text),
  public.guest_list_session_service_requests(text)
TO service_role;

-- ----------------------------------------------------------------------------
-- 16. Pre-Commit In-Migration Verification Block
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
      'Migration 006 pre-commit verification failed: % public function(s) violate ownership, search_path, or PUBLIC/anon ACL policy.',
      v_bad_count
      USING ERRCODE = '42501';
  END IF;
END;
$$;
