<div align="center">

<img src="../../../docs/assets/brand-cloche.webp" alt="SmartServe brass and terracotta cloche emblem" width="130" />

# ✦ Phase 3 Blender 3D Production

### *Procedural hospitality still-life masters authored live via `blender-mcp`.*

[🏠 Home](../../../README.md) · [Creative Manifest](../../../docs/creative-assets.md) · [Architecture](../../../docs/architecture.md)

<br/>

![Blender](https://img.shields.io/badge/BLENDER-5.3.1-C85A32?style=for-the-badge&labelColor=1A1714)
![MCP](https://img.shields.io/badge/BLENDER_MCP-ADDON_v2.4_P19-D4A86A?style=for-the-badge&labelColor=1A1714)
![Renderer](https://img.shields.io/badge/CYCLES-OIDN_DENOISE-5A3D2B?style=for-the-badge&labelColor=1A1714)
![Status](https://img.shields.io/badge/VERIFIED-PASS-2E6F40?style=for-the-badge&labelColor=1A1714)

</div>

---

## ✦ Production Pipeline

All four Phase 3 scenes were procedurally modeled and lit in **Blender 5.3.1** over the live **`blender-mcp`** socket (`localhost:9876`, addon `v2.4`, protocol `19`), rendered with **Cycles CPU + OpenImageDenoise** (`40`–`48` adaptive samples, Standard color management, `#F8F6F2` warm ivory studio shadow-catcher ground, 3-point softbox daylight + warm interior fill), visually inspected, and statically imported via [`ArchitecturalVisualFrame.jsx`](../../../frontend/src/components/dashboard/ArchitecturalVisualFrame.jsx).

```mermaid
flowchart LR
    M["Procedural Python<br/>via blender-mcp :9876"] --> B[(".blend Masters<br/>design/blender/phase-3/")]
    B -- "Cycles CPU + OIDN<br/>40-48 Samples" --> W["Optimized Static WebP<br/>130.1 KiB Total"]
    W -- "Static ES Import<br/>Zero Runtime 3D" --> V["Vite Production Bundle<br/>CLS = 0"]
```

---

## ✦ Scene Inventory & Camera Specs

<table>
<tr>
<td width="50%" valign="top">

### 🏛️ `01_miniature_restaurant.blend`
<img src="../../../docs/assets/hero-restaurant.webp" alt="Miniature restaurant 3D scene" width="100%" />

- **Metrics:** `183,002` B `.blend` · `121` meshes · `6` lights (`KeySoftbox`, `WarmFill`, `RimLight`, `PendantGlow_0..2`) · `13` materials
- **Camera & World:** `ORTHO` (`7.45`) · `SmartServeStudioWorld`
- **Export:** [`miniature-restaurant.webp`](../../../frontend/src/assets/illustrations/dashboard/miniature-restaurant.webp) (`1280×960` · `41.3 KiB`)

</td>
<td width="50%" valign="top">

### 📜 `02_restaurant_administration.blend`
<img src="../../../docs/assets/admin-desk.webp" alt="Restaurant administration desk 3D scene" width="100%" />

- **Metrics:** `116,605` B `.blend` · `40` meshes · `3` lights · `11` materials
- **Camera & World:** `ORTHO` (`5.45`) · `SmartServeAdminWorld`
- **Export:** [`restaurant-administration.webp`](../../../frontend/src/assets/illustrations/dashboard/restaurant-administration.webp) (`1280×960` · `35.0 KiB`)

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 🧩 `03_operational_readiness.blend`
<img src="../../../docs/assets/readiness.webp" alt="Operational readiness modular 3D scene" width="100%" />

- **Metrics:** `136,682` B `.blend` · `28` meshes · `3` lights · `10` materials
- **Camera & World:** `ORTHO` (`6.25`) · `SmartServeReadinessWorld`
- **Export:** [`operational-readiness.webp`](../../../frontend/src/assets/illustrations/dashboard/operational-readiness.webp) (`1280×800` · `24.8 KiB`)

</td>
<td width="50%" valign="top">

### 🔔 `04_smartserve_brand_object.blend`
<img src="../../../docs/assets/brand-cloche.webp" alt="SmartServe cloche brand object" width="100%" />

- **Metrics:** `149,941` B `.blend` · `15` meshes · `3` lights · `7` materials
- **Camera & World:** `PERSP` (`85mm`) · `SmartServeBrandWorld`
- **Export:** [`smartserve-brand-object.webp`](../../../frontend/src/assets/illustrations/dashboard/smartserve-brand-object.webp) (`1024×1024` · `28.9 KiB`)

</td>
</tr>
</table>

---

## ✦ Material Palette Reference

| Material Family | Hex Token | Application |
| --- | --- | --- |
| Warm Ivory Studio Ground | `#F8F6F2` | Seamless shadow-catcher floor |
| Honed Travertine & Limestone | `#DDD1BF` · `#E0D5C5` · `#EAE1D3` | Architectural bases & stone counters |
| Walnut & Warm Oak | `#583B29` · `#BD966D` | Dining tables, frames & cabinetry |
| Glazed SmartServe Terracotta | `#C85A32` | Brand ceramic cloches, pendants & accents |
| Brushed Brass & Matte Ceramic | `#D4A86A` · `#F8F4EC` | Table hardware, seals & tableware |
| Anodized Charcoal & Olive | `#24201C` · `#587451` | Dark contrast framing & botanical accents |

---

<div align="center">

<sub>Built with warm stone, walnut, brass &amp; terracotta — **SmartServe** · Hospitality, engineered.</sub>

</div>
