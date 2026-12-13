-- ============================================================================
-- SmartServe — Migration 003: Staff Invitations, Role Hierarchy & Team Audit
-- ============================================================================
-- Execution model:
--   ONE-TIME forward migration tracked by Supabase CLI migration history
--   (supabase_migrations.schema_migrations).
--   Explicit BEGIN/COMMIT statements are omitted so Supabase CLI wraps the
--   entire migration in a single transaction cleanly.
--   Manual psql execution:
--     psql --single-transaction -v ON_ERROR_STOP=1 -f 20261213120000_staff_invitations_and_permissions.sql
--
-- Prerequisites:
--   - Migration 001 (20261209095000_init_core_schema.sql) applied.
--   - Migration 002 (20261210103000_onboarding_quotas_idempotency.sql) applied.
--   - Must execute as role "postgres" with BYPASSRLS or SUPERUSER capability.
--   - pgcrypto extension available (extensions.gen_random_bytes).
--
-- Scope:
--   1. Closes direct authenticated INSERT/UPDATE bypasses on public.restaurant_members
--      so staff can join restaurants ONLY through verified invitation acceptance,
--      while preserving onboard_restaurant_owner() and leave_restaurant().
--   2. Adds public.staff_invitation_policy_settings (provisional defaults: 72h
--      expiry, max 25 pending invitations/restaurant, max 10 creations/inviter/hour).
--   3. Adds public.staff_invitation_inviter_quotas (per-inviter serialization anchor).
--   4. Adds public.restaurant_invitations storing ONLY SHA-256 hex digests of
--      256-bit cryptographically random tokens (zero raw tokens persisted).
--   5. Adds public.restaurant_staff_audit_logs (privacy-minimized operational audit).
--   6. Adds hardened SECURITY DEFINER RPCs owned by postgres with SET search_path = '':
--        - public.create_restaurant_invitation(uuid, text, text)
--        - public.revoke_restaurant_invitation(uuid, uuid)
--        - public.replace_restaurant_invitation(uuid, uuid)
--        - public.accept_restaurant_invitation(text)
--        - public.get_restaurant_team(uuid)
--        - public.list_restaurant_invitations(uuid)
--        - public.update_restaurant_member_role(uuid, uuid, text)
--        - public.revoke_restaurant_member(uuid, uuid)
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
      'Migration 003 must execute as role "postgres" (current_user is "%"). Aborting safely.',
      current_user
      USING ERRCODE = '42501';
  END IF;

  SELECT (r.rolsuper OR r.rolbypassrls)
  INTO v_can_bypass_rls
  FROM pg_catalog.pg_roles AS r
  WHERE r.rolname = 'postgres';

  IF COALESCE(v_can_bypass_rls, false) = false THEN
    RAISE EXCEPTION
      'Role "postgres" lacks BYPASSRLS/SUPERUSER capability required by Migration 003 SECURITY DEFINER functions. Aborting safely.'
      USING ERRCODE = '42501';
  END IF;

  IF to_regclass('public.restaurants') IS NULL
     OR to_regclass('public.profiles') IS NULL
     OR to_regclass('public.restaurant_members') IS NULL
     OR to_regclass('public.onboarding_policy_settings') IS NULL THEN
    RAISE EXCEPTION
      'Migration 001 and Migration 002 tables are required before applying Migration 003.'
      USING ERRCODE = '42P01';
  END IF;

  IF to_regprocedure('extensions.gen_random_bytes(integer)') IS NULL THEN
    CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
  END IF;

  IF to_regprocedure('extensions.gen_random_bytes(integer)') IS NULL THEN
    RAISE EXCEPTION
      'Required function extensions.gen_random_bytes(integer) is unavailable. Aborting safely.'
      USING ERRCODE = '0A000';
  END IF;
END;
$$;

-- ----------------------------------------------------------------------------
-- 1. Close Direct Authenticated INSERT/UPDATE Bypass Paths on restaurant_members
--    Staff joining and membership administration must flow through hardened
--    SECURITY DEFINER RPCs. SELECT remains protected by existing RLS.
--    All Migration 001 triggers (trg_10, trg_20, trg_30, trg_40) remain intact.
-- ----------------------------------------------------------------------------
REVOKE INSERT, UPDATE, DELETE ON TABLE public.restaurant_members FROM PUBLIC, anon, authenticated;
REVOKE INSERT (restaurant_id, user_id, role, is_active) ON public.restaurant_members FROM PUBLIC, anon, authenticated;
REVOKE UPDATE (role, is_active) ON public.restaurant_members FROM PUBLIC, anon, authenticated;

DROP POLICY IF EXISTS restaurant_members_insert_by_hierarchy ON public.restaurant_members;
DROP POLICY IF EXISTS restaurant_members_update_by_hierarchy ON public.restaurant_members;

