---
name: OneCoder Precision Editorial Workbench
colors:
  background: '#f8fafc'
  on-background: '#0f172a'
  surface: '#f8fafc'
  surface-dim: '#e2e8f0'
  surface-bright: '#ffffff'
  surface-container-lowest: '#ffffff'
  surface-container-low: '#f1f5f9'
  surface-container: '#eef2f6'
  surface-container-high: '#e2e8f0'
  surface-container-highest: '#cbd5e1'
  surface-variant: '#e2e8f0'
  on-surface: '#0f172a'
  on-surface-variant: '#475569'
  inverse-surface: '#0b0e14'
  inverse-on-surface: '#f3f6fa'
  outline: '#64748b'
  outline-variant: '#cbd5e1'
  surface-tint: '#0f766e'
  primary: '#0f766e'
  on-primary: '#ffffff'
  primary-container: '#f0fdfa'
  on-primary-container: '#115e59'
  inverse-primary: '#2dd4bf'
  secondary: '#334155'
  on-secondary: '#ffffff'
  secondary-container: '#f1f5f9'
  on-secondary-container: '#1e293b'
  tertiary: '#1d4ed8'
  on-tertiary: '#ffffff'
  tertiary-container: '#eff6ff'
  on-tertiary-container: '#1e3a8a'
  error: '#be123c'
  on-error: '#ffffff'
  error-container: '#fff1f2'
  on-error-container: '#881337'
typography:
  display-lg:
    fontFamily: Geist
    fontSize: 34px
    fontWeight: '700'
    lineHeight: 44px
    letterSpacing: -0.025em
  headline-md:
    fontFamily: Geist
    fontSize: 22px
    fontWeight: '600'
    lineHeight: 30px
    letterSpacing: -0.015em
  body-md:
    fontFamily: Noto Sans SC
    fontSize: 16px
    fontWeight: '400'
    lineHeight: 28px
    letterSpacing: 0em
  code-sm:
    fontFamily: JetBrains Mono
    fontSize: 14px
    fontWeight: '400'
    lineHeight: 24px
    letterSpacing: 0em
spacing:
  unit: 4px
rounded:
  DEFAULT: 8px
  lg: 12px
  full: 9999px
---

# Design System: OneCoder Precision Editorial Workbench

## 1. Visual Theme & Atmosphere
An architectural, serene Chinese-first technical knowledge base and engineering journal spanning 14+ years of C++ informatics (GESP 1–8 / CSP-J / NOIP), AI engineering series, and Java backend architecture. The interface pairs an off-white archival paper canvas with crisp pure-white elevated surfaces, razor-thin structural hairline dividers, and generous whitespace — evoking a calm, precision developer studio where long-form reading and fast problem lookup coexist harmoniously.

Density is balanced-editorial (5/10): scannable structured index rows and compact series cards for rapid discovery, transitioning into a generous, distraction-free reading column for long-form articles. Dark mode mirrors this craft in deep obsidian slate with crisp high-contrast legibility.

## 2. Color Palette & Roles
### Primary Foundation
- **Archival Slate Paper** (`#F8FAFC`) — Global page canvas and sticky sidebar backdrop, providing subtle separation from crisp white content panels.
- **Pure Editorial Surface** (`#FFFFFF`) — Primary cards, featured series modules, index containers, and reading surfaces.
- **Soft Hover Tint** (`#F1F5F9`) — Interactive row hover states, secondary pill backgrounds, and subtle control fills.
- **Hairline Structural Border** (`#E2E8F0`) — 1px architectural dividers and crisp card frames without heavy drop shadows.

### Accent & Interactive
- **Deep Editorial Teal** (`#0F766E`) — Single primary brand accent used for active sidebar indicators, primary CTAs, reading progress markers, and focus rings (saturation restrained, never neon).
- **Teal Hover Depth** (`#115E59`) — Pressed and hover state for primary interactive elements.
- **Teal Whisper Wash** (`#F0FDFA`) — Active navigation backgrounds, GESP track pills, and subtle highlighted callouts.

### Typography & Text Hierarchy
- **Deep Slate Ink** (`#0F172A`) — Primary headings, article titles, and high-emphasis numbers (never pure `#000000`).
- **Editorial Charcoal** (`#334155`) — Long-form article body prose for comfortable extended reading.
- **Muted Slate Steel** (`#475569`) — Descriptions, subtitles, excerpts, and secondary metadata.
- **Quiet Metadata Gray** (`#64748B`) — Dates, read-time counters, tabular article counts, and keyboard hints.

