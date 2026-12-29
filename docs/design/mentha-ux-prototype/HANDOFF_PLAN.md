# Mentha UX Implementation Handoff Plan — FutureBridge Web (`#22` / `FB122826-0253`)

> **Stage:** Stage 1 Deliverable (`DYN-111`, parent `DYN-110`)  
> **Author:** Lyra Solis (`role:ui-ux`)  
> **Canonical Identity Source:** `DynaMint/projects/ui/mentha-ux-framework/`  
> **Live Interactive Prototype:** `docs/design/mentha-ux-prototype/index.html`  
> **Stage 2 Recipients:** Kestrel Stellar (`role:web-eng`), Prism Lens (`role:qa-web`), Aegis Lock (`role:appsec`)

---

## 1. Visual Identity Summary (Dual-Personality Mentha UX)

FutureBridge Web adopts both canonical Mentha UX modes via `<html lang="en" data-theme="light|dark">`, persisted client-side in `localStorage` (`fb_mentha_theme`) with Light Botanical Bento as the default and a topbar theme switcher:

| Surface / Element | Light Mode (`[data-theme="light"]` — Botanical Bento / Mint ID) | Dark Mode (`[data-theme="dark"]` — Dark Mentha Charcoal) |
| :--- | :--- | :--- |
| **Canvas** | `#F4FAF7` with subtle mint/cyan radial leaf washes (`.mentha-body--botanical`) | `#383838` matte charcoal (`--mentha-bg`) |
| **Primary Card / Window** | `#FFFFFF` / mint-to-white wash (`#DCF6E8 → #FFFFFF`) + crisp `2px solid #121615` outline | `#343434` extruded card + `1px solid rgba(255,255,255,0.09)` rim highlight |
| **Recessed Wells / Sidebar** | `#EBF1EE` / `#F6F8F7` soft inset wells | `#2B2B2B` deep sunken charcoal cavity (`--mentha-shadow-recessed`) |
| **Pneumatic Pills & Bars** | `#EEFBF4 → #D4F0E2` capsule with recessed orb & soft highlight | `#434343 → #2F2F2F` extruded floating pill bar (`#3F3F3F` active) |
| **Brand Accents** | `#1CE8A3` mint, `#0B7A53` deep mint (WCAG AA button/link), `#29E5F2` cyan, faceted `.mentha-gem` badges | `#1CE8A3` mint, `#14B880` deep mint, `#29E5F2` cyan, faceted `.mentha-gem` badges |
| **Destructive Confirm Modal** | Frameless translucent overlay `rgba(72,72,72,0.78)` + white divider + hollow ghost `Yes` (`#FF2E1F`) / `No` (`#FFFFFF`) | Identical frameless translucent overlay (theme-invariant high contrast) |

---

## 2. File & CSS Layer Mapping for Kestrel Stellar (`role:web-eng`)

### 2.1 Stylesheet Architecture (`web/public/assets/`)
Replace or modularize `web/public/assets/styles.css` using the 3-layer Mentha structure from `docs/design/mentha-ux-prototype/css/`:
1. **`mentha-tokens.css`** — Light & Dark `[data-theme]` custom properties, semantic feedback tokens (`--mentha-ok-*`, `--mentha-warn-*`, `--mentha-danger-*`), PEN/STEN pill tokens, and system-only font stacks (no Google Fonts).
2. **`mentha-surfaces.css`** — `.mentha-body`, `.mentha-body--botanical`, `.mentha-window`, `.mentha-pneumatic-pill`, `.mentha-bento-card`, `.mentha-panel-recessed`, and opt-in `.mentha-cursor`.
3. **`mentha-components.css`** — All FutureBridge layout & component primitives (`.app-shell`, `.sidebar`, `.topbar`, `.kpi-strip`, `.subtabs`, `.card`, `.policy-row`, `.toggle-btn`, `.btn`, `.fb-table`, `.mentha-modal-overlay`, `.state-panel`, `.skeleton`, plus zero-inline-style utility classes).

*Deployment option:* Either link `mentha-ux.css` (using relative `@import`) from `render_head()` in `web/public/index.php`, or concatenate `mentha-tokens.css` + `mentha-surfaces.css` + `mentha-components.css` into `web/public/assets/styles.css?v=0919` for a single HTTP request.

### 2.2 HTML & Inline-Style Cleanup in `web/public/index.php`
> **Important CSP Finding:** Current `web/public/index.php` contains ~40 inline `style="..."` attributes (e.g., `style="background:var(--bg-input)"`, `style="width:auto"`, `style="max-width:860px"`, `style="color:#4ade80"`). Under `style-src 'self'`, inline `style=""` attributes are blocked by browsers.

Kestrel Stellar should map these directly to the utility & component classes provided in `mentha-components.css`:
- `style="background:var(--bg-input)"` → `.card-recessed`
- `style="width:auto"` on checkboxes → `.inline-check` or `.w-auto`
- `style="max-width:620px|680px|860px"` → `.max-w-620`, `.max-w-680`, `.max-w-860`
- `style="width:136px|140px"` / `style="min-width:140px|200px"` → `.w-136`, `.w-140`, `.min-w-140`, `.min-w-200`
- `style="color:#4ade80|#fca5a5|#facc15"` → `.text-ok`, `.text-danger`, `.text-warn`
- `style="margin-top:auto"` / `style="text-align:right"` / `style="justify-content:flex-end"` → `.mt-auto`, `.text-right`, `.justify-end`
- Add `<html lang="en" data-theme="light">` and `<body class="mentha-body mentha-body--botanical">` in `render_head()`.
- Add `<a class="skip-link" href="#main-content">Skip to main content</a>` and `id="main-content"` on `<main>`.
- Render the single `#mentha-confirm-modal` markup once in `render_foot()` so all destructive `POST` forms (`data-confirm="..."`) use the Mentha frameless confirmation modal instead of `window.confirm()`.
- Add the Theme Switcher button (`#fb-theme-toggle`) and optional Cursor Toggle (`#fb-cursor-toggle`) to `.topbar-right` (and auth/setup headers).

