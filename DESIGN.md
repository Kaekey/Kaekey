# Kaekey Design System (`DESIGN.md`)

Kaekey (**変えキー**) is a precision hardware configurator for analog Hall-effect keyboards. Its UI should feel like a calm, native engineering tool built around one physical focal object — the keyboard — rather than a generic SaaS dashboard or neon gaming template.

Every UI change across `src/` and `site/` must follow these rules.

---

## 1. Design Identity (Preserve)

- **Hardware-first focus:** The interactive keyboard layout, per-key millimeter readouts, live travel oscilloscope (`TravelWaveform`), deadzone stem diagram (`TravelDiagram`), and switch housing icons (`SwitchIcon`) are the visual centerpiece. Chrome around them stays quiet.
- **Japanese wordmark heritage:** The `変` logo mark and `変えキー` wordmark (plus the interactive 4-key rapid-trigger playground on `site/`) are core brand elements.
- **User-owned customization:** The app ships flat and neutral by default, while giving users full control over Theme mode, Accent (Solid colours, curated Gradients, or Custom two-stop gradients), Background surface, and Corner style (`Sharp`, `Crisp`, `Rounded`) in `Settings → Appearance`.

---

## 2. Colour Tokens & Theming

All visual surfaces live as CSS custom properties in `src/app.css` and are overridden dynamically by `src/lib/appearance.ts`. Never hardcode accent hex values or gradients inside pages or components.

### Default Palette

| Token | Dark (default) | Light | Role |
|---|---|---|---|
| `--bg` | `#141518` | `#f4f4f6` | App canvas |
| `--bg-elev` | `#1a1c20` | `#ffffff` | Sidebar, topbar, dialogs |
| `--panel` | `#202227` | `#ffffff` | Cards and grouped row lists |
| `--panel-2` | `#272a31` | `#ededf1` | Inputs, secondary buttons, hover fills |
| `--line` | `#323640` | `#dcdde4` | Structural hairlines |
| `--text` | `#eceef2` | `#181a20` | Primary text |
| `--muted` | `#989fab` | `#5a606e` | Labels, helper notes, inactive nav |
| `--faint` | `#6c7280` | `#848b99` | Subtle markers and ticks |
| `--accent` | `#3b82f6` | `#3b82f6` | Studio Blue primary accent (user-customizable) |
| `--accent-2` | `#22b8cf` | `#22b8cf` | Secondary series/curve colour & gradient stop 2 |
| `--accent-ink` | `#ffffff` | `#ffffff` | Auto-computed readable ink over `--accent` / `--accent-gradient` |
| `--ok` / `--warn` / `--err` | `#3ddc97` / `#ffb547` / `#ff5d73` | same | Semantic status only |

### Gradient Rules
- Solid mode (`accentMode: "solid"`) is the default and must remain **100% flat**.
- Gradients activate **only** when the user selects a gradient accent (`:root[data-gradients="on"]` using `--accent-gradient`), applying strictly to accent surfaces (`.logo`, `.btn.primary`, `.switch:checked`, `.profile-dot`, travel meters, and keycap live-travel fills).
- Unpressed keycaps, cards, panels, and backgrounds never receive decorative gradients or glowing shadows.
- `--accent-ink` is always derived automatically from luminance (`inkFor()` in `src/lib/appearance.ts`, using the midpoint of both stops for gradients).

---

## 3. Geometry & Surfaces

### Centralized Radius Tokens
Never hardcode `border-radius` values in components (except `50%` for true circles like status dots or knobs). Always use tokens so `Corner style` (`Sharp | Crisp | Rounded`) works consistently everywhere:

- `--radius` (`6px` default): panels, cards, grouped lists
- `--radius-s` (`4px` default): buttons, inputs, segmented controls, toasts
- `--radius-xs` (`3px` default): chips, badges, inline tags, slider tracks, keycap micro-elements
- `--radius-tag` (`4px` default): status pills, switches
- `--radius-frame` (`8px` default): keyboard case frame, dialogs

