# SmartServe — Database Schema Design (Supabase PostgreSQL)

SmartServe uses **Supabase PostgreSQL** with **UUID primary keys**, **composite foreign keys**, **explicit least-privilege PostgreSQL grants**, and **Row Level Security (RLS)**.

- **Migration `001` (Implemented in `supabase/migrations/20261209095000_init_core_schema.sql`):** `public.restaurants`, `public.profiles`, `public.restaurant_members`, triggers, hardened `SECURITY DEFINER` helpers & RPCs, explicit grants, RLS policies, and pre-commit assertions.
- **Migrations `002`–`004` (Planned for Phases 3–5):** `tables`, `menu_categories`, `menu_items`, `dining_sessions`, `orders`, `order_items`, `order_status_history`, `service_requests`, `inventory_items`, `bills`.

---

## 1. Core Identity & Multi-Restaurant Relationship (Migration 001)

```text
auth.users (Supabase Auth — sole source of truth for email & password)
    │ (1:1 via id ON DELETE CASCADE)
    ▼
public.profiles (global user profile — intentionally stores NO email column)
    │ (1:N via user_id ON DELETE CASCADE)
    ▼
public.restaurant_members [UNIQUE (restaurant_id, user_id)]
    │ (N:1 via restaurant_id ON DELETE CASCADE)
    ▼
public.restaurants (root tenant)
```

---

## 2. Migration 001 Tables

### `public.restaurants`
| Column | Type | Constraints / Defaults |
| --- | --- | --- |
| `id` | `uuid` | `PRIMARY KEY DEFAULT gen_random_uuid()` |
| `name` | `text` | `NOT NULL`, `CHECK (btrim(name) <> '')` |
| `slug` | `text` | `NOT NULL UNIQUE` (`uq_restaurants_slug`), lowercase alphanumeric-hyphen regex |
| `description` | `text` | Optional, non-blank when present |
| `contact_email` | `text` | Optional, lowercase valid email when present |
| `contact_phone` | `text` | Optional, non-blank when present |
| `address_line1..country` | `text` | Optional address fields |
| `currency` | `text` | `NOT NULL DEFAULT 'INR'`, `CHECK (currency ~ '^[A-Z]{3}$')` |
| `timezone` | `text` | `NOT NULL DEFAULT 'Asia/Kolkata'` |
| `tax_rate_percent` | `numeric(5,2)` | `NOT NULL DEFAULT 0`, `CHECK (0 <= tax_rate_percent <= 100)` |
| `is_active` | `boolean` | `NOT NULL DEFAULT true` |
| `created_at` / `updated_at` | `timestamptz` | `NOT NULL DEFAULT now()`, `updated_at` maintained via trigger |

### `public.profiles`
| Column | Type | Constraints / Defaults |
| --- | --- | --- |
| `id` | `uuid` | `PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE` |
| `full_name` | `text` | `NOT NULL`, `CHECK (btrim(full_name) <> '')` |
| `phone` | `text` | Optional, non-blank when present |
| `is_active` | `boolean` | `NOT NULL DEFAULT true` |
| `last_login_at` | `timestamptz` | `DEFAULT NULL` |
| `created_at` / `updated_at` | `timestamptz` | `NOT NULL DEFAULT now()` |

> **Single Source of Truth for Email:** `public.profiles` intentionally has **no `email` column**. Authentication email is managed exclusively in `auth.users`.

### `public.restaurant_members`
| Column | Type | Constraints / Defaults |
| --- | --- | --- |
| `id` | `uuid` | `PRIMARY KEY DEFAULT gen_random_uuid()` |
| `restaurant_id` | `uuid` | `NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE` |
| `user_id` | `uuid` | `NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE` |
| `role` | `text` | `NOT NULL CHECK (role IN ('owner', 'manager', 'kitchen', 'waiter'))` |
| `is_active` | `boolean` | `NOT NULL DEFAULT true` |
| `created_at` / `updated_at` | `timestamptz` | `NOT NULL DEFAULT now()` |

- **Unique constraint:** `uq_restaurant_members_restaurant_user UNIQUE (restaurant_id, user_id)` (supports multi-restaurant memberships and serves as composite FK target for future tenant tables).
- **Partial indexes:** `idx_restaurant_members_active_user (user_id) WHERE is_active = true`, `idx_restaurant_members_active_restaurant_role (restaurant_id, role) WHERE is_active = true`.

