-- ============================================================================
-- SmartServe — Migration 002: Onboarding Quotas, Idempotency & Hardened RPC
-- ============================================================================
-- Execution model:
--   ONE-TIME forward migration tracked by Supabase CLI migration history
--   (supabase_migrations.schema_migrations).
--   Explicit BEGIN/COMMIT statements are intentionally omitted so Supabase CLI
--   wraps the entire file in a single transaction cleanly.
--   If run manually via psql, execute with:
--     psql --single-transaction -v ON_ERROR_STOP=1 -f 20261210103000_onboarding_quotas_idempotency.sql
--
-- Prerequisites:
--   - Migration 001 (20261209095000_init_core_schema.sql) must already be applied.
--   - Must execute as role "postgres" with BYPASSRLS or SUPERUSER capability.
--
-- Scope:
--   1. Supported ISO-4217 currency allow-list enforced consistently on
--      public.restaurants (covering both onboarding and authorized updates) and
--      inside public.onboard_restaurant_owner().
--   2. public.onboarding_policy_settings — configurable provisional quota defaults
--      (3 lifetime successful creations per account; 2 per rolling 24h window).
--   3. public.account_onboarding_quotas — per-account serialization & lifetime
--      creation counter (prevents write skew under READ COMMITTED, REPEATABLE
--      READ, and SERIALIZABLE; independent of current memberships).
--   4. public.restaurant_creation_ledger — immutable successful creation log
--      (ON DELETE SET NULL on restaurant_id so deleting/leaving/transferring
--      a restaurant never resets creation quotas).
--   5. public.onboarding_idempotency_keys — privacy-minimized per-account
--      idempotency table storing ONLY (user_id, request_id, payload_hash,
--      restaurant_id, created_at) with zero copied PII.
--   6. Legacy 15-argument public.onboard_restaurant_owner(...) dropped to prevent
--      unrestricted bypass and PostgREST overload ambiguity.
--   7. Hardened 16-argument public.onboard_restaurant_owner(p_request_id uuid, ...)
--      enforcing input validation, per-account serialization, post-lock
--      authoritative auth.users & profile re-verification, post-lock
--      clock_timestamp() quota timing, idempotency with live membership
--      re-authorization, lifetime + rolling 24h quotas, and atomic provisioning.
--   8. Narrowly scoped read-only public.get_onboarding_request_status(uuid) RPC
--      deriving caller identity strictly from auth.uid() for safe recovery of
--      interrupted frontend submissions without exposing other accounts' data.
--   9. Historical upgrade policy: pre-Migration-002 restaurants have no
--      authoritative creator_id column, so historical records are intentionally
--      NOT backfilled or guessed; quota enforcement applies strictly to verified
--      Migration 002 creations forward.
--  10. Account deletion & retention policy: user-scoped quota/ledger/idempotency
--      rows cascade on auth.users deletion to honor account deletion requests;
--      any future post-deletion anti-abuse retention requires a separate privacy-
--      reviewed non-PII billing or salted-hash design.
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
      'Migration 002 must execute as role "postgres" (current_user is "%"). Aborting safely.',
      current_user
      USING ERRCODE = '42501';
  END IF;

  SELECT (r.rolsuper OR r.rolbypassrls)
  INTO v_can_bypass_rls
  FROM pg_catalog.pg_roles AS r
  WHERE r.rolname = 'postgres';

  IF COALESCE(v_can_bypass_rls, false) = false THEN
    RAISE EXCEPTION
      'Role "postgres" lacks BYPASSRLS/SUPERUSER capability required by Migration 002 SECURITY DEFINER functions. Aborting safely.'
      USING ERRCODE = '42501';
  END IF;

  IF to_regclass('public.restaurants') IS NULL
     OR to_regclass('public.profiles') IS NULL
     OR to_regclass('public.restaurant_members') IS NULL THEN
    RAISE EXCEPTION
      'Migration 001 core tables are missing. Apply Migration 001 before Migration 002.'
      USING ERRCODE = '42P01';
  END IF;
END;
$$;

-- ----------------------------------------------------------------------------
-- 1. Consistent Supported-Currency Constraint on public.restaurants
--    Ensures direct authorized UPDATEs and onboarding RPCs share one policy.
-- ----------------------------------------------------------------------------
ALTER TABLE public.restaurants
  ADD CONSTRAINT chk_restaurants_supported_currency
  CHECK (
    currency IN (
      'INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD',
      'AUD', 'CAD', 'SAR', 'MYR', 'THB', 'JPY'
    )
  );

