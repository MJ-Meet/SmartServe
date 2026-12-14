# SmartServe — Security Architecture & Real-Time Authorization Requirements

This document tracks SmartServe's security controls and explicitly documents **mandatory real-time Socket.IO security requirements** that must be implemented before transmitting private restaurant events (such as live orders, kitchen displays, waiter floor alerts, or billing updates).

---

## 1. Current Security Controls (Implemented in Phase 1 / Migration 001 Foundation)

- **Database Tenant Isolation & Privileges:** `supabase/migrations/20261209095000_init_core_schema.sql` enforces Row Level Security (RLS) on `restaurants`, `profiles`, and `restaurant_members`, explicit least-privilege PostgreSQL grants (`anon` has zero access; `authenticated` `INSERT` on `restaurant_members` is column-restricted to `restaurant_id, user_id, role, is_active`), `postgres`-owned `SECURITY DEFINER` helpers with `SET search_path = ''`, owner/manager role hierarchy, multi-row and multi-isolation concurrency-safe last-active-owner protection (active & inactive venues), and profile deactivation/deletion protection while active memberships exist.
- **Stateless Backend Supabase Clients:** `backend/src/config/supabase.js` disables `persistSession`, `autoRefreshToken`, and `detectSessionInUrl` and creates a fresh user-scoped client per HTTP request or Socket.IO handshake using only `SUPABASE_PUBLISHABLE_KEY` + the caller's verified Bearer JWT.
- **Layered HTTP Middleware:** `requireAuth` (JWT only, supports onboarding) → `requireActiveProfile` → `requireRestaurantRole` (enforces `restaurants.is_active = true` by default on operational routes; recovery/reactivation routes opt in via `{ allowInactiveRestaurant: true }`).
- **Frontend Header Origin Protection:** `frontend/src/services/apiClient.js` restricts `Authorization` and `X-Restaurant-Id` strictly to SmartServe's trusted API origin, stripping both headers on external or protocol-relative URLs.
- **Secret Key Hygiene:** No `SUPABASE_SECRET_KEY` is present in Migration 001 application code or frontend `VITE_*` variables.

---

## 2. Socket.IO Post-Handshake Authorization Limitations (Mandatory Before Private Events)

Currently, `backend/src/sockets/index.js` authenticates staff Socket.IO connections **at initial handshake time only** (validating the Supabase Bearer JWT, active `public.profiles` row, and active `public.restaurant_members` role before joining `restaurant:{id}`, `:kitchen`, or `:waiter` rooms).

**Ongoing post-handshake authorization is NOT yet implemented.** The following six scenarios **MUST** be addressed before private restaurant events are broadcast over Socket.IO in Phases 3–4:

| # | Limitation | Current Behavior | Mandatory Requirement Before Private Real-Time Events |
| --- | --- | --- | --- |
| 1 | **JWT Expiration** | An already-connected socket remains connected and subscribed to rooms after its Supabase access JWT expires. | Implement periodic server-side session/token revalidation (e.g., client token-refresh handshake event + server timer disconnecting sockets whose JWT is expired or unrefreshed). |
| 2 | **User Logout** | Calling `supabase.auth.signOut()` on the client does not automatically disconnect an open Socket.IO connection on the server. | Frontend auth state listener must immediately call `socket.disconnect()` on `SIGNED_OUT`; backend logout/revocation hooks must evict active sockets for that `userId`. |
| 3 | **Membership Revocation** | Setting `restaurant_members.is_active = false` (or calling `leave_restaurant()`) blocks *new* connections/reconnects, but does not disconnect an *already-connected* socket in that restaurant's rooms. | Express membership-deactivation and `leave_restaurant` endpoints must immediately disconnect or evict matching sockets (`userId` + `restaurantId`) from all rooms for that restaurant. |
| 4 | **Profile Deactivation** | Setting `profiles.is_active = false` blocks new connections/reconnects, but does not sever existing open sockets. | Profile-deactivation admin workflows must immediately disconnect all active sockets belonging to `userId` across all restaurants. |
| 5 | **Role Changes** | Changing a staff member's role (e.g., `owner`/`manager` → `waiter`, or `kitchen` → `waiter`) does not remove an already-connected socket from its previous role room (e.g., `:kitchen`). | Role-change endpoints must reconcile room membership in real time (leave old role rooms, join newly permitted rooms) or force reconnect with fresh authorization. |
| 6 | **Stale Restaurant & Role Room Membership** | Switching the active restaurant workspace on the client without reconnecting leaves the socket subscribed to the previously authorized restaurant's rooms. | Workspace switches must cleanly disconnect and re-authenticate the socket for the newly selected `restaurantId`, and server-side socket handlers must re-verify `socket.data.restaurantId` & `socket.data.role` before honoring any staff action. |

