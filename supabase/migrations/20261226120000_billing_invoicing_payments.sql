-- ============================================================================
-- SmartServe — Migration 008: Phase 8 Billing, Invoicing & Payment Management
-- ============================================================================
-- Execution model:
--   ONE-TIME forward migration tracked by Supabase CLI migration history.
--   Explicit BEGIN/COMMIT statements are omitted so Supabase CLI wraps the
--   entire migration in a single transaction cleanly.
--
-- Prerequisites:
--   - Migrations 001 through 007 applied.
--   - Must execute as role "postgres" with BYPASSRLS or SUPERUSER capability.
--
-- Scope:
--   1. Five tenant-scoped financial tables (all NUMERIC(12,2), ENABLE + FORCE
--      RLS, composite tenant FKs, zero anon privileges, zero direct writes):
--      - public.bills
--      - public.bill_items (immutable snapshots linked to order_items)
--      - public.payments (cash, card_manual, online; idempotent)
--      - public.payment_events (immutable append-only audit history)
--      - public.refunds (owner/manager only, refundable-balance guarded)
--   2. Extends public.restaurant_staff_audit_logs.action CHECK constraint.
--   3. Ten hardened SECURITY DEFINER RPCs (postgres-owned, SET search_path = '',
--      zero PUBLIC/anon EXECUTE):
--      - Staff (8): list_unbilled_sessions, generate_session_bill,
--        list_restaurant_bills, get_restaurant_bill_detail,
--        cancel_restaurant_bill, record_manual_payment,
--        initiate_online_payment, create_bill_refund
--      - Service-role gateway (2): process_payment_webhook_event,
--        guest_get_session_bills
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
      'Migration 008 must execute as role "postgres" (current_user is "%"). Aborting safely.',
      current_user
      USING ERRCODE = '42501';
  END IF;

  SELECT (r.rolsuper OR r.rolbypassrls)
  INTO v_can_bypass_rls
  FROM pg_catalog.pg_roles AS r
  WHERE r.rolname = 'postgres';

  IF COALESCE(v_can_bypass_rls, false) = false THEN
    RAISE EXCEPTION
      'Role "postgres" lacks BYPASSRLS/SUPERUSER capability required by Migration 008. Aborting safely.'
      USING ERRCODE = '42501';
  END IF;

  IF to_regclass('public.orders') IS NULL
     OR to_regclass('public.order_items') IS NULL
     OR to_regclass('public.dining_sessions') IS NULL
     OR to_regprocedure('public.internal_assert_restaurant_staff_actor(uuid, text[], boolean)') IS NULL
     OR to_regprocedure('public.guest_validate_session(text)') IS NULL
     OR to_regprocedure('public.get_currency_decimal_scale(text)') IS NULL THEN
    RAISE EXCEPTION
      'Migrations 001 through 007 are required before applying Migration 008.'
      USING ERRCODE = '42P01';
  END IF;
END;
$$;

