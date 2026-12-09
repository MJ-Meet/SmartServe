# SmartServe — Smart QR Restaurant Ordering & Management System

SmartServe is a multi-restaurant SaaS platform for cafés and restaurants that connects **Customers**, **Owners**, **Kitchen Staff**, and **Waiters** around table-level QR ordering and real-time floor operations.

> **Current Milestone:** Phase 2.1 (Migration 001 — Stage 1 Repository Implementation) — Supabase PostgreSQL core schema (`auth.users`, `public.profiles`, `public.restaurants`, `public.restaurant_members`) with RLS, Express JWT + RBAC middleware, Socket.IO handshake authentication, and React Supabase client plumbing.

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
│   ├── migrations/
│   │   └── 20261209095000_init_core_schema.sql  # Core tables, triggers, RPCs, privileges, RLS & pre-commit assertions
│   └── verification/
│       └── 001_post_migration_audit.sql  # Standalone exact-signature ownership, search_path & ACL audit queries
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

## Documentation

- [System Architecture](docs/architecture.md)
- [Database Schema Design](docs/database-schema.md)
- [API Documentation](docs/api-documentation.md)

---

## Roadmap

- **Phase 1 (Complete):** Monorepo structure, Express + Socket.IO foundation, Vite + React + Tailwind landing UI, health endpoint, and architecture docs.
- **Phase 2.1 (Migration 001):** Supabase PostgreSQL migration (`restaurants`, `profiles`, `restaurant_members`, RLS, triggers, onboarding/self-offboarding RPCs) and Express/React Supabase integration.
- **Phase 2.2:** React Supabase Auth UI (login, signup, onboarding) and Express onboarding/staff management endpoints.
- **Phase 3:** Tables, QR tokens, menu management, and Express-gated guest QR browsing/ordering.
- **Phase 4:** Real-time Kitchen Display System (KDS) and Waiter table assistance console via Socket.IO.
- **Phase 5:** Consolidated session bills, inventory tracking, and owner operational analytics.