---

## 3. Guest QR Ordering Security Boundary (Phases 3–4)

- Guest QR flows remain gated through Express (`/api/public/qr/...`) with zero anonymous database write policies.
- Express must validate `qr_code_token`, server-issued high-entropy `session_token`, canonical item prices from `public.menu_items`, and apply per-IP / per-session rate limiting before writing orders or joining guest table rooms (`restaurant:{id}:table:{tableId}`).

---

## 4. Inactive Restaurant Authorization Semantics

Database RLS helpers (`is_restaurant_member`, `has_restaurant_role`, `is_restaurant_admin`, `is_restaurant_owner`) intentionally do **not** filter by `restaurants.is_active = true`, so owners never get locked out of recovering or reactivating an inactive venue and staff are never prevented from leaving an inactive venue. Operational restrictions are enforced at the appropriate operational boundary:

| Operation Category | Allowed When `restaurants.is_active = false`? | Enforcement Boundary |
| --- | --- | --- |
| **Active restaurant operations** (menus, tables, kitchen, waiter, inventory, billing) | **No** (`403 RESTAURANT_INACTIVE`) | `requireRestaurantRole(roles)` defaults to `{ allowInactiveRestaurant: false }` and verifies `restaurants.is_active === true` under RLS. Future Phase 3–5 operational table RLS policies will also require `restaurants.is_active = true` for operational writes. |
| **Administrative recovery & venue settings** (viewing venue status, updating owner settings, managing staff) | **Yes (owners)** | Owner recovery/admin routes opt in via `requireRestaurantRole(['owner'], { allowInactiveRestaurant: true })`; DB RLS `restaurants_select_member` / `restaurants_update_owner` permit active owners. |
| **Restaurant reactivation** (`is_active: false -> true`) | **Yes (active owner only)** | `restaurants_update_owner` RLS + `trg_10_restaurants_guard_reactivation` (`ACTIVE_OWNER_REQUIRED`). |
| **Staff voluntary offboarding** (`leave_restaurant()`) | **Yes (except last active owner)** | `leave_restaurant()` allows any non-last-owner to leave an active or inactive restaurant; `trg_30_restaurant_members_last_owner` blocks the last active owner on **both** active and inactive venues (`LAST_ACTIVE_OWNER_REQUIRED`). |
| **Future customer QR ordering** (Phases 3–4) | **No** | Express `/api/public/qr/...` validates `restaurants.is_active = true` before creating dining sessions, orders, or service requests (plus DB check/trigger in Migrations 002–003). |

---

## 5. PostgreSQL Concurrency, Lock Ordering & Isolation Semantics

