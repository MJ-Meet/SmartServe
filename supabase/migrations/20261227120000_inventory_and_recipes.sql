-- ============================================================================
-- SmartServe — Migration 009: Phase 9 Inventory & Recipe Management
-- ============================================================================
-- Execution model:
--   ONE-TIME forward migration tracked by Supabase CLI migration history.
--   Explicit BEGIN/COMMIT statements are omitted so Supabase CLI wraps the
--   entire migration in a single transaction cleanly.
--
-- Prerequisites:
--   - Migrations 001 through 008 applied.
--   - Must execute as role "postgres" with BYPASSRLS or SUPERUSER capability.
--
-- Scope:
--   1. Three tenant-scoped inventory tables (ENABLE + FORCE RLS, composite FKs,
--      zero anon privileges, zero direct authenticated writes):
--      - public.inventory_items
--      - public.menu_item_recipes
--      - public.inventory_movements (immutable append-only stock ledger)
--   2. Automatic transactional order stock deduction & cancellation reversal
--      trigger on public.orders (placed -> accepted deducts; accepted/preparing
--      -> cancelled reverses safely, idempotent via unique index).
--   3. Extends public.restaurant_staff_audit_logs.action CHECK constraint.
--   4. Eleven hardened functions (postgres-owned, SET search_path = '',
--      zero PUBLIC/anon EXECUTE):
--      - Internal (2): internal_convert_inventory_quantity,
--        handle_order_inventory_transition
--      - Staff RPCs (9): list_inventory_items, create_inventory_item,
--        update_inventory_item, set_inventory_item_archived,
--        record_inventory_movement, get_menu_item_recipe,
--        save_menu_item_recipe, list_inventory_movements,
--        get_inventory_dashboard_summary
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
      'Migration 009 must execute as role "postgres" (current_user is "%"). Aborting safely.',
      current_user
      USING ERRCODE = '42501';
  END IF;

  SELECT (r.rolsuper OR r.rolbypassrls)
  INTO v_can_bypass_rls
  FROM pg_catalog.pg_roles AS r
  WHERE r.rolname = 'postgres';

  IF COALESCE(v_can_bypass_rls, false) = false THEN
    RAISE EXCEPTION
      'Role "postgres" lacks BYPASSRLS/SUPERUSER capability required by Migration 009. Aborting safely.'
      USING ERRCODE = '42501';
  END IF;

  IF to_regclass('public.menu_items') IS NULL
     OR to_regclass('public.orders') IS NULL
     OR to_regclass('public.order_items') IS NULL
     OR to_regclass('public.bills') IS NULL
     OR to_regprocedure('public.internal_assert_restaurant_staff_actor(uuid, text[], boolean)') IS NULL THEN
    RAISE EXCEPTION
      'Migrations 001 through 008 are required before applying Migration 009.'
      USING ERRCODE = '42P01';
  END IF;
END;
$$;

-- ----------------------------------------------------------------------------
-- 1. Inventory Items Table
-- ----------------------------------------------------------------------------
CREATE TABLE public.inventory_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  name text NOT NULL,
  sku text,
  category text NOT NULL DEFAULT 'General',
  unit text NOT NULL,
  current_quantity numeric(12, 3) NOT NULL DEFAULT 0,
  min_stock_level numeric(12, 3) NOT NULL DEFAULT 0,
  unit_cost numeric(12, 2) NOT NULL DEFAULT 0,
  supplier_name text,
  supplier_contact text,
  allow_negative_stock boolean NOT NULL DEFAULT false,
  is_archived boolean NOT NULL DEFAULT false,
  archived_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_inventory_items_restaurant_id UNIQUE (restaurant_id, id),
  CONSTRAINT chk_inventory_items_name_len CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  CONSTRAINT chk_inventory_items_sku_len CHECK (sku IS NULL OR char_length(btrim(sku)) BETWEEN 1 AND 40),
  CONSTRAINT chk_inventory_items_cat_len CHECK (char_length(btrim(category)) BETWEEN 1 AND 60),
  CONSTRAINT chk_inventory_items_unit CHECK (unit IN ('kg', 'g', 'l', 'ml', 'pcs', 'unit')),
  CONSTRAINT chk_inventory_items_qty_nonneg CHECK (allow_negative_stock = true OR current_quantity >= 0),
  CONSTRAINT chk_inventory_items_min_stock CHECK (min_stock_level >= 0),
  CONSTRAINT chk_inventory_items_unit_cost CHECK (unit_cost >= 0),
  CONSTRAINT chk_inventory_items_supplier_len CHECK (
    supplier_name IS NULL OR char_length(btrim(supplier_name)) BETWEEN 1 AND 120
  ),
  CONSTRAINT chk_inventory_items_supplier_contact_len CHECK (
    supplier_contact IS NULL OR char_length(btrim(supplier_contact)) BETWEEN 1 AND 120
  ),
  CONSTRAINT chk_inventory_items_version CHECK (version >= 1)
);

CREATE UNIQUE INDEX uq_inventory_items_active_name
  ON public.inventory_items (restaurant_id, lower(btrim(name)))
  WHERE is_archived = false;

CREATE INDEX idx_inventory_items_restaurant_status
  ON public.inventory_items (restaurant_id, is_archived, current_quantity, min_stock_level);

CREATE TRIGGER trg_10_inventory_items_set_updated_at
  BEFORE UPDATE ON public.inventory_items
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 2. Menu Item Recipes Table (Composite Tenant FKs)
-- ----------------------------------------------------------------------------
CREATE TABLE public.menu_item_recipes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  menu_item_id uuid NOT NULL,
  inventory_item_id uuid NOT NULL,
  quantity_required numeric(12, 3) NOT NULL,
  unit text NOT NULL,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_recipes_restaurant_menu_item
    FOREIGN KEY (restaurant_id, menu_item_id)
    REFERENCES public.menu_items(restaurant_id, id)
    ON DELETE CASCADE,
  CONSTRAINT fk_recipes_restaurant_inventory_item
    FOREIGN KEY (restaurant_id, inventory_item_id)
    REFERENCES public.inventory_items(restaurant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT uq_recipes_menu_ingredient UNIQUE (restaurant_id, menu_item_id, inventory_item_id),
  CONSTRAINT chk_recipes_qty_positive CHECK (quantity_required > 0),
  CONSTRAINT chk_recipes_unit CHECK (unit IN ('kg', 'g', 'l', 'ml', 'pcs', 'unit')),
  CONSTRAINT chk_recipes_notes_len CHECK (notes IS NULL OR char_length(btrim(notes)) BETWEEN 1 AND 200)
);

CREATE INDEX idx_recipes_restaurant_menu_item
  ON public.menu_item_recipes (restaurant_id, menu_item_id);

CREATE INDEX idx_recipes_restaurant_inventory_item
  ON public.menu_item_recipes (restaurant_id, inventory_item_id);

