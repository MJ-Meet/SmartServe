# SmartServe — System Architecture

This document describes the architectural blueprint of SmartServe, designed from Phase 1 to support **multiple independent restaurants** and **four role-based interfaces** cleanly as the codebase grows.

---

## 1. High-Level System Overview

```text
                        ┌──────────────────────────────────────────────┐
                        │           SmartServe Web Frontend            │
                        │        (React + Vite + Tailwind CSS)         │
                        │                                              │
                        │  • Customer QR App     • Owner Console       │
                        │  • Kitchen Display     • Waiter Console      │
                        └───────────────┬──────────────┬───────────────┘
                                        │              │
                            REST (Axios)│              │WebSocket (Socket.IO)
                                        ▼              ▼
                        ┌──────────────────────────────────────────────┐
                        │          SmartServe Backend Service          │
                        │       (Node.js + Express + Socket.IO)        │
                        │                                              │
                        │  Routes → Middleware → Controllers → Services│
                        │                        │                     │
                        │                    Mongoose                  │
                        └────────────────────────┬─────────────────────┘
                                                 │
                                                 ▼
                        ┌──────────────────────────────────────────────┐
                        │                MongoDB Atlas                 │
                        │      (Tenant-scoped collections via          │
                        │            indexed restaurantId)             │
                        └──────────────────────────────────────────────┘
```

---

## 2. Monorepo Design & Separation of Concerns

### Backend (`backend/src/`)

| Directory | Responsibility |
| --- | --- |
| `config/` | Environment parsing (`env.js`), Mongoose lifecycle (`db.js`), and CORS whitelist (`cors.js`). |
| `routes/` | Express routers that map HTTP paths to controllers and attach route-specific middleware. |
| `controllers/` | Thin HTTP adapters that read request inputs, invoke services, and format responses. |
| `services/` | Core domain logic decoupled from Express `req`/`res`, enabling reuse across HTTP and Socket.IO. |
| `models/` | Mongoose schemas, indexes, and shared plugins (`plugins/multiTenant.plugin.js`). |
| `middleware/` | Cross-cutting HTTP concerns: logging, 404 handling, centralized error normalization, and future auth/tenant guards. |
| `sockets/` | Socket.IO server initialization and tenant-scoped room helpers. |
| `utils/` | Shared primitives (`AppError`, `asyncHandler`, `apiResponse`). |

### Frontend (`frontend/src/`)

| Directory | Responsibility |
| --- | --- |
| `layouts/` | Page shells (`MainLayout.jsx`) shared across routes; future phases add role-specific shells (Owner, KDS, Waiter, Customer). |
| `pages/` | Route-level compositions mounted by React Router. |
| `components/` | Reusable UI primitives (`common/`), navigation chrome (`layout/`), and domain sections (`landing/`). |
| `context/` | Application-wide React Context providers (live API health and future active restaurant/session state). |
| `hooks/` | Custom stateful hooks encapsulating API calls, lifecycle cleanup, and real-time subscriptions. |
| `services/` | Axios client configuration (`apiClient.js`) and domain API modules (`healthService.js`). |
| `utils/` | Pure formatting and class-composition utilities. |
| `assets/` | Brand SVG marks and static visual assets. |

---

## 3. Multi-Restaurant (Multi-Tenant) Strategy

SmartServe uses a **shared-database, shared-schema multi-tenant architecture** with strict application-level isolation:

1. **Tenant Boundary (`restaurantId`)**
   - Every operational record (tables, categories, menu items, staff, orders, service requests, inventory, bills) includes a required, indexed `restaurantId` referencing `restaurants._id`.
   - `backend/src/models/plugins/multiTenant.plugin.js` enforces consistent `restaurantId` fields, timestamps, and JSON serialization across tenant-scoped schemas.
2. **Request Tenant Resolution (Prepared for Phase 2+)**
   - CORS explicitly permits the `X-Restaurant-Id` header.
   - Public customer QR routes will resolve `restaurantId` from the signed/encoded restaurant slug or table token; authenticated staff routes will derive `restaurantId` exclusively from the verified JWT payload to prevent cross-tenant spoofing.
3. **Real-Time Socket Isolation**
   - `backend/src/sockets/index.js` defines deterministic room naming conventions:
     - `restaurant:{restaurantId}` — Venue-wide owner/manager broadcasts
     - `restaurant:{restaurantId}:kitchen` — Kitchen Display System ticket updates
     - `restaurant:{restaurantId}:waiter` — Waiter floor assistance and ready-to-serve alerts
     - `restaurant:{restaurantId}:table:{tableId}` — Customer order tracking updates

---

## 4. HTTP Request & Error Lifecycle

1. Incoming request passes through `cors(corsOptions)` → JSON/URL-encoded body parsers → `requestLogger`.
2. Matched routes run through `asyncHandler`, automatically forwarding rejected promises to Express error middleware.
3. Unmatched paths fall through to `notFoundHandler`, creating a `404 ROUTE_NOT_FOUND` `AppError`.
4. `errorHandler` normalizes operational `AppError` instances, malformed JSON payloads, and Mongoose `ValidationError` / `CastError` / duplicate key (`11000`) errors into a consistent JSON error envelope. Stack traces are included only in `development` mode.

---

## 5. Graceful Startup & Shutdown

`backend/src/server.js` creates an explicit Node `http.Server`, binds Socket.IO to it, connects Mongoose via `connectDatabase()`, and starts listening. On `SIGINT` or `SIGTERM`, the server closes active Socket.IO connections, disconnects Mongoose cleanly, and drains the HTTP server before exiting.
