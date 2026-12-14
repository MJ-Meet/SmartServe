-- ============================================================================
-- SmartServe — Migration 004: Owner Dashboard Summary & Hardened Settings RPC
-- ============================================================================
-- Execution model:
--   ONE-TIME forward migration tracked by Supabase CLI migration history
--   (supabase_migrations.schema_migrations).
--   Explicit BEGIN/COMMIT statements are omitted so Supabase CLI wraps the
--   entire migration in a single transaction cleanly.
--
-- Prerequisites:
--   - Migrations 001, 002, and 003 applied.
--   - Must execute as role "postgres" with BYPASSRLS or SUPERUSER capability.
--
-- Scope:
--   1. Adds public.restaurants.settings_version (integer NOT NULL DEFAULT 1)
--      to provide reliable optimistic concurrency decoupled from
--      restaurants.updated_at (which is also touched by M001/M003 row-lock
--      serialization).
--   2. Extends public.restaurant_staff_audit_logs.action CHECK constraint to
--      include 'restaurant_settings_updated'.
--   3. Closes direct authenticated UPDATE bypasses on public.restaurants
--      (table-level and all 14 M001 column-level UPDATE grants revoked;
--      restaurants_update_owner policy dropped) so direct Supabase clients
--      cannot bypass settings_version concurrency, slug/is_active immutability,
--      IANA timezone validation, or authoritative auth.users eligibility.
--      SELECT remains protected by restaurants_select_member RLS.
--   4. Adds two hardened SECURITY DEFINER RPCs owned by postgres with
--      SET search_path = '':
--        - public.get_restaurant_dashboard_summary(uuid)
--        - public.update_restaurant_settings(uuid, integer, text, text, text,
--            text, text, text, text, text, text, text, text, numeric)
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
      'Migration 004 must execute as role "postgres" (current_user is "%"). Aborting safely.',
      current_user
      USING ERRCODE = '42501';
  END IF;

  SELECT (r.rolsuper OR r.rolbypassrls)
  INTO v_can_bypass_rls
  FROM pg_catalog.pg_roles AS r
  WHERE r.rolname = 'postgres';

  IF COALESCE(v_can_bypass_rls, false) = false THEN
    RAISE EXCEPTION
      'Role "postgres" lacks BYPASSRLS/SUPERUSER capability required by Migration 004 SECURITY DEFINER functions. Aborting safely.'
      USING ERRCODE = '42501';
  END IF;

  IF to_regclass('public.restaurants') IS NULL
     OR to_regclass('public.profiles') IS NULL
     OR to_regclass('public.restaurant_members') IS NULL
     OR to_regclass('public.restaurant_invitations') IS NULL
     OR to_regclass('public.restaurant_staff_audit_logs') IS NULL
     OR to_regprocedure('public.assert_eligible_auth_account(uuid, boolean)') IS NULL THEN
    RAISE EXCEPTION
      'Migrations 001, 002, and 003 are required before applying Migration 004.'
      USING ERRCODE = '42P01';
  END IF;
END;
$$;

-- ----------------------------------------------------------------------------
-- 1. Dedicated Settings Optimistic Concurrency Version on public.restaurants
--    Decoupled from updated_at so staff/invitation row locks never trigger
--    false optimistic-concurrency conflicts on business profile edits.
-- ----------------------------------------------------------------------------
ALTER TABLE public.restaurants
  ADD COLUMN settings_version integer NOT NULL DEFAULT 1
  CONSTRAINT chk_restaurants_settings_version_positive CHECK (settings_version >= 1);

-- ----------------------------------------------------------------------------
-- 2. Extend Staff Audit Log Actions to Record Restaurant Settings Updates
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
      'restaurant_settings_updated'
    )
  );

