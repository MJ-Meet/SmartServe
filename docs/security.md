# SmartServe — Security Architecture & Real-Time Authorization Requirements

This document tracks SmartServe's security controls and explicitly documents **mandatory real-time Socket.IO security requirements** that must be implemented before transmitting private restaurant events (such as live orders, kitchen displays, waiter floor alerts, or billing updates).

---

## 1. Current Security Controls (Implemented in Phase 1 / Migration 001 Foundation)

- **Database Tenant Isolation & Privileges:** `supabase/migrations/20261209095000_init_core_schema.sql` enforces Row Level Security (RLS) on `restaurants`, `profiles`, and `restaurant_members`, explicit least-privilege PostgreSQL grants (`anon` has zero access), `postgres`-owned `SECURITY DEFINER` helpers with `SET search_path = ''`, owner/manager role hierarchy, concurrency-safe last-active-owner protection (active & inactive venues), and profile deactivation/deletion protection while active memberships exist.
- **Stateless Backend Supabase Clients:** `backend/src/config/supabase.js` disables `persistSession`, `autoRefreshToken`, and `detectSessionInUrl` and creates a fresh user-scoped client per HTTP request or Socket.IO handshake using only `SUPABASE_PUBLISHABLE_KEY` + the caller's verified Bearer JWT.
- **Layered HTTP Middleware:** `requireAuth` (JWT only, supports onboarding) → `requireActiveProfile` → `requireRestaurantRole`.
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