---

## 3. Functions, Triggers & Security Invariants (Migration 001)

All 15 Migration 001 functions are explicitly owned by `postgres`, use `SET search_path = ''` with fully schema-qualified identifiers, and have `EXECUTE` revoked from `PUBLIC` and `anon`.

### Approved `authenticated` Helpers & RPCs (9 Functions)
- **RLS Helpers (6):** `is_restaurant_member(uuid)`, `has_restaurant_role(uuid, text[])`, `is_restaurant_admin(uuid)`, `is_restaurant_owner(uuid)`, `shares_restaurant_with(uuid)` (active caller & active target membership + profile), `is_admin_of_member(uuid)`.
- **RPCs (3):**
  - `get_restaurant_coworkers(uuid)` — Non-PII coworker directory returning only `(user_id, full_name, role)` for active members (omits `phone`, `email`, and `last_login_at`).
  - `onboard_restaurant_owner(...)` — Atomic onboarding reading authoritative `email` & `email_confirmed_at` from `auth.users` via `auth.uid()`, rejecting unconfirmed/banned/deleted/deactivated accounts, upserting `profiles`, creating `restaurants`, and inserting hardcoded `role = 'owner'` on the new restaurant.
  - `leave_restaurant(uuid)` — Voluntary self-offboarding using `auth.uid()`, verifying active profile and active membership *before* locking `restaurants(id) FOR UPDATE` (eliminating existence oracles & cross-tenant lock contention while keeping top-down lock order for verified members), setting only caller's own `is_active = false`, while `trg_30_restaurant_members_last_owner` still enforces last-owner protection unconditionally.

### Trigger Functions (6 Functions — Zero `PUBLIC`/`anon`/`authenticated` `EXECUTE`)
| Table | Order | Trigger | Purpose |
| --- | --- | --- | --- |
| `restaurant_members` | 1 | `trg_10_restaurant_members_enforce_hierarchy` (`BEFORE INSERT OR UPDATE`, `SECURITY INVOKER`) | Enforces owner/manager role hierarchy (owners appoint all roles; managers appoint/edit `kitchen` & `waiter` only) and blocks direct self-`UPDATE` for `authenticated`. |
| `restaurant_members` | 2 | `trg_20_restaurant_members_validate_target_profile` (`BEFORE INSERT OR UPDATE OF is_active`, `SECURITY DEFINER`) | Touches `profiles(id)` (`SET updated_at = now()`) for `READ COMMITTED` + `REPEATABLE READ` concurrency safety and blocks active membership creation/reactivation for missing or deactivated profiles (`HINT = 'TARGET_PROFILE_INACTIVE'`). |
| `restaurant_members` | 3 | `trg_30_restaurant_members_last_owner` (`AFTER UPDATE OR DELETE`, `SECURITY DEFINER`) | Evaluates post-modification active owner count directly, touches `restaurants(id)` (`SET updated_at = now()`) to serialize concurrent removals and prevent `REPEATABLE READ`/`SERIALIZABLE` write-skew, and enforces ≥1 active owner on **both active and inactive** restaurants (`HINT = 'LAST_ACTIVE_OWNER_REQUIRED'`); allows admin `DELETE FROM restaurants` cascade when parent row is `NOT FOUND`. |
| `restaurant_members` | 4 | `trg_40_restaurant_members_set_updated_at` (`BEFORE UPDATE`) | Updates `updated_at`. |
| `profiles` | 1 | `trg_10_profiles_block_with_active_memberships` (`BEFORE UPDATE OF is_active OR DELETE`, `SECURITY DEFINER`) | Blocks profile deactivation or deletion (including `auth.users` cascade) while any active membership exists (`HINT = 'ACTIVE_MEMBERSHIPS_EXIST'`). |
| `restaurants` | 1 | `trg_10_restaurants_guard_reactivation` (`BEFORE UPDATE OF is_active`, `SECURITY DEFINER`) | Defense-in-depth: blocks reopening (`is_active: false -> true`) without ≥1 active owner (`HINT = 'ACTIVE_OWNER_REQUIRED'`). |

---

## 4. Explicit Privileges & RLS Summary

