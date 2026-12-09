# SmartServe — Database Schema Design

SmartServe uses **MongoDB Atlas** with **Mongoose**. Every operational collection is designed for **multi-restaurant tenancy** using an indexed `restaurantId` foreign key (enforced via `backend/src/models/plugins/multiTenant.plugin.js`).

> **Phase 1 Status:** No domain collections are instantiated yet. This document defines the target schema blueprint for Phases 2–5 so all services align on naming, relationships, and indexing.

---

## 1. Entity Relationship Overview

```text
Restaurant (1) ──┬── (N) User (owner / manager / kitchen / waiter)
                 ├── (N) Table (QR token & floor zone)
                 ├── (N) MenuCategory (1) ── (N) MenuItem
                 ├── (N) Order (linked to Table & MenuItems)
                 ├── (N) ServiceRequest (Waiter calls linked to Table)
                 ├── (N) InventoryItem
                 └── (N) Bill (aggregated summary per Table session / Orders)
```

---

## 2. Core Collections

### `restaurants`
Root tenant entity representing a café or restaurant location.

| Field | Type | Constraints / Notes |
| --- | --- | --- |
| `_id` | `ObjectId` | Primary key |
| `name` | `String` | Required, trimmed |
| `slug` | `String` | Required, unique, lowercase URL identifier (used in QR URLs) |
| `currency` | `String` | ISO 4217 code (e.g., `USD`, `INR`, `EUR`) |
| `timezone` | `String` | IANA timezone (e.g., `Asia/Kolkata`, `America/New_York`) |
| `taxRatePercent` | `Number` | Default `0`, configurable per venue |
| `address` | `Object` | `{ line1, city, state, postalCode, country }` |
| `contact` | `Object` | `{ email, phone }` |
| `isActive` | `Boolean` | Default `true` |
| `createdAt` / `updatedAt` | `Date` | Automatic timestamps |

**Indexes:** `{ slug: 1 }` (unique).

---

### `users` *(Tenant-Scoped)*
Staff and owners operating a restaurant (authentication implemented in Phase 2).

| Field | Type | Constraints / Notes |
| --- | --- | --- |
| `restaurantId` | `ObjectId` | Required, ref `Restaurant`, indexed |
| `name` | `String` | Required |
| `email` | `String` | Required, lowercase |
| `passwordHash` | `String` | Required, `bcryptjs` hash (`select: false`) |
| `role` | `String` | Enum: `owner`, `manager`, `kitchen`, `waiter` |
| `isActive` | `Boolean` | Default `true` |
| `lastLoginAt` | `Date` | Optional |

**Indexes:** `{ restaurantId: 1, email: 1 }` (unique), `{ restaurantId: 1, role: 1 }`.

---

### `tables` *(Tenant-Scoped)*
Physical dining tables linked to QR codes.

| Field | Type | Constraints / Notes |
| --- | --- | --- |
| `restaurantId` | `ObjectId` | Required, ref `Restaurant`, indexed |
| `tableNumber` | `String` | Required (e.g., `"T-01"`, `"Patio-4"`) |
| `capacity` | `Number` | Required, min `1` |
| `zone` | `String` | Optional floor area (e.g., `"Main Hall"`, `"Patio"`) |
| `qrCodeToken` | `String` | Required, unique opaque token embedded in table QR URL |
| `status` | `String` | Enum: `available`, `occupied`, `reserved`, `inactive` |

**Indexes:** `{ restaurantId: 1, tableNumber: 1 }` (unique), `{ qrCodeToken: 1 }` (unique).

---

### `menu_categories` *(Tenant-Scoped)*
Logical sections of a restaurant's digital menu.

| Field | Type | Constraints / Notes |
| --- | --- | --- |
| `restaurantId` | `ObjectId` | Required, ref `Restaurant`, indexed |
| `name` | `String` | Required (e.g., `"Small Plates"`, `"Specialty Coffee"`) |
| `description` | `String` | Optional |
| `displayOrder` | `Number` | Default `0` |
| `isActive` | `Boolean` | Default `true` |

**Indexes:** `{ restaurantId: 1, displayOrder: 1 }`.

---

### `menu_items` *(Tenant-Scoped)*
Orderable dishes and beverages.