1. **Last-Active-Owner Protection (`trg_30_restaurant_members_last_owner`):**
   - Runs **`AFTER UPDATE OR DELETE FOR EACH ROW`** to verify the post-modification active owner count directly against the updated table state (note: while PostgreSQL documentation states row-level `BEFORE` trigger SQL can observe rows modified earlier in the same outer command, `AFTER UPDATE OR DELETE` is retained for explicit post-statement clarity and deterministic verification).
   - Touches the parent venue row via `UPDATE public.restaurants SET updated_at = now() WHERE id = OLD.restaurant_id`. Producing a new tuple version serializes concurrent owner removals under `READ COMMITTED` **and** causes PostgreSQL to abort stale-snapshot write-skew with `40001` (`serialization_failure`) under `REPEATABLE READ` / `SERIALIZABLE`.
   - When an authorized admin runs `DELETE FROM public.restaurants`, the parent row is `NOT FOUND`, allowing `ON DELETE CASCADE` to clean up memberships cleanly.
2. **Profile Lifecycle Protection (`trg_20_restaurant_members_validate_target_profile` & `trg_10_profiles_block_with_active_memberships`):**
   - `trg_20` touches `UPDATE public.profiles SET updated_at = now() WHERE id = NEW.user_id RETURNING is_active` on active membership `INSERT` or reactivation (`false -> true`). Producing a new tuple version ensures concurrent `UPDATE public.profiles SET is_active = false` or `DELETE FROM public.profiles` (including `auth.users` cascade) re-evaluates `trg_10_profiles_block_with_active_memberships` via EvalPlanQual under `READ COMMITTED` and raises `40001` under `REPEATABLE READ` / `SERIALIZABLE`.
   - `trg_10_profiles_block_with_active_memberships` remains `BEFORE UPDATE OF is_active OR DELETE` so it blocks `DELETE` *before* PostgreSQL's `AFTER DELETE` `ON DELETE CASCADE` constraint trigger can remove active `restaurant_members` rows.
3. **Lock Order & Conflict Normalization:**
   - `leave_restaurant()` checks active profile and active membership *before* acquiring `FOR UPDATE` on `public.restaurants(id)` (eliminating cross-tenant lock contention and existence oracles), then locks `restaurants` → `restaurant_members` (top-down, matching `DELETE FROM public.restaurants`).
   - Direct `UPDATE restaurant_members` acquires `restaurant_members` before `trg_30` touches `restaurants`; a rare race against administrative `DELETE FROM restaurants` is resolved safely by PostgreSQL's deadlock detector (`40P01`).
   - `backend/src/middleware/errorHandler.js` maps both `40P01` (deadlock) and `40001` (serialization failure) to `409 CONCURRENT_MODIFICATION` without unsafe automatic server retries.

---

## 6. Security Boundaries & Public-Launch Requirements (Phase 2.2+)