-- ----------------------------------------------------------------------------
-- 3. Close Direct Authenticated UPDATE Bypass Paths on public.restaurants
--    All business profile and operational preference edits must flow through
--    public.update_restaurant_settings(...). SELECT remains protected by RLS.
--    All existing triggers (trg_10_restaurants_guard_reactivation and
--    trg_20_restaurants_set_updated_at) remain intact.
-- ----------------------------------------------------------------------------
REVOKE INSERT, UPDATE, DELETE ON TABLE public.restaurants FROM PUBLIC, anon, authenticated;
REVOKE UPDATE (
  name,
  slug,
  description,
  contact_email,
  contact_phone,
  address_line1,
  address_city,
  address_state,
  address_postal_code,
  address_country,
  currency,
  timezone,
  tax_rate_percent,
  is_active
) ON public.restaurants FROM PUBLIC, anon, authenticated;

DROP POLICY IF EXISTS restaurants_update_owner ON public.restaurants;

-- ----------------------------------------------------------------------------
-- 4. RPC: public.get_restaurant_dashboard_summary(uuid)
--    Owner & Manager ONLY. Returns genuine, untruncated aggregate team &
--    pending-invitation counts, verified restaurant details (with
--    settingsVersion), and up to 8 privacy-minimized administrative audit
--    events (zero emails, zero phones, zero tokens, zero token hashes).
-- ----------------------------------------------------------------------------
CREATE FUNCTION public.get_restaurant_dashboard_summary(p_restaurant_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller_id           uuid := auth.uid();
  v_profile_active      boolean;
  v_caller_role         text;
  v_restaurant          public.restaurants;
  v_active_total        integer := 0;
  v_owner_count         integer := 0;
  v_manager_count       integer := 0;
  v_kitchen_count       integer := 0;
  v_waiter_count        integer := 0;
  v_revoked_count       integer := 0;
  v_pending_invitations integer := 0;
  v_recent_activity     jsonb := '[]'::jsonb;
  v_now                 timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501';
  END IF;

  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'restaurant_id is required'
      USING ERRCODE = '22023';
  END IF;

  -- Authoritative auth.users account eligibility check
  PERFORM 1 FROM public.assert_eligible_auth_account(v_caller_id, true);

  SELECT p.is_active
  INTO v_profile_active
  FROM public.profiles AS p
  WHERE p.id = v_caller_id;

  IF NOT FOUND OR v_profile_active = false THEN
    RAISE EXCEPTION 'Active user profile required'
      USING ERRCODE = '42501', HINT = 'PROFILE_DEACTIVATED';
  END IF;

  SELECT rm.role
  INTO v_caller_role
  FROM public.restaurant_members AS rm
  WHERE rm.restaurant_id = p_restaurant_id
    AND rm.user_id = v_caller_id
    AND rm.is_active = true;

  IF NOT FOUND OR v_caller_role NOT IN ('owner', 'manager') THEN
    RAISE EXCEPTION 'Insufficient privileges to access restaurant administrative dashboard'
      USING ERRCODE = '42501', HINT = 'INSUFFICIENT_ROLE';
  END IF;

  SELECT *
  INTO v_restaurant
  FROM public.restaurants AS r
  WHERE r.id = p_restaurant_id;

  IF NOT FOUND OR v_restaurant.is_active = false THEN
    RAISE EXCEPTION 'Restaurant is currently inactive'
      USING ERRCODE = '42501', HINT = 'RESTAURANT_INACTIVE';
  END IF;

  -- Exact, untruncated team counts by role and active status
  SELECT
    COUNT(*) FILTER (WHERE rm.is_active = true)::integer,
    COUNT(*) FILTER (WHERE rm.is_active = true AND rm.role = 'owner')::integer,
    COUNT(*) FILTER (WHERE rm.is_active = true AND rm.role = 'manager')::integer,
    COUNT(*) FILTER (WHERE rm.is_active = true AND rm.role = 'kitchen')::integer,
    COUNT(*) FILTER (WHERE rm.is_active = true AND rm.role = 'waiter')::integer,
    COUNT(*) FILTER (WHERE rm.is_active = false)::integer
  INTO
    v_active_total,
    v_owner_count,
    v_manager_count,
    v_kitchen_count,
    v_waiter_count,
    v_revoked_count
  FROM public.restaurant_members AS rm
  WHERE rm.restaurant_id = p_restaurant_id;

  -- Exact, untruncated count of currently active unexpired pending invitations
  SELECT COUNT(*)::integer
  INTO v_pending_invitations
  FROM public.restaurant_invitations AS ri
  WHERE ri.restaurant_id = p_restaurant_id
    AND ri.accepted_at IS NULL
    AND ri.revoked_at IS NULL
    AND ri.superseded_at IS NULL
    AND ri.expires_at > v_now;

  -- Up to 8 recent privacy-minimized operational audit entries (zero emails/tokens/hashes)
  SELECT COALESCE(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', ev.id,
        'action', ev.action,
        'actorName', ev.actor_name,
        'targetName', ev.target_name,
        'previousRole', ev.previous_role,
        'newRole', ev.new_role,
        'createdAt', ev.created_at
      )
      ORDER BY ev.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_recent_activity
  FROM (
    SELECT
      l.id,
      l.action,
      ap.full_name AS actor_name,
      tp.full_name AS target_name,
      l.previous_role,
      l.new_role,
      l.created_at
    FROM public.restaurant_staff_audit_logs AS l
    LEFT JOIN public.profiles AS ap ON ap.id = l.actor_user_id
    LEFT JOIN public.profiles AS tp ON tp.id = l.target_user_id
    WHERE l.restaurant_id = p_restaurant_id
    ORDER BY l.created_at DESC
    LIMIT 8
  ) AS ev;

  RETURN pg_catalog.jsonb_build_object(
    'callerRole', v_caller_role,
    'restaurant', pg_catalog.jsonb_build_object(
      'id', v_restaurant.id,
      'name', v_restaurant.name,
      'slug', v_restaurant.slug,
      'description', v_restaurant.description,
      'contactEmail', v_restaurant.contact_email,
      'contactPhone', v_restaurant.contact_phone,
      'address', pg_catalog.jsonb_build_object(
        'line1', v_restaurant.address_line1,
        'city', v_restaurant.address_city,
        'state', v_restaurant.address_state,
        'postalCode', v_restaurant.address_postal_code,
        'country', v_restaurant.address_country
      ),
      'currency', v_restaurant.currency,
      'timezone', v_restaurant.timezone,
      'taxRatePercent', v_restaurant.tax_rate_percent,
      'isActive', v_restaurant.is_active,
      'settingsVersion', v_restaurant.settings_version,
      'createdAt', v_restaurant.created_at,
      'updatedAt', v_restaurant.updated_at
    ),
    'metrics', pg_catalog.jsonb_build_object(
      'activeTeamCount', v_active_total,
      'ownerCount', v_owner_count,
      'managerCount', v_manager_count,
      'kitchenCount', v_kitchen_count,
      'waiterCount', v_waiter_count,
      'revokedMemberCount', v_revoked_count,
      'pendingInvitationsCount', v_pending_invitations
    ),
    'recentActivity', v_recent_activity
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. RPC: public.update_restaurant_settings(...)
--    Owner ONLY. Atomically validates and updates allow-listed business
--    profile and operational preference fields with optimistic concurrency
--    enforced via public.restaurants.settings_version.
-- ----------------------------------------------------------------------------
CREATE FUNCTION public.update_restaurant_settings(
  p_restaurant_id              uuid,
  p_expected_settings_version  integer,
  p_name                       text,
  p_description                text,
  p_contact_email              text,
  p_contact_phone              text,
  p_address_line1              text,
  p_address_city               text,
  p_address_state              text,
  p_address_postal_code        text,
  p_address_country            text,
  p_currency                   text,
  p_timezone                   text,
  p_tax_rate_percent           numeric
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller_id       uuid := auth.uid();
  v_profile_active  boolean;
  v_caller_role     text;
  v_restaurant      public.restaurants;
  v_clean_name      text;
  v_clean_desc      text;
  v_clean_email     text;
  v_clean_phone     text;
  v_clean_line1     text;
  v_clean_city      text;
  v_clean_state     text;
  v_clean_postal    text;
  v_clean_country   text;
  v_clean_currency  text;
  v_clean_timezone  text;
  v_clean_tax       numeric(5,2);
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501';
  END IF;

  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'restaurant_id is required'
      USING ERRCODE = '22023';
  END IF;

  IF p_expected_settings_version IS NULL OR p_expected_settings_version < 1 THEN
    RAISE EXCEPTION 'A valid settings version is required'
      USING ERRCODE = '22023', HINT = 'INVALID_SETTINGS_VERSION';
  END IF;

  -- Pre-lock authoritative auth.users + profile + owner membership checks
  PERFORM 1 FROM public.assert_eligible_auth_account(v_caller_id, true);

  SELECT p.is_active
  INTO v_profile_active
  FROM public.profiles AS p
  WHERE p.id = v_caller_id;

  IF NOT FOUND OR v_profile_active = false THEN
    RAISE EXCEPTION 'Active user profile required'
      USING ERRCODE = '42501', HINT = 'PROFILE_DEACTIVATED';
  END IF;

  SELECT rm.role
  INTO v_caller_role
  FROM public.restaurant_members AS rm
  WHERE rm.restaurant_id = p_restaurant_id
    AND rm.user_id = v_caller_id
    AND rm.is_active = true;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'You do not have active access to this restaurant'
      USING ERRCODE = '42501', HINT = 'RESTAURANT_ACCESS_DENIED';
  END IF;

  IF v_caller_role <> 'owner' THEN
    RAISE EXCEPTION 'Only restaurant owners can update business profile and operational settings'
      USING ERRCODE = '42501', HINT = 'INSUFFICIENT_ROLE';
  END IF;

  -- Normalize & validate allow-listed fields at the database boundary
  v_clean_name     := pg_catalog.btrim(COALESCE(p_name, ''));
  v_clean_desc     := NULLIF(pg_catalog.btrim(COALESCE(p_description, '')), '');
  v_clean_email    := NULLIF(pg_catalog.lower(pg_catalog.btrim(COALESCE(p_contact_email, ''))), '');
  v_clean_phone    := NULLIF(pg_catalog.btrim(COALESCE(p_contact_phone, '')), '');
  v_clean_line1    := NULLIF(pg_catalog.btrim(COALESCE(p_address_line1, '')), '');
  v_clean_city     := NULLIF(pg_catalog.btrim(COALESCE(p_address_city, '')), '');
  v_clean_state    := NULLIF(pg_catalog.btrim(COALESCE(p_address_state, '')), '');
  v_clean_postal   := NULLIF(pg_catalog.btrim(COALESCE(p_address_postal_code, '')), '');
  v_clean_country  := NULLIF(pg_catalog.btrim(COALESCE(p_address_country, '')), '');
  v_clean_currency := pg_catalog.upper(pg_catalog.btrim(COALESCE(p_currency, '')));
  v_clean_timezone := pg_catalog.btrim(COALESCE(p_timezone, ''));

  IF pg_catalog.length(v_clean_name) < 2 OR pg_catalog.length(v_clean_name) > 120 THEN
    RAISE EXCEPTION 'Restaurant name must be between 2 and 120 characters'
      USING ERRCODE = '22023', HINT = 'INVALID_RESTAURANT_NAME';
  END IF;

  IF v_clean_desc IS NOT NULL AND pg_catalog.length(v_clean_desc) > 500 THEN
    RAISE EXCEPTION 'Description cannot exceed 500 characters'
      USING ERRCODE = '22023', HINT = 'INVALID_DESCRIPTION';
  END IF;

  IF v_clean_email IS NOT NULL AND (
    pg_catalog.length(v_clean_email) > 254
    OR v_clean_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
  ) THEN
    RAISE EXCEPTION 'Enter a valid business email address'
      USING ERRCODE = '22023', HINT = 'INVALID_CONTACT_EMAIL';
  END IF;

  IF v_clean_phone IS NOT NULL AND v_clean_phone !~ '^[+0-9()\-\s.]{5,30}$' THEN
    RAISE EXCEPTION 'Enter a valid business phone number'
      USING ERRCODE = '22023', HINT = 'INVALID_CONTACT_PHONE';
  END IF;

  IF (v_clean_line1 IS NOT NULL AND pg_catalog.length(v_clean_line1) > 200)
     OR (v_clean_city IS NOT NULL AND pg_catalog.length(v_clean_city) > 100)
     OR (v_clean_state IS NOT NULL AND pg_catalog.length(v_clean_state) > 100)
     OR (v_clean_postal IS NOT NULL AND pg_catalog.length(v_clean_postal) > 24)
     OR (v_clean_country IS NOT NULL AND pg_catalog.length(v_clean_country) > 100) THEN
    RAISE EXCEPTION 'One or more address fields exceed allowed lengths'
      USING ERRCODE = '22023', HINT = 'INVALID_ADDRESS';
  END IF;

  IF v_clean_currency NOT IN (
    'INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD', 'AUD', 'CAD', 'SAR', 'MYR', 'THB', 'JPY'
  ) THEN
    RAISE EXCEPTION 'Unsupported currency code'
      USING ERRCODE = '22023', HINT = 'UNSUPPORTED_CURRENCY';
  END IF;

  IF pg_catalog.length(v_clean_timezone) < 1
     OR pg_catalog.length(v_clean_timezone) > 64
     OR NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_timezone_names AS tz WHERE tz.name = v_clean_timezone
     ) THEN
    RAISE EXCEPTION 'Invalid IANA timezone identifier'
      USING ERRCODE = '22023', HINT = 'INVALID_TIMEZONE';
  END IF;

  IF p_tax_rate_percent IS NULL OR p_tax_rate_percent < 0 OR p_tax_rate_percent > 100 THEN
    RAISE EXCEPTION 'Tax rate must be between 0 and 100'
      USING ERRCODE = '22023', HINT = 'INVALID_TAX_RATE';
  END IF;

  v_clean_tax := pg_catalog.round(p_tax_rate_percent, 2);

  -- Lock order: restaurants -> profiles -> restaurant_members (matches M001/M003 top-down order)
  SELECT *
  INTO v_restaurant
  FROM public.restaurants AS r
  WHERE r.id = p_restaurant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Restaurant not found'
      USING ERRCODE = '42501', HINT = 'RESTAURANT_ACCESS_DENIED';
  END IF;

  IF v_restaurant.is_active = false THEN
    RAISE EXCEPTION 'Inactive restaurants cannot modify operational settings'
      USING ERRCODE = '42501', HINT = 'RESTAURANT_INACTIVE';
  END IF;

  -- Post-lock re-verification of authoritative auth.users, profile, and owner membership
  PERFORM 1 FROM public.assert_eligible_auth_account(v_caller_id, true);

  SELECT p.is_active
  INTO v_profile_active
  FROM public.profiles AS p
  WHERE p.id = v_caller_id
  FOR SHARE;

  IF NOT FOUND OR v_profile_active = false THEN
    RAISE EXCEPTION 'Active user profile required'
      USING ERRCODE = '42501', HINT = 'PROFILE_DEACTIVATED';
  END IF;

  SELECT rm.role
  INTO v_caller_role
  FROM public.restaurant_members AS rm
  WHERE rm.restaurant_id = p_restaurant_id
    AND rm.user_id = v_caller_id
    AND rm.is_active = true
  FOR SHARE;

  IF NOT FOUND OR v_caller_role <> 'owner' THEN
    RAISE EXCEPTION 'Only active restaurant owners can update restaurant settings'
      USING ERRCODE = '42501', HINT = 'INSUFFICIENT_ROLE';
  END IF;

  -- Optimistic concurrency check on dedicated settings_version column
  IF v_restaurant.settings_version <> p_expected_settings_version THEN
    RAISE EXCEPTION 'Restaurant settings were updated by another session. Refresh to review the latest values before saving.'
      USING ERRCODE = 'P0001', HINT = 'SETTINGS_VERSION_CONFLICT';
  END IF;

  UPDATE public.restaurants
  SET
    name                = v_clean_name,
    description         = v_clean_desc,
    contact_email       = v_clean_email,
    contact_phone       = v_clean_phone,
    address_line1       = v_clean_line1,
    address_city        = v_clean_city,
    address_state       = v_clean_state,
    address_postal_code = v_clean_postal,
    address_country     = v_clean_country,
    currency            = v_clean_currency,
    timezone            = v_clean_timezone,
    tax_rate_percent    = v_clean_tax,
    settings_version    = v_restaurant.settings_version + 1
  WHERE id = p_restaurant_id
  RETURNING * INTO v_restaurant;

  INSERT INTO public.restaurant_staff_audit_logs (
    restaurant_id, actor_user_id, action
  )
  VALUES (
    p_restaurant_id, v_caller_id, 'restaurant_settings_updated'
  );

  RETURN pg_catalog.jsonb_build_object(
    'id', v_restaurant.id,
    'name', v_restaurant.name,
    'slug', v_restaurant.slug,
    'description', v_restaurant.description,
    'contactEmail', v_restaurant.contact_email,
    'contactPhone', v_restaurant.contact_phone,
    'address', pg_catalog.jsonb_build_object(
      'line1', v_restaurant.address_line1,
      'city', v_restaurant.address_city,
      'state', v_restaurant.address_state,
      'postalCode', v_restaurant.address_postal_code,
      'country', v_restaurant.address_country
    ),
    'currency', v_restaurant.currency,
    'timezone', v_restaurant.timezone,
    'taxRatePercent', v_restaurant.tax_rate_percent,
    'isActive', v_restaurant.is_active,
    'settingsVersion', v_restaurant.settings_version,
    'createdAt', v_restaurant.created_at,
    'updatedAt', v_restaurant.updated_at
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. Explicit Ownership & Least-Privilege EXECUTE Grants
-- ----------------------------------------------------------------------------
ALTER FUNCTION public.get_restaurant_dashboard_summary(uuid) OWNER TO postgres;
ALTER FUNCTION public.update_restaurant_settings(
  uuid, integer, text, text, text, text, text, text, text, text, text, text, text, numeric
) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.get_restaurant_dashboard_summary(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_restaurant_settings(
  uuid, integer, text, text, text, text, text, text, text, text, text, text, text, numeric
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.get_restaurant_dashboard_summary(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_restaurant_settings(
  uuid, integer, text, text, text, text, text, text, text, text, text, text, text, numeric
) TO authenticated;

-- ----------------------------------------------------------------------------
-- 7. Pre-Commit Exact-Signature Security, Privilege & RLS Assertions
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_failures       text;
  v_foreign_secdef text;
BEGIN
  WITH expected_functions (signature, expect_secdef, expect_auth_exec) AS (
    VALUES
      ('public.get_restaurant_dashboard_summary(uuid)', true, true),
      ('public.update_restaurant_settings(uuid, integer, text, text, text, text, text, text, text, text, text, text, text, numeric)', true, true)
  ),
  resolved AS (
    SELECT
      e.signature,
      e.expect_secdef,
      e.expect_auth_exec,
      p.oid,
      r.rolname AS owner_role,
      p.prosecdef,
      (p.proconfig IS NOT NULL AND ('search_path=""' = ANY (p.proconfig) OR 'search_path=' = ANY (p.proconfig))) AS has_empty_search_path,
      CASE
        WHEN p.oid IS NULL THEN NULL
        ELSE EXISTS (
          SELECT 1
          FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) AS acl
          WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
        )
      END AS public_exec,
      CASE WHEN p.oid IS NULL THEN NULL ELSE pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') END AS anon_exec,
      CASE WHEN p.oid IS NULL THEN NULL ELSE pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') END AS auth_exec
    FROM expected_functions AS e
    LEFT JOIN pg_catalog.pg_proc AS p ON p.oid = pg_catalog.to_regprocedure(e.signature)
    LEFT JOIN pg_catalog.pg_roles AS r ON r.oid = p.proowner
  )
  SELECT pg_catalog.string_agg(signature || ' -> ' || reason, '; ')
  INTO v_failures
  FROM (
    SELECT
      signature,
      CASE
        WHEN oid IS NULL THEN 'MISSING'
        WHEN owner_role <> 'postgres' THEN 'BAD_OWNER:' || COALESCE(owner_role, 'NULL')
        WHEN prosecdef IS DISTINCT FROM expect_secdef THEN 'BAD_SECDEF'
        WHEN NOT has_empty_search_path THEN 'BAD_SEARCH_PATH'
        WHEN public_exec THEN 'PUBLIC_HAS_EXEC'
        WHEN anon_exec THEN 'ANON_HAS_EXEC'
        WHEN auth_exec IS DISTINCT FROM expect_auth_exec THEN 'BAD_AUTH_EXEC'
        ELSE NULL
      END AS reason
    FROM resolved
  ) AS checked
  WHERE reason IS NOT NULL;

  IF v_failures IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 004 function security assertion failed: %', v_failures
      USING ERRCODE = 'P0001';
  END IF;

  -- Confirm zero unexpected SECURITY DEFINER functions in public schema (24 exact allowed)
  WITH allowed_secdef (signature) AS (
    VALUES
      ('public.is_restaurant_member(uuid)'),
      ('public.has_restaurant_role(uuid, text[])'),
      ('public.is_restaurant_admin(uuid)'),
      ('public.is_restaurant_owner(uuid)'),
      ('public.shares_restaurant_with(uuid)'),
      ('public.is_admin_of_member(uuid)'),
      ('public.get_restaurant_coworkers(uuid)'),
      ('public.leave_restaurant(uuid)'),
      ('public.validate_target_profile_active()'),
      ('public.guard_last_active_owner_on_member()'),
      ('public.guard_profile_no_active_memberships()'),
      ('public.guard_restaurant_reactivation()'),
      ('public.onboard_restaurant_owner(uuid, text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric)'),
      ('public.get_onboarding_request_status(uuid)'),
      ('public.create_restaurant_invitation(uuid, text, text)'),
      ('public.revoke_restaurant_invitation(uuid, uuid)'),
      ('public.replace_restaurant_invitation(uuid, uuid)'),
      ('public.accept_restaurant_invitation(text)'),
      ('public.get_restaurant_team(uuid)'),
      ('public.list_restaurant_invitations(uuid)'),
      ('public.update_restaurant_member_role(uuid, uuid, text)'),
      ('public.revoke_restaurant_member(uuid, uuid)'),
      ('public.get_restaurant_dashboard_summary(uuid)'),
      ('public.update_restaurant_settings(uuid, integer, text, text, text, text, text, text, text, text, text, text, text, numeric)')
  )
  SELECT pg_catalog.string_agg(p.oid::regprocedure::text, ', ')
  INTO v_foreign_secdef
  FROM pg_catalog.pg_proc AS p
  JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.prosecdef = true
    AND p.oid NOT IN (
      SELECT pg_catalog.to_regprocedure(signature)
      FROM allowed_secdef
      WHERE pg_catalog.to_regprocedure(signature) IS NOT NULL
    );

  IF v_foreign_secdef IS NOT NULL THEN
    RAISE EXCEPTION 'Unexpected public SECURITY DEFINER functions detected: %', v_foreign_secdef
      USING ERRCODE = 'P0001';
  END IF;

  -- Confirm direct table AND column mutation privileges on public.restaurants are completely revoked
  IF pg_catalog.has_table_privilege('authenticated', 'public.restaurants', 'INSERT')
     OR pg_catalog.has_table_privilege('authenticated', 'public.restaurants', 'UPDATE')
     OR pg_catalog.has_table_privilege('authenticated', 'public.restaurants', 'DELETE')
     OR NOT pg_catalog.has_table_privilege('authenticated', 'public.restaurants', 'SELECT')
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_attribute AS a
       WHERE a.attrelid = 'public.restaurants'::regclass
         AND a.attnum > 0
         AND NOT a.attisdropped
         AND (
           pg_catalog.has_column_privilege('authenticated', a.attrelid, a.attnum, 'INSERT,UPDATE')
           OR pg_catalog.has_column_privilege('anon', a.attrelid, a.attnum, 'SELECT,INSERT,UPDATE')
           OR (
             a.attacl IS NOT NULL
             AND EXISTS (
               SELECT 1
               FROM pg_catalog.aclexplode(a.attacl) AS acl
               WHERE acl.grantee = 0
             )
           )
         )
     ) THEN
    RAISE EXCEPTION 'Direct table or column mutation privileges still exist on public.restaurants'
      USING ERRCODE = 'P0001';
  END IF;
END;
$$;
