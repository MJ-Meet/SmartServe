# SmartServe — Smart QR Restaurant Ordering & Management System

SmartServe is a multi-restaurant SaaS platform for cafés and restaurants that connects **Customers**, **Owners**, **Kitchen Staff**, and **Waiters** around table-level QR ordering and real-time floor operations.

> **Current Milestone:** **Phase 1 Complete** — Infrastructure Foundation, hardened Supabase PostgreSQL Migration `001` (`auth.users`, `public.profiles`, `public.restaurants`, `public.restaurant_members`, RLS, triggers, RPCs) applied & audited on hosted dev (`amwjxkvvnraoynzkyfta`), Express JWT + RBAC middleware, Socket.IO handshake auth, React Supabase/Axios plumbing, permanent mocked & local-Supabase integration suites. Ready for **Phase 2 (Authentication, Restaurant Onboarding & Staff Identity)**.

---

## Technology Stack

| Layer | Technologies |
| --- | --- |
| **Frontend** | React 18, Vite, Tailwind CSS, React Router, Axios, Lucide React, `@supabase/supabase-js` |
| **Backend** | Node.js (ESM), Express.js, `@supabase/supabase-js`, Socket.IO, CORS, dotenv, Nodemon |
| **Database & Auth** | Supabase PostgreSQL (UUID primary keys, composite FKs, Row Level Security) & Supabase Auth |

---

## Monorepo Structure

```text
SmartServe/
├── supabase/
│   ├── config.jsonc                              # Pinned Supabase CLI 3.5.0 local stack config (PostgreSQL 17)
│   ├── migrations/
│   │   └── 20261209095000_init_core_schema.sql   # Applied Migration 001: tables, triggers, RPCs, grants, RLS & assertions
│   ├── verification/
│   │   └── 001_post_migration_audit.sql          # 10-query read-only exact-signature, privilege, trigger & constraint audit
│   └── tests/                                    # Isolated local PG 17 security/RLS & multi-isolation concurrency suites
├── backend/
│   ├── src/
│   │   ├── config/          # Environment loading, stateless Supabase clients, CORS policy
│   │   ├── controllers/     # HTTP route controllers (health.controller.js)
│   │   ├── middleware/      # requireAuth, requireActiveProfile, requireRestaurantRole, errorHandler, logging
│   │   ├── routes/          # Express API router mounting (/api/health)
│   │   ├── services/        # Business logic & health snapshot aggregation
│   │   ├── sockets/         # Socket.IO server with JWT + tenant membership handshake auth
│   │   ├── utils/           # AppError, asyncHandler, standardized API responses
│   │   ├── app.js           # Express app assembly
│   │   └── server.js        # HTTP + Socket.IO bootstrap & graceful shutdown
│   ├── .env.example
│   ├── nodemon.json
│   └── package.json
├── frontend/
│   ├── public/
│   │   └── favicon.svg
│   ├── src/
│   │   ├── assets/          # Brand mark SVG component
│   │   ├── components/      # Reusable UI primitives, layout, and landing sections
│   │   ├── context/         # Global AppContext (health telemetry & synchronous restaurant ID ref)
│   │   ├── hooks/           # Custom React hooks (useHealthCheck)
│   │   ├── layouts/         # MainLayout wrapper (Navbar, Outlet, Footer)
│   │   ├── pages/           # Route-level pages (HomePage, NotFoundPage)
│   │   ├── services/        # supabaseClient, Axios apiClient (Bearer + X-Restaurant-Id), healthService
│   │   ├── utils/           # Class-name & formatting helpers
│   │   ├── App.jsx          # Router and provider setup
│   │   ├── main.jsx         # React DOM mount
│   │   └── index.css        # Tailwind CSS entry & base styles
│   ├── .env.example
│   ├── tailwind.config.js
│   ├── postcss.config.js
│   ├── vite.config.js
│   └── package.json
├── docs/
│   ├── architecture.md      # System architecture, JWT pass-through & RLS design
│   ├── database-schema.md   # Supabase PostgreSQL tables, constraints, triggers & RLS policies
│   └── api-documentation.md # REST, /api/health & PostgreSQL error contracts
├── package.json
└── README.md
```

---

## Getting Started

### Prerequisites

- Node.js `>= 20.x` (tested on Node `v22.x`)
- npm `>= 10.x`
- A Supabase project (Free tier supported; optional for running the local dev server in `not_configured` mode)

### 1. Install Dependencies

From the repository root:

```bash
npm run install:all
```

### 2. Configure Environment Variables

Copy the example files and supply your Supabase project URL and **Publishable** key (never commit `.env` files, and never expose a secret key to the frontend):

```bash
# Backend
cp backend/.env.example backend/.env

# Frontend
cp frontend/.env.example frontend/.env
```

Key backend variables (`backend/.env`):

| Variable | Visibility | Description |
| --- | --- | --- |
| `NODE_ENV` | Server config | Runtime environment (`development` / `production`) |
| `PORT` | Server config | Express server port (`5000`) |
| `SUPABASE_URL` | Public / config | Supabase project URL (`https://<project-ref>.supabase.co`) |
| `SUPABASE_PUBLISHABLE_KEY` | Public / config | Supabase publishable key used for stateless JWT verification and per-request user-scoped RLS clients |
| `CORS_ORIGINS` | Server config | Comma-separated allowed frontend origins (`http://localhost:5173`) |
| `APP_NAME` / `APP_VERSION` | Server config | Service display metadata |

