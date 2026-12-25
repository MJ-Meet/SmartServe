<div align="center">

<img src="../../docs/assets/brand-cloche.webp" alt="SmartServe terracotta cloche emblem" width="110" />

# ✦ Database Security &amp; Concurrency Suites

### *Isolated local PostgreSQL 17 verification across Migrations 001–006.*

[🏠 Home](../../README.md) · [Architecture](../../docs/architecture.md) · [Database Schema](../../docs/database-schema.md) · [Security](../../docs/security.md)

<br/>

![Postgres](https://img.shields.io/badge/TARGET-LOCAL_PG_17_ONLY-C85A32?style=for-the-badge&labelColor=1A1714)
![Audit](https://img.shields.io/badge/M006_AUDIT-117_PASS_/_0_FAIL-2E6F40?style=for-the-badge&labelColor=1A1714)
![Concurrency](https://img.shields.io/badge/ISOLATION-RC_·_RR_·_SERIALIZABLE-5A3D2B?style=for-the-badge&labelColor=1A1714)

</div>

---

> 🛑 **CRITICAL SAFETY RULE:** Never run test suites against a production database or the shared hosted Supabase project (`amwjxkvvnraoynzkyfta`). All `.test.mjs` runners include a mandatory loopback guard refusing any `LOCAL_DATABASE_URL` containing `.supabase.co`, `.supabase.com`, or `amwjxkvvnraoynzkyfta`.

---

## ✦ Suite Matrix (Migrations 001–004)

| Migration | Read-Only Catalog Audit | Transactional Security SQL | Multi-Connection Concurrency Runner |
| :---: | --- | --- | --- |
| `001` | [`001_post_migration_audit.sql`](../verification/001_post_migration_audit.sql) | [`001_security_and_rls.sql`](001_security_and_rls.sql) | [`001_concurrency.test.mjs`](001_concurrency.test.mjs) |
| `002` | [`002_post_migration_audit.sql`](../verification/002_post_migration_audit.sql) | [`002_onboarding_security.sql`](002_onboarding_security.sql) | [`002_onboarding_concurrency.test.mjs`](002_onboarding_concurrency.test.mjs) |
| `003` | [`003_post_migration_audit.sql`](../verification/003_post_migration_audit.sql) | [`003_staff_security.sql`](003_staff_security.sql) | [`003_concurrency.test.mjs`](003_concurrency.test.mjs) |
| `004` | [`004_post_migration_audit.sql`](../verification/004_post_migration_audit.sql) *(87 checks)* | [`004_dashboard_and_settings_security.sql`](004_dashboard_and_settings_security.sql) | [`004_settings_concurrency.test.mjs`](004_settings_concurrency.test.mjs) |
| `005` | [`005_post_migration_audit.sql`](../verification/005_post_migration_audit.sql) *(89 cumulative checks across 55 functions)* | [`005_menu_and_storage_security.sql`](005_menu_and_storage_security.sql) · [`005_audit_negative.test.mjs`](005_audit_negative.test.mjs) | [`005_menu_concurrency.test.mjs`](005_menu_concurrency.test.mjs) |
| `006` | [`006_post_migration_audit.sql`](../verification/006_post_migration_audit.sql) *(117 cumulative checks across 27 tables &amp; 74 functions)* | [`006_tables_orders_kds_waiter_security.sql`](006_tables_orders_kds_waiter_security.sql) | [`006_orders_concurrency.test.mjs`](006_orders_concurrency.test.mjs) |
| `007` | [`007_post_migration_audit.sql`](../verification/007_post_migration_audit.sql) *(12 checks; exact 80 cumulative functions &amp; 5 indexes)* | [`007_analytics_security.sql`](007_analytics_security.sql) | N/A *(read-only analytics RPCs)* |

---

## ✦ What Each Layer Verifies

<details open>
<summary><b>1 · Read-Only Catalog Audits (<code>supabase/verification/001..004</code>)</b></summary>

<br/>

- Exact `to_regprocedure()` signature matching across all `31` public functions, `postgres` ownership, `SECURITY DEFINER`/`INVOKER`, `search_path = ""`, `PUBLIC` ACL absence (`aclexplode`), and `anon`/`authenticated` `EXECUTE` grants.
- Zero stray `SECURITY DEFINER` functions, zero unexpected overloads (including legacy 15-arg `onboard_restaurant_owner` / `update_restaurant_settings` absence).
- RLS enablement &amp; force flags on all `11` tables, exact `4` active RLS policies &amp; expressions, zero direct mutations on `restaurants` / `restaurant_members` / 8 internal tables.
- All `13` enabled `'O'` triggers, PKs, FKs, unique indexes, check constraints (`settings_version`, `restaurant_staff_audit_logs_action_check`), and M002/M003 policy defaults.

</details>

<details>
<summary><b>2 · Transactional RLS &amp; RPC Security SQL (<code>BEGIN; ... ROLLBACK;</code>)</b></summary>

<br/>

- **`001`:** Anonymous denial, unconfirmed/banned/deactivated denial, column-grant restrictions, manager/waiter/kitchen privacy (`profiles.phone` hidden), multi-row last-active-owner invariant, profile &amp; `auth.users` cascade guard.
- **`002`:** Unconfirmed/suspended quota protection, duplicate slug handling, idempotency replay authorization, rollback zero-quota guarantee.
- **`003`:** Authoritative `assert_eligible_auth_account` across all 8 staff RPCs, SHA-256 token verification, expired/revoked/replaced invitation errors, owner/manager hierarchy, cross-tenant denial.
- **`004`:** Owner/Manager summary visibility, Kitchen/Waiter `403`, owner-only settings RPC, `settings_version` conflict detection, timezone/`currency`/tax validation, direct `restaurants` `UPDATE` denial.
- **`005`:** Cumulative `55`-function audit (`zero_unexpected_public_functions`, `zero_unexpected_exposed_schema_functions`), negative missing/stray function regression suite (`005_audit_negative.test.mjs`), Owner/Manager menu category &amp; dish CRUD, Kitchen/Waiter `403`, cross-tenant FK isolation, currency minor-unit enforcement, `service_role`-only media publication RPCs with `p_verified_sha256`, `storage.objects` direct `INSERT`/`DELETE` denial, `attached`-only `SELECT` policy, media quota &amp; cleanup state transitions, and `menu_currency_lock_version` lock once items exist.

</details>

<details>
<summary><b>3 · Parallel Multi-Connection Concurrency Runners (<code>.test.mjs</code>)</b></summary>

<br/>

Executes true parallel PostgreSQL sessions via `psql` across `READ COMMITTED`, `REPEATABLE READ`, and `SERIALIZABLE`:
- Concurrent dual-owner `leave_restaurant()` and direct owner demotion vs departure (`C1`–`C6`).
- Concurrent onboarding quota exhaustion &amp; same-request idempotency races.
- Concurrent invitation acceptance, quota exhaustion, and revoke-vs-accept races.
- Concurrent settings updates (`S1`–`S3`), owner vs non-owner updates, and conflict serialization cleanly isolated from `updated_at` locks.
- Concurrent menu &amp; storage races (`M005-C1`–`M005-C8`): `menu_currency_lock_version` `REPEATABLE READ` snapshot guard (`M005-C5`), post-lock membership revocation (`M005-C6`), concurrent byte-quota enforcement (`M005-C7`), and concurrent attachment optimistic version conflict (`M005-C8`).
- Concurrent billing &amp; payment settlement races (`008_billing_concurrency.test.mjs`): parallel `generate_session_bill` on the same session and parallel full-balance `record_manual_payment` on the same bill (proving zero duplicate bills and zero overpayments).
- Transactional billing security &amp; audit suites (`008_post_migration_audit.sql`, `008_billing_security.sql`): RBAC, discount/tax/service-charge math, partial payments, overpayment rejection, webhook replay protection, guest bill scoping, refunds, and kitchen/cross-tenant denial.
- Inventory, recipe &amp; order-deduction suites (`009_post_migration_audit.sql`, `009_inventory_security.sql`, `009_inventory_concurrency.test.mjs`): unit conversions (`g`/`kg`, `ml`/`l`, `pcs`/`unit`), automatic deduction on `placed → accepted`, zero double deduction, safe reversal on `accepted → cancelled`, insufficient-stock rejection, wastage idempotency, waiter/kitchen/cross-tenant RBAC, and parallel order-acceptance stock races.
- Customer reviews &amp; moderation suites (`010_post_migration_audit.sql`, `010_reviews_security.sql`): served-order eligibility, placed/cancelled rejection, duplicate prevention &amp; idempotency, HTTPS-only Google review URL validation, moderation transitions &amp; history, restaurant responses, and kitchen/waiter/cross-tenant denial.

</details>

---

## ✦ Running Against Disposable Local Supabase

```powershell
# 1. Start an isolated disposable local Supabase PG 17 stack (Docker Desktop required)
npx --yes supabase@3.5.0 start

# 2. Export the loopback PostgreSQL connection printed by `supabase status`
$env:LOCAL_DATABASE_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres"

# 3. Run the current complete schema audit (87 PASS / 0 FAIL)
psql $env:LOCAL_DATABASE_URL -v ON_ERROR_STOP=1 -f supabase/verification/004_post_migration_audit.sql

# 4. Run transactional SQL security suites
psql $env:LOCAL_DATABASE_URL -v ON_ERROR_STOP=1 -f supabase/tests/004_dashboard_and_settings_security.sql

# 5. Run multi-connection concurrency tests
node --test supabase/tests/005_menu_concurrency.test.mjs
```

---

<div align="center">

<sub>Built with warm stone, walnut, brass &amp; terracotta — **SmartServe** · Hospitality, engineered.</sub>

</div>
