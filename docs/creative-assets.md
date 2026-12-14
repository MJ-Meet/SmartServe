# SmartServe — Creative Asset Manifest (Phase 2.4 & Phase 3)

## 1. Visual Art Direction
- **Theme:** Warm tactile architectural hospitality still-life objects engineered to complement SmartServe's refined SaaS palette.
- **Palette:** Matte warm ivory studio backdrop (`#F8F6F2`), terracotta ceramic glaze (`#C85A32`), natural walnut wood (`#583B29`), honed travertine stone (`#E0D5C5`), brushed brass (`#D4A86A`), and deep charcoal accents (`#24201C`).
- **Constraints:** No text, no watermarks, no stock photography, no generic people/faces, no external runtime CDN links, and no heavy runtime 3D rendering libraries (`three` is not installed).

---

## 2. Tool Discovery & Generation Provenance (Honest Status)

| Tool / Integration | Phase 2.4 Status | Phase 3 Status | Observed Evidence |
| --- | :---: | :---: | --- |
| **Blender MCP (`blender-mcp`)** | BLOCKED (at Phase 2.4) | **PASS** | Connected live to **Blender 5.3.1** (`mcp-for-blender` addon v2.4, protocol 19) on `localhost:9876`. Authored 4 original `.blend` scenes in `design/blender/phase-3/`, rendered with Cycles CPU + OpenImageDenoise, visually inspected every render, and exported optimized static WebP assets. |
| **Higgsfield CLI (`higgsfield`)** | BLOCKED | **BLOCKED** | CLI detected at `C:\Users\Meet\AppData\Roaming\npm\higgsfield.ps1`. Executed `higgsfield workspace list` → workspace `0982b00b-57aa-4ce6-9def-4ae2fee39d4e` (`Private`, `free` plan) reported **`0` available credits**. Generation was not executed to avoid paid charges. |
| **Phase 2.4 Editorial Pipeline (`image-generator` + Pillow WebP)** | **PASS** | Retained | 3 cohesive `880×660` (4:3) WebP illustrations statically bundled by Vite for Team & Invitation flows. |

---

## 3. Integrated Production Asset Inventory

### Phase 2.4 Bundled WebP Assets (Active)

| Asset File | Dimensions | File Size | Used In | Alt Text / Accessibility |
| --- | :---: | :---: | --- | --- |
| `frontend/src/assets/illustrations/team-collaboration.webp` | `880×660` (4:3) | `17,146` bytes (`16.7 KiB`) | `TeamPage.jsx` empty state | Descriptive alt text + explicit `width`/`height` |
| `frontend/src/assets/illustrations/staff-invitation.webp` | `880×660` (4:3) | `14,102` bytes (`13.8 KiB`) | `AcceptInvitePage.jsx` (invitation review) | Descriptive alt text + explicit `width`/`height` |
| `frontend/src/assets/illustrations/welcome-team.webp` | `880×660` (4:3) | `12,724` bytes (`12.4 KiB`) | `AcceptInvitePage.jsx` (post-acceptance welcome) | Descriptive alt text + explicit `width`/`height` |

### Phase 3 Original Blender 5.3.1 Cycles WebP Assets (Active)

| Asset File | Source `.blend` | Dimensions | File Size | Used In |
| --- | --- | :---: | :---: | --- |
| `frontend/src/assets/illustrations/dashboard/miniature-restaurant.webp` | `design/blender/phase-3/01_miniature_restaurant.blend` | `1280×960` (4:3) | `42,290` bytes (`41.3 KiB`) | `WorkspaceOverviewPage.jsx` welcome hero (`ArchitecturalVisualFrame`) |
| `frontend/src/assets/illustrations/dashboard/restaurant-administration.webp` | `design/blender/phase-3/02_restaurant_administration.blend` | `1280×960` (4:3) | `35,888` bytes (`35.0 KiB`) | `RestaurantSettingsPage.jsx` intro header (`ArchitecturalVisualFrame`) |
| `frontend/src/assets/illustrations/dashboard/operational-readiness.webp` | `design/blender/phase-3/03_operational_readiness.blend` | `1280×800` (16:10) | `25,426` bytes (`24.8 KiB`) | `WorkspaceOverviewPage.jsx` readiness banner (`ArchitecturalVisualFrame`) |
| `frontend/src/assets/illustrations/dashboard/smartserve-brand-object.webp` | `design/blender/phase-3/04_smartserve_brand_object.blend` | `1024×1024` (1:1) | `29,616` bytes (`28.9 KiB`) | `RouteChunkBoundary.jsx` (`RouteLoadingFallback`) |

- **Total bundled WebP footprint (Phase 2.4 + Phase 3):** `177,192` bytes (**`173.0 KiB`** across 7 static WebP assets; Phase 3 Blender assets = `133,220` bytes / `130.1 KiB`).
- **Runtime network dependency:** None (all assets statically imported via ES modules and bundled by Vite).