> **Security Note:** `SUPABASE_SECRET_KEY` is intentionally **not** required in Migration 001 (it bypasses RLS and is reserved strictly for future audited server-only workflows).

Key frontend variables (`frontend/.env`):

| Variable | Visibility | Description |
| --- | --- | --- |
| `VITE_API_BASE_URL` | Public | Base URL used by Axios (`http://localhost:5000/api`) |
| `VITE_API_PROXY_TARGET` | Dev-only | Local Vite proxy target (`http://localhost:5000`) |
| `VITE_SUPABASE_URL` | Public | Supabase project URL |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Public | Supabase publishable key for React Auth (never use a secret key in `VITE_*`) |

### 3. Apply Database Migration (Separate Step)

Migration `001` ([supabase/migrations/20261209095000_init_core_schema.sql](supabase/migrations/20261209095000_init_core_schema.sql)) is a one-time forward migration intended to be applied once via Supabase CLI (`supabase db push`) and verified with [supabase/verification/001_post_migration_audit.sql](supabase/verification/001_post_migration_audit.sql).

### 4. Run in Development

```bash
# Terminal 1 — Backend API (with Nodemon auto-reload)
npm run dev:backend

# Terminal 2 — Frontend Vite Dev Server
npm run dev:frontend
```

- Frontend: `http://localhost:5173`
- Backend Health Check: `http://localhost:5000/api/health`

---

### 5. Running Tests

```bash
# Offline mocked unit/regression tests (safe to run without Supabase)
npm --prefix backend test
npm --prefix frontend test

# Real local Supabase integration tests (requires isolated local Supabase PG 17 stack;
# strictly refuses hosted URLs)
# Set LOCAL_SUPABASE_URL, LOCAL_SUPABASE_PUBLISHABLE_KEY, and LOCAL_DATABASE_URL first
npm --prefix backend run test:integration
npm --prefix frontend run test:integration
```

---

## Documentation

- [System Architecture](docs/architecture.md)
- [Database Schema Design](docs/database-schema.md)
- [API Documentation](docs/api-documentation.md)
- [Security Architecture & Real-Time Requirements](docs/security.md)

---

## Verification & Implementation Status (End of Phase 1)

| Layer / Scope | Verification Mode | Current Status |
| --- | --- | --- |
| **Migration 001 DDL, Grants, RLS, Triggers, Constraints** | Hosted read-only audit (`amwjxkvvnraoynzkyfta`, 10 queries, 0 FAIL) + local PG 17 `T1–T11`, `C1–C9` (3× runs), rollback test | **Implemented & Verified** |
| **Express Auth, Active Profile, Role/Inactive-Venue Middleware & Error Handler** | Mocked (`backend/tests/*.test.js`, 12/12) + real local Supabase integration (`backend/tests/integration/`, 3/3) | **Implemented & Verified** |
| **Socket.IO Handshake Auth & Role Room Isolation** | Mocked (`sockets.test.js`) + real local Supabase JWT integration (`I3`) | **Handshake Implemented & Verified** *(post-handshake revocation deferred to Phases 8–10)* |
| **React Supabase Client, Axios Interceptors, Cross-Origin Guard & Health UI** | Mocked/SSR (`frontend/tests/*.test.js`, 3/3) + real local Supabase integration (`F1`) + live Chrome audit (Desktop `1440×900`, Tablet `768×1024`, Mobile `390×844`) + Vite build | **Implemented & Verified** |
| **DB-Layer Onboarding Quotas, Staff Invitations & Auth/Onboarding UI** | Designed & documented in `docs/security.md` | **Deferred to Phase 2** |

---

## Roadmap (15-Phase SmartServe V2.0 Blueprint)

1. **Phase 1 (Complete):** Monorepo foundation, Supabase PostgreSQL Migration `001`, RLS/triggers/RPCs, Express JWT + RBAC middleware, Socket.IO handshake auth, React Supabase/Axios plumbing, landing/health UI, local & hosted verification.
2. **Phase 2 (Next):** Authentication (register, login, logout, email confirmation, password reset), atomic restaurant onboarding + DB-layer abuse/quota controls, workspace switching, and staff invitation & profile provisioning foundation.
3. **Phase 3:** Restaurant profile, settings, tax/currency/timezone configuration, and multi-restaurant owner management.
4. **Phase 4:** Menu categories, menu items, availability toggles, dietary tags, and pricing management.
5. **Phase 5:** Restaurant tables, table status management, and signed QR code generation & printing.
6. **Phase 6:** Guest QR landing, menu browsing, and Express-gated dining session validation.
7. **Phase 7:** Guest cart, order placement, server-side pricing validation, and rate-limited order creation.
8. **Phase 8:** Real-time Kitchen Display System (KDS) and preparation status transitions.
9. **Phase 9:** Waiter floor console, table assistance requests, and service request workflows.
10. **Phase 10:** Live customer order tracking and mandatory Socket.IO post-handshake token/revocation/role reconciliation.
11. **Phase 11:** Consolidated dining-session billing, tax calculations, and receipt summaries.
12. **Phase 12:** Inventory tracking, stock alerts, and menu-item linkage.
13. **Phase 13:** Owner operational analytics, sales summaries, and item performance dashboards.
14. **Phase 14:** End-to-end security hardening, load/performance testing, and accessibility QA.
15. **Phase 15:** Production deployment, CI/CD migration pipelines, backups, and observability.
