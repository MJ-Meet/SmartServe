<div align="center">

<img src="assets/brand-cloche.webp" alt="SmartServe terracotta cloche emblem" width="110" />

# ✦ Security Architecture &amp; Controls

### *Defense-in-depth from browser origin checks to PostgreSQL 17 lock ordering &amp; RLS.*

[🏠 Home](../README.md) · [Architecture](architecture.md) · [Database Schema](database-schema.md) · [API Docs](api-documentation.md) · **Security** · [Creative Assets](creative-assets.md) · [Blender 3D](../design/blender/phase-3/README.md) · [DB Tests](../supabase/tests/README.md)

<br/>

![RLS](https://img.shields.io/badge/RLS-FAIL_CLOSED-C85A32?style=for-the-badge&labelColor=1A1714)
![PKCE](https://img.shields.io/badge/AUTH-PKCE_+_SESSION_BOUND-D4A86A?style=for-the-badge&labelColor=1A1714)
![Hosted](https://img.shields.io/badge/MIGRATIONS_001--004-DEPLOYED_&_VERIFIED-2E6F40?style=for-the-badge&labelColor=1A1714)

</div>

---

## ✦ Defense-in-Depth Stack

```mermaid
flowchart TB
    F["1 · Browser Boundary<br/>PKCE Auth · Origin-Pinned Headers · URL-Fragment Invites · Session-Bound Axios"]
    M["2 · Express API Gateway<br/>requireAuth -> requireActiveProfile -> requireRestaurantRole · Strict Allow-Lists"]
    D["3 · PostgreSQL 17 Authority<br/>postgres-owned SECURITY DEFINER RPCs · search_path='' · Row Locks · 4 RLS Policies"]
    F --> M --> D
```

<table>
<tr>
<td width="50%" valign="top">

### 🌐 Client &amp; Transport Controls
- **PKCE-Only Redemption:** `flowType: 'pkce'`, `detectSessionInUrl: false`; recovery relies strictly on SDK `redirectType === 'recovery'`, bound in `sessionStorage` to `{ userId, sessionId }`.
- **Origin-Pinned Axios (`apiClient.js`):** Captures `{ userId, sessionId, restaurantId }` synchronously at call time, validates JWT `sub` + `session_id`, and strips sensitive headers on untrusted origins.
- **Session-Bound Workspaces (`AuthContext`):** Both cross-account switches (`A → B`) and same-account replacements (`S1 → S2`) increment `sessionEpoch`, abort in-flight work, and scrub tenant state.
- **Minimal-Exposure Invite URLs (`/invite#token=...`):** Raw 256-bit tokens stay out of server/proxy logs and `Referer` headers; `AcceptInvitePage` moves tokens to `sessionStorage` and scrubs the URL bar.
- **Non-Trapping Dirty Guard (`useNavigationBlocker`):** Unsaved-change prompts never block logout, session replacement, membership revocation, or role downgrade.

</td>
<td width="50%" valign="top">

### 🗄️ Database &amp; API Controls
- **User-Scoped Default Execution:** Standard REST routes allocate per-request `createUserScopedClient(token)` clients with `SUPABASE_PUBLISHABLE_KEY` (`persistSession: false`), evaluating PostgreSQL RLS as `auth.uid()`.
- **Isolated `SUPABASE_SECRET_KEY` Factories:** `SUPABASE_SECRET_KEY` is strictly isolated in `backend/src/config/supabase.js` into two narrow server-only factories: `createMediaPublisherClient()` (used ONLY in `menuMedia.service.js` for verified `menu-images` uploads, read-back checks, guest signed URLs, and cleanup) and `createGuestGatewayClient()` (used ONLY in `guestQr.service.js` and `sockets/index.js` to call `service_role`-only `public.guest_*` RPCs after rate limiting and opaque token validation). Enforced by static hygiene tests in `backend/tests/menuMediaSecurity.test.js`.
- **Direct-Write Closure (M003–M005):** Direct `authenticated` `INSERT`/`UPDATE`/`DELETE` on `restaurant_members`, `restaurants`, and `menu_*` are revoked; all mutations flow through hardened `SECURITY DEFINER` RPCs.
- **11 Fail-Closed Internal Tables:** Onboarding, invitation, audit, and media quota/policy tables grant **zero** privileges to `PUBLIC`, `anon`, or `authenticated`.
- **Authoritative Account Eligibility:** Staff, settings, and menu RPCs enforce `assert_eligible_auth_account` (`auth.users` exists, not deleted, not banned, email confirmed) **before and after acquiring locks**.
- **Privacy-Minimized Feeds:** Coworker lists and recent activity entries expose only display names, roles, and action codes — never emails, plaintext tokens, or hashes.

</td>
</tr>
</table>

---

## ✦ `SUPABASE_SECRET_KEY` Scope, Blast Radius &amp; Safeguards

`SUPABASE_SECRET_KEY` is a **project-wide Supabase `service_role` credential** that bypasses PostgreSQL Row Level Security and Supabase Storage policies across all tenants, tables, and buckets if compromised or invoked outside authorized workflows.

- **Blast Radius:** Any misuse or exposure grants unrestricted read/write access across every restaurant and bucket in the Supabase project (`auth.users` admin actions, all `public` tables, and `storage.objects`).
- **Backend &amp; Database Safeguards:**
  1. **Zero Frontend / Ordinary Route Exposure:** Absent from `frontend/` (`VITE_*`), never accepted from HTTP headers/params/body, never serialized in logs or API responses, and never used for standard user CRUD or `300s` signed-URL generation (`req.supabase` issues user-scoped signed URLs under `menu_images_select_admin`).
  2. **Strict File Isolation:** `SUPABASE_SECRET_KEY` / `createMediaPublisherClient()` stay isolated to `env.js`, `supabase.js`, and `menuMedia.service.js`; `createGuestGatewayClient()` stays isolated to `supabase.js`, `guestQr.service.js`, and `sockets/index.js` — enforced by offline static hygiene tests (`menuMediaSecurity.test.js`).
  3. **Layered Pre-Execution Authorization:** Every HTTP entrypoint to `menuMedia.service.js` runs behind `requireAuth` (JWT verified via `supabasePublic.auth.getUser`) → `requireActiveProfile` → `requireRestaurantRole(['owner', 'manager'])`. Actor identity (`req.authUser.id`) and tenant (`req.restaurantId`) derive exclusively from verified server context.
  4. **SQL-Side Actor &amp; Digest Enforcement:** The 4 `service_role`-only media lifecycle RPCs (`reserve_menu_item_media_upload`, `commit_menu_item_media_attachment`, `detach_menu_item_media`, `mark_menu_item_media_cleanup_state`) are revoked from `PUBLIC`, `anon`, and `authenticated` and call `internal_assert_menu_admin_actor` (`restaurants FOR UPDATE`, `auth.users`, `profiles`, `restaurant_members`, and `menu_items` ownership) before mutating state.
  5. **Stored Media SHA-256 Read-Back Verification:** After `sharp` re-encoding (`≤ 5 MB`, `≤ 1200×900` WebP, EXIF/GPS stripped) and Storage upload, `menuMedia.service.js` downloads the stored object back from `menu-images`, verifies exact byte length + SHA-256 equality against `optimized.sha256`, rolls back cleanly on any mismatch/error (`STORAGE_INTEGRITY_MISMATCH` / `STORAGE_VERIFICATION_FAILED`), and passes `p_verified_sha256` to `commit_menu_item_media_attachment` to match the reserved `content_sha256`.

---

## ✦ Role Hierarchy Permission Matrix

| Capability | Owner | Manager | Kitchen | Waiter |
| --- | :---: | :---: | :---: | :---: |
| View Dashboard Metrics (`/app/:id/overview`) | ✅ | ✅ *(read-only prefs)* | 🚫 `403` *(station card)* | 🚫 `403` *(station card)* |
| Update Restaurant Settings (`/app/:id/settings`) | ✅ | 🚫 `403` | 🚫 `403` | 🚫 `403` |
| View Team &amp; Invitations (`/app/:id/team`) | ✅ | ✅ | 🚫 `403` | 🚫 `403` |
| Invite / Revoke / Replace `manager` | ✅ | 🚫 `403` | 🚫 | 🚫 |
| Invite / Revoke / Replace `kitchen` or `waiter` | ✅ | ✅ | 🚫 | 🚫 |
| Promote / Demote `manager` ↔ `kitchen`/`waiter` | ✅ | 🚫 `403` | 🚫 | 🚫 |
| Change `kitchen` ↔ `waiter` role | ✅ | ✅ | 🚫 | 🚫 |
| Modify or Revoke `owner` Membership / `owner` Invite | 🚫 `403` | 🚫 `403` | 🚫 | 🚫 |
| Self-Leave via `leave_restaurant()` | ✅ *(if ≥ 2 owners)* | ✅ | ✅ | ✅ |

---

## ✦ Inactive Venue Semantics

Database RLS membership helpers intentionally allow active owners/staff to query membership so owners can recover an inactive venue and staff can always leave one:

| Operation Category | Allowed When `is_active = false`? | Enforcement Boundary |
| --- | :---: | --- |
| Operational modules (menus, tables, kitchen, waiter, billing) | 🚫 No (`403 RESTAURANT_INACTIVE`) | `requireRestaurantRole` (`allowInactiveRestaurant: false` default) |
| Owner recovery &amp; status inspection | ✅ Yes *(owners)* | Opt-in `{ allowInactiveRestaurant: true }` + `restaurants_select_member` |
| Venue reactivation (`false → true`) | ✅ Yes *(≥ 1 active owner)* | `trg_10_restaurants_guard_reactivation` (`ACTIVE_OWNER_REQUIRED`) |
| Staff voluntary departure (`leave_restaurant()`) | ✅ Yes *(except last owner)* | `trg_30_restaurant_members_last_owner` (`LAST_ACTIVE_OWNER_REQUIRED` on both active &amp; inactive venues) |

---

## ✦ PostgreSQL Concurrency & Lock Ordering

```mermaid
flowchart LR
    L1["1 · pg_advisory_xact_lock<br/>(per actor / account)"] --> L2["2 · Quota Tables<br/>(FOR UPDATE)"]
    L2 --> L3["3 · public.restaurants<br/>(FOR UPDATE)"]
    L3 --> L4["4 · restaurant_invitations<br/>(FOR UPDATE)"]
    L4 --> L5["5 · public.profiles<br/>(FOR UPDATE / trigger touch)"]
    L5 --> L6["6 · restaurant_members<br/>(+ audit log)"]
```

<details>
<summary><b>Trigger Serialization, Isolation Levels &amp; Quota Policies (M001–M004)</b></summary>

<br/>

1. **Last-Active-Owner Trigger (`trg_30_restaurant_members_last_owner`):** Runs `AFTER UPDATE OR DELETE`, touches parent `restaurants(id)` (`SET updated_at = now()`) to serialize concurrent owner removals under `READ COMMITTED` and trigger `40001` (`serialization_failure`) under `REPEATABLE READ`/`SERIALIZABLE`. Cleanly permits administrative `DELETE FROM restaurants` cascade when the parent row is `NOT FOUND`.
2. **Profile Deactivation Guard (`trg_10` + `trg_20`):** Blocks profile deactivation or deletion (including `auth.users` cascade) while active memberships exist (`ACTIVE_MEMBERSHIPS_EXIST`); `trg_20` touches `profiles(id)` on active membership inserts/reactivations for EvalPlanQual safety.
3. **Decoupled `settings_version` (Migration 004):** `update_restaurant_settings` locks `restaurants (FOR UPDATE)`, verifies authoritative `auth.users`/profile/owner post-lock, and enforces `settings_version` equality (`SETTINGS_VERSION_CONFLICT`) — completely immune to false conflicts from `restaurants.updated_at` concurrency touches.
4. **Onboarding Quotas (Migration 002):** `3` lifetime creations/account and `2` per `86400s` rolling window (`account_onboarding_quotas`, `restaurant_creation_ledger`, `onboarding_idempotency_keys`).
5. **Invitation Quotas &amp; Tokens (Migration 003):** `256`-bit random tokens (`gen_random_bytes(32)`), SHA-256 `token_hash` storage, `72h` expiration, max `25` pending per venue (`429`), max `10` creations per `3600s` rolling window per inviter (`429`).

</details>

---

## ✦ Mandatory Boundaries Before Private Real-Time &amp; Launch

> ⚠️ **Socket.IO Handshake-Only Boundary:** [`backend/src/sockets/index.js`](../backend/src/sockets/index.js) validates JWT + profile + membership at connection handshake only. **No sensitive private events** are transmitted yet. All 6 scenarios below are **mandatory** before private operational events in Phases 8–10.

<details open>
<summary><b>Six Mandatory Socket.IO Post-Handshake Controls</b></summary>

<br/>

| # | Gap Today | Required Before Private Events |
| :---: | --- | --- |
| `1` | Open sockets survive JWT expiration | Periodic server session/token revalidation + expiry eviction |
| `2` | Client `signOut()` doesn't kill server socket | Immediate `socket.disconnect()` + server user-socket eviction |
| `3` | Revoked / departed members keep rooms | Membership revocation &amp; `leave_restaurant` evict matching sockets |
| `4` | Deactivated profiles keep open sockets | Deactivation workflows sever all active `userId` sockets |
| `5` | Role changes keep old role rooms (`:kitchen`) | Real-time room reconciliation or forced re-auth |
| `6` | Workspace switches risk stale room subs | Client reconnect + server-side `socket.data` re-verification |

</details>

**Commercial Launch Gate Checklist:**
- Hosted Migrations `001`–`004`: ✅ **Deployed &amp; audited (`87/87 PASS, 0 FAIL`)** on `amwjxkvvnraoynzkyfta` (PostgreSQL `17.12`).
- Migration `005` (`20261215100000_menu_management_and_storage.sql`): ⏳ **Verified locally (`88/88` cumulative audit checks across all `55` M001–M005 functions, zero unexpected public/exposed-schema functions, negative audit regression suite, `8/8` `M005-C1..C8` concurrency, isolated `SUPABASE_SECRET_KEY` media publisher with negative authorization tests, direct `storage.objects` client `INSERT`/`DELETE` removed, `attached`-only `300s` signed URLs, `5 MB` / `1200×900` `sharp` WebP re-encoding + stored-object SHA-256 read-back verification, and `menu_currency_lock_version` `REPEATABLE READ` guard)**; pending hosted deployment approval.
- Custom SMTP provider &amp; production Auth Site URL / redirect allow-list / enumeration review: ⏳ Pending pre-launch.
- Legal Terms of Service &amp; Privacy Policy replacing provisional placeholder: ⏳ Pending pre-launch.
- Express-gated Guest QR ordering (`qr_code_token`, `session_token`, canonical `menu_items` pricing, rate limiting): ⏳ Phases 5–7.

---

<div align="center">

<sub>Built with warm stone, walnut, brass &amp; terracotta — **SmartServe** · Hospitality, engineered.</sub>

</div>