-- ----------------------------------------------------------------------------
-- 2. Configurable Provisional Onboarding Policy Table
--    Single-row admin configuration table (zero PUBLIC/anon/authenticated access).
-- ----------------------------------------------------------------------------
CREATE TABLE public.onboarding_policy_settings (
  id                      boolean PRIMARY KEY DEFAULT true CHECK (id = true),
  max_lifetime_creations  integer NOT NULL DEFAULT 3 CHECK (max_lifetime_creations >= 1),
  max_rolling_creations   integer NOT NULL DEFAULT 2 CHECK (max_rolling_creations >= 1),
  rolling_window_seconds  integer NOT NULL DEFAULT 86400 CHECK (rolling_window_seconds >= 60),
  updated_at              timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.onboarding_policy_settings (
  id, max_lifetime_creations, max_rolling_creations, rolling_window_seconds
)
VALUES (true, 3, 2, 86400);

CREATE TRIGGER trg_01_onboarding_policy_settings_updated_at
  BEFORE UPDATE ON public.onboarding_policy_settings
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 3. Account-Scoped Serialization Anchor & Lifetime Creation Quota Counter
--    Locking and incrementing this single row per account inside every
--    successful onboarding transaction prevents quota write skew across
--    READ COMMITTED, REPEATABLE READ, and SERIALIZABLE isolation levels.
-- ----------------------------------------------------------------------------
CREATE TABLE public.account_onboarding_quotas (
  user_id                   uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  lifetime_creations_count  integer NOT NULL DEFAULT 0 CHECK (lifetime_creations_count >= 0),
  last_created_at           timestamptz DEFAULT NULL,
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_01_account_onboarding_quotas_updated_at
  BEFORE UPDATE ON public.account_onboarding_quotas
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 4. Immutable Successful Restaurant Creation Ledger
--    Records each successful restaurant creation independently of active
--    memberships. Deleting a restaurant sets restaurant_id = NULL without
--    deleting the ledger entry or decrementing creation counts.
-- ----------------------------------------------------------------------------
CREATE TABLE public.restaurant_creation_ledger (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  restaurant_id  uuid REFERENCES public.restaurants(id) ON DELETE SET NULL,
  request_id     uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_restaurant_creation_ledger_user_request UNIQUE (user_id, request_id)
);

CREATE INDEX idx_restaurant_creation_ledger_user_created_at
  ON public.restaurant_creation_ledger (user_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- 5. Privacy-Minimized Onboarding Idempotency Keys
--    Stores ONLY (user_id, request_id, payload_hash, restaurant_id, created_at).
--    No personal data or restaurant payload snapshots are duplicated here.
-- ----------------------------------------------------------------------------
CREATE TABLE public.onboarding_idempotency_keys (
  user_id        uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  request_id     uuid NOT NULL,
  payload_hash   text NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  restaurant_id  uuid REFERENCES public.restaurants(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, request_id)
);

-- ----------------------------------------------------------------------------
-- 6. Least-Privilege Grants & RLS on All New Internal Tables
--    Ordinary authenticated and anonymous callers have ZERO direct table or
--    column privileges and ZERO RLS policies (fail-closed default deny).
-- ----------------------------------------------------------------------------
REVOKE ALL ON TABLE
  public.onboarding_policy_settings,
  public.account_onboarding_quotas,
  public.restaurant_creation_ledger,
  public.onboarding_idempotency_keys
FROM PUBLIC, anon, authenticated;

ALTER TABLE public.onboarding_policy_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_onboarding_quotas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.restaurant_creation_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.onboarding_idempotency_keys ENABLE ROW LEVEL SECURITY;

-- ----------------------------------------------------------------------------
-- 7. Canonical Onboarding Payload Hash Helper (Internal Only)
--    Normalizes every onboarding input deterministically and hashes the
--    canonical JSONB representation using PostgreSQL built-in sha256().
--    Revoked from PUBLIC, anon, and authenticated.
-- ----------------------------------------------------------------------------
CREATE FUNCTION public.compute_onboarding_payload_hash(
  p_full_name            text,
  p_restaurant_name      text,
  p_slug                 text,
  p_phone                text,
  p_description          text,
  p_contact_email        text,
  p_contact_phone        text,
  p_address_line1        text,
  p_address_city         text,
  p_address_state        text,
  p_address_postal_code  text,
  p_address_country      text,
  p_currency             text,
  p_timezone             text,
  p_tax_rate_percent     numeric
)
RETURNS text
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.encode(
    pg_catalog.sha256(
      pg_catalog.convert_to(
        pg_catalog.jsonb_build_object(
          'address_city',        NULLIF(pg_catalog.btrim(COALESCE(p_address_city, '')), ''),
          'address_country',     NULLIF(pg_catalog.btrim(COALESCE(p_address_country, '')), ''),
          'address_line1',       NULLIF(pg_catalog.btrim(COALESCE(p_address_line1, '')), ''),
          'address_postal_code', NULLIF(pg_catalog.btrim(COALESCE(p_address_postal_code, '')), ''),
          'address_state',       NULLIF(pg_catalog.btrim(COALESCE(p_address_state, '')), ''),
          'contact_email',       NULLIF(pg_catalog.lower(pg_catalog.btrim(COALESCE(p_contact_email, ''))), ''),
          'contact_phone',       NULLIF(pg_catalog.btrim(COALESCE(p_contact_phone, '')), ''),
          'currency',            pg_catalog.upper(pg_catalog.btrim(COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_currency, '')), ''), 'INR'))),
          'description',         NULLIF(pg_catalog.btrim(COALESCE(p_description, '')), ''),
          'full_name',           pg_catalog.btrim(COALESCE(p_full_name, '')),
          'phone',               NULLIF(pg_catalog.btrim(COALESCE(p_phone, '')), ''),
          'restaurant_name',     pg_catalog.btrim(COALESCE(p_restaurant_name, '')),
          'slug',                pg_catalog.regexp_replace(
                                   pg_catalog.regexp_replace(
                                     pg_catalog.lower(pg_catalog.btrim(COALESCE(p_slug, ''))),
                                     '\s+', '-', 'g'
                                   ),
                                   '-+', '-', 'g'
                                 ),
          'tax_rate_percent',    pg_catalog.to_char(
                                   pg_catalog.round(COALESCE(p_tax_rate_percent, 0)::numeric, 2),
                                   'FM990.00'
                                 ),
          'timezone',            pg_catalog.btrim(COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_timezone, '')), ''), 'Asia/Kolkata'))
        )::text,
        'UTF8'
      )
    ),
    'hex'
  );
$$;

ALTER FUNCTION public.compute_onboarding_payload_hash(
  text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric
) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.compute_onboarding_payload_hash(
  text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric
) FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 8. Drop Legacy 15-Argument Onboarding RPC (Prevent Bypass & Overload Ambiguity)
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.onboard_restaurant_owner(
  text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric
);

