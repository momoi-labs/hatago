# hatago brand

The mark is a four-panel Japanese *noren* curtain (*hatago*, 旅籠 — traditional
roadside inn) hanging from a cedar pole threaded through four fabric *chichi*
loops, with a terminal prompt (`>_`) dyed across the center panels in warm
lantern gold.

The wordmark is lowercase `hatago` set in **Fraunces** (`SOFT 100`, `WONK 0`,
`opsz 24`), with manual optical kerning and a subtle horizontal `_` cursor ear
on the `g`. All lettering is converted to transform-free `<path>` outlines; no
SVG uses `<text>` or embedded rasters.

## Colors

Calibrated for Kiso `aresta` surfaces (`#f4f5f5` light sidebar, `#292929` dark
sidebar, `#ffffff` / `#1e1e1e` page backgrounds) and clear dark-tab separation.

| Role | Light HEX | Dark HEX | RGB (Light) | CMYK (approx.) | Pantone (approx.) |
| --- | --- | --- | --- | --- | --- |
| *Ai-iro* Indigo (cloth) | `#1E2D4A` | `#283E66` | `30, 45, 74` | `95, 78, 38, 35` | `533 C` |
| Cedar (wooden pole) | `#8C755B` | `#B89F82` | `140, 117, 91` | `40, 48, 62, 16` | `7530 C` |
| Lantern Gold (`>_`) | `#F4C97A` | `#F7D48C` | `244, 201, 122` | `3, 22, 60, 0` | `7404 C` |
| Wordmark Ink | `#1E2D4A` | `#F4F5F5` | `30, 45, 74` | `95, 78, 38, 35` | `533 C` |
| Favicon Plate | `#1E2D4A` | `#18253D` | `30, 45, 74` | `95, 78, 38, 35` | `533 C` |
| Favicon Ring | `#4A6494` | `#6482B8` | `74, 100, 148` | `75, 55, 18, 5` | `7684 C` |

- Light contrast: `#1E2D4A` on `#F4F5F5` = `12.6:1` (AAA); `#F4C97A` on `#1E2D4A` = `9.0:1` (AAA).
- Dark contrast: `#F4F5F5` on `#292929` = `13.4:1` (AAA); `#F7D48C` on `#283E66` = `7.6:1` (AAA).
- Dark wordmark outlines use `wght 570` (versus `wght 600` on light) to compensate for white-on-dark irradiation.

## Files

| File | Use |
| --- | --- |
| `mark.svg`, `mark-dark.svg` | Standalone square mark (`0 0 256 256`) for light and dark surfaces (`>= 24 px`). |
| `mark-mono.svg` | Single-ink carved mark in `currentColor` (`evenodd`, three-panel layout + partitioned rod). |
| `favicon.svg` | Adaptive square browser-tab icon (`@media (prefers-color-scheme: dark)`), using a responsive two-slit `16 px` cut with a dark-tab border ring. |
| `wordmark.svg` | `hatago` wordmark alone in `currentColor`. |
| `lockup.svg`, `lockup-dark.svg`, `lockup-mono.svg` | Horizontal lockup (`0 0 838 256`). |
| `lockup-stacked.svg`, `lockup-stacked-dark.svg`, `lockup-stacked-mono.svg` | Centered vertical lockup (`0 0 420 340`). |
| `png/` | `1024 px` transparent PNG exports of every SVG, plus `favicon-32.png`, opaque `apple-touch-icon.png` (`180x180`), `icon-192.png`, `icon-512.png`, `og.png` (`1200x630`), and the light/dark README hero banners (`banner-light.png`, `banner-dark.png`, `1600x660`). |
| `usage.html` | Self-contained local preview across `16`, `24`, `32`, `64`, and `128 px` on light, dark, and monochrome surfaces. |

## Usage rules

- **Clear space:** keep at least one quarter of the mark's width (`64` units on the `256` canvas) clear on all sides.
- **Minimum sizes:** `24 px` height for the horizontal lockup and full four-panel mark; use `favicon.svg` (responsive two-slit cut without *chichi* loops) below `24 px`.
- **Single-colour & embroidery:** always use `mark-mono.svg` / `lockup-mono.svg` (`currentColor`, `evenodd`) rather than recoloring the multi-tone master.
- **Console React integration:** `console/src/components/Logo.tsx` mounts `<BrandMark />`, `<BrandLockup />`, and `<BrandWordmark />` inline with pure baked `<path>` curves and CSS `light-dark(...)` colors (no duplicate `<img>` swaps or font-metric baseline drift).

## Font license

**Fraunces** by Undercase Type (Phaedra Charles & Flavia Zimbardi), licensed under the **SIL Open Font License 1.1**.
