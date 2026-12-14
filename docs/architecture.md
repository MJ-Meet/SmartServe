# SmartServe — System Architecture

This document describes SmartServe's multi-restaurant architecture built on **React + Vite**, **Node.js + Express + Socket.IO**, and **Supabase PostgreSQL + Supabase Auth**.

---

## 1. High-Level System Overview

```text
                        ┌──────────────────────────────────────────────┐
                        │           SmartServe Web Frontend            │
                        │        (React + Vite + Tailwind CSS)         │
                        │                                              │
                        │  • Direct Supabase Auth (@supabase/supabase-js)
                        │  • Axios (Bearer JWT + X-Restaurant-Id)      │
                        └─────────┬───────────────┬──────────────┬─────┘
                                  │               │              │
                     Supabase Auth│   REST (Axios)│   Socket.IO  │
                   (Publishable)  │  (Bearer JWT) │  (Bearer JWT)│
                                  ▼               ▼              ▼
                        ┌─────────────────┐  ┌─────────────────────────────┐
                        │  Supabase Auth  │  │  SmartServe Express Backend │
                        │  (auth.users)   │◄─┤  requireAuth                │
                        └────────┬────────┘  │  → requireActiveProfile     │
                                 │           │  → requireRestaurantRole    │
                                 │           │  → User-Scoped Supabase     │
                                 │           │    Client (RLS enforced)    │
                                 │           └──────────────┬──────────────┘
                                 │                          │ PostgREST + JWT
                                 ▼                          ▼
                        ┌──────────────────────────────────────────────────┐
                        │               Supabase PostgreSQL                │
                        │  public.restaurants · public.profiles            │
                        │  public.restaurant_members (+ RLS & Triggers)    │
                        └──────────────────────────────────────────────────┘
```

---

## 2. Monorepo Separation of Concerns

### Database (`supabase/`)
- `migrations/20261209095000_init_core_schema.sql` — One-time forward PostgreSQL migration creating core tables, triggers, hardened `SECURITY DEFINER` helpers/RPCs, explicit privileges, RLS policies, and pre-commit assertions.
- `verification/001_post_migration_audit.sql` — Standalone read-only audit queries verifying exact function signatures (`to_regprocedure()`), `postgres` ownership, empty `search_path`, `PUBLIC` ACL absence (`aclexplode()`), and RLS enablement.

### Backend (`backend/src/`)
| Directory | Responsibility |
| --- | --- |
| `config/` | Environment parsing (`env.js`), stateless Supabase client factory & health probe (`supabase.js`), and CORS policy (`cors.js`). |
| `middleware/` | Layered auth/tenant middleware (`requireAuth.js`, `requireActiveProfile.js`, `requireRestaurantRole.js`), request logger, 404 handler, and centralized PostgreSQL/Supabase error handler (`errorHandler.js`). |
| `routes/` | Express routers mounting feature endpoints (`/api/health`). |
| `controllers/` | Thin HTTP adapters calling services and formatting responses. |
| `services/` | Domain logic and health snapshot aggregation. |
| `sockets/` | Socket.IO gateway with JWT + active profile + active membership handshake verification and tenant room isolation. |
| `utils/` | Shared primitives (`AppError`, `asyncHandler`, `apiResponse`). |

### Frontend (`frontend/src/`)
| Directory | Responsibility |
| --- | --- |
| `services/` | `supabaseClient.js` (publishable key only), `apiClient.js` (Axios Bearer JWT + synchronous `X-Restaurant-Id` interceptor), and `healthService.js`. |
| `context/` | `AppContext.jsx` managing live health telemetry and synchronous `activeRestaurantIdRef` registration with `apiClient.js` (zero circular imports, zero stale tenant headers). |
| `layouts/`, `pages/`, `components/`, `hooks/`, `utils/`, `assets/` | Reusable UI shell, landing sections, and formatting utilities. |

---

## 3. Authentication, User-Scoped Clients & Middleware Separation