-- ----------------------------------------------------------------------------
-- 9. Hardened Atomic Onboarding RPC (16 Arguments — Single Authoritative Entry)
--    Lock acquisition order (deadlock-free with Migration 001 triggers):
--      1. Per-account advisory xact lock (serializes first-time quota row init)
--      2. public.account_onboarding_quotas row lock (FOR UPDATE; enforces
--         write-skew protection under READ COMMITTED, REPEATABLE READ, SERIALIZABLE)
--      3. Post-lock authoritative auth.users eligibility re-check +
--         clock_timestamp() capture (never backdated by lock wait)
--      4. public.profiles row lock (FOR UPDATE) or first-time insert
--      5. Idempotency replay check (locks existing restaurant & membership
--         FOR SHARE in top-down order) BEFORE quota enforcement so lost HTTP
--         responses recover cleanly even at the quota cap
--      6. public.restaurants insert -> public.restaurant_members insert ->
--         ledger & idempotency insert -> account_onboarding_quotas increment
-- ----------------------------------------------------------------------------
CREATE FUNCTION public.onboard_restaurant_owner(
  p_request_id           uuid,
  p_full_name            text,
  p_restaurant_name      text,
  p_slug                 text,
  p_phone                text    DEFAULT NULL,
  p_description          text    DEFAULT NULL,
  p_contact_email        text    DEFAULT NULL,
  p_contact_phone        text    DEFAULT NULL,
  p_address_line1        text    DEFAULT NULL,
  p_address_city         text    DEFAULT NULL,
  p_address_state        text    DEFAULT NULL,
  p_address_postal_code  text    DEFAULT NULL,
  p_address_country      text    DEFAULT NULL,
  p_currency             text    DEFAULT 'INR',
  p_timezone             text    DEFAULT 'Asia/Kolkata',
  p_tax_rate_percent     numeric DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id               uuid := auth.uid();
  v_auth_email            text;
  v_email_confirmed       timestamptz;
  v_deleted_at            timestamptz;
  v_banned_until          timestamptz;
  v_policy                public.onboarding_policy_settings;
  v_quota                 public.account_onboarding_quotas;
  v_existing_idem         public.onboarding_idempotency_keys;
  v_profile               public.profiles;
  v_restaurant            public.restaurants;
  v_membership            public.restaurant_members;
  v_clean_full_name       text;
  v_clean_phone           text;
  v_clean_rest_name       text;
  v_clean_slug            text;
  v_clean_description     text;
  v_clean_contact_email   text;
  v_clean_contact_phone   text;
  v_clean_address_line1   text;
  v_clean_address_city    text;
  v_clean_address_state   text;
  v_clean_address_postal  text;
  v_clean_address_country text;
  v_clean_currency        text;
  v_clean_timezone        text;
  v_clean_tax_rate        numeric(5,2);
  v_payload_hash          text;
  v_rolling_count         integer;
  v_oldest_in_window      timestamptz;
  v_retry_after_seconds   integer;
  v_now                   timestamptz;
  v_tz_valid              boolean;
BEGIN
  -- 1. Fast pre-lock caller & request identifier guard
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required for restaurant onboarding'
      USING ERRCODE = '42501',
            HINT = 'AUTHENTICATION_REQUIRED';
  END IF;

  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'A valid UUID request_id is required for restaurant onboarding'
      USING ERRCODE = '22023',
            HINT = 'INVALID_REQUEST_ID';
  END IF;

  -- 2. Canonical input normalization & strict database-boundary validation
  v_clean_full_name       := pg_catalog.btrim(COALESCE(p_full_name, ''));
  v_clean_phone           := NULLIF(pg_catalog.btrim(COALESCE(p_phone, '')), '');
  v_clean_rest_name       := pg_catalog.btrim(COALESCE(p_restaurant_name, ''));
  v_clean_slug            := pg_catalog.regexp_replace(
                               pg_catalog.regexp_replace(
                                 pg_catalog.lower(pg_catalog.btrim(COALESCE(p_slug, ''))),
                                 '\s+', '-', 'g'
                               ),
                               '-+', '-', 'g'
                             );
  v_clean_description     := NULLIF(pg_catalog.btrim(COALESCE(p_description, '')), '');
  v_clean_contact_email   := NULLIF(pg_catalog.lower(pg_catalog.btrim(COALESCE(p_contact_email, ''))), '');
  v_clean_contact_phone   := NULLIF(pg_catalog.btrim(COALESCE(p_contact_phone, '')), '');
  v_clean_address_line1   := NULLIF(pg_catalog.btrim(COALESCE(p_address_line1, '')), '');
  v_clean_address_city    := NULLIF(pg_catalog.btrim(COALESCE(p_address_city, '')), '');
  v_clean_address_state   := NULLIF(pg_catalog.btrim(COALESCE(p_address_state, '')), '');
  v_clean_address_postal  := NULLIF(pg_catalog.btrim(COALESCE(p_address_postal_code, '')), '');
  v_clean_address_country := NULLIF(pg_catalog.btrim(COALESCE(p_address_country, '')), '');
  v_clean_currency        := pg_catalog.upper(
                               pg_catalog.btrim(
                                 COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_currency, '')), ''), 'INR')
                               )
                             );
  v_clean_timezone        := pg_catalog.btrim(
                               COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_timezone, '')), ''), 'Asia/Kolkata')
                             );

  IF pg_catalog.char_length(v_clean_full_name) < 2 OR pg_catalog.char_length(v_clean_full_name) > 120 THEN
    RAISE EXCEPTION 'Owner full name must be between 2 and 120 characters'
      USING ERRCODE = '22023',
            HINT = 'INVALID_INPUT';
  END IF;

  IF v_clean_phone IS NOT NULL AND (
    pg_catalog.char_length(v_clean_phone) > 30
    OR v_clean_phone !~ '^[+0-9()\-\s.]{5,30}$'
  ) THEN
    RAISE EXCEPTION 'Owner phone number format is invalid'
      USING ERRCODE = '22023',
            HINT = 'INVALID_INPUT';
  END IF;

  IF pg_catalog.char_length(v_clean_rest_name) < 2 OR pg_catalog.char_length(v_clean_rest_name) > 120 THEN
    RAISE EXCEPTION 'Restaurant name must be between 2 and 120 characters'
      USING ERRCODE = '22023',
            HINT = 'INVALID_INPUT';
  END IF;

  IF pg_catalog.char_length(v_clean_slug) < 3
     OR pg_catalog.char_length(v_clean_slug) > 63
     OR v_clean_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' THEN
    RAISE EXCEPTION 'Restaurant URL slug must be 3 to 63 lowercase alphanumeric characters separated by single hyphens'
      USING ERRCODE = '22023',
            HINT = 'INVALID_INPUT';
  END IF;

  IF v_clean_description IS NOT NULL AND pg_catalog.char_length(v_clean_description) > 500 THEN
    RAISE EXCEPTION 'Restaurant description cannot exceed 500 characters'
      USING ERRCODE = '22023',
            HINT = 'INVALID_INPUT';
  END IF;

  IF v_clean_contact_email IS NOT NULL AND (
    pg_catalog.char_length(v_clean_contact_email) > 254
    OR v_clean_contact_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'
  ) THEN
    RAISE EXCEPTION 'Business contact email format is invalid'
      USING ERRCODE = '22023',
            HINT = 'INVALID_INPUT';
  END IF;

  IF v_clean_contact_phone IS NOT NULL AND (
    pg_catalog.char_length(v_clean_contact_phone) > 30
    OR v_clean_contact_phone !~ '^[+0-9()\-\s.]{5,30}$'
  ) THEN
    RAISE EXCEPTION 'Business contact phone number format is invalid'
      USING ERRCODE = '22023',
            HINT = 'INVALID_INPUT';
  END IF;

  IF v_clean_address_line1 IS NOT NULL AND pg_catalog.char_length(v_clean_address_line1) > 200 THEN
    RAISE EXCEPTION 'Street address cannot exceed 200 characters'
      USING ERRCODE = '22023',
            HINT = 'INVALID_INPUT';
  END IF;

  IF v_clean_address_city IS NOT NULL AND pg_catalog.char_length(v_clean_address_city) > 100 THEN
    RAISE EXCEPTION 'City cannot exceed 100 characters'
      USING ERRCODE = '22023',
            HINT = 'INVALID_INPUT';
  END IF;

  IF v_clean_address_state IS NOT NULL AND pg_catalog.char_length(v_clean_address_state) > 100 THEN
    RAISE EXCEPTION 'State or region cannot exceed 100 characters'
      USING ERRCODE = '22023',
            HINT = 'INVALID_INPUT';
  END IF;

  IF v_clean_address_postal IS NOT NULL AND pg_catalog.char_length(v_clean_address_postal) > 24 THEN
    RAISE EXCEPTION 'Postal code cannot exceed 24 characters'
      USING ERRCODE = '22023',
            HINT = 'INVALID_INPUT';
  END IF;

  IF v_clean_address_country IS NOT NULL AND pg_catalog.char_length(v_clean_address_country) > 100 THEN
    RAISE EXCEPTION 'Country cannot exceed 100 characters'
      USING ERRCODE = '22023',
            HINT = 'INVALID_INPUT';
  END IF;

  IF v_clean_currency NOT IN (
    'INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD',
    'AUD', 'CAD', 'SAR', 'MYR', 'THB', 'JPY'
  ) THEN
    RAISE EXCEPTION 'Currency "%" is not in SmartServe supported ISO 4217 currencies', v_clean_currency
      USING ERRCODE = '22023',
            HINT = 'INVALID_INPUT';
  END IF;

  IF pg_catalog.char_length(v_clean_timezone) > 64 THEN
    RAISE EXCEPTION 'Timezone identifier is invalid'
      USING ERRCODE = '22023',
            HINT = 'INVALID_INPUT';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_timezone_names AS tz
    WHERE tz.name = v_clean_timezone
  )
  INTO v_tz_valid;

  IF NOT v_tz_valid THEN
    RAISE EXCEPTION 'Timezone must be a valid IANA timezone identifier'
      USING ERRCODE = '22023',
            HINT = 'INVALID_INPUT';
  END IF;

  IF COALESCE(p_tax_rate_percent, 0) = 'NaN'::numeric
     OR COALESCE(p_tax_rate_percent, 0) < 0
     OR COALESCE(p_tax_rate_percent, 0) > 100 THEN
    RAISE EXCEPTION 'Tax rate must be between 0 and 100 percent'
      USING ERRCODE = '22023',
            HINT = 'INVALID_INPUT';
  END IF;

  v_clean_tax_rate := pg_catalog.round(COALESCE(p_tax_rate_percent, 0)::numeric, 2);

  v_payload_hash := public.compute_onboarding_payload_hash(
    v_clean_full_name,
    v_clean_rest_name,
    v_clean_slug,
    v_clean_phone,
    v_clean_description,
    v_clean_contact_email,
    v_clean_contact_phone,
    v_clean_address_line1,
    v_clean_address_city,
    v_clean_address_state,
    v_clean_address_postal,
    v_clean_address_country,
    v_clean_currency,
    v_clean_timezone,
    v_clean_tax_rate
  );

  -- 3. Account-scoped transactional serialization (READ COMMITTED / REPEATABLE READ / SERIALIZABLE)
  --    Acquiring serialization BEFORE authoritative auth.users + quota timestamp evaluation
  --    prevents stale pre-lock eligibility and lock-wait backdated rolling timestamps.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('smartserve:onboard_user:' || v_user_id::text, 0)
  );

  -- Capture post-lock execution wall clock (never backdated by lock waits)
  v_now := pg_catalog.clock_timestamp();

  -- 4. Authoritative post-lock auth.users eligibility check
  SELECT u.email, u.email_confirmed_at, u.deleted_at, u.banned_until
  INTO v_auth_email, v_email_confirmed, v_deleted_at, v_banned_until
  FROM auth.users AS u
  WHERE u.id = v_user_id;

  IF NOT FOUND OR v_deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Authenticated user record not found'
      USING ERRCODE = '42501',
            HINT = 'ACCOUNT_NOT_FOUND';
  END IF;

  IF v_banned_until IS NOT NULL AND v_banned_until > v_now THEN
    RAISE EXCEPTION 'Suspended accounts cannot onboard a restaurant'
      USING ERRCODE = '42501',
            HINT = 'ACCOUNT_SUSPENDED';
  END IF;

  IF v_auth_email IS NULL OR pg_catalog.btrim(v_auth_email) = '' THEN
    RAISE EXCEPTION 'Account must have a valid email address'
      USING ERRCODE = '22023',
            HINT = 'INVALID_INPUT';
  END IF;

  IF v_email_confirmed IS NULL THEN
    RAISE EXCEPTION 'Please confirm your email address before creating a restaurant'
      USING ERRCODE = '42501',
            HINT = 'UNCONFIRMED_EMAIL';
  END IF;

  -- 5. Load configurable quota policy defaults & lock per-account quota anchor
  SELECT *
  INTO v_policy
  FROM public.onboarding_policy_settings
  WHERE id = true;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Onboarding quota policy is not configured'
      USING ERRCODE = 'P0001',
            HINT = 'ONBOARDING_POLICY_MISSING';
  END IF;

  INSERT INTO public.account_onboarding_quotas (user_id)
  VALUES (v_user_id)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT *
  INTO v_quota
  FROM public.account_onboarding_quotas
  WHERE user_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    -- Under REPEATABLE READ / SERIALIZABLE, a concurrent first-time transaction
    -- initialized and committed the quota row after our snapshot began.
    RAISE EXCEPTION 'Concurrent onboarding initialization detected; please retry'
      USING ERRCODE = '40001',
            HINT = 'CONCURRENT_MODIFICATION';
  END IF;

  -- Refresh wall clock after row-lock wait so ledger timestamps & rolling checks stay accurate
  v_now := pg_catalog.clock_timestamp();

  -- 6. Lock existing profile (if present) and verify active status BEFORE replay or creation
  SELECT *
  INTO v_profile
  FROM public.profiles
  WHERE id = v_user_id
  FOR UPDATE;

  IF FOUND AND v_profile.is_active = false THEN
    RAISE EXCEPTION 'Deactivated user profiles cannot onboard a restaurant'
      USING ERRCODE = '42501',
            HINT = 'PROFILE_DEACTIVATED';
  END IF;

  -- 7. Idempotency check BEFORE quota enforcement so lost HTTP responses for
  --    already-committed requests recover safely even at the quota limit.
  --    Locks target restaurant & membership FOR SHARE in top-down order so
  --    concurrent restaurant deletion or membership revocation cannot race.
  SELECT *
  INTO v_existing_idem
  FROM public.onboarding_idempotency_keys AS ik
  WHERE ik.user_id = v_user_id
    AND ik.request_id = p_request_id;

  IF FOUND THEN
    IF v_existing_idem.payload_hash <> v_payload_hash THEN
      RAISE EXCEPTION 'This onboarding request identifier was already used with different details'
        USING ERRCODE = 'P0001',
              HINT = 'IDEMPOTENCY_KEY_CONFLICT';
    END IF;

    IF v_existing_idem.restaurant_id IS NULL THEN
      RAISE EXCEPTION 'The restaurant created by this onboarding request no longer exists'
        USING ERRCODE = 'P0001',
              HINT = 'ONBOARDING_RESTAURANT_DELETED';
    END IF;

    SELECT *
    INTO v_restaurant
    FROM public.restaurants AS r
    WHERE r.id = v_existing_idem.restaurant_id
    FOR SHARE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'The restaurant created by this onboarding request no longer exists'
        USING ERRCODE = 'P0001',
              HINT = 'ONBOARDING_RESTAURANT_DELETED';
    END IF;

    SELECT *
    INTO v_membership
    FROM public.restaurant_members AS rm
    WHERE rm.restaurant_id = v_existing_idem.restaurant_id
      AND rm.user_id = v_user_id
      AND rm.is_active = true
    FOR SHARE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'You no longer have active membership access to the restaurant from this request'
        USING ERRCODE = '42501',
              HINT = 'ONBOARDING_REPLAY_UNAUTHORIZED';
    END IF;

    SELECT COUNT(*)::integer
    INTO v_rolling_count
    FROM public.restaurant_creation_ledger AS rcl
    WHERE rcl.user_id = v_user_id
      AND rcl.created_at > (v_now - pg_catalog.make_interval(secs => v_policy.rolling_window_seconds));

    RETURN pg_catalog.jsonb_build_object(
      'restaurant', pg_catalog.to_jsonb(v_restaurant),
      'profile', pg_catalog.to_jsonb(v_profile) || pg_catalog.jsonb_build_object('email', pg_catalog.lower(pg_catalog.btrim(v_auth_email))),
      'membership', pg_catalog.to_jsonb(v_membership),
      'idempotentReplay', true,
      'requestId', p_request_id,
      'quota', pg_catalog.jsonb_build_object(
        'lifetimeUsed', v_quota.lifetime_creations_count,
        'lifetimeLimit', v_policy.max_lifetime_creations,
        'rollingUsed', v_rolling_count,
        'rollingLimit', v_policy.max_rolling_creations,
        'windowSeconds', v_policy.rolling_window_seconds
      )
    );
  END IF;

  -- 8. Database-layer quota enforcement (independent of current memberships)
  IF v_quota.lifetime_creations_count >= v_policy.max_lifetime_creations THEN
    RAISE EXCEPTION 'Account has reached the maximum limit of % restaurant creations',
      v_policy.max_lifetime_creations
      USING ERRCODE = 'P0001',
            HINT = 'LIFETIME_CREATION_QUOTA_EXCEEDED',
            DETAIL = pg_catalog.format(
              'lifetime_used=%s;lifetime_limit=%s',
              v_quota.lifetime_creations_count,
              v_policy.max_lifetime_creations
            );
  END IF;

  SELECT COUNT(*)::integer, MIN(rcl.created_at)
  INTO v_rolling_count, v_oldest_in_window
  FROM public.restaurant_creation_ledger AS rcl
  WHERE rcl.user_id = v_user_id
    AND rcl.created_at > (v_now - pg_catalog.make_interval(secs => v_policy.rolling_window_seconds));

  IF v_rolling_count >= v_policy.max_rolling_creations THEN
    v_retry_after_seconds := GREATEST(
      1,
      CEIL(
        EXTRACT(
          EPOCH FROM (
            (v_oldest_in_window + pg_catalog.make_interval(secs => v_policy.rolling_window_seconds))
            - v_now
          )
        )
      )::integer
    );

    RAISE EXCEPTION 'Account has reached the rolling limit of % restaurant creations per % seconds',
      v_policy.max_rolling_creations,
      v_policy.rolling_window_seconds
      USING ERRCODE = 'P0001',
            HINT = 'ROLLING_CREATION_QUOTA_EXCEEDED',
            DETAIL = pg_catalog.format(
              'retry_after_seconds=%s;rolling_used=%s;rolling_limit=%s',
              v_retry_after_seconds,
              v_rolling_count,
              v_policy.max_rolling_creations
            );
  END IF;

  -- 9. Atomic profile upsert (first-time onboarding creates profile without pre-existing row)
  IF v_profile.id IS NOT NULL THEN
    UPDATE public.profiles
    SET
      full_name = COALESCE(NULLIF(v_clean_full_name, ''), full_name),
      phone     = COALESCE(v_clean_phone, phone)
    WHERE id = v_user_id
    RETURNING * INTO v_profile;
  ELSE
    INSERT INTO public.profiles (id, full_name, phone)
    VALUES (
      v_user_id,
      v_clean_full_name,
      v_clean_phone
    )
    RETURNING * INTO v_profile;
  END IF;

  -- 10. Atomic restaurant creation (explicitly surfaces DUPLICATE_SLUG hint on uq_restaurants_slug)
  BEGIN
    INSERT INTO public.restaurants (
      name, slug, description, contact_email, contact_phone,
      address_line1, address_city, address_state, address_postal_code, address_country,
      currency, timezone, tax_rate_percent
    )
    VALUES (
      v_clean_rest_name,
      v_clean_slug,
      v_clean_description,
      v_clean_contact_email,
      v_clean_contact_phone,
      v_clean_address_line1,
      v_clean_address_city,
      v_clean_address_state,
      v_clean_address_postal,
      v_clean_address_country,
      v_clean_currency,
      v_clean_timezone,
      v_clean_tax_rate
    )
    RETURNING * INTO v_restaurant;
  EXCEPTION
    WHEN unique_violation THEN
      RAISE EXCEPTION 'A restaurant with URL slug "%" already exists', v_clean_slug
        USING ERRCODE = '23505',
              HINT = 'DUPLICATE_SLUG',
              CONSTRAINT = 'uq_restaurants_slug';
  END;

  -- 11. Atomic owner membership assignment (hardcoded owner role; never client-supplied)
  INSERT INTO public.restaurant_members (restaurant_id, user_id, role, is_active)
  VALUES (v_restaurant.id, v_user_id, 'owner', true)
  RETURNING * INTO v_membership;

  -- 12. Atomic creation ledger, idempotency key & lifetime counter increment
  INSERT INTO public.restaurant_creation_ledger (user_id, restaurant_id, request_id, created_at)
  VALUES (v_user_id, v_restaurant.id, p_request_id, v_now);

  INSERT INTO public.onboarding_idempotency_keys (
    user_id, request_id, payload_hash, restaurant_id, created_at
  )
  VALUES (v_user_id, p_request_id, v_payload_hash, v_restaurant.id, v_now);

  UPDATE public.account_onboarding_quotas
  SET
    lifetime_creations_count = lifetime_creations_count + 1,
    last_created_at = v_now
  WHERE user_id = v_user_id
  RETURNING * INTO v_quota;

  RETURN pg_catalog.jsonb_build_object(
    'restaurant', pg_catalog.to_jsonb(v_restaurant),
    'profile', pg_catalog.to_jsonb(v_profile) || pg_catalog.jsonb_build_object('email', pg_catalog.lower(pg_catalog.btrim(v_auth_email))),
    'membership', pg_catalog.to_jsonb(v_membership),
    'idempotentReplay', false,
    'requestId', p_request_id,
    'quota', pg_catalog.jsonb_build_object(
      'lifetimeUsed', v_quota.lifetime_creations_count,
      'lifetimeLimit', v_policy.max_lifetime_creations,
      'rollingUsed', v_rolling_count + 1,
      'rollingLimit', v_policy.max_rolling_creations,
      'windowSeconds', v_policy.rolling_window_seconds
    )
  );
