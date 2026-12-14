# SmartServe — API Documentation

This document defines the REST API conventions, Phase 1 / Migration 001 implemented endpoints, PostgreSQL/Supabase error mappings, and planned API & Socket.IO contracts for upcoming phases.

---

## 1. Base URL & Headers

- **Local Development Base URL:** `http://localhost:5000/api`
- **Content-Type:** `application/json`
- **Authentication Header (Protected Routes):** `Authorization: Bearer <supabase_access_token>`
- **Tenant Header (Restaurant-Scoped Routes):** `X-Restaurant-Id: <restaurant_uuid>` *(verified server-side against `public.restaurant_members` under RLS; omitted when no restaurant is selected)*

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
    "message": "Clear, sanitized description of what failed"
  }
}
```

> Raw SQL, database internals, tokens, and secrets are never exposed in error payloads. Stack traces appear only in `development`. On restaurant-scoped operational routes, `requireRestaurantRole` also returns `403 RESTAURANT_INACTIVE` if `restaurants.is_active = false` (owner recovery/reactivation routes opt in with `{ allowInactiveRestaurant: true }`).

---

## 3. PostgreSQL / Supabase Error Mappings (`errorHandler.js`)

| Source Code / Hint | HTTP Status | API Error Code |
| --- | --- | --- |
| `23505` | `409` | `DUPLICATE_RESOURCE` |
| `23503` | `400` | `FOREIGN_KEY_VIOLATION` |
| `23502`, `23514`, `22023` | `400` | `VALIDATION_ERROR` |
| `22P02` | `400` | `INVALID_IDENTIFIER` |
| `42501` | `403` | `FORBIDDEN` |
| `40P01`, `40001` | `409` | `CONCURRENT_MODIFICATION` |
| `PGRST116` | `404` | `RESOURCE_NOT_FOUND` |
| `P0001` (`HINT: LAST_ACTIVE_OWNER_REQUIRED`) | `409` | `LAST_ACTIVE_OWNER_REQUIRED` |
| `P0001` (`HINT: ACTIVE_MEMBERSHIPS_EXIST`) | `409` | `ACTIVE_MEMBERSHIPS_EXIST` |
| `P0001` (`HINT: TARGET_PROFILE_INACTIVE`) | `409` | `TARGET_PROFILE_INACTIVE` |
| `P0001` (`HINT: ACTIVE_OWNER_REQUIRED`) | `409` | `ACTIVE_OWNER_REQUIRED` |
| `P0001` (`HINT: RESTAURANT_NOT_FOUND`) | `404` | `RESTAURANT_NOT_FOUND` |
| `P0001` (`HINT: ACTIVE_MEMBERSHIP_NOT_FOUND`) | `404` | `ACTIVE_MEMBERSHIP_NOT_FOUND` |
| `P0001` (`HINT: SETTINGS_VERSION_CONFLICT`) | `409` | `SETTINGS_VERSION_CONFLICT` |
| `22023` (`HINT: UNSUPPORTED_CURRENCY` / `INVALID_TIMEZONE` / `INVALID_TAX_RATE` / `INVALID_RESTAURANT_NAME` / `INVALID_CONTACT_EMAIL` / `INVALID_CONTACT_PHONE` / `INVALID_ADDRESS`) | `400` | `VALIDATION_ERROR` |
| `P0001` (unrecognized hint) | `400` | `DATABASE_RULE_VIOLATION` |

---

## 4. Implemented Endpoints

### Health Check

Verifies Express API reachability, Socket.IO status, and Supabase API availability using only `SUPABASE_PUBLISHABLE_KEY` (never a secret key). Explicitly reports `schemaReady: null` (`schemaStatus: "not_checked"`) because unprivileged health probes do not inspect protected PostgreSQL tables.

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
    "timestamp": "2026-12-09T09:15:00.000Z",
    "uptimeSeconds": 14,
    "architecture": {
      "multiTenantReady": true,
      "tenantHeader": "X-Restaurant-Id"
    },
    "database": {
      "provider": "supabase-postgresql",
      "configured": true,
      "apiStatus": "reachable",
      "httpStatus": 200,
      "schemaReady": null,
      "schemaStatus": "not_checked",
      "latencyMs": 38
    },
    "realtime": {
      "initialized": true,
      "connectedClients": 0
    }
  }
}
```

#### `database.apiStatus` Values