- **Frontend Recovery-Session Gating vs. Server Authority:** SmartServe uses PKCE-only callback redemption (`flowType: 'pkce'`, `detectSessionInUrl: false`), trusts strictly the SDK's PKCE verifier-bound `redirectType === 'recovery'` (never URL query parameters), and binds verified recovery state in `sessionStorage` to the session's `{ userId, sessionId }` pair (never storing tokens). Ordinary sessions for the same user cannot inherit an old recovery marker, and recovery sessions are redirected away from `/account` and `/onboarding` until completed or canceled. **Important:** This remains a client-side UX boundary — Supabase recovery sessions carry a standard `authenticated` access JWT, so backend authorization and PostgreSQL RLS do **not** treat recovery JWTs differently from ordinary authenticated JWTs.
- **Database-Layer Onboarding Quotas & Idempotency (Migration 002 — `20261210103000_onboarding_quotas_idempotency.sql`):**
  - Replaces the legacy 15-argument `onboard_restaurant_owner` RPC (dropped to prevent legacy bypass and PostgREST overload ambiguity) with a single hardened 16-argument `onboard_restaurant_owner(p_request_id uuid, ...)` RPC owned by `postgres` (`SECURITY DEFINER`, `SET search_path = ''`, granted only to `authenticated`).
  - Enforces provisional configurable creation quotas inside the PostgreSQL transaction (`3` lifetime successful creations per account; `2` per rolling 24-hour window) via `public.onboarding_policy_settings`, `public.account_onboarding_quotas`, and `public.restaurant_creation_ledger` (all RLS-enabled with zero `PUBLIC`/`anon`/`authenticated` privileges). Leaving, transferring, or deleting a restaurant sets `restaurant_id = NULL` on the ledger without resetting creation quotas; failed transactions roll back cleanly and consume zero quota.
  - Enforces account-scoped idempotency via `public.onboarding_idempotency_keys` storing ONLY `(user_id, request_id, payload_hash, restaurant_id, created_at)` (zero duplicated PII). Replays re-verify account eligibility and active membership authorization before returning live data; revoked-membership replays return `42501 / ONBOARDING_REPLAY_UNAUTHORIZED`, deleted-restaurant replays return `P0001 / ONBOARDING_RESTAURANT_DELETED` (`410`), and conflicting payloads return `P0001 / IDEMPOTENCY_KEY_CONFLICT` (`409`).
  - **Lock ordering:** Per-account advisory xact lock → `public.account_onboarding_quotas (FOR UPDATE)` → `public.profiles (FOR UPDATE)` → new `restaurants` & `restaurant_members` inserts — cycle-free with Migration 001 triggers and write-skew safe under `READ COMMITTED`, `REPEATABLE READ`, and `SERIALIZABLE`.
  - **Historical upgrade & privacy retention policy:** Pre-Migration-002 restaurants have no authoritative `created_by` column and are intentionally not backfilled with guessed creator identities. Quota/ledger/idempotency rows cascade on `auth.users` deletion (`ON DELETE CASCADE`) to honor account-deletion requests; any future post-deletion anti-abuse retention requires a dedicated privacy-reviewed non-PII billing or salted-hash design.
- **Preserved Public-Launch Requirements (Before Public Release):**
  1. Hosted Supabase Auth configuration (production Site URL, redirect allow-list, confirmation settings).
  2. Custom SMTP provider (replacing Supabase built-in development mail).
  3. Formally reviewed Terms of Service and Privacy Policy (replacing the provisional pre-launch acknowledgement).
  4. Provider-level account enumeration review on Supabase Auth endpoints.
  5. Deployment of Migration 002 (`20261210103000_onboarding_quotas_idempotency.sql`) to the hosted Supabase project following independent review and explicit approval.
- **Invited-Staff Profile Provisioning (Phase 2.3):** `authenticated` intentionally has **no** direct `INSERT` privilege on `public.profiles`. Phase 2.3 staff invitations will introduce `public.restaurant_invitations` and an atomic `SECURITY DEFINER` `accept_restaurant_invitation(...)` RPC without requiring staff to call `onboard_restaurant_owner()`.


---

## Phase 2.3 — Multi-Restaurant Workspace Isolation & Client Security

- **Server-Verified Workspace Context:** Entering `/app/:restaurantId/overview` always verifies active membership, role, and operational status via `GET /api/restaurants/current` using the caller's Bearer JWT and PostgreSQL RLS. Client-side `localStorage` stores ONLY `{ userId, restaurantId }` (`smartserve_last_workspace_pref`) as a convenience preference and is never treated as authorization state.
- **Initiation-Time Request Binding (`apiClient.js` & `tenantApiClient.js`):** All Axios methods synchronously capture the initiating authenticated identity (`{ userId, sessionId }`) and active restaurant UUID at call time before Axios enters its async interceptor chain. Requests initiated under Restaurant A cannot be retargeted to Restaurant B during async token retrieval, requests initiated under User A fail closed (`AUTH_IDENTITY_CHANGED`) if the account or session changes or JWT `sub` mismatches, and `createTenantApiClient` cancels in-flight requests via `AbortController` and discards stale responses (`WORKSPACE_CHANGED`) across workspace switches.
- **Strict Configured-Origin Protection:** `isTrustedApiTarget()` validates both `config.url` and any caller-supplied `config.baseURL` against SmartServe's configured API origin, stripping `Authorization`, `X-Restaurant-Id`, and `Idempotency-Key` on untrusted origins.
- **Socket.IO Continuous Authorization Note:** `AppContext` provides `registerWorkspaceSocketCleanup()` so future workspace socket listeners are torn down immediately on workspace switch, revocation, or logout. Existing handshake-only Socket.IO authentication does not yet provide continuous post-handshake authorization and must be extended before private operational events are introduced in Phase 4.

