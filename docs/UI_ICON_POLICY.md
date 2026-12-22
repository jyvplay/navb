# Icon-first UI policy for 176–205 px watch viewports

## What the research does and does not say

There is **no published numeric "best icon:text ratio"** for watch screens. What the sources support:

| Finding | Source |
|---|---|
| A watch check lasts ~5–7 s (about 2 s just to read the time); information must be readable in that window. | Islam et al., smartwatch-face review and design space (2024/2026); Blascheck et al. (2023) |
| Charts/graphics beat text for quick reads, more so while moving; reading accuracy drops during activity. | Blascheck et al. (part-to-whole glanceables); Sci. Reports 2025 (text vs. chart, three motion levels) |
| Working memory is about four chunks; split-attention and redundant text add load; use screen depth for detail. | MDPI Applied Sciences 2026 (wearable information hierarchy) |
| watchOS HIG: limit text, use symbols where meaning is unambiguous, ≤3 glyph buttons or 2 text buttons per row, first screen must carry the key information. | Apple HIG "Designing for watchOS"; watchOS guideline summaries |
| Icons are ambiguous without labels; labelled icons beat icon-only on first use, and icon+label ≈ label alone. | Nielsen Norman Group "Icon Usability"; Wiedenbeck (1999) and Leung et al. (2009) cited there |

## Rule applied here

1. Every control gets a glyph. A **one-word label is shown only on the selected tab**; every glyph keeps an `aria-label` and tooltip.
2. Row limits: tab bars ≤6 icons (inactive tabs are icon-only), Nearby grid 4 per row, shortcut row 6 icon-over-word cells (a deliberate deviation from the HIG's 3-per-row guidance to save vertical space; flagged for hardware testing).
3. Prose moves one layer down: `GlanceNote` (native `<details>`: glyph + 2–3 word headline) and `useHelpCollapse` (one line + ⓘ, tap to expand). **Warning-coloured text (amber/rose/red/orange/yellow), control labels and live status are never collapsed.**
4. Peak list becomes a ~40 px chip (mountain glyph + tallest elevation); the ranked list opens on tap, closes itself after 6.5 s and never intercepts taps.
5. POIs: one distinct glyph per class (fuel pump, fork/knife, parking P, emergency +, service gear, college mortarboard, bar cocktail, pub mug, club note, worship symbols, schoolhouse, shopping bag, park tree, trailhead hiker, viewpoint eye, capital star). Faith symbols appear only when OSM tags the religion; otherwise a neutral building. Ambient nearby places are drawn on the map itself in 2D and 3D, not only after Search around.

## Measured at 205 × 251 (headless Chromium, software GL)

| Sheet | Scroll length before → after | Notes |
|---|---|---|
| NAV (Route tab) | 12.61 → 12.52 screens | Tabs 6 words → 1; 3 disclosure notes collapsed. The body is still long: unchanged otherwise. |
| TREK | 4.61 → 4.61 | Tabs only. |
| MAPS & MENU | 43.87 → 26.06 screens; body viewport 93 → 128 px | 13 helper paragraphs collapsed to one line; shortcut grid 2 rows → 1 row. |

## Limits

Not tested with people, on a physical watch, or with VoiceOver. MAPS and DISPLAY still scroll for dozens of screens; the next step is per-topic pages and Digital Crown settings, not more collapsing.