### Functional Track Taxonomy (Subtle, Low-Saturation Pills Only)
- **GESP / OI Track** — Deep Teal (`#0F766E`) on Whisper Teal (`#F0FDFA`)
- **AI Engineering Series** — Muted Slate Indigo (`#3730A3`) on Pale Mist (`#EEF2FF`)
- **Java & Backend Architecture** — Restrained Cobalt (`#1D4ED8`) on Ice Blue (`#EFF6FF`)
- **Contest / NOIP Honors** — Warm Ochre (`#92400E`) on Soft Cream (`#FFFBEB`)

## 3. Typography Rules
- **Display & Headings:** `Geist` paired with `PingFang SC` / `Noto Sans SC` — tight negative tracking (`-0.02em`), controlled scale driven by weight (`600–700`) and contrast rather than oversized shouting titles.
- **Article Body:** Relaxed `1.78` line-height, `65ch–68ch` optimal reading measure, base scale comfortable for Chinese characters (`17.6px` default with user `Aa` scaling).
- **Code & Tabular Numbers:** `JetBrains Mono` with **font ligatures strictly disabled** (`font-variant-ligatures: none`) so C++ operators (`!=`, `<=`, `>=`, `>>`) render literally; tabular numerals (`tnum`) on all dates, counts, and problem IDs (`P17456`, `B4573`).
- **Banned:** `Inter`, generic serif fonts, neon gradient headings, decorative emojis.

## 4. Component Stylings
- **Sticky Command Header (`52px`):** Frosted archival backdrop with 1px bottom hairline, left brand mark aligned to the `288px` sidebar column, central `Cmd+K` search trigger bar, clean text navigation links, compact `Aa` font-scale control, theme toggle, and one subtle external CTA button (`OI 闯关`).
- **Featured Series Shelf (Asymmetric Editorial Grid):** Placed above the main index on the home workbench — an asymmetric 2-column feature layout showcasing active ongoing series (e.g., *MCP 协议实战系列*, *JDK 21/25 现代并发系列*) with episode count badges, crisp progress indicator, and direct entry to Part 1/latest episode. Never 3 generic equal marketing cards.
- **Structured Index Table / Article Stream:** Crisp white container with hairline row dividers, monospace problem ID or series episode tag on the left, clean two-line title + excerpt in the center, and compact topic pill + read time + date aligned right.
- **Series Reading Shell (Article Page):** 3-column desktop grid — left sticky series chapter list (`288px`) with active teal left rail, centered readable prose surface (`max-w-[780px]`) with a clean top Series Roadmap card and TL;DR summary box, and right sticky outline TOC (`264px`).
- **Code Blocks:** Deep slate code surface (`#0F172A`) with a crisp dark header bar displaying language badge (`C++11` / `Java` / `JSON`), one-click copy button, and clean line spacing for Chinese inline comments.

## 5. Layout Principles
- Max container width `1600px` centered; desktop uses a clean CSS Grid with `288px` sticky left sidebar and fluid main workbench pane.
- Below `1024px`, sidebar collapses cleanly into a horizontal quick-scope pill strip and mobile drawer; below `768px`, all multi-column grids collapse to single column with zero horizontal overflow.
- Minimum `44px` touch targets on mobile controls; generous breathing room around prose sections (`32px–48px`).

## 6. Motion & Interaction
- Crisp, understated hardware-accelerated micro-transitions (`150ms–200ms cubic-bezier(0.2, 0.8, 0.2, 1)`) strictly on `transform`, `opacity`, and subtle border/background shifts.
- Tactile `-1px` lift on interactive cards; zero bouncy gimmicks, zero neon outer glows, full `prefers-reduced-motion` support.

## 7. Anti-Patterns (Strictly Banned)
- No emojis in UI chrome or headings — use crisp geometric Lucide line icons exclusively.
- No pure black (`#000000`) and no AI purple/magenta neon gradients or glowing button halos.
- No 3-column identical feature card grids on landing sections.
- No fabricated metrics or fake uptime badges — display only real article counts and real founding year (since 2012).
- No overlapping text over images and no filler prompts like "Scroll to explore".