1. **Direct Supabase Auth in React:** The frontend authenticates directly against Supabase Auth using `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` (never a secret key).
2. **Stateless Backend Clients (`backend/src/config/supabase.js`):**
   - Every backend client configures `{ persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }` so auth state can never leak between requests.
   - `supabasePublic` is used strictly for stateless `auth.getUser(token)` verification.
   - `createUserScopedClient(token)` allocates a fresh client per authenticated request with `Authorization: Bearer <token>` and `SUPABASE_PUBLISHABLE_KEY`, ensuring PostgreSQL RLS runs as the verified caller (`auth.uid()`).
   - **No `SUPABASE_SECRET_KEY` is used in Migration 001**; future privileged server workflows (such as staff admin provisioning or Express-gated guest QR ordering) will isolate secret-key usage to explicitly audited server paths.
3. **Three-Layer Middleware Pipeline:**
   - `requireAuth` — Validates Bearer JWT and attaches `req.authUser` + `req.supabase`. **Does not require `public.profiles`** so newly signed-up users can complete onboarding (`POST /api/onboarding/restaurant` → `onboard_restaurant_owner()`).
   - `requireActiveProfile` — Verifies an active `public.profiles` row via `req.supabase` (under RLS) for ordinary protected routes.
   - `requireRestaurantRole(allowedRoles)` — Validates `X-Restaurant-Id` UUID, verifies an active `public.restaurant_members` row via `req.supabase` (under RLS), and enforces role permissions (`owner`, `manager`, `kitchen`, `waiter`).

---

## 4. Multi-Tenant Isolation & Real-Time Operations

- **PostgreSQL Tenant & Privilege Defense-in-Depth:**
  - Every tenant table enforces RLS (`ENABLE ROW LEVEL SECURITY`) plus explicit `REVOKE ALL` / least-privilege column `GRANT`s (`anon` has zero access).
  - Multi-restaurant membership (`public.restaurant_members`) allows a user to hold distinct roles across multiple restaurants while isolating every query by `restaurant_id`.
- **Socket.IO Coexistence (`backend/src/sockets/index.js`):**
  - Socket.IO remains inside Express (keeping real-time operations off Supabase Realtime free-tier quotas).
  - Every staff socket handshake validates the Supabase Bearer JWT, active profile, and active membership in the requested `restaurantId` before joining `restaurant:{id}`, `:kitchen`, or `:waiter` rooms.
- **Guest QR Security (Phases 3–4):**
  - Guest ordering remains gated through Express with server-side `qr_code_token` and `session_token` validation, server-side pricing from `public.menu_items`, and rate limiting — with zero broad anonymous database write policies.

---

## 5. HTTP Request, Health & Error Lifecycle

1. Requests pass through `cors(corsOptions)` → JSON/URL-encoded parsers → `requestLogger` → matched route middleware.
2. `GET /api/health` performs a publishable-key reachability check against `${SUPABASE_URL}/auth/v1/health`, clearly separating API reachability (`apiStatus`) from PostgreSQL schema readiness (`schemaReady: null`, `schemaStatus: 'not_checked'`).
3. `errorHandler.js` normalizes Express `AppError` instances, deterministic PostgreSQL SQLSTATE codes (`23505`, `23503`, `23502`, `23514`, `22023`, `22P02`, `42501`, `40P01`, `40001`, `PGRST116`), cataloged `P0001` `HINT` domain codes, and a safe generic `400 DATABASE_RULE_VIOLATION` fallback without leaking raw SQL or secrets.

---

## 6. Verification & Deferred Security Boundaries (End of Phase 1)

- **Hosted Database Verified:** Applied `20261209095000_init_core_schema.sql` to linked project `amwjxkvvnraoynzkyfta` (PostgreSQL `17.12`); read-only 10-query audit (`supabase/verification/001_post_migration_audit.sql`) confirmed 0 FAIL rows across 15 functions, 8 triggers, 7 RLS policies, 31 column grants, 8 constraints, and 2 partial indexes.
- **Real Local Integration Verified:** Isolated local PostgreSQL 17 + GoTrue + PostgREST suites (`supabase/tests/`, `backend/tests/integration/`, `frontend/tests/integration/`) verified real JWT sessions, refresh rotation, full `requireAuth → requireActiveProfile → requireRestaurantRole → PostgreSQL RLS` chain, inactive-restaurant gating, multi-isolation concurrency (`READ COMMITTED`, `REPEATABLE READ`, `SERIALIZABLE`), transactional rollback, Socket.IO handshake room isolation, and Axios Bearer/tenant header switching & cross-origin stripping.
- **Mocked Unit Suites:** Offline regression suites (`backend/tests/*.test.js`, `frontend/tests/*.test.js`) verify middleware edge cases, error sanitization, CORS, health states, and UI SSR rendering without requiring Docker or network access.
- **Deferred Security Requirements:**
  1. Database-layer onboarding abuse/quota controls inside `onboard_restaurant_owner()` (Phase 2.2, via new forward migration).
  2. Atomic staff invitation acceptance RPC (`accept_restaurant_invitation()`) for provisioning `public.profiles` without creating a restaurant (Phase 2.3, via new forward migration).
  3. Socket.IO post-handshake token expiry, logout, membership revocation, profile deactivation, and role reconciliation (mandatory before private operational events in Phases 8–10; see `docs/security.md`).
  4. Express-gated guest QR tokens, session tokens, server-side pricing, and rate limiting (Phases 6–7).


