# SmartServe — API Documentation

This document defines the REST API conventions, Phase 1 implemented endpoints, and planned API & Socket.IO contracts for future phases.

---

## 1. Base URL & Headers

- **Local Development Base URL:** `http://localhost:5000/api`
- **Content-Type:** `application/json`
- **Tenant Header (Multi-Restaurant Ready):** `X-Restaurant-Id` *(reserved for future tenant-scoped endpoints where applicable)*

---

## 2. Standard Response Envelopes

### Success Response

```json
{
  "success": true,
  "message": "Human-readable status message",
  "data": {}
}
```

### Error Response

```json
{
  "success": false,
  "error": {
    "code": "MACHINE_READABLE_ERROR_CODE",
    "message": "Clear description of what failed"
  }
}
```

> In `development` mode, error responses may also include a `stack` property for debugging. Stack traces are omitted in `production`.

---

## 3. Phase 1 Endpoints (Implemented)

### Health Check

Verifies that the Express API, Socket.IO gateway, and MongoDB connection layer are reachable and reports runtime status.

- **Endpoint:** `GET /api/health`
- **Authentication:** Public

#### Example Response (`200 OK`)

```json
{
  "success": true,
  "message": "SmartServe API is healthy",
  "data": {
    "service": "SmartServe API",
    "version": "0.1.0",
    "status": "ok",
    "environment": "development",
    "timestamp": "2026-12-09T07:30:00.000Z",
    "uptimeSeconds": 14,
    "architecture": {
      "multiTenantReady": true,
      "tenantHeader": "X-Restaurant-Id"
    },
    "database": {
      "configured": true,
      "status": "connected",
      "readyState": 1
    },
    "realtime": {
      "initialized": true,
      "connectedClients": 0
    }
  }
}
```

#### Database `readyState` Reference

| Value | Label | Meaning |
| --- | --- | --- |
| `0` | `disconnected` | No active MongoDB connection (or `MONGODB_URI` not set in dev) |
| `1` | `connected` | Connected to MongoDB Atlas |
| `2` | `connecting` | Connection handshake in progress |
| `3` | `disconnecting` | Closing connection |

---

## 4. Planned Endpoints (Upcoming Phases)

The routes below are architectural placeholders for Phases 2–5 and are **not implemented in Phase 1**:

| Phase | Domain | Planned Routes |
| --- | --- | --- |
| **Phase 2** | Auth & Tenancy | `POST /api/auth/register-owner`, `POST /api/auth/login`, `GET /api/auth/me`, `POST /api/restaurants` |
| **Phase 3** | Menus & Tables | `GET/POST/PATCH/DELETE /api/menu/categories`, `GET/POST/PATCH/DELETE /api/menu/items`, `GET/POST /api/tables`, `GET /api/public/qr/:qrToken` |
| **Phase 4** | Orders & Service | `POST /api/orders`, `GET /api/orders/kitchen`, `PATCH /api/orders/:id/status`, `POST /api/service-requests`, `PATCH /api/service-requests/:id` |
| **Phase 5** | Bills, Inventory & Analytics | `GET /api/bills/:sessionId`, `GET/POST/PATCH /api/inventory`, `GET /api/analytics/summary` |

---

## 5. Planned Socket.IO Events (Upcoming Phases)

All real-time events will be broadcast inside tenant-scoped rooms (`backend/src/sockets/index.js`):

- `restaurant:{restaurantId}:kitchen` — `order:created`, `order:updated`
- `restaurant:{restaurantId}:waiter` — `order:ready`, `service:requested`, `service:updated`
- `restaurant:{restaurantId}:table:{tableId}` — `order:status_changed`, `bill:updated`