-- ----------------------------------------------------------------------------
-- 1. Bills Table
-- ----------------------------------------------------------------------------
CREATE TABLE public.bills (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  table_id uuid NOT NULL,
  session_id uuid NOT NULL,
  bill_number text NOT NULL,
  idempotency_key uuid NOT NULL,
  currency text NOT NULL,
  subtotal_amount numeric(12, 2) NOT NULL,
  discount_amount numeric(12, 2) NOT NULL DEFAULT 0,
  discount_reason text,
  tax_rate_percent numeric(5, 2) NOT NULL DEFAULT 0,
  tax_amount numeric(12, 2) NOT NULL DEFAULT 0,
  service_charge_percent numeric(5, 2) NOT NULL DEFAULT 0,
  service_charge_amount numeric(12, 2) NOT NULL DEFAULT 0,
  rounding_adjustment numeric(12, 2) NOT NULL DEFAULT 0,
  total_amount numeric(12, 2) NOT NULL,
  paid_amount numeric(12, 2) NOT NULL DEFAULT 0,
  refunded_amount numeric(12, 2) NOT NULL DEFAULT 0,
  balance_due numeric(12, 2) NOT NULL,
  status text NOT NULL DEFAULT 'issued',
  issued_at timestamptz,
  paid_at timestamptz,
  cancelled_at timestamptz,
  cancellation_reason text,
  created_by_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_bills_restaurant_table_session
    FOREIGN KEY (restaurant_id, table_id, session_id)
    REFERENCES public.dining_sessions(restaurant_id, table_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT uq_bills_restaurant_id UNIQUE (restaurant_id, id),
  CONSTRAINT uq_bills_restaurant_bill_number UNIQUE (restaurant_id, bill_number),
  CONSTRAINT uq_bills_restaurant_idempotency UNIQUE (restaurant_id, idempotency_key),
  CONSTRAINT chk_bills_currency CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT chk_bills_subtotal CHECK (subtotal_amount >= 0),
  CONSTRAINT chk_bills_discount CHECK (discount_amount >= 0 AND discount_amount <= subtotal_amount),
  CONSTRAINT chk_bills_tax_rate CHECK (tax_rate_percent BETWEEN 0 AND 100),
  CONSTRAINT chk_bills_tax_amount CHECK (tax_amount >= 0),
  CONSTRAINT chk_bills_sc_percent CHECK (service_charge_percent BETWEEN 0 AND 25),
  CONSTRAINT chk_bills_sc_amount CHECK (service_charge_amount >= 0),
  CONSTRAINT chk_bills_total CHECK (total_amount >= 0),
  CONSTRAINT chk_bills_paid CHECK (paid_amount >= 0),
  CONSTRAINT chk_bills_refunded CHECK (refunded_amount >= 0 AND refunded_amount <= paid_amount),
  CONSTRAINT chk_bills_balance CHECK (balance_due >= 0),
  CONSTRAINT chk_bills_status CHECK (
    status IN ('draft', 'issued', 'partially_paid', 'paid', 'cancelled', 'refunded')
  ),
  CONSTRAINT chk_bills_version CHECK (version >= 1)
);

CREATE INDEX idx_bills_restaurant_status_created
  ON public.bills (restaurant_id, status, created_at DESC);

CREATE INDEX idx_bills_session
  ON public.bills (restaurant_id, session_id, created_at DESC);

CREATE TRIGGER trg_10_bills_set_updated_at
  BEFORE UPDATE ON public.bills
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 2. Bill Line Items (Immutable Snapshots Preventing Double-Billing)
-- ----------------------------------------------------------------------------
CREATE TABLE public.bill_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  bill_id uuid NOT NULL,
  order_id uuid NOT NULL,
  order_item_id uuid NOT NULL,
  item_name_snapshot text NOT NULL,
  variant_label_snapshot text,
  modifiers_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
  quantity integer NOT NULL,
  unit_price numeric(12, 2) NOT NULL,
  line_total numeric(12, 2) NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_bill_items_restaurant_bill
    FOREIGN KEY (restaurant_id, bill_id)
    REFERENCES public.bills(restaurant_id, id)
    ON DELETE CASCADE,
  CONSTRAINT fk_bill_items_restaurant_order
    FOREIGN KEY (restaurant_id, order_id)
    REFERENCES public.orders(restaurant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT chk_bill_items_qty CHECK (quantity BETWEEN 1 AND 50),
  CONSTRAINT chk_bill_items_unit_price CHECK (unit_price >= 0),
  CONSTRAINT chk_bill_items_line_total CHECK (line_total >= 0),
  CONSTRAINT chk_bill_items_modifiers CHECK (jsonb_typeof(modifiers_snapshot) = 'array')
);

-- Guarantees an order item can never belong to two active (non-cancelled) bills
CREATE UNIQUE INDEX uq_bill_items_active_order_item
  ON public.bill_items (restaurant_id, order_item_id)
  WHERE is_active = true;

CREATE INDEX idx_bill_items_bill
  ON public.bill_items (restaurant_id, bill_id, created_at ASC);

-- ----------------------------------------------------------------------------
-- 3. Payments Table
-- ----------------------------------------------------------------------------
CREATE TABLE public.payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  bill_id uuid NOT NULL,
  payment_method text NOT NULL,
  payment_provider text NOT NULL DEFAULT 'manual',
  provider_reference text,
  idempotency_key uuid NOT NULL,
  amount numeric(12, 2) NOT NULL,
  currency text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  verified_at timestamptz,
  recorded_by_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  notes text,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_payments_restaurant_bill
    FOREIGN KEY (restaurant_id, bill_id)
    REFERENCES public.bills(restaurant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT uq_payments_restaurant_id UNIQUE (restaurant_id, id),
  CONSTRAINT uq_payments_bill_idempotency UNIQUE (restaurant_id, bill_id, idempotency_key),
  CONSTRAINT chk_payments_method CHECK (payment_method IN ('cash', 'card_manual', 'online')),
  CONSTRAINT chk_payments_provider CHECK (char_length(btrim(payment_provider)) BETWEEN 1 AND 40),
  CONSTRAINT chk_payments_amount CHECK (amount > 0),
  CONSTRAINT chk_payments_currency CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT chk_payments_status CHECK (
    status IN ('pending', 'successful', 'failed', 'cancelled', 'refunded')
  ),
  CONSTRAINT chk_payments_notes_len CHECK (
    notes IS NULL OR char_length(btrim(notes)) BETWEEN 1 AND 250
  ),
  CONSTRAINT chk_payments_version CHECK (version >= 1)
);

CREATE UNIQUE INDEX uq_payments_provider_ref
  ON public.payments (payment_provider, provider_reference)
  WHERE provider_reference IS NOT NULL AND payment_method = 'online';

CREATE INDEX idx_payments_bill
  ON public.payments (restaurant_id, bill_id, created_at DESC);

CREATE TRIGGER trg_10_payments_set_updated_at
  BEFORE UPDATE ON public.payments
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 4. Payment Events (Immutable Append-Only Audit History)
-- ----------------------------------------------------------------------------
CREATE TABLE public.payment_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  bill_id uuid NOT NULL,
  payment_id uuid,
  event_type text NOT NULL,
  provider_event_id text,
  actor_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  actor_role text NOT NULL,
  amount numeric(12, 2),
  status text NOT NULL,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_payment_events_restaurant_bill
    FOREIGN KEY (restaurant_id, bill_id)
    REFERENCES public.bills(restaurant_id, id)
    ON DELETE CASCADE,
  CONSTRAINT fk_payment_events_restaurant_payment
    FOREIGN KEY (restaurant_id, payment_id)
    REFERENCES public.payments(restaurant_id, id)
    ON DELETE SET NULL (payment_id),
  CONSTRAINT chk_payment_events_type CHECK (
    event_type IN (
      'bill_generated',
      'bill_cancelled',
      'payment_initiated',
      'manual_payment_recorded',
      'payment_verified',
      'payment_failed',
      'payment_cancelled',
      'refund_requested',
      'refund_confirmed'
    )
  ),
  CONSTRAINT chk_payment_events_role CHECK (
    actor_role IN ('owner', 'manager', 'waiter', 'webhook', 'system')
  )
);

CREATE UNIQUE INDEX uq_payment_events_provider_event
  ON public.payment_events (provider_event_id)
  WHERE provider_event_id IS NOT NULL;

CREATE INDEX idx_payment_events_bill
  ON public.payment_events (restaurant_id, bill_id, created_at ASC);

-- ----------------------------------------------------------------------------
-- 5. Refunds Table
-- ----------------------------------------------------------------------------
CREATE TABLE public.refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  bill_id uuid NOT NULL,
  payment_id uuid NOT NULL,
  idempotency_key uuid NOT NULL,
  amount numeric(12, 2) NOT NULL,
  currency text NOT NULL,
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'requested',
  initiated_by_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  confirmed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_refunds_restaurant_bill
    FOREIGN KEY (restaurant_id, bill_id)
    REFERENCES public.bills(restaurant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT fk_refunds_restaurant_payment
    FOREIGN KEY (restaurant_id, payment_id)
    REFERENCES public.payments(restaurant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT uq_refunds_payment_idempotency UNIQUE (restaurant_id, payment_id, idempotency_key),
  CONSTRAINT chk_refunds_amount CHECK (amount > 0),
  CONSTRAINT chk_refunds_currency CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT chk_refunds_reason_len CHECK (char_length(btrim(reason)) BETWEEN 2 AND 250),
  CONSTRAINT chk_refunds_status CHECK (status IN ('requested', 'confirmed', 'failed'))
);

CREATE INDEX idx_refunds_bill
  ON public.refunds (restaurant_id, bill_id, created_at DESC);

CREATE TRIGGER trg_10_refunds_set_updated_at
  BEFORE UPDATE ON public.refunds
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 6. Extend restaurant_staff_audit_logs.action CHECK Constraint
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
      'refund_created'
    )
  );

-- ----------------------------------------------------------------------------
-- 7. Enable & Force RLS + Strict Privileges (Kitchen Denied Even on SELECT)
-- ----------------------------------------------------------------------------
ALTER TABLE public.bills ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bills FORCE ROW LEVEL SECURITY;
ALTER TABLE public.bill_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bill_items FORCE ROW LEVEL SECURITY;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments FORCE ROW LEVEL SECURITY;
ALTER TABLE public.payment_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_events FORCE ROW LEVEL SECURITY;
ALTER TABLE public.refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.refunds FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.bills,
  public.bill_items,
  public.payments,
  public.payment_events,
  public.refunds
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE
  public.bills,
  public.bill_items,
  public.payments,
  public.payment_events,
  public.refunds
TO authenticated;

CREATE POLICY bills_select_floor_staff
  ON public.bills FOR SELECT TO authenticated
  USING (public.has_restaurant_role(restaurant_id, ARRAY['owner', 'manager', 'waiter']));

CREATE POLICY bill_items_select_floor_staff
  ON public.bill_items FOR SELECT TO authenticated
  USING (public.has_restaurant_role(restaurant_id, ARRAY['owner', 'manager', 'waiter']));

