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

## 6. Future Security Boundaries (Phase 2.2+)

- **Frontend Recovery-Session Gating vs. Server Authority:** SmartServe uses PKCE-only callback redemption (`flowType: 'pkce'`, `detectSessionInUrl: false`), trusts strictly the SDK's PKCE verifier-bound `redirectType === 'recovery'` (never URL query parameters), and binds verified recovery state in `sessionStorage` to the session's `{ userId, sessionId }` pair (never storing tokens). Ordinary sessions for the same user cannot inherit an old recovery marker, and recovery sessions are redirected away from `/account` until completed or canceled. **Important:** This remains a client-side UX boundary — Supabase recovery sessions carry a standard `authenticated` access JWT, so backend authorization and PostgreSQL RLS do **not** treat recovery JWTs differently from ordinary authenticated JWTs.
- **Public-Launch Legal Documents Blocker:** Registration currently uses a provisional development acknowledgement placeholder for Terms of Service and Privacy Policy. Formally reviewed legal documents must be published and linked prior to public launch.
- **Onboarding Abuse & Quota Controls (Direct RPC Threat Model):** `public.onboard_restaurant_owner(...)` is directly executable by any confirmed `authenticated` user through the Supabase Data API without passing through Express. **Express-only rate limiting cannot protect directly accessible Supabase RPCs**, because a caller with a valid Supabase Auth JWT can invoke `/rest/v1/rpc/onboard_restaurant_owner` directly. Before public registration is enabled (Phase 2.2+), onboarding abuse protection (such as per-owner venue quotas, cooldown windows, or entitlement checks) **must be enforced at the database layer inside the RPC** (or direct `authenticated` execution must be restricted behind an approved server/edge boundary) in addition to Supabase Auth signup throttling and Express rate limiting.
- **Invited-Staff Profile Provisioning (Without Creating a Restaurant):** `authenticated` intentionally has **no** direct `INSERT` privilege on `public.profiles` (preventing spoofed `is_active`/`last_login_at` or orphaned spam profiles). In Phase 2.2, staff invitations will introduce a `public.restaurant_invitations` table and an atomic `SECURITY DEFINER` `accept_restaurant_invitation(p_token, p_full_name, p_phone)` RPC owned by `postgres` that validates the caller's confirmed `auth.users` email matches the pending invitation, creates or updates `public.profiles` for `auth.uid()`, and inserts the invited `restaurant_members` row — without requiring staff to call `onboard_restaurant_owner()`.
