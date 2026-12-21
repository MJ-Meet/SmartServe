-- ============================================================================
-- SmartServe — Migration 005: Menu Management, Variants, Modifiers & Storage
-- ============================================================================
-- Execution model:
--   ONE-TIME forward migration tracked by Supabase CLI migration history.
--   Explicit BEGIN/COMMIT statements are omitted so Supabase CLI wraps the
--   entire migration in a single transaction cleanly.
--
-- Prerequisites:
--   - Migrations 001, 002, 003, and 004 applied.
--   - Must execute as role "postgres" with BYPASSRLS or SUPERUSER capability.
--
-- Scope:
--   1. Menu domain tables with composite tenant foreign keys:
--      - public.menu_categories
--      - public.menu_items
--      - public.menu_item_variants (explicit per-variant price model)
--      - public.menu_modifier_groups
--      - public.menu_modifier_options
--      - public.menu_item_media
--      - public.menu_storage_policy_settings (internal, fail-closed)
--      - public.restaurant_menu_storage_quotas (internal, fail-closed)
--      - public.user_menu_upload_quotas (internal, fail-closed)
--   2. Extends public.restaurant_staff_audit_logs.action CHECK constraint for
--      menu lifecycle actions.
--   3. Updates public.update_restaurant_settings(...) to block currency changes
--      when any menu_items row exists (including archived items).
--   4. Updates public.get_restaurant_dashboard_summary(uuid) to include
--      authoritative menu summary metrics for Dashboard Readiness.
--   5. Creates private Supabase Storage bucket 'menu-images' and strict
--      tenant-scoped Storage RLS policies backed by upload reservations.
--   6. Adds hardened SECURITY DEFINER RPCs (owned by postgres,
--      SET search_path = '') for all menu category, item, variant, modifier,
--      bulk, currency-check, and media lifecycle operations.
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
      'Migration 005 must execute as role "postgres" (current_user is "%"). Aborting safely.',
      current_user
      USING ERRCODE = '42501';
  END IF;

  SELECT (r.rolsuper OR r.rolbypassrls)
  INTO v_can_bypass_rls
  FROM pg_catalog.pg_roles AS r
  WHERE r.rolname = 'postgres';

  IF COALESCE(v_can_bypass_rls, false) = false THEN
    RAISE EXCEPTION
      'Role "postgres" lacks BYPASSRLS/SUPERUSER capability required by Migration 005. Aborting safely.'
      USING ERRCODE = '42501';
  END IF;

  IF to_regclass('public.restaurants') IS NULL
     OR to_regclass('public.profiles') IS NULL
     OR to_regclass('public.restaurant_members') IS NULL
     OR to_regclass('public.restaurant_staff_audit_logs') IS NULL
     OR to_regprocedure('public.assert_eligible_auth_account(uuid, boolean)') IS NULL
     OR to_regprocedure('public.get_restaurant_dashboard_summary(uuid)') IS NULL
     OR to_regprocedure('public.update_restaurant_settings(uuid, integer, text, text, text, text, text, text, text, text, text, text, text, numeric)') IS NULL THEN
    RAISE EXCEPTION
      'Migrations 001 through 004 are required before applying Migration 005.'
      USING ERRCODE = '42P01';
  END IF;
END;
$$;

-- ----------------------------------------------------------------------------
-- 0B. Internal Currency-Lock Epoch Column on public.restaurants
-- ----------------------------------------------------------------------------
ALTER TABLE public.restaurants
  ADD COLUMN IF NOT EXISTS menu_currency_lock_version bigint NOT NULL DEFAULT 0;

-- ----------------------------------------------------------------------------
-- 1. Menu Categories Table
-- ----------------------------------------------------------------------------
CREATE TABLE public.menu_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text,
  sort_order integer NOT NULL DEFAULT 0,
  is_visible boolean NOT NULL DEFAULT true,
  is_archived boolean NOT NULL DEFAULT false,
  archived_at timestamptz,
  pre_archive_is_visible boolean,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_menu_categories_restaurant_id UNIQUE (restaurant_id, id),
  CONSTRAINT chk_menu_categories_name_len CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  CONSTRAINT chk_menu_categories_desc_len CHECK (
    description IS NULL OR char_length(btrim(description)) BETWEEN 1 AND 300
  ),
  CONSTRAINT chk_menu_categories_sort_order CHECK (sort_order >= 0),
  CONSTRAINT chk_menu_categories_version CHECK (version >= 1),
  CONSTRAINT chk_menu_categories_archive_consistency CHECK (
    (is_archived = false AND archived_at IS NULL AND pre_archive_is_visible IS NULL)
    OR (
      is_archived = true
      AND archived_at IS NOT NULL
      AND is_visible = false
      AND pre_archive_is_visible IS NOT NULL
    )
  )
);

CREATE UNIQUE INDEX uq_menu_categories_active_name
  ON public.menu_categories (restaurant_id, lower(btrim(name)))
  WHERE is_archived = false;

CREATE INDEX idx_menu_categories_restaurant_sort
  ON public.menu_categories (restaurant_id, is_archived, sort_order, name);

CREATE TRIGGER trg_01_menu_categories_updated_at
  BEFORE UPDATE ON public.menu_categories
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 2. Menu Items Table
-- ----------------------------------------------------------------------------
CREATE TABLE public.menu_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  category_id uuid NOT NULL,
  name text NOT NULL,
  description text,
  base_price numeric(12,2) NOT NULL,
  dietary_type text NOT NULL DEFAULT 'unspecified',
  allergens text[] NOT NULL DEFAULT '{}'::text[],
  prep_time_minutes integer,
  item_notes text,
  availability_status text NOT NULL DEFAULT 'available',
  is_visible boolean NOT NULL DEFAULT true,
  is_archived boolean NOT NULL DEFAULT false,
  archived_at timestamptz,
  pre_archive_is_visible boolean,
  sort_order integer NOT NULL DEFAULT 0,
  primary_media_id uuid,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_menu_items_restaurant_category
    FOREIGN KEY (restaurant_id, category_id)
    REFERENCES public.menu_categories(restaurant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT uq_menu_items_restaurant_id UNIQUE (restaurant_id, id),
  CONSTRAINT chk_menu_items_name_len CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  CONSTRAINT chk_menu_items_desc_len CHECK (
    description IS NULL OR char_length(btrim(description)) BETWEEN 1 AND 600
  ),
  CONSTRAINT chk_menu_items_base_price CHECK (base_price >= 0),
  CONSTRAINT chk_menu_items_dietary_type CHECK (
    dietary_type IN ('veg', 'non_veg', 'vegan', 'egg', 'unspecified')
  ),
  CONSTRAINT chk_menu_items_allergens_canonical CHECK (
    (array_ndims(allergens) IS NULL OR array_ndims(allergens) = 1)
    AND COALESCE(array_length(allergens, 1), 0) <= 12
    AND array_position(allergens, NULL) IS NULL
    AND allergens <@ ARRAY[
      'dairy',
      'nuts',
      'peanuts',
      'gluten',
      'soy',
      'eggs',
      'shellfish',
      'fish',
      'sesame',
      'mustard',
      'sulfites',
      'celery'
    ]::text[]
  ),
  CONSTRAINT chk_menu_items_prep_time CHECK (
    prep_time_minutes IS NULL OR (prep_time_minutes BETWEEN 1 AND 240)
  ),
  CONSTRAINT chk_menu_items_notes_len CHECK (
    item_notes IS NULL OR char_length(btrim(item_notes)) BETWEEN 1 AND 250
  ),
  CONSTRAINT chk_menu_items_availability CHECK (
    availability_status IN ('available', 'unavailable')
  ),
  CONSTRAINT chk_menu_items_sort_order CHECK (sort_order >= 0),
  CONSTRAINT chk_menu_items_version CHECK (version >= 1),
  CONSTRAINT chk_menu_items_archive_consistency CHECK (
    (is_archived = false AND archived_at IS NULL AND pre_archive_is_visible IS NULL)
    OR (
      is_archived = true
      AND archived_at IS NOT NULL
      AND is_visible = false
      AND pre_archive_is_visible IS NOT NULL
    )
  )
);

CREATE UNIQUE INDEX uq_menu_items_active_category_name
  ON public.menu_items (restaurant_id, category_id, lower(btrim(name)))
  WHERE is_archived = false;

CREATE INDEX idx_menu_items_restaurant_listing
  ON public.menu_items (restaurant_id, is_archived, category_id, availability_status, sort_order, name);

CREATE INDEX idx_menu_items_restaurant_ready
  ON public.menu_items (restaurant_id)
  WHERE is_archived = false AND is_visible = true AND availability_status = 'available';

CREATE TRIGGER trg_01_menu_items_updated_at
  BEFORE UPDATE ON public.menu_items
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 3. Menu Item Variants Table (Explicit Per-Variant Price Model)
-- ----------------------------------------------------------------------------
CREATE TABLE public.menu_item_variants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL,
  item_id uuid NOT NULL,
  label text NOT NULL,
  price numeric(12,2) NOT NULL,
  is_available boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_menu_variants_restaurant_item
    FOREIGN KEY (restaurant_id, item_id)
    REFERENCES public.menu_items(restaurant_id, id)
    ON DELETE CASCADE,
  CONSTRAINT chk_menu_variants_label_len CHECK (char_length(btrim(label)) BETWEEN 1 AND 60),
  CONSTRAINT chk_menu_variants_price CHECK (price >= 0),
  CONSTRAINT chk_menu_variants_sort_order CHECK (sort_order >= 0),
  CONSTRAINT chk_menu_variants_version CHECK (version >= 1)
);

CREATE UNIQUE INDEX uq_menu_item_variants_label
  ON public.menu_item_variants (restaurant_id, item_id, lower(btrim(label)));

CREATE INDEX idx_menu_item_variants_item_sort
  ON public.menu_item_variants (restaurant_id, item_id, sort_order);

CREATE TRIGGER trg_01_menu_item_variants_updated_at
  BEFORE UPDATE ON public.menu_item_variants
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 4. Menu Modifier Groups & Options
-- ----------------------------------------------------------------------------
CREATE TABLE public.menu_modifier_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL,
  item_id uuid NOT NULL,
  name text NOT NULL,
  min_selections integer NOT NULL DEFAULT 0,
  max_selections integer NOT NULL DEFAULT 1,
  is_required boolean NOT NULL DEFAULT false,
  is_available boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_menu_mod_groups_restaurant_item
    FOREIGN KEY (restaurant_id, item_id)
    REFERENCES public.menu_items(restaurant_id, id)
    ON DELETE CASCADE,
  CONSTRAINT uq_menu_mod_groups_restaurant_id UNIQUE (restaurant_id, id),
  CONSTRAINT chk_menu_mod_groups_name_len CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  CONSTRAINT chk_menu_mod_groups_bounds CHECK (
    min_selections >= 0
    AND max_selections >= 1
    AND max_selections >= min_selections
  ),
  CONSTRAINT chk_menu_mod_groups_required_consistency CHECK (
    (is_required = false AND min_selections = 0)
    OR (is_required = true AND min_selections >= 1)
  ),
  CONSTRAINT chk_menu_mod_groups_sort_order CHECK (sort_order >= 0),
  CONSTRAINT chk_menu_mod_groups_version CHECK (version >= 1)
);

CREATE UNIQUE INDEX uq_menu_modifier_groups_item_name
  ON public.menu_modifier_groups (restaurant_id, item_id, lower(btrim(name)));

CREATE INDEX idx_menu_modifier_groups_item_sort
  ON public.menu_modifier_groups (restaurant_id, item_id, sort_order);

CREATE TRIGGER trg_01_menu_modifier_groups_updated_at
  BEFORE UPDATE ON public.menu_modifier_groups
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE public.menu_modifier_options (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL,
  group_id uuid NOT NULL,
  name text NOT NULL,
  additional_price numeric(12,2) NOT NULL DEFAULT 0,
  is_available boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_menu_mod_options_restaurant_group
    FOREIGN KEY (restaurant_id, group_id)
    REFERENCES public.menu_modifier_groups(restaurant_id, id)
    ON DELETE CASCADE,
  CONSTRAINT chk_menu_mod_options_name_len CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  CONSTRAINT chk_menu_mod_options_price CHECK (additional_price >= 0),
  CONSTRAINT chk_menu_mod_options_sort_order CHECK (sort_order >= 0)
);

CREATE UNIQUE INDEX uq_menu_modifier_options_group_name
  ON public.menu_modifier_options (restaurant_id, group_id, lower(btrim(name)));

CREATE INDEX idx_menu_modifier_options_group_sort
  ON public.menu_modifier_options (restaurant_id, group_id, sort_order);

CREATE TRIGGER trg_01_menu_modifier_options_updated_at
  BEFORE UPDATE ON public.menu_modifier_options
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 5. Menu Item Media Lifecycle & Durable Storage Quotas
-- ----------------------------------------------------------------------------
CREATE TABLE public.menu_item_media (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL,
  item_id uuid NOT NULL,
  bucket_id text NOT NULL DEFAULT 'menu-images',
  object_path text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'reserved',
  mime_type text NOT NULL DEFAULT 'image/webp',
  byte_size integer,
  width integer,
  height integer,
  content_sha256 text,
  reserved_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '15 minutes'),
  attached_at timestamptz,
  deletion_requested_at timestamptz,
  deleted_at timestamptz,
  failure_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_menu_media_restaurant_item
    FOREIGN KEY (restaurant_id, item_id)
    REFERENCES public.menu_items(restaurant_id, id)
    ON DELETE CASCADE,
  CONSTRAINT uq_menu_media_restaurant_item_id UNIQUE (restaurant_id, item_id, id),
  CONSTRAINT chk_menu_media_bucket CHECK (bucket_id = 'menu-images'),
  CONSTRAINT chk_menu_media_object_path CHECK (
    object_path = (restaurant_id::text || '/' || item_id::text || '/' || id::text || '.webp')
  ),
  CONSTRAINT chk_menu_media_status CHECK (
    status IN ('reserved', 'uploaded', 'attached', 'deletion_pending', 'failed', 'expired', 'deleted')
  ),
  CONSTRAINT chk_menu_media_mime CHECK (mime_type = 'image/webp'),
  CONSTRAINT chk_menu_media_bytes CHECK (byte_size IS NULL OR (byte_size > 0 AND byte_size <= 5242880)),
  CONSTRAINT chk_menu_media_dimensions CHECK (
    (width IS NULL AND height IS NULL)
    OR (width BETWEEN 1 AND 4096 AND height BETWEEN 1 AND 4096)
  ),
  CONSTRAINT chk_menu_media_sha256 CHECK (
    content_sha256 IS NULL OR content_sha256 ~ '^[0-9a-f]{64}$'
  )
);

CREATE INDEX idx_menu_item_media_item_status
  ON public.menu_item_media (restaurant_id, item_id, status);

CREATE INDEX idx_menu_item_media_cleanup
  ON public.menu_item_media (restaurant_id, status, expires_at)
  WHERE status IN ('reserved', 'deletion_pending', 'failed', 'expired');

CREATE TRIGGER trg_01_menu_item_media_updated_at
  BEFORE UPDATE ON public.menu_item_media
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.menu_items
  ADD CONSTRAINT fk_menu_items_primary_media
  FOREIGN KEY (restaurant_id, id, primary_media_id)
  REFERENCES public.menu_item_media(restaurant_id, item_id, id)
  DEFERRABLE INITIALLY DEFERRED;

-- Internal fail-closed storage policy & quota tables
CREATE TABLE public.menu_storage_policy_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton = true),
  max_image_bytes integer NOT NULL DEFAULT 5242880 CHECK (max_image_bytes > 0),
  max_active_images_per_restaurant integer NOT NULL DEFAULT 250 CHECK (max_active_images_per_restaurant >= 1),
  max_total_storage_bytes_per_restaurant bigint NOT NULL DEFAULT 104857600 CHECK (max_total_storage_bytes_per_restaurant > 0),
  max_pending_reservations_per_restaurant integer NOT NULL DEFAULT 20 CHECK (max_pending_reservations_per_restaurant >= 1),
  max_uploads_per_user_window integer NOT NULL DEFAULT 30 CHECK (max_uploads_per_user_window >= 1),
  upload_window_seconds integer NOT NULL DEFAULT 3600 CHECK (upload_window_seconds >= 60),
  reservation_ttl_seconds integer NOT NULL DEFAULT 900 CHECK (reservation_ttl_seconds >= 60),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.menu_storage_policy_settings (singleton) VALUES (true);