### 2.3 JavaScript Enhancements in `web/public/assets/app.js`
Port these CSP-safe blocks from `docs/design/mentha-ux-prototype/js/prototype.js` into `web/public/assets/app.js`:
1. **Theme Persistence:** Read/write `localStorage.getItem('fb_mentha_theme')`, toggle `document.documentElement.setAttribute('data-theme', ...)`, update `aria-pressed`.
2. **Frameless Confirmation Modal (`data-confirm`):** Intercept `submit` events on `form[data-confirm]`. Prevent default, populate `#mentha-confirm-modal`, trap Tab focus between `Yes`/`No`, support `Escape` & backdrop click, and on `Yes` programmatically submit the original form (`form.submit()` — preserving the hidden `csrf_token` input intact).
3. **Drawer ARIA Sync:** Update `aria-expanded` on `#fb-mobile-menu` when toggling `body.nav-open`, and return focus cleanly on `Escape`.
4. **Loading / Empty / Error States:** Ensure every table/list renders a `.state-panel` empty card when `empty($rows)`, an error `.state-panel--error` card with retry link if `$apiOnline === false`, and preserve button disabled/loading feedback on form submit.

---

## 3. QA & Accessibility Checklist for Prism Lens (`role:qa-web`)

- [ ] **Dual-Theme Visual Parity:** Verify `/setup` (all 6 steps), `/login`, `/register`, and `/dashboard` (all 8 tabs + all subtabs) in both `[data-theme="light"]` (Botanical Bento) and `[data-theme="dark"]` (Dark Mentha Charcoal).
- [ ] **WCAG AA Contrast Verification:**
  - Light Mode: `#121615` primary on `#FFFFFF`/`#F4FAF7` (>16:1), `#41544C` secondary (>7.5:1), `#566860` muted (>5.0:1), `#0B7A53` primary CTA with `#FFFFFF` text (>5.2:1).
  - Dark Mode: `#F2F6F4` primary on `#343434`/`#2B2B2B` (>10.6:1), `#BCC7C2` secondary (>6.8:1), `#A9B4AF` muted (>5.5:1).
  - Frameless Modal: `#FFFFFF` text & `#FF5B4F`/`#FFFFFF` ghost buttons on `rgba(72,72,72,0.78)` overlay.
- [ ] **Keyboard & Focus Order:**
  - Tab through Skip Link → Sidebar/Nav → Topbar → Subtabs → Forms → Tables with visible focus rings (`--mentha-focus-outline` + `--mentha-focus-ring`).
  - Frameless Confirmation Modal traps Tab focus between `Yes` and `No`, closes on `Escape`, and restores focus to the triggering control.
  - Mobile drawer (`<= 860px`) toggles via `#fb-mobile-menu`, updates `aria-expanded`, and closes on `Escape` or backdrop tap.
- [ ] **States Coverage:** Verify `Populated`, `Loading` (skeletons), `Empty` (zero servers/portals/PPIs/PCDs/requests), and `Error` (API unreachable / 503 / invalid form validation) across all 4 screen areas.
- [ ] **Reduced Motion:** Confirm `@media (prefers-reduced-motion: reduce)` disables pulse and hover transitions.
- [ ] **Responsive Breakpoints:** Verify desktop (`1440px`), tablet (`1024px`), and mobile (`390px`) with zero horizontal overflow outside `.table-wrap` and `.subtabs`.

---

## 4. CSP & Security Review Notes for Aegis Lock (`role:appsec`)

- **Strict CSP Alignment (`web/public/bootstrap.php`):**
  - `default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'self'`
  - **Zero external CDNs or web fonts:** Google Fonts from the upstream Mentha showcase were intentionally removed; system sans/mono stacks are used exclusively.
  - **Zero inline `<style>` / `style=""` and zero inline `<script>` / `onclick=""`:** Verified via static regex check across all prototype files. Stage 2 must also remove legacy inline `style=""` attributes in `web/public/index.php`.
  - **SVG Data URIs in CSS (`cursor` & `select` chevron):** Both `.mentha-cursor` and custom `select` chevrons use `data:image/svg+xml` inside external `.css` files, which is permitted under `img-src 'self' data:` and `style-src 'self'`. If Aegis prefers zero `data:` URIs in CSS, `.mentha-cursor` can be served as a static `/assets/mentha-cursor.svg` file instead.
- **CSRF & Form Integrity:** Replacing `window.confirm()` with `#mentha-confirm-modal` submits the exact server-rendered `<form method="post">` containing the session `csrf_token` without modifying any endpoint or payload schema.
- **Zero Direct DB Access & Privacy Invariants:** Stage 2 touches only presentation (`web/public/index.php`, `web/public/assets/styles.css`, `web/public/assets/app.js`). All PPI/PCD views continue displaying opaque `fb_ppi` UUIDs and FutureBridge aliases only — zero raw Minecraft XUIDs or raw Minecraft usernames.