CREATE POLICY payments_select_floor_staff
  ON public.payments FOR SELECT TO authenticated
  USING (public.has_restaurant_role(restaurant_id, ARRAY['owner', 'manager', 'waiter']));

CREATE POLICY payment_events_select_admin
  ON public.payment_events FOR SELECT TO authenticated
  USING (public.has_restaurant_role(restaurant_id, ARRAY['owner', 'manager']));

CREATE POLICY refunds_select_admin
  ON public.refunds FOR SELECT TO authenticated
  USING (public.has_restaurant_role(restaurant_id, ARRAY['owner', 'manager']));

-- ----------------------------------------------------------------------------
-- 8. Staff Billing & Payment RPCs (8 functions)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.list_unbilled_sessions(p_restaurant_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_sessions jsonb;
BEGIN
  PERFORM public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager', 'waiter'],
    false
  );

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'sessionId', sub.session_id,
        'tableId', sub.table_id,
        'tableNumber', sub.table_number,
        'tableDisplayName', sub.display_name,
        'sessionStatus', sub.session_status,
        'startedAt', sub.started_at,
        'unbilledOrderCount', sub.unbilled_order_cnt,
        'unbilledItemCount', sub.unbilled_item_cnt,
        'estimatedSubtotal', sub.unbilled_subtotal,
        'currency', sub.currency
      )
      ORDER BY sub.started_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_sessions
  FROM (
    SELECT
      ds.id AS session_id,
      ds.table_id,
      rt.table_number,
      rt.display_name,
      ds.status AS session_status,
      ds.started_at,
      r.currency,
      count(DISTINCT o.id)::integer AS unbilled_order_cnt,
      sum(oi.quantity)::integer AS unbilled_item_cnt,
      sum(oi.line_total_amount) AS unbilled_subtotal
    FROM public.dining_sessions AS ds
    JOIN public.restaurant_tables AS rt
      ON rt.restaurant_id = ds.restaurant_id AND rt.id = ds.table_id
    JOIN public.restaurants AS r
      ON r.id = ds.restaurant_id
    JOIN public.orders AS o
      ON o.restaurant_id = ds.restaurant_id
     AND o.session_id = ds.id
     AND o.status NOT IN ('cancelled', 'rejected')
    JOIN public.order_items AS oi
      ON oi.restaurant_id = o.restaurant_id AND oi.order_id = o.id
    LEFT JOIN public.bill_items AS bi
      ON bi.restaurant_id = oi.restaurant_id
     AND bi.order_item_id = oi.id
     AND bi.is_active = true
    WHERE ds.restaurant_id = p_restaurant_id
      AND bi.id IS NULL
    GROUP BY ds.id, ds.table_id, rt.table_number, rt.display_name, ds.status, ds.started_at, r.currency
  ) AS sub;

  RETURN jsonb_build_object('sessions', v_sessions);
END;
$$;