END;
$$;

ALTER FUNCTION public.onboard_restaurant_owner(
  uuid, text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric
) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.onboard_restaurant_owner(
  uuid, text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.onboard_restaurant_owner(
  uuid, text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric
) TO authenticated;

-- ----------------------------------------------------------------------------
-- 10. Narrowly Scoped Read-Only Onboarding Request Status Lookup RPC
--     Allows an authenticated caller to check whether a prior onboarding
--     request_id committed for THEIR OWN account (derived strictly via auth.uid()).
--     - Enforces account & profile eligibility and current active membership.
--     - Never discloses another account's requests or unauthorized restaurant data.
--     - Returns status = 'not_found' when no committed record exists (note:
--       callers must not assume 'not_found' proves no concurrent transaction
--       is still in flight).
-- ----------------------------------------------------------------------------
CREATE FUNCTION public.get_onboarding_request_status(p_request_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id          uuid := auth.uid();
  v_email_confirmed  timestamptz;
  v_deleted_at       timestamptz;
  v_banned_until     timestamptz;
  v_profile_active   boolean;
  v_idem             public.onboarding_idempotency_keys;
  v_restaurant       public.restaurants;
  v_membership       public.restaurant_members;
  v_now              timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required to inspect onboarding request status'
      USING ERRCODE = '42501',
            HINT = 'AUTHENTICATION_REQUIRED';
  END IF;

  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'A valid UUID request_id is required'
      USING ERRCODE = '22023',
            HINT = 'INVALID_REQUEST_ID';
  END IF;

  SELECT u.email_confirmed_at, u.deleted_at, u.banned_until
  INTO v_email_confirmed, v_deleted_at, v_banned_until
  FROM auth.users AS u
  WHERE u.id = v_user_id;

  IF NOT FOUND OR v_deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Authenticated user record not found'
      USING ERRCODE = '42501',
            HINT = 'ACCOUNT_NOT_FOUND';
  END IF;

  IF v_banned_until IS NOT NULL AND v_banned_until > v_now THEN
    RAISE EXCEPTION 'Suspended accounts cannot access onboarding status'
      USING ERRCODE = '42501',
            HINT = 'ACCOUNT_SUSPENDED';
  END IF;

  IF v_email_confirmed IS NULL THEN
    RAISE EXCEPTION 'Please confirm your email address before checking onboarding status'
      USING ERRCODE = '42501',
            HINT = 'UNCONFIRMED_EMAIL';
  END IF;

  SELECT p.is_active
  INTO v_profile_active
  FROM public.profiles AS p
  WHERE p.id = v_user_id;

  IF FOUND AND v_profile_active = false THEN
    RAISE EXCEPTION 'Deactivated user profiles cannot access onboarding status'
      USING ERRCODE = '42501',
            HINT = 'PROFILE_DEACTIVATED';
  END IF;

  SELECT *
  INTO v_idem
  FROM public.onboarding_idempotency_keys AS ik
  WHERE ik.user_id = v_user_id
    AND ik.request_id = p_request_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', 'not_found',
      'requestId', p_request_id
    );
  END IF;

  IF v_idem.restaurant_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', 'deleted',
      'requestId', p_request_id
    );
  END IF;

  SELECT *
  INTO v_restaurant
  FROM public.restaurants AS r
  WHERE r.id = v_idem.restaurant_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', 'deleted',
      'requestId', p_request_id
    );
  END IF;

  SELECT *
  INTO v_membership
  FROM public.restaurant_members AS rm
  WHERE rm.restaurant_id = v_idem.restaurant_id
    AND rm.user_id = v_user_id
    AND rm.is_active = true;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', 'unauthorized',
      'requestId', p_request_id
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'status', 'committed',
    'requestId', p_request_id,
    'restaurant', pg_catalog.jsonb_build_object(
      'id', v_restaurant.id,
      'name', v_restaurant.name,
      'slug', v_restaurant.slug,
      'isActive', v_restaurant.is_active,
      'createdAt', v_restaurant.created_at
    ),
    'membership', pg_catalog.jsonb_build_object(
      'id', v_membership.id,
      'restaurantId', v_membership.restaurant_id,
      'role', v_membership.role,
      'isActive', v_membership.is_active
    )
  );