---

## Phase 2.3.1 & Phase 2.4 — Session Binding, Staff Invitations & Permission Security

### 1. Session-Bound Tenant Isolation (Phase 2.3.1)
- Both cross-account switches (`User A -> User B`) and same-account session replacements (`S1 -> S2`) synchronously clear active workspace authorization, cancel in-flight workspace requests, clear tenant headers, and run registered workspace socket cleanup callbacks.
- Same-session token refreshes (`TOKEN_REFRESHED` with unchanged `sessionId`) preserve valid workspace context and in-flight work.
- All Axios call forms (`apiClient(config)` and shorthand methods) bind initiating `{ userId, sessionId, restaurantId }` before async token lookup, verify JWT `sub` and `session_id` on both automatic and explicit `Authorization` headers, and fail closed (`AUTH_IDENTITY_CHANGED`) on mismatch or unauthorized sign-out-to-sign-in transitions.

### 2. Staff Invitation Lifecycle & Token Security (Migration 003)
- **Token Generation & Storage:** Invitations generate 256-bit cryptographically random tokens (`extensions.gen_random_bytes(32)`, base64url encoded). Only the SHA-256 hex digest (`token_hash`) is stored in `public.restaurant_invitations`; the plaintext token is returned once by `create_restaurant_invitation(uuid, text, text)` / `replace_restaurant_invitation(uuid, uuid)` and is never persisted or logged.
- **Minimal-Exposure URL-Fragment Transport & Browser Hygiene:** Generated shareable links use **URL-fragment transport** (`/invite#token=<raw_token>`), so raw tokens are never sent in HTTP requests, reverse-proxy/CDN/hosting access logs, or `Referer` headers (legacy `/invite/:token` links remain backward-compatible and are immediately scrubbed). Upon landing, `AcceptInvitePage.jsx` moves the token into tab-scoped `sessionStorage` (`smartserve_pending_invite_token`) and scrubs the address bar to `/invite` via `window.history.replaceState`; `index.html` also enforces `<meta name="referrer" content="strict-origin" />`. Tokens are cleared strictly via ownership-checked `clearPendingInvitationTokenIfMatches()` upon acceptance or terminal rejection so aborted requests can never wipe a newer invitation token.
- **Session-Bound Acceptance Isolation & Reload Recovery:** `AcceptInvitePage.jsx` binds acceptance and `/api/me` verification to `{ userId, sessionId, sessionEpoch, opGen, AbortController }`. Both `User A → User B` transitions and same-account `S1 → S2` session replacements abort in-flight requests and wipe `acceptedResult`, while same-session token refreshes preserve valid state. Post-acceptance verification requires the newly joined active membership to actually appear in `/api/me` (`hasConfirmedActiveMembership`). After acceptance, a minimal non-secret session-bound receipt (`smartserve_recent_invite_accept`, containing zero tokens) allows browser refresh to re-verify live membership via `/api/me` without re-posting `/api/invitations/accept`. **Remaining limitation:** `sessionStorage` continuation is intentionally tab-scoped; closing the browser tab before finishing sign-in/signup requires reopening the invitation link.
- **Authoritative Auth Eligibility Across All 8 Staff RPCs:** Every authenticated staff RPC enforces `public.assert_eligible_auth_account(auth.uid(), true)` (`auth.users` exists, `deleted_at IS NULL`, `banned_until` not active, `email_confirmed_at IS NOT NULL`), and all mutating RPCs re-verify authoritative `auth.users`, `profiles.is_active`, and active membership **after acquiring row locks**. `accept_restaurant_invitation(text)` additionally verifies the inviter's live `auth.users` eligibility, active profile, and role authority at decision time.
- **Expiration Policy:** Invitations expire after **72 hours** (`default_expiry_hours = 72` in `public.staff_invitation_policy_settings`). Expired invitations cannot be accepted (`410 INVITATION_EXPIRED`); reinviting or replacing marks the expired row `superseded_at = now()` and mints a fresh token.
- **Quota & Rate-Limit Policy:** Enforced inside PostgreSQL transactions via `public.staff_invitation_policy_settings` and `public.staff_invitation_inviter_quotas`:
  - Maximum **25** active pending (unexpired, unaccepted, unrevoked, unsuperseded) invitations per restaurant (`429 RESTAURANT_INVITATION_QUOTA_EXCEEDED`).
  - Maximum **10** invitation creations/replacements per inviter per rolling **60-minute** window (`429 INVITER_INVITATION_QUOTA_EXCEEDED`).