CREATE TRIGGER trg_10_menu_item_recipes_set_updated_at
  BEFORE UPDATE ON public.menu_item_recipes
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 3. Inventory Movements Ledger (Immutable Append-Only History)
-- ----------------------------------------------------------------------------
CREATE TABLE public.inventory_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  inventory_item_id uuid NOT NULL,
  movement_type text NOT NULL,
  quantity_delta numeric(12, 3) NOT NULL,
  unit text NOT NULL,
  quantity_before numeric(12, 3) NOT NULL,
  quantity_after numeric(12, 3) NOT NULL,
  unit_cost_snapshot numeric(12, 2) NOT NULL DEFAULT 0,
  reference_type text NOT NULL DEFAULT 'manual',
  reference_id uuid,
  idempotency_key uuid,
  reason text NOT NULL,
  performed_by_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_movements_restaurant_inventory_item
    FOREIGN KEY (restaurant_id, inventory_item_id)
    REFERENCES public.inventory_items(restaurant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT chk_movements_type CHECK (
    movement_type IN (
      'restock',
      'manual_adjustment',
      'wastage',
      'spoilage',
      'correction',
      'order_deduction',
      'order_reversal'
    )
  ),
  CONSTRAINT chk_movements_delta_nonzero CHECK (quantity_delta <> 0),
  CONSTRAINT chk_movements_unit CHECK (unit IN ('kg', 'g', 'l', 'ml', 'pcs', 'unit')),
  CONSTRAINT chk_movements_cost_nonneg CHECK (unit_cost_snapshot >= 0),
  CONSTRAINT chk_movements_ref_type CHECK (reference_type IN ('manual', 'order')),
  CONSTRAINT chk_movements_reason_len CHECK (char_length(btrim(reason)) BETWEEN 2 AND 250)
);

CREATE UNIQUE INDEX uq_inventory_movements_idempotency
  ON public.inventory_movements (restaurant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX uq_inventory_movements_order_idempotency
  ON public.inventory_movements (restaurant_id, reference_type, reference_id, inventory_item_id, movement_type)
  WHERE reference_id IS NOT NULL;

CREATE INDEX idx_inventory_movements_restaurant_created
  ON public.inventory_movements (restaurant_id, created_at DESC);

CREATE INDEX idx_inventory_movements_item_created
  ON public.inventory_movements (restaurant_id, inventory_item_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- 4. Extend restaurant_staff_audit_logs.action CHECK Constraint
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
      'recipe_updated'
    )
  );

-- ----------------------------------------------------------------------------
-- 5. Enable & Force RLS + Strict Privileges (Waiter Denied Even on SELECT)
-- ----------------------------------------------------------------------------
ALTER TABLE public.inventory_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_items FORCE ROW LEVEL SECURITY;
ALTER TABLE public.menu_item_recipes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.menu_item_recipes FORCE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_movements FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.inventory_items,
  public.menu_item_recipes,
  public.inventory_movements
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE
  public.inventory_items,
  public.menu_item_recipes,
  public.inventory_movements
TO authenticated;

CREATE POLICY inventory_items_select_ops
  ON public.inventory_items FOR SELECT TO authenticated
  USING (public.has_restaurant_role(restaurant_id, ARRAY['owner', 'manager', 'kitchen']));

CREATE POLICY menu_item_recipes_select_ops
  ON public.menu_item_recipes FOR SELECT TO authenticated
  USING (public.has_restaurant_role(restaurant_id, ARRAY['owner', 'manager', 'kitchen']));

CREATE POLICY inventory_movements_select_ops
  ON public.inventory_movements FOR SELECT TO authenticated
  USING (public.has_restaurant_role(restaurant_id, ARRAY['owner', 'manager', 'kitchen']));

-- ----------------------------------------------------------------------------
-- 6. Internal Unit Conversion Helper
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.internal_convert_inventory_quantity(
  p_quantity numeric,
  p_from_unit text,
  p_to_unit text
)
RETURNS numeric
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_from text := lower(btrim(COALESCE(p_from_unit, '')));
  v_to text := lower(btrim(COALESCE(p_to_unit, '')));
BEGIN
  IF p_quantity IS NULL THEN
    RAISE EXCEPTION 'Quantity is required.'
      USING ERRCODE = '22023', HINT = 'INVALID_INVENTORY_QUANTITY';
  END IF;

  IF v_from = v_to AND v_from IN ('kg', 'g', 'l', 'ml', 'pcs', 'unit') THEN
    RETURN round(p_quantity, 3);
  END IF;

  -- Mass family: kg <-> g
  IF v_from = 'g' AND v_to = 'kg' THEN
    RETURN round(p_quantity / 1000.0, 3);
  ELSIF v_from = 'kg' AND v_to = 'g' THEN
    RETURN round(p_quantity * 1000.0, 3);
  -- Volume family: l <-> ml
  ELSIF v_from = 'ml' AND v_to = 'l' THEN
    RETURN round(p_quantity / 1000.0, 3);
  ELSIF v_from = 'l' AND v_to = 'ml' THEN
    RETURN round(p_quantity * 1000.0, 3);
  -- Count family: pcs <-> unit
  ELSIF v_from IN ('pcs', 'unit') AND v_to IN ('pcs', 'unit') THEN
    RETURN round(p_quantity, 3);
  END IF;

  RAISE EXCEPTION 'Unit "%" is not compatible with "%".', v_from, v_to
    USING ERRCODE = '22023', HINT = 'INCOMPATIBLE_INVENTORY_UNIT';
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. Automatic Order Stock Deduction & Safe Reversal Trigger
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_order_inventory_transition()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_req record;
  v_inv public.inventory_items%ROWTYPE;
  v_new_qty numeric(12, 3);
  v_actor_id uuid := auth.uid();
  v_existing_movement uuid;