END;
$$;

ALTER FUNCTION public.get_onboarding_request_status(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_onboarding_request_status(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_onboarding_request_status(uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 11. Pre-Commit Exact-Signature Ownership, Privilege & No-Legacy-Bypass Guard
--     Fails and rolls back the entire Migration 002 transaction on any drift.
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_legacy_oid    oid;
  v_overload_cnt  integer;
  v_bad_funcs     text;
  v_bad_tables    text;
BEGIN
  -- 11a. Legacy 15-arg onboarding RPC MUST NOT exist
  v_legacy_oid := to_regprocedure(
    'public.onboard_restaurant_owner(text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric)'
  );
  IF v_legacy_oid IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 002 verification failed: legacy 15-arg onboard_restaurant_owner still exists'
      USING ERRCODE = '42501';
  END IF;

  -- 11b. Exactly ONE overload of onboard_restaurant_owner must exist
  SELECT COUNT(*)::integer
  INTO v_overload_cnt
  FROM pg_catalog.pg_proc AS p
  JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'onboard_restaurant_owner';

  IF v_overload_cnt <> 1 THEN
    RAISE EXCEPTION 'Migration 002 verification failed: expected 1 overload of onboard_restaurant_owner, found %',
      v_overload_cnt
      USING ERRCODE = '42501';
  END IF;

  -- 11c. Verify all 17 expected public functions by exact signature
  WITH expected_funcs(signature, expect_secdef, expect_auth_exec) AS (
    VALUES
      ('public.is_restaurant_member(uuid)', true, true),
      ('public.has_restaurant_role(uuid, text[])', true, true),
      ('public.is_restaurant_admin(uuid)', true, true),
      ('public.is_restaurant_owner(uuid)', true, true),
      ('public.shares_restaurant_with(uuid)', true, true),
      ('public.is_admin_of_member(uuid)', true, true),
      ('public.get_restaurant_coworkers(uuid)', true, true),
      ('public.onboard_restaurant_owner(uuid, text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric)', true, true),
      ('public.get_onboarding_request_status(uuid)', true, true),
      ('public.leave_restaurant(uuid)', true, true),
      ('public.validate_target_profile_active()', true, false),
      ('public.guard_last_active_owner_on_member()', true, false),
      ('public.guard_profile_no_active_memberships()', true, false),
      ('public.guard_restaurant_reactivation()', true, false),
      ('public.set_updated_at()', false, false),
      ('public.enforce_restaurant_member_hierarchy()', false, false),
      ('public.compute_onboarding_payload_hash(text, text, text, text, text, text, text, text, text, text, text, text, text, text, numeric)', false, false)
  ),
  resolved AS (
    SELECT
      e.signature,
      e.expect_secdef,
      e.expect_auth_exec,
      to_regprocedure(e.signature) AS func_oid
    FROM expected_funcs AS e
  ),
  evaluated AS (
    SELECT
      r.signature,
      r.func_oid IS NULL AS is_missing,
      CASE WHEN r.func_oid IS NOT NULL THEN pg_catalog.pg_get_userbyid(p.proowner) END AS owner_name,
      CASE WHEN r.func_oid IS NOT NULL THEN p.prosecdef END AS actual_secdef,
      CASE
        WHEN r.func_oid IS NOT NULL THEN EXISTS (
          SELECT 1
          FROM pg_catalog.unnest(COALESCE(p.proconfig, ARRAY[]::text[])) AS cfg
          WHERE cfg IN ('search_path=', 'search_path=""')
        )
      END AS has_empty_search_path,
      CASE
        WHEN r.func_oid IS NOT NULL THEN EXISTS (
          SELECT 1
          FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) AS acl
          WHERE acl.grantee = 0
            AND acl.privilege_type = 'EXECUTE'
        )
      END AS public_exec,
      CASE WHEN r.func_oid IS NOT NULL THEN pg_catalog.has_function_privilege('anon', r.func_oid, 'EXECUTE') END AS anon_exec,
      CASE WHEN r.func_oid IS NOT NULL THEN pg_catalog.has_function_privilege('authenticated', r.func_oid, 'EXECUTE') END AS auth_exec,
      r.expect_secdef,
      r.expect_auth_exec
    FROM resolved AS r
    LEFT JOIN pg_catalog.pg_proc AS p ON p.oid = r.func_oid
  )
  SELECT pg_catalog.string_agg(
    ev.signature || ' [' ||
    CASE
      WHEN ev.is_missing THEN 'MISSING'
      ELSE pg_catalog.concat_ws(', ',
        CASE WHEN ev.owner_name <> 'postgres' THEN 'owner=' || ev.owner_name END,
        CASE WHEN ev.actual_secdef IS DISTINCT FROM ev.expect_secdef THEN 'prosecdef=' || ev.actual_secdef::text END,
        CASE WHEN ev.has_empty_search_path IS DISTINCT FROM true THEN 'search_path!=empty' END,
        CASE WHEN ev.public_exec THEN 'PUBLIC=EXECUTE' END,
        CASE WHEN ev.anon_exec THEN 'anon=EXECUTE' END,
        CASE WHEN ev.auth_exec IS DISTINCT FROM ev.expect_auth_exec THEN 'authenticated=' || ev.auth_exec::text END
      )
    END || ']',
    '; '
  )
  INTO v_bad_funcs
  FROM evaluated AS ev
  WHERE ev.is_missing
     OR ev.owner_name <> 'postgres'
     OR ev.actual_secdef IS DISTINCT FROM ev.expect_secdef
     OR ev.has_empty_search_path IS DISTINCT FROM true
     OR ev.public_exec = true
     OR ev.anon_exec = true
     OR ev.auth_exec IS DISTINCT FROM ev.expect_auth_exec;

  IF v_bad_funcs IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 002 pre-commit function verification failed: %', v_bad_funcs
      USING ERRCODE = '42501';
  END IF;

  -- 11d. Verify all 4 new internal tables have RLS enabled & zero anon/authenticated/PUBLIC privileges
  WITH internal_tables(relname) AS (
    VALUES
      ('onboarding_policy_settings'),
      ('account_onboarding_quotas'),
      ('restaurant_creation_ledger'),
      ('onboarding_idempotency_keys')
  ),
  checked AS (
    SELECT
      t.relname,
      c.oid IS NULL AS is_missing,
      COALESCE(c.relrowsecurity, false) AS rls_enabled,
      CASE WHEN c.oid IS NOT NULL THEN pg_catalog.pg_get_userbyid(c.relowner) END AS owner_name,
      CASE
        WHEN c.oid IS NOT NULL THEN EXISTS (
          SELECT 1
          FROM pg_catalog.aclexplode(COALESCE(c.relacl, pg_catalog.acldefault('r', c.relowner))) AS acl
          WHERE acl.grantee = 0
        )
      END AS public_privs,
      CASE WHEN c.oid IS NOT NULL THEN
        pg_catalog.has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE')
        OR pg_catalog.has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE')
      END AS client_privs
    FROM internal_tables AS t
    LEFT JOIN pg_catalog.pg_class AS c
      ON c.relname = t.relname
     AND c.relnamespace = 'public'::regnamespace
  )
  SELECT pg_catalog.string_agg(ch.relname, ', ')
  INTO v_bad_tables
  FROM checked AS ch
  WHERE ch.is_missing
     OR ch.rls_enabled = false
     OR ch.owner_name <> 'postgres'
     OR ch.public_privs = true
     OR ch.client_privs = true;

  IF v_bad_tables IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 002 pre-commit table privilege/RLS verification failed for: %', v_bad_tables
      USING ERRCODE = '42501';
  END IF;
END;
$$;