- **Existing-Member & Revocation Behavior:**
  - Inviting or replacing an invitation for an email already holding an active membership in the same restaurant fails with `409 ALREADY_RESTAURANT_MEMBER`; accepting an invitation while already an active member also returns `409 ALREADY_RESTAURANT_MEMBER` without overwriting the existing role.
  - Previously accepted invitations **cannot** reactivate a later-revoked membership (`409 INVITATION_ALREADY_ACCEPTED`); revoked members require a brand-new authorized invitation.
  - Revoking a member (`revoke_restaurant_member`) sets `is_active = false` only for that restaurant without affecting memberships in other restaurants, and never permits revoking an `owner` or self-revocation (voluntary departure uses `leave_restaurant`).
  - Direct table-level AND column-level `INSERT`/`UPDATE`/`DELETE` privileges on `public.restaurant_members` are explicitly revoked from `PUBLIC`, `anon`, and `authenticated` in Migration 003; all staff mutations must pass through audited `SECURITY DEFINER` RPCs.

### 3. Role Hierarchy Permission Matrix

| Capability | Owner | Manager | Kitchen | Waiter |
| --- | :---: | :---: | :---: | :---: |
| View Team & Invitations (`/app/:id/team`) | Yes | Yes | No (`403`) | No (`403`) |
| Invite `owner` | No (`400/403`) | No (`403`) | No | No |
| Invite `manager` | Yes | No (`403`) | No | No |
| Invite `kitchen` / `waiter` | Yes | Yes | No | No |
| Revoke / Replace `manager` invitation | Yes | No (`403`) | No | No |
| Revoke / Replace `kitchen` / `waiter` invitation | Yes | Yes | No | No |
| Promote/demote `manager` ↔ `kitchen`/`waiter` | Yes | No (`403`) | No | No |
| Change `kitchen` ↔ `waiter` role | Yes | Yes | No | No |
| Modify or revoke an `owner` membership | No (`403`) | No (`403`) | No | No |
| Revoke `manager` membership | Yes | No (`403`) | No | No |
| Revoke `kitchen` / `waiter` membership | Yes | Yes | No | No |
| Self-leave via `leave_restaurant()` | Yes (if ≥2 active owners) | Yes | Yes | Yes |

### 4. Concurrency Strategy (Migration 003)
- **Consistent Lock Ordering:** Per-inviter transactional advisory lock (`pg_advisory_xact_lock`) → `public.staff_invitation_inviter_quotas` (`FOR UPDATE`) → `public.restaurants (FOR UPDATE)` → `public.restaurant_invitations (FOR UPDATE)` → `public.profiles` → `public.restaurant_members`. This top-down order is deadlock-free with Migration 001 and Migration 002 triggers and prevents double-acceptance, quota bypass, duplicate open invitations, and revoke-vs-accept races across `READ COMMITTED`, `REPEATABLE READ`, and `SERIALIZABLE`.
- **Concurrent First-Time Profile Provisioning:** `accept_restaurant_invitation` provisions missing profiles using `INSERT INTO public.profiles (...) ON CONFLICT (id) DO NOTHING`, ensuring clean first-time provisioning alongside concurrent onboarding without orphan rows.

