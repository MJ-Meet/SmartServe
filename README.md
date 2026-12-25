<div align="center">

<a href="#command-center">
  <img src="docs/assets/smartserve-system-banner.gif" alt="SmartServe Futuristic Hospitality Command OS — Animated System Boot and Telemetry HUD" width="100%" />
</a>

<sub><i>Holographic telemetry preview · <a href="docs/assets/smartserve-system-banner.png">Static Hi-Res Banner</a> · Scroll below for live architecture, security boundaries, and verified builds</i></sub>

<br/><br/>

<img src="docs/assets/smartserve-logo.png" alt="SmartServe futuristic cloche and QR signal emblem" width="144" />

# S M A R T S E R V E

### `ORBITAL HOSPITALITY OPERATING SYSTEM` · **EVERY TABLE, ONE SCAN AWAY**

**Multi-tenant QR dining, menu engineering, and real-time restaurant command** — built across **React 18**, **Express**, **Supabase PostgreSQL 17 RLS**, **Socket.IO**, and **Blender 5.3.1 Cycles**.

<br/>

![Phase Status](https://img.shields.io/badge/PHASES_1--3-DEPLOYED_HOSTED-00E5FF?style=for-the-badge&labelColor=050816)
![Phase 4-7 Branch](https://img.shields.io/badge/PHASES_4--7-LOCAL_PG17_VERIFIED-8B5CF6?style=for-the-badge&labelColor=050816)
![PostgreSQL 17](https://img.shields.io/badge/POSTGRESQL-17.12_RLS-2563EB?style=for-the-badge&labelColor=050816)
![Security Audits](https://img.shields.io/badge/AUDITS-87_HOSTED_%2B_117_M006-00E5FF?style=for-the-badge&labelColor=050816)
![Blender 3D](https://img.shields.io/badge/BLENDER_5.3.1-CYCLES_WEBP-8B5CF6?style=for-the-badge&labelColor=050816)

<br/>

<table>
<tr>
<td align="center" colspan="6">
  <img src="docs/assets/smartserve-icon.png" alt="SmartServe core icon" width="22" align="absmiddle" />
  &nbsp;<strong>BRIDGE NAVIGATION CONSOLE</strong>
</td>
</tr>
<tr>
<td align="center"><a href="#command-center"><b>A · Command Center</b></a></td>
<td align="center"><a href="#the-smartserve-ecosystem"><b>B · Ecosystem</b></a></td>
<td align="center"><a href="#technology-core"><b>C · Tech Core</b></a></td>
<td align="center"><a href="#system-architecture"><b>D · Architecture</b></a></td>
<td align="center"><a href="#multi-tenant-security"><b>E · Security</b></a></td>
<td align="center"><a href="#database-flight-recorder"><b>F · Migrations</b></a></td>
</tr>
<tr>
<td align="center"><a href="#visual-showcase"><b>G · Visual Showcase</b></a></td>
<td align="center"><a href="#boot-sequence"><b>H · Boot Sequence</b></a></td>
<td align="center"><a href="#verification-protocol"><b>I · Verification</b></a></td>
<td align="center"><a href="#mission-roadmap"><b>J · Roadmap</b></a></td>
<td align="center"><a href="#contribution-protocol"><b>K · Contributing</b></a></td>
<td align="center"><a href="#final-transmission"><b>L · Transmission</b></a></td>
</tr>
</table>

<br/>

> **Flight Status Readout:** Branch `feat/phase4-menu-management` carries **Phase 4 Menu Management & Private WebP Storage** (`Migration 005`) plus **Phases 5–7 Tables/QR Ordering, Kitchen Display System & Waiter Service Requests** (`Migration 006`, both verified locally on PG 17.12, **unapplied to hosted**). Hosted project `amwjxkvvnraoynzkyfta` runs immutable **Migrations `001`–`004`** (`Phases 1–3` verified).

</div>

---

<a id="command-center"></a>

## `◈ SECTION A` · COMMAND CENTER

SmartServe operates like a unified spacecraft bridge for physical restaurants and multi-venue hospitality groups — keeping table guests, kitchen lines, floor waiters, and venue owners synchronized over a **database-enforced tenant core**.

<table>
<tr>
<td width="50%" valign="top">

### ▸ Precision Hospitality Control
- **True Multi-Venue Ownership:** One authenticated account can govern or work across multiple restaurants with distinct per-venue roles (`owner`, `manager`, `kitchen`, `waiter`).
- **Menu & Media Engineering (`Phase 4`):** Nested categories, multi-portion variants, add-on modifier groups, allergens, dietary tags, ISO currency minor-unit validation, and authenticated guest preview (`Mobile` / `Wide`).
- **Tactile Spatial Visuals:** Bespoke hospitality scenes sculpted in **Blender 5.3.1 (Cycles + OpenImageDenoise)** and shipped as ultra-light static WebP (`CLS = 0`, zero runtime Three.js overhead).

</td>
<td width="50%" valign="top">

### ▸ Database-Boundary Enforcement
- **Zero Trust at the API Edge:** Express validates Bearer JWTs (`requireAuth`), checks active profiles (`requireActiveProfile`), and binds `X-Restaurant-Id` (`requireRestaurantRole`).
- **RLS-First Execution:** Normal traffic forwards the caller's JWT via `createUserScopedClient(token)` so PostgreSQL evaluates every query and `SECURITY DEFINER` RPC as `auth.uid()`.
- **Fail-Closed Concurrency:** Explicit `restaurants FOR UPDATE` lock ordering, `pg_advisory_xact_lock`, optimistic `settings_version` diffs, and `menu_currency_lock_version` `REPEATABLE READ` guards.

</td>
</tr>
</table>

<div align="center">

| Schema Horizon | Cumulative Logic | Test Coverage | Media Sanitization |
| :---: | :---: | :---: | :---: |
| **`11` Hosted / `27` Local Tables** | **`31` Hosted / `74` Local Functions** | **`46` BE + `38` FE Unit Tests** | **`max 5 MB` · `1200×900` WebP** |
| *M001–M004 deployed; +9 M005 + 7 M006* | *`postgres`-owned, `search_path = ""`* | *Plus integration & `001`–`006` DB suites* | *Private `menu-images` · `300s` signed URL* |

</div>

---

<a id="the-smartserve-ecosystem"></a>

## `◈ SECTION B` · THE SMARTSERVE ECOSYSTEM

Four specialized flight interfaces orbit one multi-tenant PostgreSQL core — separating live implemented modules from upcoming operational phases transparently.

<table>
<tr>
<td width="50%" valign="top">

### ◆ 01 · OWNER & MANAGER COMMAND DECK
`STATUS: IMPLEMENTED (PHASES 1–3 DEPLOYED · PHASE 4 PENDING M005)`

- **Workspace Onboarding & Switcher:** Atomic, idempotent onboarding wizard (`Idempotency-Key`, creation quotas) and session-bound `/workspaces` switcher.
- **Live Operational Dashboard:** Genuine SQL-computed metrics (`get_restaurant_dashboard_summary`), profile completeness, and non-penalizing readiness milestones.
- **Settings Concurrency Vault:** Owner-only `PATCH /api/restaurants/settings` with `settings_version` conflict diffing and app-wide unsaved-draft navigation blockers.
- **Staff & Invitations:** SHA-256 hashed 256-bit invitation links (`72h` TTL, one-time token delivery), strict SQL role hierarchy, and last-owner protection.
- **Menu Studio (`Phase 4`):** Category/dish CRUD, bulk availability/archival, `menu_currency_lock_version`, private `sharp` WebP upload, and guest preview.

</td>
<td width="50%" valign="top">

### ◆ 02 · CUSTOMER QR INTERFACE
`STATUS: PLANNED (PHASES 5–7)`

- **Signed Table Handshake:** Guest scans venue/table QR (`qr_code_token`) validated server-side via Express — zero direct anonymous database writes.
- **Interactive Digital Menu:** Live browsing backed by verified Phase 4 catalog schema (categories, portion variants, optional/required modifier groups, allergens).
- **Cart & Canonical Ordering:** Client cart synchronized with server-recomputed pricing (`assert_valid_menu_price`) to prevent price tampering.
- **Live Status & Digital Bill:** Order milestone tracking through preparation into table bill summary and receipt settlement (`Phases 10–11`).

</td>
</tr>
<tr>
<td width="50%" valign="top">

### ◆ 03 · KITCHEN DISPLAY SYSTEM (KDS)
`STATUS: ROLE SHELL & ROOM HANDSHAKE READY · KDS BOARD PHASE 8`

- **Implemented Today:** Role-isolated `/app/:restaurantId/overview` station card, strict `403` lockout from settings/team/menu endpoints, and authenticated Socket.IO handshake joining `restaurant:{id}:kitchen`.
- **Planned (`Phase 8`):** Real-time incoming order ticket queue, item-level prep notes (`chef_note`), prep-time prioritization, and one-tap status broadcasting.

</td>
<td width="50%" valign="top">

### ◆ 04 · WAITER SERVICE CONSOLE
`STATUS: ROLE SHELL & ROOM HANDSHAKE READY · CONSOLE PHASE 9`

- **Implemented Today:** Role-isolated `/app/:restaurantId/overview` station card, `403` administrative boundary enforcement, and authenticated Socket.IO handshake joining `restaurant:{id}:waiter`.
- **Planned (`Phase 9`):** Live table service-request alerts, runner queue, active dining-session monitoring, and instant table assistance resolution.

</td>
</tr>
</table>

---

<a id="technology-core"></a>

## `◈ SECTION C` · TECHNOLOGY CORE

Every library verified directly against [`package.json`](package.json), [`backend/package.json`](backend/package.json), [`frontend/package.json`](frontend/package.json), and [`supabase/`](supabase).

<table>
<tr>
<th width="25%" align="left">Deck Layer</th>
<th width="45%" align="left">Verified Stack & Versions</th>
<th width="30%" align="left">Architectural Role</th>
</tr>
<tr>
<td><b>01 · Frontend Flight Deck</b></td>
<td><code>React 18.3.1</code> · <code>Vite 6.0.7</code> · <code>Tailwind CSS 3.4.17</code> · <code>React Router v7.1.1</code> · <code>Axios 1.7.9</code> · <code>Lucide React 0.469</code> · <code>@supabase/supabase-js 2.x</code></td>
<td>Route-level code splitting, PKCE auth, <code>useBlocker</code> draft guards, and call-time session-bound API interceptors.</td>
</tr>
<tr>
<td><b>02 · Express & Real-Time Bridge</b></td>
<td><code>Node.js ESM</code> · <code>Express 4.21.2</code> · <code>Socket.IO 4.8.1</code> · <code>Multer 2.5.0</code> · <code>Sharp 0.35.6</code> · <code>CORS 2.8.5</code></td>
<td>Zero-state JWT validation, SQLSTATE normalization, in-memory image sanitization (<code>max 1200×900 WebP</code>), and room handshakes.</td>
</tr>
<tr>
<td><b>03 · Data, Auth & Storage Reactor</b></td>
<td><code>Supabase PostgreSQL 17.12</code> · <code>Supabase Auth</code> · <code>Row Level Security</code> · <code>Supabase Storage (menu-images)</code></td>
<td><code>auth.users</code> single identity truth, <code>postgres</code>-owned RPCs, composite cross-tenant FKs, and private WebP object storage.</td>
</tr>
<tr>
<td><b>04 · Creative & Verification Lab</b></td>
<td><code>Blender 5.3.1 (Cycles + OIDN)</code> · <code>Node Test Runner</code> · <code>psql</code> Multi-Connection Harness</td>
<td>Original isometric <code>.blend</code> masters compiled to lightweight WebP plus isolated PG 17 isolation-level concurrency verification.</td>
</tr>
</table>

---

<a id="system-architecture"></a>

## `◈ SECTION D` · SYSTEM ARCHITECTURE

Authentication uses direct **Supabase Auth (PKCE)** in the browser, while Express enforces layered authorization (`requireAuth` → `requireActiveProfile` → `requireRestaurantRole`) and isolates `SUPABASE_SECRET_KEY` strictly inside backend-verified image publication.

```mermaid
flowchart LR
    B["SmartServe Client<br/>React 18 · Vite 6 · PKCE Auth · Axios"]
    SA[("Supabase Auth<br/>auth.users")]
    EX["Express API Gateway<br/>requireAuth -> requireActiveProfile -> requireRestaurantRole"]
    SIO["Socket.IO Server<br/>Handshake JWT + Tenant/Role Rooms"]
    UCLI["User-Scoped Supabase Client<br/>PUBLISHABLE_KEY + Caller JWT"]
    MCLI["Media Publisher Client<br/>SECRET_KEY inside menuMedia.service only"]
    PG[("Supabase PostgreSQL 17<br/>RLS + SECURITY DEFINER RPCs + Locks")]
    ST[("Private Bucket: menu-images<br/>image/webp · max 5 MB · 300s Signed URLs")]

    B -- "1. PKCE Sign-In / Recovery" --> SA
    B -- "2. REST + Bearer JWT + X-Restaurant-Id" --> EX
    B -. "3. Socket Handshake + JWT" .-> SIO
    EX -- "Standard REST / Signed URL Reads" --> UCLI
    EX -- "Sharp-Sanitized Image Publish & Cleanup" --> MCLI
    UCLI -- "Executes as auth.uid()" --> PG
    MCLI -- "service_role Media Lifecycle RPCs" --> PG
    MCLI -- "Object Put / Remove" --> ST
    UCLI -. "menu_images_select_admin (attached only)" .-> ST
    SIO -. "Handshake Validation" .-> PG
    SA -. "auth.uid() FK" .- PG
```

<details>
<summary><b>▸ Inspect Verified Express Route Matrix (<code>/api/*</code>)</b></summary>

<br/>

| Route Group | Middleware Pipeline | Role Scope | Capabilities |
| --- | --- | --- | --- |
| `GET /api/health` | Public | Public | Non-privileged probe of API + Auth health (`schemaReady: null`) |
| `GET /api/me` | `requireAuth` | Authenticated *(profile optional)* | Auth verification status, `accountStatus`, profile, and memberships |
| `POST /api/invitations/accept` | `requireAuth` | Confirmed Invitee *(profile optional)* | Atomic profile creation + staff onboarding via SHA-256 invitation token |
| `POST /api/restaurants/onboard` | `requireAuth` + burst rate limiter | Confirmed User *(profile optional)* | Atomic 16-arg `onboard_restaurant_owner` (`Idempotency-Key`) + status poll |
| `GET /api/restaurants/current` | `requireAuth` → `requireActiveProfile` → `requireRestaurantRole` | All 4 Roles | Tenant membership verification and active venue metadata |
| `GET /api/restaurants/dashboard` | Same + `['owner', 'manager']` | Owner & Manager | SQL-backed metrics, completeness, readiness checklist, and audit log |
| `PATCH /api/restaurants/settings` | Same + `['owner']` | Owner Only | Strict 12-field update with optimistic `settings_version` concurrency |
| `/api/restaurants/team/*` & `/invitations/*` | Same + `['owner', 'manager']` | Role-Hierarchical | Team roster, role updates, revocations, and one-time invite token issue |
| `/api/restaurants/menu/*` | Same + `['owner', 'manager']` + `multer` | Owner & Manager | Summary, preview, categories, items, variants, modifiers, and WebP upload |

</details>

---

<a id="multi-tenant-security"></a>

## `◈ SECTION E` · MULTI-TENANT SECURITY

Tenant boundaries are enforced **inside PostgreSQL 17 itself** — not merely hidden in frontend routes or Node controllers.

### ▸ Role Hierarchy Authority Matrix

| Operational Action | Owner | Manager | Kitchen | Waiter | Enforcement Layer |
| --- | :---: | :---: | :---: | :---: | --- |
| **Workspace Shell & Station Overview** | `●` Full | `●` Full | `◐` Station Card | `◐` Station Card | `requireRestaurantRole` + RLS |
| **Restaurant Settings (`PATCH /settings`)** | `●` Mutate | `○` `403` | `○` `403` | `○` `403` | Owner-only Express + SQL RPC |
| **Invite / Manage `manager` Accounts** | `●` Mutate | `○` `403` | `○` `403` | `○` `403` | `can_actor_manage_staff_role` + triggers |
| **Invite / Manage `kitchen` & `waiter`** | `●` Mutate | `●` Mutate | `○` `403` | `○` `403` | `create/update/revoke` RPCs |
| **Modify / Revoke `owner` Membership** | `○` `403` | `○` `403` | `○` `403` | `○` `403` | Immutable against peer takeover |
| **Menu Categories, Items & WebP Media** | `●` Mutate | `●` Mutate | `○` `403` | `○` `403` | `is_eligible_menu_admin` + RLS |
| **Voluntary Departure (`leave_restaurant`)** | `◐` If `≥ 2` owners | `●` Allowed | `●` Allowed | `●` Allowed | `trg_30_restaurant_members_last_owner` |

<details>
<summary><b>▸ Inspect Zero-Trust Storage, Session & Concurrency Safeguards</b></summary>

<br/>

1. **Direct-Write Closure:** `PUBLIC`, `anon`, and `authenticated` have **zero** direct `INSERT`/`UPDATE`/`DELETE` privileges on `restaurants`, `restaurant_members`, `menu_*`, or internal quota/ledger/audit tables. All mutations flow through `postgres`-owned `SECURITY DEFINER` RPCs with `SET search_path = ""`.
2. **Backend-Mediated Media Pipeline (`Phase 4.1 / 4.2`):** Client uploads (`≤ 5 MB`) arrive via `multer.memoryStorage()`, are re-encoded/stripped by `sharp` into `≤ 1200×900` `image/webp` bytes, SHA-256 digested, written by `createMediaPublisherClient()` inside [`menuMedia.service.js`](backend/src/services/menuMedia.service.js), read back from `menu-images` to confirm byte-length + SHA-256 integrity prior to `p_verified_sha256` attachment, and cleanly rolled back on mismatch (`STORAGE_INTEGRITY_MISMATCH`). Direct `storage.objects` client `INSERT`/`DELETE` policies are dropped; reads are gated to `'attached'` assets only (`300s` signed URLs). `SUPABASE_SECRET_KEY` is never bundled in `frontend/`, never read from request inputs, and isolated strictly to `menuMedia.service.js`.
3. **Session-Bound Client Transport:** [`apiClient.js`](frontend/src/services/apiClient.js) synchronously binds `{ userId, sessionId, restaurantId }` when requests initiate and validates JWT `sub` / `session_id` before attaching `X-Restaurant-Id`, blocking cross-account (`A -> B`) and same-account (`S1 -> S2`) race leaks.
4. **Cross-Tenant Composite Foreign Keys:** Menu items, variants, modifier groups, options, and media share composite `(restaurant_id, ...)` foreign keys preventing cross-restaurant item or asset linking at the storage engine level.
5. **Documented Socket.IO Boundary:** [`backend/src/sockets/index.js`](backend/src/sockets/index.js) validates JWT + profile + active membership at connection handshake only (zero private telemetry events emitted yet); continuous post-handshake revalidation and revocation eviction remain mandatory prior to Phases 8–10.

</details>

---

<a id="database-flight-recorder"></a>

## `◈ SECTION F` · DATABASE FLIGHT RECORDER

Migrations are **immutable once deployed** and tracked through pinned SHA-256 digests and read-only catalog verification queries inside [`supabase/verification/`](supabase/verification).

| Migration | Scope & Security Controls | Audit Suite | Hosted Status (`amwjxkvvnraoynzkyfta`) |
| :---: | --- | --- | :---: |
| [`001`](supabase/migrations/20261209095000_init_core_schema.sql) | Core `restaurants`, `profiles` *(no email column)*, `restaurant_members`, last-owner & cascade guards, `leave_restaurant` | `001` Audit + `001` Concurrency (`RC/RR/SER`) | `DEPLOYED · IMMUTABLE` |
| [`002`](supabase/migrations/20261210103000_onboarding_quotas_idempotency.sql) | Hardened 16-arg `onboard_restaurant_owner`, creation ledger, `3` lifetime / `2` rolling quotas, idempotency replay | `002` Audit + `002` Concurrency | `DEPLOYED · IMMUTABLE` |
| [`003`](supabase/migrations/20261213120000_staff_invitations_and_permissions.sql) | `restaurant_invitations` (SHA-256 256-bit tokens), hierarchy RPCs, audit logs, closes direct `restaurant_members` writes | `003` Audit + `003` Concurrency | `DEPLOYED · IMMUTABLE` |
| [`004`](supabase/migrations/20261214100000_owner_dashboard_and_settings.sql) | `settings_version` concurrency column, `get_restaurant_dashboard_summary`, `update_restaurant_settings`, closes direct `restaurants` writes | `004` Audit (`87/87 PASS`) + `004` Concurrency | `DEPLOYED · IMMUTABLE` |
| [`005`](supabase/migrations/20261215100000_menu_management_and_storage.sql) | `menu_categories/items/variants/modifiers/media` (`+9` tables), `menu_currency_lock_version`, `menu-images` bucket (`5 MB` WebP), quotas, `service_role` media RPCs (`p_verified_sha256`) | `005` Audit (`88/88 PASS`, `55` funcs) + `005_audit_negative` + `M005-C1..C8` (`8/8 PASS`) | `PENDING · LOCAL VERIFIED` |

<details>
<summary><b>▸ Inspect Pinned SHA-256 Migration Checksums</b></summary>

<br/>

```text
20261209095000_init_core_schema.sql                  9FF3E9A8C7EA8008C99F055F74CBEA1CC0508DD2E0DCB38D86032D30010B813B
20261210103000_onboarding_quotas_idempotency.sql     70A0524F0D00528F5D199C94EBB9188D2115886AABB59BE868AC16D3521F8932
20261213120000_staff_invitations_and_permissions.sql 1F5F615F06FE158B584F98839C15913EC0508EF5C62959CAE8338DC42B08DE6C
20261214100000_owner_dashboard_and_settings.sql      667C6D8877E25FD6B0F508FE02F22E06FC35B1A304E143DF812D94809CC5153A
20261215100000_menu_management_and_storage.sql       851072525FD900085F7226EB80A00C2B3C40929D865D549B6C1864F0FF3457C0
```

</details>

---

<a id="visual-showcase"></a>

## `◈ SECTION G` · VISUAL SHOWCASE

Verified live browser captures paired with original procedural **Blender 5.3.1 (Cycles CPU + OpenImageDenoise)** assets engineered for zero runtime 3D overhead (`257.0 KiB` across `10` statically bundled WebP scenes).

### ▸ Live Application Interface Captures

<table>
<tr>
<td width="50%" align="center" valign="top">
  <img src="docs/assets/ui-owner-dashboard.webp" alt="SmartServe Owner Dashboard showing live team metrics, readiness checklist, and audit feed" width="100%" />
  <br/><sub><b>01 · Owner Command Overview</b> — Genuine PostgreSQL counts, completeness score &amp; audit trail</sub>
</td>
<td width="50%" align="center" valign="top">
  <img src="docs/assets/ui-menu-catalog.webp" alt="SmartServe Menu Management catalog with category filter rail, dietary tags, variants, and WebP thumbnail" width="100%" />
  <br/><sub><b>02 · Menu Engineering Catalog</b> — Filterable dishes, portion counts &amp; private signed thumbnails</sub>
</td>
</tr>
<tr>
<td width="50%" align="center" valign="top">
  <img src="docs/assets/ui-dish-editor.webp" alt="SmartServe Dish Editor modal showing currency pricing, allergens, portion variants, add-on groups, and image uploader" width="100%" />
  <br/><sub><b>03 · Dish, Variant &amp; Modifier Editor</b> — Allergens, portion matrix, add-ons &amp; WebP sanitizer</sub>
</td>
<td width="50%" align="center" valign="top">
  <img src="docs/assets/ui-menu-preview.webp" alt="SmartServe Authenticated Digital Menu Preview in wide/mobile guest format" width="100%" />
  <br/><sub><b>04 · Authenticated Digital Menu Preview</b> — Real-time formatting preview prior to QR rollout</sub>
</td>
</tr>
</table>

### ▸ Blender 5.3.1 Cycles 3D Scenes & Custom Brand Identity

<table>
<tr>
<td width="25%" align="center" valign="top">
  <img src="docs/assets/hero-restaurant.webp" alt="Blender Cycles isometric cutaway of a SmartServe dining room" width="100%" />
  <br/><sub><b>Dining Diorama</b><br/><code>41.3 KiB WebP</code></sub>
</td>
<td width="25%" align="center" valign="top">
  <img src="docs/assets/admin-desk.webp" alt="Blender Cycles restaurant administration ledger and brass seal" width="100%" />
  <br/><sub><b>Admin Vault</b><br/><code>35.0 KiB WebP</code></sub>
</td>
<td width="25%" align="center" valign="top">
  <img src="frontend/src/assets/illustrations/menu/first-menu-item.webp" alt="Blender Cycles signature cloche plating still-life" width="100%" />
  <br/><sub><b>Signature Plating</b><br/><code>25.7 KiB WebP</code></sub>
</td>
<td width="25%" align="center" valign="top">
  <img src="docs/assets/brand-cloche.webp" alt="Blender Cycles brass and terracotta cloche emblem" width="100%" />
  <br/><sub><b>Studio Cloche</b><br/><code>28.9 KiB WebP</code></sub>
</td>
</tr>
</table>

> Full material specifications and camera telemetry live inside [`docs/creative-assets.md`](docs/creative-assets.md), [`design/blender/phase-3/`](design/blender/phase-3/README.md), and [`design/blender/phase-4/`](design/blender/phase-4/README.md).

---

<a id="boot-sequence"></a>

## `◈ SECTION H` · BOOT SEQUENCE

**Prerequisites:** `Node.js ≥ 20`, `npm ≥ 10`, and optionally a Supabase project (the API boots gracefully without credentials and reports `apiStatus: "not_configured"` at `/api/health`).

```bash
# 01 // Install dependencies across backend and frontend
npm run install:all

# 02 // Provision local environment templates (never commit .env files)
cp backend/.env.example  backend/.env
cp frontend/.env.example frontend/.env

# 03 // Ignite development servers (separate terminals)
npm run dev:backend     # http://localhost:5000/api/health
npm run dev:frontend    # http://localhost:5173
```

<details>
<summary><b>▸ Inspect Exact Environment Variable Manifest & Monorepo Scripts</b></summary>

<br/>

| Target | Variable | Purpose & Security Rule |
| --- | --- | --- |
| **Backend (`backend/.env`)** | `NODE_ENV`, `PORT`, `CORS_ORIGINS` | Runtime mode, API port (`5000`), and comma-separated allowed browser origins (`http://localhost:5173`) |
| **Backend (`backend/.env`)** | `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` | Project URL and publishable key for JWT verification + user-scoped RLS clients |
| **Backend (`backend/.env`)** | `SUPABASE_SECRET_KEY` | *Project-wide `service_role` credential* — bypasses RLS; isolated strictly to [`menuMedia.service.js`](backend/src/services/menuMedia.service.js) after RBAC &amp; `sharp` checks (see [`docs/security.md`](docs/security.md)) |
| **Frontend (`frontend/.env`)** | `VITE_API_BASE_URL`, `VITE_API_PROXY_TARGET` | Axios API endpoint (`http://localhost:5000/api`) and Vite dev proxy target (`http://localhost:5000`) |
| **Frontend (`frontend/.env`)** | `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` | Public client keys — **never place `SUPABASE_SECRET_KEY` inside `VITE_*` variables** |

```bash
# Additional verified root package.json scripts:
npm run start:backend     # node src/server.js (production backend entry)
npm run build:frontend    # vite build -> frontend/dist/
npm run test              # runs backend + frontend unit test suites sequentially
```

</details>

---

<a id="verification-protocol"></a>

## `◈ SECTION I` · VERIFICATION PROTOCOL

All test suites use Node's native test runner (`node --test`). Integration and `psql` concurrency runners enforce a strict loopback safety guard refusing `.supabase.co`, `.supabase.com`, and `amwjxkvvnraoynzkyfta`.

```bash
# Offline unit & mounted React lifecycle suites
npm --prefix backend  test                                      # 35 tests across 12 backend suites
node --test --test-concurrency=1 frontend/tests/*.test.js       # 34 tests across 12 mounted React suites
npm --prefix frontend run build                                 # Vite 6 production bundle check

# Isolated disposable LOCAL Supabase PG 17 stack ONLY (never hosted):
npm --prefix backend  run test:integration                      # 8 integration files
npm --prefix frontend run test:integration                      # localFrontend.integration.test.mjs
```

<details>
<summary><b>▸ Inspect Database Catalog Audit & Isolation-Level Suites (<code>supabase/</code>)</b></summary>

<br/>

- **Read-Only Audits ([`supabase/verification/`](supabase/verification)):** `001`–`005_post_migration_audit.sql` verify exact `to_regprocedure()` signatures across all `55` cumulative functions, zero unexpected public/exposed-schema functions, `postgres` ownership, `search_path = ""`, `aclexplode` absence for `PUBLIC`, RLS force flags, and bucket/policy integrity (`87/87 PASS` hosted M001–M004; `88/88 PASS` local M005).
- **Transactional Security SQL ([`supabase/tests/`](supabase/tests/README.md)):** Rolled-back `BEGIN; ... ROLLBACK;` tests across all 5 migrations checking anonymous denial, unconfirmed/banned blocks, role hierarchy, composite FK tenant isolation, and media quota/cleanup invariants.
- **Parallel Multi-Connection Concurrency (`001`–`005_concurrency.test.mjs`):** True concurrent `psql` connections across `READ COMMITTED`, `REPEATABLE READ`, and `SERIALIZABLE` (`M005-C1..C8` passed `8/8` on local PG 17).

</details>

---

<a id="mission-roadmap"></a>

## `◈ SECTION J` · MISSION ROADMAP

```mermaid
flowchart LR
    subgraph S1["SECTOR I · DEPLOYED TO HOSTED"]
        direction TB
        P1["Phase 1 · Core Schema, RLS & JWT"]
        P2["Phase 2 · PKCE Auth, Workspaces & Staff"]
        P3["Phase 3 · Owner Dashboard & Settings"]
        P1 --> P2 --> P3
    end

    subgraph S2["SECTOR II · LOCAL VERIFIED"]
        direction TB
        P4["Phase 4 / 4.1 · Menu Engine & WebP Storage<br/>Pending Hosted Migration 005"]
    end

    subgraph S3["SECTOR III · FLOOR & REAL-TIME (PLANNED)"]
        direction TB
        P5["Phases 5-7 · Tables, QR & Guest Orders"]
        P8["Phases 8-10 · KDS, Waiter & Socket Revalidation"]
        P5 --> P8
    end

    subgraph S4["SECTOR IV · COMMERCE & LAUNCH (PLANNED)"]
        direction TB
        P11["Phases 11-13 · Billing, Inventory & Analytics"]
        P14["Phases 14-15 · Hardening, Load & Production"]
        P11 --> P14
    end

    S1 --> S2 --> S3 --> S4
```

<details>
<summary><b>▸ View Complete 15-Phase Trajectory Matrix & Repository Map</b></summary>

<br/>

| Phase Range | Focus Area | Current State |
| --- | --- | --- |
| **Phase 1–3** | Infrastructure, Auth (PKCE), Onboarding, Workspaces, Staff, Dashboard, Owner Settings & Blender Art | `DEPLOYED & AUDITED` |
| **Phase 4 / 4.1** | Menu Categories, Dishes, Variants, Modifiers, Currencies, Private WebP Storage (`menu-images`) | `VERIFIED ON FEATURE BRANCH` |
| **Phases 5–7** | Floor Tables, Signed QR Tokens, Express-Gated Guest Menu, Cart & Canonical Pricing | `PLANNED` |
| **Phases 8–10** | Real-Time Kitchen Display, Waiter Console, Service Requests & Socket.IO Post-Handshake Revalidation | `PLANNED` |
| **Phases 11–15** | Billing & Receipts, Stock Inventory Alerts, Owner Analytics, Accessibility/Load QA & Production Launch | `PLANNED` |

```text
SmartServe/
├── supabase/   migrations (001–005) · verification audits · SQL & concurrency suites
├── backend/    Express API · config · controllers · middleware · routes · services · sockets · validators
├── frontend/   React 18 · components · pages · layouts · context · hooks · services · utils
├── design/     Blender 5.3.1 (.blend) masters across Phase 3 & Phase 4
└── docs/       architecture · database-schema · api-documentation · security · creative-assets · assets/
```

</details>

---

<a id="contribution-protocol"></a>

## `◈ SECTION K` · CONTRIBUTION PROTOCOL

1. **Respect Immutable Migrations:** Never edit applied Migrations `001`–`004`; schema evolution always ships via a new timestamped forward migration and matching verification suite.
2. **Isolate Secrets & Test Targets:** Never commit `.env` files, expose `SUPABASE_SECRET_KEY` to `VITE_*` or general non-media routes, or aim test suites at hosted `amwjxkvvnraoynzkyfta`.
3. **Pass Full Pre-Flight Gates:** Run `npm --prefix backend test`, `node --test --test-concurrency=1 frontend/tests/*.test.js`, `npm --prefix frontend run build`, and `git diff --check` cleanly before opening a PR.
4. **Honest Documentation Sync:** Update [`docs/architecture.md`](docs/architecture.md), [`docs/database-schema.md`](docs/database-schema.md), [`docs/api-documentation.md`](docs/api-documentation.md), and [`docs/security.md`](docs/security.md) alongside any structural change.

---

<a id="final-transmission"></a>

## `◈ SECTION L` · FINAL TRANSMISSION

<div align="center">

<img src="docs/assets/smartserve-transmission-banner.png" alt="SmartServe End of Transmission — Hospitality, Engineered at Warp Speed" width="100%" />

<br/><br/>

<img src="docs/assets/smartserve-icon.png" alt="SmartServe bridge emblem" width="38" />

### *Hospitality doesn't stall when every table, kitchen ticket, and database boundary runs on one verified frequency.*

[Architecture](docs/architecture.md) · [Database Schema](docs/database-schema.md) · [API Documentation](docs/api-documentation.md) · [Security Architecture](docs/security.md) · [Creative Assets](docs/creative-assets.md) · [DB Suites](supabase/tests/README.md) · [Blender Phase 3](design/blender/phase-3/README.md) · [Blender Phase 4](design/blender/phase-4/README.md)

<br/>

<sub><b>SMARTSERVE</b> · Built for Commercial Multi-Tenant Hospitality Operations · Every Claim Verified Against Repository Source</sub>

</div>