- **`anon`:** Zero table or function privileges.
- **`authenticated`:**
  - `restaurants`: `SELECT` (member RLS), column-restricted `UPDATE` (owner RLS; `id`/`created_at`/`updated_at` excluded), no `INSERT`/`DELETE`.
  - `profiles`: `SELECT` (self or admin of shared restaurant only — ordinary staff cannot read coworker `phone`), column-restricted `UPDATE (full_name, phone)` (active self RLS), no `INSERT`/`DELETE`.
  - `restaurant_members`: `SELECT` (self or tenant member RLS), column-restricted hierarchy-gated `INSERT (restaurant_id, user_id, role, is_active)` (`id`/`created_at`/`updated_at` excluded), column-restricted `UPDATE (role, is_active)` for `user_id <> auth.uid()` only, no `DELETE`.

---

## 5. Applied Migration 002 & Pending Migration 003

### Migration 002 — Onboarding Quotas & Idempotency (`20261210103000_onboarding_quotas_idempotency.sql`, Applied & Immutable)
- Replaced legacy 15-arg `onboard_restaurant_owner` with hardened 16-arg `onboard_restaurant_owner(p_request_id uuid, ...)`.
- Added 4 fail-closed internal tables (zero `PUBLIC`/`anon`/`authenticated` grants, RLS enabled): `public.onboarding_policy_settings`, `public.account_onboarding_quotas`, `public.restaurant_creation_ledger`, `public.onboarding_idempotency_keys`.

### Migration 003 — Staff Invitations & Permissions (`20261213120000_staff_invitations_and_permissions.sql`, Applied & Immutable)
- **Direct Mutation Hardening:** Revokes both table-level `INSERT`/`UPDATE`/`DELETE` AND obsolete Migration 001 column-level `INSERT (restaurant_id, user_id, role, is_active)` and `UPDATE (role, is_active)` privileges on `public.restaurant_members` from `PUBLIC`, `anon`, and `authenticated`, and drops `restaurant_members_insert_by_hierarchy` and `restaurant_members_update_by_hierarchy` (retaining `SELECT` RLS and all Migration 001 triggers).
- **New Fail-Closed Tables (4 tables, RLS enabled, zero `PUBLIC`/`anon`/`authenticated` table or column privileges):**
  - `public.staff_invitation_policy_settings` — singleton policy table (`default_expiry_hours = 72`, `max_pending_per_restaurant = 25`, `max_creations_per_inviter_window = 10`, `inviter_window_seconds = 3600`).
  - `public.staff_invitation_inviter_quotas` — per-inviter concurrency lock anchor & lifetime creation counters (`user_id` FK to `auth.users ON DELETE CASCADE`).
  - `public.restaurant_invitations` — tenant-scoped invitations storing normalized `recipient_email`, constrained `role IN ('manager', 'kitchen', 'waiter')`, unique SHA-256 `token_hash` (`^[0-9a-f]{64}$`, never plaintext token), `invited_by`, `expires_at`, `accepted_at`, `accepted_by`, `revoked_at`, `revoked_by`, `superseded_at`, `replaced_by_invitation_id`, mutually exclusive terminal check constraints, and partial unique index `uq_restaurant_invitations_open_email` enforcing at most one open invitation per `(restaurant_id, recipient_email)`.
  - `public.restaurant_staff_audit_logs` — privacy-minimized staff lifecycle audit trail (`invitation_created`, `invitation_revoked`, `invitation_replaced`, `invitation_accepted`, `member_role_changed`, `member_revoked`).
- **New Functions (12 total — all `OWNER TO postgres`, `SET search_path = ''`, zero `PUBLIC`/`anon` `EXECUTE`):**
  - **4 `SECURITY INVOKER` Internal Helpers (zero `authenticated` `EXECUTE`):** `generate_invitation_token()`, `hash_invitation_token(text)`, `can_actor_manage_staff_role(text, text)`, `assert_eligible_auth_account(uuid, boolean)`.
  - **8 `SECURITY DEFINER` RPCs (`EXECUTE` granted only to `authenticated`):** `create_restaurant_invitation(uuid, text, text)`, `revoke_restaurant_invitation(uuid, uuid)`, `replace_restaurant_invitation(uuid, uuid)`, `accept_restaurant_invitation(text)`, `get_restaurant_team(uuid)`, `list_restaurant_invitations(uuid)`, `update_restaurant_member_role(uuid, uuid, text)`, `revoke_restaurant_member(uuid, uuid)`. All 8 enforce authoritative `auth.users` account eligibility (existence, `deleted_at IS NULL`, not banned, confirmed email) via `assert_eligible_auth_account`, and mutating RPCs re-verify eligibility after acquiring locks.