CREATE OR REPLACE FUNCTION public.generate_session_bill(
  p_restaurant_id uuid,
  p_session_id uuid,
  p_idempotency_key uuid,
  p_discount_amount numeric DEFAULT 0,
  p_discount_reason text DEFAULT NULL,
  p_service_charge_percent numeric DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_actor_role text;
  v_rest record;
  v_scale integer;
  v_sess record;
  v_existing_bill_id uuid;
  v_subtotal numeric(12, 2) := 0;
  v_discount numeric(12, 2) := COALESCE(p_discount_amount, 0);
  v_clean_disc_reason text := NULLIF(btrim(COALESCE(p_discount_reason, '')), '');
  v_sc_pct numeric(5, 2) := COALESCE(p_service_charge_percent, 0);
  v_taxable numeric(12, 2);
  v_tax_amount numeric(12, 2);
  v_sc_amount numeric(12, 2);
  v_total numeric(12, 2);
  v_bill_id uuid;
  v_bill_number text;
  v_inserted_items integer := 0;
BEGIN
  v_actor_role := public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager', 'waiter'],
    false
  );

  IF p_session_id IS NULL OR p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'Session ID and idempotency key are required.'
      USING ERRCODE = '22023', HINT = 'INVALID_BILL_INPUT';
  END IF;

  IF v_discount < 0 THEN
    RAISE EXCEPTION 'Discount amount cannot be negative.'
      USING ERRCODE = '22023', HINT = 'INVALID_DISCOUNT';
  END IF;

  IF v_discount > 0 AND v_actor_role NOT IN ('owner', 'manager') THEN
    RAISE EXCEPTION 'Only owners and managers can apply bill discounts.'
      USING ERRCODE = '42501', HINT = 'INSUFFICIENT_ROLE';
  END IF;

  IF v_sc_pct < 0 OR v_sc_pct > 25 THEN
    RAISE EXCEPTION 'Service charge percentage must be between 0 and 25.'
      USING ERRCODE = '22023', HINT = 'INVALID_SERVICE_CHARGE';
  END IF;

  SELECT r.id, r.currency, r.tax_rate_percent
  INTO v_rest
  FROM public.restaurants AS r
  WHERE r.id = p_restaurant_id;

  v_scale := public.get_currency_decimal_scale(v_rest.currency);
  v_discount := round(v_discount, v_scale);

  -- Lock dining session to prevent duplicate concurrent bill generation
  SELECT ds.id, ds.table_id
  INTO v_sess
  FROM public.dining_sessions AS ds
  WHERE ds.restaurant_id = p_restaurant_id
    AND ds.id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Dining session not found in this restaurant.'
      USING ERRCODE = 'P0002', HINT = 'SESSION_NOT_FOUND';
  END IF;

  -- Idempotent replay check
  SELECT b.id
  INTO v_existing_bill_id
  FROM public.bills AS b
  WHERE b.restaurant_id = p_restaurant_id
    AND b.idempotency_key = p_idempotency_key;

  IF v_existing_bill_id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'bill', (public.get_restaurant_bill_detail(p_restaurant_id, v_existing_bill_id))->'bill',
      'replayed', true
    );
  END IF;

  -- Compute subtotal of all unbilled, non-cancelled, non-rejected order items in this session
  SELECT COALESCE(sum(oi.line_total_amount), 0)
  INTO v_subtotal
  FROM public.orders AS o
  JOIN public.order_items AS oi
    ON oi.restaurant_id = o.restaurant_id AND oi.order_id = o.id
  LEFT JOIN public.bill_items AS bi
    ON bi.restaurant_id = oi.restaurant_id
   AND bi.order_item_id = oi.id
   AND bi.is_active = true
  WHERE o.restaurant_id = p_restaurant_id
    AND o.session_id = p_session_id
    AND o.status NOT IN ('cancelled', 'rejected')
    AND bi.id IS NULL;

  IF v_subtotal <= 0 THEN
    RAISE EXCEPTION 'No unbilled eligible orders remain for this dining session.'
      USING ERRCODE = 'P0001', HINT = 'NO_UNBILLED_ORDERS';
  END IF;

  IF v_discount > v_subtotal THEN
    RAISE EXCEPTION 'Discount amount cannot exceed bill subtotal.'
      USING ERRCODE = '22023', HINT = 'DISCOUNT_EXCEEDS_SUBTOTAL';
  END IF;

  v_taxable := round(v_subtotal - v_discount, v_scale);
  v_tax_amount := round(v_taxable * (v_rest.tax_rate_percent / 100.0), v_scale);
  v_sc_amount := round(v_taxable * (v_sc_pct / 100.0), v_scale);
  v_total := round(v_taxable + v_tax_amount + v_sc_amount, v_scale);
  v_bill_number := 'INV-' || upper(substr(encode(extensions.gen_random_bytes(4), 'hex'), 1, 8));

  INSERT INTO public.bills (
    restaurant_id,
    table_id,
    session_id,
    bill_number,
    idempotency_key,
    currency,
    subtotal_amount,
    discount_amount,
    discount_reason,
    tax_rate_percent,
    tax_amount,
    service_charge_percent,
    service_charge_amount,
    rounding_adjustment,
    total_amount,
    paid_amount,
    refunded_amount,
    balance_due,
    status,
    issued_at,
    created_by_user_id
  )
  VALUES (
    p_restaurant_id,
    v_sess.table_id,
    p_session_id,
    v_bill_number,
    p_idempotency_key,
    v_rest.currency,
    v_subtotal,
    v_discount,
    v_clean_disc_reason,
    v_rest.tax_rate_percent,
    v_tax_amount,
    v_sc_pct,
    v_sc_amount,
    0,
    v_total,
    0,
    0,
    v_total,
    CASE WHEN v_total = 0 THEN 'paid' ELSE 'issued' END,
    now(),
    v_user_id
  )
  RETURNING id INTO v_bill_id;

  INSERT INTO public.bill_items (
    restaurant_id,
    bill_id,
    order_id,
    order_item_id,
    item_name_snapshot,
    variant_label_snapshot,
    modifiers_snapshot,
    quantity,
    unit_price,
    line_total,
    is_active
  )
  SELECT
    p_restaurant_id,
    v_bill_id,
    o.id,
    oi.id,
    oi.item_name_snapshot,
    oi.variant_label_snapshot,
    oi.modifiers_snapshot,
    oi.quantity,
    oi.unit_total_price,
    oi.line_total_amount,
    true
  FROM public.orders AS o
  JOIN public.order_items AS oi
    ON oi.restaurant_id = o.restaurant_id AND oi.order_id = o.id
  LEFT JOIN public.bill_items AS bi
    ON bi.restaurant_id = oi.restaurant_id
   AND bi.order_item_id = oi.id
   AND bi.is_active = true
  WHERE o.restaurant_id = p_restaurant_id
    AND o.session_id = p_session_id
    AND o.status NOT IN ('cancelled', 'rejected')
    AND bi.id IS NULL;

  GET DIAGNOSTICS v_inserted_items = ROW_COUNT;
  IF v_inserted_items = 0 THEN
    RAISE EXCEPTION 'No unbilled eligible orders remain for this dining session.'
      USING ERRCODE = 'P0001', HINT = 'NO_UNBILLED_ORDERS';
  END IF;

  INSERT INTO public.payment_events (
    restaurant_id,
    bill_id,
    event_type,
    actor_user_id,
    actor_role,
    amount,
    status,
    note
  )
  VALUES (
    p_restaurant_id,
    v_bill_id,
    'bill_generated',
    v_user_id,
    v_actor_role,
    v_total,
    CASE WHEN v_total = 0 THEN 'paid' ELSE 'issued' END,
    'Bill issued for dining session'
  );

  INSERT INTO public.restaurant_staff_audit_logs (restaurant_id, actor_user_id, action)
  VALUES (p_restaurant_id, v_user_id, 'bill_generated');

  RETURN jsonb_build_object(
    'bill', (public.get_restaurant_bill_detail(p_restaurant_id, v_bill_id))->'bill',
    'replayed', false
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.list_restaurant_bills(
  p_restaurant_id uuid,
  p_status text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_clean_status text := NULLIF(lower(btrim(COALESCE(p_status, ''))), '');
  v_bills jsonb;
BEGIN
  PERFORM public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager', 'waiter'],
    false
  );

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', b.id,
        'restaurantId', b.restaurant_id,
        'tableId', b.table_id,
        'tableNumber', rt.table_number,
        'tableDisplayName', rt.display_name,
        'sessionId', b.session_id,
        'billNumber', b.bill_number,
        'currency', b.currency,
        'subtotalAmount', b.subtotal_amount,
        'discountAmount', b.discount_amount,
        'taxAmount', b.tax_amount,
        'serviceChargeAmount', b.service_charge_amount,
        'totalAmount', b.total_amount,
        'paidAmount', b.paid_amount,
        'refundedAmount', b.refunded_amount,
        'balanceDue', b.balance_due,
        'status', b.status,
        'version', b.version,
        'issuedAt', b.issued_at,
        'paidAt', b.paid_at,
        'createdAt', b.created_at
      )
      ORDER BY b.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_bills
  FROM public.bills AS b
  JOIN public.restaurant_tables AS rt
    ON rt.restaurant_id = b.restaurant_id AND rt.id = b.table_id
  WHERE b.restaurant_id = p_restaurant_id
    AND (v_clean_status IS NULL OR b.status = v_clean_status);

  RETURN jsonb_build_object('bills', v_bills);
END;
$$;