-- ----------------------------------------------------------------------------
-- 2. Provisional Staff Invitation Policy Settings (Internal Config Table)
-- ----------------------------------------------------------------------------
CREATE TABLE public.staff_invitation_policy_settings (
  id                               boolean PRIMARY KEY DEFAULT true CHECK (id = true),
  default_expiry_hours             integer NOT NULL DEFAULT 72 CHECK (default_expiry_hours BETWEEN 1 AND 720),
  max_pending_per_restaurant       integer NOT NULL DEFAULT 25 CHECK (max_pending_per_restaurant >= 1),
  max_creations_per_inviter_window integer NOT NULL DEFAULT 10 CHECK (max_creations_per_inviter_window >= 1),
  inviter_window_seconds           integer NOT NULL DEFAULT 3600 CHECK (inviter_window_seconds >= 60),
  updated_at                       timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.staff_invitation_policy_settings (
  id, default_expiry_hours, max_pending_per_restaurant, max_creations_per_inviter_window, inviter_window_seconds
)
VALUES (true, 72, 25, 10, 3600);

CREATE TRIGGER trg_01_staff_invitation_policy_settings_updated_at
  BEFORE UPDATE ON public.staff_invitation_policy_settings
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 3. Per-Inviter Quota Serialization Anchor
--    Prevents rolling-hour inviter quota write skew under READ COMMITTED,
--    REPEATABLE READ, and SERIALIZABLE isolation levels.
-- ----------------------------------------------------------------------------
CREATE TABLE public.staff_invitation_inviter_quotas (
  user_id              uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  total_created_count  integer NOT NULL DEFAULT 0 CHECK (total_created_count >= 0),
  last_created_at      timestamptz DEFAULT NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_01_staff_invitation_inviter_quotas_updated_at
  BEFORE UPDATE ON public.staff_invitation_inviter_quotas
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 4. Restaurant Staff Invitations Table
--    Stores ONLY SHA-256 hex digest of 256-bit CSPRNG token (zero raw tokens).
--    Deletion policy:
--      - restaurant deleted -> CASCADE (tenant data removed with venue)
--      - inviter deleted    -> SET NULL (preserves audit history; open invites
--                              cannot be accepted once invited_by is NULL)
--      - recipient deleted  -> SET NULL (honors account deletion)
-- ----------------------------------------------------------------------------
CREATE TABLE public.restaurant_invitations (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id              uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  recipient_email            text NOT NULL CHECK (
                               recipient_email = lower(btrim(recipient_email))
                               AND length(recipient_email) BETWEEN 3 AND 254
                               AND recipient_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
                             ),
  role                       text NOT NULL CHECK (role IN ('manager', 'kitchen', 'waiter')),
  token_hash                 text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  invited_by                 uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at                 timestamptz NOT NULL DEFAULT now(),
  expires_at                 timestamptz NOT NULL CHECK (expires_at > created_at),
  accepted_at                timestamptz DEFAULT NULL,
  accepted_by                uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  revoked_at                 timestamptz DEFAULT NULL,
  revoked_by                 uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  superseded_at              timestamptz DEFAULT NULL,
  replaced_by_invitation_id  uuid REFERENCES public.restaurant_invitations(id) ON DELETE SET NULL,
  updated_at                 timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_restaurant_invitations_mutually_exclusive_terminal CHECK (
    NOT (accepted_at IS NOT NULL AND revoked_at IS NOT NULL)
    AND NOT (accepted_at IS NOT NULL AND superseded_at IS NOT NULL)
  ),
  CONSTRAINT chk_restaurant_invitations_accepted_after_created CHECK (
    accepted_at IS NULL OR accepted_at >= created_at
  ),
  CONSTRAINT chk_restaurant_invitations_revoked_after_created CHECK (
    revoked_at IS NULL OR revoked_at >= created_at
  )
);

-- At most ONE open (unaccepted, unrevoked, unsuperseded) invitation per restaurant & email.
-- Expired invitations are retired with superseded_at during reinvitation without
-- falsely marking them revoked, allowing safe concurrent reinvitation.
CREATE UNIQUE INDEX uq_restaurant_invitations_open_email
  ON public.restaurant_invitations (restaurant_id, recipient_email)
  WHERE accepted_at IS NULL AND revoked_at IS NULL AND superseded_at IS NULL;

CREATE INDEX idx_restaurant_invitations_restaurant_created
  ON public.restaurant_invitations (restaurant_id, created_at DESC);

CREATE INDEX idx_restaurant_invitations_inviter_created
  ON public.restaurant_invitations (invited_by, created_at DESC)
  WHERE invited_by IS NOT NULL;

CREATE TRIGGER trg_01_restaurant_invitations_updated_at
  BEFORE UPDATE ON public.restaurant_invitations
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 5. Privacy-Minimized Staff Administration Audit Log
--    Records operational events without copying personal emails, phones, or tokens.
-- ----------------------------------------------------------------------------
CREATE TABLE public.restaurant_staff_audit_logs (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id         uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  actor_user_id         uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  action                text NOT NULL CHECK (
                          action IN (
                            'invitation_created',
                            'invitation_revoked',
                            'invitation_replaced',
                            'invitation_accepted',
                            'member_role_changed',
                            'member_revoked'
                          )
                        ),
  target_membership_id  uuid REFERENCES public.restaurant_members(id) ON DELETE SET NULL,
  target_invitation_id  uuid REFERENCES public.restaurant_invitations(id) ON DELETE SET NULL,
  target_user_id        uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  previous_role         text CHECK (previous_role IS NULL OR previous_role IN ('owner', 'manager', 'kitchen', 'waiter')),
  new_role              text CHECK (new_role IS NULL OR new_role IN ('owner', 'manager', 'kitchen', 'waiter')),
  created_at            timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_restaurant_staff_audit_logs_restaurant_created
  ON public.restaurant_staff_audit_logs (restaurant_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- 6. Least-Privilege Table Grants & RLS (Fail-Closed Default Deny)
--    Zero direct PUBLIC/anon/authenticated access on all Migration 003 tables.
-- ----------------------------------------------------------------------------
REVOKE ALL ON TABLE
  public.staff_invitation_policy_settings,
  public.staff_invitation_inviter_quotas,
  public.restaurant_invitations,
  public.restaurant_staff_audit_logs
FROM PUBLIC, anon, authenticated;

ALTER TABLE public.staff_invitation_policy_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff_invitation_inviter_quotas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.restaurant_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.restaurant_staff_audit_logs ENABLE ROW LEVEL SECURITY;

-- ----------------------------------------------------------------------------
-- 7. Internal Token & Authority Helpers (Revoked from PUBLIC/anon/authenticated)
-- ----------------------------------------------------------------------------
CREATE FUNCTION public.generate_invitation_token()
RETURNS text
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  -- 32 bytes (256 bits) of CSPRNG entropy encoded as 43-char URL-safe base64url
  SELECT pg_catalog.rtrim(
    pg_catalog.translate(
      pg_catalog.encode(extensions.gen_random_bytes(32), 'base64'),
      E'+/\n',
      '-_'
    ),
    '='
  );
$$;

CREATE FUNCTION public.hash_invitation_token(p_token text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.encode(
    pg_catalog.sha256(
      pg_catalog.convert_to(pg_catalog.btrim(COALESCE(p_token, '')), 'UTF8')
    ),
    'hex'
  );
$$;

CREATE FUNCTION public.can_actor_manage_staff_role(p_actor_role text, p_target_role text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT
    (p_actor_role = 'owner' AND p_target_role IN ('manager', 'kitchen', 'waiter'))
    OR
    (p_actor_role = 'manager' AND p_target_role IN ('kitchen', 'waiter'));
$$;

CREATE FUNCTION public.assert_eligible_auth_account(
  p_user_id            uuid,
  p_require_confirmed  boolean DEFAULT true
)
RETURNS TABLE (
  email           text,
  full_name_meta  text
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_email            text;
  v_email_confirmed  timestamptz;
  v_deleted_at       timestamptz;
  v_banned_until     timestamptz;
  v_full_name_meta   text;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501';
  END IF;

  SELECT
    u.email,
    u.email_confirmed_at,
    u.deleted_at,
    u.banned_until,
    NULLIF(pg_catalog.btrim(COALESCE(u.raw_user_meta_data ->> 'full_name', '')), '')
  INTO
    v_email,
    v_email_confirmed,
    v_deleted_at,
    v_banned_until,
    v_full_name_meta
  FROM auth.users AS u
  WHERE u.id = p_user_id;

  IF NOT FOUND OR v_deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Authenticated user record not found'
      USING ERRCODE = '42501';
  END IF;

  IF v_banned_until IS NOT NULL AND v_banned_until > pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'Suspended accounts cannot access restaurant staff operations'
      USING ERRCODE = '42501',
            HINT = 'ACCOUNT_SUSPENDED';
  END IF;

  IF p_require_confirmed AND v_email_confirmed IS NULL THEN
    RAISE EXCEPTION 'Please confirm your email address before continuing'
      USING ERRCODE = '42501',
            HINT = 'UNCONFIRMED_EMAIL';
  END IF;

  RETURN QUERY SELECT v_email, v_full_name_meta;
END;
$$;

ALTER FUNCTION public.generate_invitation_token() OWNER TO postgres;
ALTER FUNCTION public.hash_invitation_token(text) OWNER TO postgres;
ALTER FUNCTION public.can_actor_manage_staff_role(text, text) OWNER TO postgres;
ALTER FUNCTION public.assert_eligible_auth_account(uuid, boolean) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.generate_invitation_token() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.hash_invitation_token(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.can_actor_manage_staff_role(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.assert_eligible_auth_account(uuid, boolean) FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 8. RPC: public.create_restaurant_invitation(uuid, text, text)
--    - Verifies auth.uid(), confirmed/unbanned/undeleted auth.users, active profile,
--      active membership, active restaurant, and strict role hierarchy.
--    - Serializes inviter rolling-hour quota AND per-restaurant pending limit.
--    - Retires already-expired open invitations for the same email safely.
--    - Stores ONLY SHA-256 digest; returns raw 256-bit token ONCE.
-- ----------------------------------------------------------------------------
CREATE FUNCTION public.create_restaurant_invitation(
  p_restaurant_id    uuid,
  p_recipient_email  text,
  p_role             text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller_id           uuid := auth.uid();
  v_auth_email          text;
  v_profile_active      boolean;
  v_caller_role         text;
  v_clean_email         text;
  v_clean_role          text;
  v_policy              public.staff_invitation_policy_settings;
  v_restaurant          public.restaurants;
  v_now                 timestamptz;
  v_pending_count       integer;
  v_recent_count        integer;
  v_existing_open       public.restaurant_invitations;
  v_existing_member     boolean;
  v_raw_token           text;
  v_token_hash          text;
  v_invitation          public.restaurant_invitations;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required to create invitations'
      USING ERRCODE = '42501';
  END IF;

  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'restaurant_id is required'
      USING ERRCODE = '22023';
  END IF;

  v_clean_email := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_recipient_email, '')));
  v_clean_role  := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_role, '')));

  IF pg_catalog.length(v_clean_email) < 3
     OR pg_catalog.length(v_clean_email) > 254
     OR v_clean_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RAISE EXCEPTION 'A valid recipient email address is required'
      USING ERRCODE = '22023',
            HINT = 'INVALID_RECIPIENT_EMAIL';
  END IF;

  IF v_clean_role NOT IN ('manager', 'kitchen', 'waiter') THEN
    RAISE EXCEPTION 'Invitations can only assign manager, kitchen, or waiter roles'
      USING ERRCODE = '42501',
            HINT = 'ROLE_NOT_PERMITTED';
  END IF;

  -- Authoritative auth.users check (pre-lock)
  SELECT a.email
  INTO v_auth_email
  FROM public.assert_eligible_auth_account(v_caller_id, true) AS a;

  -- Pre-lock authorization check (prevents non-members from locking other tenants)
  SELECT p.is_active
  INTO v_profile_active
  FROM public.profiles AS p
  WHERE p.id = v_caller_id;

  IF NOT FOUND OR v_profile_active = false THEN
    RAISE EXCEPTION 'Active user profile is required to manage restaurant staff'
      USING ERRCODE = '42501',
            HINT = 'PROFILE_DEACTIVATED';
  END IF;

  SELECT rm.role
  INTO v_caller_role
  FROM public.restaurant_members AS rm
  WHERE rm.restaurant_id = p_restaurant_id
    AND rm.user_id = v_caller_id
    AND rm.is_active = true;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'You do not have active access to this restaurant'
      USING ERRCODE = '42501',
            HINT = 'RESTAURANT_ACCESS_DENIED';
  END IF;

  IF NOT public.can_actor_manage_staff_role(v_caller_role, v_clean_role) THEN
    RAISE EXCEPTION 'Your current role (%) cannot invite a % member', v_caller_role, v_clean_role
      USING ERRCODE = '42501',
            HINT = 'INSUFFICIENT_ROLE';
  END IF;

  -- Prevent self-invitation
  IF pg_catalog.lower(pg_catalog.btrim(COALESCE(v_auth_email, ''))) = v_clean_email THEN
    RAISE EXCEPTION 'You cannot invite your own email address to a restaurant you already belong to'
      USING ERRCODE = 'P0001',
            HINT = 'ALREADY_RESTAURANT_MEMBER';
  END IF;

  -- Lock order step 1: inviter quota anchor (serializes rolling-hour quota cleanly)
  INSERT INTO public.staff_invitation_inviter_quotas (user_id)
  VALUES (v_caller_id)
  ON CONFLICT (user_id) DO NOTHING;

  UPDATE public.staff_invitation_inviter_quotas
  SET updated_at = pg_catalog.clock_timestamp()
  WHERE user_id = v_caller_id;

  -- Lock order step 2: restaurant row (serializes pending limit, duplicates & deactivation)
  UPDATE public.restaurants
  SET updated_at = pg_catalog.clock_timestamp()
  WHERE id = p_restaurant_id
  RETURNING * INTO v_restaurant;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Restaurant not found'
      USING ERRCODE = '42501',
            HINT = 'RESTAURANT_ACCESS_DENIED';
  END IF;

  IF v_restaurant.is_active = false THEN
    RAISE EXCEPTION 'Inactive restaurants cannot create staff invitations'
      USING ERRCODE = '42501',
            HINT = 'RESTAURANT_INACTIVE';
  END IF;

  -- Lock order step 3: post-lock re-verify authoritative auth.users, profile, and membership
  SELECT a.email
  INTO v_auth_email
  FROM public.assert_eligible_auth_account(v_caller_id, true) AS a;

  IF pg_catalog.lower(pg_catalog.btrim(COALESCE(v_auth_email, ''))) = v_clean_email THEN
    RAISE EXCEPTION 'You cannot invite your own email address to a restaurant you already belong to'
      USING ERRCODE = 'P0001',
            HINT = 'ALREADY_RESTAURANT_MEMBER';
  END IF;

  SELECT p.is_active
  INTO v_profile_active
  FROM public.profiles AS p
  WHERE p.id = v_caller_id
  FOR SHARE;

  IF NOT FOUND OR v_profile_active = false THEN
    RAISE EXCEPTION 'Active user profile is required to manage restaurant staff'
      USING ERRCODE = '42501',
            HINT = 'PROFILE_DEACTIVATED';
  END IF;

  SELECT rm.role
  INTO v_caller_role
  FROM public.restaurant_members AS rm
  WHERE rm.restaurant_id = p_restaurant_id
    AND rm.user_id = v_caller_id
    AND rm.is_active = true
  FOR SHARE;

  IF NOT FOUND OR NOT public.can_actor_manage_staff_role(v_caller_role, v_clean_role) THEN
    RAISE EXCEPTION 'Insufficient privileges to invite this role'
      USING ERRCODE = '42501',
            HINT = 'INSUFFICIENT_ROLE';
  END IF;

  v_now := pg_catalog.clock_timestamp();

  -- Load policy settings
  SELECT * INTO v_policy
  FROM public.staff_invitation_policy_settings
  WHERE id = true;

  -- Check whether recipient is ALREADY an active member of this restaurant
  -- (Safe: only checks membership within THIS restaurant, does not disclose arbitrary accounts)
  SELECT EXISTS (
    SELECT 1
    FROM public.restaurant_members AS rm
    JOIN auth.users AS u ON u.id = rm.user_id
    WHERE rm.restaurant_id = p_restaurant_id
      AND rm.is_active = true
      AND pg_catalog.lower(pg_catalog.btrim(COALESCE(u.email, ''))) = v_clean_email
  )
  INTO v_existing_member;

  IF v_existing_member THEN
    RAISE EXCEPTION 'This email already belongs to an active member of this restaurant'
      USING ERRCODE = 'P0001',
            HINT = 'ALREADY_RESTAURANT_MEMBER';
  END IF;

  -- Retire any already-expired open invitation for this (restaurant, email)
  -- using superseded_at so history still reports it as expired rather than revoked.
  UPDATE public.restaurant_invitations
  SET superseded_at = v_now
  WHERE restaurant_id = p_restaurant_id
    AND recipient_email = v_clean_email
    AND accepted_at IS NULL
    AND revoked_at IS NULL
    AND superseded_at IS NULL
    AND expires_at <= v_now;

  -- Check for existing unexpired pending invitation
  SELECT * INTO v_existing_open
  FROM public.restaurant_invitations
  WHERE restaurant_id = p_restaurant_id
    AND recipient_email = v_clean_email
    AND accepted_at IS NULL
    AND revoked_at IS NULL
    AND superseded_at IS NULL
    AND expires_at > v_now
  FOR UPDATE;

  IF FOUND THEN
    RAISE EXCEPTION 'An active pending invitation already exists for this email address'
      USING ERRCODE = 'P0001',
            HINT = 'DUPLICATE_PENDING_INVITATION';
  END IF;

  -- Enforce maximum outstanding unexpired pending invitations per restaurant
  SELECT pg_catalog.count(*)::integer
  INTO v_pending_count
  FROM public.restaurant_invitations
  WHERE restaurant_id = p_restaurant_id
    AND accepted_at IS NULL
    AND revoked_at IS NULL
    AND superseded_at IS NULL
    AND expires_at > v_now;

  IF v_pending_count >= v_policy.max_pending_per_restaurant THEN
    RAISE EXCEPTION 'This restaurant has reached the maximum of % pending invitations', v_policy.max_pending_per_restaurant
      USING ERRCODE = 'P0001',
            HINT = 'RESTAURANT_INVITATION_QUOTA_EXCEEDED';
  END IF;

  -- Enforce rolling-hour creation quota per inviter
  SELECT pg_catalog.count(*)::integer
  INTO v_recent_count
  FROM public.restaurant_invitations
  WHERE invited_by = v_caller_id
    AND created_at > (v_now - pg_catalog.make_interval(secs => v_policy.inviter_window_seconds));

  IF v_recent_count >= v_policy.max_creations_per_inviter_window THEN
    RAISE EXCEPTION 'You have reached the hourly limit of % staff invitations. Please try again later.', v_policy.max_creations_per_inviter_window
      USING ERRCODE = 'P0001',
            HINT = 'INVITER_INVITATION_QUOTA_EXCEEDED';
  END IF;

  v_raw_token  := public.generate_invitation_token();
  v_token_hash := public.hash_invitation_token(v_raw_token);

  INSERT INTO public.restaurant_invitations (
    restaurant_id,
    recipient_email,
    role,
    token_hash,
    invited_by,
    created_at,
    expires_at
  )
  VALUES (
    p_restaurant_id,
    v_clean_email,
    v_clean_role,
    v_token_hash,
    v_caller_id,
    v_now,
    v_now + pg_catalog.make_interval(hours => v_policy.default_expiry_hours)
  )
  RETURNING * INTO v_invitation;

  UPDATE public.staff_invitation_inviter_quotas
  SET
    total_created_count = total_created_count + 1,
    last_created_at     = v_now,
    updated_at          = v_now
  WHERE user_id = v_caller_id;

  INSERT INTO public.restaurant_staff_audit_logs (
    restaurant_id, actor_user_id, action, target_invitation_id, new_role
  )
  VALUES (
    p_restaurant_id, v_caller_id, 'invitation_created', v_invitation.id, v_clean_role
  );

  RETURN pg_catalog.jsonb_build_object(
    'invitation', pg_catalog.jsonb_build_object(
      'id', v_invitation.id,
      'restaurantId', v_invitation.restaurant_id,
      'recipientEmail', v_invitation.recipient_email,
      'role', v_invitation.role,
      'status', 'pending',
      'createdAt', v_invitation.created_at,
      'expiresAt', v_invitation.expires_at
    ),
    'token', v_raw_token
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 9. RPC: public.revoke_restaurant_invitation(uuid, uuid)
-- ----------------------------------------------------------------------------
CREATE FUNCTION public.revoke_restaurant_invitation(
  p_restaurant_id  uuid,
  p_invitation_id  uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller_id       uuid := auth.uid();
  v_profile_active  boolean;
  v_caller_role     text;
  v_restaurant      public.restaurants;
  v_inv             public.restaurant_invitations;
  v_now             timestamptz;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501';
  END IF;

  IF p_restaurant_id IS NULL OR p_invitation_id IS NULL THEN
    RAISE EXCEPTION 'restaurant_id and invitation_id are required'
      USING ERRCODE = '22023';
  END IF;

  -- Pre-lock authoritative auth.users + profile + membership verification
  PERFORM 1 FROM public.assert_eligible_auth_account(v_caller_id, true);

  SELECT p.is_active INTO v_profile_active
  FROM public.profiles AS p WHERE p.id = v_caller_id;
  IF NOT FOUND OR v_profile_active = false THEN
    RAISE EXCEPTION 'Active user profile required'
      USING ERRCODE = '42501', HINT = 'PROFILE_DEACTIVATED';
  END IF;

  SELECT rm.role INTO v_caller_role
  FROM public.restaurant_members AS rm
  WHERE rm.restaurant_id = p_restaurant_id
    AND rm.user_id = v_caller_id
    AND rm.is_active = true;
  IF NOT FOUND OR v_caller_role NOT IN ('owner', 'manager') THEN
    RAISE EXCEPTION 'Insufficient privileges to revoke invitations'
      USING ERRCODE = '42501', HINT = 'INSUFFICIENT_ROLE';
  END IF;

  -- Lock order: restaurants -> profiles -> restaurant_members -> restaurant_invitations
  UPDATE public.restaurants
  SET updated_at = pg_catalog.clock_timestamp()
  WHERE id = p_restaurant_id
  RETURNING * INTO v_restaurant;

  IF NOT FOUND OR v_restaurant.is_active = false THEN
    RAISE EXCEPTION 'Restaurant is inactive or unavailable'
      USING ERRCODE = '42501', HINT = 'RESTAURANT_INACTIVE';
  END IF;

  -- Post-lock re-verification of authoritative auth.users, profile, and membership
  PERFORM 1 FROM public.assert_eligible_auth_account(v_caller_id, true);

  SELECT p.is_active INTO v_profile_active
  FROM public.profiles AS p
  WHERE p.id = v_caller_id
  FOR SHARE;

  IF NOT FOUND OR v_profile_active = false THEN
    RAISE EXCEPTION 'Active user profile required'
      USING ERRCODE = '42501', HINT = 'PROFILE_DEACTIVATED';
  END IF;

  SELECT rm.role INTO v_caller_role
  FROM public.restaurant_members AS rm
  WHERE rm.restaurant_id = p_restaurant_id
    AND rm.user_id = v_caller_id
    AND rm.is_active = true
  FOR SHARE;

  IF NOT FOUND OR v_caller_role NOT IN ('owner', 'manager') THEN
    RAISE EXCEPTION 'Insufficient privileges to revoke invitations'
      USING ERRCODE = '42501', HINT = 'INSUFFICIENT_ROLE';
  END IF;

  SELECT * INTO v_inv
  FROM public.restaurant_invitations
  WHERE id = p_invitation_id
    AND restaurant_id = p_restaurant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation not found for this restaurant'
      USING ERRCODE = 'P0001', HINT = 'INVITATION_NOT_FOUND';
  END IF;

  IF NOT public.can_actor_manage_staff_role(v_caller_role, v_inv.role) THEN
    RAISE EXCEPTION 'Managers cannot revoke % invitations', v_inv.role
      USING ERRCODE = '42501', HINT = 'INSUFFICIENT_ROLE';
  END IF;

  v_now := pg_catalog.clock_timestamp();

  IF v_inv.accepted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Accepted invitations cannot be revoked; revoke the staff membership instead'
      USING ERRCODE = 'P0001', HINT = 'INVITATION_ALREADY_ACCEPTED';
  END IF;

  IF v_inv.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'This invitation has already been revoked'
      USING ERRCODE = 'P0001', HINT = 'INVITATION_REVOKED';
  END IF;

  IF v_inv.superseded_at IS NOT NULL OR v_inv.expires_at <= v_now THEN
    RAISE EXCEPTION 'This invitation has already expired'
      USING ERRCODE = 'P0001', HINT = 'INVITATION_EXPIRED';
  END IF;

  UPDATE public.restaurant_invitations
  SET
    revoked_at = v_now,
    revoked_by = v_caller_id
  WHERE id = v_inv.id
  RETURNING * INTO v_inv;

  INSERT INTO public.restaurant_staff_audit_logs (
    restaurant_id, actor_user_id, action, target_invitation_id, previous_role
  )
  VALUES (
    p_restaurant_id, v_caller_id, 'invitation_revoked', v_inv.id, v_inv.role
  );

  RETURN pg_catalog.jsonb_build_object(
    'id', v_inv.id,
    'restaurantId', v_inv.restaurant_id,
    'recipientEmail', v_inv.recipient_email,
    'role', v_inv.role,
    'status', 'revoked',
    'revokedAt', v_inv.revoked_at
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 10. RPC: public.replace_restaurant_invitation(uuid, uuid)
--     Atomically revokes an existing pending invitation and creates a fresh
--     replacement with a new 256-bit token (subject to inviter hourly quota).
-- ----------------------------------------------------------------------------
CREATE FUNCTION public.replace_restaurant_invitation(
  p_restaurant_id  uuid,
  p_invitation_id  uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller_id       uuid := auth.uid();
  v_profile_active  boolean;
  v_caller_role     text;
  v_restaurant      public.restaurants;
  v_policy          public.staff_invitation_policy_settings;
  v_old_inv         public.restaurant_invitations;
  v_new_inv         public.restaurant_invitations;
  v_existing_member boolean;
  v_now             timestamptz;
  v_pending_count   integer;
  v_recent_count    integer;
  v_raw_token       text;
  v_token_hash      text;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501';
  END IF;

  IF p_restaurant_id IS NULL OR p_invitation_id IS NULL THEN
    RAISE EXCEPTION 'restaurant_id and invitation_id are required'
      USING ERRCODE = '22023';
  END IF;

  -- Pre-lock authoritative auth.users + profile + membership check
  PERFORM 1 FROM public.assert_eligible_auth_account(v_caller_id, true);

  SELECT p.is_active INTO v_profile_active
  FROM public.profiles AS p WHERE p.id = v_caller_id;
  IF NOT FOUND OR v_profile_active = false THEN
    RAISE EXCEPTION 'Active user profile required'
      USING ERRCODE = '42501', HINT = 'PROFILE_DEACTIVATED';
  END IF;

  SELECT rm.role INTO v_caller_role
  FROM public.restaurant_members AS rm
  WHERE rm.restaurant_id = p_restaurant_id
    AND rm.user_id = v_caller_id
    AND rm.is_active = true;
  IF NOT FOUND OR v_caller_role NOT IN ('owner', 'manager') THEN
    RAISE EXCEPTION 'Insufficient privileges to replace invitations'
      USING ERRCODE = '42501', HINT = 'INSUFFICIENT_ROLE';
  END IF;

  -- Lock order: inviter_quotas -> restaurants -> profiles -> restaurant_members -> restaurant_invitations
  INSERT INTO public.staff_invitation_inviter_quotas (user_id)
  VALUES (v_caller_id)
  ON CONFLICT (user_id) DO NOTHING;

  UPDATE public.staff_invitation_inviter_quotas
  SET updated_at = pg_catalog.clock_timestamp()
  WHERE user_id = v_caller_id;

  UPDATE public.restaurants
  SET updated_at = pg_catalog.clock_timestamp()
  WHERE id = p_restaurant_id
  RETURNING * INTO v_restaurant;

  IF NOT FOUND OR v_restaurant.is_active = false THEN
    RAISE EXCEPTION 'Restaurant is inactive or unavailable'
      USING ERRCODE = '42501', HINT = 'RESTAURANT_INACTIVE';
  END IF;

  -- Post-lock re-verification of authoritative auth.users, profile, and membership
  PERFORM 1 FROM public.assert_eligible_auth_account(v_caller_id, true);

  SELECT p.is_active INTO v_profile_active
  FROM public.profiles AS p
  WHERE p.id = v_caller_id
  FOR SHARE;

  IF NOT FOUND OR v_profile_active = false THEN
    RAISE EXCEPTION 'Active user profile required'
      USING ERRCODE = '42501', HINT = 'PROFILE_DEACTIVATED';
  END IF;

  SELECT rm.role INTO v_caller_role
  FROM public.restaurant_members AS rm
  WHERE rm.restaurant_id = p_restaurant_id
    AND rm.user_id = v_caller_id
    AND rm.is_active = true
  FOR SHARE;

  IF NOT FOUND OR v_caller_role NOT IN ('owner', 'manager') THEN
    RAISE EXCEPTION 'Insufficient privileges to replace invitations'
      USING ERRCODE = '42501', HINT = 'INSUFFICIENT_ROLE';
  END IF;

  SELECT * INTO v_old_inv
  FROM public.restaurant_invitations
  WHERE id = p_invitation_id
    AND restaurant_id = p_restaurant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation not found for this restaurant'
      USING ERRCODE = 'P0001', HINT = 'INVITATION_NOT_FOUND';
  END IF;

  IF NOT public.can_actor_manage_staff_role(v_caller_role, v_old_inv.role) THEN
    RAISE EXCEPTION 'Your current role cannot replace a % invitation', v_old_inv.role
      USING ERRCODE = '42501', HINT = 'INSUFFICIENT_ROLE';
  END IF;

  IF v_old_inv.accepted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Accepted invitations cannot be replaced'
      USING ERRCODE = 'P0001', HINT = 'INVITATION_ALREADY_ACCEPTED';
  END IF;

  -- Ensure recipient is not already an active member of this restaurant
  SELECT EXISTS (
    SELECT 1
    FROM public.restaurant_members AS rm
    JOIN auth.users AS u ON u.id = rm.user_id
    WHERE rm.restaurant_id = p_restaurant_id
      AND rm.is_active = true
      AND pg_catalog.lower(pg_catalog.btrim(COALESCE(u.email, ''))) = v_old_inv.recipient_email
  )
  INTO v_existing_member;

  IF v_existing_member THEN
    RAISE EXCEPTION 'This email already belongs to an active member of this restaurant'
      USING ERRCODE = 'P0001', HINT = 'ALREADY_RESTAURANT_MEMBER';
  END IF;

  v_now := pg_catalog.clock_timestamp();

  SELECT * INTO v_policy
  FROM public.staff_invitation_policy_settings
  WHERE id = true;

  SELECT pg_catalog.count(*)::integer
  INTO v_recent_count
  FROM public.restaurant_invitations
  WHERE invited_by = v_caller_id
    AND created_at > (v_now - pg_catalog.make_interval(secs => v_policy.inviter_window_seconds));

  IF v_recent_count >= v_policy.max_creations_per_inviter_window THEN
    RAISE EXCEPTION 'You have reached the hourly limit of % staff invitations. Please try again later.', v_policy.max_creations_per_inviter_window
      USING ERRCODE = 'P0001', HINT = 'INVITER_INVITATION_QUOTA_EXCEEDED';
  END IF;

  -- Close the old invitation (if still open) before inserting replacement
  IF v_old_inv.revoked_at IS NULL AND v_old_inv.superseded_at IS NULL THEN
    IF v_old_inv.expires_at <= v_now THEN
      UPDATE public.restaurant_invitations
      SET superseded_at = v_now
      WHERE id = v_old_inv.id;
    ELSE
      UPDATE public.restaurant_invitations
      SET revoked_at = v_now, revoked_by = v_caller_id
      WHERE id = v_old_inv.id;
    END IF;
  END IF;

  -- Also retire any other expired open invitation for same email
  UPDATE public.restaurant_invitations
  SET superseded_at = v_now
  WHERE restaurant_id = p_restaurant_id
    AND recipient_email = v_old_inv.recipient_email
    AND accepted_at IS NULL
    AND revoked_at IS NULL
    AND superseded_at IS NULL
    AND expires_at <= v_now;

  -- Ensure no other active pending invitation exists for same email
  IF EXISTS (
    SELECT 1 FROM public.restaurant_invitations
    WHERE restaurant_id = p_restaurant_id
      AND recipient_email = v_old_inv.recipient_email
      AND accepted_at IS NULL
      AND revoked_at IS NULL
      AND superseded_at IS NULL
      AND expires_at > v_now
  ) THEN
    RAISE EXCEPTION 'An active pending invitation already exists for this email address'
      USING ERRCODE = 'P0001', HINT = 'DUPLICATE_PENDING_INVITATION';
  END IF;

  -- Check restaurant pending quota
  SELECT pg_catalog.count(*)::integer
  INTO v_pending_count
  FROM public.restaurant_invitations
  WHERE restaurant_id = p_restaurant_id
    AND accepted_at IS NULL
    AND revoked_at IS NULL
    AND superseded_at IS NULL
    AND expires_at > v_now;

  IF v_pending_count >= v_policy.max_pending_per_restaurant THEN
    RAISE EXCEPTION 'This restaurant has reached the maximum of % pending invitations', v_policy.max_pending_per_restaurant
      USING ERRCODE = 'P0001', HINT = 'RESTAURANT_INVITATION_QUOTA_EXCEEDED';
  END IF;

  v_raw_token  := public.generate_invitation_token();
  v_token_hash := public.hash_invitation_token(v_raw_token);

  INSERT INTO public.restaurant_invitations (
    restaurant_id,
    recipient_email,
    role,
    token_hash,
    invited_by,
    created_at,
    expires_at
  )
  VALUES (
    p_restaurant_id,
    v_old_inv.recipient_email,
    v_old_inv.role,
    v_token_hash,
    v_caller_id,
    v_now,
    v_now + pg_catalog.make_interval(hours => v_policy.default_expiry_hours)
  )
  RETURNING * INTO v_new_inv;

  UPDATE public.restaurant_invitations
  SET replaced_by_invitation_id = v_new_inv.id
  WHERE id = v_old_inv.id;

  UPDATE public.staff_invitation_inviter_quotas
  SET
    total_created_count = total_created_count + 1,
    last_created_at     = v_now,
    updated_at          = v_now
  WHERE user_id = v_caller_id;

  INSERT INTO public.restaurant_staff_audit_logs (
    restaurant_id, actor_user_id, action, target_invitation_id, previous_role, new_role
  )
  VALUES (
    p_restaurant_id, v_caller_id, 'invitation_replaced', v_new_inv.id, v_old_inv.role, v_new_inv.role
  );

  RETURN pg_catalog.jsonb_build_object(
    'replacedInvitationId', v_old_inv.id,
    'invitation', pg_catalog.jsonb_build_object(
      'id', v_new_inv.id,
      'restaurantId', v_new_inv.restaurant_id,
      'recipientEmail', v_new_inv.recipient_email,
      'role', v_new_inv.role,
      'status', 'pending',
      'createdAt', v_new_inv.created_at,
      'expiresAt', v_new_inv.expires_at
    ),
    'token', v_raw_token
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 11. RPC: public.accept_restaurant_invitation(text)
--     - Derives recipient strictly from auth.uid() & authoritative auth.users.
--     - Verifies confirmed email, non-banned/non-deleted account, active restaurant,
--       unexpired/unrevoked token digest, exact email match, and inviter's live authority.
--     - Provisions public.profiles for first-time staff without consuming
--       restaurant onboarding quotas or overwriting unrelated existing profile info.
--     - Refuses to silently overwrite an existing active membership role.
--     - Reactivates a prior revoked/inactive membership ONLY via valid invitation.
--     - Safe idempotent replay when the SAME eligible recipient already accepted
--       this exact invitation and still holds active access.
-- ----------------------------------------------------------------------------
CREATE FUNCTION public.accept_restaurant_invitation(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller_id           uuid := auth.uid();
  v_auth_email          text;
  v_meta_full_name      text;
  v_clean_token         text;
  v_token_hash          text;
  v_inv_id              uuid;
  v_inv_rest_id         uuid;
  v_restaurant          public.restaurants;
  v_inv                 public.restaurant_invitations;
  v_inviter_auth_ok     boolean;
  v_inviter_role        text;
  v_inviter_prof_active boolean;
  v_profile             public.profiles;
  v_profile_provisioned boolean := false;
  v_derived_name        text;
  v_membership          public.restaurant_members;
  v_now                 timestamptz;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required to accept an invitation'
      USING ERRCODE = '42501';
  END IF;

  v_clean_token := pg_catalog.btrim(COALESCE(p_token, ''));
  IF pg_catalog.length(v_clean_token) < 32 OR pg_catalog.length(v_clean_token) > 256 THEN
    RAISE EXCEPTION 'This invitation link is invalid or has expired'
      USING ERRCODE = 'P0001', HINT = 'INVITATION_INVALID';
  END IF;

  -- Pre-lock authoritative auth.users verification
  SELECT a.email, a.full_name_meta
  INTO v_auth_email, v_meta_full_name
  FROM public.assert_eligible_auth_account(v_caller_id, true) AS a;

  IF v_auth_email IS NULL OR pg_catalog.btrim(v_auth_email) = '' THEN
    RAISE EXCEPTION 'A valid account email is required to accept an invitation'
      USING ERRCODE = '22023';
  END IF;

  v_token_hash := public.hash_invitation_token(v_clean_token);

  -- Read-only lookup first so invalid/random tokens acquire ZERO row locks
  SELECT ri.id, ri.restaurant_id
  INTO v_inv_id, v_inv_rest_id
  FROM public.restaurant_invitations AS ri
  WHERE ri.token_hash = v_token_hash;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'This invitation link is invalid or no longer available'
      USING ERRCODE = 'P0001', HINT = 'INVITATION_INVALID';
  END IF;

  -- Lock order step 1: restaurant row (serializes with restaurant deactivation & revocations)
  UPDATE public.restaurants
  SET updated_at = pg_catalog.clock_timestamp()
  WHERE id = v_inv_rest_id
  RETURNING * INTO v_restaurant;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'This invitation link is invalid or no longer available'
      USING ERRCODE = 'P0001', HINT = 'INVITATION_INVALID';
  END IF;

  -- Lock order step 2: invitation row (serializes concurrent acceptance & acceptance-vs-revocation)
  SELECT * INTO v_inv
  FROM public.restaurant_invitations
  WHERE id = v_inv_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'This invitation link is invalid or no longer available'
      USING ERRCODE = 'P0001', HINT = 'INVITATION_INVALID';
  END IF;

  -- Post-lock re-verification of recipient authoritative auth.users state
  SELECT a.email, a.full_name_meta
  INTO v_auth_email, v_meta_full_name
  FROM public.assert_eligible_auth_account(v_caller_id, true) AS a;

  IF v_auth_email IS NULL OR pg_catalog.btrim(v_auth_email) = '' THEN
    RAISE EXCEPTION 'A valid account email is required to accept an invitation'
      USING ERRCODE = '22023';
  END IF;

  v_now := pg_catalog.clock_timestamp();

  -- Verify recipient email matches BEFORE revealing detailed invitation state
  IF pg_catalog.lower(pg_catalog.btrim(v_auth_email)) <> v_inv.recipient_email THEN
    RAISE EXCEPTION 'This invitation was issued for a different email address'
      USING ERRCODE = '42501', HINT = 'INVITATION_EMAIL_MISMATCH';
  END IF;

  -- Safe idempotent replay if THIS exact caller already accepted this invitation
  IF v_inv.accepted_at IS NOT NULL THEN
    IF v_inv.accepted_by = v_caller_id THEN
      IF v_restaurant.is_active = false THEN
        RAISE EXCEPTION 'This restaurant is currently inactive'
          USING ERRCODE = '42501', HINT = 'RESTAURANT_INACTIVE';
      END IF;

      SELECT * INTO v_profile
      FROM public.profiles WHERE id = v_caller_id;

      IF NOT FOUND OR v_profile.is_active = false THEN
        RAISE EXCEPTION 'Deactivated profiles cannot access restaurant workspaces'
          USING ERRCODE = '42501', HINT = 'PROFILE_DEACTIVATED';
      END IF;

      SELECT * INTO v_membership
      FROM public.restaurant_members
      WHERE restaurant_id = v_inv.restaurant_id
        AND user_id = v_caller_id
        AND is_active = true;

      IF FOUND THEN
        RETURN pg_catalog.jsonb_build_object(
          'idempotentReplay', true,
          'profileProvisioned', false,
          'restaurant', pg_catalog.jsonb_build_object(
            'id', v_restaurant.id,
            'name', v_restaurant.name,
            'slug', v_restaurant.slug,
            'isActive', v_restaurant.is_active
          ),
          'membership', pg_catalog.jsonb_build_object(
            'id', v_membership.id,
            'restaurantId', v_membership.restaurant_id,
            'role', v_membership.role,
            'isActive', v_membership.is_active
          ),
          'invitation', pg_catalog.jsonb_build_object(
            'id', v_inv.id,
            'status', 'accepted',
            'role', v_inv.role,
            'acceptedAt', v_inv.accepted_at
          )
        );
      END IF;
    END IF;

    RAISE EXCEPTION 'This invitation has already been used'
      USING ERRCODE = 'P0001', HINT = 'INVITATION_ALREADY_ACCEPTED';
  END IF;

  IF v_inv.revoked_at IS NOT NULL OR v_inv.superseded_at IS NOT NULL THEN
    RAISE EXCEPTION 'This invitation has been revoked or replaced'
      USING ERRCODE = 'P0001', HINT = 'INVITATION_REVOKED';
  END IF;

  IF v_inv.expires_at <= v_now THEN
    RAISE EXCEPTION 'This invitation link has expired. Ask your restaurant administrator for a new link.'
      USING ERRCODE = 'P0001', HINT = 'INVITATION_EXPIRED';
  END IF;

  IF v_restaurant.is_active = false THEN
    RAISE EXCEPTION 'This restaurant is currently inactive and cannot accept new staff'
      USING ERRCODE = '42501', HINT = 'RESTAURANT_INACTIVE';
  END IF;

  -- Policy: verify inviter still holds live authoritative Auth account eligibility,
  -- active profile, and active authority for this target role at decision time.
  IF v_inv.invited_by IS NULL THEN
    RAISE EXCEPTION 'The administrator who issued this invitation no longer has authority for this restaurant'
      USING ERRCODE = '42501', HINT = 'INVITER_AUTHORITY_REVOKED';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM auth.users AS u
    WHERE u.id = v_inv.invited_by
      AND u.deleted_at IS NULL
      AND u.email_confirmed_at IS NOT NULL
      AND (u.banned_until IS NULL OR u.banned_until <= v_now)
  )
  INTO v_inviter_auth_ok;

  SELECT p.is_active
  INTO v_inviter_prof_active
  FROM public.profiles AS p
  WHERE p.id = v_inv.invited_by;

  SELECT rm.role
  INTO v_inviter_role
  FROM public.restaurant_members AS rm
  WHERE rm.restaurant_id = v_inv.restaurant_id
    AND rm.user_id = v_inv.invited_by
    AND rm.is_active = true
  FOR SHARE;

  IF COALESCE(v_inviter_auth_ok, false) = false
     OR COALESCE(v_inviter_prof_active, false) = false
     OR v_inviter_role IS NULL
     OR NOT public.can_actor_manage_staff_role(v_inviter_role, v_inv.role) THEN
    RAISE EXCEPTION 'The administrator who issued this invitation is no longer authorized to grant this role'
      USING ERRCODE = '42501', HINT = 'INVITER_AUTHORITY_REVOKED';
  END IF;

  -- Concurrency-safe first-time profile provisioning (preserves existing profile fields!)
  v_derived_name := COALESCE(
    NULLIF(pg_catalog.left(COALESCE(v_meta_full_name, ''), 120), ''),
    pg_catalog.left(pg_catalog.split_part(v_inv.recipient_email, '@', 1), 120)
  );
  IF pg_catalog.length(pg_catalog.btrim(v_derived_name)) < 1 THEN
    v_derived_name := 'SmartServe Team Member';
  END IF;

  INSERT INTO public.profiles (id, full_name, is_active)
  VALUES (v_caller_id, v_derived_name, true)
  ON CONFLICT (id) DO NOTHING;

  IF FOUND THEN
    v_profile_provisioned := true;
  END IF;

  SELECT * INTO v_profile
  FROM public.profiles
  WHERE id = v_caller_id
  FOR UPDATE;

  IF NOT FOUND OR v_profile.is_active = false THEN
    RAISE EXCEPTION 'Deactivated profiles cannot join restaurant workspaces'
      USING ERRCODE = '42501', HINT = 'PROFILE_DEACTIVATED';
  END IF;

  -- Check existing restaurant membership for (restaurant_id, caller)
  SELECT * INTO v_membership
  FROM public.restaurant_members
  WHERE restaurant_id = v_inv.restaurant_id
    AND user_id = v_caller_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_membership.is_active = true THEN
      -- Explicit policy: NEVER silently overwrite an existing active membership role
      RAISE EXCEPTION 'You are already an active member of this restaurant'
        USING ERRCODE = 'P0001', HINT = 'ALREADY_RESTAURANT_MEMBER';
    END IF;

    -- Explicit policy: Reactivate a prior inactive/revoked membership ONLY via
    -- this valid, authorized invitation with the invitation's assigned role
    UPDATE public.restaurant_members
    SET
      role      = v_inv.role,
      is_active = true
    WHERE id = v_membership.id
    RETURNING * INTO v_membership;
  ELSE
    INSERT INTO public.restaurant_members (restaurant_id, user_id, role, is_active)
    VALUES (v_inv.restaurant_id, v_caller_id, v_inv.role, true)
    RETURNING * INTO v_membership;
  END IF;

  UPDATE public.restaurant_invitations
  SET
    accepted_at = v_now,
    accepted_by = v_caller_id
  WHERE id = v_inv.id
  RETURNING * INTO v_inv;

  INSERT INTO public.restaurant_staff_audit_logs (
    restaurant_id, actor_user_id, action, target_membership_id, target_invitation_id, target_user_id, new_role
  )
  VALUES (
    v_inv.restaurant_id, v_caller_id, 'invitation_accepted', v_membership.id, v_inv.id, v_caller_id, v_membership.role
  );

  RETURN pg_catalog.jsonb_build_object(
    'idempotentReplay', false,
    'profileProvisioned', v_profile_provisioned,
    'restaurant', pg_catalog.jsonb_build_object(
      'id', v_restaurant.id,
      'name', v_restaurant.name,
      'slug', v_restaurant.slug,
      'isActive', v_restaurant.is_active
    ),
    'membership', pg_catalog.jsonb_build_object(
      'id', v_membership.id,
      'restaurantId', v_membership.restaurant_id,
      'role', v_membership.role,
      'isActive', v_membership.is_active
    ),
    'invitation', pg_catalog.jsonb_build_object(
      'id', v_inv.id,
      'status', 'accepted',
      'role', v_inv.role,
      'acceptedAt', v_inv.accepted_at
    )
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 12. RPC: public.get_restaurant_team(uuid)
--     Owner & Manager ONLY. Returns minimal authorized staff directory for
--     the specified active restaurant (zero auth.users exposure, zero phone
--     numbers, zero token digests, zero quota internals).
-- ----------------------------------------------------------------------------
CREATE FUNCTION public.get_restaurant_team(p_restaurant_id uuid)
RETURNS TABLE (
  membership_id  uuid,
  user_id        uuid,
  full_name      text,
  role           text,
  is_active      boolean,
  created_at     timestamptz,
  updated_at     timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller_id       uuid := auth.uid();
  v_profile_active  boolean;
  v_caller_role     text;
  v_rest_active     boolean;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'restaurant_id is required' USING ERRCODE = '22023';
  END IF;

  -- Authoritative auth.users verification
  PERFORM 1 FROM public.assert_eligible_auth_account(v_caller_id, true);

  SELECT p.is_active INTO v_profile_active
  FROM public.profiles AS p WHERE p.id = v_caller_id;
  IF NOT FOUND OR v_profile_active = false THEN
    RAISE EXCEPTION 'Active user profile required'
      USING ERRCODE = '42501', HINT = 'PROFILE_DEACTIVATED';
  END IF;

  SELECT rm.role INTO v_caller_role
  FROM public.restaurant_members AS rm
  WHERE rm.restaurant_id = p_restaurant_id
    AND rm.user_id = v_caller_id
    AND rm.is_active = true;
  IF NOT FOUND OR v_caller_role NOT IN ('owner', 'manager') THEN
    RAISE EXCEPTION 'Insufficient privileges to view restaurant team directory'
      USING ERRCODE = '42501', HINT = 'INSUFFICIENT_ROLE';
  END IF;

  SELECT r.is_active INTO v_rest_active
  FROM public.restaurants AS r WHERE r.id = p_restaurant_id;
  IF NOT FOUND OR v_rest_active = false THEN
    RAISE EXCEPTION 'Restaurant is currently inactive'
      USING ERRCODE = '42501', HINT = 'RESTAURANT_INACTIVE';
  END IF;

  RETURN QUERY
  SELECT
    rm.id          AS membership_id,
    rm.user_id     AS user_id,
    p.full_name    AS full_name,
    rm.role        AS role,
    rm.is_active   AS is_active,
    rm.created_at  AS created_at,
    rm.updated_at  AS updated_at
  FROM public.restaurant_members AS rm
  JOIN public.profiles AS p
    ON p.id = rm.user_id
  WHERE rm.restaurant_id = p_restaurant_id
  ORDER BY
    rm.is_active DESC,
    CASE rm.role
      WHEN 'owner'   THEN 1
      WHEN 'manager' THEN 2
      WHEN 'kitchen' THEN 3
      WHEN 'waiter'  THEN 4
      ELSE 5
    END,
    p.full_name ASC;
END;
$$;

-- ----------------------------------------------------------------------------
-- 13. RPC: public.list_restaurant_invitations(uuid)
--     Owner & Manager ONLY. Returns minimal sanitized invitation list
--     (NEVER returns token_hash or raw tokens).
-- ----------------------------------------------------------------------------
CREATE FUNCTION public.list_restaurant_invitations(p_restaurant_id uuid)
RETURNS TABLE (
  id                         uuid,
  restaurant_id              uuid,
  recipient_email            text,
  role                       text,
  status                     text,
  invited_by                 uuid,
  inviter_name               text,
  created_at                 timestamptz,
  expires_at                 timestamptz,
  accepted_at                timestamptz,
  revoked_at                 timestamptz,
  replaced_by_invitation_id  uuid
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller_id       uuid := auth.uid();
  v_profile_active  boolean;
  v_caller_role     text;
  v_rest_active     boolean;
  v_now             timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'restaurant_id is required' USING ERRCODE = '22023';
  END IF;

  -- Authoritative auth.users verification
  PERFORM 1 FROM public.assert_eligible_auth_account(v_caller_id, true);

  SELECT p.is_active INTO v_profile_active
  FROM public.profiles AS p WHERE p.id = v_caller_id;
  IF NOT FOUND OR v_profile_active = false THEN
    RAISE EXCEPTION 'Active user profile required'
      USING ERRCODE = '42501', HINT = 'PROFILE_DEACTIVATED';
  END IF;

  SELECT rm.role INTO v_caller_role
  FROM public.restaurant_members AS rm
  WHERE rm.restaurant_id = p_restaurant_id
    AND rm.user_id = v_caller_id
    AND rm.is_active = true;
  IF NOT FOUND OR v_caller_role NOT IN ('owner', 'manager') THEN
    RAISE EXCEPTION 'Insufficient privileges to view restaurant invitations'
      USING ERRCODE = '42501', HINT = 'INSUFFICIENT_ROLE';
  END IF;

  SELECT r.is_active INTO v_rest_active
  FROM public.restaurants AS r WHERE r.id = p_restaurant_id;
  IF NOT FOUND OR v_rest_active = false THEN
    RAISE EXCEPTION 'Restaurant is currently inactive'
      USING ERRCODE = '42501', HINT = 'RESTAURANT_INACTIVE';
  END IF;

  RETURN QUERY
  SELECT
    ri.id,
    ri.restaurant_id,
    ri.recipient_email,
    ri.role,
    CASE
      WHEN ri.accepted_at IS NOT NULL THEN 'accepted'
      WHEN ri.revoked_at IS NOT NULL THEN 'revoked'
      WHEN ri.superseded_at IS NOT NULL OR ri.expires_at <= v_now THEN 'expired'
      ELSE 'pending'
    END AS status,
    ri.invited_by,
    p.full_name AS inviter_name,
    ri.created_at,
    ri.expires_at,
    ri.accepted_at,
    ri.revoked_at,
    ri.replaced_by_invitation_id
  FROM public.restaurant_invitations AS ri
  LEFT JOIN public.profiles AS p
    ON p.id = ri.invited_by
  WHERE ri.restaurant_id = p_restaurant_id
  ORDER BY ri.created_at DESC
  LIMIT 100;
END;
$$;

-- ----------------------------------------------------------------------------
-- 14. RPC: public.update_restaurant_member_role(uuid, uuid, text)
--     Enforces strict Owner/Manager hierarchy, blocks self-modification,
--     blocks owner role modification, prevents cross-restaurant manipulation,
--     and serializes cleanly with concurrent revocation or demotion.
-- ----------------------------------------------------------------------------
CREATE FUNCTION public.update_restaurant_member_role(
  p_restaurant_id  uuid,
  p_membership_id  uuid,
  p_new_role       text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller_id       uuid := auth.uid();
  v_profile_active  boolean;
  v_caller_role     text;
  v_clean_role      text;
  v_restaurant      public.restaurants;
  v_target          public.restaurant_members;
  v_prev_role       text;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF p_restaurant_id IS NULL OR p_membership_id IS NULL THEN
    RAISE EXCEPTION 'restaurant_id and membership_id are required' USING ERRCODE = '22023';
  END IF;

  v_clean_role := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_new_role, '')));
  IF v_clean_role NOT IN ('manager', 'kitchen', 'waiter') THEN
    RAISE EXCEPTION 'Target role must be manager, kitchen, or waiter'
      USING ERRCODE = '42501', HINT = 'ROLE_NOT_PERMITTED';
  END IF;

  -- Pre-lock authoritative auth.users + profile + membership check
  PERFORM 1 FROM public.assert_eligible_auth_account(v_caller_id, true);

  SELECT p.is_active INTO v_profile_active
  FROM public.profiles AS p WHERE p.id = v_caller_id;
  IF NOT FOUND OR v_profile_active = false THEN
    RAISE EXCEPTION 'Active user profile required'
      USING ERRCODE = '42501', HINT = 'PROFILE_DEACTIVATED';
  END IF;

  SELECT rm.role INTO v_caller_role
  FROM public.restaurant_members AS rm
  WHERE rm.restaurant_id = p_restaurant_id
    AND rm.user_id = v_caller_id
    AND rm.is_active = true;
  IF NOT FOUND OR v_caller_role NOT IN ('owner', 'manager') THEN
    RAISE EXCEPTION 'Insufficient privileges to manage staff roles'
      USING ERRCODE = '42501', HINT = 'INSUFFICIENT_ROLE';
  END IF;

  -- Lock order: restaurants -> profiles -> restaurant_members
  UPDATE public.restaurants
  SET updated_at = pg_catalog.clock_timestamp()
  WHERE id = p_restaurant_id
  RETURNING * INTO v_restaurant;

  IF NOT FOUND OR v_restaurant.is_active = false THEN
    RAISE EXCEPTION 'Restaurant is currently inactive'
      USING ERRCODE = '42501', HINT = 'RESTAURANT_INACTIVE';
  END IF;

  -- Post-lock re-verification of authoritative auth.users & profile
  PERFORM 1 FROM public.assert_eligible_auth_account(v_caller_id, true);

  SELECT p.is_active INTO v_profile_active
  FROM public.profiles AS p
  WHERE p.id = v_caller_id
  FOR SHARE;

  IF NOT FOUND OR v_profile_active = false THEN
    RAISE EXCEPTION 'Active user profile required'
      USING ERRCODE = '42501', HINT = 'PROFILE_DEACTIVATED';
  END IF;

  -- Deterministic lock order on restaurant_members by id (prevents deadlock)
  PERFORM 1
  FROM public.restaurant_members AS rm
  WHERE rm.restaurant_id = p_restaurant_id
    AND (rm.user_id = v_caller_id OR rm.id = p_membership_id)
  ORDER BY rm.id ASC
  FOR UPDATE;

  SELECT rm.role INTO v_caller_role
  FROM public.restaurant_members AS rm
  WHERE rm.restaurant_id = p_restaurant_id
    AND rm.user_id = v_caller_id
    AND rm.is_active = true;

  IF NOT FOUND OR v_caller_role NOT IN ('owner', 'manager') THEN
    RAISE EXCEPTION 'Insufficient privileges to manage staff roles'
      USING ERRCODE = '42501', HINT = 'INSUFFICIENT_ROLE';
  END IF;

  SELECT * INTO v_target
  FROM public.restaurant_members
  WHERE id = p_membership_id
    AND restaurant_id = p_restaurant_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Staff membership not found for this restaurant'
      USING ERRCODE = 'P0001', HINT = 'MEMBERSHIP_NOT_FOUND';
  END IF;

  IF v_target.user_id = v_caller_id THEN
    RAISE EXCEPTION 'You cannot modify your own role'
      USING ERRCODE = '42501', HINT = 'SELF_MODIFICATION_FORBIDDEN';
  END IF;

  IF v_target.is_active = false THEN
    RAISE EXCEPTION 'Revoked memberships cannot be modified; issue a new invitation instead'
      USING ERRCODE = 'P0001', HINT = 'MEMBERSHIP_INACTIVE';
  END IF;

  IF v_target.role = 'owner' THEN
    RAISE EXCEPTION 'Owner memberships cannot be modified through staff role management'
      USING ERRCODE = '42501', HINT = 'INSUFFICIENT_ROLE';
  END IF;

  IF NOT public.can_actor_manage_staff_role(v_caller_role, v_target.role)
     OR NOT public.can_actor_manage_staff_role(v_caller_role, v_clean_role) THEN
    RAISE EXCEPTION 'Your current role (%) cannot change a % member to %', v_caller_role, v_target.role, v_clean_role
      USING ERRCODE = '42501', HINT = 'INSUFFICIENT_ROLE';
  END IF;

  v_prev_role := v_target.role;

  IF v_prev_role <> v_clean_role THEN
    UPDATE public.restaurant_members
    SET role = v_clean_role
    WHERE id = v_target.id
    RETURNING * INTO v_target;

    INSERT INTO public.restaurant_staff_audit_logs (
      restaurant_id, actor_user_id, action, target_membership_id, target_user_id, previous_role, new_role
    )
    VALUES (
      p_restaurant_id, v_caller_id, 'member_role_changed', v_target.id, v_target.user_id, v_prev_role, v_target.role
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'membershipId', v_target.id,
    'restaurantId', v_target.restaurant_id,
    'userId', v_target.user_id,
    'previousRole', v_prev_role,
    'role', v_target.role,
    'isActive', v_target.is_active,
    'updatedAt', v_target.updated_at
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 15. RPC: public.revoke_restaurant_member(uuid, uuid)
--     Enforces Owner/Manager hierarchy, blocks self-revocation (use leave_restaurant),
--     blocks owner revocation, and preserves trg_30 last-owner defense-in-depth.
-- ----------------------------------------------------------------------------
CREATE FUNCTION public.revoke_restaurant_member(
  p_restaurant_id  uuid,
  p_membership_id  uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller_id       uuid := auth.uid();
  v_profile_active  boolean;
  v_caller_role     text;
  v_restaurant      public.restaurants;
  v_target          public.restaurant_members;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF p_restaurant_id IS NULL OR p_membership_id IS NULL THEN
    RAISE EXCEPTION 'restaurant_id and membership_id are required' USING ERRCODE = '22023';
  END IF;

  -- Pre-lock authoritative auth.users + profile + membership check
  PERFORM 1 FROM public.assert_eligible_auth_account(v_caller_id, true);

  SELECT p.is_active INTO v_profile_active
  FROM public.profiles AS p WHERE p.id = v_caller_id;
  IF NOT FOUND OR v_profile_active = false THEN
    RAISE EXCEPTION 'Active user profile required'
      USING ERRCODE = '42501', HINT = 'PROFILE_DEACTIVATED';
  END IF;

  SELECT rm.role INTO v_caller_role
  FROM public.restaurant_members AS rm
  WHERE rm.restaurant_id = p_restaurant_id
    AND rm.user_id = v_caller_id
    AND rm.is_active = true;
  IF NOT FOUND OR v_caller_role NOT IN ('owner', 'manager') THEN
    RAISE EXCEPTION 'Insufficient privileges to revoke staff access'
      USING ERRCODE = '42501', HINT = 'INSUFFICIENT_ROLE';
  END IF;

  -- Lock order: restaurants -> profiles -> restaurant_members (sorted by id)
  UPDATE public.restaurants
  SET updated_at = pg_catalog.clock_timestamp()
  WHERE id = p_restaurant_id
  RETURNING * INTO v_restaurant;

  IF NOT FOUND OR v_restaurant.is_active = false THEN
    RAISE EXCEPTION 'Restaurant is currently inactive'
      USING ERRCODE = '42501', HINT = 'RESTAURANT_INACTIVE';
  END IF;

  -- Post-lock re-verification of authoritative auth.users & profile
  PERFORM 1 FROM public.assert_eligible_auth_account(v_caller_id, true);

  SELECT p.is_active INTO v_profile_active
  FROM public.profiles AS p
  WHERE p.id = v_caller_id
  FOR SHARE;

  IF NOT FOUND OR v_profile_active = false THEN
    RAISE EXCEPTION 'Active user profile required'
      USING ERRCODE = '42501', HINT = 'PROFILE_DEACTIVATED';
  END IF;

  PERFORM 1
  FROM public.restaurant_members AS rm
  WHERE rm.restaurant_id = p_restaurant_id
    AND (rm.user_id = v_caller_id OR rm.id = p_membership_id)
  ORDER BY rm.id ASC
  FOR UPDATE;

  SELECT rm.role INTO v_caller_role
  FROM public.restaurant_members AS rm
  WHERE rm.restaurant_id = p_restaurant_id
    AND rm.user_id = v_caller_id
    AND rm.is_active = true;

  IF NOT FOUND OR v_caller_role NOT IN ('owner', 'manager') THEN
    RAISE EXCEPTION 'Insufficient privileges to revoke staff access'
      USING ERRCODE = '42501', HINT = 'INSUFFICIENT_ROLE';
  END IF;

  SELECT * INTO v_target
  FROM public.restaurant_members
  WHERE id = p_membership_id
    AND restaurant_id = p_restaurant_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Staff membership not found for this restaurant'
      USING ERRCODE = 'P0001', HINT = 'MEMBERSHIP_NOT_FOUND';
  END IF;

  IF v_target.user_id = v_caller_id THEN
    RAISE EXCEPTION 'Use leave_restaurant() to leave a restaurant yourself'
      USING ERRCODE = '42501', HINT = 'SELF_MODIFICATION_FORBIDDEN';
  END IF;

  IF v_target.is_active = false THEN
    RAISE EXCEPTION 'This membership has already been revoked'
      USING ERRCODE = 'P0001', HINT = 'MEMBERSHIP_INACTIVE';
  END IF;

  IF v_target.role = 'owner' THEN
    RAISE EXCEPTION 'Owner memberships cannot be revoked through staff management'
      USING ERRCODE = '42501', HINT = 'INSUFFICIENT_ROLE';
  END IF;

  IF NOT public.can_actor_manage_staff_role(v_caller_role, v_target.role) THEN
    RAISE EXCEPTION 'Your current role (%) cannot revoke a % membership', v_caller_role, v_target.role
      USING ERRCODE = '42501', HINT = 'INSUFFICIENT_ROLE';
  END IF;

  UPDATE public.restaurant_members
  SET is_active = false
  WHERE id = v_target.id
  RETURNING * INTO v_target;

  INSERT INTO public.restaurant_staff_audit_logs (
    restaurant_id, actor_user_id, action, target_membership_id, target_user_id, previous_role
  )
  VALUES (
    p_restaurant_id, v_caller_id, 'member_revoked', v_target.id, v_target.user_id, v_target.role
  );

  RETURN pg_catalog.jsonb_build_object(
    'membershipId', v_target.id,
    'restaurantId', v_target.restaurant_id,
    'userId', v_target.user_id,
    'role', v_target.role,
    'isActive', v_target.is_active,
    'updatedAt', v_target.updated_at
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 16. Explicit Ownership & Least-Privilege EXECUTE Grants
-- ----------------------------------------------------------------------------
ALTER FUNCTION public.create_restaurant_invitation(uuid, text, text) OWNER TO postgres;
ALTER FUNCTION public.revoke_restaurant_invitation(uuid, uuid) OWNER TO postgres;
ALTER FUNCTION public.replace_restaurant_invitation(uuid, uuid) OWNER TO postgres;
ALTER FUNCTION public.accept_restaurant_invitation(text) OWNER TO postgres;
ALTER FUNCTION public.get_restaurant_team(uuid) OWNER TO postgres;
ALTER FUNCTION public.list_restaurant_invitations(uuid) OWNER TO postgres;
ALTER FUNCTION public.update_restaurant_member_role(uuid, uuid, text) OWNER TO postgres;
ALTER FUNCTION public.revoke_restaurant_member(uuid, uuid) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.create_restaurant_invitation(uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revoke_restaurant_invitation(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.replace_restaurant_invitation(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.accept_restaurant_invitation(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_restaurant_team(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.list_restaurant_invitations(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_restaurant_member_role(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revoke_restaurant_member(uuid, uuid) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_restaurant_invitation(uuid, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_restaurant_invitation(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.replace_restaurant_invitation(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.accept_restaurant_invitation(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_restaurant_team(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_restaurant_invitations(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_restaurant_member_role(uuid, uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_restaurant_member(uuid, uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 17. Pre-Commit Exact-Signature Security, Privilege & RLS Assertions
--     Rolls back the entire Migration 003 transaction on any violation.
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_failures       text;
  v_foreign_secdef text;
  v_table_failures text;
BEGIN
  WITH expected_functions (signature, expect_secdef, expect_auth_exec) AS (
    VALUES
      -- Migration 003 SECURITY DEFINER RPCs (8)
      ('public.create_restaurant_invitation(uuid, text, text)',  true,  true),
      ('public.revoke_restaurant_invitation(uuid, uuid)',        true,  true),
      ('public.replace_restaurant_invitation(uuid, uuid)',       true,  true),
      ('public.accept_restaurant_invitation(text)',              true,  true),
      ('public.get_restaurant_team(uuid)',                       true,  true),
      ('public.list_restaurant_invitations(uuid)',               true,  true),
      ('public.update_restaurant_member_role(uuid, uuid, text)', true,  true),
      ('public.revoke_restaurant_member(uuid, uuid)',            true,  true),
      -- Migration 003 Internal Helpers (4)
      ('public.generate_invitation_token()',                     false, false),
      ('public.hash_invitation_token(text)',                     false, false),
      ('public.can_actor_manage_staff_role(text, text)',         false, false),
      ('public.assert_eligible_auth_account(uuid, boolean)',     false, false)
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
    RAISE EXCEPTION 'Migration 003 function security assertion failed: %', v_failures
      USING ERRCODE = 'P0001';
  END IF;

  -- Confirm zero unexpected SECURITY DEFINER functions in public schema
  WITH allowed_secdef (signature) AS (
    VALUES
      -- M001 (12 remaining after M002 dropped 15-arg onboard)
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
      -- M002 (2)
      ('public.onboard_restaurant_owner(uuid, text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric)'),
      ('public.get_onboarding_request_status(uuid)'),
      -- M003 (8)
      ('public.create_restaurant_invitation(uuid, text, text)'),
      ('public.revoke_restaurant_invitation(uuid, uuid)'),
      ('public.replace_restaurant_invitation(uuid, uuid)'),
      ('public.accept_restaurant_invitation(text)'),
      ('public.get_restaurant_team(uuid)'),
      ('public.list_restaurant_invitations(uuid)'),
      ('public.update_restaurant_member_role(uuid, uuid, text)'),
      ('public.revoke_restaurant_member(uuid, uuid)')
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

  -- Confirm restaurant_members direct table AND column INSERT/UPDATE/DELETE revoked from PUBLIC/anon/authenticated
  IF pg_catalog.has_table_privilege('authenticated', 'public.restaurant_members', 'INSERT')
     OR pg_catalog.has_table_privilege('authenticated', 'public.restaurant_members', 'UPDATE')
     OR pg_catalog.has_table_privilege('authenticated', 'public.restaurant_members', 'DELETE')
     OR NOT pg_catalog.has_table_privilege('authenticated', 'public.restaurant_members', 'SELECT')
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_attribute AS a
       WHERE a.attrelid = 'public.restaurant_members'::regclass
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
    RAISE EXCEPTION 'Direct table or column mutation privileges still exist on public.restaurant_members'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT pg_catalog.string_agg(tbl, ', ')
  INTO v_table_failures
  FROM (
    SELECT t AS tbl
    FROM unnest(ARRAY[
      'public.staff_invitation_policy_settings',
      'public.staff_invitation_inviter_quotas',
      'public.restaurant_invitations',
      'public.restaurant_staff_audit_logs'
    ]) AS t
    JOIN pg_catalog.pg_class AS c ON c.oid = pg_catalog.to_regclass(t)
    WHERE NOT c.relrowsecurity
       OR pg_catalog.has_table_privilege('authenticated', t, 'SELECT')
       OR pg_catalog.has_table_privilege('authenticated', t, 'INSERT')
       OR pg_catalog.has_table_privilege('authenticated', t, 'UPDATE')
       OR pg_catalog.has_table_privilege('authenticated', t, 'DELETE')
       OR pg_catalog.has_table_privilege('anon', t, 'SELECT')
  ) AS bad;

  IF v_table_failures IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 003 table RLS/privilege check failed for: %', v_table_failures
      USING ERRCODE = 'P0001';
  END IF;
END;
$$;