| Value | Meaning |
| --- | --- |
| `not_configured` | `SUPABASE_URL` or `SUPABASE_PUBLISHABLE_KEY` is not set (dev boots gracefully) |
| `reachable` | Supabase Auth health endpoint returned HTTP `2xx` |
| `auth_rejected` | Supabase returned HTTP `401`/`403` (invalid or rejected publishable key) |
| `degraded` | Supabase returned another non-`2xx` HTTP status (e.g., `5xx` or paused project) |
| `unreachable` | Network failure, DNS failure, or request timeout |

---

## 5. Implemented & Planned Endpoints

### `GET /api/me` *(Implemented — Phase 2.1)*
- **Middleware:** `requireAuth` (does not require `public.profiles` so new accounts can inspect onboarding eligibility).
- **Returns:** `{ authUser: { id, email, emailConfirmed }, accountStatus, profile, memberships }`.

### `POST /api/restaurants/onboard` *(Implemented — Phase 2.2)*
- **Middleware:** `requireAuth` → `onboardingRateLimiter` (supplemental burst limiter) → `onboardRestaurantHandler` → `req.supabase.rpc('onboard_restaurant_owner', ...)`.
- **Headers:** `Authorization: Bearer <jwt>`, optional `Idempotency-Key: <uuid>` (must match `body.requestId` if both are supplied).
- **Success:** `201 Created` on fresh provisioning; `200 OK` on authorized idempotent replay (`idempotentReplay: true`).
- **Normalized Errors:** `400 VALIDATION_ERROR` / `INVALID_REQUEST_ID`, `403 UNCONFIRMED_EMAIL` / `ACCOUNT_SUSPENDED` / `PROFILE_DEACTIVATED` / `LIFETIME_CREATION_QUOTA_EXCEEDED` / `ONBOARDING_REPLAY_UNAUTHORIZED`, `409 DUPLICATE_SLUG` / `IDEMPOTENCY_KEY_CONFLICT` / `CONCURRENT_MODIFICATION`, `410 ONBOARDING_RESTAURANT_DELETED`, `429 ROLLING_CREATION_QUOTA_EXCEEDED` / `ONBOARDING_RATE_LIMITED` (with `Retry-After` header), `503 SERVICE_UNAVAILABLE`.

| Phase | Domain | Planned Routes / Middleware |
| --- | --- | --- |
| **Phase 2.3** | Invitations & Workspace Switching | `POST /api/memberships/leave` (`requireAuth` + `requireActiveProfile` → `leave_restaurant` RPC), staff invitation endpoints (`accept_restaurant_invitation`), workspace switcher |
| **Phase 3** | Menus & Tables | `GET/POST/PATCH/DELETE /api/menu/categories`, `GET/POST/PATCH/DELETE /api/menu/items`, `GET/POST/PATCH /api/tables`, `GET /api/public/qr/:qrToken` |
| **Phase 4** | Orders & Service | `POST /api/public/qr/orders`, `GET /api/orders/kitchen`, `PATCH /api/orders/:id/status`, `POST /api/public/qr/service-requests`, `PATCH /api/service-requests/:id` |
| **Phase 5** | Bills, Inventory & Analytics | `GET /api/bills/:sessionId`, `GET/POST/PATCH /api/inventory`, `GET /api/analytics/summary` |

### Socket.IO Rooms (`backend/src/sockets/index.js`)
Staff connections authenticate via Supabase Bearer JWT (`socket.handshake.auth.token`) + active profile + active membership in `socket.handshake.auth.restaurantId`, automatically joining only authorized tenant rooms:
- `restaurant:{restaurantId}`
- `restaurant:{restaurantId}:kitchen` (`owner`, `manager`, `kitchen`)
- `restaurant:{restaurantId}:waiter` (`owner`, `manager`, `waiter`)
- `restaurant:{restaurantId}:table:{tableId}` *(Phase 3/4 guest session tracking)*


---

## Phase 2.3 — Workspace Verification Endpoint

### `GET /api/restaurants/current`

- **Auth & Middleware:** `requireAuth` → `requireActiveProfile` → `requireRestaurantRole(['owner', 'manager', 'kitchen', 'waiter'])` (default `allowInactiveRestaurant: false`).
- **Required Headers:**
  - `Authorization: Bearer <supabase_access_token>`
  - `X-Restaurant-Id: <restaurant_uuid>`
- **Database Execution:** Executes through the caller's user-scoped Supabase client (`req.supabase`) under PostgreSQL RLS (no service-role key).
- **Success (`200 OK`):**
  ```json
  {
    "success": true,
    "data": {
      "restaurant": {
        "id": "<uuid>",
        "name": "Spice Terrace",
        "slug": "spice-terrace",
        "currency": "INR",
        "timezone": "Asia/Kolkata",
        "taxRatePercent": 5,
        "isActive": true,
        "city": null,
        "state": null,
        "country": null
      },
      "membership": {
        "id": "<uuid>",
        "restaurantId": "<uuid>",
        "role": "owner",
        "isActive": true,
        "createdAt": "2026-12-12T00:00:00.000Z"
      },
      "operationalStatus": "active"
    }
  }
  ```