| Field | Type | Constraints / Notes |
| --- | --- | --- |
| `restaurantId` | `ObjectId` | Required, ref `Restaurant`, indexed |
| `categoryId` | `ObjectId` | Required, ref `MenuCategory`, indexed |
| `name` | `String` | Required |
| `description` | `String` | Optional |
| `price` | `Number` | Required, min `0` |
| `imageUrl` | `String` | Optional |
| `dietaryTags` | `[String]` | e.g., `["veg", "vegan", "gluten-free", "spicy"]` |
| `prepTimeMinutes` | `Number` | Estimated kitchen prep duration |
| `isAvailable` | `Boolean` | Default `true` (86'd items set to `false`) |

**Indexes:** `{ restaurantId: 1, categoryId: 1, isAvailable: 1 }`.

---

### `orders` *(Tenant-Scoped)*
Customer table orders routed to the Kitchen Display System.

| Field | Type | Constraints / Notes |
| --- | --- | --- |
| `restaurantId` | `ObjectId` | Required, ref `Restaurant`, indexed |
| `tableId` | `ObjectId` | Required, ref `Table`, indexed |
| `orderNumber` | `String` | Human-friendly per-venue ticket code (e.g., `"ORD-1042"`) |
| `sessionId` | `String` | Groups multiple orders placed during one dining session |
| `items` | `[Subdocument]` | `{ menuItemId, nameSnapshot, unitPriceSnapshot, quantity, notes }` |
| `status` | `String` | Enum: `pending`, `confirmed`, `preparing`, `ready`, `served`, `cancelled` |
| `subtotal` | `Number` | Computed server-side from price snapshots |
| `taxAmount` | `Number` | Computed server-side |
| `totalAmount` | `Number` | `subtotal + taxAmount` |
| `statusHistory` | `[Subdocument]` | `{ status, changedBy, changedAt }` for prep-time analytics |

**Indexes:** `{ restaurantId: 1, status: 1, createdAt: -1 }`, `{ restaurantId: 1, tableId: 1, sessionId: 1 }`.

---

### `service_requests` *(Tenant-Scoped)*
Customer assistance requests routed to the Waiter Console.

| Field | Type | Constraints / Notes |
| --- | --- | --- |
| `restaurantId` | `ObjectId` | Required, ref `Restaurant`, indexed |
| `tableId` | `ObjectId` | Required, ref `Table` |
| `type` | `String` | Enum: `call_waiter`, `water_refill`, `request_bill`, `cutlery`, `other` |
| `note` | `String` | Optional short guest message |
| `status` | `String` | Enum: `open`, `acknowledged`, `resolved` |
| `assignedWaiterId` | `ObjectId` | Optional, ref `User` |
| `resolvedAt` | `Date` | Optional |

**Indexes:** `{ restaurantId: 1, status: 1, createdAt: 1 }`.

---

### `inventory_items` *(Tenant-Scoped)*
Stock tracking for ingredients and packaged goods managed by the Owner Console.

| Field | Type | Constraints / Notes |
| --- | --- | --- |
| `restaurantId` | `ObjectId` | Required, ref `Restaurant`, indexed |
| `name` | `String` | Required |
| `sku` | `String` | Optional per-restaurant code |
| `unit` | `String` | e.g., `kg`, `liters`, `units` |
| `currentQuantity` | `Number` | Required, min `0` |
| `reorderThreshold` | `Number` | Triggers low-stock alert when `currentQuantity <= reorderThreshold` |

**Indexes:** `{ restaurantId: 1, name: 1 }` (unique).

---

### `bills` *(Tenant-Scoped)*
Consolidated dining-session bill view for guests and staff (real payment gateway integration deferred to a later phase; no fake payment processing).

| Field | Type | Constraints / Notes |
| --- | --- | --- |
| `restaurantId` | `ObjectId` | Required, ref `Restaurant`, indexed |
| `tableId` | `ObjectId` | Required, ref `Table` |
| `sessionId` | `String` | Required, unique per dining session |
| `orderIds` | `[ObjectId]` | Refs `Order` |
| `subtotal` | `Number` | Sum of linked orders |
| `taxAmount` | `Number` | Calculated tax |
| `grandTotal` | `Number` | Final itemized total |
| `settlementStatus` | `String` | Enum: `open`, `bill_requested`, `settled` |
| `settledAt` | `Date` | Optional |

**Indexes:** `{ restaurantId: 1, sessionId: 1 }` (unique), `{ restaurantId: 1, settlementStatus: 1 }`.
