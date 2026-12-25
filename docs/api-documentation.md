<div align="center">

<img src="assets/brand-cloche.webp" alt="SmartServe terracotta cloche emblem" width="110" />

# ✦ API Documentation

### *REST endpoints, tenant headers, PostgreSQL error normalization &amp; Socket.IO contracts.*

[🏠 Home](../README.md) · [Architecture](architecture.md) · [Database Schema](database-schema.md) · **API Docs** · [Security](security.md) · [Creative Assets](creative-assets.md) · [Blender 3D](../design/blender/phase-3/README.md) · [DB Tests](../supabase/tests/README.md)

<br/>

![Base](https://img.shields.io/badge/BASE-/api-C85A32?style=for-the-badge&labelColor=1A1714)
![Auth](https://img.shields.io/badge/AUTH-BEARER_JWT_+_RLS-D4A86A?style=for-the-badge&labelColor=1A1714)
![Tenant](https://img.shields.io/badge/HEADER-X--RESTAURANT--ID-5A3D2B?style=for-the-badge&labelColor=1A1714)

</div>

---

## ✦ Transport Conventions & Envelopes

- **Local Development Base URL:** `http://localhost:5000/api`
- **Authentication Header:** `Authorization: Bearer <supabase_access_token>`
- **Tenant Header:** `X-Restaurant-Id: <restaurant_uuid>` *(verified via `public.restaurant_members` under RLS; omitted when no restaurant is selected)*
- **Inactive Restaurant Guard:** `requireRestaurantRole` returns `403 RESTAURANT_INACTIVE` if `restaurants.is_active = false` unless the route opts in (`{ allowInactiveRestaurant: true }`).

<table>
<tr>
<td width="50%" valign="top">

### ✅ Success Envelope
```json
{
  "success": true,
  "message": "Human-readable status message",
  "data": {}
}
```

</td>
<td width="50%" valign="top">

### 🚫 Error Envelope
```json
{
  "success": false,
  "error": {
    "code": "MACHINE_READABLE_ERROR_CODE",
    "message": "Sanitized description"
  }
}
```
<sub>Raw SQL, tokens, and secrets are never exposed; stack traces render only in <code>development</code>.</sub>

</td>
</tr>
</table>

---

## ✦ Implemented Endpoints (Phases 1–3)

| Method &amp; Path | Auth / Role Scope | RPC / Purpose |
| --- | --- | --- |
| `GET /api/health` | Public | API reachability + Supabase HTTP probe (`schemaReady: null`) |
| `GET /api/me` | `requireAuth` *(profile optional)* | Auth status, `accountStatus`, `profile`, `memberships` |
| `POST /api/restaurants/onboard` | `requireAuth` + burst limiter | Atomic `onboard_restaurant_owner` provisioning (`Idempotency-Key`) |
| `GET /api/restaurants/onboard/:requestId/status` | `requireAuth` | Read-only idempotency lookup |
| `GET /api/restaurants/current` | `owner`, `manager`, `kitchen`, `waiter` | Verified workspace metadata &amp; active role under RLS |
| `GET /api/restaurants/dashboard` | `owner`, `manager` (`403` otherwise) | `get_restaurant_dashboard_summary` + readiness metrics |
| `PATCH /api/restaurants/settings` | `owner` only (`403` otherwise) | Strict 12-field + `settingsVersion` `update_restaurant_settings` RPC |
| `GET /api/restaurants/team` | `owner`, `manager` | `get_restaurant_team` (non-PII operational list) |
| `PATCH /api/restaurants/team/:membershipId/role` | `owner` (`mgr`/`kit`/`wtr`), `manager` (`kit`/`wtr`) | `update_restaurant_member_role` |
| `POST /api/restaurants/team/:membershipId/revoke` | `owner` (`mgr`/`kit`/`wtr`), `manager` (`kit`/`wtr`) | `revoke_restaurant_member` |
| `GET /api/restaurants/invitations` | `owner`, `manager` | `list_restaurant_invitations` (never exposes token or hash) |
| `POST /api/restaurants/invitations` | `owner` (`mgr`/`kit`/`wtr`), `manager` (`kit`/`wtr`) | `create_restaurant_invitation` (returns one-time raw `token`) |
| `POST /api/restaurants/invitations/:id/revoke` | `owner` (any), `manager` (`kit`/`wtr`) | `revoke_restaurant_invitation` |
| `POST /api/restaurants/invitations/:id/replace` | `owner` (any), `manager` (`kit`/`wtr`) | `replace_restaurant_invitation` (one-time `token`) |
| `POST /api/invitations/accept` | `requireAuth` *(profile optional)* | `accept_restaurant_invitation` (supports profile-less confirmed recipients) |

---

## ✦ Implemented Endpoints (Phases 4–7 · Pending Hosted Migrations 005 & 006)

### Phase 4 — Menu Management & Private Media (`owner`, `manager`)
| Method &amp; Path | Purpose |
| --- | --- |
| `GET /api/restaurants/menu/summary` | Authoritative menu metrics (`get_restaurant_menu_summary`) |
| `GET /api/restaurants/menu/categories` | List active/archived menu categories |
| `POST /api/restaurants/menu/categories` | Create category (`create_menu_category`) |
| `PATCH /api/restaurants/menu/categories/:categoryId` | Update category (`update_menu_category`) |
| `POST /api/restaurants/menu/categories/reorder` | Atomic reorder (`reorder_menu_categories`) |
| `POST /api/restaurants/menu/categories/:categoryId/archive` | Archive empty category (`archive_menu_category`) |
| `POST /api/restaurants/menu/categories/:categoryId/restore` | Restore archived category &amp; prior visibility (`restore_menu_category`) |
| `GET /api/restaurants/menu/items` | Paginated items with batched `300s` signed URLs |
| `POST /api/restaurants/menu/items` | Create dish with variants &amp; modifiers (`create_menu_item`) |
| `PATCH /api/restaurants/menu/items/:itemId` | Update dish with optimistic `version` (`update_menu_item`) |
| `POST /api/restaurants/menu/items/:itemId/availability` | Toggle availability (`set_menu_item_availability`) |
| `POST /api/restaurants/menu/items/:itemId/archive` | Archive dish (`archive_menu_item`) |
| `POST /api/restaurants/menu/items/:itemId/restore` | Restore dish &amp; prior visibility (`restore_menu_item`) |
| `POST /api/restaurants/menu/items/bulk` | Bulk availability/archive/category move (`bulk_update_menu_items`) |
| `POST /api/restaurants/menu/items/:itemId/image` | Sanitize WebP via `sharp`, upload, SHA-256 read-back &amp; attach |
| `DELETE /api/restaurants/menu/items/:itemId/image` | Detach &amp; clean up private dish image |
| `GET /api/restaurants/menu/preview` | Authenticated digital menu preview |

### Phase 5–7 — Staff Tables, KDS Orders &amp; Waiter Service Requests
| Method &amp; Path | Role Scope | RPC / Purpose |
| --- | --- | --- |
| `GET /api/restaurants/tables` | `owner`, `manager`, `kitchen`, `waiter` | `list_restaurant_tables` (never exposes raw QR tokens) |
| `POST /api/restaurants/tables` | `owner`, `manager` | `create_restaurant_table` (returns one-time raw `qrToken`) |
| `PATCH /api/restaurants/tables/:tableId` | `owner`, `manager` | `update_restaurant_table` (optimistic `version`) |
| `POST /api/restaurants/tables/:tableId/status` | `owner`, `manager` | `set_restaurant_table_active` (closes sessions &amp; evicts sockets on disable) |
| `POST /api/restaurants/tables/:tableId/regenerate-qr` | `owner`, `manager` | `regenerate_table_qr_token` (rotates QR, closes sessions, evicts sockets) |
| `GET /api/restaurants/orders` | `owner`, `manager`, `kitchen`, `waiter` | `list_restaurant_orders` (optional `?status=...` filter) |
| `POST /api/restaurants/orders/:orderId/status` | Role-scoped (`kitchen` prep, `waiter` serve, `owner`/`manager` all) | `transition_order_status` (strict state machine + optimistic `version`) |
| `GET /api/restaurants/service-requests` | `owner`, `manager`, `waiter` (`kitchen` `403`) | `list_restaurant_service_requests` |
| `POST /api/restaurants/service-requests/:requestId/status` | `owner`, `manager`, `waiter` (`kitchen` `403`) | `update_service_request_status` (optimistic `version`) |

### Phase 5 &amp; 7 — Public Guest QR Gateway (`/api/public/qr/*`, Rate-Limited)
| Method &amp; Path | Auth Header | RPC / Purpose |
| --- | --- | --- |
| `POST /api/public/qr/session` | Body `{ qrToken }` | `guest_resolve_qr_and_open_session` + `300s` guest menu images |
| `GET /api/public/qr/menu` | `X-Guest-Session-Token` | `guest_get_session_menu` + `300s` guest menu images |
| `POST /api/public/qr/orders` | `X-Guest-Session-Token` + `Idempotency-Key` | `guest_place_order` (server-authoritative pricing &amp; tax) |
| `GET /api/public/qr/orders` | `X-Guest-Session-Token` | `guest_list_session_orders` |
| `POST /api/public/qr/service-requests` | `X-Guest-Session-Token` | `guest_create_service_request` (30s cooldown, max 5 open) |
| `GET /api/public/qr/service-requests` | `X-Guest-Session-Token` | `guest_list_session_service_requests` |

### Phase 10 — Advanced Analytics &amp; Reports (`owner`, `manager` ONLY · Pending Migration 007)
| Method &amp; Path | RPC / Purpose |
| --- | --- |
| `GET /api/restaurants/analytics/overview` | `get_analytics_overview` (KPIs, period comparison, daily trend, peak hours, top 5 dishes) |
| `GET /api/restaurants/analytics/sales` | `get_analytics_sales` (daily/weekly/monthly order sales &amp; tax) |
| `GET /api/restaurants/analytics/orders` | `get_analytics_orders` (status funnel, hourly/DOW breakdown, avg/median prep time) |
| `GET /api/restaurants/analytics/menu` | `get_analytics_menu` (snapshot-based item, category, and variant performance) |
| `GET /api/restaurants/analytics/sessions` | `get_analytics_sessions_and_service` (anonymous QR sessions, table utilization, service requests) |
| `GET /api/restaurants/analytics/payments` | Honest `{ available: false, reason: 'PHASE_8_PENDING' }` until Phase 8 Billing is built |
| `GET /api/restaurants/analytics/inventory` | Honest `{ available: false, reason: 'PHASE_9_PENDING' }` until Phase 9 Inventory is built |
| `GET /api/restaurants/analytics/reports/orders` | `get_report_orders_page` (paginated, sorted, filtered orders report + summary totals) |
| `GET /api/restaurants/analytics/reports/{sales\|orders\|menu}/export.csv` | Formula-injection-safe RFC-4180 CSV export matching active filters |

---

## ✦ Endpoint Deep-Dives

<details open>
<summary><b>System Health — <code>GET /api/health</code></b></summary>

<br/>

Probes `${SUPABASE_URL}/auth/v1/health` using only `SUPABASE_PUBLISHABLE_KEY`. Intentionally reports `schemaReady: null` (`schemaStatus: "not_checked"`) because unprivileged probes never inspect protected tables.

```json
{
  "success": true,
  "message": "SmartServe API is healthy",
  "data": {
    "service": "SmartServe API",
    "version": "0.1.0",
    "status": "ok",
    "database": {
      "provider": "supabase-postgresql",
      "configured": true,
      "apiStatus": "reachable",
      "httpStatus": 200,
      "schemaReady": null,
      "schemaStatus": "not_checked",
      "latencyMs": 38
    },
    "realtime": { "initialized": true, "connectedClients": 0 }
  }
}
```

| `database.apiStatus` | Meaning |
| --- | --- |
| `not_configured` | `SUPABASE_URL` or `SUPABASE_PUBLISHABLE_KEY` unset (API boots gracefully) |
| `reachable` | Supabase Auth health returned HTTP `2xx` |
| `auth_rejected` | Supabase returned `401`/`403` (invalid publishable key) |
| `degraded` | Non-`2xx` upstream status (`5xx` / paused project) |
| `unreachable` | DNS, network, or timeout failure |

</details>

<details>
<summary><b>Account &amp; Onboarding — <code>GET /api/me</code> &amp; <code>POST /api/restaurants/onboard</code></b></summary>

<br/>

- **`GET /api/me` (`requireAuth`):** Returns `{ authUser: { id, email, emailConfirmed }, accountStatus, profile, memberships }`, enabling onboarding eligibility detection even when `public.profiles` does not yet exist.
- **`POST /api/restaurants/onboard` (`requireAuth` → `onboardingRateLimiter`):**
  - Accepts optional `Idempotency-Key: <uuid>` header (must match `body.requestId` if both are present).
  - Returns `201 Created` on fresh restaurant provisioning or `200 OK` (`idempotentReplay: true`) on authorized replay.
  - Normalized errors: `400 VALIDATION_ERROR` / `INVALID_REQUEST_ID`, `403 UNCONFIRMED_EMAIL` / `ACCOUNT_SUSPENDED` / `PROFILE_DEACTIVATED` / `LIFETIME_CREATION_QUOTA_EXCEEDED` / `ONBOARDING_REPLAY_UNAUTHORIZED`, `409 DUPLICATE_SLUG` / `IDEMPOTENCY_KEY_CONFLICT` / `CONCURRENT_MODIFICATION`, `410 ONBOARDING_RESTAURANT_DELETED`, `429 ROLLING_CREATION_QUOTA_EXCEEDED` / `ONBOARDING_RATE_LIMITED` (`Retry-After`).

</details>

<details>
<summary><b>Workspace Verification — <code>GET /api/restaurants/current</code></b></summary>

<br/>

- **Middleware:** `requireAuth` → `requireActiveProfile` → `requireRestaurantRole(['owner', 'manager', 'kitchen', 'waiter'])`
- **Returns (`200 OK`):** `{ restaurant: { id, name, slug, currency, timezone, taxRatePercent, isActive, city, state, country }, membership: { id, restaurantId, role, isActive, createdAt }, operationalStatus: "active" }`.
- **Errors:** `400 VALIDATION_ERROR` / `MISSING_RESTAURANT_ID`, `401 UNAUTHORIZED`, `403 PROFILE_DEACTIVATED` / `FORBIDDEN` / `RESTAURANT_ACCESS_DENIED` / `RESTAURANT_INACTIVE`.

</details>

<details>
<summary><b>Staff Management &amp; Invitations (Phase 2.4)</b></summary>

<br/>

All staff endpoints run via `req.supabase` under PostgreSQL RLS with zero service-role usage. Raw invitation tokens are returned **once** on creation/replacement, are never logged, and are never returned by list endpoints.

- **Acceptance (`POST /api/invitations/accept`):** Runs `requireAuth` only so confirmed invitees without an application profile can provision `public.profiles` atomically via `public.accept_restaurant_invitation(text)` (deriving `full_name` from `auth.users.raw_user_meta_data->>'full_name'`). Returns `201 Created` initially and `200 OK` (`idempotentReplay: true`) on safe recipient replay.
- **Error coverage:** `400 VALIDATION_ERROR`/`INVITATION_INVALID`, `403 INVITATION_EMAIL_MISMATCH`/`INVITER_AUTHORITY_REVOKED`/`SELF_MODIFICATION_FORBIDDEN`/`INSUFFICIENT_ROLE`, `404 INVITATION_NOT_FOUND`/`MEMBERSHIP_NOT_FOUND`, `409 DUPLICATE_PENDING_INVITATION`/`ALREADY_RESTAURANT_MEMBER`/`INVITATION_ALREADY_ACCEPTED`, `410 INVITATION_EXPIRED`/`INVITATION_REVOKED`, `429 RESTAURANT_INVITATION_QUOTA_EXCEEDED`/`INVITER_INVITATION_QUOTA_EXCEEDED`.

</details>

<details>
<summary><b>Owner Dashboard &amp; Settings — <code>GET /dashboard</code> &amp; <code>PATCH /settings</code> (Phase 3)</b></summary>

<br/>

- **`GET /api/restaurants/dashboard` (`owner`, `manager`):** Calls `get_restaurant_dashboard_summary(uuid)` and returns `{ actorRole, restaurant (incl. settingsVersion), metrics: { activeTeamCount, ownerCount, managerCount, kitchenCount, waiterCount, pendingInvitationsCount }, profileCompleteness, readiness, recentActivity }` (max 8 privacy-minimized audit entries). Fails closed (`502 INVALID_DATABASE_RESPONSE`) on malformed DB responses.
- **`PATCH /api/restaurants/settings` (`owner` only):** Strict allow-list accepting `settingsVersion` + 12 editable fields (`name`, `description`, `contactEmail`, `contactPhone`, `address`, `currency`, IANA `timezone`, `taxRatePercent`). Rejects forbidden fields (`id`, `slug`, `isActive`, `role`, etc.) with `400`. Returns updated `{ restaurant }` (`settingsVersion + 1`) on `200 OK`, or `409 SETTINGS_VERSION_CONFLICT` on concurrent edits.

</details>

---

## ✦ PostgreSQL Error Mapping (`errorHandler.js`)

<details>
<summary><b>Complete SQLSTATE &amp; P0001 HINT Translation Table</b></summary>

<br/>

| Source Code / Hint | HTTP | API Error Code |
| --- | :---: | --- |
| `23505` | `409` | `DUPLICATE_RESOURCE` |
| `23503` | `400` | `FOREIGN_KEY_VIOLATION` |
| `23502`, `23514`, `22023` | `400` | `VALIDATION_ERROR` |
| `22P02` | `400` | `INVALID_IDENTIFIER` |
| `42501` | `403` | `FORBIDDEN` |
| `40P01`, `40001` | `409` | `CONCURRENT_MODIFICATION` |
| `PGRST116` | `404` | `RESOURCE_NOT_FOUND` |
| `P0001` (`LAST_ACTIVE_OWNER_REQUIRED`) | `409` | `LAST_ACTIVE_OWNER_REQUIRED` |
| `P0001` (`ACTIVE_MEMBERSHIPS_EXIST`) | `409` | `ACTIVE_MEMBERSHIPS_EXIST` |
| `P0001` (`TARGET_PROFILE_INACTIVE`) | `409` | `TARGET_PROFILE_INACTIVE` |
| `P0001` (`ACTIVE_OWNER_REQUIRED`) | `409` | `ACTIVE_OWNER_REQUIRED` |
| `P0001` (`RESTAURANT_NOT_FOUND`) | `404` | `RESTAURANT_NOT_FOUND` |
| `P0001` (`ACTIVE_MEMBERSHIP_NOT_FOUND`) | `404` | `ACTIVE_MEMBERSHIP_NOT_FOUND` |
| `P0001` (`SETTINGS_VERSION_CONFLICT`) | `409` | `SETTINGS_VERSION_CONFLICT` |
| `22023` (`UNSUPPORTED_CURRENCY` / `INVALID_TIMEZONE` / `INVALID_TAX_RATE` / `INVALID_RESTAURANT_NAME` / `INVALID_CONTACT_EMAIL` / `INVALID_CONTACT_PHONE` / `INVALID_ADDRESS`) | `400` | `VALIDATION_ERROR` |
| `P0001` (unrecognized hint) | `400` | `DATABASE_RULE_VIOLATION` |

</details>

---

## ✦ Socket.IO Rooms & Upcoming Phases

- **Current Handshake Auth (`backend/src/sockets/index.js`):** Staff validate Bearer JWT + active profile + active membership in `restaurantId`, joining `restaurant:{id}`, `:kitchen` (`owner`/`manager`/`kitchen`), or `:waiter` (`owner`/`manager`/`waiter`). *Continuous post-handshake revalidation is required before transmitting private events in Phases 8–10.*
- **Phase 4 Menu &amp; Storage APIs (`backend/src/routes/menu.routes.js`, Owner/Manager RBAC via `X-Restaurant-Id`):**
  - `GET /api/restaurants/menu/summary` · `GET /api/restaurants/menu/preview`
  - `GET/POST /api/restaurants/menu/categories` · `PATCH /api/restaurants/menu/categories/:categoryId` · `POST /api/restaurants/menu/categories/reorder` · `POST .../archive` · `POST .../restore`
  - `GET/POST /api/restaurants/menu/items` · `GET/PATCH /api/restaurants/menu/items/:itemId` · `PATCH .../availability` · `POST .../archive` · `POST .../restore` · `POST /api/restaurants/menu/items/bulk`
  - `POST/DELETE /api/restaurants/menu/items/:itemId/image` (`multipart/form-data` field `image`, max `5 MB`, validated &amp; re-encoded to WebP `max 1200×900` via `sharp`, stored at `<restaurant_id>/<item_id>/<media_id>.webp` in private `menu-images` bucket via isolated `SUPABASE_SECRET_KEY` `createMediaPublisherClient()`, read back to verify stored SHA-256 digest before `p_verified_sha256` commit via `service_role`-gated lifecycle RPCs; signed `300s` read URLs issued via user-scoped `req.supabase`)
- **Phase 8 Billing, Invoicing &amp; Payment APIs (`backend/src/routes/billing.routes.js`, Owner/Manager/Waiter RBAC via `X-Restaurant-Id`; Kitchen denied `403`):**
  - `GET /api/restaurants/billing/unbilled-sessions` — Active dining sessions with eligible unbilled orders
  - `GET /api/restaurants/billing/bills` (`?status=`) &amp; `POST /api/restaurants/billing/bills` (idempotent bill generation; discounts/service charges restricted to Owner/Manager)
  - `GET /api/restaurants/billing/bills/:billId` — Full invoice detail (bill, line items, payments, refunds)
  - `POST /api/restaurants/billing/bills/:billId/cancel` (Owner/Manager only; requires `expectedVersion` and `reason`)
  - `POST /api/restaurants/billing/bills/:billId/payments/manual` (`cash` or `card_manual`; partial/full settlement; rejects overpayment `409 OVERPAYMENT_NOT_ALLOWED`)
  - `POST /api/restaurants/billing/bills/:billId/payments/online` (`upi`, `card_online`, `wallet`; initiates pending payment intent awaiting signed webhook confirmation)
  - `POST /api/restaurants/billing/refunds` (Owner/Manager only; idempotent partial/full refund with over-refund protection)
  - `GET /api/public/qr/bills` (Guest QR session token via `X-Guest-Session-Token`; read-only itemized bill &amp; verified payment status)
  - `POST /api/public/payments/webhook/:provider` (HMAC-SHA256 `X-Payment-Signature` verified via `crypto.timingSafeEqual` against `PAYMENT_WEBHOOK_SECRET`; idempotent replay protection via `payment_events`)
- **Phase 9 Inventory &amp; Recipe Management APIs (`backend/src/routes/inventory.routes.js`, Owner/Manager/Kitchen read; Owner/Manager write; Waiter denied `403`):**
  - `GET /api/restaurants/inventory/summary` (Owner/Manager only — total items, low-stock/out-of-stock alerts, inventory valuation, 7-day consumption, recent movements)
  - `GET/POST /api/restaurants/inventory/items` · `PATCH /api/restaurants/inventory/items/:itemId` · `POST /api/restaurants/inventory/items/:itemId/archive`
  - `GET /api/restaurants/inventory/movements` · `POST /api/restaurants/inventory/items/:itemId/movements` (idempotent `restock`, `wastage`, `spoilage`, `manual_adjustment`, `correction` with mandatory reason)
  - `GET/PUT /api/restaurants/inventory/recipes/:menuItemId` (recipe ingredients with unit-family validation and live availability check; automatic order stock deduction on `placed → accepted` and reversal on `accepted/preparing → cancelled`)
- **Phase 14 Customer Reviews, Ratings &amp; Google Review APIs (`backend/src/routes/reviews.routes.js` &amp; `publicQr.routes.js`):**
  - `GET /api/public/qr/reviews` &amp; `POST /api/public/qr/reviews` (Guest QR session token via `X-Guest-Session-Token`, rate-limited `10 req/min`; strictly requires `status = 'served'` order in the same session, 1 review per order, idempotent retries)
  - `GET /api/restaurants/reviews/summary` &amp; `GET /api/restaurants/reviews` (Owner/Manager only — server-side averages, 1–5 star distribution, daily trends, search/date/status/rating filters)
  - `POST /api/restaurants/reviews/:reviewId/moderate` &amp; `PUT /api/restaurants/reviews/:reviewId/response` (Owner/Manager only — auditable moderation history &amp; restaurant replies)
  - `GET /api/restaurants/reviews/settings` (Owner/Manager) &amp; `PATCH /api/restaurants/reviews/settings` (Owner only — HTTPS-only Google review URL, auto-publish toggle, optional rating dimensions)
- **Planned Operational APIs (Phases 5–13):**
  - **Phase 5 (Tables &amp; QR):** `/api/tables`, `/api/public/qr/:qrToken`
  - **Phases 6–9 (Orders &amp; Service):** `POST /api/public/qr/orders`, `/api/orders/kitchen`, `/api/public/qr/service-requests`
  - **Phases 11–13 (Bills, Inventory, Analytics):** `/api/bills/:sessionId`, `/api/inventory`, `/api/analytics/summary`

---

<div align="center">

<sub>Built with warm stone, walnut, brass &amp; terracotta — **SmartServe** · Hospitality, engineered.</sub>

</div>