CREATE OR REPLACE FUNCTION public.get_restaurant_bill_detail(
  p_restaurant_id uuid,
  p_bill_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_role text;
  v_bill jsonb;
BEGIN
  v_actor_role := public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager', 'waiter'],
    false
  );

  SELECT jsonb_build_object(
    'id', b.id,
    'restaurantId', b.restaurant_id,
    'tableId', b.table_id,
    'tableNumber', rt.table_number,
    'tableDisplayName', rt.display_name,
    'sessionId', b.session_id,
    'billNumber', b.bill_number,
    'currency', b.currency,
    'subtotalAmount', b.subtotal_amount,
    'discountAmount', b.discount_amount,
    'discountReason', b.discount_reason,
    'taxRatePercent', b.tax_rate_percent,
    'taxAmount', b.tax_amount,
    'serviceChargePercent', b.service_charge_percent,
    'serviceChargeAmount', b.service_charge_amount,
    'roundingAdjustment', b.rounding_adjustment,
    'totalAmount', b.total_amount,
    'paidAmount', b.paid_amount,
    'refundedAmount', b.refunded_amount,
    'balanceDue', b.balance_due,
    'status', b.status,
    'version', b.version,
    'issuedAt', b.issued_at,
    'paidAt', b.paid_at,
    'cancelledAt', b.cancelled_at,
    'cancellationReason', b.cancellation_reason,
    'createdAt', b.created_at,
    'restaurant', jsonb_build_object(
      'name', r.name,
      'contactEmail', r.contact_email,
      'contactPhone', r.contact_phone,
      'addressLine1', r.address_line1,
      'addressCity', r.address_city,
      'addressState', r.address_state,
      'addressCountry', r.address_country
    ),
    'items', COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'id', bi.id,
            'orderId', bi.order_id,
            'name', bi.item_name_snapshot,
            'variantLabel', bi.variant_label_snapshot,
            'modifiers', bi.modifiers_snapshot,
            'quantity', bi.quantity,
            'unitPrice', bi.unit_price,
            'lineTotal', bi.line_total
          )
          ORDER BY bi.created_at ASC
        )
        FROM public.bill_items AS bi
        WHERE bi.restaurant_id = b.restaurant_id AND bi.bill_id = b.id
      ),
      '[]'::jsonb
    ),
    'payments', COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'id', p.id,
            'paymentMethod', p.payment_method,
            'paymentProvider', p.payment_provider,
            'providerReference', p.provider_reference,
            'amount', p.amount,
            'currency', p.currency,
            'status', p.status,
            'verifiedAt', p.verified_at,
            'notes', p.notes,
            'createdAt', p.created_at
          )
          ORDER BY p.created_at DESC
        )
        FROM public.payments AS p
        WHERE p.restaurant_id = b.restaurant_id AND p.bill_id = b.id
      ),
      '[]'::jsonb
    ),
    'refunds', CASE
      WHEN v_actor_role IN ('owner', 'manager') THEN COALESCE(
        (
          SELECT jsonb_agg(
            jsonb_build_object(
              'id', rf.id,
              'paymentId', rf.payment_id,
              'amount', rf.amount,
              'currency', rf.currency,
              'reason', rf.reason,
              'status', rf.status,
              'confirmedAt', rf.confirmed_at,
              'createdAt', rf.created_at
            )
            ORDER BY rf.created_at DESC
          )
          FROM public.refunds AS rf
          WHERE rf.restaurant_id = b.restaurant_id AND rf.bill_id = b.id
        ),
        '[]'::jsonb
      )
      ELSE '[]'::jsonb
    END
  )
  INTO v_bill
  FROM public.bills AS b
  JOIN public.restaurant_tables AS rt
    ON rt.restaurant_id = b.restaurant_id AND rt.id = b.table_id
  JOIN public.restaurants AS r
    ON r.id = b.restaurant_id
  WHERE b.restaurant_id = p_restaurant_id
    AND b.id = p_bill_id;

  IF v_bill IS NULL THEN
    RAISE EXCEPTION 'Bill not found.'
      USING ERRCODE = 'P0002', HINT = 'BILL_NOT_FOUND';
  END IF;

  RETURN jsonb_build_object('bill', v_bill);
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_restaurant_bill(
  p_restaurant_id uuid,
  p_bill_id uuid,
  p_expected_version integer,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_actor_role text;
  v_row public.bills%ROWTYPE;
  v_clean_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
BEGIN
  v_actor_role := public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager'],
    false
  );

  SELECT *
  INTO v_row
  FROM public.bills AS b
  WHERE b.restaurant_id = p_restaurant_id
    AND b.id = p_bill_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Bill not found.'
      USING ERRCODE = 'P0002', HINT = 'BILL_NOT_FOUND';
  END IF;

  IF v_row.version <> p_expected_version THEN
    RAISE EXCEPTION 'Bill was updated in another session.'
      USING ERRCODE = '40001', HINT = 'BILL_VERSION_CONFLICT';
  END IF;

  IF v_row.status NOT IN ('draft', 'issued') OR v_row.paid_amount > 0 THEN
    RAISE EXCEPTION 'Only unpaid draft or issued bills can be cancelled.'
      USING ERRCODE = 'P0001', HINT = 'BILL_CANNOT_CANCEL';
  END IF;

  UPDATE public.bills
  SET
    status = 'cancelled',
    balance_due = 0,
    cancelled_at = now(),
    cancellation_reason = v_clean_reason,
    version = version + 1
  WHERE id = v_row.id;

  -- Release order items so a corrected bill can be generated for the session
  UPDATE public.bill_items
  SET is_active = false
  WHERE restaurant_id = p_restaurant_id
    AND bill_id = v_row.id;

  INSERT INTO public.payment_events (
    restaurant_id, bill_id, event_type, actor_user_id, actor_role, amount, status, note
  )
  VALUES (
    p_restaurant_id, v_row.id, 'bill_cancelled', v_user_id, v_actor_role, v_row.total_amount, 'cancelled', v_clean_reason
  );

  INSERT INTO public.restaurant_staff_audit_logs (restaurant_id, actor_user_id, action)
  VALUES (p_restaurant_id, v_user_id, 'bill_cancelled');

  RETURN public.get_restaurant_bill_detail(p_restaurant_id, v_row.id);
END;
$$;