BEGIN
  -- 1. Automatic Deduction: strictly on placed -> accepted
  IF OLD.status = 'placed' AND NEW.status = 'accepted' THEN
    FOR v_req IN
      SELECT
        r.inventory_item_id,
        round(
          SUM(
            oi.quantity * public.internal_convert_inventory_quantity(
              r.quantity_required,
              r.unit,
              ii.unit
            )
          ),
          3
        ) AS total_required
      FROM public.order_items AS oi
      JOIN public.menu_item_recipes AS r
        ON r.restaurant_id = oi.restaurant_id
       AND r.menu_item_id = oi.menu_item_id
      JOIN public.inventory_items AS ii
        ON ii.restaurant_id = r.restaurant_id
       AND ii.id = r.inventory_item_id
      WHERE oi.restaurant_id = NEW.restaurant_id
        AND oi.order_id = NEW.id
      GROUP BY r.inventory_item_id
      ORDER BY r.inventory_item_id ASC
    LOOP
      IF COALESCE(v_req.total_required, 0) <= 0 THEN
        CONTINUE;
      END IF;

      -- Deterministic row lock in ascending inventory_item_id order prevents deadlocks
      SELECT *
      INTO v_inv
      FROM public.inventory_items AS ii
      WHERE ii.restaurant_id = NEW.restaurant_id
        AND ii.id = v_req.inventory_item_id
      FOR UPDATE;

      -- Idempotency check: never deduct the same order+ingredient twice
      SELECT m.id
      INTO v_existing_movement
      FROM public.inventory_movements AS m
      WHERE m.restaurant_id = NEW.restaurant_id
        AND m.reference_type = 'order'
        AND m.reference_id = NEW.id
        AND m.inventory_item_id = v_inv.id
        AND m.movement_type = 'order_deduction';

      IF v_existing_movement IS NOT NULL THEN
        CONTINUE;
      END IF;

      v_new_qty := round(v_inv.current_quantity - v_req.total_required, 3);

      IF v_inv.allow_negative_stock = false AND v_new_qty < 0 THEN
        RAISE EXCEPTION
          'Insufficient stock for "%": required % %, available % %.',
          v_inv.name,
          v_req.total_required,
          v_inv.unit,
          v_inv.current_quantity,
          v_inv.unit
          USING ERRCODE = 'P0001', HINT = 'INSUFFICIENT_INVENTORY_STOCK';
      END IF;

      UPDATE public.inventory_items
      SET
        current_quantity = v_new_qty,
        version = version + 1
      WHERE id = v_inv.id;

      INSERT INTO public.inventory_movements (
        restaurant_id,
        inventory_item_id,
        movement_type,
        quantity_delta,
        unit,
        quantity_before,
        quantity_after,
        unit_cost_snapshot,
        reference_type,
        reference_id,
        reason,
        performed_by_user_id
      )
      VALUES (
        NEW.restaurant_id,
        v_inv.id,
        'order_deduction',
        -v_req.total_required,
        v_inv.unit,
        v_inv.current_quantity,
        v_new_qty,
        v_inv.unit_cost,
        'order',
        NEW.id,
        'Automatic deduction on order ' || NEW.order_number || ' acceptance',
        v_actor_id
      );
    END LOOP;

  -- 2. Safe Reversal: strictly on accepted/preparing -> cancelled, ONLY for prior deductions
  ELSIF OLD.status IN ('accepted', 'preparing') AND NEW.status = 'cancelled' THEN
    FOR v_req IN
      SELECT
        m.inventory_item_id,
        ABS(m.quantity_delta) AS deducted_qty
      FROM public.inventory_movements AS m
      WHERE m.restaurant_id = NEW.restaurant_id
        AND m.reference_type = 'order'
        AND m.reference_id = NEW.id
        AND m.movement_type = 'order_deduction'
      ORDER BY m.inventory_item_id ASC
    LOOP
      SELECT *
      INTO v_inv
      FROM public.inventory_items AS ii
      WHERE ii.restaurant_id = NEW.restaurant_id
        AND ii.id = v_req.inventory_item_id
      FOR UPDATE;

      SELECT m.id
      INTO v_existing_movement
      FROM public.inventory_movements AS m
      WHERE m.restaurant_id = NEW.restaurant_id
        AND m.reference_type = 'order'
        AND m.reference_id = NEW.id
        AND m.inventory_item_id = v_inv.id
        AND m.movement_type = 'order_reversal';

      IF v_existing_movement IS NOT NULL THEN
        CONTINUE;
      END IF;

      v_new_qty := round(v_inv.current_quantity + v_req.deducted_qty, 3);

      UPDATE public.inventory_items
      SET
        current_quantity = v_new_qty,
        version = version + 1
      WHERE id = v_inv.id;

      INSERT INTO public.inventory_movements (
        restaurant_id,
        inventory_item_id,
        movement_type,
        quantity_delta,
        unit,
        quantity_before,
        quantity_after,
        unit_cost_snapshot,
        reference_type,
        reference_id,
        reason,
        performed_by_user_id
      )
      VALUES (
        NEW.restaurant_id,
        v_inv.id,
        'order_reversal',
        v_req.deducted_qty,
        v_inv.unit,
        v_inv.current_quantity,
        v_new_qty,
        v_inv.unit_cost,
        'order',
        NEW.id,
        'Automatic reversal on cancelled order ' || NEW.order_number,
        v_actor_id
      );
    END LOOP;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_30_orders_inventory_sync
  AFTER UPDATE OF status ON public.orders
  FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION public.handle_order_inventory_transition();

-- ----------------------------------------------------------------------------
-- 8. Staff Inventory Item RPCs (4 Functions)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.list_inventory_items(
  p_restaurant_id uuid,
  p_search text DEFAULT NULL,
  p_stock_status text DEFAULT NULL,
  p_include_archived boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_clean_search text := NULLIF(lower(btrim(COALESCE(p_search, ''))), '');
  v_clean_status text := NULLIF(lower(btrim(COALESCE(p_stock_status, ''))), '');
  v_items jsonb;
BEGIN
  PERFORM public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager', 'kitchen'],
    false
  );

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', i.id,
        'restaurantId', i.restaurant_id,
        'name', i.name,
        'sku', i.sku,
        'category', i.category,
        'unit', i.unit,
        'currentQuantity', i.current_quantity,
        'minStockLevel', i.min_stock_level,
        'unitCost', i.unit_cost,
        'valuation', round(GREATEST(i.current_quantity, 0) * i.unit_cost, 2),
        'supplierName', i.supplier_name,
        'supplierContact', i.supplier_contact,
        'allowNegativeStock', i.allow_negative_stock,
        'isArchived', i.is_archived,
        'archivedAt', i.archived_at,
        'version', i.version,
        'stockStatus', CASE
          WHEN i.current_quantity <= 0 THEN 'out_of_stock'
          WHEN i.current_quantity <= i.min_stock_level THEN 'low_stock'
          ELSE 'healthy'
        END,
        'recipeCount', (
          SELECT COUNT(*)::integer
          FROM public.menu_item_recipes AS r
          WHERE r.restaurant_id = i.restaurant_id
            AND r.inventory_item_id = i.id
        ),
        'createdAt', i.created_at,
        'updatedAt', i.updated_at
      )
      ORDER BY i.is_archived ASC, lower(i.name) ASC
    ),
    '[]'::jsonb
  )
  INTO v_items
  FROM public.inventory_items AS i
  WHERE i.restaurant_id = p_restaurant_id
    AND (p_include_archived = true OR i.is_archived = false)
    AND (
      v_clean_search IS NULL
      OR lower(i.name) LIKE '%' || v_clean_search || '%'
      OR lower(COALESCE(i.sku, '')) LIKE '%' || v_clean_search || '%'
      OR lower(i.category) LIKE '%' || v_clean_search || '%'
      OR lower(COALESCE(i.supplier_name, '')) LIKE '%' || v_clean_search || '%'
    )
    AND (
      v_clean_status IS NULL
      OR v_clean_status = 'all'
      OR (v_clean_status = 'out_of_stock' AND i.current_quantity <= 0 AND i.is_archived = false)
      OR (v_clean_status = 'low_stock' AND i.current_quantity > 0 AND i.current_quantity <= i.min_stock_level AND i.is_archived = false)
      OR (v_clean_status = 'healthy' AND i.current_quantity > i.min_stock_level AND i.is_archived = false)
      OR (v_clean_status = 'archived' AND i.is_archived = true)
    );

  RETURN jsonb_build_object('items', v_items);
