# SmartServe — Smart QR Restaurant Ordering & Management System

SmartServe is a multi-restaurant SaaS platform for cafés and restaurants that connects **Customers**, **Owners**, **Kitchen Staff**, and **Waiters** around table-level QR ordering and real-time floor operations.

> **Current Milestone:** Phase 1 — Monorepo architecture, Express + Mongoose + Socket.IO backend foundation, Vite + React + Tailwind CSS frontend shell, and core system documentation.

---

## Technology Stack

| Layer | Technologies |
| --- | --- |
| **Frontend** | React 18, Vite, Tailwind CSS, React Router, Axios, Lucide React |
| **Backend** | Node.js (ESM), Express.js, Mongoose, Socket.IO, CORS, dotenv, Nodemon |
| **Database** | MongoDB Atlas (multi-tenant `restaurantId`-scoped schema design) |
| **Planned Auth** | JWT & `bcryptjs` (Phase 2) |

---

## Monorepo Structure

```text
SmartServe/
├── backend/
│   ├── src/
│   │   ├── config/          # Environment loading, MongoDB connection, CORS policy
│   │   ├── controllers/     # HTTP route controllers (health.controller.js)
│   │   ├── middleware/      # Request logger, 404 handler, centralized error handler
│   │   ├── models/          # Mongoose models & multi-tenant plugin scaffold
│   │   ├── routes/          # Express API router mounting (/api/health)
│   │   ├── services/        # Business logic & health snapshot aggregation
│   │   ├── sockets/         # Socket.IO server setup & tenant room helpers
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
│   │   ├── context/         # Global AppContext (health state & future tenant context)
│   │   ├── hooks/           # Custom React hooks (useHealthCheck)
│   │   ├── layouts/         # MainLayout wrapper (Navbar, Outlet, Footer)
│   │   ├── pages/           # Route-level pages (HomePage, NotFoundPage)
│   │   ├── services/        # Axios client & API service modules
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
│   ├── architecture.md      # System architecture & multi-tenant design
│   ├── database-schema.md   # MongoDB Atlas collections, relationships & indexes
│   └── api-documentation.md # REST & Socket.IO contracts
├── package.json
└── README.md
```

---

## Getting Started

### Prerequisites

- Node.js `>= 20.x` (tested on Node `v22.x`)
- npm `>= 10.x`
- A MongoDB Atlas cluster (optional for running Phase 1 health check in development; required for connected DB state and Phase 2+)

### 1. Install Dependencies

From the repository root:

```bash
npm run install:all
```

Or install each package individually:

```bash
npm --prefix backend install
npm --prefix frontend install
```

### 2. Configure Environment Variables

Copy the example files and supply your own credentials (never commit `.env` files):

```bash
# Backend
cp backend/.env.example backend/.env

# Frontend
cp frontend/.env.example frontend/.env
```

Key backend variables (`backend/.env`):

| Variable | Description | Example |
| --- | --- | --- |
| `NODE_ENV` | Runtime environment (`development` / `production`) | `development` |
| `PORT` | Express server port | `5000` |
| `MONGODB_URI` | MongoDB Atlas connection string | `mongodb+srv://user:pass@cluster.mongodb.net/smartserve` |
| `CORS_ORIGINS` | Comma-separated list of allowed frontend origins | `http://localhost:5173` |
| `APP_NAME` | Service display name | `SmartServe API` |
| `APP_VERSION` | Semantic API version | `0.1.0` |

Key frontend variables (`frontend/.env`):

| Variable | Description | Example |
| --- | --- | --- |
| `VITE_API_BASE_URL` | Base URL used by Axios | `http://localhost:5000/api` |
| `VITE_API_PROXY_TARGET` | Local Vite dev proxy target for `/api` | `http://localhost:5000` |

### 3. Run in Development

Open two terminals from the repository root:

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

## Planned Roadmap

- **Phase 1 (Complete):** Monorepo structure, Express/Mongoose/Socket.IO foundation, Vite/React/Tailwind landing UI, health endpoint, and architecture docs.
- **Phase 2:** Multi-restaurant onboarding, JWT + bcryptjs authentication, and role-based access control (Owner, Kitchen, Waiter).
- **Phase 3:** Menu management, table & QR code generation, and guest QR browsing/ordering flow.
- **Phase 4:** Real-time Kitchen Display System (KDS) and Waiter table assistance console via Socket.IO.
- **Phase 5:** Billing summary, inventory tracking, and owner operational analytics.