CREATE OR REPLACE FUNCTION public.record_manual_payment(
  p_restaurant_id uuid,
  p_bill_id uuid,
  p_idempotency_key uuid,
  p_payment_method text,
  p_amount numeric,
  p_provider_reference text DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_close_session_if_paid boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_actor_role text;
  v_clean_method text := lower(btrim(COALESCE(p_payment_method, '')));
  v_clean_ref text := NULLIF(btrim(COALESCE(p_provider_reference, '')), '');
  v_clean_notes text := NULLIF(btrim(COALESCE(p_notes, '')), '');
  v_bill public.bills%ROWTYPE;
  v_scale integer;
  v_amt numeric(12, 2);
  v_existing_pay_id uuid;
  v_pay_id uuid;
  v_new_paid numeric(12, 2);
  v_new_balance numeric(12, 2);
  v_new_status text;
BEGIN
  v_actor_role := public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager', 'waiter'],
    false
  );

  IF p_bill_id IS NULL OR p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'Bill ID and idempotency key are required.'
      USING ERRCODE = '22023', HINT = 'INVALID_PAYMENT_INPUT';
  END IF;

  IF v_clean_method NOT IN ('cash', 'card_manual') THEN
    RAISE EXCEPTION 'Manual payment method must be cash or card_manual.'
      USING ERRCODE = '22023', HINT = 'INVALID_PAYMENT_METHOD';
  END IF;

  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Payment amount must be greater than zero.'
      USING ERRCODE = '22023', HINT = 'INVALID_PAYMENT_AMOUNT';
  END IF;

  -- Lock bill row to serialize concurrent partial/split payments
  SELECT *
  INTO v_bill
  FROM public.bills AS b
  WHERE b.restaurant_id = p_restaurant_id
    AND b.id = p_bill_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Bill not found.'
      USING ERRCODE = 'P0002', HINT = 'BILL_NOT_FOUND';
  END IF;

  -- Idempotent replay check
  SELECT p.id
  INTO v_existing_pay_id
  FROM public.payments AS p
  WHERE p.restaurant_id = p_restaurant_id
    AND p.bill_id = p_bill_id
    AND p.idempotency_key = p_idempotency_key;

  IF v_existing_pay_id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'bill', (public.get_restaurant_bill_detail(p_restaurant_id, p_bill_id))->'bill',
      'paymentId', v_existing_pay_id,
      'replayed', true
    );
  END IF;

  IF v_bill.status NOT IN ('issued', 'partially_paid') THEN
    RAISE EXCEPTION 'This bill is not eligible to accept payments (status: %).', v_bill.status
      USING ERRCODE = 'P0001', HINT = 'BILL_NOT_PAYABLE';
  END IF;

  v_scale := public.get_currency_decimal_scale(v_bill.currency);
  v_amt := round(p_amount, v_scale);

  IF v_amt <= 0 THEN
    RAISE EXCEPTION 'Payment amount must be greater than zero.'
      USING ERRCODE = '22023', HINT = 'INVALID_PAYMENT_AMOUNT';
  END IF;

  IF v_amt > v_bill.balance_due THEN
    RAISE EXCEPTION 'Payment amount exceeds remaining balance due (%).', v_bill.balance_due
      USING ERRCODE = 'P0001', HINT = 'OVERPAYMENT_NOT_ALLOWED';
  END IF;

  INSERT INTO public.payments (
    restaurant_id,
    bill_id,
    payment_method,
    payment_provider,
    provider_reference,
    idempotency_key,
    amount,
    currency,
    status,
    verified_at,
    recorded_by_user_id,
    notes
  )
  VALUES (
    p_restaurant_id,
    v_bill.id,
    v_clean_method,
    'manual',
    v_clean_ref,
    p_idempotency_key,
    v_amt,
    v_bill.currency,
    'successful',
    now(),
    v_user_id,
    v_clean_notes
  )
  RETURNING id INTO v_pay_id;

  v_new_paid := round(v_bill.paid_amount + v_amt, v_scale);
  v_new_balance := GREATEST(0, round(v_bill.total_amount - v_new_paid, v_scale));
  v_new_status := CASE WHEN v_new_balance = 0 THEN 'paid' ELSE 'partially_paid' END;

  UPDATE public.bills
  SET
    paid_amount = v_new_paid,
    balance_due = v_new_balance,
    status = v_new_status,
    paid_at = CASE WHEN v_new_status = 'paid' THEN COALESCE(paid_at, now()) ELSE paid_at END,
    version = version + 1
  WHERE id = v_bill.id;

  IF p_close_session_if_paid AND v_new_status = 'paid' THEN
    UPDATE public.dining_sessions
    SET status = 'closed', closed_at = COALESCE(closed_at, now())
    WHERE restaurant_id = p_restaurant_id
      AND id = v_bill.session_id
      AND status = 'active';
  END IF;

  INSERT INTO public.payment_events (
    restaurant_id, bill_id, payment_id, event_type, actor_user_id, actor_role, amount, status, note
  )
  VALUES (
    p_restaurant_id, v_bill.id, v_pay_id, 'manual_payment_recorded', v_user_id, v_actor_role, v_amt, 'successful', v_clean_notes
  );

  INSERT INTO public.restaurant_staff_audit_logs (restaurant_id, actor_user_id, action)
  VALUES (p_restaurant_id, v_user_id, 'payment_recorded');

  RETURN jsonb_build_object(
    'bill', (public.get_restaurant_bill_detail(p_restaurant_id, v_bill.id))->'bill',
    'paymentId', v_pay_id,
    'replayed', false
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.initiate_online_payment(
  p_restaurant_id uuid,
  p_bill_id uuid,
  p_idempotency_key uuid,
  p_payment_provider text,
  p_amount numeric
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_actor_role text;
  v_clean_provider text := lower(btrim(COALESCE(p_payment_provider, 'webhook_generic')));
  v_bill public.bills%ROWTYPE;
  v_scale integer;
  v_amt numeric(12, 2);
  v_existing record;
  v_pay_id uuid;
  v_ref text;
BEGIN
  v_actor_role := public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager', 'waiter'],
    false
  );

  IF p_bill_id IS NULL OR p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'Bill ID and idempotency key are required.'
      USING ERRCODE = '22023', HINT = 'INVALID_PAYMENT_INPUT';
  END IF;

  SELECT *
  INTO v_bill
  FROM public.bills AS b
  WHERE b.restaurant_id = p_restaurant_id
    AND b.id = p_bill_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Bill not found.'
      USING ERRCODE = 'P0002', HINT = 'BILL_NOT_FOUND';
  END IF;

  SELECT p.id, p.provider_reference, p.status, p.amount, p.currency
  INTO v_existing
  FROM public.payments AS p
  WHERE p.restaurant_id = p_restaurant_id
    AND p.bill_id = p_bill_id
    AND p.idempotency_key = p_idempotency_key;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'payment', jsonb_build_object(
        'id', v_existing.id,
        'providerReference', v_existing.provider_reference,
        'status', v_existing.status,
        'amount', v_existing.amount,
        'currency', v_existing.currency
      ),
      'replayed', true
    );
  END IF;

  IF v_bill.status NOT IN ('issued', 'partially_paid') THEN
    RAISE EXCEPTION 'Bill is not payable.'
      USING ERRCODE = 'P0001', HINT = 'BILL_NOT_PAYABLE';
  END IF;

  v_scale := public.get_currency_decimal_scale(v_bill.currency);
  v_amt := round(COALESCE(p_amount, 0), v_scale);
  IF v_amt <= 0 OR v_amt > v_bill.balance_due THEN
    RAISE EXCEPTION 'Online payment amount must be between 0.01 and remaining balance due.'
      USING ERRCODE = 'P0001', HINT = 'OVERPAYMENT_NOT_ALLOWED';
  END IF;

  v_ref := 'PAY-' || upper(substr(encode(extensions.gen_random_bytes(8), 'hex'), 1, 16));

  INSERT INTO public.payments (
    restaurant_id, bill_id, payment_method, payment_provider, provider_reference,
    idempotency_key, amount, currency, status, recorded_by_user_id
  )
  VALUES (
    p_restaurant_id, v_bill.id, 'online', v_clean_provider, v_ref,
    p_idempotency_key, v_amt, v_bill.currency, 'pending', v_user_id
  )
  RETURNING id INTO v_pay_id;

  INSERT INTO public.payment_events (
    restaurant_id, bill_id, payment_id, event_type, actor_user_id, actor_role, amount, status, note
  )
  VALUES (
    p_restaurant_id, v_bill.id, v_pay_id, 'payment_initiated', v_user_id, v_actor_role, v_amt, 'pending',
    'Online payment intent created awaiting verified provider webhook'
  );

  RETURN jsonb_build_object(
    'payment', jsonb_build_object(
      'id', v_pay_id,
      'providerReference', v_ref,
      'status', 'pending',
      'amount', v_amt,
      'currency', v_bill.currency
    ),
    'replayed', false
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.create_bill_refund(
  p_restaurant_id uuid,
  p_payment_id uuid,
  p_idempotency_key uuid,
  p_amount numeric,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_actor_role text;
  v_clean_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_pay public.payments%ROWTYPE;
  v_bill public.bills%ROWTYPE;
  v_scale integer;
  v_amt numeric(12, 2);
  v_existing_rf_id uuid;
  v_already_refunded numeric(12, 2);
  v_rf_id uuid;
  v_rf_status text;
  v_new_bill_refunded numeric(12, 2);
BEGIN
  v_actor_role := public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager'],
    false
  );

  IF p_payment_id IS NULL OR p_idempotency_key IS NULL OR v_clean_reason IS NULL OR char_length(v_clean_reason) < 2 THEN
    RAISE EXCEPTION 'Payment ID, idempotency key, and refund reason are required.'
      USING ERRCODE = '22023', HINT = 'INVALID_REFUND_INPUT';
  END IF;

  SELECT *
  INTO v_pay
  FROM public.payments AS p
  WHERE p.restaurant_id = p_restaurant_id
    AND p.id = p_payment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment not found.'
      USING ERRCODE = 'P0002', HINT = 'PAYMENT_NOT_FOUND';
  END IF;

  SELECT *
  INTO v_bill
  FROM public.bills AS b
  WHERE b.restaurant_id = p_restaurant_id
    AND b.id = v_pay.bill_id
  FOR UPDATE;

  SELECT rf.id
  INTO v_existing_rf_id
  FROM public.refunds AS rf
  WHERE rf.restaurant_id = p_restaurant_id
    AND rf.payment_id = p_payment_id
    AND rf.idempotency_key = p_idempotency_key;

  IF v_existing_rf_id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'refundId', v_existing_rf_id,
      'bill', (public.get_restaurant_bill_detail(p_restaurant_id, v_bill.id))->'bill',
      'replayed', true
    );
  END IF;

  IF v_pay.status <> 'successful' THEN
    RAISE EXCEPTION 'Only verified successful payments can be refunded.'
      USING ERRCODE = 'P0001', HINT = 'PAYMENT_NOT_REFUNDABLE';
  END IF;

  v_scale := public.get_currency_decimal_scale(v_pay.currency);
  v_amt := round(COALESCE(p_amount, 0), v_scale);

  SELECT COALESCE(sum(rf.amount), 0)
  INTO v_already_refunded
  FROM public.refunds AS rf
  WHERE rf.restaurant_id = p_restaurant_id
    AND rf.payment_id = v_pay.id
    AND rf.status IN ('requested', 'confirmed');

  IF v_amt <= 0 OR v_amt > round(v_pay.amount - v_already_refunded, v_scale) THEN
    RAISE EXCEPTION 'Refund amount exceeds refundable payment balance.'
      USING ERRCODE = 'P0001', HINT = 'REFUND_EXCEEDS_BALANCE';
  END IF;

  -- Manual cash refunds confirm immediately; online/card refunds stay 'requested' until provider confirms
  v_rf_status := CASE WHEN v_pay.payment_method = 'cash' THEN 'confirmed' ELSE 'requested' END;

  INSERT INTO public.refunds (
    restaurant_id, bill_id, payment_id, idempotency_key, amount, currency, reason, status,
    initiated_by_user_id, confirmed_at
  )
  VALUES (
    p_restaurant_id, v_bill.id, v_pay.id, p_idempotency_key, v_amt, v_pay.currency, v_clean_reason, v_rf_status,
    v_user_id, CASE WHEN v_rf_status = 'confirmed' THEN now() ELSE NULL END
  )
  RETURNING id INTO v_rf_id;

  IF v_rf_status = 'confirmed' THEN
    v_new_bill_refunded := round(v_bill.refunded_amount + v_amt, v_scale);
    UPDATE public.bills
    SET
      refunded_amount = v_new_bill_refunded,
      status = CASE WHEN v_new_bill_refunded >= v_bill.paid_amount AND v_bill.paid_amount > 0 THEN 'refunded' ELSE status END,
      version = version + 1
    WHERE id = v_bill.id;
  END IF;

  INSERT INTO public.payment_events (
    restaurant_id, bill_id, payment_id, event_type, actor_user_id, actor_role, amount, status, note
  )
  VALUES (
    p_restaurant_id, v_bill.id, v_pay.id,
    CASE WHEN v_rf_status = 'confirmed' THEN 'refund_confirmed' ELSE 'refund_requested' END,
    v_user_id, v_actor_role, v_amt, v_rf_status, v_clean_reason
  );

  INSERT INTO public.restaurant_staff_audit_logs (restaurant_id, actor_user_id, action)
  VALUES (p_restaurant_id, v_user_id, 'refund_created');

  RETURN jsonb_build_object(
    'refundId', v_rf_id,
    'refundStatus', v_rf_status,
    'bill', (public.get_restaurant_bill_detail(p_restaurant_id, v_bill.id))->'bill',
    'replayed', false
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 9. Service-Role Gateway RPCs (2 functions — Webhook & Guest Bill View)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.process_payment_webhook_event(
  p_payment_provider text,
  p_provider_event_id text,
  p_provider_reference text,
  p_event_status text,
  p_amount numeric,
  p_currency text,
  p_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_clean_provider text := lower(btrim(COALESCE(p_payment_provider, '')));
  v_clean_event_id text := NULLIF(btrim(COALESCE(p_provider_event_id, '')), '');
  v_clean_ref text := NULLIF(btrim(COALESCE(p_provider_reference, '')), '');
  v_clean_status text := lower(btrim(COALESCE(p_event_status, '')));
  v_pay public.payments%ROWTYPE;
  v_bill public.bills%ROWTYPE;
  v_scale integer;
  v_new_paid numeric(12, 2);
  v_new_balance numeric(12, 2);
  v_new_bill_status text;
BEGIN
  IF v_clean_event_id IS NULL OR v_clean_ref IS NULL OR v_clean_status NOT IN ('successful', 'failed', 'cancelled') THEN
    RAISE EXCEPTION 'Invalid webhook payment payload.'
      USING ERRCODE = '22023', HINT = 'INVALID_WEBHOOK_PAYLOAD';
  END IF;

  -- Replay protection: if provider_event_id was already processed, return idempotent no-op
  IF EXISTS (
    SELECT 1 FROM public.payment_events AS pe WHERE pe.provider_event_id = v_clean_event_id
  ) THEN
    RETURN jsonb_build_object('replayed', true, 'processed', false);
  END IF;

  SELECT *
  INTO v_pay
  FROM public.payments AS p
  WHERE p.payment_provider = v_clean_provider
    AND p.provider_reference = v_clean_ref
    AND p.payment_method = 'online'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Referenced online payment not found.'
      USING ERRCODE = 'P0002', HINT = 'PAYMENT_NOT_FOUND';
  END IF;

  SELECT *
  INTO v_bill
  FROM public.bills AS b
  WHERE b.restaurant_id = v_pay.restaurant_id
    AND b.id = v_pay.bill_id
  FOR UPDATE;

  -- Verify exact currency & amount before trusting webhook success
  IF upper(COALESCE(p_currency, '')) <> v_pay.currency OR round(COALESCE(p_amount, 0), 2) <> v_pay.amount THEN
    RAISE EXCEPTION 'Webhook amount or currency does not match initiated payment.'
      USING ERRCODE = 'P0001', HINT = 'WEBHOOK_AMOUNT_MISMATCH';
  END IF;

  IF v_pay.status <> 'pending' THEN
    RETURN jsonb_build_object(
      'replayed', true,
      'processed', false,
      'restaurantId', v_bill.restaurant_id,
      'billId', v_bill.id,
      'sessionId', v_bill.session_id
    );
  END IF;

  UPDATE public.payments
  SET
    status = v_clean_status,
    verified_at = CASE WHEN v_clean_status = 'successful' THEN now() ELSE verified_at END,
    version = version + 1
  WHERE id = v_pay.id;

  IF v_clean_status = 'successful' THEN
    v_scale := public.get_currency_decimal_scale(v_bill.currency);
    v_new_paid := round(v_bill.paid_amount + v_pay.amount, v_scale);
    v_new_balance := GREATEST(0, round(v_bill.total_amount - v_new_paid, v_scale));
    v_new_bill_status := CASE WHEN v_new_balance = 0 THEN 'paid' ELSE 'partially_paid' END;

    UPDATE public.bills
    SET
      paid_amount = v_new_paid,
      balance_due = v_new_balance,
      status = v_new_bill_status,
      paid_at = CASE WHEN v_new_bill_status = 'paid' THEN COALESCE(paid_at, now()) ELSE paid_at END,
      version = version + 1
    WHERE id = v_bill.id;
  END IF;

  INSERT INTO public.payment_events (
    restaurant_id, bill_id, payment_id, event_type, provider_event_id, actor_role, amount, status, note
  )
  VALUES (
    v_bill.restaurant_id, v_bill.id, v_pay.id,
    CASE v_clean_status
      WHEN 'successful' THEN 'payment_verified'
      WHEN 'failed' THEN 'payment_failed'
      ELSE 'payment_cancelled'
    END,
    v_clean_event_id,
    'webhook',
    v_pay.amount,
    v_clean_status,
    p_note
  );

  RETURN jsonb_build_object(
    'replayed', false,
    'processed', true,
    'restaurantId', v_bill.restaurant_id,
    'billId', v_bill.id,
    'sessionId', v_bill.session_id,
    'paymentId', v_pay.id,
    'status', v_clean_status
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.guest_get_session_bills(p_session_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx jsonb;
  v_session_id uuid;
  v_bills jsonb;
BEGIN
  v_ctx := public.guest_validate_session(p_session_token);
  v_session_id := (v_ctx->>'sessionId')::uuid;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', b.id,
        'billNumber', b.bill_number,
        'currency', b.currency,
        'subtotalAmount', b.subtotal_amount,
        'discountAmount', b.discount_amount,
        'taxRatePercent', b.tax_rate_percent,
        'taxAmount', b.tax_amount,
        'serviceChargeAmount', b.service_charge_amount,
        'totalAmount', b.total_amount,
        'paidAmount', b.paid_amount,
        'balanceDue', b.balance_due,
        'status', b.status,
        'issuedAt', b.issued_at,
        'paidAt', b.paid_at,
        'items', COALESCE(
          (
            SELECT jsonb_agg(
              jsonb_build_object(
                'id', bi.id,
                'name', bi.item_name_snapshot,
                'variantLabel', bi.variant_label_snapshot,
                'quantity', bi.quantity,
                'unitPrice', bi.unit_price,
                'lineTotal', bi.line_total
              )
              ORDER BY bi.created_at ASC
            )
            FROM public.bill_items AS bi
            WHERE bi.bill_id = b.id
          ),
          '[]'::jsonb
        )
      )
      ORDER BY b.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_bills
  FROM public.bills AS b
  WHERE b.session_id = v_session_id
    AND b.status <> 'cancelled';

  RETURN jsonb_build_object('bills', v_bills);
END;
$$;

-- ----------------------------------------------------------------------------
-- 10. Ownership & Strict EXECUTE Grants
-- ----------------------------------------------------------------------------
ALTER FUNCTION public.list_unbilled_sessions(uuid) OWNER TO postgres;
ALTER FUNCTION public.generate_session_bill(uuid, uuid, uuid, numeric, text, numeric) OWNER TO postgres;
ALTER FUNCTION public.list_restaurant_bills(uuid, text) OWNER TO postgres;
ALTER FUNCTION public.get_restaurant_bill_detail(uuid, uuid) OWNER TO postgres;
ALTER FUNCTION public.cancel_restaurant_bill(uuid, uuid, integer, text) OWNER TO postgres;
ALTER FUNCTION public.record_manual_payment(uuid, uuid, uuid, text, numeric, text, text, boolean) OWNER TO postgres;
ALTER FUNCTION public.initiate_online_payment(uuid, uuid, uuid, text, numeric) OWNER TO postgres;
ALTER FUNCTION public.create_bill_refund(uuid, uuid, uuid, numeric, text) OWNER TO postgres;
ALTER FUNCTION public.process_payment_webhook_event(text, text, text, text, numeric, text, text) OWNER TO postgres;
ALTER FUNCTION public.guest_get_session_bills(text) OWNER TO postgres;

REVOKE ALL ON FUNCTION
  public.list_unbilled_sessions(uuid),
  public.generate_session_bill(uuid, uuid, uuid, numeric, text, numeric),
  public.list_restaurant_bills(uuid, text),
  public.get_restaurant_bill_detail(uuid, uuid),
  public.cancel_restaurant_bill(uuid, uuid, integer, text),
  public.record_manual_payment(uuid, uuid, uuid, text, numeric, text, text, boolean),
  public.initiate_online_payment(uuid, uuid, uuid, text, numeric),
  public.create_bill_refund(uuid, uuid, uuid, numeric, text),
  public.process_payment_webhook_event(text, text, text, text, numeric, text, text),
  public.guest_get_session_bills(text)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  public.list_unbilled_sessions(uuid),
  public.generate_session_bill(uuid, uuid, uuid, numeric, text, numeric),
  public.list_restaurant_bills(uuid, text),
  public.get_restaurant_bill_detail(uuid, uuid),
  public.cancel_restaurant_bill(uuid, uuid, integer, text),
  public.record_manual_payment(uuid, uuid, uuid, text, numeric, text, text, boolean),
  public.initiate_online_payment(uuid, uuid, uuid, text, numeric),
  public.create_bill_refund(uuid, uuid, uuid, numeric, text)
TO authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  public.process_payment_webhook_event(text, text, text, text, numeric, text, text),
  public.guest_get_session_bills(text)
TO service_role;

-- ----------------------------------------------------------------------------
-- 11. Pre-Commit Verification Block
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
      'Migration 008 pre-commit verification failed: % public function(s) violate ownership, search_path, or PUBLIC/anon ACL policy.',
      v_bad_count
      USING ERRCODE = '42501';
  END IF;
END;
$$;