- **Audit & Test Suites:** `supabase/verification/003_post_migration_audit.sql` (strict 84-check M001+M002+M003 audit), `supabase/tests/003_staff_security.sql`, and `supabase/tests/003_concurrency.test.mjs`.

### Migration 004 — Owner Dashboard Summary & Hardened Settings RPC (`20261214100000_owner_dashboard_and_settings.sql`, Pending Independent Phase 3 Review)
- **Optimistic Concurrency Column:** Adds `public.restaurants.settings_version integer NOT NULL DEFAULT 1 CONSTRAINT chk_restaurants_settings_version_positive CHECK (settings_version >= 1)`, decoupled from `restaurants.updated_at` (which Migration 001/003 row locks touch for concurrency serialization) so staff/invitation activity never triggers false settings edit conflicts.
- **Audit Action Extension:** Extends `public.restaurant_staff_audit_logs.action` CHECK constraint to include `'restaurant_settings_updated'`.
- **Direct Restaurant Mutation Hardening:** Revokes table-level AND all 14 Migration 001 column-level `UPDATE` privileges on `public.restaurants` from `PUBLIC`, `anon`, and `authenticated`, and drops `restaurants_update_owner` policy (preserving `restaurants_select_member` RLS and all existing triggers; exact 4 active RLS policies schema-wide). Direct Supabase clients can no longer bypass `settings_version`, `slug`/`is_active` immutability, `pg_timezone_names` validation, or `auth.users` ban checks.
- **New Hardened `SECURITY DEFINER` RPCs (2 functions — `OWNER TO postgres`, `SET search_path = ''`, `EXECUTE` granted only to `authenticated`, zero `PUBLIC`/`anon` grants; 31 total managed functions schema-wide):**
  - `public.get_restaurant_dashboard_summary(uuid)` — Owner & Manager only; enforces `assert_eligible_auth_account(auth.uid(), true)`, active profile, active restaurant, and active membership; returns verified restaurant with `settings_version`, exact active team counts by role, exact untruncated unexpired pending invitation count, and up to 8 privacy-minimized recent audit entries (actor/target names and roles only; zero emails, tokens, or hashes).
  - `public.update_restaurant_settings(uuid, integer, text, text, text, text, text, text, text, text, text, text, text, numeric)` — Owner only; locks `public.restaurants FOR UPDATE`, re-verifies authoritative `auth.users` eligibility, active profile, active restaurant, and active `owner` membership post-lock, enforces `settings_version` equality (`HINT = 'SETTINGS_VERSION_CONFLICT'`), validates all 12 editable fields (including `pg_catalog.pg_timezone_names` and the 12-currency allow-list), atomically increments `settings_version`, and logs `'restaurant_settings_updated'`.
- **Audit & Test Suites:** `supabase/verification/004_post_migration_audit.sql` (31-function matrix, zero unexpected `SECURITY DEFINER` functions, zero direct `restaurants`/`restaurant_members` mutations, exact 4 RLS policies), `supabase/tests/004_dashboard_and_settings_security.sql`, and `supabase/tests/004_settings_concurrency.test.mjs` (`S1`–`S3` across `READ COMMITTED`, `REPEATABLE READ`, and `SERIALIZABLE`).

## 6. Planned Future Migrations (`005`–`007`)

- **Migration `005` (Phase 4):** `public.tables`, `public.menu_categories`, `public.menu_items` with composite FKs `(restaurant_id, category_id)` and RLS.
- **Migration `006` (Phase 5):** `public.dining_sessions` (`UNIQUE (restaurant_id, table_id, id)`), `public.orders`, `public.order_items`, `public.order_status_history`, `public.service_requests` with 3-column table/session composite FKs and RLS.
- **Migration `007` (Phase 6):** `public.inventory_items`, `public.bills` (3-column table/session composite FK + `UNIQUE (session_id)`) and RLS.
