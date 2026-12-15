<div align="center">

<img src="https://capsule-render.vercel.app/api?type=waving&color=0:050816,25:101B3D,55:38206F,80:007F9E,100:00E5FF&height=230&section=header&text=SMARTSERVE&fontSize=68&fontColor=EAFBFF&fontAlignY=38&desc=HOSPITALITY%20OPERATIONS%20%2F%2F%20RE-ENGINEERED&descSize=14&descAlignY=59&animation=fadeIn" width="100%" alt="SmartServe cyberpunk command-center banner" />

# ◈ SMARTSERVE ◈

### THE RESTAURANT OPERATING SYSTEM OF TOMORROW.

**One platform. Every table. Every team. Every operation.**

[![Phase](https://img.shields.io/badge/BUILD-PHASE_3_ACCEPTED-00E5FF?style=for-the-badge&labelColor=080B18)](docs/architecture.md)
[![Database](https://img.shields.io/badge/DATABASE-SUPABASE_POSTGRESQL_17-8B5CF6?style=for-the-badge&labelColor=080B18)](docs/database-schema.md)
[![Security](https://img.shields.io/badge/SECURITY-RLS_FIRST-00D6A3?style=for-the-badge&labelColor=080B18)](docs/security.md)
[![Art](https://img.shields.io/badge/3D_ART-BLENDER_CYCLES-FF9D4D?style=for-the-badge&labelColor=080B18)](docs/creative-assets.md)

<br/>

<img src="docs/assets/hero-restaurant.webp" width="82%" alt="SmartServe's original Blender-rendered restaurant environment" />

<sub>REAL HOSPITALITY. FUTURE-READY OPERATIONS. ORIGINAL BLENDER ARTWORK.</sub>

<br/><br/>

[ SYSTEM OVERVIEW ](#-01--mission-briefing) ·
[ ARCHITECTURE ](#-04--ship-architecture) ·
[ LAUNCH ](#-07--launch-sequence) ·
[ ROADMAP ](#-10--mission-roadmap)

</div>

---

<div align="center">

### TRANSMISSION INCOMING // SMARTSERVE COMMAND NETWORK

| SYSTEM IDENTIFIER | CURRENT DIRECTIVE | OPERATIONAL MODEL |
|:---:|:---:|:---:|
| SS-001 | Restaurant operations | Multi-tenant SaaS |
| CORE | Web application + API | React / Express |
| DATA | PostgreSQL platform | Supabase + RLS |
| SIGNAL | Real-time foundation | Socket.IO |
| ARTIFACT | Original visual assets | Blender / WebP |

**MISSION:** Replace disconnected restaurant workflows with one secure, connected operating system.

</div>

> [!IMPORTANT]
> **Development status:** SmartServe is actively evolving. The repository currently contains the authentication, onboarding, workspace, staff, dashboard, settings, and menu-management foundations. Table QR flows, guest ordering, kitchen operations, waiter service, billing, inventory, and analytics remain future delivery milestones. Migration 005 is locally verified but is still pending hosted deployment approval. See the [architecture](docs/architecture.md) and [security](docs/security.md) documents for precise implementation boundaries.

# 01 / MISSION BRIEFING

### Restaurants shouldn't run on disconnected systems.

A guest should not have to wait for a physical menu. A kitchen should not depend on someone carrying handwritten tickets. An owner should not need five different tools to understand what's happening inside one restaurant.

**SmartServe is being built to connect the entire dining operation.**

Guests, owners, managers, kitchen staff, and waiters will share one restaurant-aware platform — with PostgreSQL enforcing tenant boundaries and a real-time foundation ready for operational workflows.

<div align="center">

<img src="docs/assets/brand-cloche.webp" width="116" alt="SmartServe cloche brand emblem" />

### SCAN. ORDER. SERVE. MANAGE.

ONE CONNECTED RESTAURANT ECOSYSTEM

</div>

## The four operating stations

<table>
<tr>
<td width="50%" valign="top">

### 01 // GUEST TERMINAL

**The customer-facing experience**

- Table-specific QR entry
- Digital menu browsing
- Categories, dishes, and modifiers
- Cart and order placement
- Live order progress
- Waiter assistance requests
- Digital bill and feedback

<sub>Planned operational experience.</sub>

</td>
<td width="50%" valign="top">

### 02 // OWNER COMMAND

**The restaurant control center**

- Restaurant profile and settings
- Multi-restaurant workspaces
- Staff and invitations
- Role-aware dashboard
- Menu and table administration
- Operational analytics
- Inventory visibility

<sub>Foundation and selected management modules implemented; remaining modules are on the roadmap.</sub>

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 03 // KITCHEN STATION

**The preparation workspace**

- Incoming order tickets
- Table and item identification
- Preparation status updates
- Ready-to-serve workflow
- Real-time order communication

<sub>Planned operational module.</sub>

</td>
<td width="50%" valign="top">

### 04 // WAITER STATION

**The service coordination workspace**

- Table assistance requests
- Guest service notifications
- Request acknowledgement
- Bill request handling
- Service status updates

<sub>Planned operational module.</sub>

</td>
</tr>
</table>

---

# 02 / LIVE SYSTEM CAPABILITIES

### WHAT'S BUILT. WHAT'S NEXT.

The following is the current project boundary — not a marketing checklist that marks every planned feature as complete.

| Subsystem | Current state |
|---|---|
| Supabase Auth with PKCE | Implemented |
| Restaurant onboarding and workspace switching | Implemented |
| Multi-restaurant membership and role hierarchy | Implemented |
| Staff invitations and audit trail | Implemented |
| Owner dashboard and restaurant settings | Implemented |
| PostgreSQL migrations 001–004 | Hosted, applied, and audited |
| Menu management and private image storage | Implemented locally; migration 005 awaiting hosted approval |
| Table management and signed QR codes | Planned |
| Guest QR menu and ordering | Planned |
| Kitchen Display System | Planned |
| Waiter console and service requests | Planned |
| Billing and receipts | Planned |
| Inventory and stock alerts | Planned |
| Owner analytics expansion | Planned |

<details>
<summary><b>◈ Current owner workspace visuals</b></summary>

<br/>

<div align="center">
<img src="docs/assets/readiness.webp" width="75%" alt="SmartServe operational readiness visual" />
<br/>
<sub>Operational readiness illustration.</sub>
<br/><br/>
<img src="docs/assets/admin-desk.webp" width="75%" alt="SmartServe restaurant administration desk visual" />
<br/>
<sub>Restaurant administration illustration.</sub>
</div>

</details>

---

# 03 / TECHNOLOGY MATRIX

### THE HARDWARE BEHIND THE EXPERIENCE.

<table>
<tr>
<th>MISSION LAYER</th>
<th>TECHNOLOGY</th>
<th>RESPONSIBILITY</th>
</tr>
<tr>
<td><b>Frontend</b></td>
<td>React 18 · Vite 6</td>
<td>Application interface and build pipeline</td>
</tr>
<tr>
<td><b>UI System</b></td>
<td>Tailwind CSS · Lucide React</td>
<td>Styling and interface icons</td>
</tr>
<tr>
<td><b>Navigation</b></td>
<td>React Router v7 Data Router</td>
<td>Routes, layouts, and navigation control</td>
</tr>
<tr>
<td><b>HTTP</b></td>
<td>Axios</td>
<td>API communication</td>
</tr>
<tr>
<td><b>Backend</b></td>
<td>Node.js · Express · ESM</td>
<td>REST API and application services</td>
</tr>
<tr>
<td><b>Real-time</b></td>
<td>Socket.IO</td>
<td>Authenticated real-time connection foundation</td>
</tr>
<tr>
<td><b>Database</b></td>
<td>Supabase · PostgreSQL 17</td>
<td>Relational data, constraints, and RLS</td>
</tr>
<tr>
<td><b>Authentication</b></td>
<td>Supabase Auth</td>
<td>PKCE-based identity and sessions</td>
</tr>
<tr>
<td><b>Image pipeline</b></td>
<td>Multer · Sharp</td>
<td>Server-side image handling and WebP processing</td>
</tr>
<tr>
<td><b>3D artwork</b></td>
<td>Blender 5.3 · Cycles</td>
<td>Original static visual assets</td>
</tr>
</table>

<div align="center">

REACT UI → EXPRESS GATEWAY → POSTGRESQL AUTHORITY

</div>

---

# 04 / SHIP ARCHITECTURE

### ONE CORE. MULTIPLE ACCESS STATIONS.

~~~mermaid
flowchart TB
    subgraph CLIENTS["01 // CLIENT INTERFACES"]
        WEB["React + Vite Application"]
        OWNER["Owner / Manager Workspace"]
        TEAM["Kitchen / Waiter Roles"]
    end

    subgraph IDENTITY["02 // IDENTITY"]
        AUTH["Supabase Auth · PKCE"]
        PROFILE["Verified User Profile"]
        TENANT["Active Restaurant Membership"]
    end

    subgraph SERVER["03 // APPLICATION GATEWAY"]
        API["Express REST API"]
        MW["Auth → Profile → Role Middleware"]
        SOCKET["Socket.IO Gateway"]
        SERVICE["Domain Services"]
    end

    subgraph DATA["04 // DATA AUTHORITY"]
        DB[("PostgreSQL 17")]
        RLS["Row Level Security"]
        RPC["Hardened Database RPCs"]
    end

    WEB --> AUTH
    OWNER --> WEB
    TEAM --> WEB
    WEB --> API
    WEB -.-> SOCKET
    AUTH --> PROFILE
    PROFILE --> TENANT
    API --> MW
    MW --> SERVICE
    SOCKET -.-> TENANT
    SERVICE --> DB
    DB --> RLS
    SERVICE --> RPC
    RPC --> DB
~~~

## The trust boundary

SmartServe is designed around a simple principle:

**The browser requests access. The API verifies context. PostgreSQL enforces authority.**

1. The frontend authenticates through Supabase Auth using PKCE.
2. API requests carry the caller's Bearer JWT and active X-Restaurant-Id.
3. Express verifies the caller, active profile, restaurant membership, and required role.
4. The backend creates a stateless, user-scoped Supabase client.
5. PostgreSQL evaluates permissions using the authenticated user's identity and RLS policies.

> [!NOTE]
> Express does not silently bypass RLS using a service-role or secret key. The current architecture uses the publishable key with the caller's JWT for user-scoped database access.

## Multi-tenant by design

One account can belong to multiple restaurants and hold a different role in each workspace.

~~~mermaid
erDiagram
    AUTH_USERS ||--|| PROFILES : identity
    PROFILES ||--o{ RESTAURANT_MEMBERS : memberships
    RESTAURANTS ||--o{ RESTAURANT_MEMBERS : contains
    RESTAURANTS ||--o{ RESTAURANT_INVITATIONS : invites
    RESTAURANTS ||--o{ RESTAURANT_STAFF_AUDIT_LOGS : records
~~~

**Roles:** owner · manager · kitchen · waiter

Tenant isolation is enforced in PostgreSQL, not trusted to frontend filtering alone.

---

# 05 / SECURITY SHIELD

### SECURITY IS PART OF THE ARCHITECTURE — NOT A LATER PATCH.

| Security control | Implementation |
|---|---|
| Authentication | Supabase Auth with PKCE |
| Tenant isolation | PostgreSQL Row Level Security |
| API authorization | Layered authentication, profile, and role middleware |
| Database access | Per-request user-scoped Supabase clients |
| Sensitive database mutations | Hardened SECURITY DEFINER RPCs |
| Invitation tokens | Cryptographically random tokens; SHA-256 hashes stored |
| Session transitions | Session-bound request handling and tenant-state cleanup |
| Settings conflicts | Optimistic concurrency using settings_version |
| Migration integrity | Applied migrations are SHA-256 pinned |
| Private menu media | Private Storage design with signed URLs |

### Role access model

| Capability | Owner | Manager | Kitchen | Waiter |
|---|:---:|:---:|:---:|:---:|
| Dashboard metrics | ✓ | ✓ | — | — |
| Restaurant settings | ✓ | — | — | — |
| Team and invitations | ✓ | ✓ | — | — |
| Manage manager membership | ✓ | — | — | — |
| Manage kitchen / waiter membership | ✓ | ✓ | — | — |
| Voluntary restaurant departure | ✓* | ✓ | ✓ | ✓ |

*The last active owner cannot leave while doing so would leave the restaurant without an owner.*

For the complete policy boundaries, inactive-venue behavior, concurrency model, and mandatory real-time launch controls, see **[Security Architecture](docs/security.md)**.

---

# 06 / DATABASE FLIGHT RECORDER

### POSTGRESQL 17 // MIGRATION HISTORY

| Migration | Subsystem | Hosted status |
|:---:|---|:---:|
| 001 | Core schema, profiles, restaurants, memberships, RLS and RPCs | APPLIED |
| 002 | Onboarding quotas and idempotency | APPLIED |
| 003 | Staff invitations, role hierarchy and audit logs | APPLIED |
| 004 | Owner dashboard and restaurant settings | APPLIED |
| 005 | Menu management and private media storage | LOCAL VERIFIED · HOSTED APPROVAL PENDING |

**Database verification:** Migrations 001–004 have passed the documented hosted catalog audits (87/87 PASS).

Migration 005 has passed the documented local verification suite (49/49 PASS) and remains subject to hosted deployment approval.

~~~text
DATABASE STATUS
├── PostgreSQL          17.12
├── Hosted migrations   001 — 004
├── Hosted audit        87 / 87 PASS
├── Migration 005       Locally verified
└── Hosted M005         Pending approval
~~~

See [Database Schema](docs/database-schema.md) and [Database Tests](supabase/tests/README.md).

---

# 07 / LAUNCH SEQUENCE

### GET THE DEVELOPMENT ENVIRONMENT ONLINE.

## Prerequisites

- Node.js 20+
- npm 10+
- Git
- A Supabase project for database-backed functionality

## 01 — Clone the repository

~~~bash
git clone https://github.com/MJ-Meet/SmartServe.git
cd SmartServe
~~~

## 02 — Install dependencies

~~~bash
npm run install:all
~~~

## 03 — Configure environment variables

Create local environment files:

~~~bash
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env
~~~

**Backend — backend/.env**

| Variable | Purpose |
|---|---|
| NODE_ENV | Runtime environment |
| PORT | Express server port |
| SUPABASE_URL | Supabase project URL |
| SUPABASE_PUBLISHABLE_KEY | Publishable key for user-scoped access |
| CORS_ORIGINS | Allowed frontend origins |

**Frontend — frontend/.env**

| Variable | Purpose |
|---|---|
| VITE_API_BASE_URL | Backend API base URL |
| VITE_SUPABASE_URL | Supabase project URL |
| VITE_SUPABASE_PUBLISHABLE_KEY | Supabase browser publishable key |

> [!CAUTION]
> Never commit .env files. Never expose a Supabase secret key in frontend code or any VITE_* variable. Secret keys bypass RLS and are not required by the documented user-scoped request architecture.

## 04 — Start the backend

~~~bash
npm run dev:backend
~~~

Backend health endpoint:

~~~text
http://localhost:5000/api/health
~~~

## 05 — Start the frontend

Open a second terminal:

~~~bash
npm run dev:frontend
~~~

Frontend:

~~~text
http://localhost:5173
~~~

<div align="center">

BOOT SEQUENCE COMPLETE // DEVELOPMENT ENVIRONMENT READY

</div>

---

# 08 / TEST & VERIFICATION BAY

### DON'T JUST BUILD IT. VERIFY IT.

Run the automated suites from the repository root:

~~~bash
# Backend unit and regression tests
npm run test:backend

# Frontend mounted lifecycle tests
npm run test:frontend

# Both test suites
npm test

# Production frontend build
npm run build:frontend
~~~

The repository also includes:

- Database security tests in supabase/tests/
- Read-only migration verification in supabase/verification/
- Backend integration tests
- Frontend integration tests

**Local Supabase integration tests only:** the integration suites are intended for a disposable local Supabase stack. Follow the test documentation and do not point destructive test workflows at a hosted project.

~~~bash
npm --prefix backend run test:integration
npm --prefix frontend run test:integration
~~~

---

# 09 / REPOSITORY DECK

### EXPLORE THE ENGINE ROOM.

~~~text
SmartServe/
│
├── backend/
│   └── src/
│       ├── config/          # Environment and Supabase clients
│       ├── controllers/     # HTTP controllers
│       ├── middleware/      # Auth, profile, role and error handling
│       ├── routes/          # REST API routes
│       ├── services/        # Application and domain services
│       ├── sockets/         # Socket.IO gateway
│       └── utils/           # Shared backend utilities
│
├── frontend/
│   └── src/
│       ├── assets/          # Static and Blender-rendered assets
│       ├── components/      # Reusable interface components
│       ├── context/         # Auth and workspace state
│       ├── hooks/           # Shared React hooks
│       ├── layouts/         # Application layouts
│       ├── pages/           # Application pages
│       └── services/        # API and Supabase clients
│
├── supabase/
│   ├── migrations/          # Versioned database migrations
│   ├── tests/               # SQL and concurrency tests
│   └── verification/        # Read-only database audits
│
├── docs/
│   ├── assets/              # README and product artwork
│   ├── architecture.md
│   ├── database-schema.md
│   ├── api-documentation.md
│   ├── security.md
│   └── creative-assets.md
│
├── design/
│   └── blender/             # Original Blender scene masters
│
├── package.json
└── README.md
~~~

## Technical archives

| Archive | Documentation |
|---|---|
| Architecture blueprints | [System Architecture](docs/architecture.md) |
| Database specifications | [Database Schema](docs/database-schema.md) |
| API contracts | [API Documentation](docs/api-documentation.md) |
| Security protocols | [Security Architecture](docs/security.md) |
| Visual asset inventory | [Creative Assets](docs/creative-assets.md) |
| 3D production files | [Blender Phase 3](design/blender/phase-3/README.md) |
| Database verification | [SQL Test Suite](supabase/tests/README.md) |

---

# 10 / MISSION ROADMAP

### THE NEXT SYSTEM UPGRADES.

~~~mermaid
flowchart TD
    P1["PHASE 01<br/>Infrastructure & Core Architecture<br/>COMPLETE"]
    P2["PHASE 02<br/>Authentication, Onboarding & Workspaces<br/>COMPLETE"]
    P3["PHASE 03<br/>Dashboard, Settings & 3D Visuals<br/>COMPLETE"]
    P4["PHASE 04<br/>Menu Management & Media<br/>LOCAL VERIFIED · HOSTED PENDING"]
    P5["PHASE 05<br/>Tables & Signed QR Codes"]
    P6["PHASE 06<br/>Guest QR Menu"]
    P7["PHASE 07<br/>Cart & Ordering"]
    P8["PHASE 08<br/>Kitchen Display System"]
    P9["PHASE 09<br/>Waiter Console"]
    P10["PHASE 10<br/>Live Order Tracking"]
    P11["PHASE 11<br/>Billing & Receipts"]
    P12["PHASE 12<br/>Inventory"]
    P13["PHASE 13<br/>Analytics"]
    P14["PHASE 14<br/>Security, Load & Accessibility QA"]
    P15["PHASE 15<br/>Production Deployment"]

    P1 --> P2 --> P3 --> P4 --> P5 --> P6 --> P7
    P7 --> P8 --> P9 --> P10 --> P11 --> P12 --> P13 --> P14 --> P15
~~~

<details>
<summary><b>Future mission objectives</b></summary>

<br/>

- [ ] Table management and signed QR tokens
- [ ] Guest QR landing and menu browsing
- [ ] Cart and server-authoritative pricing
- [ ] Kitchen Display System
- [ ] Waiter console and service requests
- [ ] Live order tracking and Socket.IO revalidation
- [ ] Billing, tax calculations and receipts
- [ ] Inventory management and low-stock alerts
- [ ] Owner analytics and reporting
- [ ] Production security, load and accessibility testing
- [ ] CI/CD, observability and deployment

</details>

> [!WARNING]
> Private operational Socket.IO events must not be introduced until the post-handshake security controls documented in [Security Architecture](docs/security.md) are implemented and verified.

---

## ✦ Roadmap

```text
 ✅ Phase 1   Infrastructure, Supabase schema, RLS, JWT + RBAC, Socket.IO handshake
 ✅ Phase 2   Authentication · restaurant onboarding · workspaces · staff invitations
 ✅ Phase 3   Owner dashboard · restaurant settings · Blender-rendered visuals
 ✅ Phase 4   Menu management, variants, add-ons & private WebP storage (pending hosted M005)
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
# 11 / CONTRIBUTION UPLINK

### HELP BUILD THE NEXT GENERATION OF RESTAURANT SOFTWARE.

Ideas, bug reports, improvements, and pull requests are welcome.

1. Fork the repository.
2. Create a focused feature branch.
3. Make your changes.
4. Run the relevant tests.
5. Submit a pull request with a clear description.


Please keep changes consistent with the existing architecture, tenant-isolation rules, and migration-safety requirements.

---

# 12 / FINAL TRANSMISSION

<div align="center">

<img src="https://capsule-render.vercel.app/api?type=waving&color=0:00E5FF,35:38206F,70:101B3D,100:050816&height=170&section=footer&text=SERVICE%20BEYOND%20LIMITS&fontSize=30&fontColor=FFFFFF&fontAlignY=55" width="100%" alt="SmartServe final transmission banner" />

### THE FUTURE OF DINING IS CONNECTED.

**Built with engineering. Inspired by hospitality. Designed to scale.**

<br/>

[![Explore SmartServe](https://img.shields.io/badge/EXPLORE-SMARTSERVE-00E5FF?style=for-the-badge&logo=github&logoColor=white)](https://github.com/MJ-Meet/SmartServe)

<br/>

SMARTSERVE // SS-001

SIGNAL: ACTIVE

MISSION: IN PROGRESS

<sub>Crafted with curiosity, code, and a vision for better restaurant operations.</sub>

**Hospitality, re-engineered.**

</div>