END;
$$;

CREATE OR REPLACE FUNCTION public.create_inventory_item(
  p_restaurant_id uuid,
  p_name text,
  p_sku text DEFAULT NULL,
  p_category text DEFAULT 'General',
  p_unit text DEFAULT 'kg',
  p_initial_quantity numeric DEFAULT 0,
  p_min_stock_level numeric DEFAULT 0,
  p_unit_cost numeric DEFAULT 0,
  p_supplier_name text DEFAULT NULL,
  p_supplier_contact text DEFAULT NULL,
  p_allow_negative_stock boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_clean_name text := btrim(COALESCE(p_name, ''));
  v_clean_sku text := NULLIF(btrim(COALESCE(p_sku, '')), '');
  v_clean_cat text := COALESCE(NULLIF(btrim(COALESCE(p_category, '')), ''), 'General');
  v_clean_unit text := lower(btrim(COALESCE(p_unit, '')));
  v_clean_sup_name text := NULLIF(btrim(COALESCE(p_supplier_name, '')), '');
  v_clean_sup_contact text := NULLIF(btrim(COALESCE(p_supplier_contact, '')), '');
  v_qty numeric(12, 3) := round(COALESCE(p_initial_quantity, 0), 3);
  v_min numeric(12, 3) := round(COALESCE(p_min_stock_level, 0), 3);
  v_cost numeric(12, 2) := round(COALESCE(p_unit_cost, 0), 2);
  v_row public.inventory_items%ROWTYPE;
BEGIN
  PERFORM public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager'],
    true
  );

  IF char_length(v_clean_name) < 1 OR char_length(v_clean_name) > 120 THEN
    RAISE EXCEPTION 'Inventory item name must be between 1 and 120 characters.'
      USING ERRCODE = '22023', HINT = 'INVALID_INVENTORY_NAME';
  END IF;

  IF v_clean_unit NOT IN ('kg', 'g', 'l', 'ml', 'pcs', 'unit') THEN
    RAISE EXCEPTION 'Unsupported inventory unit.'
      USING ERRCODE = '22023', HINT = 'INVALID_INVENTORY_UNIT';
  END IF;

  IF v_qty < 0 OR v_min < 0 OR v_cost < 0 THEN
    RAISE EXCEPTION 'Initial quantity, minimum stock level, and unit cost must be non-negative.'
      USING ERRCODE = '22023', HINT = 'INVALID_INVENTORY_QUANTITY';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.inventory_items AS i
    WHERE i.restaurant_id = p_restaurant_id
      AND i.is_archived = false
      AND lower(btrim(i.name)) = lower(v_clean_name)
  ) THEN
    RAISE EXCEPTION 'An active inventory item with this name already exists.'
      USING ERRCODE = '23505', HINT = 'DUPLICATE_INVENTORY_ITEM';
  END IF;

  INSERT INTO public.inventory_items (
    restaurant_id,
    name,
    sku,
    category,
    unit,
    current_quantity,
    min_stock_level,
    unit_cost,
    supplier_name,
    supplier_contact,
    allow_negative_stock
  )
  VALUES (
    p_restaurant_id,
    v_clean_name,
    v_clean_sku,
    v_clean_cat,
    v_clean_unit,
    v_qty,
    v_min,
    v_cost,
    v_clean_sup_name,
    v_clean_sup_contact,
    COALESCE(p_allow_negative_stock, false)
  )
  RETURNING * INTO v_row;

  IF v_qty > 0 THEN
    INSERT INTO public.inventory_movements (
      restaurant_id,
      inventory_item_id,
      movement_type,
      quantity_delta,
      unit,
      quantity_before,
      quantity_after,
      unit_cost_snapshot,
      reference_type,
      reason,
      performed_by_user_id
    )
    VALUES (
      p_restaurant_id,
      v_row.id,
      'restock',
      v_qty,
      v_row.unit,
      0,
      v_qty,
      v_cost,
      'manual',
      'Initial opening stock balance',
      v_user_id
    );
  END IF;

  INSERT INTO public.restaurant_staff_audit_logs (
    restaurant_id,
    actor_user_id,
    action
  )
  VALUES (
    p_restaurant_id,
    v_user_id,
    'inventory_item_created'
  );

  RETURN jsonb_build_object(
    'item', jsonb_build_object(
      'id', v_row.id,
      'restaurantId', v_row.restaurant_id,
      'name', v_row.name,
      'sku', v_row.sku,
      'category', v_row.category,
      'unit', v_row.unit,
      'currentQuantity', v_row.current_quantity,
      'minStockLevel', v_row.min_stock_level,
      'unitCost', v_row.unit_cost,
      'valuation', round(GREATEST(v_row.current_quantity, 0) * v_row.unit_cost, 2),
      'supplierName', v_row.supplier_name,
      'supplierContact', v_row.supplier_contact,
      'allowNegativeStock', v_row.allow_negative_stock,
      'isArchived', v_row.is_archived,
      'version', v_row.version,
      'stockStatus', CASE
        WHEN v_row.current_quantity <= 0 THEN 'out_of_stock'
        WHEN v_row.current_quantity <= v_row.min_stock_level THEN 'low_stock'
        ELSE 'healthy'
      END,
      'createdAt', v_row.created_at,
      'updatedAt', v_row.updated_at
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.update_inventory_item(
  p_restaurant_id uuid,
  p_item_id uuid,
  p_expected_version integer,
  p_name text,
  p_sku text DEFAULT NULL,
  p_category text DEFAULT 'General',
  p_min_stock_level numeric DEFAULT 0,
  p_unit_cost numeric DEFAULT 0,
  p_supplier_name text DEFAULT NULL,
  p_supplier_contact text DEFAULT NULL,
  p_allow_negative_stock boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_clean_name text := btrim(COALESCE(p_name, ''));
  v_clean_sku text := NULLIF(btrim(COALESCE(p_sku, '')), '');
  v_clean_cat text := COALESCE(NULLIF(btrim(COALESCE(p_category, '')), ''), 'General');
  v_clean_sup_name text := NULLIF(btrim(COALESCE(p_supplier_name, '')), '');
  v_clean_sup_contact text := NULLIF(btrim(COALESCE(p_supplier_contact, '')), '');
  v_min numeric(12, 3) := round(COALESCE(p_min_stock_level, 0), 3);
  v_cost numeric(12, 2) := round(COALESCE(p_unit_cost, 0), 2);
  v_row public.inventory_items%ROWTYPE;
BEGIN
  PERFORM public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager'],
    true
  );

  IF char_length(v_clean_name) < 1 OR char_length(v_clean_name) > 120 THEN
    RAISE EXCEPTION 'Inventory item name must be between 1 and 120 characters.'
      USING ERRCODE = '22023', HINT = 'INVALID_INVENTORY_NAME';
  END IF;

  IF v_min < 0 OR v_cost < 0 THEN
    RAISE EXCEPTION 'Minimum stock level and unit cost must be non-negative.'
      USING ERRCODE = '22023', HINT = 'INVALID_INVENTORY_QUANTITY';
  END IF;

  SELECT *
  INTO v_row
  FROM public.inventory_items AS i
  WHERE i.restaurant_id = p_restaurant_id
    AND i.id = p_item_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Inventory item not found.'
      USING ERRCODE = 'P0002', HINT = 'INVENTORY_ITEM_NOT_FOUND';
  END IF;

  IF v_row.version <> p_expected_version THEN
    RAISE EXCEPTION 'Inventory item was modified in another session.'
      USING ERRCODE = '40001', HINT = 'INVENTORY_VERSION_CONFLICT';
  END IF;

  IF COALESCE(p_allow_negative_stock, false) = false AND v_row.current_quantity < 0 THEN
    RAISE EXCEPTION 'Cannot disallow negative stock while current balance is negative.'
      USING ERRCODE = 'P0001', HINT = 'INSUFFICIENT_INVENTORY_STOCK';
  END IF;

  IF v_row.is_archived = false AND EXISTS (
    SELECT 1
    FROM public.inventory_items AS i
    WHERE i.restaurant_id = p_restaurant_id
      AND i.id <> p_item_id
      AND i.is_archived = false
      AND lower(btrim(i.name)) = lower(v_clean_name)
  ) THEN
    RAISE EXCEPTION 'An active inventory item with this name already exists.'
      USING ERRCODE = '23505', HINT = 'DUPLICATE_INVENTORY_ITEM';
  END IF;

  UPDATE public.inventory_items
  SET
    name = v_clean_name,
    sku = v_clean_sku,
    category = v_clean_cat,
    min_stock_level = v_min,
    unit_cost = v_cost,
    supplier_name = v_clean_sup_name,
    supplier_contact = v_clean_sup_contact,
    allow_negative_stock = COALESCE(p_allow_negative_stock, false),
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
    'inventory_item_updated'
  );

  RETURN jsonb_build_object(
    'item', jsonb_build_object(
      'id', v_row.id,
      'restaurantId', v_row.restaurant_id,
      'name', v_row.name,
      'sku', v_row.sku,
      'category', v_row.category,
      'unit', v_row.unit,
      'currentQuantity', v_row.current_quantity,
      'minStockLevel', v_row.min_stock_level,
      'unitCost', v_row.unit_cost,
      'valuation', round(GREATEST(v_row.current_quantity, 0) * v_row.unit_cost, 2),
      'supplierName', v_row.supplier_name,
      'supplierContact', v_row.supplier_contact,
      'allowNegativeStock', v_row.allow_negative_stock,
      'isArchived', v_row.is_archived,
      'version', v_row.version,
      'stockStatus', CASE
        WHEN v_row.current_quantity <= 0 THEN 'out_of_stock'
        WHEN v_row.current_quantity <= v_row.min_stock_level THEN 'low_stock'
        ELSE 'healthy'
      END,
      'createdAt', v_row.created_at,
      'updatedAt', v_row.updated_at
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.set_inventory_item_archived(
  p_restaurant_id uuid,
  p_item_id uuid,
  p_expected_version integer,
  p_archived boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_row public.inventory_items%ROWTYPE;
BEGIN
  PERFORM public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager'],
    true
  );

  SELECT *
  INTO v_row
  FROM public.inventory_items AS i
  WHERE i.restaurant_id = p_restaurant_id
    AND i.id = p_item_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Inventory item not found.'
      USING ERRCODE = 'P0002', HINT = 'INVENTORY_ITEM_NOT_FOUND';
  END IF;

  IF v_row.version <> p_expected_version THEN
    RAISE EXCEPTION 'Inventory item was modified in another session.'
      USING ERRCODE = '40001', HINT = 'INVENTORY_VERSION_CONFLICT';
  END IF;

  IF COALESCE(p_archived, false) = true AND EXISTS (
    SELECT 1
    FROM public.menu_item_recipes AS r
    WHERE r.restaurant_id = p_restaurant_id
      AND r.inventory_item_id = p_item_id
  ) THEN
    RAISE EXCEPTION 'Remove this ingredient from active menu recipes before archiving it.'
      USING ERRCODE = 'P0001', HINT = 'INVENTORY_ITEM_IN_USE';
  END IF;

  IF COALESCE(p_archived, false) = false AND EXISTS (
    SELECT 1
    FROM public.inventory_items AS i
    WHERE i.restaurant_id = p_restaurant_id
      AND i.id <> p_item_id
      AND i.is_archived = false
      AND lower(btrim(i.name)) = lower(btrim(v_row.name))
  ) THEN
    RAISE EXCEPTION 'An active inventory item with this name already exists.'
      USING ERRCODE = '23505', HINT = 'DUPLICATE_INVENTORY_ITEM';
  END IF;

  UPDATE public.inventory_items
  SET
    is_archived = COALESCE(p_archived, false),
    archived_at = CASE WHEN COALESCE(p_archived, false) THEN now() ELSE NULL END,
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
    'inventory_item_archived'
  );

  RETURN jsonb_build_object(
    'item', jsonb_build_object(
      'id', v_row.id,
      'isArchived', v_row.is_archived,
      'archivedAt', v_row.archived_at,
      'version', v_row.version
    )
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 9. Stock Movements & Adjustments RPC (1 Function)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_inventory_movement(
  p_restaurant_id uuid,
  p_item_id uuid,
  p_idempotency_key uuid,
  p_movement_type text,
  p_quantity_delta numeric,
  p_reason text,
  p_unit_cost numeric DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_type text := lower(btrim(COALESCE(p_movement_type, '')));
  v_reason text := btrim(COALESCE(p_reason, ''));
  v_delta numeric(12, 3) := round(COALESCE(p_quantity_delta, 0), 3);
  v_inv public.inventory_items%ROWTYPE;
  v_existing public.inventory_movements%ROWTYPE;
  v_mov public.inventory_movements%ROWTYPE;
  v_new_qty numeric(12, 3);
  v_cost_snap numeric(12, 2);
BEGIN
  PERFORM public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager'],
    true
  );

  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'Idempotency key is required.'
      USING ERRCODE = '22023', HINT = 'INVALID_IDEMPOTENCY_KEY';
  END IF;

  IF v_type NOT IN ('restock', 'manual_adjustment', 'wastage', 'spoilage', 'correction') THEN
    RAISE EXCEPTION 'Invalid manual movement type.'
      USING ERRCODE = '22023', HINT = 'INVALID_MOVEMENT_TYPE';
  END IF;

  IF char_length(v_reason) < 2 OR char_length(v_reason) > 250 THEN
    RAISE EXCEPTION 'A clear reason (2-250 characters) is required for every stock adjustment.'
      USING ERRCODE = '22023', HINT = 'MOVEMENT_REASON_REQUIRED';
  END IF;

  IF v_delta = 0 THEN
    RAISE EXCEPTION 'Stock movement quantity cannot be zero.'
      USING ERRCODE = '22023', HINT = 'INVALID_INVENTORY_QUANTITY';
  END IF;

  -- Enforce sign semantics per movement type
  IF v_type = 'restock' AND v_delta < 0 THEN
    RAISE EXCEPTION 'Restock quantity must be positive.'
      USING ERRCODE = '22023', HINT = 'INVALID_INVENTORY_QUANTITY';
  ELSIF v_type IN ('wastage', 'spoilage') AND v_delta > 0 THEN
    v_delta := -v_delta;
  END IF;

  -- Idempotency replay check
  SELECT *
  INTO v_existing
  FROM public.inventory_movements AS m
  WHERE m.restaurant_id = p_restaurant_id
    AND m.idempotency_key = p_idempotency_key;

  IF FOUND THEN
    SELECT *
    INTO v_inv
    FROM public.inventory_items AS i
    WHERE i.restaurant_id = p_restaurant_id
      AND i.id = v_existing.inventory_item_id;

    RETURN jsonb_build_object(
      'replayed', true,
      'movement', jsonb_build_object(
        'id', v_existing.id,
        'inventoryItemId', v_existing.inventory_item_id,
        'movementType', v_existing.movement_type,
        'quantityDelta', v_existing.quantity_delta,
        'unit', v_existing.unit,
        'quantityBefore', v_existing.quantity_before,
        'quantityAfter', v_existing.quantity_after,
        'reason', v_existing.reason,
        'createdAt', v_existing.created_at
      ),
      'item', jsonb_build_object(
        'id', v_inv.id,
        'currentQuantity', v_inv.current_quantity,
        'unitCost', v_inv.unit_cost,
        'version', v_inv.version
      )
    );
  END IF;

  SELECT *
  INTO v_inv
  FROM public.inventory_items AS i
  WHERE i.restaurant_id = p_restaurant_id
    AND i.id = p_item_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Inventory item not found.'
      USING ERRCODE = 'P0002', HINT = 'INVENTORY_ITEM_NOT_FOUND';
  END IF;

  IF v_inv.is_archived = true THEN
    RAISE EXCEPTION 'Cannot adjust stock on an archived inventory item.'
      USING ERRCODE = 'P0001', HINT = 'INVENTORY_ITEM_ARCHIVED';
  END IF;

  v_new_qty := round(v_inv.current_quantity + v_delta, 3);
  IF v_inv.allow_negative_stock = false AND v_new_qty < 0 THEN
    RAISE EXCEPTION 'Stock adjustment would result in negative inventory.'
      USING ERRCODE = 'P0001', HINT = 'INSUFFICIENT_INVENTORY_STOCK';
  END IF;

  v_cost_snap := CASE
    WHEN p_unit_cost IS NOT NULL AND p_unit_cost >= 0 THEN round(p_unit_cost, 2)
    ELSE v_inv.unit_cost
  END;

  UPDATE public.inventory_items
  SET
    current_quantity = v_new_qty,
    unit_cost = CASE WHEN v_type = 'restock' AND p_unit_cost IS NOT NULL AND p_unit_cost >= 0 THEN v_cost_snap ELSE unit_cost END,
    version = version + 1
  WHERE id = v_inv.id
  RETURNING * INTO v_inv;

  INSERT INTO public.inventory_movements (
    restaurant_id,
    inventory_item_id,
    movement_type,
    quantity_delta,
    unit,
    quantity_before,
    quantity_after,
    unit_cost_snapshot,
    reference_type,
    idempotency_key,
    reason,
    performed_by_user_id
  )
  VALUES (
    p_restaurant_id,
    v_inv.id,
    v_type,
    v_delta,
    v_inv.unit,
    round(v_inv.current_quantity - v_delta, 3),
    v_inv.current_quantity,
    v_cost_snap,
    'manual',
    p_idempotency_key,
    v_reason,
    v_user_id
  )
  RETURNING * INTO v_mov;

  INSERT INTO public.restaurant_staff_audit_logs (
    restaurant_id,
    actor_user_id,
    action
  )
  VALUES (
    p_restaurant_id,
    v_user_id,
    'inventory_stock_adjusted'
  );

  RETURN jsonb_build_object(
    'replayed', false,
    'movement', jsonb_build_object(
      'id', v_mov.id,
      'inventoryItemId', v_mov.inventory_item_id,
      'movementType', v_mov.movement_type,
      'quantityDelta', v_mov.quantity_delta,
      'unit', v_mov.unit,
      'quantityBefore', v_mov.quantity_before,
      'quantityAfter', v_mov.quantity_after,
      'unitCostSnapshot', v_mov.unit_cost_snapshot,
      'reason', v_mov.reason,
      'createdAt', v_mov.created_at
    ),
    'item', jsonb_build_object(
      'id', v_inv.id,
      'currentQuantity', v_inv.current_quantity,
      'unitCost', v_inv.unit_cost,
      'version', v_inv.version
    )
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 10. Recipe Management RPCs (2 Functions)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_menu_item_recipe(
  p_restaurant_id uuid,
  p_menu_item_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_item_name text;
  v_ingredients jsonb;
  v_can_prepare boolean := true;
BEGIN
  PERFORM public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager', 'kitchen'],
    false
  );

  SELECT m.name
  INTO v_item_name
  FROM public.menu_items AS m
  WHERE m.restaurant_id = p_restaurant_id
    AND m.id = p_menu_item_id;

  IF v_item_name IS NULL THEN
    RAISE EXCEPTION 'Menu item not found.'
      USING ERRCODE = 'P0002', HINT = 'MENU_ITEM_NOT_FOUND';
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', r.id,
        'inventoryItemId', r.inventory_item_id,
        'ingredientName', ii.name,
        'quantityRequired', r.quantity_required,
        'unit', r.unit,
        'stockUnit', ii.unit,
        'convertedRequiredInStockUnit', public.internal_convert_inventory_quantity(r.quantity_required, r.unit, ii.unit),
        'availableQuantity', ii.current_quantity,
        'isSufficient', (
          ii.allow_negative_stock = true
          OR ii.current_quantity >= public.internal_convert_inventory_quantity(r.quantity_required, r.unit, ii.unit)
        ),
        'notes', r.notes
      )
      ORDER BY lower(ii.name) ASC
    ),
    '[]'::jsonb
  )
  INTO v_ingredients
  FROM public.menu_item_recipes AS r
  JOIN public.inventory_items AS ii
    ON ii.restaurant_id = r.restaurant_id
   AND ii.id = r.inventory_item_id
  WHERE r.restaurant_id = p_restaurant_id
    AND r.menu_item_id = p_menu_item_id;

  SELECT NOT EXISTS (
    SELECT 1
    FROM public.menu_item_recipes AS r
    JOIN public.inventory_items AS ii
      ON ii.restaurant_id = r.restaurant_id
     AND ii.id = r.inventory_item_id
    WHERE r.restaurant_id = p_restaurant_id
      AND r.menu_item_id = p_menu_item_id
      AND ii.allow_negative_stock = false
      AND ii.current_quantity < public.internal_convert_inventory_quantity(r.quantity_required, r.unit, ii.unit)
  )
  INTO v_can_prepare;

  RETURN jsonb_build_object(
    'menuItemId', p_menu_item_id,
    'menuItemName', v_item_name,
    'canPrepare', v_can_prepare,
    'ingredients', v_ingredients
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.save_menu_item_recipe(
  p_restaurant_id uuid,
  p_menu_item_id uuid,
  p_ingredients jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_entry jsonb;
  v_inv_id uuid;
  v_qty numeric(12, 3);
  v_unit text;
  v_notes text;
  v_inv public.inventory_items%ROWTYPE;
BEGIN
  PERFORM public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager'],
    true
  );

  IF NOT EXISTS (
    SELECT 1
    FROM public.menu_items AS m
    WHERE m.restaurant_id = p_restaurant_id
      AND m.id = p_menu_item_id
  ) THEN
    RAISE EXCEPTION 'Menu item not found.'
      USING ERRCODE = 'P0002', HINT = 'MENU_ITEM_NOT_FOUND';
  END IF;

  IF p_ingredients IS NULL OR jsonb_typeof(p_ingredients) <> 'array' THEN
    RAISE EXCEPTION 'Recipe ingredients must be a JSON array.'
      USING ERRCODE = '22023', HINT = 'INVALID_RECIPE_PAYLOAD';
  END IF;

  -- Replace recipe atomically inside this transaction
  DELETE FROM public.menu_item_recipes
  WHERE restaurant_id = p_restaurant_id
    AND menu_item_id = p_menu_item_id;

  FOR v_entry IN SELECT * FROM jsonb_array_elements(p_ingredients)
  LOOP
    v_inv_id := (v_entry->>'inventoryItemId')::uuid;
    v_qty := round((v_entry->>'quantityRequired')::numeric, 3);
    v_unit := lower(btrim(COALESCE(v_entry->>'unit', '')));
    v_notes := NULLIF(btrim(COALESCE(v_entry->>'notes', '')), '');

    IF v_qty IS NULL OR v_qty <= 0 THEN
      RAISE EXCEPTION 'Recipe ingredient quantity must be greater than zero.'
        USING ERRCODE = '22023', HINT = 'INVALID_INVENTORY_QUANTITY';
    END IF;

    SELECT *
    INTO v_inv
    FROM public.inventory_items AS i
    WHERE i.restaurant_id = p_restaurant_id
      AND i.id = v_inv_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Referenced inventory item does not exist in this restaurant.'
        USING ERRCODE = 'P0002', HINT = 'INVENTORY_ITEM_NOT_FOUND';
    END IF;

    IF v_inv.is_archived = true THEN
      RAISE EXCEPTION 'Cannot link an archived inventory item to a recipe.'
        USING ERRCODE = 'P0001', HINT = 'INVENTORY_ITEM_ARCHIVED';
    END IF;

    -- Validate unit compatibility with the ingredient's stock unit
    PERFORM public.internal_convert_inventory_quantity(v_qty, v_unit, v_inv.unit);

    INSERT INTO public.menu_item_recipes (
      restaurant_id,
      menu_item_id,
      inventory_item_id,
      quantity_required,
      unit,
      notes
    )
    VALUES (
      p_restaurant_id,
      p_menu_item_id,
      v_inv.id,
      v_qty,
      v_unit,
      v_notes
    );
  END LOOP;

  INSERT INTO public.restaurant_staff_audit_logs (
    restaurant_id,
    actor_user_id,
    action
  )
  VALUES (
    p_restaurant_id,
    v_user_id,
    'recipe_updated'
  );

  RETURN public.get_menu_item_recipe(p_restaurant_id, p_menu_item_id);
END;
$$;

-- ----------------------------------------------------------------------------
-- 11. Movements History & Dashboard Summary RPCs (2 Functions)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.list_inventory_movements(
  p_restaurant_id uuid,
  p_inventory_item_id uuid DEFAULT NULL,
  p_movement_type text DEFAULT NULL,
  p_limit integer DEFAULT 50
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);
  v_clean_type text := NULLIF(lower(btrim(COALESCE(p_movement_type, ''))), '');
  v_movements jsonb;
BEGIN
  PERFORM public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager', 'kitchen'],
    false
  );

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', sub.id,
        'inventoryItemId', sub.inventory_item_id,
        'itemName', sub.item_name,
        'movementType', sub.movement_type,
        'quantityDelta', sub.quantity_delta,
        'unit', sub.unit,
        'quantityBefore', sub.quantity_before,
        'quantityAfter', sub.quantity_after,
        'unitCostSnapshot', sub.unit_cost_snapshot,
        'referenceType', sub.reference_type,
        'referenceId', sub.reference_id,
        'reason', sub.reason,
        'performedByUserId', sub.performed_by_user_id,
        'createdAt', sub.created_at
      )
      ORDER BY sub.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_movements
  FROM (
    SELECT
      m.*,
      ii.name AS item_name
    FROM public.inventory_movements AS m
    JOIN public.inventory_items AS ii
      ON ii.restaurant_id = m.restaurant_id
     AND ii.id = m.inventory_item_id
    WHERE m.restaurant_id = p_restaurant_id
      AND (p_inventory_item_id IS NULL OR m.inventory_item_id = p_inventory_item_id)
      AND (v_clean_type IS NULL OR v_clean_type = 'all' OR m.movement_type = v_clean_type)
    ORDER BY m.created_at DESC
    LIMIT v_limit
  ) AS sub;

  RETURN jsonb_build_object('movements', v_movements);