---

## Phase 2.3 — Multi-Restaurant Workspace Shell Architecture

- **Canonical Frontend Routes:**
  - `/workspaces` (`WorkspacesPage`): Account-scoped workspace directory sourced from `GET /api/me` with active/inactive distinction, verified last-workspace resume, search/filtering, and onboarding entry points.
  - `/app/:restaurantId` → redirects to `/app/:restaurantId/overview`.
  - `/app/:restaurantId/overview` (`WorkspaceLayout` + `WorkspaceOverviewPage`): Permanent reusable protected application shell featuring a desktop collapsible sidebar, accessible keyboard-navigable `WorkspaceSwitcher`, role-aware grouped navigation (`owner`/`manager`, `kitchen`, `waiter`) with upcoming Phase 2.4–5 modules clearly labeled unavailable, and a responsive mobile/tablet slide-over drawer.
- **Reusable Tenant API Layer:** `frontend/src/services/tenantApiClient.js` (`createTenantApiClient`, `fetchCurrentRestaurantWorkspace`) works alongside `AppContext` (`verifyAndSelectWorkspace`, `clearWorkspace`, `workspaceGen`, `AbortController`, `registerWorkspaceSocketCleanup`) to guarantee zero cross-restaurant data flashing or stale response overwrites across future modules.

---

## Phase 2.3.1 & Phase 2.4 — Session-Bound Isolation & Staff Management

- **Session-Bound Workspace Isolation (Phase 2.3.1, commit `9d1ba56ebf31828d14cc5f80125cdff10b25543a`):**
  - `AuthContext` tracks both identity (`userId`) and session binding (`sessionId`, `sessionEpoch`), clearing verified workspace context, canceling in-flight requests, and running socket cleanup callbacks on both cross-account transitions (`User A -> User B`) and same-account session replacements (`S1 -> S2`), while preserving valid workspace state across same-session `TOKEN_REFRESHED` events.
  - `apiClient.js` wraps every Axios invocation path (including direct `apiClient(config)` calls via `Proxy`) to synchronously bind requests at initiation time to `{ userId, sessionId, restaurantId }`, validate JWT `sub` and `session_id` on both fetched and explicit `Authorization` headers, and prevent signed-out requests from acquiring a later user's session.
  - `tenantApiClient.js` composes caller and workspace `AbortSignal`s with deterministic listener cleanup and masks both stale resolved responses and stale rejections as `WORKSPACE_CHANGED`.
- **Staff Identity, Invitations & Permissions (Phase 2.4):**
  - **Team Management Shell Route:** `/app/:restaurantId/team` (`TeamPage`, visible and accessible only to `owner` and `manager`) provides team member listing, role updates, membership revocation, invitation creation (`InviteStaffModal`), pending invitation revocation, and expired invitation replacement.
  - **Invitation Acceptance Route:** `/invite#token=...` (canonical URL-fragment transport, keeping raw tokens out of HTTP server/proxy logs and `Referer` headers) and `/invite` (`AcceptInvitePage`, with backward-compatible scrubbing for legacy `/invite/:token` links) move the token transiently into tab-scoped `sessionStorage`, scrub the address bar to `/invite`, bind acceptance and `/api/me` membership confirmation to `{ userId, sessionId, sessionEpoch, opGen, AbortController }`, preserve the token across sign-in/sign-up/email-verification redirects (`AuthCallbackPage` and `RegisterPage`), and submit acceptance via `POST /api/invitations/accept` (`public.accept_restaurant_invitation(text)`).
  - **Database-Authoritative Enforcement:** Migration 003 (`supabase/migrations/20261213120000_staff_invitations_and_permissions.sql`) closes direct `authenticated` mutations on `public.restaurant_members` and routes all team listing, invitation lifecycle, role updates, and revocations through hardened `SECURITY DEFINER` RPCs executed via each caller's user-scoped Supabase JWT client.
  - **Socket.IO Security Boundary Preserved:** Handshake-only Socket.IO auth has not been expanded to carry private staff or operational events; continuous post-handshake membership, role, and session revalidation remains mandatory before Phase 4 private real-time events.
  - **Editorial Visual Assets:** Lightweight local WebP hospitality illustrations (`frontend/src/assets/illustrations/*.webp`, `43.97 kB` total, zero external runtime URLs or 3D engine overhead) are documented in `docs/creative-assets.md`.