### 5. Hosted Deployment Status & Phase 3 Owner Dashboard / Settings Hardening

- **Migration 003 Status:** Applied and verified on hosted development project `amwjxkvvnraoynzkyfta` (Phase 2.4.2).
- **Phase 3 Database-Boundary Enforcement (Migration 004 — Pending Independent Review; NOT YET APPLIED to Hosted):**
  - Direct table-level AND column-level `UPDATE` privileges on `public.restaurants` are revoked from `PUBLIC`, `anon`, and `authenticated`, and `restaurants_update_owner` is dropped. All restaurant business profile and operational preference updates must execute through `public.update_restaurant_settings(...)` via the caller's user-scoped JWT client.
  - Immutable attributes (`id`, `slug`, `is_active`, `created_at`) cannot be mutated via `PATCH /api/restaurants/settings` or direct PostgREST `UPDATE`.
  - **Phase 3 Permission Matrix:**
    - `GET /api/restaurants/dashboard` (`get_restaurant_dashboard_summary`): `owner` and `manager` only (`kitchen` and `waiter` receive `403 FORBIDDEN` at both Express middleware and PostgreSQL RPC layers).
    - `PATCH /api/restaurants/settings` (`update_restaurant_settings`): `owner` only (`manager`, `kitchen`, and `waiter` receive `403 FORBIDDEN` at both Express middleware and PostgreSQL RPC layers).
  - **Optimistic Concurrency & Lock Ordering:** `update_restaurant_settings` locks `public.restaurants (FOR UPDATE)` → verifies `auth.users` / `profiles` / `restaurant_members` post-lock → compares `settings_version`, matching the top-down lock order of Migrations 001–003 so concurrent staff/invitation activity cannot deadlock or cause false conflicts.
  - **Privacy-Minimized Recent Activity:** Dashboard activity feeds return only action codes, timestamps, roles, and display names — zero recipient emails, plaintext invitation tokens, or token hashes.
  - **Frontend Session & Tenant Isolation:** `WorkspaceOverviewPage` and `RestaurantSettingsPage` abort in-flight loads/saves and wipe state on restaurant switches (`restaurantId`), logout, role downgrades, and same-account session replacements (`sessionEpoch`), while guarding dirty edits via `beforeunload` and an in-app confirmation dialog.
- **Migration 004 Deployment Gate (NOT YET APPLIED TO HOSTED `amwjxkvvnraoynzkyfta`):**
  1. Complete independent Phase 3 review and approve Migration 004 SHA-256.
  2. Verify `npx supabase@3.5.0 migration list --linked` shows only Migrations 001–003 applied and `20261214100000_owner_dashboard_and_settings.sql` as the sole pending migration.
  3. Run `npx supabase@3.5.0 db push --dry-run`, apply via `npx supabase@3.5.0 db push`, and execute `supabase/verification/004_post_migration_audit.sql` confirming 0 `FAIL` rows.
- **Outstanding Commercial Launch Requirements:**
  1. Custom SMTP provider for production auth emails and automated staff invitation email delivery.
  2. Production Supabase Auth Site URL, redirect allow-lists, and provider-level account enumeration review.
  3. Formally reviewed Terms of Service and Privacy Policy.
  4. Continuous post-handshake Socket.IO authorization (revalidation on token expiry, logout, role change, profile deactivation, and membership revocation) before Phase 4 private real-time events.
  5. Owner transfer / multi-owner appointment UX if required post-Phase 3.
