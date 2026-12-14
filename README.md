<div align="center">

<img src="docs/assets/brand-cloche.webp" alt="SmartServe terracotta cloche emblem rendered in Blender" width="170" />

# SmartServe

### *Every table, one scan away.*

**A multi-tenant QR ordering &amp; restaurant operations platform for cafés and restaurants.**
Guests scan. Kitchens fire. Waiters glide. Owners see everything.

<br/>

![Phase](https://img.shields.io/badge/PHASE_3-COMPLETE-C85A32?style=for-the-badge&labelColor=1A1714)
![Postgres](https://img.shields.io/badge/SUPABASE-POSTGRES_17-D4A86A?style=for-the-badge&labelColor=1A1714)
![RLS](https://img.shields.io/badge/ROW_LEVEL-SECURITY-5A3D2B?style=for-the-badge&labelColor=1A1714)
![Blender](https://img.shields.io/badge/ART-BLENDER_5.3_CYCLES-E9E1D4?style=for-the-badge&labelColor=1A1714&logoColor=C85A32)

<br/>

<img src="docs/assets/hero-restaurant.webp" alt="Isometric 3D cutaway of a SmartServe restaurant: walnut tables with QR stands, terracotta pendants, kitchen pass" width="720" />

<sub>*The dining room above is modelled &amp; rendered in Blender (Cycles) — the same artwork ships inside the owner dashboard.*</sub>

</div>

---

## ✦ The Idea

SmartServe puts four experiences on one secure backbone:

| | Interface | What it does |
| :---: | --- | --- |
| 🍽️ | **Guest** | Scan the table QR → browse the menu → order → track → settle the bill |
| 🧑‍💼 | **Owner / Manager** | Restaurants, team, settings, menu, tables, QR codes, inventory, analytics |
| 👨‍🍳 | **Kitchen** | Tickets arrive instantly; update preparation status in real time |
| 🛎️ | **Waiter** | Receive table service requests and manage guest assistance |

> One account can belong to **many restaurants** with a **different role in each** — all tenant isolation is enforced by PostgreSQL itself, not just application code.

---

## ✦ What Exists Today

<table>
<tr>
<td width="50%" valign="top">

### 🔐 Auth &amp; Onboarding
- Supabase Auth with PKCE: register, verify email, login, reset password
- Atomic, idempotent restaurant creation with DB-level quotas
- Session-bound recovery and tenant-safe workspace switching

### 👥 Staff &amp; Permissions
- One-time invitation links (SHA-256 hashed tokens, 72h expiry)
- Owner → Manager → Kitchen / Waiter hierarchy enforced in SQL
- Last-owner protection, audited role changes &amp; revocations

</td>
<td width="50%" valign="top">

### 📊 Owner Dashboard
- Real database-backed metrics, never fabricated numbers
- Operational-readiness checklist that never penalises future modules
- Role-aware views for Owner, Manager, Kitchen &amp; Waiter

### ⚙️ Restaurant Settings
- Business profile, address, currency, IANA timezone, tax rate
- Optimistic concurrency (`settings_version`) with draft-preserving conflict recovery
- Owner-only, enforced in UI, Express **and** PostgreSQL (`createBrowserRouter` unsaved-change guard)

</td>
</tr>
</table>

<div align="center">
<img src="docs/assets/readiness.webp" alt="Modular readiness platform: profile, preferences, team, and a future QR bay" width="440" />
<img src="docs/assets/admin-desk.webp" alt="Administration desk with ledger, venue model, brass seal and ruler" width="300" />
</div>

---

## ✦ Architecture at a Glance

```mermaid
flowchart LR
    G["Guest / Staff Browser<br/>React + Vite + Tailwind"] -- "Supabase Auth (PKCE)" --> A[("Supabase Auth")]
    G -- "Bearer JWT + X-Restaurant-Id" --> E["Express API<br/>Socket.IO"]
    E -- "User-scoped client<br/>(publishable key + user JWT)" --> P[("PostgreSQL 17<br/>RLS + SECURITY DEFINER RPCs")]
    A -. "auth.users" .- P
```

**Security principles**

- 🛡️ **RLS first** — Express forwards the caller's JWT; it never silently uses a service-role key.
- 🔒 **Hardened RPCs** — every `SECURITY DEFINER` function is owned by `postgres`, uses an empty `search_path`, and is granted only to `authenticated`.
- 🧾 **Immutable migrations** — applied migrations are SHA-256 pinned and only changed via new forward migrations.
- 🧪 **Proven under concurrency** — multi-connection tests across `READ COMMITTED`, `REPEATABLE READ` and `SERIALIZABLE`.

---

## ✦ Tech Stack

| Layer | Technologies |
| --- | --- |
| **Frontend** | React 18 · Vite 6 · Tailwind CSS · React Router v7 (Data Router) · Axios · Lucide · `@supabase/supabase-js` |
| **Backend** | Node.js (ESM) · Express · Socket.IO · `@supabase/supabase-js` |
| **Data &amp; Auth** | Supabase PostgreSQL 17 · Row Level Security · Supabase Auth |
| **Art** | Blender 5.3 (Cycles) renders shipped as lightweight WebP — no runtime 3D engine |

---

## ✦ Quick Start

**Prerequisites:** Node.js ≥ 20, npm ≥ 10, and (optionally) a Supabase project. The API boots gracefully without one.

```bash
# 1. Install everything
npm run install:all

# 2. Configure (never commit .env files)
cp backend/.env.example  backend/.env
cp frontend/.env.example frontend/.env

# 3. Run
npm run dev:backend     # http://localhost:5000/api/health
npm run dev:frontend    # http://localhost:5173
```

<details>
<summary><b>Environment variables</b></summary>

<br/>

**Backend (`backend/.env`)**

| Variable | Description |
| --- | --- |
| `NODE_ENV`, `PORT` | Runtime environment and Express port (`5000`) |
| `SUPABASE_URL` | Supabase project URL |
| `SUPABASE_PUBLISHABLE_KEY` | Publishable key for JWT verification and per-request RLS clients |
| `CORS_ORIGINS` | Comma-separated allowed frontend origins |

**Frontend (`frontend/.env`)**

| Variable | Description |
| --- | --- |
| `VITE_API_BASE_URL` | Axios base URL (`http://localhost:5000/api`) |
| `VITE_SUPABASE_URL` | Supabase project URL |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Publishable key (never put a secret key in `VITE_*`) |

> A Supabase **secret key bypasses RLS** and must never reach the frontend or Git.

</details>

<details>
<summary><b>Database migrations</b></summary>

<br/>

| # | Migration | Status |
| :---: | --- | --- |
| 001 | `init_core_schema` — profiles, restaurants, members, RLS, triggers, RPCs | ✅ Applied &amp; immutable |
| 002 | `onboarding_quotas_idempotency` — quotas, idempotent onboarding | ✅ Applied &amp; immutable |
| 003 | `staff_invitations_and_permissions` — invitations, hierarchy, audit log | ✅ Applied &amp; immutable |
| 004 | `owner_dashboard_and_settings` — `settings_version`, dashboard &amp; settings RPCs | ✅ Applied &amp; immutable |

Apply with the pinned CLI: `npx supabase@3.5.0 db push` (dry-run first with `--dry-run`).

</details>

---

## ✦ Testing

```bash
npm --prefix backend  test                    # 24 offline unit/regression tests
npm --prefix frontend test                    # 31 mounted lifecycle tests
npm --prefix frontend run build               # production build

# Against a disposable LOCAL Supabase stack only (hosted URLs are refused):
npm --prefix backend  run test:integration
npm --prefix frontend run test:integration
```

Database suites live in [`supabase/tests/`](supabase/tests) and read-only audits in [`supabase/verification/`](supabase/verification).

---

## ✦ Repository Map

```text
SmartServe/
├── supabase/      migrations · verification audits · SQL & concurrency tests
├── backend/       Express API: config · controllers · middleware · routes · services · sockets
├── frontend/      React app: components · pages · layouts · context · services · utils
├── design/        Blender .blend masters for the 3D artwork
└── docs/          architecture · database schema · API · security · creative assets
```

📚 **Docs:** [Architecture](docs/architecture.md) · [Database Schema](docs/database-schema.md) · [API](docs/api-documentation.md) · [Security](docs/security.md) · [Creative Assets](docs/creative-assets.md) · [Blender 3D](design/blender/phase-3/README.md) · [DB Tests](supabase/tests/README.md)

---

## ✦ Roadmap

```text
 ✅ Phase 1   Infrastructure, Supabase schema, RLS, JWT + RBAC, Socket.IO handshake
 ✅ Phase 2   Authentication · restaurant onboarding · workspaces · staff invitations
 ✅ Phase 3   Owner dashboard · restaurant settings · Blender-rendered visuals
 ✅ Phase 4   Menu management, variants, add-ons &amp; private WebP storage (pending hosted M005)
 ⏳ Phase 5   Tables &amp; signed QR codes
 ░░ Phase 6   Guest QR landing &amp; menu browsing
 ░░ Phase 7   Cart, ordering, server-side pricing
 ░░ Phase 8   Kitchen Display System (real-time)
 ░░ Phase 9   Waiter console &amp; service requests
 ░░ Phase 10  Live order tracking &amp; Socket.IO revalidation
 ░░ Phase 11  Billing, tax &amp; receipts
 ░░ Phase 12  Inventory &amp; stock alerts
 ░░ Phase 13  Owner analytics
 ░░ Phase 14  Security hardening, load &amp; accessibility QA
 ░░ Phase 15  Production deployment, CI/CD, observability
```

---

<div align="center">

<sub>Built with warm stone, walnut, brass &amp; terracotta — **SmartServe** · Hospitality, engineered.</sub>

</div>