---

## Phase 3 — Owner Dashboard, Restaurant Settings & Frontend Performance

- **Owner & Role-Aware Dashboard (`/app/:restaurantId/overview`):**
  - `WorkspaceOverviewPage.jsx` consumes `GET /api/restaurants/dashboard` (backed by Migration 004 `get_restaurant_dashboard_summary(uuid)`) for `owner` and `manager` roles: displaying verified active team counts by role, exact untruncated unexpired pending invitation count, profile completeness, operational readiness checklist (evaluated strictly on implemented capabilities, excluding unreleased Phase 4+ modules), business profile & operational preference summaries, quick actions, and a privacy-minimized recent administrative activity feed.
  - `manager` users see read-only operational preferences and zero owner-only Settings CTAs; `kitchen` and `waiter` users see restricted station readiness overviews and never invoke the administrative dashboard API.
- **Owner-Only Restaurant Administration (`/app/:restaurantId/settings`):**
  - `RestaurantSettingsPage.jsx` provides tabbed **Business Profile & Address** and **Operational Preferences** management (`currency`, IANA `timezone`, `taxRatePercent`), dirty-state detection, `beforeunload` + in-app confirmation unsaved-change protection, `409 SETTINGS_VERSION_CONFLICT` draft-preserving reconciliation, and strict tenant/session isolation (`restaurantId`, `sessionEpoch`, `AbortController`).
  - Sidebar navigation (`workspaceUtils.js`) exposes `Settings` exclusively to `owner`; `WorkspaceLayout.jsx` adds a top-bar breadcrumb (`Workspaces / {Restaurant} / {Section}`) and sticky desktop rail.
- **Frontend Bundle & Code-Splitting Optimization (`App.jsx`, `vite.config.js`, `RouteChunkBoundary.jsx`):**
  - Implemented `React.lazy()` + `<Suspense fallback={<RouteLoadingFallback />}>` + `RouteChunkBoundary` error recovery across all secondary/workspace routes (`WorkspaceLayout`, `WorkspaceOverviewPage`, `RestaurantSettingsPage`, `TeamPage`, `OnboardingPage`, `WorkspacesPage`, `AccountPage`, `AcceptInvitePage`, and auth screens), plus deterministic vendor splitting (`vendor-react`, `vendor-router`, `vendor-supabase`, `vendor-http`).
  - **Measured Production Build Improvement:** Eliminated Vite's `> 500 kB` chunk warning completely; app entry chunk dropped from **`749.40 kB` (`208.51 kB` gzip)** to **`103.24 kB` (`30.20 kB` gzip)**, and initial JS transferred for `/` dropped by **`171.14 kB` (`34.90 kB` gzip)** (`578.26 kB` / `173.61 kB` gzip across entry + cached vendor chunks) even after adding all Phase 3 screens.
- **Visual Assets Status:** All four Phase 3 hospitality 3D assets (`miniature-restaurant.webp`, `restaurant-administration.webp`, `operational-readiness.webp`, `smartserve-brand-object.webp` — `130.1 KiB` total) were modeled and Cycles-rendered in live **Blender 5.3.1** via `blender-mcp` (`.blend` masters stored in `design/blender/phase-3/`) and integrated into `ArchitecturalVisualFrame.jsx` and `RouteChunkBoundary.jsx` with explicit intrinsic dimensions (`CLS = 0`). Higgsfield CLI remains honestly documented as `BLOCKED` (`0` free credits) in `docs/creative-assets.md`.
