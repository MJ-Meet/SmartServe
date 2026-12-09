-- ============================================================================
-- SmartServe — Migration 001: Core Multi-Tenant Identity & Restaurant Schema
-- ============================================================================
-- Execution model:
--   ONE-TIME forward migration tracked by Supabase CLI migration history
--   (supabase_migrations.schema_migrations).
--   Explicit BEGIN/COMMIT statements are intentionally omitted so Supabase CLI
--   wraps the entire file in a single transaction cleanly (and Supabase SQL
--   Editor executes the multi-statement query inside an implicit transaction).
--   If run manually via psql, execute with:
--     psql --single-transaction -v ON_ERROR_STOP=1 -f 20261209095000_init_core_schema.sql
--
-- Scope:
--   - public.restaurants
--   - public.profiles (1:1 with auth.users; NO email column — Supabase Auth
--     is the single source of truth for email and password)
--   - public.restaurant_members (multi-restaurant many-to-many join table)
--   - Hardened SECURITY DEFINER RLS helpers & RPCs (owned by postgres,
--     SET search_path = '', fully schema-qualified)
--   - Deterministic triggers enforcing role hierarchy, target-profile active
--     validation, concurrency-safe last-active-owner protection (active AND
--     inactive restaurants), profile deactivation/deletion guards, and
--     restaurant reactivation guards
--   - Explicit least-privilege PostgreSQL grants + Row Level Security policies
--   - Pre-commit exact-signature ownership, search_path, and privilege assertions
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 0. Migration-Start Role & Capability Guard
--    Aborts immediately before any DDL runs if not executing as role "postgres"
--    with BYPASSRLS or SUPERUSER capability.
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_can_bypass_rls boolean;
BEGIN
  IF current_user <> 'postgres' THEN
    RAISE EXCEPTION
      'Migration 001 must execute as role "postgres" (current_user is "%"). Aborting safely.',
      current_user
      USING ERRCODE = '42501';
  END IF;

  SELECT (r.rolsuper OR r.rolbypassrls)
  INTO v_can_bypass_rls
  FROM pg_catalog.pg_roles AS r
  WHERE r.rolname = 'postgres';

  IF COALESCE(v_can_bypass_rls, false) = false THEN
    RAISE EXCEPTION
      'Role "postgres" lacks BYPASSRLS/SUPERUSER capability required by Migration 001 SECURITY DEFINER functions. Aborting safely.'
      USING ERRCODE = '42501';
  END IF;
END;
$$;

-- ----------------------------------------------------------------------------
-- 1. Shared updated_at Trigger Function (SECURITY INVOKER)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.set_updated_at() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_updated_at() FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 2. Core Tables
-- ----------------------------------------------------------------------------

-- 2a. Root tenant table: public.restaurants
CREATE TABLE public.restaurants (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name                text NOT NULL CHECK (btrim(name) <> ''),
  slug                text NOT NULL CHECK (
                        slug = lower(btrim(slug))
                        AND slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
                      ),
  description         text CHECK (description IS NULL OR btrim(description) <> ''),
  contact_email       text CHECK (
                        contact_email IS NULL
                        OR (
                          contact_email = lower(btrim(contact_email))
                          AND contact_email ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'
                        )
                      ),
  contact_phone       text CHECK (contact_phone IS NULL OR btrim(contact_phone) <> ''),
  address_line1       text,
  address_city        text,
  address_state       text,
  address_postal_code text,
  address_country     text,
  currency            text NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
  timezone            text NOT NULL DEFAULT 'Asia/Kolkata' CHECK (btrim(timezone) <> ''),
  tax_rate_percent    numeric(5,2) NOT NULL DEFAULT 0 CHECK (tax_rate_percent >= 0 AND tax_rate_percent <= 100),
  is_active           boolean NOT NULL DEFAULT true,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_restaurants_slug UNIQUE (slug)
);

