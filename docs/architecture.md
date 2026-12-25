<div align="center">

<img src="assets/brand-cloche.webp" alt="SmartServe terracotta cloche emblem" width="110" />

# ✦ System Architecture

### *Multi-tenant hospitality SaaS across React, Express, Socket.IO &amp; PostgreSQL 17.*

[🏠 Home](../README.md) · **Architecture** · [Database Schema](database-schema.md) · [API Docs](api-documentation.md) · [Security](security.md) · [Creative Assets](creative-assets.md) · [Blender 3D](../design/blender/phase-3/README.md) · [DB Tests](../supabase/tests/README.md)

<br/>

![Phase](https://img.shields.io/badge/PHASES_1--3_HOSTED-PHASES_4--7_LOCAL-C85A32?style=for-the-badge&labelColor=1A1714)
![Stack](https://img.shields.io/badge/REACT_18_+_EXPRESS-ESM-D4A86A?style=for-the-badge&labelColor=1A1714)
![Data](https://img.shields.io/badge/SUPABASE-POSTGRESQL_17_+_RLS-5A3D2B?style=for-the-badge&labelColor=1A1714)

</div>

---

## ✦ High-Level Request & Trust Flow

```mermaid
flowchart LR
    U["SmartServe Web App<br/>React 18 · Vite 6 · Data Router · Tailwind"] -- "PKCE Auth<br/>Publishable Key" --> A[("Supabase Auth<br/>auth.users")]
    U -- "REST (Axios)<br/>Bearer JWT + X-Restaurant-Id" --> B["Express Backend<br/>requireAuth -> requireActiveProfile -> requireRestaurantRole"]
    U -. "Socket.IO Handshake<br/>Bearer JWT + restaurantId" .-> S["Socket.IO Gateway<br/>Tenant & Role Rooms"]
    B -- "Per-Request User Client<br/>Publishable Key + Caller JWT" --> P[("PostgreSQL 17<br/>11 Tables · 31 Functions · 4 RLS Policies")]
    S -. "Auth Check" .-> P
    A -. "auth.uid()" .-> P
```

> **RLS-First Request Isolation:** Standard REST routes forward each caller's verified JWT inside a stateless per-request Supabase client (`createUserScopedClient`). Every normal tenant table query and user RPC runs inside PostgreSQL as `auth.uid()`. Project-wide `SUPABASE_SECRET_KEY` is strictly isolated into two purpose-built factories in `backend/src/config/supabase.js`: `createMediaPublisherClient()` (only in `menuMedia.service.js` for verified Storage publication/cleanup) and `createGuestGatewayClient()` (only in `guestQr.service.js` and `sockets/index.js` for rate-limited `service_role`-only `public.guest_*` RPCs).

---

## ✦ Monorepo Separation of Concerns

<table>
<tr>
<td width="50%" valign="top">

### ⚙️ Backend (`backend/src/`)
| Directory | Responsibility |
| --- | --- |
| `config/` | Env parsing (`env.js`), stateless Supabase client factory &amp; health probe (`supabase.js`), CORS policy (`cors.js`). |
| `middleware/` | `requireAuth`, `requireActiveProfile`, `requireRestaurantRole`, rate limiters, request logger, and `errorHandler.js`. |
| `routes/` | Express routers (`/api/health`, `/api/me`, `/api/restaurants/...`, `/api/invitations/...`). |
| `controllers/` | Thin HTTP adapters calling services and formatting standard envelopes. |
| `services/` | Domain logic (`me`, `onboarding`, `workspace`, `staff`, `dashboard`, `health`). |
| `sockets/` | Socket.IO gateway with handshake JWT + active profile + tenant room verification. |
| `utils/` | `AppError`, `asyncHandler`, `apiResponse`. |

</td>
<td width="50%" valign="top">

### 🎨 Frontend (`frontend/src/`)
| Directory | Responsibility |
| --- | --- |
| `services/` | `supabaseClient.js` (publishable key), `apiClient.js` (initiation-bound Bearer JWT + `X-Restaurant-Id`), `tenantApiClient.js` (scoped `AbortController`), feature services. |
| `context/` | `AuthContext.jsx` (identity + `sessionEpoch` tracking) and `AppContext.jsx` (verified workspace state + sync ref). |
| `hooks/` | `useNavigationBlocker.js` (React Router v7 `useBlocker` unsaved-change protection). |
| `layouts/` | `MainLayout.jsx`, `AuthLayout.jsx`, `WorkspaceLayout.jsx` (collapsible sidebar, switcher, sticky rail, breadcrumbs). |
| `pages/` | Auth flows, onboarding wizard, workspaces directory, owner/manager dashboard, team &amp; invitations, owner settings. |
| `components/` | Route guards, `RouteChunkBoundary`, `ArchitecturalVisualFrame`, shared UI primitives. |

</td>
</tr>
</table>

### 🗄️ Database (`supabase/`)
- **`migrations/`** — Four applied, immutable hosted migrations (`001`–`004`) plus two locally verified pending forward migrations (`005` Menu/Storage and `006` Tables/QR/Orders/KDS/Waiter; `27` tables, `74` cumulative functions).
- **`verification/`** — Read-only catalog audit suites (`001`–`006_post_migration_audit.sql`; `117/117 PASS` on cumulative M006 local schema).
- **`tests/`** — Transactional RLS security suites + multi-connection concurrency runners (`001`–`006`).

---

## ✦ Core Architectural Mechanics

### 1 · Stateless Authentication & Layered Middleware
1. **Direct Supabase Auth (PKCE) in React:** Browser authenticates directly via `VITE_SUPABASE_URL` + `VITE_SUPABASE_PUBLISHABLE_KEY` (`flowType: 'pkce'`, `detectSessionInUrl: false`).
2. **Stateless Backend Client Factory (`backend/src/config/supabase.js`):** Every client disables `persistSession`, `autoRefreshToken`, and `detectSessionInUrl`. `createUserScopedClient(token)` attaches the caller's Bearer JWT + `SUPABASE_PUBLISHABLE_KEY` so PostgreSQL evaluates RLS as `auth.uid()`. `SUPABASE_SECRET_KEY` is isolated strictly to `createMediaPublisherClient()` inside `backend/src/services/menuMedia.service.js` for verified menu image publication and Storage cleanup (never used in general app routes).
3. **Three-Layer Pipeline:**
   - `requireAuth` → validates JWT and binds `req.authUser` + `req.supabase` *(intentionally omits profile requirement for `/api/restaurants/onboard` &amp; `/api/invitations/accept`)*.
   - `requireActiveProfile` → confirms active `public.profiles` row under RLS.
   - `requireRestaurantRole(roles)` → validates `X-Restaurant-Id` UUID, checks active `restaurant_members`, enforces role + active venue.

### 2 · Multi-Restaurant Workspace Shell & Session Binding
- **Routes:** `/workspaces` directory → `/app/:restaurantId` → `/app/:restaurantId/overview` (role-aware dashboard), `/team` (`owner`/`manager`), `/settings` (`owner` only).
- **Session-Bound Tenant Isolation (`AuthContext` + `apiClient` + `tenantApiClient`):**
  - Both cross-account transitions (`User A → User B`) and same-account session replacements (`S1 → S2`) increment `sessionEpoch`, abort in-flight requests, clear verified workspace state, scrub tenant headers, and fire `registerWorkspaceSocketCleanup()` callbacks — while same-session `TOKEN_REFRESHED` events preserve workspace state.
  - Axios `apiClient` wraps all call signatures via `Proxy` to synchronously capture `{ userId, sessionId, restaurantId }` at initiation time and verifies JWT `sub` and `session_id` before sending headers.

### 3 · Owner Dashboard, Settings & Optimistic Concurrency
- **Genuine DB Metrics (`WorkspaceOverviewPage.jsx`):** Powered by `GET /api/restaurants/dashboard` (`get_restaurant_dashboard_summary(uuid)`). Evaluates operational readiness strictly from verified implemented capabilities without penalizing unreleased Phase 4+ modules, and fails closed (`502 INVALID_DATABASE_RESPONSE` / explicit unavailable state) on malformed payloads.
- **Settings Reconciliation (`RestaurantSettingsPage.jsx`):**
  - Strictly separates `draftBaseVersion` from `conflictState.latestVersion` and `recordOutdated`.
  - Disables normal **Save changes** and blocks `Enter`-key submission while a `409 SETTINGS_VERSION_CONFLICT` remains unresolved; renders a human-readable field diff table (`Your draft` vs `Latest server (vN)`).
  - App-wide navigation guard (`useNavigationBlocker.js` via `createBrowserRouter` + `useBlocker`) protects dirty drafts across Sidebar, Breadcrumbs, `WorkspaceSwitcher`, Browser Back/Forward, and `beforeunload` — while automatically allowing security logouts, session replacements, and revocations.

---

## ✦ Performance & Phase History

<details>
<summary><b>Bundle Code-Splitting &amp; Verified Build Footprint (Phase 3.2)</b></summary>

<br/>

- **Route Splitting (`App.jsx` + `vite.config.js`):** `React.lazy()` + `<Suspense fallback={<RouteLoadingFallback />}>` + `RouteChunkBoundary` across workspace, team, settings, onboarding, invite, and auth routes, plus deterministic vendor chunking (`vendor-react`, `vendor-router`, `vendor-supabase`, `vendor-http`).
- **Measured Footprint:**
  - Eliminated Vite's `> 500 kB` chunk warning completely (`app` entry reduced from `749.40 kB` to `103.71 kB` / `30.39 kB` gzip).
  - Initial `/` JS across 5 chunks: `635.05 kB` minified (`191.87 kB` gzip) including React Router v7 Data Router (`vendor-router`: `95.89 kB` / `32.37 kB` gz); `36.06 kB` (`7.23 kB` gz) CSS; `0` images loaded on `/`.
  - Phase 3 Blender WebP assets: `133,220` B (`130.1 KiB`) across 4 files; Phase 2.4 WebP illustrations: `43,972` B (`42.9 KiB`) across 3 files.

</details>

<details>
<summary><b>Health &amp; Error Normalization Pipeline</b></summary>

<br/>

1. Requests flow through `cors(corsOptions)` → JSON/URL-encoded parsers → `requestLogger` → matched route middleware.
2. `GET /api/health` probes `${SUPABASE_URL}/auth/v1/health` with `SUPABASE_PUBLISHABLE_KEY`, distinguishing `apiStatus` reachability from schema readiness (`schemaReady: null`, `schemaStatus: 'not_checked'`).
3. `errorHandler.js` deterministically maps PostgreSQL SQLSTATE codes (`23505`, `23503`, `23502`, `23514`, `22023`, `22P02`, `42501`, `40P01`, `40001`, `PGRST116`) and cataloged `P0001` hints (`SETTINGS_VERSION_CONFLICT`, `LAST_ACTIVE_OWNER_REQUIRED`, etc.) with a safe generic fallback (`400 DATABASE_RULE_VIOLATION`).

</details>

<details>
<summary><b>Deferred Roadmap Boundaries (Phase 4+)</b></summary>

<br/>

1. **Menu Management &amp; Private Storage (Phase 4 / 4.1 / 4.2 — Hardened on `feat/phase4-menu-management`):** `menu_categories`, `menu_items`, `menu_item_variants`, `menu_modifier_groups`, `menu_modifier_options`, and `menu_item_media` (`content_sha256` + `expected_item_version`) using composite `(restaurant_id, ...)` foreign keys, `multer` + `sharp` server-side WebP sanitization (`5 MB` max, `1200×900` max), private Supabase Storage bucket `menu-images` (`<restaurant_id>/<item_id>/<media_id>.webp`), isolated `SUPABASE_SECRET_KEY` media publication with stored-object SHA-256 read-back verification + `service_role`-gated lifecycle RPCs (`p_verified_sha256`), `300s` signed URLs via user-scoped `req.supabase`, and `menu_currency_lock_version` `REPEATABLE READ` currency-change lock once dishes exist (`88` cumulative audit checks across all `55` functions, negative audit regression suite, `M005-C1..C8`).
2. **Tables &amp; Signed QR (Phase 5+):** Composite-FK `tables` and signed QR tokens.
2. **Express-Gated Guest QR Ordering (Phases 6–7):** Server-side `qr_code_token`, `session_token`, canonical pricing from `menu_items`, and per-IP/session rate limiting — zero anonymous DB writes.
3. **Socket.IO Continuous Revalidation (Mandatory Before Phases 8–10):** Post-handshake eviction/reconciliation on JWT expiration, logout, membership revocation, profile deactivation, role changes, and workspace switches (see [`docs/security.md`](security.md)).

</details>

---

<div align="center">

<sub>Built with warm stone, walnut, brass &amp; terracotta — **SmartServe** · Hospitality, engineered.</sub>

</div>