- **Error Responses:**
  - `400` (`VALIDATION_ERROR` / `MISSING_RESTAURANT_ID`) — missing or malformed `X-Restaurant-Id`.
  - `401` (`UNAUTHORIZED`) — missing, invalid, or revoked Bearer JWT.
  - `403` (`PROFILE_DEACTIVATED` / `FORBIDDEN` / `RESTAURANT_ACCESS_DENIED`) — deactivated profile or no active membership for the requested restaurant.
  - `403` (`RESTAURANT_INACTIVE`) — restaurant is inactive (`restaurants.is_active = false`).

---

## Phase 2.4 & 2.4.1 — Staff Management & Invitation Endpoints

All endpoints below execute through the caller's user-scoped Supabase JWT client (`req.supabase`) with zero service-role usage. Raw invitation tokens are returned **once** on creation/replacement, are never logged, and are never returned by list endpoints.

### Tenant-Scoped Team & Invitation Routes

**Middleware chain:** `requireAuth` → `requireActiveProfile` → `requireRestaurantRole(['owner', 'manager'])` (requires `Authorization: Bearer <jwt>` and `X-Restaurant-Id: <restaurant_uuid>`, active restaurant only).

| Method & Path | Purpose | Permission Scope |
| --- | --- | --- |
| `GET /api/restaurants/team` | List active and historical team members via `get_restaurant_team(uuid)` (non-PII operational fields; never leaks unrelated restaurant data). | `owner`, `manager` |
| `PATCH /api/restaurants/team/:membershipId/role` | Change a member's role via `update_restaurant_member_role(uuid, uuid, text)`. Body: `{ "role": "manager" \| "kitchen" \| "waiter" }`. | Owner: `manager`/`kitchen`/`waiter` (not owners or self). Manager: `kitchen`/`waiter` only. |
| `POST /api/restaurants/team/:membershipId/revoke` | Deactivate a member's active membership via `revoke_restaurant_member(uuid, uuid)`. | Owner: `manager`/`kitchen`/`waiter`. Manager: `kitchen`/`waiter` only. Never owners or self (use `leave_restaurant`). |
| `GET /api/restaurants/invitations` | List invitations for the active restaurant via `list_restaurant_invitations(uuid)` (returns metadata & derived status `pending`/`expired`/`accepted`/`revoked`; never returns `token` or `token_hash`). | `owner`, `manager` |
| `POST /api/restaurants/invitations` | Create a new invitation via `create_restaurant_invitation(uuid, text, text)`. Body: `{ "email": "...", "role": "manager" \| "kitchen" \| "waiter" }`. Returns `201 Created` with one-time `token` (frontend formats shareable URL as `/invite#token=...`). | Owner: `manager`/`kitchen`/`waiter`. Manager: `kitchen`/`waiter` only. Owner role is forbidden. |
| `POST /api/restaurants/invitations/:id/revoke` | Revoke an open invitation via `revoke_restaurant_invitation(uuid, uuid)`. | Owner: any invitation. Manager: `kitchen`/`waiter` invitations only. |
| `POST /api/restaurants/invitations/:id/replace` | Replace an open or expired invitation and mint a fresh one-time token via `replace_restaurant_invitation(uuid, uuid)`. Returns `201 Created` with one-time `token`. | Owner: any replaceable invitation. Manager: `kitchen`/`waiter` invitations only. |

### Account-Scoped Invitation Acceptance Route

#### `POST /api/invitations/accept`

