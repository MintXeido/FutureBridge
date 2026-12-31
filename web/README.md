# FutureBridge Web Dashboard (Optional Package — Mentha UX)

The PHP 8.3 web dashboard (`futurebridge-web`) is an **optional** Docker Compose service under the `web` profile. Operators who prefer managing FutureBridge exclusively in-game (`/sten` / `/futurebridge:sten` → **My API**) or via terminal CLIs can run the stack without it.

## Enabling / Disabling

```bash
# Start WITH the optional web dashboard:
docker compose --profile web up -d

# Start WITHOUT the web dashboard (API + DB + Minecraft only):
docker compose up -d
```

When enabled, Node proxies `/setup`, `/login`, `/register`, `/logout`, `/dashboard`, and `/assets/*` directly to `http://futurebridge-web:80` so the dashboard works at `<api_url>/setup`, `<api_url>/login`, `<api_url>/register`, and `<api_url>/dashboard` (and also locally at `http://127.0.0.1:8089`).

## Routes & Views

- **`/setup`** — 6-step API Setup Wizard (**Welcome**, **Environment**, **Database**, **API Config**, **Security**, **Review & Install**) including the permanent **Communal** vs. **Individual (`PEN` + `STEN`)** database architecture selector.
- **`/login`** — Sign in with your API Admin Username (or API Key) and Password.
- **`/register`** — First-time API admin account registration / operator request flow.
- **`/dashboard`** — 8-tab operator console with a responsive mobile drawer (`#fb-mobile-menu`, `<= 860px`):
  1. **Overview** — API health, server summary, and quick controls.
  2. **Database** — Architecture status, **Force Auto IF-Sync**, global freezes (`PDS`/`PCD`/`PPI`/`SPI`), **Panic** & **Lockdown** controls, and DBeaver / optional `/db` guidance.
  3. **SPI** — Enrolled server metadata, allowlist/blocklist controls, pending S-to-A requests, A-to-S enrollment token pre-creation, access revocation, and **Experimental Features (WIP)** (`#experimental-features`, default-off fail-closed `entityPortalSync` toggle for `FB122926-0431`).
  4. **Portals** — Cross-server portal link inventory, status controls, **Entity Portal Transfers Policy** (`companions_only`, allowlist/denylist with `minecraft:villager_v2` blocked by default, pair overrides), and quarantine recovery (**Retry**, **Force Rollback**, **Purge**) for `FB122526-1226` (see [`docs/ENTITY_PORTAL_SYNC.md`](../docs/ENTITY_PORTAL_SYNC.md)).
  5. **Messages** — Broadcast message board with character counter and quick-fill templates.
  6. **PPI** — Searchable list of opted-in player profiles (opaque `fb_ppi` IDs and FutureBridge aliases only).
  7. **PCD** — Searchable list of opted-in Player Cloud Data containers, empty creation, and JSON import/editing.
  8. **API Account** — Admin profile, credential/API key rotation, operator access requests, and update notices.

## Mentha UX Features & Architecture

- **3-Layer Local CSS Architecture (`web/public/assets/`):** `styles.css` loads `mentha-tokens.css`, `mentha-surfaces.css`, and `mentha-components.css` via local relative `@import` rules. Uses system sans/mono font stacks exclusively — **zero external CDNs or web fonts**.
- **Dual Theme Switcher (`#fb-theme-toggle`):** Switches `<html data-theme="light|dark">` between **Light Botanical** (default, crisp mint-and-white cards with botanical washes fading cleanly to `rgba(255, 255, 255, 0)`) and **Dark Mentha Charcoal** (`#383838` matte charcoal with recessed wells). Persisted client-side in `localStorage` under `fb_mentha_theme`.
- **Opt-In Custom Cursor (`#fb-cursor-toggle`):** Defaults to the system cursor (`Cursor: System`) and optionally toggles `.mentha-cursor` (`Cursor: Mentha`), persisted in `localStorage` under `fb_mentha_cursor`.
- **Frameless Confirmation Modal (`#mentha-confirm-modal`):** Replaces native `window.confirm()` on destructive `form[data-confirm]` actions with an accessible `role="alertdialog"` overlay supporting Tab focus trapping, `Escape`/backdrop dismissal, focus restoration, and programmatic `HTMLFormElement.prototype.submit` submission (preserving the hidden `csrf_token` intact).
- **Accessibility & UI States:** Includes a skip-to-content link (`#main-content`), ARIA-synchronized mobile drawer (`aria-expanded`), `prefers-reduced-motion` support, borderless `.search-pill` search inputs, and structured empty/error state panels (`.state-panel`, `.state-panel--error` with a Retry Connection action when the API is unreachable).
- **Design Reference Prototype:** The interactive Mentha UX prototype and Stage 2 handoff specification live in [`docs/design/mentha-ux-prototype/`](../docs/design/mentha-ux-prototype/) (`index.html` and `HANDOFF_PLAN.md`).

## Security & Privacy Guarantees

- **Zero Direct Database Access from PHP:** Communicates solely with `futurebridge-api` over the internal Docker network (`web/public/bootstrap.php` contains no `PDO`/`mysqli` database drivers or credentials).
- **Strict Content Security Policy (CSP):** `default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'self'` — zero inline `style="..."` attributes, zero `<style>` tags, zero inline `<script>` blocks, and zero inline `on*` event handlers across `web/public/index.php`.
- **Session & CSRF Hardening:** `HttpOnly`, `SameSite=Lax` sessions (`Secure` auto-enabled behind HTTPS), 30-minute idle timeout, `session_regenerate_id(true)`, CSRF tokens (`hash_equals`) on every POST form, and strict `htmlspecialchars` output escaping.
- **Privacy Invariants:** Public setup status reveals only `{ configured: true|false }` — never usernames or secrets. All PPI/PCD views display opaque `fb_ppi` UUIDs and FutureBridge aliases only — **never raw Minecraft XUIDs or raw Minecraft usernames**.

## Verification

Run the static Mentha UX & CSP regression suite (no Docker required):

```bash
node --test tests/web-mentha-csp.test.js
```