CREATE TRIGGER trg_01_menu_storage_policy_settings_updated_at
  BEFORE UPDATE ON public.menu_storage_policy_settings
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE public.restaurant_menu_storage_quotas (
  restaurant_id uuid PRIMARY KEY REFERENCES public.restaurants(id) ON DELETE CASCADE,
  active_image_count integer NOT NULL DEFAULT 0 CHECK (active_image_count >= 0),
  total_storage_bytes bigint NOT NULL DEFAULT 0 CHECK (total_storage_bytes >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_01_restaurant_menu_storage_quotas_updated_at
  BEFORE UPDATE ON public.restaurant_menu_storage_quotas
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE public.user_menu_upload_quotas (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  window_started_at timestamptz NOT NULL DEFAULT now(),
  window_upload_count integer NOT NULL DEFAULT 0 CHECK (window_upload_count >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_01_user_menu_upload_quotas_updated_at
  BEFORE UPDATE ON public.user_menu_upload_quotas
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 6. Extend Audit Log Schema & Actions for Menu Operations (DB-04)
-- ----------------------------------------------------------------------------
ALTER TABLE public.restaurant_staff_audit_logs
  ADD COLUMN IF NOT EXISTS target_menu_item_id uuid,
  ADD COLUMN IF NOT EXISTS previous_availability_status text,
  ADD COLUMN IF NOT EXISTS new_availability_status text;

ALTER TABLE public.restaurant_staff_audit_logs
  DROP CONSTRAINT IF EXISTS fk_staff_audit_logs_restaurant_menu_item;

ALTER TABLE public.restaurant_staff_audit_logs
  ADD CONSTRAINT fk_staff_audit_logs_restaurant_menu_item
  FOREIGN KEY (restaurant_id, target_menu_item_id)
  REFERENCES public.menu_items(restaurant_id, id)
  ON DELETE SET NULL (target_menu_item_id);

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
      'menu_item_media_removed'
    )
  );

ALTER TABLE public.restaurant_staff_audit_logs
  DROP CONSTRAINT IF EXISTS chk_staff_audit_availability_fields;

ALTER TABLE public.restaurant_staff_audit_logs
  ADD CONSTRAINT chk_staff_audit_availability_fields CHECK (
    (
      action = 'menu_item_availability_changed'
      AND previous_availability_status IN ('available', 'unavailable')
      AND new_availability_status IN ('available', 'unavailable')
      AND previous_availability_status <> new_availability_status
    )
    OR (
      action <> 'menu_item_availability_changed'
      AND previous_availability_status IS NULL
      AND new_availability_status IS NULL
    )
  );

-- ----------------------------------------------------------------------------
-- 7. Internal Currency Minor-Unit & Admin Authorization Helpers
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_currency_decimal_scale(p_currency text)
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE UPPER(COALESCE(p_currency, ''))
    WHEN 'JPY' THEN 0
    ELSE 2
  END;
$$;

ALTER FUNCTION public.get_currency_decimal_scale(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_currency_decimal_scale(text) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.assert_valid_menu_price(
  p_price numeric,
  p_currency text
)
RETURNS numeric
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_scale integer;
  v_rounded numeric(12,2);
BEGIN
  IF p_price IS NULL OR p_price < 0 OR p_price > 9999999.99 THEN
    RAISE EXCEPTION 'Invalid menu price'
      USING ERRCODE = '22023', HINT = 'INVALID_MENU_PRICE';
  END IF;

  v_scale := public.get_currency_decimal_scale(p_currency);
  v_rounded := round(p_price, 2);

  IF v_scale = 0 AND v_rounded <> trunc(v_rounded) THEN
    RAISE EXCEPTION 'Currency % does not permit fractional decimal units', p_currency
      USING ERRCODE = '22023', HINT = 'INVALID_CURRENCY_PRECISION';
  END IF;

  RETURN round(v_rounded, v_scale)::numeric(12,2);
END;
$$;

ALTER FUNCTION public.assert_valid_menu_price(numeric, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.assert_valid_menu_price(numeric, text) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.assert_restaurant_menu_admin(
  p_restaurant_id uuid,
  p_lock_restaurant boolean DEFAULT false
)
RETURNS TABLE (
  actor_user_id uuid,
  actor_role text,
  restaurant_currency text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_profile_active boolean;
  v_restaurant_active boolean;
  v_currency text;
  v_role text;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'Restaurant ID is required'
      USING ERRCODE = '22023', HINT = 'VALIDATION_ERROR';
  END IF;

  PERFORM public.assert_eligible_auth_account(v_uid, true);

  SELECT p.is_active
  INTO v_profile_active
  FROM public.profiles AS p
  WHERE p.id = v_uid;

  IF v_profile_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Active profile required'
      USING ERRCODE = '42501', HINT = 'PROFILE_DEACTIVATED';
  END IF;

  -- Pre-lock tenant membership & role check prevents cross-tenant restaurant UUID
  -- existence/status probing and prevents unauthorized cross-tenant row locks (DB-02).
  SELECT rm.role
  INTO v_role
  FROM public.restaurant_members AS rm
  WHERE rm.restaurant_id = p_restaurant_id
    AND rm.user_id = v_uid
    AND rm.is_active = true;

  IF v_role IS NULL OR v_role NOT IN ('owner', 'manager') THEN
    RAISE EXCEPTION 'Owner or manager permission required'
      USING ERRCODE = '42501', HINT = 'INSUFFICIENT_ROLE';
  END IF;

  IF p_lock_restaurant THEN
    SELECT r.is_active, r.currency
    INTO v_restaurant_active, v_currency
    FROM public.restaurants AS r
    WHERE r.id = p_restaurant_id
    FOR UPDATE;
  ELSE
    SELECT r.is_active, r.currency
    INTO v_restaurant_active, v_currency
    FROM public.restaurants AS r
    WHERE r.id = p_restaurant_id;
  END IF;

  IF v_restaurant_active IS NULL THEN
    RAISE EXCEPTION 'Owner or manager permission required'
      USING ERRCODE = '42501', HINT = 'INSUFFICIENT_ROLE';
  END IF;

  IF p_lock_restaurant THEN
    -- Re-verify account, profile, and active admin role after acquiring the restaurant lock.
    PERFORM public.assert_eligible_auth_account(v_uid, true);

    SELECT p.is_active
    INTO v_profile_active
    FROM public.profiles AS p
    WHERE p.id = v_uid;

    IF v_profile_active IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Active profile required'
        USING ERRCODE = '42501', HINT = 'PROFILE_DEACTIVATED';
    END IF;

    SELECT rm.role
    INTO v_role
    FROM public.restaurant_members AS rm
    WHERE rm.restaurant_id = p_restaurant_id
      AND rm.user_id = v_uid
      AND rm.is_active = true;

    IF v_role IS NULL OR v_role NOT IN ('owner', 'manager') THEN
      RAISE EXCEPTION 'Owner or manager permission required'
        USING ERRCODE = '42501', HINT = 'INSUFFICIENT_ROLE';
    END IF;
  END IF;

  IF v_restaurant_active = false THEN
    RAISE EXCEPTION 'Restaurant is inactive'
      USING ERRCODE = '42501', HINT = 'RESTAURANT_INACTIVE';
  END IF;

  RETURN QUERY SELECT v_uid, v_role, v_currency;
END;
$$;

ALTER FUNCTION public.assert_restaurant_menu_admin(uuid, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.assert_restaurant_menu_admin(uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;

-- Narrowly scoped menu-read authorization helper (auth + active profile + active restaurant + owner/manager)
CREATE OR REPLACE FUNCTION public.is_eligible_menu_admin(
  p_restaurant_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF p_restaurant_id IS NULL OR v_uid IS NULL THEN
    RETURN false;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM auth.users AS u
    WHERE u.id = v_uid
      AND u.deleted_at IS NULL
      AND (u.banned_until IS NULL OR u.banned_until <= now())
      AND u.email_confirmed_at IS NOT NULL
  ) THEN
    RETURN false;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.profiles AS p
    WHERE p.id = v_uid
      AND p.is_active = true
  ) THEN
    RETURN false;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.restaurants AS r
    WHERE r.id = p_restaurant_id
      AND r.is_active = true
  ) THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.restaurant_members AS rm
    WHERE rm.restaurant_id = p_restaurant_id
      AND rm.user_id = v_uid
      AND rm.is_active = true
      AND rm.role IN ('owner', 'manager')
  );
END;
$$;

ALTER FUNCTION public.is_eligible_menu_admin(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.is_eligible_menu_admin(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_eligible_menu_admin(uuid) TO authenticated;

-- Internal trusted actor verification for service_role-only media publication RPCs
CREATE OR REPLACE FUNCTION public.internal_assert_menu_admin_actor(
  p_restaurant_id uuid,
  p_actor_user_id uuid,
  p_lock_restaurant boolean DEFAULT false
)
RETURNS TABLE (
  actor_user_id uuid,
  actor_role text,
  restaurant_currency text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_profile_active boolean;
  v_restaurant_active boolean;
  v_currency text;
  v_role text;
BEGIN
  IF p_restaurant_id IS NULL OR p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'Restaurant ID and actor user ID are required'
      USING ERRCODE = '22023', HINT = 'VALIDATION_ERROR';
  END IF;

  PERFORM public.assert_eligible_auth_account(p_actor_user_id, true);

  SELECT p.is_active
  INTO v_profile_active
  FROM public.profiles AS p
  WHERE p.id = p_actor_user_id;

  IF v_profile_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Active profile required'
      USING ERRCODE = '42501', HINT = 'PROFILE_DEACTIVATED';
  END IF;

  SELECT rm.role
  INTO v_role
  FROM public.restaurant_members AS rm
  WHERE rm.restaurant_id = p_restaurant_id
    AND rm.user_id = p_actor_user_id
    AND rm.is_active = true;

  IF v_role IS NULL OR v_role NOT IN ('owner', 'manager') THEN
    RAISE EXCEPTION 'Owner or manager permission required'
      USING ERRCODE = '42501', HINT = 'INSUFFICIENT_ROLE';
  END IF;

  IF p_lock_restaurant THEN
    SELECT r.is_active, r.currency
    INTO v_restaurant_active, v_currency
    FROM public.restaurants AS r
    WHERE r.id = p_restaurant_id
    FOR UPDATE;
  ELSE
    SELECT r.is_active, r.currency
    INTO v_restaurant_active, v_currency
    FROM public.restaurants AS r
    WHERE r.id = p_restaurant_id;
  END IF;

  IF v_restaurant_active IS NULL THEN
    RAISE EXCEPTION 'Owner or manager permission required'
      USING ERRCODE = '42501', HINT = 'INSUFFICIENT_ROLE';
  END IF;

  IF p_lock_restaurant THEN
    PERFORM public.assert_eligible_auth_account(p_actor_user_id, true);

    SELECT p.is_active
    INTO v_profile_active
    FROM public.profiles AS p
    WHERE p.id = p_actor_user_id;

    IF v_profile_active IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Active profile required'
        USING ERRCODE = '42501', HINT = 'PROFILE_DEACTIVATED';
    END IF;

    SELECT rm.role
    INTO v_role
    FROM public.restaurant_members AS rm
    WHERE rm.restaurant_id = p_restaurant_id
      AND rm.user_id = p_actor_user_id
      AND rm.is_active = true;

    IF v_role IS NULL OR v_role NOT IN ('owner', 'manager') THEN
      RAISE EXCEPTION 'Owner or manager permission required'
        USING ERRCODE = '42501', HINT = 'INSUFFICIENT_ROLE';
    END IF;
  END IF;

  IF v_restaurant_active = false THEN
    RAISE EXCEPTION 'Restaurant is inactive'
      USING ERRCODE = '42501', HINT = 'RESTAURANT_INACTIVE';
  END IF;

  RETURN QUERY SELECT p_actor_user_id, v_role, v_currency;
END;
$$;

ALTER FUNCTION public.internal_assert_menu_admin_actor(uuid, uuid, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.internal_assert_menu_admin_actor(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 8. Forward-Updated Phase 3 RPCs (Currency-Change Guard & Menu Readiness)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_restaurant_dashboard_summary(
  p_restaurant_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_actor_role text;
  v_restaurant public.restaurants%ROWTYPE;
  v_profile_active boolean;
  v_active_team_count integer;
  v_owner_count integer;
  v_manager_count integer;
  v_kitchen_count integer;
  v_waiter_count integer;
  v_revoked_count integer;
  v_pending_invitations_count integer;
  v_active_categories_count integer;
  v_active_items_count integer;
  v_available_items_count integer;
  v_unavailable_items_count integer;
  v_archived_items_count integer;
  v_valid_ready_items_count integer;
  v_recent_activity jsonb;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'Restaurant ID is required'
      USING ERRCODE = '22023';
  END IF;

  PERFORM public.assert_eligible_auth_account(v_uid, true);

  SELECT p.is_active
  INTO v_profile_active
  FROM public.profiles AS p
  WHERE p.id = v_uid;

  IF v_profile_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Active user profile is required'
      USING ERRCODE = '42501', HINT = 'PROFILE_DEACTIVATED';
  END IF;

  SELECT rm.role
  INTO v_actor_role
  FROM public.restaurant_members AS rm
  WHERE rm.restaurant_id = p_restaurant_id
    AND rm.user_id = v_uid
    AND rm.is_active = true;

  IF v_actor_role IS NULL OR v_actor_role NOT IN ('owner', 'manager') THEN
    RAISE EXCEPTION 'Owner or manager access is required'
      USING ERRCODE = '42501', HINT = 'INSUFFICIENT_ROLE';
  END IF;

  SELECT *
  INTO v_restaurant
  FROM public.restaurants AS r
  WHERE r.id = p_restaurant_id;

  IF v_restaurant.id IS NULL THEN
    RAISE EXCEPTION 'Owner or manager access is required'
      USING ERRCODE = '42501', HINT = 'INSUFFICIENT_ROLE';
  END IF;

  IF v_restaurant.is_active = false THEN
    RAISE EXCEPTION 'Restaurant is currently inactive'
      USING ERRCODE = '42501', HINT = 'RESTAURANT_INACTIVE';
  END IF;

  SELECT
    count(*) FILTER (WHERE rm.is_active = true)::integer,
    count(*) FILTER (WHERE rm.is_active = true AND rm.role = 'owner')::integer,
    count(*) FILTER (WHERE rm.is_active = true AND rm.role = 'manager')::integer,
    count(*) FILTER (WHERE rm.is_active = true AND rm.role = 'kitchen')::integer,
    count(*) FILTER (WHERE rm.is_active = true AND rm.role = 'waiter')::integer,
    count(*) FILTER (WHERE rm.is_active = false)::integer
  INTO
    v_active_team_count,
    v_owner_count,
    v_manager_count,
    v_kitchen_count,
    v_waiter_count,
    v_revoked_count
  FROM public.restaurant_members AS rm
  WHERE rm.restaurant_id = p_restaurant_id;

  SELECT count(*)::integer
  INTO v_pending_invitations_count
  FROM public.restaurant_invitations AS ri
  WHERE ri.restaurant_id = p_restaurant_id
    AND ri.accepted_at IS NULL
    AND ri.revoked_at IS NULL
    AND ri.superseded_at IS NULL
    AND ri.expires_at > now();

  SELECT count(*)::integer
  INTO v_active_categories_count
  FROM public.menu_categories AS mc
  WHERE mc.restaurant_id = p_restaurant_id
    AND mc.is_archived = false;

  SELECT
    count(*) FILTER (WHERE mi.is_archived = false)::integer,
    count(*) FILTER (WHERE mi.is_archived = false AND mi.availability_status = 'available')::integer,
    count(*) FILTER (WHERE mi.is_archived = false AND mi.availability_status = 'unavailable')::integer,
    count(*) FILTER (WHERE mi.is_archived = true)::integer,
    count(*) FILTER (
      WHERE mi.is_archived = false
        AND mi.is_visible = true
        AND mi.availability_status = 'available'
        AND mc.is_archived = false
        AND mc.is_visible = true
        AND mi.base_price >= 0
        AND (
          NOT EXISTS (
            SELECT 1
            FROM public.menu_item_variants AS mv
            WHERE mv.restaurant_id = p_restaurant_id
              AND mv.item_id = mi.id
          )
          OR EXISTS (
            SELECT 1
            FROM public.menu_item_variants AS mv
            WHERE mv.restaurant_id = p_restaurant_id
              AND mv.item_id = mi.id
              AND mv.is_available = true
          )
        )
        AND NOT EXISTS (
          SELECT 1
          FROM public.menu_modifier_groups AS mg
          WHERE mg.restaurant_id = p_restaurant_id
            AND mg.item_id = mi.id
            AND mg.is_required = true
            AND mg.is_available = true
            AND (
              SELECT count(*)
              FROM public.menu_modifier_options AS mo
              WHERE mo.restaurant_id = p_restaurant_id
                AND mo.group_id = mg.id
                AND mo.is_available = true
            ) < mg.min_selections
        )
    )::integer
  INTO
    v_active_items_count,
    v_available_items_count,
    v_unavailable_items_count,
    v_archived_items_count,
    v_valid_ready_items_count
  FROM public.menu_items AS mi
  JOIN public.menu_categories AS mc
    ON mc.restaurant_id = mi.restaurant_id
   AND mc.id = mi.category_id
  WHERE mi.restaurant_id = p_restaurant_id;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', sub.id,
        'action', sub.action,
        'actorName', sub.actor_name,
        'targetName', sub.target_name,
        'previousRole', sub.previous_role,
        'newRole', sub.new_role,
        'targetMenuItemId', sub.target_menu_item_id,
        'previousAvailability', sub.previous_availability_status,
        'newAvailability', sub.new_availability_status,
        'createdAt', sub.created_at
      )
      ORDER BY sub.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_recent_activity
  FROM (
    SELECT
      al.id,
      al.action,
      COALESCE(ap.full_name, 'Team administrator') AS actor_name,
      tp.full_name AS target_name,
      al.previous_role,
      al.new_role,
      al.target_menu_item_id,
      al.previous_availability_status,
      al.new_availability_status,
      al.created_at
    FROM public.restaurant_staff_audit_logs AS al
    LEFT JOIN public.profiles AS ap ON ap.id = al.actor_user_id
    LEFT JOIN public.profiles AS tp ON tp.id = al.target_user_id
    WHERE al.restaurant_id = p_restaurant_id
    ORDER BY al.created_at DESC
    LIMIT 8
  ) AS sub;

  RETURN jsonb_build_object(
    'callerRole', v_actor_role,
    'restaurant', jsonb_build_object(
      'id', v_restaurant.id,
      'name', v_restaurant.name,
      'slug', v_restaurant.slug,
      'description', v_restaurant.description,
      'contactEmail', v_restaurant.contact_email,
      'contactPhone', v_restaurant.contact_phone,
      'address', jsonb_build_object(
        'line1', v_restaurant.address_line1,
        'city', v_restaurant.address_city,
        'state', v_restaurant.address_state,
        'postalCode', v_restaurant.address_postal_code,
        'country', v_restaurant.address_country
      ),
      'currency', v_restaurant.currency,
      'timezone', v_restaurant.timezone,
      'taxRatePercent', v_restaurant.tax_rate_percent,
      'settingsVersion', v_restaurant.settings_version,
      'isActive', v_restaurant.is_active,
      'createdAt', v_restaurant.created_at,
      'updatedAt', v_restaurant.updated_at
    ),
    'metrics', jsonb_build_object(
      'activeTeamCount', v_active_team_count,
      'ownerCount', v_owner_count,
      'managerCount', v_manager_count,
      'kitchenCount', v_kitchen_count,
      'waiterCount', v_waiter_count,
      'revokedMemberCount', v_revoked_count,
      'pendingInvitationsCount', v_pending_invitations_count,
      'activeCategoriesCount', v_active_categories_count,
      'activeMenuItemsCount', v_active_items_count,
      'availableMenuItemsCount', v_available_items_count,
      'unavailableMenuItemsCount', v_unavailable_items_count,
      'archivedMenuItemsCount', v_archived_items_count,
      'validReadyMenuItemsCount', v_valid_ready_items_count
    ),
    'recentActivity', v_recent_activity
  );
END;
$$;

-- Exact PostgreSQL-aggregated menu summary (no PostgREST row-limit truncation)
CREATE OR REPLACE FUNCTION public.get_restaurant_menu_summary(
  p_restaurant_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin record;
  v_restaurant public.restaurants%ROWTYPE;
  v_active_categories integer;
  v_archived_categories integer;
  v_active_items integer;
  v_available_items integer;
  v_unavailable_items integer;
  v_archived_items integer;
  v_total_items integer;
  v_valid_ready_items integer;
  v_category_counts jsonb;
BEGIN
  SELECT * INTO v_admin FROM public.assert_restaurant_menu_admin(p_restaurant_id, false);

  SELECT *
  INTO v_restaurant
  FROM public.restaurants AS r
  WHERE r.id = p_restaurant_id;

  SELECT
    count(*) FILTER (WHERE mc.is_archived = false)::integer,
    count(*) FILTER (WHERE mc.is_archived = true)::integer
  INTO v_active_categories, v_archived_categories
  FROM public.menu_categories AS mc
  WHERE mc.restaurant_id = p_restaurant_id;

  SELECT
    count(*) FILTER (WHERE mi.is_archived = false)::integer,
    count(*) FILTER (WHERE mi.is_archived = false AND mi.availability_status = 'available')::integer,
    count(*) FILTER (WHERE mi.is_archived = false AND mi.availability_status = 'unavailable')::integer,
    count(*) FILTER (WHERE mi.is_archived = true)::integer,
    count(*)::integer,
    count(*) FILTER (
      WHERE mi.is_archived = false
        AND mi.is_visible = true
        AND mi.availability_status = 'available'
        AND mc.is_archived = false
        AND mc.is_visible = true
        AND mi.base_price >= 0
        AND (
          NOT EXISTS (
            SELECT 1
            FROM public.menu_item_variants AS mv
            WHERE mv.restaurant_id = p_restaurant_id
              AND mv.item_id = mi.id
          )
          OR EXISTS (
            SELECT 1
            FROM public.menu_item_variants AS mv
            WHERE mv.restaurant_id = p_restaurant_id
              AND mv.item_id = mi.id
              AND mv.is_available = true
          )
        )
        AND NOT EXISTS (
          SELECT 1
          FROM public.menu_modifier_groups AS mg
          WHERE mg.restaurant_id = p_restaurant_id
            AND mg.item_id = mi.id
            AND mg.is_required = true
            AND mg.is_available = true
            AND (
              SELECT count(*)
              FROM public.menu_modifier_options AS mo
              WHERE mo.restaurant_id = p_restaurant_id
                AND mo.group_id = mg.id
                AND mo.is_available = true
            ) < mg.min_selections
        )
    )::integer
  INTO
    v_active_items,
    v_available_items,
    v_unavailable_items,
    v_archived_items,
    v_total_items,
    v_valid_ready_items
  FROM public.menu_items AS mi
  JOIN public.menu_categories AS mc
    ON mc.restaurant_id = mi.restaurant_id
   AND mc.id = mi.category_id
  WHERE mi.restaurant_id = p_restaurant_id;

  SELECT COALESCE(jsonb_object_agg(sub.category_id::text, sub.cnt), '{}'::jsonb)
  INTO v_category_counts
  FROM (
    SELECT mi.category_id, count(*)::integer AS cnt
    FROM public.menu_items AS mi
    WHERE mi.restaurant_id = p_restaurant_id
      AND mi.is_archived = false
    GROUP BY mi.category_id
  ) AS sub;

  RETURN jsonb_build_object(
    'restaurant', jsonb_build_object(
      'id', v_restaurant.id,
      'name', v_restaurant.name,
      'slug', v_restaurant.slug,
      'currency', v_restaurant.currency,
      'decimalScale', public.get_currency_decimal_scale(v_restaurant.currency)
    ),
    'summary', jsonb_build_object(
      'activeCategoriesCount', COALESCE(v_active_categories, 0),
      'archivedCategoriesCount', COALESCE(v_archived_categories, 0),
      'activeItemsCount', COALESCE(v_active_items, 0),
      'availableItemsCount', COALESCE(v_available_items, 0),
      'unavailableItemsCount', COALESCE(v_unavailable_items, 0),
      'archivedItemsCount', COALESCE(v_archived_items, 0),
      'totalItemsEverCreated', COALESCE(v_total_items, 0),
      'validReadyItemsCount', COALESCE(v_valid_ready_items, 0),
      'currencyLocked', COALESCE(v_total_items, 0) > 0,
      'categoryActiveCounts', v_category_counts
    )
  );
END;
$$;

ALTER FUNCTION public.get_restaurant_menu_summary(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_restaurant_menu_summary(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_restaurant_menu_summary(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.update_restaurant_settings(
  p_restaurant_id uuid,
  p_expected_settings_version integer,
  p_name text,
  p_description text,
  p_contact_email text,
  p_contact_phone text,
  p_address_line1 text,
  p_address_city text,
  p_address_state text,
  p_address_postal_code text,
  p_address_country text,
  p_currency text,
  p_timezone text,
  p_tax_rate_percent numeric
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_actor_role text;
  v_profile_active boolean;
  v_restaurant public.restaurants%ROWTYPE;
  v_updated public.restaurants%ROWTYPE;
  v_name text;
  v_description text;
  v_contact_email text;
  v_contact_phone text;
  v_line1 text;
  v_city text;
  v_state text;
  v_postal text;
  v_country text;
  v_currency text;
  v_timezone text;
  v_tax numeric(5,2);
  v_has_menu_items boolean;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'Restaurant ID is required'
      USING ERRCODE = '22023';
  END IF;

  IF p_expected_settings_version IS NULL OR p_expected_settings_version < 1 THEN
    RAISE EXCEPTION 'A valid expected settings version is required'
      USING ERRCODE = '22023';
  END IF;

  PERFORM public.assert_eligible_auth_account(v_uid, true);

  SELECT p.is_active
  INTO v_profile_active
  FROM public.profiles AS p
  WHERE p.id = v_uid;

  IF v_profile_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Active user profile is required'
      USING ERRCODE = '42501', HINT = 'PROFILE_DEACTIVATED';
  END IF;

  SELECT rm.role
  INTO v_actor_role
  FROM public.restaurant_members AS rm
  WHERE rm.restaurant_id = p_restaurant_id
    AND rm.user_id = v_uid
    AND rm.is_active = true;

  IF v_actor_role IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'Only an active restaurant owner may update restaurant settings'
      USING ERRCODE = '42501', HINT = 'INSUFFICIENT_ROLE';
  END IF;

  SELECT *
  INTO v_restaurant
  FROM public.restaurants AS r
  WHERE r.id = p_restaurant_id
  FOR UPDATE;

  IF v_restaurant.id IS NULL THEN
    RAISE EXCEPTION 'Only an active restaurant owner may update restaurant settings'
      USING ERRCODE = '42501', HINT = 'INSUFFICIENT_ROLE';
  END IF;

  PERFORM public.assert_eligible_auth_account(v_uid, true);

  SELECT p.is_active
  INTO v_profile_active
  FROM public.profiles AS p
  WHERE p.id = v_uid;

  IF v_profile_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Active user profile is required'
      USING ERRCODE = '42501', HINT = 'PROFILE_DEACTIVATED';
  END IF;

  SELECT rm.role
  INTO v_actor_role
  FROM public.restaurant_members AS rm
  WHERE rm.restaurant_id = p_restaurant_id
    AND rm.user_id = v_uid
    AND rm.is_active = true;

  IF v_actor_role IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'Only an active restaurant owner may update restaurant settings'
      USING ERRCODE = '42501', HINT = 'INSUFFICIENT_ROLE';
  END IF;

  IF v_restaurant.is_active = false THEN
    RAISE EXCEPTION 'Restaurant is currently inactive'
      USING ERRCODE = '42501', HINT = 'RESTAURANT_INACTIVE';
  END IF;

  IF v_restaurant.settings_version <> p_expected_settings_version THEN
    RAISE EXCEPTION 'Restaurant settings were updated by another session'
      USING ERRCODE = 'P0001', HINT = 'SETTINGS_VERSION_CONFLICT';
  END IF;

  v_name := btrim(COALESCE(p_name, ''));
  IF char_length(v_name) < 2 OR char_length(v_name) > 120 THEN
    RAISE EXCEPTION 'Restaurant name must be between 2 and 120 characters'
      USING ERRCODE = '22023', HINT = 'INVALID_RESTAURANT_NAME';
  END IF;

  v_description := NULLIF(btrim(COALESCE(p_description, '')), '');
  IF v_description IS NOT NULL AND char_length(v_description) > 500 THEN
    RAISE EXCEPTION 'Description must be 500 characters or fewer'
      USING ERRCODE = '22023';
  END IF;

  v_contact_email := NULLIF(lower(btrim(COALESCE(p_contact_email, ''))), '');
  IF v_contact_email IS NOT NULL AND (
    char_length(v_contact_email) > 254
    OR v_contact_email !~* '^[A-Z0-9._%+\-]+@[A-Z0-9.\-]+\.[A-Z]{2,}$'
  ) THEN
    RAISE EXCEPTION 'Business email must be a valid email address'
      USING ERRCODE = '22023', HINT = 'INVALID_CONTACT_EMAIL';
  END IF;

  v_contact_phone := NULLIF(btrim(COALESCE(p_contact_phone, '')), '');
  IF v_contact_phone IS NOT NULL AND (
    char_length(v_contact_phone) < 5
    OR char_length(v_contact_phone) > 30
    OR v_contact_phone !~ '^[+0-9()\-\s.]{5,30}$'
  ) THEN
    RAISE EXCEPTION 'Business phone format is invalid'
      USING ERRCODE = '22023', HINT = 'INVALID_CONTACT_PHONE';
  END IF;

  v_line1 := NULLIF(btrim(COALESCE(p_address_line1, '')), '');
  v_city := NULLIF(btrim(COALESCE(p_address_city, '')), '');
  v_state := NULLIF(btrim(COALESCE(p_address_state, '')), '');
  v_postal := NULLIF(btrim(COALESCE(p_address_postal_code, '')), '');
  v_country := NULLIF(btrim(COALESCE(p_address_country, '')), '');

  IF (v_line1 IS NOT NULL AND char_length(v_line1) > 160)
     OR (v_city IS NOT NULL AND char_length(v_city) > 80)
     OR (v_state IS NOT NULL AND char_length(v_state) > 80)
     OR (v_postal IS NOT NULL AND char_length(v_postal) > 24)
     OR (v_country IS NOT NULL AND char_length(v_country) > 80) THEN
    RAISE EXCEPTION 'Address field exceeds maximum length'
      USING ERRCODE = '22023', HINT = 'INVALID_ADDRESS';
  END IF;

  v_currency := UPPER(btrim(COALESCE(p_currency, '')));
  IF v_currency NOT IN ('INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD', 'AUD', 'CAD', 'SAR', 'MYR', 'THB', 'JPY') THEN
    RAISE EXCEPTION 'Unsupported currency code'
      USING ERRCODE = '22023', HINT = 'UNSUPPORTED_CURRENCY';
  END IF;

  -- Phase 4 Currency Invariant: Lock currency once any menu item exists (including archived items)
  IF v_currency IS DISTINCT FROM v_restaurant.currency THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.menu_items AS mi
      WHERE mi.restaurant_id = p_restaurant_id
    )
    INTO v_has_menu_items;

    IF v_has_menu_items THEN
      RAISE EXCEPTION 'Restaurant currency cannot be changed after menu items have been created'
        USING ERRCODE = 'P0001', HINT = 'CURRENCY_CHANGE_RESTRICTED';
    END IF;
  END IF;

  v_timezone := btrim(COALESCE(p_timezone, ''));
  IF v_timezone = '' OR char_length(v_timezone) > 64 OR NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_timezone_names AS tz
    WHERE tz.name = v_timezone
  ) THEN
    RAISE EXCEPTION 'Invalid IANA timezone'
      USING ERRCODE = '22023', HINT = 'INVALID_TIMEZONE';
  END IF;

  IF p_tax_rate_percent IS NULL OR p_tax_rate_percent < 0 OR p_tax_rate_percent > 100 THEN
    RAISE EXCEPTION 'Tax rate must be between 0 and 100'
      USING ERRCODE = '22023', HINT = 'INVALID_TAX_RATE';
  END IF;
  v_tax := round(p_tax_rate_percent, 2);

  UPDATE public.restaurants
  SET
    name = v_name,
    description = v_description,
    contact_email = v_contact_email,
    contact_phone = v_contact_phone,
    address_line1 = v_line1,
    address_city = v_city,
    address_state = v_state,
    address_postal_code = v_postal,
    address_country = v_country,
    currency = v_currency,
    timezone = v_timezone,
    tax_rate_percent = v_tax,
    settings_version = settings_version + 1
  WHERE id = p_restaurant_id
  RETURNING * INTO v_updated;

  INSERT INTO public.restaurant_staff_audit_logs (
    restaurant_id,
    actor_user_id,
    action
  )
  VALUES (
    p_restaurant_id,
    v_uid,
    'restaurant_settings_updated'
  );

  RETURN jsonb_build_object(
    'id', v_updated.id,
    'name', v_updated.name,
    'slug', v_updated.slug,
    'description', v_updated.description,
    'contactEmail', v_updated.contact_email,
    'contactPhone', v_updated.contact_phone,
    'address', jsonb_build_object(
      'line1', v_updated.address_line1,
      'city', v_updated.address_city,
      'state', v_updated.address_state,
      'postalCode', v_updated.address_postal_code,
      'country', v_updated.address_country
    ),
    'currency', v_updated.currency,
    'timezone', v_updated.timezone,
    'taxRatePercent', v_updated.tax_rate_percent,
    'settingsVersion', v_updated.settings_version,
    'isActive', v_updated.is_active,
    'createdAt', v_updated.created_at,
    'updatedAt', v_updated.updated_at
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 9. Menu Category RPCs
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_menu_category(
  p_restaurant_id uuid,
  p_name text,
  p_description text DEFAULT NULL,
  p_is_visible boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin record;
  v_name text;
  v_desc text;
  v_next_sort integer;
  v_row public.menu_categories%ROWTYPE;
BEGIN
  SELECT * INTO v_admin FROM public.assert_restaurant_menu_admin(p_restaurant_id, true);

  v_name := btrim(COALESCE(p_name, ''));
  IF char_length(v_name) < 1 OR char_length(v_name) > 80 THEN
    RAISE EXCEPTION 'Category name must be between 1 and 80 characters'
      USING ERRCODE = '22023', HINT = 'INVALID_CATEGORY_NAME';
  END IF;

  v_desc := NULLIF(btrim(COALESCE(p_description, '')), '');
  IF v_desc IS NOT NULL AND char_length(v_desc) > 300 THEN
    RAISE EXCEPTION 'Category description must be 300 characters or fewer'
      USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(MAX(sort_order), -1) + 1
  INTO v_next_sort
  FROM public.menu_categories
  WHERE restaurant_id = p_restaurant_id;

  INSERT INTO public.menu_categories (
    restaurant_id,
    name,
    description,
    sort_order,
    is_visible
  )
  VALUES (
    p_restaurant_id,
    v_name,
    v_desc,
    v_next_sort,
    COALESCE(p_is_visible, true)
  )
  RETURNING * INTO v_row;

  INSERT INTO public.restaurant_staff_audit_logs (restaurant_id, actor_user_id, action)
  VALUES (p_restaurant_id, v_admin.actor_user_id, 'menu_category_created');

  RETURN jsonb_build_object(
    'id', v_row.id,
    'restaurantId', v_row.restaurant_id,
    'name', v_row.name,
    'description', v_row.description,
    'sortOrder', v_row.sort_order,
    'isVisible', v_row.is_visible,
    'isArchived', v_row.is_archived,
    'archivedAt', v_row.archived_at,
    'version', v_row.version,
    'createdAt', v_row.created_at,
    'updatedAt', v_row.updated_at
  );
END;
$$;

ALTER FUNCTION public.create_menu_category(uuid, text, text, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.create_menu_category(uuid, text, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_menu_category(uuid, text, text, boolean) TO authenticated;

CREATE OR REPLACE FUNCTION public.update_menu_category(
  p_restaurant_id uuid,
  p_category_id uuid,
  p_expected_version integer,
  p_name text,
  p_description text DEFAULT NULL,
  p_is_visible boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin record;
  v_cat public.menu_categories%ROWTYPE;
  v_updated public.menu_categories%ROWTYPE;
  v_name text;
  v_desc text;
BEGIN
  IF p_category_id IS NULL OR p_expected_version IS NULL OR p_expected_version < 1 THEN
    RAISE EXCEPTION 'Category ID and valid version are required'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_admin FROM public.assert_restaurant_menu_admin(p_restaurant_id, true);

  SELECT *
  INTO v_cat
  FROM public.menu_categories
  WHERE restaurant_id = p_restaurant_id
    AND id = p_category_id
  FOR UPDATE;

  IF v_cat.id IS NULL THEN
    RAISE EXCEPTION 'Menu category not found'
      USING ERRCODE = 'P0001', HINT = 'MENU_CATEGORY_NOT_FOUND';
  END IF;

  IF v_cat.is_archived THEN
    RAISE EXCEPTION 'Archived categories must be restored before editing'
      USING ERRCODE = 'P0001', HINT = 'MENU_CATEGORY_ARCHIVED';
  END IF;

  IF v_cat.version <> p_expected_version THEN
    RAISE EXCEPTION 'Menu category was updated by another session'
      USING ERRCODE = 'P0001', HINT = 'MENU_VERSION_CONFLICT';
  END IF;

  v_name := btrim(COALESCE(p_name, ''));
  IF char_length(v_name) < 1 OR char_length(v_name) > 80 THEN
    RAISE EXCEPTION 'Category name must be between 1 and 80 characters'
      USING ERRCODE = '22023', HINT = 'INVALID_CATEGORY_NAME';
  END IF;

  v_desc := NULLIF(btrim(COALESCE(p_description, '')), '');
  IF v_desc IS NOT NULL AND char_length(v_desc) > 300 THEN
    RAISE EXCEPTION 'Category description must be 300 characters or fewer'
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.menu_categories
  SET
    name = v_name,
    description = v_desc,
    is_visible = COALESCE(p_is_visible, true),
    version = version + 1
  WHERE restaurant_id = p_restaurant_id
    AND id = p_category_id
  RETURNING * INTO v_updated;

  INSERT INTO public.restaurant_staff_audit_logs (restaurant_id, actor_user_id, action)
  VALUES (p_restaurant_id, v_admin.actor_user_id, 'menu_category_updated');

  RETURN jsonb_build_object(
    'id', v_updated.id,
    'restaurantId', v_updated.restaurant_id,
    'name', v_updated.name,
    'description', v_updated.description,
    'sortOrder', v_updated.sort_order,
    'isVisible', v_updated.is_visible,
    'isArchived', v_updated.is_archived,
    'archivedAt', v_updated.archived_at,
    'version', v_updated.version,
    'createdAt', v_updated.created_at,
    'updatedAt', v_updated.updated_at
  );
END;
$$;

ALTER FUNCTION public.update_menu_category(uuid, uuid, integer, text, text, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.update_menu_category(uuid, uuid, integer, text, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_menu_category(uuid, uuid, integer, text, text, boolean) TO authenticated;

CREATE OR REPLACE FUNCTION public.reorder_menu_categories(
  p_restaurant_id uuid,
  p_ordered_category_ids uuid[],
  p_expected_versions jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin record;
  v_active_ids uuid[];
  v_submitted_count integer;
  v_distinct_count integer;
  v_cat_id uuid;
  v_idx integer := 0;
  v_exp_ver integer;
  v_cur_ver integer;
BEGIN
  SELECT * INTO v_admin FROM public.assert_restaurant_menu_admin(p_restaurant_id, true);

  IF p_ordered_category_ids IS NULL OR array_length(p_ordered_category_ids, 1) IS NULL THEN
    RAISE EXCEPTION 'Ordered category IDs are required'
      USING ERRCODE = '22023', HINT = 'INVALID_CATEGORY_ORDER';
  END IF;

  v_submitted_count := array_length(p_ordered_category_ids, 1);
  SELECT count(DISTINCT x)::integer INTO v_distinct_count FROM unnest(p_ordered_category_ids) AS x;

  IF v_distinct_count <> v_submitted_count THEN
    RAISE EXCEPTION 'Duplicate category IDs are not permitted'
      USING ERRCODE = '22023', HINT = 'INVALID_CATEGORY_ORDER';
  END IF;

  SELECT array_agg(id ORDER BY sort_order, name)
  INTO v_active_ids
  FROM public.menu_categories
  WHERE restaurant_id = p_restaurant_id
    AND is_archived = false;

  IF v_active_ids IS NULL OR array_length(v_active_ids, 1) <> v_submitted_count THEN
    RAISE EXCEPTION 'Submitted category list must match all active categories in this restaurant'
      USING ERRCODE = '22023', HINT = 'INVALID_CATEGORY_ORDER';
  END IF;

  -- Lock all active categories deterministically and validate ownership + versions
  FOR v_idx IN 1..v_submitted_count LOOP
    v_cat_id := p_ordered_category_ids[v_idx];
    SELECT version
    INTO v_cur_ver
    FROM public.menu_categories
    WHERE restaurant_id = p_restaurant_id
      AND id = v_cat_id
      AND is_archived = false
    FOR UPDATE;

    IF v_cur_ver IS NULL THEN
      RAISE EXCEPTION 'Unknown or foreign category ID in reorder payload'
        USING ERRCODE = '22023', HINT = 'INVALID_CATEGORY_ORDER';
    END IF;

    IF p_expected_versions IS NOT NULL AND (p_expected_versions ? v_cat_id::text) THEN
      v_exp_ver := (p_expected_versions ->> v_cat_id::text)::integer;
      IF v_cur_ver <> v_exp_ver THEN
        RAISE EXCEPTION 'Category ordering conflict detected'
          USING ERRCODE = 'P0001', HINT = 'MENU_VERSION_CONFLICT';
      END IF;
    END IF;
  END LOOP;

  FOR v_idx IN 1..v_submitted_count LOOP
    v_cat_id := p_ordered_category_ids[v_idx];
    UPDATE public.menu_categories
    SET
      sort_order = v_idx - 1,
      version = version + 1
    WHERE restaurant_id = p_restaurant_id
      AND id = v_cat_id;
  END LOOP;

  INSERT INTO public.restaurant_staff_audit_logs (restaurant_id, actor_user_id, action)
  VALUES (p_restaurant_id, v_admin.actor_user_id, 'menu_categories_reordered');

  RETURN jsonb_build_object('reorderedCount', v_submitted_count);
END;
$$;

ALTER FUNCTION public.reorder_menu_categories(uuid, uuid[], jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.reorder_menu_categories(uuid, uuid[], jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reorder_menu_categories(uuid, uuid[], jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.archive_menu_category(
  p_restaurant_id uuid,
  p_category_id uuid,
  p_expected_version integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin record;
  v_cat public.menu_categories%ROWTYPE;
  v_updated public.menu_categories%ROWTYPE;
  v_active_item_count integer;
BEGIN
  IF p_category_id IS NULL OR p_expected_version IS NULL OR p_expected_version < 1 THEN
    RAISE EXCEPTION 'Category ID and valid version are required'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_admin FROM public.assert_restaurant_menu_admin(p_restaurant_id, true);

  SELECT *
  INTO v_cat
  FROM public.menu_categories
  WHERE restaurant_id = p_restaurant_id
    AND id = p_category_id
  FOR UPDATE;

  IF v_cat.id IS NULL THEN
    RAISE EXCEPTION 'Menu category not found'
      USING ERRCODE = 'P0001', HINT = 'MENU_CATEGORY_NOT_FOUND';
  END IF;

  IF v_cat.is_archived THEN
    RAISE EXCEPTION 'Menu category is already archived'
      USING ERRCODE = 'P0001', HINT = 'MENU_CATEGORY_ARCHIVED';
  END IF;

  IF v_cat.version <> p_expected_version THEN
    RAISE EXCEPTION 'Menu category was updated by another session'
      USING ERRCODE = 'P0001', HINT = 'MENU_VERSION_CONFLICT';
  END IF;

  SELECT count(*)::integer
  INTO v_active_item_count
  FROM public.menu_items
  WHERE restaurant_id = p_restaurant_id
    AND category_id = p_category_id
    AND is_archived = false;

  IF v_active_item_count > 0 THEN
    RAISE EXCEPTION 'Reassign or archive all active menu items before archiving this category'
      USING ERRCODE = 'P0001', HINT = 'CATEGORY_CONTAINS_ACTIVE_ITEMS';
  END IF;

  UPDATE public.menu_categories
  SET
    pre_archive_is_visible = is_visible,
    is_archived = true,
    archived_at = now(),
    is_visible = false,
    version = version + 1
  WHERE restaurant_id = p_restaurant_id
    AND id = p_category_id
  RETURNING * INTO v_updated;

  INSERT INTO public.restaurant_staff_audit_logs (restaurant_id, actor_user_id, action)
  VALUES (p_restaurant_id, v_admin.actor_user_id, 'menu_category_archived');

  RETURN jsonb_build_object(
    'id', v_updated.id,
    'isArchived', v_updated.is_archived,
    'isVisible', v_updated.is_visible,
    'archivedAt', v_updated.archived_at,
    'version', v_updated.version
  );
END;
$$;

ALTER FUNCTION public.archive_menu_category(uuid, uuid, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.archive_menu_category(uuid, uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.archive_menu_category(uuid, uuid, integer) TO authenticated;

CREATE OR REPLACE FUNCTION public.restore_menu_category(
  p_restaurant_id uuid,
  p_category_id uuid,
  p_expected_version integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin record;
  v_cat public.menu_categories%ROWTYPE;
  v_updated public.menu_categories%ROWTYPE;
BEGIN
  IF p_category_id IS NULL OR p_expected_version IS NULL OR p_expected_version < 1 THEN
    RAISE EXCEPTION 'Category ID and valid version are required'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_admin FROM public.assert_restaurant_menu_admin(p_restaurant_id, true);

  SELECT *
  INTO v_cat
  FROM public.menu_categories
  WHERE restaurant_id = p_restaurant_id
    AND id = p_category_id
  FOR UPDATE;

  IF v_cat.id IS NULL THEN
    RAISE EXCEPTION 'Menu category not found'
      USING ERRCODE = 'P0001', HINT = 'MENU_CATEGORY_NOT_FOUND';
  END IF;

  IF v_cat.is_archived = false THEN
    RAISE EXCEPTION 'Menu category is not archived'
      USING ERRCODE = 'P0001', HINT = 'MENU_CATEGORY_NOT_ARCHIVED';
  END IF;

  IF v_cat.version <> p_expected_version THEN
    RAISE EXCEPTION 'Menu category was updated by another session'
      USING ERRCODE = 'P0001', HINT = 'MENU_VERSION_CONFLICT';
  END IF;

  UPDATE public.menu_categories
  SET
    is_archived = false,
    archived_at = NULL,
    is_visible = v_cat.pre_archive_is_visible,
    pre_archive_is_visible = NULL,
    version = version + 1
  WHERE restaurant_id = p_restaurant_id
    AND id = p_category_id
  RETURNING * INTO v_updated;

  INSERT INTO public.restaurant_staff_audit_logs (restaurant_id, actor_user_id, action)
  VALUES (p_restaurant_id, v_admin.actor_user_id, 'menu_category_restored');

  RETURN jsonb_build_object(
    'id', v_updated.id,
    'isArchived', v_updated.is_archived,
    'isVisible', v_updated.is_visible,
    'version', v_updated.version
  );
END;
$$;

ALTER FUNCTION public.restore_menu_category(uuid, uuid, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.restore_menu_category(uuid, uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.restore_menu_category(uuid, uuid, integer) TO authenticated;

-- ----------------------------------------------------------------------------
-- 10. Menu Item + Variants + Modifiers Atomic RPCs
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.internal_sync_item_variants_and_modifiers(
  p_restaurant_id uuid,
  p_item_id uuid,
  p_currency text,
  p_variants jsonb,
  p_modifier_groups jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_elem jsonb;
  v_opt jsonb;
  v_idx integer := 0;
  v_opt_idx integer := 0;
  v_raw_id text;
  v_variant_id uuid;
  v_group_id uuid;
  v_option_id uuid;
  v_existing_variant_ids uuid[] := '{}'::uuid[];
  v_existing_group_ids uuid[] := '{}'::uuid[];
  v_existing_option_ids uuid[] := '{}'::uuid[];
  v_used_variant_ids uuid[] := '{}'::uuid[];
  v_used_group_ids uuid[] := '{}'::uuid[];
  v_used_option_ids uuid[] := '{}'::uuid[];
  v_min integer;
  v_max integer;
  v_req boolean;
  v_opt_count integer;
  v_avail_opt_count integer;
  v_price numeric(12,2);
  v_label text;
  v_group_name text;
  v_opt_name text;
BEGIN
  IF p_variants IS NOT NULL THEN
    IF jsonb_typeof(p_variants) <> 'array' OR jsonb_array_length(p_variants) > 25 THEN
      RAISE EXCEPTION 'Invalid variants configuration'
        USING ERRCODE = '22023', HINT = 'INVALID_VARIANT_CONFIGURATION';
    END IF;

    SELECT COALESCE(array_agg(id), '{}'::uuid[])
    INTO v_existing_variant_ids
    FROM public.menu_item_variants
    WHERE restaurant_id = p_restaurant_id
      AND item_id = p_item_id;

    DELETE FROM public.menu_item_variants
    WHERE restaurant_id = p_restaurant_id
      AND item_id = p_item_id;

    v_idx := 0;
    FOR v_elem IN SELECT value FROM jsonb_array_elements(p_variants) LOOP
      v_label := btrim(COALESCE(v_elem ->> 'label', ''));
      IF char_length(v_label) < 1 OR char_length(v_label) > 60 THEN
        RAISE EXCEPTION 'Variant label must be 1 to 60 characters'
          USING ERRCODE = '22023', HINT = 'INVALID_VARIANT_CONFIGURATION';
      END IF;

      v_raw_id := NULLIF(btrim(COALESCE(v_elem ->> 'id', '')), '');
      IF v_raw_id IS NULL THEN
        v_variant_id := gen_random_uuid();
      ELSE
        BEGIN
          v_variant_id := v_raw_id::uuid;
        EXCEPTION WHEN invalid_text_representation THEN
          RAISE EXCEPTION 'Invalid variant identifier'
            USING ERRCODE = '22023', HINT = 'INVALID_VARIANT_CONFIGURATION';
        END;

        IF NOT (v_variant_id = ANY(v_existing_variant_ids))
           OR (v_variant_id = ANY(v_used_variant_ids)) THEN
          RAISE EXCEPTION 'Variant identifier is invalid or does not belong to this menu item'
            USING ERRCODE = '22023', HINT = 'INVALID_VARIANT_CONFIGURATION';
        END IF;

        v_used_variant_ids := array_append(v_used_variant_ids, v_variant_id);
      END IF;

      v_price := public.assert_valid_menu_price((v_elem ->> 'price')::numeric, p_currency);

      INSERT INTO public.menu_item_variants (
        id,
        restaurant_id,
        item_id,
        label,
        price,
        is_available,
        sort_order
      )
      VALUES (
        v_variant_id,
        p_restaurant_id,
        p_item_id,
        v_label,
        v_price,
        COALESCE((v_elem ->> 'isAvailable')::boolean, true),
        v_idx
      );
      v_idx := v_idx + 1;
    END LOOP;
  END IF;

  IF p_modifier_groups IS NOT NULL THEN
    IF jsonb_typeof(p_modifier_groups) <> 'array' OR jsonb_array_length(p_modifier_groups) > 20 THEN
      RAISE EXCEPTION 'Invalid modifier groups configuration'
        USING ERRCODE = '22023', HINT = 'INVALID_MODIFIER_CONFIGURATION';
    END IF;

    SELECT COALESCE(array_agg(g.id), '{}'::uuid[])
    INTO v_existing_group_ids
    FROM public.menu_modifier_groups AS g
    WHERE g.restaurant_id = p_restaurant_id
      AND g.item_id = p_item_id;

    SELECT COALESCE(array_agg(o.id), '{}'::uuid[])
    INTO v_existing_option_ids
    FROM public.menu_modifier_options AS o
    JOIN public.menu_modifier_groups AS g
      ON g.restaurant_id = o.restaurant_id
     AND g.id = o.group_id
    WHERE g.restaurant_id = p_restaurant_id
      AND g.item_id = p_item_id;

    DELETE FROM public.menu_modifier_groups
    WHERE restaurant_id = p_restaurant_id
      AND item_id = p_item_id;

    v_idx := 0;
    FOR v_elem IN SELECT value FROM jsonb_array_elements(p_modifier_groups) LOOP
      v_group_name := btrim(COALESCE(v_elem ->> 'name', ''));
      IF char_length(v_group_name) < 1 OR char_length(v_group_name) > 80 THEN
        RAISE EXCEPTION 'Modifier group name must be 1 to 80 characters'
          USING ERRCODE = '22023', HINT = 'INVALID_MODIFIER_CONFIGURATION';
      END IF;

      v_req := COALESCE((v_elem ->> 'isRequired')::boolean, false);
      v_min := COALESCE((v_elem ->> 'minSelections')::integer, CASE WHEN v_req THEN 1 ELSE 0 END);
      v_max := COALESCE((v_elem ->> 'maxSelections')::integer, 1);

      IF v_min < 0 OR v_max < 1 OR v_max < v_min
         OR (v_req = false AND v_min <> 0)
         OR (v_req = true AND v_min < 1) THEN
        RAISE EXCEPTION 'Invalid modifier selection bounds'
          USING ERRCODE = '22023', HINT = 'INVALID_MODIFIER_CONFIGURATION';
      END IF;

      IF jsonb_typeof(v_elem -> 'options') <> 'array' THEN
        RAISE EXCEPTION 'Modifier group must contain an options array'
          USING ERRCODE = '22023', HINT = 'INVALID_MODIFIER_CONFIGURATION';
      END IF;

      v_opt_count := jsonb_array_length(v_elem -> 'options');
      IF v_opt_count = 0 OR v_opt_count > 30 THEN
        RAISE EXCEPTION 'Modifier group must have 1 to 30 options'
          USING ERRCODE = '22023', HINT = 'INVALID_MODIFIER_CONFIGURATION';
      END IF;

      v_avail_opt_count := 0;
      FOR v_opt IN SELECT value FROM jsonb_array_elements(v_elem -> 'options') LOOP
        IF COALESCE((v_opt ->> 'isAvailable')::boolean, true) THEN
          v_avail_opt_count := v_avail_opt_count + 1;
        END IF;
      END LOOP;

      IF v_req AND v_avail_opt_count < v_min THEN
        RAISE EXCEPTION 'Required modifier group must have at least minSelections available options'
          USING ERRCODE = '22023', HINT = 'INVALID_MODIFIER_CONFIGURATION';
      END IF;

      v_raw_id := NULLIF(btrim(COALESCE(v_elem ->> 'id', '')), '');
      IF v_raw_id IS NULL THEN
        v_group_id := gen_random_uuid();
      ELSE
        BEGIN
          v_group_id := v_raw_id::uuid;
        EXCEPTION WHEN invalid_text_representation THEN
          RAISE EXCEPTION 'Invalid modifier group identifier'
            USING ERRCODE = '22023', HINT = 'INVALID_MODIFIER_CONFIGURATION';
        END;

        IF NOT (v_group_id = ANY(v_existing_group_ids))
           OR (v_group_id = ANY(v_used_group_ids)) THEN
          RAISE EXCEPTION 'Modifier group identifier is invalid or does not belong to this menu item'
            USING ERRCODE = '22023', HINT = 'INVALID_MODIFIER_CONFIGURATION';
        END IF;

        v_used_group_ids := array_append(v_used_group_ids, v_group_id);
      END IF;

      INSERT INTO public.menu_modifier_groups (
        id,
        restaurant_id,
        item_id,
        name,
        min_selections,
        max_selections,
        is_required,
        is_available,
        sort_order
      )
      VALUES (
        v_group_id,
        p_restaurant_id,
        p_item_id,
        v_group_name,
        v_min,
        v_max,
        v_req,
        COALESCE((v_elem ->> 'isAvailable')::boolean, true),
        v_idx
      );

      v_opt_idx := 0;
      FOR v_opt IN SELECT value FROM jsonb_array_elements(v_elem -> 'options') LOOP
        v_opt_name := btrim(COALESCE(v_opt ->> 'name', ''));
        IF char_length(v_opt_name) < 1 OR char_length(v_opt_name) > 80 THEN
          RAISE EXCEPTION 'Modifier option name must be 1 to 80 characters'
            USING ERRCODE = '22023', HINT = 'INVALID_MODIFIER_CONFIGURATION';
        END IF;

        v_raw_id := NULLIF(btrim(COALESCE(v_opt ->> 'id', '')), '');
        IF v_raw_id IS NULL THEN
          v_option_id := gen_random_uuid();
        ELSE
          BEGIN
            v_option_id := v_raw_id::uuid;
          EXCEPTION WHEN invalid_text_representation THEN
            RAISE EXCEPTION 'Invalid modifier option identifier'
              USING ERRCODE = '22023', HINT = 'INVALID_MODIFIER_CONFIGURATION';
          END;

          IF NOT (v_option_id = ANY(v_existing_option_ids))
             OR (v_option_id = ANY(v_used_option_ids)) THEN
            RAISE EXCEPTION 'Modifier option identifier is invalid or does not belong to this menu item'
              USING ERRCODE = '22023', HINT = 'INVALID_MODIFIER_CONFIGURATION';
          END IF;

          v_used_option_ids := array_append(v_used_option_ids, v_option_id);
        END IF;

        v_price := public.assert_valid_menu_price(
          COALESCE((v_opt ->> 'additionalPrice')::numeric, 0),
          p_currency
        );

        INSERT INTO public.menu_modifier_options (
          id,
          restaurant_id,
          group_id,
          name,
          additional_price,
          is_available,
          sort_order
        )
        VALUES (
          v_option_id,
          p_restaurant_id,
          v_group_id,
          v_opt_name,
          v_price,
          COALESCE((v_opt ->> 'isAvailable')::boolean, true),
          v_opt_idx
        );
        v_opt_idx := v_opt_idx + 1;
      END LOOP;

      v_idx := v_idx + 1;
    END LOOP;
  END IF;
END;
$$;

ALTER FUNCTION public.internal_sync_item_variants_and_modifiers(uuid, uuid, text, jsonb, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.internal_sync_item_variants_and_modifiers(uuid, uuid, text, jsonb, jsonb) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.create_menu_item(
  p_restaurant_id uuid,
  p_category_id uuid,
  p_name text,
  p_description text,
  p_base_price numeric,
  p_dietary_type text DEFAULT 'unspecified',
  p_allergens text[] DEFAULT '{}'::text[],
  p_prep_time_minutes integer DEFAULT NULL,
  p_item_notes text DEFAULT NULL,
  p_availability_status text DEFAULT 'available',
  p_is_visible boolean DEFAULT true,
  p_variants jsonb DEFAULT '[]'::jsonb,
  p_modifier_groups jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin record;
  v_cat public.menu_categories%ROWTYPE;
  v_name text;
  v_desc text;
  v_notes text;
  v_allergens text[];
  v_price numeric(12,2);
  v_next_sort integer;
  v_row public.menu_items%ROWTYPE;
BEGIN
  SELECT * INTO v_admin FROM public.assert_restaurant_menu_admin(p_restaurant_id, true);

  IF p_category_id IS NULL THEN
    RAISE EXCEPTION 'Category ID is required'
      USING ERRCODE = '22023';
  END IF;

  SELECT *
  INTO v_cat
  FROM public.menu_categories
  WHERE restaurant_id = p_restaurant_id
    AND id = p_category_id
  FOR SHARE;

  IF v_cat.id IS NULL THEN
    RAISE EXCEPTION 'Menu category not found'
      USING ERRCODE = 'P0001', HINT = 'MENU_CATEGORY_NOT_FOUND';
  END IF;

  IF v_cat.is_archived THEN
    RAISE EXCEPTION 'Cannot add items to an archived category'
      USING ERRCODE = 'P0001', HINT = 'MENU_CATEGORY_ARCHIVED';
  END IF;

  v_name := btrim(COALESCE(p_name, ''));
  IF char_length(v_name) < 1 OR char_length(v_name) > 120 THEN
    RAISE EXCEPTION 'Item name must be 1 to 120 characters'
      USING ERRCODE = '22023';
  END IF;

  v_desc := NULLIF(btrim(COALESCE(p_description, '')), '');
  IF v_desc IS NOT NULL AND char_length(v_desc) > 600 THEN
    RAISE EXCEPTION 'Item description must be 600 characters or fewer'
      USING ERRCODE = '22023';
  END IF;

  v_notes := NULLIF(btrim(COALESCE(p_item_notes, '')), '');
  IF v_notes IS NOT NULL AND char_length(v_notes) > 250 THEN
    RAISE EXCEPTION 'Item notes must be 250 characters or fewer'
      USING ERRCODE = '22023';
  END IF;

  v_allergens := COALESCE(p_allergens, '{}'::text[]);
  IF (array_ndims(v_allergens) IS NOT NULL AND array_ndims(v_allergens) <> 1)
     OR COALESCE(array_length(v_allergens, 1), 0) > 12
     OR array_position(v_allergens, NULL) IS NOT NULL
     OR NOT (
       v_allergens <@ ARRAY[
         'dairy', 'nuts', 'peanuts', 'gluten', 'soy', 'eggs',
         'shellfish', 'fish', 'sesame', 'mustard', 'sulfites', 'celery'
       ]::text[]
     )
     OR (
       SELECT count(*) <> count(DISTINCT a)
       FROM unnest(v_allergens) AS a
     ) THEN
    RAISE EXCEPTION 'Unsupported or duplicate allergen value'
      USING ERRCODE = '22023', HINT = 'INVALID_ALLERGEN';
  END IF;

  v_price := public.assert_valid_menu_price(p_base_price, v_admin.restaurant_currency);

  SELECT COALESCE(MAX(sort_order), -1) + 1
  INTO v_next_sort
  FROM public.menu_items
  WHERE restaurant_id = p_restaurant_id
    AND category_id = p_category_id;

  INSERT INTO public.menu_items (
    restaurant_id,
    category_id,
    name,
    description,
    base_price,
    dietary_type,
    allergens,
    prep_time_minutes,
    item_notes,
    availability_status,
    is_visible,
    sort_order
  )
  VALUES (
    p_restaurant_id,
    p_category_id,
    v_name,
    v_desc,
    v_price,
    COALESCE(p_dietary_type, 'unspecified'),
    v_allergens,
    p_prep_time_minutes,
    v_notes,
    COALESCE(p_availability_status, 'available'),
    COALESCE(p_is_visible, true),
    v_next_sort
  )
  RETURNING * INTO v_row;

  PERFORM public.internal_sync_item_variants_and_modifiers(
    p_restaurant_id,
    v_row.id,
    v_admin.restaurant_currency,
    p_variants,
    p_modifier_groups
  );

  -- Bump internal currency-lock epoch so concurrent REPEATABLE READ currency updates abort with 40001
  UPDATE public.restaurants
  SET menu_currency_lock_version = menu_currency_lock_version + 1
  WHERE id = p_restaurant_id;

  INSERT INTO public.restaurant_staff_audit_logs (
    restaurant_id,
    actor_user_id,
    action,
    target_menu_item_id
  )
  VALUES (
    p_restaurant_id,
    v_admin.actor_user_id,
    'menu_item_created',
    v_row.id
  );

  RETURN jsonb_build_object(
    'id', v_row.id,
    'restaurantId', v_row.restaurant_id,
    'categoryId', v_row.category_id,
    'name', v_row.name,
    'basePrice', v_row.base_price,
    'currency', v_admin.restaurant_currency,
    'version', v_row.version,
    'createdAt', v_row.created_at
  );
END;
$$;

ALTER FUNCTION public.create_menu_item(uuid, uuid, text, text, numeric, text, text[], integer, text, text, boolean, jsonb, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.create_menu_item(uuid, uuid, text, text, numeric, text, text[], integer, text, text, boolean, jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_menu_item(uuid, uuid, text, text, numeric, text, text[], integer, text, text, boolean, jsonb, jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.update_menu_item(
  p_restaurant_id uuid,
  p_item_id uuid,
  p_expected_version integer,
  p_category_id uuid,
  p_name text,
  p_description text,
  p_base_price numeric,
  p_dietary_type text DEFAULT 'unspecified',
  p_allergens text[] DEFAULT '{}'::text[],
  p_prep_time_minutes integer DEFAULT NULL,
  p_item_notes text DEFAULT NULL,
  p_availability_status text DEFAULT 'available',
  p_is_visible boolean DEFAULT true,
  p_variants jsonb DEFAULT NULL,
  p_modifier_groups jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin record;
  v_item public.menu_items%ROWTYPE;
  v_cat public.menu_categories%ROWTYPE;
  v_updated public.menu_items%ROWTYPE;
  v_name text;
  v_desc text;
  v_notes text;
  v_allergens text[];
  v_price numeric(12,2);
BEGIN
  IF p_item_id IS NULL OR p_expected_version IS NULL OR p_expected_version < 1 THEN
    RAISE EXCEPTION 'Item ID and valid version are required'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_admin FROM public.assert_restaurant_menu_admin(p_restaurant_id, true);

  SELECT *
  INTO v_item
  FROM public.menu_items
  WHERE restaurant_id = p_restaurant_id
    AND id = p_item_id
  FOR UPDATE;

  IF v_item.id IS NULL THEN
    RAISE EXCEPTION 'Menu item not found'
      USING ERRCODE = 'P0001', HINT = 'MENU_ITEM_NOT_FOUND';
  END IF;

  IF v_item.is_archived THEN
    RAISE EXCEPTION 'Archived menu items must be restored before editing'
      USING ERRCODE = 'P0001', HINT = 'MENU_ITEM_ARCHIVED';
  END IF;

  IF v_item.version <> p_expected_version THEN
    RAISE EXCEPTION 'Menu item was updated by another session'
      USING ERRCODE = 'P0001', HINT = 'MENU_VERSION_CONFLICT';
  END IF;

  SELECT *
  INTO v_cat
  FROM public.menu_categories
  WHERE restaurant_id = p_restaurant_id
    AND id = p_category_id
  FOR SHARE;

  IF v_cat.id IS NULL THEN
    RAISE EXCEPTION 'Menu category not found'
      USING ERRCODE = 'P0001', HINT = 'MENU_CATEGORY_NOT_FOUND';
  END IF;

  IF v_cat.is_archived THEN
    RAISE EXCEPTION 'Cannot move item to an archived category'
      USING ERRCODE = 'P0001', HINT = 'MENU_CATEGORY_ARCHIVED';
  END IF;

  v_name := btrim(COALESCE(p_name, ''));
  IF char_length(v_name) < 1 OR char_length(v_name) > 120 THEN
    RAISE EXCEPTION 'Item name must be 1 to 120 characters'
      USING ERRCODE = '22023';
  END IF;

  v_desc := NULLIF(btrim(COALESCE(p_description, '')), '');
  IF v_desc IS NOT NULL AND char_length(v_desc) > 600 THEN
    RAISE EXCEPTION 'Item description must be 600 characters or fewer'
      USING ERRCODE = '22023';
  END IF;

  v_notes := NULLIF(btrim(COALESCE(p_item_notes, '')), '');
  IF v_notes IS NOT NULL AND char_length(v_notes) > 250 THEN
    RAISE EXCEPTION 'Item notes must be 250 characters or fewer'
      USING ERRCODE = '22023';
  END IF;

  v_allergens := COALESCE(p_allergens, '{}'::text[]);
  IF (array_ndims(v_allergens) IS NOT NULL AND array_ndims(v_allergens) <> 1)
     OR COALESCE(array_length(v_allergens, 1), 0) > 12
     OR array_position(v_allergens, NULL) IS NOT NULL
     OR NOT (
       v_allergens <@ ARRAY[
         'dairy', 'nuts', 'peanuts', 'gluten', 'soy', 'eggs',
         'shellfish', 'fish', 'sesame', 'mustard', 'sulfites', 'celery'
       ]::text[]
     )
     OR (
       SELECT count(*) <> count(DISTINCT a)
       FROM unnest(v_allergens) AS a
     ) THEN
    RAISE EXCEPTION 'Unsupported or duplicate allergen value'
      USING ERRCODE = '22023', HINT = 'INVALID_ALLERGEN';
  END IF;

  v_price := public.assert_valid_menu_price(p_base_price, v_admin.restaurant_currency);

  UPDATE public.menu_items
  SET
    category_id = p_category_id,
    name = v_name,
    description = v_desc,
    base_price = v_price,
    dietary_type = COALESCE(p_dietary_type, 'unspecified'),
    allergens = v_allergens,
    prep_time_minutes = p_prep_time_minutes,
    item_notes = v_notes,
    availability_status = COALESCE(p_availability_status, 'available'),
    is_visible = COALESCE(p_is_visible, true),
    version = version + 1
  WHERE restaurant_id = p_restaurant_id
    AND id = p_item_id
  RETURNING * INTO v_updated;

  PERFORM public.internal_sync_item_variants_and_modifiers(
    p_restaurant_id,
    p_item_id,
    v_admin.restaurant_currency,
    p_variants,
    p_modifier_groups
  );

  INSERT INTO public.restaurant_staff_audit_logs (
    restaurant_id,
    actor_user_id,
    action,
    target_menu_item_id
  )
  VALUES (
    p_restaurant_id,
    v_admin.actor_user_id,
    'menu_item_updated',
    v_updated.id
  );

  IF v_item.availability_status IS DISTINCT FROM v_updated.availability_status THEN
    INSERT INTO public.restaurant_staff_audit_logs (
      restaurant_id,
      actor_user_id,
      action,
      target_menu_item_id,
      previous_availability_status,
      new_availability_status
    )
    VALUES (
      p_restaurant_id,
      v_admin.actor_user_id,
      'menu_item_availability_changed',
      v_updated.id,
      v_item.availability_status,
      v_updated.availability_status
    );
  END IF;

  RETURN jsonb_build_object(
    'id', v_updated.id,
    'version', v_updated.version,
    'updatedAt', v_updated.updated_at
  );
END;
$$;

ALTER FUNCTION public.update_menu_item(uuid, uuid, integer, uuid, text, text, numeric, text, text[], integer, text, text, boolean, jsonb, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.update_menu_item(uuid, uuid, integer, uuid, text, text, numeric, text, text[], integer, text, text, boolean, jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_menu_item(uuid, uuid, integer, uuid, text, text, numeric, text, text[], integer, text, text, boolean, jsonb, jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.set_menu_item_availability(
  p_restaurant_id uuid,
  p_item_id uuid,
  p_expected_version integer,
  p_availability_status text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin record;
  v_item public.menu_items%ROWTYPE;
  v_updated public.menu_items%ROWTYPE;
BEGIN
  IF p_item_id IS NULL OR p_expected_version IS NULL OR p_expected_version < 1 THEN
    RAISE EXCEPTION 'Item ID and valid version are required'
      USING ERRCODE = '22023';
  END IF;

  IF p_availability_status NOT IN ('available', 'unavailable') THEN
    RAISE EXCEPTION 'Invalid availability status'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_admin FROM public.assert_restaurant_menu_admin(p_restaurant_id, true);

  SELECT *
  INTO v_item
  FROM public.menu_items
  WHERE restaurant_id = p_restaurant_id
    AND id = p_item_id
  FOR UPDATE;

  IF v_item.id IS NULL THEN
    RAISE EXCEPTION 'Menu item not found'
      USING ERRCODE = 'P0001', HINT = 'MENU_ITEM_NOT_FOUND';
  END IF;

  IF v_item.is_archived THEN
    RAISE EXCEPTION 'Archived menu items cannot toggle availability'
      USING ERRCODE = 'P0001', HINT = 'MENU_ITEM_ARCHIVED';
  END IF;

  IF v_item.version <> p_expected_version THEN
    RAISE EXCEPTION 'Menu item was updated by another session'
      USING ERRCODE = 'P0001', HINT = 'MENU_VERSION_CONFLICT';
  END IF;

  UPDATE public.menu_items
  SET
    availability_status = p_availability_status,
    version = version + 1
  WHERE restaurant_id = p_restaurant_id
    AND id = p_item_id
  RETURNING * INTO v_updated;

  IF v_item.availability_status IS DISTINCT FROM v_updated.availability_status THEN
    INSERT INTO public.restaurant_staff_audit_logs (
      restaurant_id,
      actor_user_id,
      action,
      target_menu_item_id,
      previous_availability_status,
      new_availability_status
    )
    VALUES (
      p_restaurant_id,
      v_admin.actor_user_id,
      'menu_item_availability_changed',
      v_updated.id,
      v_item.availability_status,
      v_updated.availability_status
    );
  END IF;

  RETURN jsonb_build_object(
    'id', v_updated.id,
    'availabilityStatus', v_updated.availability_status,
    'version', v_updated.version,
    'updatedAt', v_updated.updated_at
  );
END;
$$;

ALTER FUNCTION public.set_menu_item_availability(uuid, uuid, integer, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_menu_item_availability(uuid, uuid, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_menu_item_availability(uuid, uuid, integer, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.archive_menu_item(
  p_restaurant_id uuid,
  p_item_id uuid,
  p_expected_version integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin record;
  v_item public.menu_items%ROWTYPE;
  v_updated public.menu_items%ROWTYPE;
BEGIN
  IF p_item_id IS NULL OR p_expected_version IS NULL OR p_expected_version < 1 THEN
    RAISE EXCEPTION 'Item ID and valid version are required'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_admin FROM public.assert_restaurant_menu_admin(p_restaurant_id, true);

  SELECT *
  INTO v_item
  FROM public.menu_items
  WHERE restaurant_id = p_restaurant_id
    AND id = p_item_id
  FOR UPDATE;

  IF v_item.id IS NULL THEN
    RAISE EXCEPTION 'Menu item not found'
      USING ERRCODE = 'P0001', HINT = 'MENU_ITEM_NOT_FOUND';
  END IF;

  IF v_item.is_archived THEN
    RAISE EXCEPTION 'Menu item is already archived'
      USING ERRCODE = 'P0001', HINT = 'MENU_ITEM_ARCHIVED';
  END IF;

  IF v_item.version <> p_expected_version THEN
    RAISE EXCEPTION 'Menu item was updated by another session'
      USING ERRCODE = 'P0001', HINT = 'MENU_VERSION_CONFLICT';
  END IF;

  UPDATE public.menu_items
  SET
    pre_archive_is_visible = is_visible,
    is_archived = true,
    archived_at = now(),
    is_visible = false,
    version = version + 1
  WHERE restaurant_id = p_restaurant_id
    AND id = p_item_id
  RETURNING * INTO v_updated;

  INSERT INTO public.restaurant_staff_audit_logs (
    restaurant_id,
    actor_user_id,
    action,
    target_menu_item_id
  )
  VALUES (
    p_restaurant_id,
    v_admin.actor_user_id,
    'menu_item_archived',
    v_updated.id
  );

  RETURN jsonb_build_object(
    'id', v_updated.id,
    'isArchived', v_updated.is_archived,
    'isVisible', v_updated.is_visible,
    'version', v_updated.version
  );
END;
$$;

ALTER FUNCTION public.archive_menu_item(uuid, uuid, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.archive_menu_item(uuid, uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.archive_menu_item(uuid, uuid, integer) TO authenticated;

CREATE OR REPLACE FUNCTION public.restore_menu_item(
  p_restaurant_id uuid,
  p_item_id uuid,
  p_expected_version integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin record;
  v_item public.menu_items%ROWTYPE;
  v_cat public.menu_categories%ROWTYPE;
  v_updated public.menu_items%ROWTYPE;
BEGIN
  IF p_item_id IS NULL OR p_expected_version IS NULL OR p_expected_version < 1 THEN
    RAISE EXCEPTION 'Item ID and valid version are required'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_admin FROM public.assert_restaurant_menu_admin(p_restaurant_id, true);

  SELECT *
  INTO v_item
  FROM public.menu_items
  WHERE restaurant_id = p_restaurant_id
    AND id = p_item_id
  FOR UPDATE;

  IF v_item.id IS NULL THEN
    RAISE EXCEPTION 'Menu item not found'
      USING ERRCODE = 'P0001', HINT = 'MENU_ITEM_NOT_FOUND';
  END IF;

  IF v_item.is_archived = false THEN
    RAISE EXCEPTION 'Menu item is not archived'
      USING ERRCODE = 'P0001', HINT = 'MENU_ITEM_NOT_ARCHIVED';
  END IF;

  IF v_item.version <> p_expected_version THEN
    RAISE EXCEPTION 'Menu item was updated by another session'
      USING ERRCODE = 'P0001', HINT = 'MENU_VERSION_CONFLICT';
  END IF;

  SELECT *
  INTO v_cat
  FROM public.menu_categories
  WHERE restaurant_id = p_restaurant_id
    AND id = v_item.category_id
  FOR SHARE;

  IF v_cat.id IS NULL THEN
    RAISE EXCEPTION 'Menu category not found'
      USING ERRCODE = 'P0001', HINT = 'MENU_CATEGORY_NOT_FOUND';
  END IF;

  IF v_cat.is_archived THEN
    RAISE EXCEPTION 'Restore the parent category before restoring this menu item'
      USING ERRCODE = 'P0001', HINT = 'MENU_CATEGORY_ARCHIVED';
  END IF;

  UPDATE public.menu_items
  SET
    is_archived = false,
    archived_at = NULL,
    is_visible = v_item.pre_archive_is_visible,
    pre_archive_is_visible = NULL,
    version = version + 1
  WHERE restaurant_id = p_restaurant_id
    AND id = p_item_id
  RETURNING * INTO v_updated;

  INSERT INTO public.restaurant_staff_audit_logs (
    restaurant_id,
    actor_user_id,
    action,
    target_menu_item_id
  )
  VALUES (
    p_restaurant_id,
    v_admin.actor_user_id,
    'menu_item_restored',
    v_updated.id
  );

  RETURN jsonb_build_object(
    'id', v_updated.id,
    'isArchived', v_updated.is_archived,
    'isVisible', v_updated.is_visible,
    'availabilityStatus', v_updated.availability_status,
    'version', v_updated.version
  );
END;
$$;

ALTER FUNCTION public.restore_menu_item(uuid, uuid, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.restore_menu_item(uuid, uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.restore_menu_item(uuid, uuid, integer) TO authenticated;

CREATE OR REPLACE FUNCTION public.bulk_update_menu_items(
  p_restaurant_id uuid,
  p_item_ids uuid[],
  p_action text,
  p_target_category_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin record;
  v_submitted_count integer;
  v_distinct_count integer;
  v_found_count integer;
  v_archived_count integer;
  v_target_cat public.menu_categories%ROWTYPE;
BEGIN
  SELECT * INTO v_admin FROM public.assert_restaurant_menu_admin(p_restaurant_id, true);

  IF p_item_ids IS NULL OR array_length(p_item_ids, 1) IS NULL THEN
    RAISE EXCEPTION 'At least one menu item ID is required'
      USING ERRCODE = '22023';
  END IF;

  v_submitted_count := array_length(p_item_ids, 1);
  IF v_submitted_count > 100 THEN
    RAISE EXCEPTION 'Bulk operation is capped at 100 items'
      USING ERRCODE = '22023';
  END IF;

  SELECT count(DISTINCT x)::integer INTO v_distinct_count FROM unnest(p_item_ids) AS x;
  IF v_distinct_count <> v_submitted_count THEN
    RAISE EXCEPTION 'Duplicate item IDs in bulk operation'
      USING ERRCODE = '22023';
  END IF;

  IF p_action NOT IN ('mark_available', 'mark_unavailable', 'move_category', 'archive') THEN
    RAISE EXCEPTION 'Invalid bulk action'
      USING ERRCODE = '22023';
  END IF;

  IF p_action = 'move_category' THEN
    IF p_target_category_id IS NULL THEN
      RAISE EXCEPTION 'Target category ID is required for move_category'
        USING ERRCODE = '22023';
    END IF;
    SELECT *
    INTO v_target_cat
    FROM public.menu_categories
    WHERE restaurant_id = p_restaurant_id
      AND id = p_target_category_id
    FOR SHARE;
    IF v_target_cat.id IS NULL THEN
      RAISE EXCEPTION 'Target menu category not found'
        USING ERRCODE = 'P0001', HINT = 'MENU_CATEGORY_NOT_FOUND';
    END IF;
    IF v_target_cat.is_archived THEN
      RAISE EXCEPTION 'Cannot move items into an archived category'
        USING ERRCODE = 'P0001', HINT = 'MENU_CATEGORY_ARCHIVED';
    END IF;
  END IF;

  -- Lock all targeted items atomically; reject partial/foreign/archived sets
  SELECT
    count(*)::integer,
    count(*) FILTER (WHERE is_archived = true)::integer
  INTO v_found_count, v_archived_count
  FROM (
    SELECT id, is_archived
    FROM public.menu_items
    WHERE restaurant_id = p_restaurant_id
      AND id = ANY(p_item_ids)
    ORDER BY id
    FOR UPDATE
  ) AS locked;

  IF v_found_count <> v_submitted_count THEN
    RAISE EXCEPTION 'One or more selected menu items were not found in this restaurant'
      USING ERRCODE = 'P0001', HINT = 'MENU_ITEM_NOT_FOUND';
  END IF;

  IF v_archived_count > 0 THEN
    RAISE EXCEPTION 'Archived menu items cannot be modified in bulk actions'
      USING ERRCODE = 'P0001', HINT = 'MENU_ITEM_ARCHIVED';
  END IF;

  IF p_action = 'mark_available' THEN
    INSERT INTO public.restaurant_staff_audit_logs (
      restaurant_id,
      actor_user_id,
      action,
      target_menu_item_id,
      previous_availability_status,
      new_availability_status
    )
    SELECT
      p_restaurant_id,
      v_admin.actor_user_id,
      'menu_item_availability_changed',
      mi.id,
      mi.availability_status,
      'available'
    FROM public.menu_items AS mi
    WHERE mi.restaurant_id = p_restaurant_id
      AND mi.id = ANY(p_item_ids)
      AND mi.availability_status <> 'available'
    ORDER BY mi.id;

    UPDATE public.menu_items
    SET availability_status = 'available', version = version + 1
    WHERE restaurant_id = p_restaurant_id AND id = ANY(p_item_ids);
  ELSIF p_action = 'mark_unavailable' THEN
    INSERT INTO public.restaurant_staff_audit_logs (
      restaurant_id,
      actor_user_id,
      action,
      target_menu_item_id,
      previous_availability_status,
      new_availability_status
    )
    SELECT
      p_restaurant_id,
      v_admin.actor_user_id,
      'menu_item_availability_changed',
      mi.id,
      mi.availability_status,
      'unavailable'
    FROM public.menu_items AS mi
    WHERE mi.restaurant_id = p_restaurant_id
      AND mi.id = ANY(p_item_ids)
      AND mi.availability_status <> 'unavailable'
    ORDER BY mi.id;

    UPDATE public.menu_items
    SET availability_status = 'unavailable', version = version + 1
    WHERE restaurant_id = p_restaurant_id AND id = ANY(p_item_ids);
  ELSIF p_action = 'move_category' THEN
    UPDATE public.menu_items
    SET category_id = p_target_category_id, version = version + 1
    WHERE restaurant_id = p_restaurant_id AND id = ANY(p_item_ids);
  ELSIF p_action = 'archive' THEN
    UPDATE public.menu_items
    SET
      pre_archive_is_visible = is_visible,
      is_archived = true,
      archived_at = now(),
      is_visible = false,
      version = version + 1
    WHERE restaurant_id = p_restaurant_id AND id = ANY(p_item_ids);
  END IF;

  INSERT INTO public.restaurant_staff_audit_logs (restaurant_id, actor_user_id, action)
  VALUES (p_restaurant_id, v_admin.actor_user_id, 'menu_items_bulk_updated');

  RETURN jsonb_build_object(
    'action', p_action,
    'updatedCount', v_submitted_count
  );
END;
$$;

ALTER FUNCTION public.bulk_update_menu_items(uuid, uuid[], text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.bulk_update_menu_items(uuid, uuid[], text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bulk_update_menu_items(uuid, uuid[], text, uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 11. Menu Item Media Lifecycle & Authoritative Quota RPCs (service_role only)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.internal_recompute_menu_storage_quotas(
  p_restaurant_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.restaurant_menu_storage_quotas (restaurant_id)
  VALUES (p_restaurant_id)
  ON CONFLICT (restaurant_id) DO NOTHING;

  UPDATE public.restaurant_menu_storage_quotas
  SET
    active_image_count = (
      SELECT count(*)::integer
      FROM public.menu_item_media AS m
      WHERE m.restaurant_id = p_restaurant_id
        AND m.status = 'attached'
    ),
    total_storage_bytes = (
      SELECT COALESCE(sum(m.byte_size), 0)::bigint
      FROM public.menu_item_media AS m
      WHERE m.restaurant_id = p_restaurant_id
        AND (
          m.status IN ('attached', 'deletion_pending')
          OR (m.status = 'reserved' AND m.expires_at > now())
          OR (
            m.status IN ('failed', 'expired')
            AND EXISTS (
              SELECT 1
              FROM storage.objects AS o
              WHERE o.bucket_id = 'menu-images'
                AND o.name = m.object_path
            )
          )
        )
    )
  WHERE restaurant_id = p_restaurant_id;
END;
$$;

ALTER FUNCTION public.internal_recompute_menu_storage_quotas(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.internal_recompute_menu_storage_quotas(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.reserve_menu_item_media_upload(
  p_restaurant_id uuid,
  p_item_id uuid,
  p_actor_user_id uuid,
  p_byte_size integer,
  p_width integer,
  p_height integer,
  p_content_sha256 text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin record;
  v_item public.menu_items%ROWTYPE;
  v_policy public.menu_storage_policy_settings%ROWTYPE;
  v_quota public.restaurant_menu_storage_quotas%ROWTYPE;
  v_user_quota public.user_menu_upload_quotas%ROWTYPE;
  v_pending_count integer;
  v_pending_new_item_slots integer;
  v_media_id uuid;
  v_object_path text;
  v_expires_at timestamptz;
BEGIN
  SELECT * INTO v_admin FROM public.internal_assert_menu_admin_actor(p_restaurant_id, p_actor_user_id, true);

  SELECT * INTO v_policy FROM public.menu_storage_policy_settings LIMIT 1;

  IF p_byte_size IS NULL OR p_byte_size < 1 OR p_byte_size > v_policy.max_image_bytes THEN
    RAISE EXCEPTION 'Image exceeds maximum permitted size'
      USING ERRCODE = '22023', HINT = 'IMAGE_TOO_LARGE';
  END IF;

  IF p_width IS NULL OR p_height IS NULL OR p_width < 1 OR p_height < 1 OR p_width > 4096 OR p_height > 4096 THEN
    RAISE EXCEPTION 'Image dimensions are invalid'
      USING ERRCODE = '22023', HINT = 'INVALID_IMAGE_DIMENSIONS';
  END IF;

  IF p_content_sha256 IS NULL OR p_content_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'A valid SHA-256 content digest is required'
      USING ERRCODE = '22023', HINT = 'INVALID_IMAGE';
  END IF;

  SELECT *
  INTO v_item
  FROM public.menu_items
  WHERE restaurant_id = p_restaurant_id
    AND id = p_item_id
  FOR SHARE;

  IF v_item.id IS NULL THEN
    RAISE EXCEPTION 'Menu item not found'
      USING ERRCODE = 'P0001', HINT = 'MENU_ITEM_NOT_FOUND';
  END IF;

  IF v_item.is_archived THEN
    RAISE EXCEPTION 'Cannot upload media for an archived menu item'
      USING ERRCODE = 'P0001', HINT = 'MENU_ITEM_ARCHIVED';
  END IF;

  -- Lock and recompute authoritative per-restaurant storage quotas
  INSERT INTO public.restaurant_menu_storage_quotas (restaurant_id)
  VALUES (p_restaurant_id)
  ON CONFLICT (restaurant_id) DO NOTHING;

  SELECT *
  INTO v_quota
  FROM public.restaurant_menu_storage_quotas
  WHERE restaurant_id = p_restaurant_id
  FOR UPDATE;

  -- Expire stale pending reservations before recomputing quotas & checking pending limit
  UPDATE public.menu_item_media
  SET status = 'expired'
  WHERE restaurant_id = p_restaurant_id
    AND status = 'reserved'
    AND expires_at <= now();

  PERFORM public.internal_recompute_menu_storage_quotas(p_restaurant_id);

  SELECT *
  INTO v_quota
  FROM public.restaurant_menu_storage_quotas
  WHERE restaurant_id = p_restaurant_id;

  SELECT count(*)::integer
  INTO v_pending_count
  FROM public.menu_item_media
  WHERE restaurant_id = p_restaurant_id
    AND status IN ('reserved', 'uploaded');

  IF v_pending_count >= v_policy.max_pending_reservations_per_restaurant THEN
    RAISE EXCEPTION 'Too many pending image uploads for this restaurant'
      USING ERRCODE = 'P0001', HINT = 'STORAGE_QUOTA_EXCEEDED';
  END IF;

  -- Permit legitimate replacement on an item that already has a primary_media_id,
  -- while bounding total new-item image slots under concurrency.
  IF v_item.primary_media_id IS NULL THEN
    SELECT count(*)::integer
    INTO v_pending_new_item_slots
    FROM public.menu_item_media AS m
    JOIN public.menu_items AS i
      ON i.restaurant_id = m.restaurant_id
     AND i.id = m.item_id
    WHERE m.restaurant_id = p_restaurant_id
      AND m.status = 'reserved'
      AND m.expires_at > now()
      AND i.primary_media_id IS NULL;

    IF (v_quota.active_image_count + v_pending_new_item_slots) >= v_policy.max_active_images_per_restaurant THEN
      RAISE EXCEPTION 'Restaurant has reached the maximum number of menu images'
        USING ERRCODE = 'P0001', HINT = 'STORAGE_QUOTA_EXCEEDED';
    END IF;
  END IF;

  IF (v_quota.total_storage_bytes + p_byte_size) > v_policy.max_total_storage_bytes_per_restaurant THEN
    RAISE EXCEPTION 'Restaurant menu image storage quota exceeded'
      USING ERRCODE = 'P0001', HINT = 'STORAGE_QUOTA_EXCEEDED';
  END IF;

  -- Lock and enforce per-user fixed-window upload limit
  INSERT INTO public.user_menu_upload_quotas (user_id)
  VALUES (v_admin.actor_user_id)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT *
  INTO v_user_quota
  FROM public.user_menu_upload_quotas
  WHERE user_id = v_admin.actor_user_id
  FOR UPDATE;

  IF v_user_quota.window_started_at <= (now() - make_interval(secs => v_policy.upload_window_seconds)) THEN
    UPDATE public.user_menu_upload_quotas
    SET window_started_at = now(), window_upload_count = 1
    WHERE user_id = v_admin.actor_user_id;
  ELSIF v_user_quota.window_upload_count >= v_policy.max_uploads_per_user_window THEN
    RAISE EXCEPTION 'Upload rate quota exceeded'
      USING ERRCODE = 'P0001', HINT = 'STORAGE_QUOTA_EXCEEDED';
  ELSE
    UPDATE public.user_menu_upload_quotas
    SET window_upload_count = window_upload_count + 1
    WHERE user_id = v_admin.actor_user_id;
  END IF;

  v_media_id := gen_random_uuid();
  v_object_path := p_restaurant_id::text || '/' || p_item_id::text || '/' || v_media_id::text || '.webp';
  v_expires_at := now() + make_interval(secs => v_policy.reservation_ttl_seconds);

  INSERT INTO public.menu_item_media (
    id,
    restaurant_id,
    item_id,
    bucket_id,
    object_path,
    status,
    mime_type,
    byte_size,
    width,
    height,
    content_sha256,
    reserved_by,
    expires_at
  )
  VALUES (
    v_media_id,
    p_restaurant_id,
    p_item_id,
    'menu-images',
    v_object_path,
    'reserved',
    'image/webp',
    p_byte_size,
    p_width,
    p_height,
    p_content_sha256,
    v_admin.actor_user_id,
    v_expires_at
  );

  PERFORM public.internal_recompute_menu_storage_quotas(p_restaurant_id);

  RETURN jsonb_build_object(
    'mediaId', v_media_id,
    'bucketId', 'menu-images',
    'objectPath', v_object_path,
    'expiresAt', v_expires_at
  );
END;
$$;

ALTER FUNCTION public.reserve_menu_item_media_upload(uuid, uuid, uuid, integer, integer, integer, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.reserve_menu_item_media_upload(uuid, uuid, uuid, integer, integer, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_menu_item_media_upload(uuid, uuid, uuid, integer, integer, integer, text) TO service_role;

DROP FUNCTION IF EXISTS public.commit_menu_item_media_attachment(uuid, uuid, uuid, uuid, integer);

CREATE OR REPLACE FUNCTION public.commit_menu_item_media_attachment(
  p_restaurant_id uuid,
  p_item_id uuid,
  p_media_id uuid,
  p_actor_user_id uuid,
  p_expected_item_version integer,
  p_verified_sha256 text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin record;
  v_item public.menu_items%ROWTYPE;
  v_media public.menu_item_media%ROWTYPE;
  v_prev_media public.menu_item_media%ROWTYPE;
  v_updated_item public.menu_items%ROWTYPE;
  v_obj_size bigint;
  v_obj_mime text;
  v_prev_path text := NULL;
  v_prev_id uuid := NULL;
BEGIN
  IF p_item_id IS NULL OR p_media_id IS NULL THEN
    RAISE EXCEPTION 'Item ID and Media ID are required'
      USING ERRCODE = '22023';
  END IF;

  IF p_expected_item_version IS NULL OR p_expected_item_version < 1 THEN
    RAISE EXCEPTION 'A valid expected item version is required for media attachment'
      USING ERRCODE = '22023', HINT = 'INVALID_VERSION';
  END IF;

  SELECT * INTO v_admin FROM public.internal_assert_menu_admin_actor(p_restaurant_id, p_actor_user_id, true);

  SELECT *
  INTO v_item
  FROM public.menu_items
  WHERE restaurant_id = p_restaurant_id
    AND id = p_item_id
  FOR UPDATE;

  IF v_item.id IS NULL THEN
    RAISE EXCEPTION 'Menu item not found'
      USING ERRCODE = 'P0001', HINT = 'MENU_ITEM_NOT_FOUND';
  END IF;

  IF v_item.is_archived THEN
    RAISE EXCEPTION 'Cannot attach media to an archived menu item'
      USING ERRCODE = 'P0001', HINT = 'MENU_ITEM_ARCHIVED';
  END IF;

  IF v_item.version <> p_expected_item_version THEN
    RAISE EXCEPTION 'Menu item was updated by another session'
      USING ERRCODE = 'P0001', HINT = 'MENU_VERSION_CONFLICT';
  END IF;

  SELECT *
  INTO v_media
  FROM public.menu_item_media
  WHERE restaurant_id = p_restaurant_id
    AND item_id = p_item_id
    AND id = p_media_id
  FOR UPDATE;

  IF v_media.id IS NULL THEN
    RAISE EXCEPTION 'Media reservation not found'
      USING ERRCODE = 'P0001', HINT = 'MEDIA_NOT_FOUND';
  END IF;

  IF v_media.status <> 'reserved' OR v_media.expires_at <= now() THEN
    UPDATE public.menu_item_media
    SET status = CASE WHEN status = 'reserved' AND expires_at <= now() THEN 'expired' ELSE status END
    WHERE restaurant_id = p_restaurant_id
      AND id = v_media.id;
    PERFORM public.internal_recompute_menu_storage_quotas(p_restaurant_id);
    RAISE EXCEPTION 'Upload reservation expired or invalid'
      USING ERRCODE = 'P0001', HINT = 'UPLOAD_RESERVATION_EXPIRED';
  END IF;

  -- Verify physical Storage object existence and authoritative Storage metadata
  SELECT
    NULLIF(o.metadata ->> 'size', '')::bigint,
    lower(COALESCE(o.metadata ->> 'mimetype', ''))
  INTO v_obj_size, v_obj_mime
  FROM storage.objects AS o
  WHERE o.bucket_id = 'menu-images'
    AND o.name = v_media.object_path;

  IF v_obj_size IS NULL THEN
    RAISE EXCEPTION 'Uploaded image object does not exist in storage'
      USING ERRCODE = 'P0001', HINT = 'STORAGE_OBJECT_MISSING';
  END IF;

  IF v_obj_size <> v_media.byte_size OR v_obj_mime <> 'image/webp' THEN
    RAISE EXCEPTION 'Storage object metadata does not match verified media record'
      USING ERRCODE = 'P0001', HINT = 'STORAGE_OBJECT_MISMATCH';
  END IF;

  IF p_verified_sha256 IS NULL
    OR btrim(p_verified_sha256) !~ '^[0-9a-fA-F]{64}$'
    OR lower(btrim(p_verified_sha256)) IS DISTINCT FROM v_media.content_sha256
  THEN
    RAISE EXCEPTION 'Stored image digest does not match verified upload checksum'
      USING ERRCODE = 'P0001', HINT = 'STORAGE_OBJECT_MISMATCH';
  END IF;

  -- Mark previous primary media (if any) as deletion_pending without deleting yet
  IF v_item.primary_media_id IS NOT NULL AND v_item.primary_media_id <> v_media.id THEN
    SELECT *
    INTO v_prev_media
    FROM public.menu_item_media
    WHERE restaurant_id = p_restaurant_id
      AND item_id = p_item_id
      AND id = v_item.primary_media_id
    FOR UPDATE;

    IF v_prev_media.id IS NOT NULL THEN
      UPDATE public.menu_item_media
      SET
        status = 'deletion_pending',
        deletion_requested_at = now()
      WHERE restaurant_id = p_restaurant_id
        AND id = v_prev_media.id;
      v_prev_id := v_prev_media.id;
      v_prev_path := v_prev_media.object_path;
    END IF;
  END IF;

  UPDATE public.menu_item_media
  SET
    status = 'attached',
    attached_at = now()
  WHERE restaurant_id = p_restaurant_id
    AND id = v_media.id;

  UPDATE public.menu_items
  SET
    primary_media_id = v_media.id,
    version = version + 1
  WHERE restaurant_id = p_restaurant_id
    AND id = p_item_id
  RETURNING * INTO v_updated_item;

  PERFORM public.internal_recompute_menu_storage_quotas(p_restaurant_id);

  INSERT INTO public.restaurant_staff_audit_logs (
    restaurant_id,
    actor_user_id,
    action,
    target_menu_item_id
  )
  VALUES (
    p_restaurant_id,
    v_admin.actor_user_id,
    'menu_item_media_attached',
    v_updated_item.id
  );

  RETURN jsonb_build_object(
    'itemId', v_updated_item.id,
    'itemVersion', v_updated_item.version,
    'mediaId', v_media.id,
    'objectPath', v_media.object_path,
    'previousMediaId', v_prev_id,
    'previousObjectPath', v_prev_path
  );
END;
$$;

ALTER FUNCTION public.commit_menu_item_media_attachment(uuid, uuid, uuid, uuid, integer, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.commit_menu_item_media_attachment(uuid, uuid, uuid, uuid, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commit_menu_item_media_attachment(uuid, uuid, uuid, uuid, integer, text) TO service_role;

CREATE OR REPLACE FUNCTION public.detach_menu_item_media(
  p_restaurant_id uuid,
  p_item_id uuid,
  p_actor_user_id uuid,
  p_expected_item_version integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin record;
  v_item public.menu_items%ROWTYPE;
  v_updated public.menu_items%ROWTYPE;
  v_prev_media public.menu_item_media%ROWTYPE;
  v_prev_path text := NULL;
BEGIN
  IF p_item_id IS NULL OR p_expected_item_version IS NULL OR p_expected_item_version < 1 THEN
    RAISE EXCEPTION 'Item ID and valid version are required'
      USING ERRCODE = '22023', HINT = 'INVALID_VERSION';
  END IF;

  SELECT * INTO v_admin FROM public.internal_assert_menu_admin_actor(p_restaurant_id, p_actor_user_id, true);

  SELECT *
  INTO v_item
  FROM public.menu_items
  WHERE restaurant_id = p_restaurant_id
    AND id = p_item_id
  FOR UPDATE;

  IF v_item.id IS NULL THEN
    RAISE EXCEPTION 'Menu item not found'
      USING ERRCODE = 'P0001', HINT = 'MENU_ITEM_NOT_FOUND';
  END IF;

  IF v_item.version <> p_expected_item_version THEN
    RAISE EXCEPTION 'Menu item was updated by another session'
      USING ERRCODE = 'P0001', HINT = 'MENU_VERSION_CONFLICT';
  END IF;

  IF v_item.primary_media_id IS NOT NULL THEN
    SELECT *
    INTO v_prev_media
    FROM public.menu_item_media
    WHERE restaurant_id = p_restaurant_id
      AND item_id = p_item_id
      AND id = v_item.primary_media_id
    FOR UPDATE;

    IF v_prev_media.id IS NOT NULL THEN
      UPDATE public.menu_item_media
      SET
        status = 'deletion_pending',
        deletion_requested_at = now()
      WHERE restaurant_id = p_restaurant_id
        AND id = v_prev_media.id;
      v_prev_path := v_prev_media.object_path;
    END IF;
  END IF;

  UPDATE public.menu_items
  SET
    primary_media_id = NULL,
    version = version + 1
  WHERE restaurant_id = p_restaurant_id
    AND id = p_item_id
  RETURNING * INTO v_updated;

  PERFORM public.internal_recompute_menu_storage_quotas(p_restaurant_id);

  INSERT INTO public.restaurant_staff_audit_logs (
    restaurant_id,
    actor_user_id,
    action,
    target_menu_item_id
  )
  VALUES (
    p_restaurant_id,
    v_admin.actor_user_id,
    'menu_item_media_removed',
    v_updated.id
  );

  RETURN jsonb_build_object(
    'itemId', v_updated.id,
    'itemVersion', v_updated.version,
    'previousMediaId', v_prev_media.id,
    'previousObjectPath', v_prev_path
  );
END;
$$;

ALTER FUNCTION public.detach_menu_item_media(uuid, uuid, uuid, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.detach_menu_item_media(uuid, uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.detach_menu_item_media(uuid, uuid, uuid, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.mark_menu_item_media_cleanup_state(
  p_restaurant_id uuid,
  p_media_id uuid,
  p_new_status text,
  p_failure_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_media public.menu_item_media%ROWTYPE;
BEGIN
  IF p_restaurant_id IS NULL OR p_media_id IS NULL OR p_new_status NOT IN ('failed', 'deleted') THEN
    RAISE EXCEPTION 'Invalid media cleanup state parameters'
      USING ERRCODE = '22023';
  END IF;

  SELECT *
  INTO v_media
  FROM public.menu_item_media
  WHERE restaurant_id = p_restaurant_id
    AND id = p_media_id
  FOR UPDATE;

  IF v_media.id IS NULL THEN
    RAISE EXCEPTION 'Media record not found'
      USING ERRCODE = 'P0001', HINT = 'MEDIA_NOT_FOUND';
  END IF;

  -- Never mark an actively attached primary image as deleted/failed
  IF v_media.status = 'attached' THEN
    RAISE EXCEPTION 'Cannot clean up actively attached media'
      USING ERRCODE = 'P0001', HINT = 'MEDIA_STILL_ATTACHED';
  END IF;

  IF v_media.status = 'deleted' THEN
    RAISE EXCEPTION 'Media is already in terminal deleted state'
      USING ERRCODE = 'P0001', HINT = 'INVALID_MEDIA_STATE_TRANSITION';
  END IF;

  IF p_new_status = 'deleted' THEN
    IF v_media.status NOT IN ('reserved', 'deletion_pending', 'failed', 'expired') THEN
      RAISE EXCEPTION 'Invalid transition to deleted status'
        USING ERRCODE = 'P0001', HINT = 'INVALID_MEDIA_STATE_TRANSITION';
    END IF;

    -- Verify physical deletion from storage.objects before allowing terminal deleted state & quota release
    IF EXISTS (
      SELECT 1
      FROM storage.objects AS o
      WHERE o.bucket_id = 'menu-images'
        AND o.name = v_media.object_path
    ) THEN
      RAISE EXCEPTION 'Cannot mark media deleted while Storage object still exists'
        USING ERRCODE = 'P0001', HINT = 'STORAGE_OBJECT_STILL_EXISTS';
    END IF;
  END IF;

  UPDATE public.menu_item_media
  SET
    status = p_new_status,
    deleted_at = CASE WHEN p_new_status = 'deleted' THEN now() ELSE deleted_at END,
    failure_reason = CASE WHEN p_new_status = 'failed' THEN left(btrim(COALESCE(p_failure_reason, 'Upload failed')), 200) ELSE NULL END
  WHERE restaurant_id = p_restaurant_id
    AND id = p_media_id;

  PERFORM public.internal_recompute_menu_storage_quotas(p_restaurant_id);

  RETURN jsonb_build_object(
    'mediaId', p_media_id,
    'status', p_new_status
  );
END;
$$;

ALTER FUNCTION public.mark_menu_item_media_cleanup_state(uuid, uuid, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.mark_menu_item_media_cleanup_state(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_menu_item_media_cleanup_state(uuid, uuid, text, text) TO service_role;

-- ----------------------------------------------------------------------------
-- 12. Privileges & Application RLS Policies (Read-Only for Admins; Zero Direct Writes)
-- ----------------------------------------------------------------------------
REVOKE ALL ON TABLE public.menu_categories FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.menu_items FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.menu_item_variants FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.menu_modifier_groups FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.menu_modifier_options FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.menu_item_media FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.menu_storage_policy_settings FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.restaurant_menu_storage_quotas FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.user_menu_upload_quotas FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE public.menu_categories TO authenticated;
GRANT SELECT ON TABLE public.menu_items TO authenticated;
GRANT SELECT ON TABLE public.menu_item_variants TO authenticated;
GRANT SELECT ON TABLE public.menu_modifier_groups TO authenticated;
GRANT SELECT ON TABLE public.menu_modifier_options TO authenticated;
GRANT SELECT ON TABLE public.menu_item_media TO authenticated;

ALTER TABLE public.menu_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.menu_categories FORCE ROW LEVEL SECURITY;
ALTER TABLE public.menu_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.menu_items FORCE ROW LEVEL SECURITY;
ALTER TABLE public.menu_item_variants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.menu_item_variants FORCE ROW LEVEL SECURITY;
ALTER TABLE public.menu_modifier_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.menu_modifier_groups FORCE ROW LEVEL SECURITY;
ALTER TABLE public.menu_modifier_options ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.menu_modifier_options FORCE ROW LEVEL SECURITY;
ALTER TABLE public.menu_item_media ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.menu_item_media FORCE ROW LEVEL SECURITY;
ALTER TABLE public.menu_storage_policy_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.menu_storage_policy_settings FORCE ROW LEVEL SECURITY;
ALTER TABLE public.restaurant_menu_storage_quotas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.restaurant_menu_storage_quotas FORCE ROW LEVEL SECURITY;
ALTER TABLE public.user_menu_upload_quotas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_menu_upload_quotas FORCE ROW LEVEL SECURITY;

CREATE POLICY menu_categories_select_admin
  ON public.menu_categories
  FOR SELECT
  TO authenticated
  USING (public.is_eligible_menu_admin(restaurant_id));

CREATE POLICY menu_items_select_admin
  ON public.menu_items
  FOR SELECT
  TO authenticated
  USING (public.is_eligible_menu_admin(restaurant_id));

CREATE POLICY menu_item_variants_select_admin
  ON public.menu_item_variants
  FOR SELECT
  TO authenticated
  USING (public.is_eligible_menu_admin(restaurant_id));

CREATE POLICY menu_modifier_groups_select_admin
  ON public.menu_modifier_groups
  FOR SELECT
  TO authenticated
  USING (public.is_eligible_menu_admin(restaurant_id));

CREATE POLICY menu_modifier_options_select_admin
  ON public.menu_modifier_options
  FOR SELECT
  TO authenticated
  USING (public.is_eligible_menu_admin(restaurant_id));

CREATE POLICY menu_item_media_select_admin
  ON public.menu_item_media
  FOR SELECT
  TO authenticated
  USING (public.is_eligible_menu_admin(restaurant_id));

-- ----------------------------------------------------------------------------
-- 13. Private Supabase Storage Bucket ('menu-images') & Tenant-Scoped RLS
-- ----------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'menu-images',
  'menu-images',
  false,
  5242880,
  ARRAY['image/webp']
)
ON CONFLICT (id) DO UPDATE
SET
  public = false,
  file_size_limit = 5242880,
  allowed_mime_types = ARRAY['image/webp'];

CREATE OR REPLACE FUNCTION public.can_access_menu_storage_object(
  p_bucket_id text,
  p_object_name text,
  p_mode text
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_parts text[];
  v_rest_id uuid;
  v_item_id uuid;
  v_media_id uuid;
  v_is_active_rest boolean;
  v_is_active_prof boolean;
  v_is_admin boolean;
  v_media public.menu_item_media%ROWTYPE;
BEGIN
  IF p_bucket_id IS DISTINCT FROM 'menu-images' OR v_uid IS NULL THEN
    RETURN false;
  END IF;

  IF p_object_name IS NULL OR p_object_name !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.webp$' THEN
    RETURN false;
  END IF;

  v_parts := string_to_array(p_object_name, '/');
  v_rest_id := v_parts[1]::uuid;
  v_item_id := v_parts[2]::uuid;
  v_media_id := replace(v_parts[3], '.webp', '')::uuid;

  -- Verify authoritative auth account (not deleted, not banned, confirmed email)
  IF NOT EXISTS (
    SELECT 1
    FROM auth.users AS u
    WHERE u.id = v_uid
      AND u.deleted_at IS NULL
      AND (u.banned_until IS NULL OR u.banned_until <= now())
      AND u.email_confirmed_at IS NOT NULL
  ) THEN
    RETURN false;
  END IF;

  SELECT is_active INTO v_is_active_prof FROM public.profiles WHERE id = v_uid;
  IF v_is_active_prof IS DISTINCT FROM true THEN
    RETURN false;
  END IF;

  SELECT is_active INTO v_is_active_rest FROM public.restaurants WHERE id = v_rest_id;
  IF v_is_active_rest IS DISTINCT FROM true THEN
    RETURN false;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.restaurant_members AS rm
    WHERE rm.restaurant_id = v_rest_id
      AND rm.user_id = v_uid
      AND rm.is_active = true
      AND rm.role IN ('owner', 'manager')
  )
  INTO v_is_admin;

  IF NOT v_is_admin THEN
    RETURN false;
  END IF;

  SELECT *
  INTO v_media
  FROM public.menu_item_media AS m
  WHERE m.id = v_media_id
    AND m.restaurant_id = v_rest_id
    AND m.item_id = v_item_id
    AND m.object_path = p_object_name;

  IF v_media.id IS NULL THEN
    RETURN false;
  END IF;

  IF p_mode = 'select' THEN
    RETURN v_media.status = 'attached';
  END IF;

  RETURN false;
END;
$$;

ALTER FUNCTION public.can_access_menu_storage_object(text, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.can_access_menu_storage_object(text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_access_menu_storage_object(text, text, text) TO authenticated;

DROP POLICY IF EXISTS menu_images_select_admin ON storage.objects;
CREATE POLICY menu_images_select_admin
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'menu-images'
    AND public.can_access_menu_storage_object(bucket_id, name, 'select')
  );

-- Direct INSERT/UPDATE/DELETE on 'menu-images' are intentionally NOT granted to authenticated;
-- only the trusted backend media publisher (after sharp sanitization) writes/removes objects.
DROP POLICY IF EXISTS menu_images_insert_admin ON storage.objects;
DROP POLICY IF EXISTS menu_images_update_admin ON storage.objects;
DROP POLICY IF EXISTS menu_images_delete_admin ON storage.objects;