- **Middleware chain:** `requireAuth` only (intentionally omits `requireActiveProfile` and `requireRestaurantRole` so newly registered, email-confirmed staff without a `public.profiles` row can provision their profile atomically without creating a restaurant).
- **Required Headers:** `Authorization: Bearer <supabase_access_token>` (`X-Restaurant-Id` is not required).
- **Request Body:** `{ "token": "<raw_invitation_token>" }`
- **Behavior:** Calls 1-argument `public.accept_restaurant_invitation(p_token text)`, verifying `auth.users` account existence, non-deletion, non-ban, email confirmation, case-insensitive exact email match, live inviter Auth + profile + role authority, active restaurant, and non-deactivated profile. First-time staff profiles derive `full_name` from `auth.users.raw_user_meta_data->>'full_name'` (collected during signup) with safe fallback to the email local-part or `'SmartServe Team Member'`. Returns `201 Created` on initial acceptance and `200 OK` (`idempotentReplay: true`) on safe replay by the same active recipient.
- **Key Error Codes (`errorHandler.js`):**
  - `400` (`VALIDATION_ERROR`, `INVITATION_INVALID` on malformed token format)
  - `403` (`FORBIDDEN`, `ACCOUNT_SUSPENDED`, `UNCONFIRMED_EMAIL`, `PROFILE_DEACTIVATED`, `ROLE_NOT_PERMITTED`, `INSUFFICIENT_ROLE`, `RESTAURANT_ACCESS_DENIED`, `RESTAURANT_INACTIVE`, `INVITATION_EMAIL_MISMATCH`, `INVITER_AUTHORITY_REVOKED`, `SELF_MODIFICATION_FORBIDDEN`)
  - `404` (`INVITATION_NOT_FOUND`, `INVITATION_INVALID`, `MEMBERSHIP_NOT_FOUND`)
  - `409` (`DUPLICATE_PENDING_INVITATION`, `ALREADY_RESTAURANT_MEMBER`, `INVITATION_ALREADY_ACCEPTED`, `MEMBERSHIP_INACTIVE`, `CONCURRENT_MODIFICATION`, `LAST_ACTIVE_OWNER_REQUIRED`)
  - `410` (`INVITATION_EXPIRED`, `INVITATION_REVOKED`)
  - `429` (`RESTAURANT_INVITATION_QUOTA_EXCEEDED`, `INVITER_INVITATION_QUOTA_EXCEEDED`)

---

## Phase 3 — Owner Dashboard & Restaurant Settings Endpoints

All Phase 3 endpoints execute strictly through the caller's user-scoped Supabase JWT client (`req.supabase`) with zero service-role usage, requiring `Authorization: Bearer <jwt>` and `X-Restaurant-Id: <restaurant_uuid>` on an active restaurant.

### `GET /api/restaurants/dashboard`

- **Middleware chain:** `requireAuth` → `requireActiveProfile` → `requireRestaurantRole(['owner', 'manager'])` (`kitchen` and `waiter` receive `403 FORBIDDEN`).
- **Database Execution:** Invokes `public.get_restaurant_dashboard_summary(p_restaurant_id uuid)` and computes deterministic `profileCompleteness` and `readiness` (strictly from verified implemented milestones — workspace creation, business contact/address completeness, operational preferences, and additional team members; never penalizes unreleased Phase 4+ modules).
- **Success (`200 OK`):** Returns `{ actorRole, restaurant (including settingsVersion), metrics: { activeTeamCount, ownerCount, managerCount, kitchenCount, waiterCount, pendingInvitationsCount }, profileCompleteness, readiness, recentActivity }`. `pendingInvitationsCount` is an exact untruncated count of unexpired, unaccepted, unrevoked, unsuperseded invitations; `recentActivity` returns up to 8 privacy-minimized audit entries (actor/target names and roles only; zero emails, tokens, or hashes).

### `PATCH /api/restaurants/settings`

- **Middleware chain:** `requireAuth` → `requireActiveProfile` → `requireRestaurantRole(['owner'])` (`manager`, `kitchen`, and `waiter` receive `403 FORBIDDEN`).
- **Strict Allow-List Request Body:** Accepts only `settingsVersion` (positive integer for optimistic concurrency) and the 12 editable fields: `name`, `description`, `contactEmail`, `contactPhone`, `address: { line1, city, state, postalCode, country }`, `currency` (12 ISO 4217 allow-listed codes), `timezone` (valid IANA timezone verified against `pg_catalog.pg_timezone_names`), and `taxRatePercent` (`0`–`100`, rounded to 2 decimal places). Any forbidden/unknown field (`id`, `slug`, `isActive`, `role`, `createdAt`, etc.) is rejected with `400 VALIDATION_ERROR`.
- **Database Execution:** Invokes `public.update_restaurant_settings(...)`, re-verifying authoritative `auth.users` eligibility, active profile, active restaurant, and active `owner` membership after acquiring `restaurants(id) FOR UPDATE`, incrementing `settings_version`, and logging `'restaurant_settings_updated'` in `public.restaurant_staff_audit_logs`.
- **Success (`200 OK`):** Returns `{ restaurant }` with the incremented `settingsVersion`.
- **Conflict (`409 SETTINGS_VERSION_CONFLICT`):** Returned when another concurrent session updated settings first; the frontend preserves the owner's draft, loads the latest server values, and offers explicit reconciliation.
