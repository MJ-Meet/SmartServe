<div align="center">

<img src="assets/brand-cloche.webp" alt="SmartServe terracotta cloche emblem" width="110" />

# ✦ Database Schema Design

### *Supabase PostgreSQL 17 with UUID keys, composite integrity, fail-closed grants &amp; RLS.*

[🏠 Home](../README.md) · [Architecture](architecture.md) · **Database Schema** · [API Docs](api-documentation.md) · [Security](security.md) · [Creative Assets](creative-assets.md) · [Blender 3D](../design/blender/phase-3/README.md) · [DB Tests](../supabase/tests/README.md)

<br/>

![Postgres](https://img.shields.io/badge/POSTGRESQL-17.12-C85A32?style=for-the-badge&labelColor=1A1714)
![Inventory](https://img.shields.io/badge/11_HOSTED_/_27_LOCAL_TABLES-74_FUNCS-D4A86A?style=for-the-badge&labelColor=1A1714)
![Audit](https://img.shields.io/badge/LOCAL_M006_AUDIT-117_PASS_/_0_FAIL-2E6F40?style=for-the-badge&labelColor=1A1714)

</div>

---

## ✦ Entity Relationship Overview

```mermaid
erDiagram
    AUTH_USERS ||--|| PROFILES : "1:1 id (CASCADE)"
    PROFILES ||--o{ RESTAURANT_MEMBERS : "1:N user_id (CASCADE)"
    RESTAURANTS ||--o{ RESTAURANT_MEMBERS : "1:N restaurant_id (CASCADE)"
    RESTAURANTS ||--o{ RESTAURANT_INVITATIONS : "1:N restaurant_id"
    RESTAURANTS ||--o{ RESTAURANT_STAFF_AUDIT_LOGS : "1:N restaurant_id"
    AUTH_USERS ||--o| ACCOUNT_ONBOARDING_QUOTAS : "1:1 quota"
    AUTH_USERS ||--o{ RESTAURANT_CREATION_LEDGER : "1:N creations"
    AUTH_USERS ||--o{ ONBOARDING_IDEMPOTENCY_KEYS : "1:N request_id"
    AUTH_USERS ||--o| STAFF_INVITATION_INVITER_QUOTAS : "1:1 inviter quota"
```

> **Single Source of Truth for Email:** `public.profiles` intentionally stores **zero `email` column**. Email and password belong strictly to Supabase-managed `auth.users`.

---

## ✦ Applied Migrations (Hosted &amp; Immutable)

| # | Migration File | Scope | Status |
| :---: | --- | --- | :---: |
| `001` | [`20261209095000_init_core_schema.sql`](../supabase/migrations/20261209095000_init_core_schema.sql) | Core identity (`profiles`, `restaurants`, `restaurant_members`), triggers, RLS helpers &amp; `leave_restaurant` | ✅ Applied |
| `002` | [`20261210103000_onboarding_quotas_idempotency.sql`](../supabase/migrations/20261210103000_onboarding_quotas_idempotency.sql) | Hardened 16-arg `onboard_restaurant_owner`, creation quotas, ledger &amp; idempotency keys | ✅ Applied |
| `003` | [`20261213120000_staff_invitations_and_permissions.sql`](../supabase/migrations/20261213120000_staff_invitations_and_permissions.sql) | Staff invitations, hierarchy RPCs, staff audit logs, revokes direct `restaurant_members` writes | ✅ Applied |
| `004` | [`20261214100000_owner_dashboard_and_settings.sql`](../supabase/migrations/20261214100000_owner_dashboard_and_settings.sql) | `settings_version`, owner dashboard &amp; settings RPCs, revokes direct `restaurants` writes | ✅ Applied |
| `005` | [`20261215100000_menu_management_and_storage.sql`](../supabase/migrations/20261215100000_menu_management_and_storage.sql) | 9 menu &amp; storage tables, `menu-images` bucket, 26 menu/media RPCs (`+24` new) | ⏳ Pending Hosted |
| `006` | [`20261221120000_tables_qr_orders_kds_service_requests.sql`](../supabase/migrations/20261221120000_tables_qr_orders_kds_service_requests.sql) | 7 tables (`restaurant_tables`, `dining_sessions`, `orders`, `order_items`, `order_status_history`, `service_requests`, `service_request_history`) + 19 hardened functions | ✅ Applied |
| `007` | [`20261225120000_analytics_and_reporting.sql`](../supabase/migrations/20261225120000_analytics_and_reporting.sql) | 5 composite analytics indexes + 6 owner/manager `SECURITY DEFINER` analytics &amp; reporting RPCs (cumulative `27` tables / `80` functions) | ⏳ Pending Hosted |

---

## ✦ Core Tables (Migration 001 + Migration 004)

<table>
<tr>
<td width="50%" valign="top">

### 🏛️ `public.restaurants`
| Column | Type / Constraint |
| --- | --- |
| `id` | `uuid PRIMARY KEY DEFAULT gen_random_uuid()` |
| `name` | `text NOT NULL`, `btrim(name) <> ''` |
| `slug` | `text NOT NULL UNIQUE` (`uq_restaurants_slug`) |
| `description` | `text` (non-blank if set) |
| `contact_email` / `phone` | Optional validated contact fields |
| `address_line1..country` | Optional international address fields |
| `currency` | `text NOT NULL DEFAULT 'INR'` (`^[A-Z]{3}$`) |
| `timezone` | `text NOT NULL DEFAULT 'Asia/Kolkata'` |
| `tax_rate_percent` | `numeric(5,2) NOT NULL DEFAULT 0` (`0..100`) |
| `settings_version` | `integer NOT NULL DEFAULT 1` (`>= 1`) *(M004)* |
| `is_active` | `boolean NOT NULL DEFAULT true` |
| `created_at` / `updated_at` | `timestamptz NOT NULL DEFAULT now()` |

</td>
<td width="50%" valign="top">

### 👤 `public.profiles`
| Column | Type / Constraint |
| --- | --- |
| `id` | `uuid PK REFERENCES auth.users(id) ON DELETE CASCADE` |
| `full_name` | `text NOT NULL`, `btrim(full_name) <> ''` |
| `phone` | `text` (non-blank if set) |
| `is_active` | `boolean NOT NULL DEFAULT true` |
| `last_login_at` | `timestamptz DEFAULT NULL` |
| `created_at` / `updated_at` | `timestamptz NOT NULL DEFAULT now()` |

### 🪪 `public.restaurant_members`
| Column | Type / Constraint |
| --- | --- |
| `id` | `uuid PRIMARY KEY DEFAULT gen_random_uuid()` |
| `restaurant_id` | `uuid NOT NULL REFERENCES restaurants(id) CASCADE` |
| `user_id` | `uuid NOT NULL REFERENCES profiles(id) CASCADE` |
| `role` | `text NOT NULL CHECK IN ('owner','manager','kitchen','waiter')` |
| `is_active` | `boolean NOT NULL DEFAULT true` |
| `UNIQUE` | `(restaurant_id, user_id)` + partial active indexes |

</td>
</tr>
</table>

---

## ✦ Migration Breakdown & Security Architecture

<details open>
<summary><b>Migration 001 — Core RLS Helpers, RPCs &amp; Safety Triggers</b></summary>

<br/>

All Migration 001 functions are explicitly owned by `postgres`, use `SET search_path = ''`, and revoke `EXECUTE` from `PUBLIC` and `anon`.

- **6 RLS Helpers (`authenticated`):** `is_restaurant_member(uuid)`, `has_restaurant_role(uuid, text[])`, `is_restaurant_admin(uuid)`, `is_restaurant_owner(uuid)`, `shares_restaurant_with(uuid)`, `is_admin_of_member(uuid)`.
- **Core RPCs (`authenticated`):**
  - `get_restaurant_coworkers(uuid)` — Non-PII coworker directory `(user_id, full_name, role)` omitting `phone`, `email`, and `last_login_at`.
  - `leave_restaurant(uuid)` — Voluntary self-offboarding via `auth.uid()`; checks profile &amp; membership before locking `restaurants(id) FOR UPDATE` (zero existence oracles).
- **Critical Integrity Triggers (13 enabled schema-wide across M001–M004):**
  - `trg_10_restaurant_members_enforce_hierarchy` (`BEFORE INSERT OR UPDATE`) — Enforces role hierarchy (`owner` > `manager` > `kitchen`/`waiter`).
  - `trg_20_restaurant_members_validate_target_profile` (`BEFORE INSERT OR UPDATE OF is_active`) — Touches `profiles` for `READ COMMITTED` / `REPEATABLE READ` safety &amp; blocks inactive target profiles (`TARGET_PROFILE_INACTIVE`).
  - `trg_30_restaurant_members_last_owner` (`AFTER UPDATE OR DELETE`) — Serializes on parent `restaurants(id)` and guarantees ≥ 1 active owner on **active and inactive** restaurants (`LAST_ACTIVE_OWNER_REQUIRED`), while allowing clean cascade on `DELETE FROM restaurants`.
  - `trg_10_profiles_block_with_active_memberships` (`BEFORE UPDATE OF is_active OR DELETE`) — Blocks deactivation/deletion (including `auth.users` cascade) while any active membership exists (`ACTIVE_MEMBERSHIPS_EXIST`).
  - `trg_10_restaurants_guard_reactivation` (`BEFORE UPDATE OF is_active`) — Prevents reopening an inactive restaurant without ≥ 1 active owner (`ACTIVE_OWNER_REQUIRED`).

</details>

<details>
<summary><b>Migration 002 — Onboarding Quotas &amp; Idempotency (4 Internal Tables)</b></summary>

<br/>

- Replaces legacy 15-arg onboarding RPC with hardened 16-arg `onboard_restaurant_owner(p_request_id uuid, ...)` (`OWNER TO postgres`, `SECURITY DEFINER`, `SET search_path = ''`).
- Introduces **4 fail-closed internal tables** (RLS enabled, **zero** `PUBLIC`/`anon`/`authenticated` privileges):
  - `public.onboarding_policy_settings` (`3` lifetime creations, `2` per `86400s` rolling window)
  - `public.account_onboarding_quotas`
  - `public.restaurant_creation_ledger`
  - `public.onboarding_idempotency_keys`

</details>

<details>
<summary><b>Migration 003 — Staff Invitations, Hierarchy RPCs &amp; Direct-Write Closure</b></summary>

<br/>

- **Closes Direct Mutations:** Revokes all table-level and Migration 001 column-level `INSERT`/`UPDATE`/`DELETE` grants on `public.restaurant_members` and drops direct hierarchy insert/update policies (keeping `restaurant_members_select_self_or_tenant`).
- **4 Fail-Closed Internal Tables** (zero `PUBLIC`/`anon`/`authenticated` grants):
  - `public.staff_invitation_policy_settings` (`72h` expiry, `25` max pending/restaurant, `10` creations/`3600s` per inviter)
  - `public.staff_invitation_inviter_quotas`
  - `public.restaurant_invitations` (SHA-256 `token_hash` regex `^[0-9a-f]{64}$`, `uq_restaurant_invitations_open_email` partial unique index)
  - `public.restaurant_staff_audit_logs`
- **12 Functions:** 4 internal `SECURITY INVOKER` helpers (`generate_invitation_token`, `hash_invitation_token`, `can_actor_manage_staff_role`, `assert_eligible_auth_account`) + 8 hardened `SECURITY DEFINER` RPCs (`create_restaurant_invitation`, `revoke_restaurant_invitation`, `replace_restaurant_invitation`, `accept_restaurant_invitation`, `get_restaurant_team`, `list_restaurant_invitations`, `update_restaurant_member_role`, `revoke_restaurant_member`).

</details>

<details>
<summary><b>Migration 004 — Owner Dashboard, Settings Versioning &amp; Restaurant Write Closure</b></summary>

<br/>

- **Decoupled Optimistic Concurrency:** Adds `public.restaurants.settings_version integer NOT NULL DEFAULT 1 CHECK (settings_version >= 1)` — completely independent of `restaurants.updated_at` row-lock touches from staff/onboarding transactions.
- **Audit Constraint:** Extends `restaurant_staff_audit_logs_action_check` with `'restaurant_settings_updated'`.
- **Closes Direct Restaurant Mutations:** Revokes table-level AND all 14 Migration 001 column-level `UPDATE` privileges on `public.restaurants`, and drops `restaurants_update_owner` policy — leaving **exact 4 active RLS policies** schema-wide (`SELECT` on `restaurants`, `restaurant_members`, `profiles`, plus `UPDATE` on `profiles` self).
- **2 Hardened `SECURITY DEFINER` RPCs (31 functions total schema-wide):**
  - `public.get_restaurant_dashboard_summary(uuid)` — Owner &amp; Manager summary with exact team counts, unexpired pending count, and privacy-minimized audit entries.
  - `public.update_restaurant_settings(uuid, integer, ...)` — Owner-only post-lock verified update validating `pg_catalog.pg_timezone_names`, 12 ISO 4217 currencies, atomic `settings_version` check &amp; increment (`SETTINGS_VERSION_CONFLICT`), and audit logging.

</details>

---

## ✦ Planned Operational Roadmap (`005`–`007`)

| Migration | Target Phase | Planned Tables &amp; Composite Keys |
| :---: | :---: | --- |
| `005` | **Phase 4 / 4.1** *(Pending Hosted)* | `menu_categories`, `menu_items`, `menu_item_variants`, `menu_modifier_groups`, `menu_modifier_options`, `menu_item_media` (`content_sha256`), `menu_storage_policy_settings`, `restaurant_menu_storage_quotas`, `user_menu_upload_quotas` (fixed-window), `restaurants.menu_currency_lock_version`, `get_restaurant_menu_summary(uuid)`, `is_eligible_menu_admin(uuid)`, `service_role`-gated media publication RPCs, private `5 MB` `image/webp` Storage bucket `menu-images` + `digital_menu` dashboard readiness |
| `006` | **Phases 5–7** *(Deployed Hosted)* | `restaurant_tables`, `dining_sessions`, `orders`, `order_items`, `order_status_history`, `service_requests` |
| `007` | **Phase 10** *(Local Verified)* | Analytics &amp; BI read-only `SECURITY DEFINER` reporting RPCs (`get_analytics_overview`, `get_analytics_revenue_series`, `get_analytics_top_items`, `get_analytics_table_performance`, `get_analytics_staff_performance`, `get_analytics_orders_report`) |
| `008` | **Phase 8** *(Local Verified)* | `bills`, `bill_items`, `payments`, `payment_events`, `refunds` (`NUMERIC(12,2)`, `ENABLE` + `FORCE ROW LEVEL SECURITY`, floor-staff SELECT RLS, zero direct writes) + 10 hardened `SECURITY DEFINER` billing/payment/refund/webhook/guest RPCs (`32` cumulative public tables, `90` cumulative public functions) |
| `009` | **Phase 9** *(Local Verified)* | `inventory_items`, `menu_item_recipes`, `inventory_movements` (`NUMERIC(12,3)` quantities, `ENABLE` + `FORCE ROW LEVEL SECURITY`, composite tenant FKs, zero direct writes) + `trg_30_orders_inventory_sync` (automatic order acceptance deduction &amp; cancellation reversal) + 11 hardened functions (`35` cumulative public tables, `101` cumulative public functions) |
| `010` | **Phase 14** *(Local Verified)* | `customer_reviews`, `review_moderation_history`, `review_responses` (`ENABLE` + `FORCE ROW LEVEL SECURITY`, composite tenant FKs, `UNIQUE (restaurant_id, order_id)`, zero `anon` grants) + 4 `restaurants` review config columns (`google_review_url` HTTPS-checked) + 8 hardened RPCs (`38` cumulative public tables, `109` cumulative public functions) |

---

<div align="center">

<sub>Built with warm stone, walnut, brass &amp; terracotta — **SmartServe** · Hospitality, engineered.</sub>

</div>