END;
$$;

CREATE OR REPLACE FUNCTION public.get_inventory_dashboard_summary(
  p_restaurant_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_total_items integer := 0;
  v_low_stock_count integer := 0;
  v_out_of_stock_count integer := 0;
  v_total_valuation numeric(14, 2) := 0;
  v_alerts jsonb;
  v_recent_movements jsonb;
  v_consumption_7d jsonb;
BEGIN
  PERFORM public.internal_assert_restaurant_staff_actor(
    p_restaurant_id,
    ARRAY['owner', 'manager'],
    false
  );

  SELECT
    COUNT(*)::integer,
    COUNT(*) FILTER (WHERE i.current_quantity > 0 AND i.current_quantity <= i.min_stock_level)::integer,
    COUNT(*) FILTER (WHERE i.current_quantity <= 0)::integer,
    COALESCE(round(SUM(GREATEST(i.current_quantity, 0) * i.unit_cost), 2), 0)
  INTO
    v_total_items,
    v_low_stock_count,
    v_out_of_stock_count,
    v_total_valuation
  FROM public.inventory_items AS i
  WHERE i.restaurant_id = p_restaurant_id
    AND i.is_archived = false;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', i.id,
        'name', i.name,
        'unit', i.unit,
        'currentQuantity', i.current_quantity,
        'minStockLevel', i.min_stock_level,
        'stockStatus', CASE WHEN i.current_quantity <= 0 THEN 'out_of_stock' ELSE 'low_stock' END
      )
      ORDER BY i.current_quantity ASC, lower(i.name) ASC
    ),
    '[]'::jsonb
  )
  INTO v_alerts
  FROM (
    SELECT *
    FROM public.inventory_items AS ii
    WHERE ii.restaurant_id = p_restaurant_id
      AND ii.is_archived = false
      AND ii.current_quantity <= ii.min_stock_level
    ORDER BY ii.current_quantity ASC, lower(ii.name) ASC
    LIMIT 10
  ) AS i;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', sub.id,
        'itemName', sub.item_name,
        'movementType', sub.movement_type,
        'quantityDelta', sub.quantity_delta,
        'unit', sub.unit,
        'reason', sub.reason,
        'createdAt', sub.created_at
      )
      ORDER BY sub.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_recent_movements
  FROM (
    SELECT m.*, ii.name AS item_name
    FROM public.inventory_movements AS m
    JOIN public.inventory_items AS ii
      ON ii.restaurant_id = m.restaurant_id
     AND ii.id = m.inventory_item_id
    WHERE m.restaurant_id = p_restaurant_id
    ORDER BY m.created_at DESC
    LIMIT 8
  ) AS sub;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'inventoryItemId', c.inventory_item_id,
        'itemName', c.item_name,
        'unit', c.unit,
        'consumedQuantity', c.consumed_qty,
        'estimatedCost', c.estimated_cost
      )
      ORDER BY c.estimated_cost DESC, c.consumed_qty DESC
    ),
    '[]'::jsonb
  )
  INTO v_consumption_7d
  FROM (
    SELECT
      m.inventory_item_id,
      ii.name AS item_name,
      ii.unit,
      round(SUM(ABS(m.quantity_delta)), 3) AS consumed_qty,
      round(SUM(ABS(m.quantity_delta) * m.unit_cost_snapshot), 2) AS estimated_cost
    FROM public.inventory_movements AS m
    JOIN public.inventory_items AS ii
      ON ii.restaurant_id = m.restaurant_id
     AND ii.id = m.inventory_item_id
    WHERE m.restaurant_id = p_restaurant_id
      AND m.movement_type IN ('order_deduction', 'wastage', 'spoilage')
      AND m.created_at >= now() - interval '7 days'
    GROUP BY m.inventory_item_id, ii.name, ii.unit
    ORDER BY estimated_cost DESC, consumed_qty DESC
    LIMIT 8
  ) AS c;

  RETURN jsonb_build_object(
    'metrics', jsonb_build_object(
      'totalItems', v_total_items,
      'lowStockCount', v_low_stock_count,
      'outOfStockCount', v_out_of_stock_count,
      'totalValuation', v_total_valuation
    ),
    'alerts', v_alerts,
    'recentMovements', v_recent_movements,
    'consumption7d', v_consumption_7d
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 12. Explicit Ownership & Hardened Function Grants
-- ----------------------------------------------------------------------------
ALTER FUNCTION public.internal_convert_inventory_quantity(numeric, text, text) OWNER TO postgres;
ALTER FUNCTION public.handle_order_inventory_transition() OWNER TO postgres;
ALTER FUNCTION public.list_inventory_items(uuid, text, text, boolean) OWNER TO postgres;
ALTER FUNCTION public.create_inventory_item(uuid, text, text, text, text, numeric, numeric, numeric, text, text, boolean) OWNER TO postgres;
ALTER FUNCTION public.update_inventory_item(uuid, uuid, integer, text, text, text, numeric, numeric, text, text, boolean) OWNER TO postgres;
ALTER FUNCTION public.set_inventory_item_archived(uuid, uuid, integer, boolean) OWNER TO postgres;
ALTER FUNCTION public.record_inventory_movement(uuid, uuid, uuid, text, numeric, text, numeric) OWNER TO postgres;
ALTER FUNCTION public.get_menu_item_recipe(uuid, uuid) OWNER TO postgres;
ALTER FUNCTION public.save_menu_item_recipe(uuid, uuid, jsonb) OWNER TO postgres;
ALTER FUNCTION public.list_inventory_movements(uuid, uuid, text, integer) OWNER TO postgres;
ALTER FUNCTION public.get_inventory_dashboard_summary(uuid) OWNER TO postgres;

REVOKE ALL ON FUNCTION
  public.internal_convert_inventory_quantity(numeric, text, text),
  public.handle_order_inventory_transition(),
  public.list_inventory_items(uuid, text, text, boolean),
  public.create_inventory_item(uuid, text, text, text, text, numeric, numeric, numeric, text, text, boolean),
  public.update_inventory_item(uuid, uuid, integer, text, text, text, numeric, numeric, text, text, boolean),
  public.set_inventory_item_archived(uuid, uuid, integer, boolean),
  public.record_inventory_movement(uuid, uuid, uuid, text, numeric, text, numeric),
  public.get_menu_item_recipe(uuid, uuid),
  public.save_menu_item_recipe(uuid, uuid, jsonb),
  public.list_inventory_movements(uuid, uuid, text, integer),
  public.get_inventory_dashboard_summary(uuid)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.list_inventory_items(uuid, text, text, boolean),
  public.create_inventory_item(uuid, text, text, text, text, numeric, numeric, numeric, text, text, boolean),
  public.update_inventory_item(uuid, uuid, integer, text, text, text, numeric, numeric, text, text, boolean),
  public.set_inventory_item_archived(uuid, uuid, integer, boolean),
  public.record_inventory_movement(uuid, uuid, uuid, text, numeric, text, numeric),
  public.get_menu_item_recipe(uuid, uuid),
  public.save_menu_item_recipe(uuid, uuid, jsonb),
  public.list_inventory_movements(uuid, uuid, text, integer),
  public.get_inventory_dashboard_summary(uuid)
TO authenticated, service_role;
