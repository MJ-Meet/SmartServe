# SmartServe — Creative Asset Manifest (Phase 2.4)

## 1. Visual Art Direction
- **Theme:** Warm tactile architectural hospitality still-life objects engineered to complement SmartServe's refined SaaS palette.
- **Palette:** Matte warm ivory studio backdrop (`#F8F6F2`), terracotta ceramic glaze (`#C85A32`), natural walnut wood, honed travertine stone, and deep charcoal accents (`#1A1714`).
- **Constraints:** No text, no watermarks, no stock photography, no generic people/faces, no external runtime CDN links, and no heavy runtime 3D rendering libraries (`three` is not installed).

---

## 2. Tool Discovery & Generation Provenance (Honest Status)

| Tool / Integration | Status | Observed Evidence |
| --- | --- | --- |
| **Blender MCP (`blender-mcp`)** | **BLOCKED** | Called `get_addon_status` → failed with `Could not connect to Blender at localhost:9876`. Local filesystem and `PATH` inspection confirmed Blender desktop (`blender.exe`) is not installed on the host machine. |
| **Higgsfield CLI / MCP (`higgsfield`)** | **BLOCKED** | CLI detected at `C:\Users\Meet\AppData\Roaming\npm\higgsfield.ps1`. Executed `higgsfield workspace list` → workspace `0982b00b-57aa-4ce6-9def-4ae2fee39d4e` (`Private`, `free` plan) reported **`0` available credits**. Generation was not executed to avoid paid charges or failed requests. |
| **Fallback Editorial Pipeline (Antigravity `image-generator` / Nano Banana + Python Pillow WebP optimization)** | **PASS** | Generated 3 cohesive editorial 3D-style hospitality still-life illustrations at zero external user cost, visually inspected every source output, and compressed each to optimized `880×660` (4:3) WebP assets bundled statically by Vite. |

---

## 3. Integrated Production Asset Inventory

| Asset File | Dimensions | File Size | Used In | Alt Text / Accessibility |
| --- | :---: | :---: | --- | --- |
| `frontend/src/assets/illustrations/team-collaboration.webp` | `880×660` (4:3) | `17,146` bytes (`16.7 kB`) | `TeamPage.jsx` empty state (when only the owner is present) | Descriptive alt text + explicit `width`/`height` to prevent CLS |
| `frontend/src/assets/illustrations/staff-invitation.webp` | `880×660` (4:3) | `14,102` bytes (`13.8 kB`) | `AcceptInvitePage.jsx` (invitation review & sign-in/sign-up prompt) | Descriptive alt text + explicit `width`/`height` to prevent CLS |
| `frontend/src/assets/illustrations/welcome-team.webp` | `880×660` (4:3) | `12,724` bytes (`12.4 kB`) | `AcceptInvitePage.jsx` (post-acceptance welcome confirmation) | Descriptive alt text + explicit `width`/`height` to prevent CLS |

- **Total visual asset footprint:** `43,972` bytes (**`42.94 KiB` / `43.97 kB`**).
- **Runtime network dependency:** None (statically imported via ES modules and bundled by Vite).
- **Usage Rights & Re-generation Workflow:** Original generated assets created for SmartServe. Once Blender desktop + the Blender MCP addon (`localhost:9876`) and/or Higgsfield workspace credits are available, these three WebP files can be replaced in-place with Blender-rendered / Higgsfield-directed artwork using the same `880×660` 4:3 dimensions and `#F8F6F2` matte palette with zero React component changes.