### Flat Surface Hierarchy (No Box-in-Box Nesting)
- **One level of containment.** Inside a `.card` or grouped container, separate items with subtle hairlines (`1px solid color-mix(in oklab, var(--line) 70%, transparent)`), **never** by wrapping every list item or preset inside another bordered card.
- Use `.list` / `.list-item` hairline rows (as in `Profiles.svelte`, `Macros.svelte`, `AdvancedKeys.svelte`) and `.settings-list` / `.setting-row` (as in `Settings.svelte`).
- Multi-column card grids (`.grid.two`, `.grid.three`) always use `align-items: start` so shorter cards hug their content instead of stretching into empty voids.

---

## 4. Layout & Navigation

- **Single unified sidebar (`232px`)** with brand header + collapse toggle, quiet device switcher (connection dot + name), grouped navigation, and bottom utility links (`Settings`, `Help`, `Desktop app`). Do not reintroduce a second icon rail.
- **Flush full-width topbar** (`50px` min-height) for profile selector, save/battery status, undo/redo, and connect/disconnect.
- **Large configuration pages** (like `Settings`) use horizontal underline sub-tabs (`role="tablist"`) over a single-column `max-width: 740px` row layout (label left, control right) rather than sprawling multi-card walls.
- **Responsive mobile (`<= 980px` / `<= 640px`):**
  - Grid tracks must use `minmax(0, 1fr)` with `min-width: 0` so there is **0 px horizontal overflow** at `390px` viewport width.
  - Keyboard key unit `u` scales down to `20px` minimum so full boards remain usable on phones.
  - Top-level `.setting-row > .segmented` controls distribute buttons evenly across full width on narrow screens; compact inline switches (like `Solid | Gradient`) stay compact on their header row.

---

## 5. Typography & Microcopy

- **Typefaces:** `Inter` / system sans for UI; monospace (`var(--mono)`) with `font-variant-numeric: tabular-nums` for all numeric hardware readouts (`mm`, `Hz`, `ms`, `Gs`, hex values).
- **Sentence case everywhere.** Never use `text-transform: uppercase` with wide `letter-spacing` on section headers, labels, or sidebar titles.
- **Direct, technical copy:**
  - Omit introductory splash blurbs and filler card descriptions when the title and controls are self-explanatory.
  - Avoid em-dash (`—`) padding and mechanical middot (`·`) concatenation chains in UI copy; use commas, parentheses, or spaced columns instead.

---

## 6. Component Hierarchy & Restraint

- **Primary button discipline:** Limit `.btn.primary` to one primary action per section/dialog. Repeated per-item actions (Quick presets, Switch selector cards, Profile switch rows) must use secondary `.btn` styling (optionally accented on hover or on the currently active item).
- **Restrained status indicators:**
  - Reserve tinted `.badge` elements for genuinely dynamic or cautionary states (`Live`, `Experimental`, `Soon`).
  - Use a `7px` semantic dot + plain text for active/toast states (e.g., `• Active`, toast notifications).
  - Never style empty/unassigned states (like `"None assigned"`) or passive metadata (`Native #0`, `3rd Party`, `Always on`, PCB depth readouts) as bright accent pills.
- **Segmented controls:** Must fit their content cleanly inside stacked rows (`align-self: flex-start`) with no trailing blank box space, and must never wrap 1–2 orphan buttons onto a ragged second line.

---

## 7. Anti-Slop Checklist (Review Gate)

Before merging any UI change, verify none of these patterns were introduced:

- [ ] **No colored left-border accent stripes** (`border-left: 3px solid ...` on cards, headers, or toasts).
- [ ] **No default purple-to-teal gradients** or hardcoded violet (`#8b6cff`, `#6f4ff0`) accents.
- [ ] **No `backdrop-filter` glassmorphism**, blur orbs, or neon glow `box-shadow`s.
- [ ] **No card-in-card nesting** (bordered boxes stacked inside bordered boxes).
- [ ] **No `text-transform: uppercase`** micro-labels or wide-tracked HUD headers.
- [ ] **No primary-button grid spam** (rows of identical bright primary buttons).
- [ ] **No badge/pill bloat** for static metadata or empty states.
- [ ] **No stretched equal-height void cards** or generic "3 numbered steps in a card" templates.
- [ ] **No hardcoded radii** bypassing `--radius*` tokens.
- [ ] **No landing-site drift:** `site/style.css`, `site/index.html`, `site/main.js`, and `public/icons/icon.svg` stay aligned with the default Graphite + Studio Blue palette and crisp radii.