-- 2b. Global user profile (1:1 with auth.users; intentionally stores NO email column)
CREATE TABLE public.profiles (
  id            uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name     text NOT NULL CHECK (btrim(full_name) <> ''),
  phone         text CHECK (phone IS NULL OR btrim(phone) <> ''),
  is_active     boolean NOT NULL DEFAULT true,
  last_login_at timestamptz DEFAULT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- 2c. Multi-restaurant membership join table (Many Users <-> Many Restaurants)
CREATE TABLE public.restaurant_members (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  role          text NOT NULL CHECK (role IN ('owner', 'manager', 'kitchen', 'waiter')),
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_restaurant_members_restaurant_user UNIQUE (restaurant_id, user_id)
);

-- ----------------------------------------------------------------------------
-- 3. Indexes
--    uq_restaurants_slug creates unique index on restaurants(slug).
--    uq_restaurant_members_restaurant_user creates unique index on
--    restaurant_members(restaurant_id, user_id) and serves future composite FKs.
-- ----------------------------------------------------------------------------
CREATE INDEX idx_restaurant_members_active_user
  ON public.restaurant_members (user_id)
  WHERE is_active = true;

CREATE INDEX idx_restaurant_members_active_restaurant_role
  ON public.restaurant_members (restaurant_id, role)
  WHERE is_active = true;

-- ----------------------------------------------------------------------------
-- 4. Hardened SECURITY DEFINER RLS Helper Functions & Non-PII Directory RPC
--    - Owned by postgres, SET search_path = '', fully schema-qualified
--    - STABLE, read-only
--    - Revoked from PUBLIC and anon; granted ONLY to authenticated
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_restaurant_member(p_restaurant_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.restaurant_members AS rm
    JOIN public.profiles AS p
      ON p.id = rm.user_id
    WHERE rm.restaurant_id = p_restaurant_id
      AND rm.user_id = auth.uid()
      AND rm.is_active = true
      AND p.is_active = true
  );
$$;

CREATE OR REPLACE FUNCTION public.has_restaurant_role(
  p_restaurant_id uuid,
  p_roles text[]
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.restaurant_members AS rm
    JOIN public.profiles AS p
      ON p.id = rm.user_id
    WHERE rm.restaurant_id = p_restaurant_id
      AND rm.user_id = auth.uid()
      AND rm.is_active = true
      AND p.is_active = true
      AND rm.role = ANY(p_roles)
  );
$$;

CREATE OR REPLACE FUNCTION public.is_restaurant_admin(p_restaurant_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public.has_restaurant_role(p_restaurant_id, ARRAY['owner', 'manager']);
$$;

CREATE OR REPLACE FUNCTION public.is_restaurant_owner(p_restaurant_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public.has_restaurant_role(p_restaurant_id, ARRAY['owner']);
$$;

-- Active coworker check: requires active membership & active profile for BOTH caller and target
CREATE OR REPLACE FUNCTION public.shares_restaurant_with(p_other_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.restaurant_members AS caller_rm
    JOIN public.profiles AS caller_p
      ON caller_p.id = caller_rm.user_id
    JOIN public.restaurant_members AS target_rm
      ON target_rm.restaurant_id = caller_rm.restaurant_id
    JOIN public.profiles AS target_p
      ON target_p.id = target_rm.user_id
    WHERE caller_rm.user_id = auth.uid()
      AND caller_rm.is_active = true
      AND caller_p.is_active = true
      AND target_rm.user_id = p_other_user_id
      AND target_rm.is_active = true
      AND target_p.is_active = true
  );
$$;

-- Admin staff-view check: active owner/manager may inspect profiles (incl. phone
-- and inactive staff) for members belonging to a restaurant they administer
CREATE OR REPLACE FUNCTION public.is_admin_of_member(p_target_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.restaurant_members AS caller_rm
    JOIN public.profiles AS caller_p
      ON caller_p.id = caller_rm.user_id
    JOIN public.restaurant_members AS target_rm
      ON target_rm.restaurant_id = caller_rm.restaurant_id
    WHERE caller_rm.user_id = auth.uid()
      AND caller_rm.is_active = true
      AND caller_p.is_active = true
      AND caller_rm.role IN ('owner', 'manager')
      AND target_rm.user_id = p_target_user_id
  );
$$;

-- Least-privilege coworker directory for ordinary staff (exposes NO phone / email / last_login_at)
CREATE OR REPLACE FUNCTION public.get_restaurant_coworkers(p_restaurant_id uuid)
RETURNS TABLE (
  user_id   uuid,
  full_name text,
  role      text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT rm.user_id, p.full_name, rm.role
  FROM public.restaurant_members AS rm
  JOIN public.profiles AS p
    ON p.id = rm.user_id
  WHERE rm.restaurant_id = p_restaurant_id
    AND rm.is_active = true
    AND p.is_active = true
    AND public.is_restaurant_member(p_restaurant_id)
  ORDER BY p.full_name;
$$;

ALTER FUNCTION public.is_restaurant_member(uuid) OWNER TO postgres;
ALTER FUNCTION public.has_restaurant_role(uuid, text[]) OWNER TO postgres;
ALTER FUNCTION public.is_restaurant_admin(uuid) OWNER TO postgres;
ALTER FUNCTION public.is_restaurant_owner(uuid) OWNER TO postgres;
ALTER FUNCTION public.shares_restaurant_with(uuid) OWNER TO postgres;
ALTER FUNCTION public.is_admin_of_member(uuid) OWNER TO postgres;
ALTER FUNCTION public.get_restaurant_coworkers(uuid) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.is_restaurant_member(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.has_restaurant_role(uuid, text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.is_restaurant_admin(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.is_restaurant_owner(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.shares_restaurant_with(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.is_admin_of_member(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_restaurant_coworkers(uuid) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.is_restaurant_member(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.has_restaurant_role(uuid, text[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_restaurant_admin(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_restaurant_owner(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.shares_restaurant_with(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_admin_of_member(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_restaurant_coworkers(uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 5. Deterministic Triggers (Ordered Alphabetically via trg_10 / trg_20 / trg_30 / trg_40)
-- ----------------------------------------------------------------------------

-- 5a. [trg_10] Actor Role-Hierarchy Trigger on public.restaurant_members (SECURITY INVOKER)
--     - Explicitly allowlists ONLY 'postgres' (e.g., SECURITY DEFINER RPCs
--       onboard_restaurant_owner / leave_restaurant) and 'service_role'.
--     - Fails closed for any unexpected role.
--     - Enforces owner/manager hierarchy & blocks direct self-UPDATE for 'authenticated'.
CREATE OR REPLACE FUNCTION public.enforce_restaurant_member_hierarchy()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_caller_id uuid := auth.uid();
  v_is_owner  boolean;
  v_is_mgr    boolean;
BEGIN
  IF current_user IN ('postgres', 'service_role') THEN
    RETURN NEW;
  END IF;

  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'Unauthorized execution role "%" for restaurant_members mutation', current_user
      USING ERRCODE = '42501';
  END IF;

  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required to manage restaurant members'
      USING ERRCODE = '42501';
  END IF;

  v_is_owner := public.is_restaurant_owner(NEW.restaurant_id);
  v_is_mgr   := public.has_restaurant_role(NEW.restaurant_id, ARRAY['manager']);

  IF TG_OP = 'INSERT' THEN
    IF v_is_owner THEN
      RETURN NEW;
    ELSIF v_is_mgr THEN
      IF NEW.role NOT IN ('kitchen', 'waiter') THEN
        RAISE EXCEPTION 'Managers can only appoint kitchen staff and waiters'
          USING ERRCODE = '42501';
      END IF;
      RETURN NEW;
    ELSE
      RAISE EXCEPTION 'Insufficient privileges to appoint restaurant members'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- TG_OP = 'UPDATE'
  IF NEW.restaurant_id IS DISTINCT FROM OLD.restaurant_id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'restaurant_id and user_id cannot be changed on an existing membership'
      USING ERRCODE = '42501';
  END IF;

  -- Direct self-UPDATE is disallowed for all roles; use leave_restaurant() to leave.
  IF OLD.user_id = v_caller_id THEN
    RAISE EXCEPTION 'Users cannot directly modify their own membership; use leave_restaurant() to leave'
      USING ERRCODE = '42501';
  END IF;

  IF v_is_owner THEN
    RETURN NEW;
  ELSIF v_is_mgr THEN
    IF OLD.role NOT IN ('kitchen', 'waiter') OR NEW.role NOT IN ('kitchen', 'waiter') THEN
      RAISE EXCEPTION 'Managers cannot modify, promote, or deactivate owner or manager memberships'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  ELSE
    RAISE EXCEPTION 'Insufficient privileges to modify restaurant members'
      USING ERRCODE = '42501';
  END IF;
END;
$$;

ALTER FUNCTION public.enforce_restaurant_member_hierarchy() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.enforce_restaurant_member_hierarchy() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_10_restaurant_members_enforce_hierarchy
  BEFORE INSERT OR UPDATE ON public.restaurant_members
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_restaurant_member_hierarchy();

-- 5b. [trg_20] Target Profile Validation Trigger on public.restaurant_members (SECURITY DEFINER)
--     Touches public.profiles(id = NEW.user_id) (SET updated_at = now()) when activating a
--     membership so concurrent profile deactivation or deletion serializes cleanly under
--     READ COMMITTED (blocking on row lock) AND REPEATABLE READ / SERIALIZABLE (raising 40001
--     on stale-snapshot write-skew). Blocks active memberships for missing or inactive profiles.
CREATE OR REPLACE FUNCTION public.validate_target_profile_active()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_profile_active boolean;
  v_needs_check    boolean := false;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_needs_check := (NEW.is_active = true);
  ELSIF TG_OP = 'UPDATE' THEN
    v_needs_check := (OLD.is_active = false AND NEW.is_active = true);
  END IF;

  IF v_needs_check THEN
    UPDATE public.profiles AS p
    SET updated_at = now()
    WHERE p.id = NEW.user_id
    RETURNING p.is_active INTO v_profile_active;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Target user profile does not exist'
        USING ERRCODE = '23503';
    END IF;

    IF v_profile_active = false THEN
      RAISE EXCEPTION 'Cannot create or activate restaurant membership for a deactivated user profile'
        USING ERRCODE = 'P0001',
              HINT = 'TARGET_PROFILE_INACTIVE';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.validate_target_profile_active() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.validate_target_profile_active() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_20_restaurant_members_validate_target_profile
  BEFORE INSERT OR UPDATE OF is_active ON public.restaurant_members
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_target_profile_active();

-- 5c. [trg_30] Concurrency-Safe Last-Active-Owner Trigger on public.restaurant_members (SECURITY DEFINER)
--     Runs AFTER UPDATE OR DELETE so multi-row statements evaluate true post-statement
--     owner counts (preventing same-CommandId BEFORE-trigger bypasses).
--     Touches public.restaurants(id) (SET updated_at = now()) so concurrent owner removals
--     serialize cleanly under READ COMMITTED AND trigger 40001 serialization failures under
--     REPEATABLE READ / SERIALIZABLE.
--     Enforces >= 1 active owner on BOTH active AND inactive restaurants; allows parent
--     DELETE FROM public.restaurants ON DELETE CASCADE when parent row is NOT FOUND.
CREATE OR REPLACE FUNCTION public.guard_last_active_owner_on_member()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_remaining_owners integer;
  v_loses_owner      boolean := false;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.restaurant_id IS DISTINCT FROM OLD.restaurant_id
       OR NEW.user_id IS DISTINCT FROM OLD.user_id THEN
      RAISE EXCEPTION 'restaurant_id and user_id cannot be changed on an existing membership'
        USING ERRCODE = '42501';
    END IF;

    v_loses_owner := (
      OLD.role = 'owner'
      AND OLD.is_active = true
      AND (NEW.role <> 'owner' OR NEW.is_active = false)
    );
  ELSIF TG_OP = 'DELETE' THEN
    v_loses_owner := (OLD.role = 'owner' AND OLD.is_active = true);
  END IF;

  IF v_loses_owner THEN
    UPDATE public.restaurants AS r
    SET updated_at = now()
    WHERE r.id = OLD.restaurant_id;

    IF FOUND THEN
      SELECT COUNT(*)
      INTO v_remaining_owners
      FROM public.restaurant_members AS rm
      JOIN public.profiles AS p
        ON p.id = rm.user_id
      WHERE rm.restaurant_id = OLD.restaurant_id
        AND rm.role = 'owner'
        AND rm.is_active = true
        AND p.is_active = true;

      IF v_remaining_owners < 1 THEN
        RAISE EXCEPTION 'Cannot remove, demote, or deactivate the last active owner of a restaurant'
          USING ERRCODE = 'P0001',
                HINT = 'LAST_ACTIVE_OWNER_REQUIRED';
      END IF;
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

ALTER FUNCTION public.guard_last_active_owner_on_member() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.guard_last_active_owner_on_member() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_30_restaurant_members_last_owner
  AFTER UPDATE OR DELETE ON public.restaurant_members
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_last_active_owner_on_member();

-- 5d. [trg_40] updated_at trigger on public.restaurant_members
CREATE TRIGGER trg_40_restaurant_members_set_updated_at
  BEFORE UPDATE ON public.restaurant_members
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- 5e. Profile Deactivation & Deletion Guard on public.profiles (SECURITY DEFINER)
--     Blocks deactivating (is_active: true -> false) OR deleting a profile
--     (including via auth.users ON DELETE CASCADE) while ANY active membership
--     exists in ANY restaurant (any role, active or inactive restaurant).
CREATE OR REPLACE FUNCTION public.guard_profile_no_active_memberships()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_active_memberships integer;
  v_needs_check        boolean := false;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_needs_check := true;
  ELSIF TG_OP = 'UPDATE' THEN
    v_needs_check := (OLD.is_active = true AND NEW.is_active = false);
  END IF;

  IF v_needs_check THEN
    SELECT COUNT(*)
    INTO v_active_memberships
    FROM public.restaurant_members AS rm
    WHERE rm.user_id = OLD.id
      AND rm.is_active = true;

    IF v_active_memberships > 0 THEN
      RAISE EXCEPTION 'Cannot deactivate or delete profile while user has % active restaurant membership(s). Offboard the user from all restaurants first.', v_active_memberships
        USING ERRCODE = 'P0001',
              HINT = 'ACTIVE_MEMBERSHIPS_EXIST';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.guard_profile_no_active_memberships() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.guard_profile_no_active_memberships() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_10_profiles_block_with_active_memberships
  BEFORE UPDATE OF is_active OR DELETE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_profile_no_active_memberships();

CREATE TRIGGER trg_20_profiles_set_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- 5f. Restaurant Reactivation Guard on public.restaurants (SECURITY DEFINER)
CREATE OR REPLACE FUNCTION public.guard_restaurant_reactivation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_active_owners integer;
BEGIN
  IF OLD.is_active = false AND NEW.is_active = true THEN
    SELECT COUNT(*)
    INTO v_active_owners
    FROM public.restaurant_members AS rm
    JOIN public.profiles AS p
      ON p.id = rm.user_id
    WHERE rm.restaurant_id = NEW.id
      AND rm.role = 'owner'
      AND rm.is_active = true
      AND p.is_active = true;

    IF v_active_owners < 1 THEN
      RAISE EXCEPTION 'Cannot reactivate restaurant without at least one active owner'
        USING ERRCODE = 'P0001',
              HINT = 'ACTIVE_OWNER_REQUIRED';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.guard_restaurant_reactivation() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.guard_restaurant_reactivation() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_10_restaurants_guard_reactivation
  BEFORE UPDATE OF is_active ON public.restaurants
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_restaurant_reactivation();

CREATE TRIGGER trg_20_restaurants_set_updated_at
  BEFORE UPDATE ON public.restaurants
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 6. Atomic, Escalation-Proof Owner Onboarding RPC (SECURITY DEFINER)
--    - Reads authoritative email & confirmation status from auth.users via auth.uid()
--    - Rejects unconfirmed, deleted, banned, or deactivated accounts
--    - Atomically upserts public.profiles, creates public.restaurants, and
--      grants hardcoded role = 'owner' ONLY for the newly created restaurant
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.onboard_restaurant_owner(
  p_full_name           text,
  p_restaurant_name     text,
  p_slug                text,
  p_phone               text DEFAULT NULL,
  p_description         text DEFAULT NULL,
  p_contact_email       text DEFAULT NULL,
  p_contact_phone       text DEFAULT NULL,
  p_address_line1       text DEFAULT NULL,
  p_address_city        text DEFAULT NULL,
  p_address_state       text DEFAULT NULL,
  p_address_postal_code text DEFAULT NULL,
  p_address_country     text DEFAULT NULL,
  p_currency            text DEFAULT 'INR',
  p_timezone            text DEFAULT 'Asia/Kolkata',
  p_tax_rate_percent    numeric DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id          uuid := auth.uid();
  v_auth_email       text;
  v_email_confirmed  timestamptz;
  v_deleted_at       timestamptz;
  v_banned_until     timestamptz;
  v_profile          public.profiles;
  v_restaurant       public.restaurants;
  v_membership       public.restaurant_members;
  v_clean_full_name  text;
  v_clean_rest_name  text;
  v_clean_slug       text;
  v_clean_contact_em text;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required for restaurant onboarding'
      USING ERRCODE = '42501';
  END IF;

  SELECT u.email, u.email_confirmed_at, u.deleted_at, u.banned_until
  INTO v_auth_email, v_email_confirmed, v_deleted_at, v_banned_until
  FROM auth.users AS u
  WHERE u.id = v_user_id;

  IF NOT FOUND OR v_deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Authenticated user record not found'
      USING ERRCODE = '42501';
  END IF;

  IF v_banned_until IS NOT NULL AND v_banned_until > now() THEN
    RAISE EXCEPTION 'Suspended accounts cannot onboard a restaurant'
      USING ERRCODE = '42501';
  END IF;

  IF v_auth_email IS NULL OR btrim(v_auth_email) = '' THEN
    RAISE EXCEPTION 'Account must have a valid email address'
      USING ERRCODE = '22023';
  END IF;

  IF v_email_confirmed IS NULL THEN
    RAISE EXCEPTION 'Please confirm your email address before creating a restaurant'
      USING ERRCODE = '42501';
  END IF;

  v_clean_full_name  := btrim(COALESCE(p_full_name, ''));
  v_clean_rest_name  := btrim(COALESCE(p_restaurant_name, ''));
  v_clean_slug       := regexp_replace(
                          regexp_replace(lower(btrim(COALESCE(p_slug, ''))), '\s+', '-', 'g'),
                          '-+', '-', 'g'
                        );
  v_clean_contact_em := NULLIF(lower(btrim(COALESCE(p_contact_email, ''))), '');

  IF v_clean_full_name = '' THEN
    RAISE EXCEPTION 'Full name is required' USING ERRCODE = '22023';
  END IF;

  IF v_clean_rest_name = '' THEN
    RAISE EXCEPTION 'Restaurant name is required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_profile
  FROM public.profiles
  WHERE id = v_user_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_profile.is_active = false THEN
      RAISE EXCEPTION 'Deactivated user profiles cannot onboard a restaurant'
        USING ERRCODE = '42501';
    END IF;

    UPDATE public.profiles
    SET
      full_name = COALESCE(NULLIF(v_clean_full_name, ''), full_name),
      phone     = COALESCE(NULLIF(btrim(COALESCE(p_phone, '')), ''), phone)
    WHERE id = v_user_id
    RETURNING * INTO v_profile;
  ELSE
    INSERT INTO public.profiles (id, full_name, phone)
    VALUES (
      v_user_id,
      v_clean_full_name,
      NULLIF(btrim(COALESCE(p_phone, '')), '')
    )
    RETURNING * INTO v_profile;
  END IF;

  INSERT INTO public.restaurants (
    name, slug, description, contact_email, contact_phone,
    address_line1, address_city, address_state, address_postal_code, address_country,
    currency, timezone, tax_rate_percent
  )
  VALUES (
    v_clean_rest_name,
    v_clean_slug,
    NULLIF(btrim(COALESCE(p_description, '')), ''),
    v_clean_contact_em,
    NULLIF(btrim(COALESCE(p_contact_phone, '')), ''),
    NULLIF(btrim(COALESCE(p_address_line1, '')), ''),
    NULLIF(btrim(COALESCE(p_address_city, '')), ''),
    NULLIF(btrim(COALESCE(p_address_state, '')), ''),
    NULLIF(btrim(COALESCE(p_address_postal_code, '')), ''),
    NULLIF(btrim(COALESCE(p_address_country, '')), ''),
    upper(btrim(COALESCE(NULLIF(p_currency, ''), 'INR'))),
    btrim(COALESCE(NULLIF(p_timezone, ''), 'Asia/Kolkata')),
    COALESCE(p_tax_rate_percent, 0)
  )
  RETURNING * INTO v_restaurant;

  INSERT INTO public.restaurant_members (restaurant_id, user_id, role, is_active)
  VALUES (v_restaurant.id, v_user_id, 'owner', true)
  RETURNING * INTO v_membership;

  RETURN jsonb_build_object(
    'restaurant', to_jsonb(v_restaurant),
    'profile', to_jsonb(v_profile) || jsonb_build_object('email', lower(btrim(v_auth_email))),
    'membership', to_jsonb(v_membership)
  );
END;
$$;

ALTER FUNCTION public.onboard_restaurant_owner(
  text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric
) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.onboard_restaurant_owner(
  text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.onboard_restaurant_owner(
  text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric
) TO authenticated;

-- ----------------------------------------------------------------------------
-- 7. Dedicated Membership Self-Offboarding RPC (public.leave_restaurant)
--    - Identifies caller strictly via auth.uid() (never accepts caller user_id)
--    - Verifies active profile and active membership BEFORE locking restaurants
--      (prevents cross-tenant lock contention and restaurant existence oracles)
--    - Maintains top-down lock order (restaurants -> restaurant_members) for
--      verified members; trg_30_restaurant_members_last_owner fires unconditionally
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.leave_restaurant(p_restaurant_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller_id      uuid := auth.uid();
  v_profile_active boolean;
  v_has_membership boolean;
  v_membership     public.restaurant_members;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required to leave a restaurant'
      USING ERRCODE = '42501';
  END IF;

  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'restaurant_id is required'
      USING ERRCODE = '22023';
  END IF;

  SELECT p.is_active
  INTO v_profile_active
  FROM public.profiles AS p
  WHERE p.id = v_caller_id;

  IF NOT FOUND OR v_profile_active = false THEN
    RAISE EXCEPTION 'Active user profile not found'
      USING ERRCODE = '42501';
  END IF;

  -- Check membership before acquiring any lock on public.restaurants so non-members
  -- cannot probe restaurant existence or lock another tenant's restaurant row.
  SELECT EXISTS (
    SELECT 1
    FROM public.restaurant_members AS rm
    WHERE rm.restaurant_id = p_restaurant_id
      AND rm.user_id = v_caller_id
      AND rm.is_active = true
  )
  INTO v_has_membership;

  IF NOT v_has_membership THEN
    RAISE EXCEPTION 'No active membership found for this restaurant'
      USING ERRCODE = 'P0001',
            HINT = 'ACTIVE_MEMBERSHIP_NOT_FOUND';
  END IF;

  -- Maintain top-down lock order (restaurants -> restaurant_members)
  PERFORM 1
  FROM public.restaurants AS r
  WHERE r.id = p_restaurant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No active membership found for this restaurant'
      USING ERRCODE = 'P0001',
            HINT = 'ACTIVE_MEMBERSHIP_NOT_FOUND';
  END IF;

  SELECT *
  INTO v_membership
  FROM public.restaurant_members AS rm
  WHERE rm.restaurant_id = p_restaurant_id
    AND rm.user_id = v_caller_id
    AND rm.is_active = true
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No active membership found for this restaurant'
      USING ERRCODE = 'P0001',
            HINT = 'ACTIVE_MEMBERSHIP_NOT_FOUND';
  END IF;

  UPDATE public.restaurant_members
  SET is_active = false
  WHERE id = v_membership.id
  RETURNING * INTO v_membership;

  RETURN to_jsonb(v_membership);
END;
$$;

ALTER FUNCTION public.leave_restaurant(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.leave_restaurant(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.leave_restaurant(uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 8. Explicit PostgreSQL Table & Column Privileges (Least Privilege)
-- ----------------------------------------------------------------------------
REVOKE ALL ON TABLE
  public.restaurants,
  public.profiles,
  public.restaurant_members
FROM PUBLIC, anon, authenticated;

-- public.restaurants: SELECT + editable venue columns; no direct INSERT/DELETE
GRANT SELECT ON TABLE public.restaurants TO authenticated;
GRANT UPDATE (
  name, slug, description, contact_email, contact_phone,
  address_line1, address_city, address_state, address_postal_code, address_country,
  currency, timezone, tax_rate_percent, is_active
) ON TABLE public.restaurants TO authenticated;

-- public.profiles: SELECT + self-editable non-sensitive columns only; no INSERT/DELETE
GRANT SELECT ON TABLE public.profiles TO authenticated;
GRANT UPDATE (full_name, phone) ON TABLE public.profiles TO authenticated;

-- public.restaurant_members: SELECT, column-restricted INSERT (prevents overriding
-- system-managed id/created_at/updated_at), UPDATE(role, is_active); no DELETE
GRANT SELECT ON TABLE public.restaurant_members TO authenticated;
GRANT INSERT (restaurant_id, user_id, role, is_active) ON TABLE public.restaurant_members TO authenticated;
GRANT UPDATE (role, is_active) ON TABLE public.restaurant_members TO authenticated;

-- ----------------------------------------------------------------------------
-- 9. Row Level Security (RLS) Policies
-- ----------------------------------------------------------------------------
ALTER TABLE public.restaurants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.restaurant_members ENABLE ROW LEVEL SECURITY;

-- 9a. public.restaurants
CREATE POLICY restaurants_select_member
  ON public.restaurants
  FOR SELECT
  TO authenticated
  USING (public.is_restaurant_member(id));

CREATE POLICY restaurants_update_owner
  ON public.restaurants
  FOR UPDATE
  TO authenticated
  USING (public.is_restaurant_owner(id))
  WITH CHECK (public.is_restaurant_owner(id));

-- 9b. public.profiles (least-privilege privacy: self OR restaurant owner/manager only)
CREATE POLICY profiles_select_self_or_admin
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING (
    id = auth.uid()
    OR public.is_admin_of_member(id)
  );

CREATE POLICY profiles_update_self
  ON public.profiles
  FOR UPDATE
  TO authenticated
  USING (id = auth.uid() AND is_active = true)
  WITH CHECK (id = auth.uid() AND is_active = true);

-- 9c. public.restaurant_members (strict owner vs manager hierarchy; direct self-UPDATE disallowed)
CREATE POLICY restaurant_members_select_self_or_tenant
  ON public.restaurant_members
  FOR SELECT
  TO authenticated
  USING (
    user_id = auth.uid()
    OR public.is_restaurant_member(restaurant_id)
  );

CREATE POLICY restaurant_members_insert_by_hierarchy
  ON public.restaurant_members
  FOR INSERT
  TO authenticated
  WITH CHECK (
    (public.is_restaurant_owner(restaurant_id) AND role IN ('owner', 'manager', 'kitchen', 'waiter'))
    OR
    (public.has_restaurant_role(restaurant_id, ARRAY['manager']) AND role IN ('kitchen', 'waiter'))
  );

CREATE POLICY restaurant_members_update_by_hierarchy
  ON public.restaurant_members
  FOR UPDATE
  TO authenticated
  USING (
    user_id <> auth.uid()
    AND (
      public.is_restaurant_owner(restaurant_id)
      OR
      (public.has_restaurant_role(restaurant_id, ARRAY['manager']) AND role IN ('kitchen', 'waiter'))
    )
  )
  WITH CHECK (
    user_id <> auth.uid()
    AND (
      public.is_restaurant_owner(restaurant_id)
      OR
      (public.has_restaurant_role(restaurant_id, ARRAY['manager']) AND role IN ('kitchen', 'waiter'))
    )
  );

-- ----------------------------------------------------------------------------
-- 10. Pre-Commit Exact-Signature Ownership, search_path & Privilege Assertions
--     Raises P0001 (rolling back the entire migration transaction) on any drift.
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_failures       text;
  v_foreign_secdef text;
BEGIN
  WITH expected_functions (signature, expect_secdef, expect_auth_exec) AS (
    VALUES
      -- SECURITY DEFINER RLS helpers (6)
      ('public.is_restaurant_member(uuid)',                                                                         true,  true),
      ('public.has_restaurant_role(uuid, text[])',                                                                  true,  true),
      ('public.is_restaurant_admin(uuid)',                                                                          true,  true),
      ('public.is_restaurant_owner(uuid)',                                                                          true,  true),
      ('public.shares_restaurant_with(uuid)',                                                                       true,  true),
      ('public.is_admin_of_member(uuid)',                                                                           true,  true),
      -- SECURITY DEFINER RPCs (3)
      ('public.get_restaurant_coworkers(uuid)',                                                                     true,  true),
      ('public.onboard_restaurant_owner(text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric)', true, true),
      ('public.leave_restaurant(uuid)',                                                                             true,  true),
      -- SECURITY DEFINER trigger functions (4)
      ('public.validate_target_profile_active()',                                                                   true,  false),
      ('public.guard_last_active_owner_on_member()',                                                                true,  false),
      ('public.guard_profile_no_active_memberships()',                                                              true,  false),
      ('public.guard_restaurant_reactivation()',                                                                    true,  false),
      -- SECURITY INVOKER trigger functions (2)
      ('public.set_updated_at()',                                                                                   false, false),
      ('public.enforce_restaurant_member_hierarchy()',                                                              false, false)
  ),
  resolved AS (
    SELECT
      e.signature,
      e.expect_secdef,
      e.expect_auth_exec,
      p.oid,
      r.rolname AS owner_role,
      p.prosecdef,
      CASE
        WHEN p.oid IS NULL THEN NULL
        ELSE EXISTS (
          SELECT 1
          FROM pg_catalog.unnest(COALESCE(p.proconfig, ARRAY[]::text[])) AS cfg
          WHERE cfg IN ('search_path=', 'search_path=""')
        )
      END AS has_empty_search_path,
      CASE
        WHEN p.oid IS NULL THEN NULL
        ELSE EXISTS (
          SELECT 1
          FROM pg_catalog.aclexplode(
            COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))
          ) AS acl
          WHERE acl.grantee = 0
            AND acl.privilege_type = 'EXECUTE'
        )
      END AS public_has_exec,
      CASE
        WHEN p.oid IS NULL THEN NULL
        ELSE pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
      END AS anon_has_exec,
      CASE
        WHEN p.oid IS NULL THEN NULL
        ELSE pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
      END AS auth_has_exec
    FROM expected_functions AS e
    LEFT JOIN pg_catalog.pg_proc AS p
      ON p.oid = pg_catalog.to_regprocedure(e.signature)::oid
    LEFT JOIN pg_catalog.pg_roles AS r
      ON r.oid = p.proowner
  ),
  violations AS (
    SELECT
      signature,
      array_remove(ARRAY[
        CASE WHEN oid IS NULL THEN 'missing exact signature' END,
        CASE WHEN oid IS NOT NULL AND expect_secdef = true  AND prosecdef = false THEN 'expected SECURITY DEFINER but prosecdef=false' END,
        CASE WHEN oid IS NOT NULL AND expect_secdef = false AND prosecdef = true  THEN 'expected SECURITY INVOKER but prosecdef=true' END,
        CASE WHEN oid IS NOT NULL AND owner_role <> 'postgres' THEN format('owner is "%s", expected "postgres"', owner_role) END,
        CASE WHEN oid IS NOT NULL AND NOT has_empty_search_path THEN 'missing empty search_path' END,
        CASE WHEN oid IS NOT NULL AND public_has_exec THEN 'PUBLIC has EXECUTE' END,
        CASE WHEN oid IS NOT NULL AND anon_has_exec THEN 'anon has EXECUTE' END,
        CASE WHEN oid IS NOT NULL AND expect_auth_exec = true  AND NOT auth_has_exec THEN 'authenticated missing expected EXECUTE' END,
        CASE WHEN oid IS NOT NULL AND expect_auth_exec = false AND auth_has_exec     THEN 'authenticated unexpectedly has EXECUTE on trigger function' END
      ], NULL) AS reasons
    FROM resolved
  )
  SELECT string_agg(format('%s => [%s]', signature, array_to_string(reasons, '; ')), E'\n  ')
  INTO v_failures
  FROM violations
  WHERE cardinality(reasons) > 0;

  IF v_failures IS NOT NULL THEN
    RAISE EXCEPTION E'Migration 001 pre-commit verification failed:\n  %', v_failures
      USING ERRCODE = 'P0001';
  END IF;

  SELECT string_agg(
    format('public.%I(%s) [owner=%s]', p.proname, pg_catalog.pg_get_function_identity_arguments(p.oid), r.rolname),
    ', '
  )
  INTO v_foreign_secdef
  FROM pg_catalog.pg_proc AS p
  JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
  JOIN pg_catalog.pg_roles AS r ON r.oid = p.proowner
  WHERE n.nspname = 'public'
    AND p.prosecdef = true
    AND r.rolname <> 'postgres';

  IF v_foreign_secdef IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 001 verification failed: SECURITY DEFINER function(s) in public not owned by postgres: %', v_foreign_secdef
      USING ERRCODE = 'P0001';
  END IF;

  -- Verify authenticated cannot INSERT system-managed columns on restaurant_members
  IF pg_catalog.has_column_privilege('authenticated', 'public.restaurant_members', 'id', 'INSERT')
     OR pg_catalog.has_column_privilege('authenticated', 'public.restaurant_members', 'created_at', 'INSERT')
     OR pg_catalog.has_column_privilege('authenticated', 'public.restaurant_members', 'updated_at', 'INSERT')
     OR NOT pg_catalog.has_column_privilege('authenticated', 'public.restaurant_members', 'restaurant_id', 'INSERT')
     OR NOT pg_catalog.has_column_privilege('authenticated', 'public.restaurant_members', 'user_id', 'INSERT')
     OR NOT pg_catalog.has_column_privilege('authenticated', 'public.restaurant_members', 'role', 'INSERT')
     OR NOT pg_catalog.has_column_privilege('authenticated', 'public.restaurant_members', 'is_active', 'INSERT') THEN
    RAISE EXCEPTION 'Migration 001 verification failed: restaurant_members column INSERT privileges do not match least-privilege contract'
      USING ERRCODE = 'P0001';
  END IF;
END;
$$;
