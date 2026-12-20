# FutureBridge Add-on `1.121926.43` (manifest `1.0.35`)

Requires companion Resource Pack `FutureBridge-RP-1.121926.33` (`manifest 1.0.2`, UUID `f8a7c1d2-4e9b-4a3f-9d12-8b7c6e5f4a01`).

## Changes in `1.121926.43`
- **Global Shared Cloud Toggle (`My API`):**
  - Operators can globally enable/disable Shared PCD. Disabling resets all shared clouds to private default state and kicks all active secondary members.
- **Immediate PIN Reset (`My API` → `Manage PCD`):**
  - Added **Reset PIN** button (no extra prompt); clears `pin_hash` so the player sets a new 4-digit PIN on next access.
- **UX Form-Only Renaming (`/pendashboard`):**
  - `My PPI` → **My Profile**, `My PCD` → **My Cloud**, `Join PCD` → **Join Cloud** (player-facing forms refer to PPI as **Profile** and PCD as **Cloud**).
- **Top-Right Blinking Syncing Indicator:**
  - Displays a blinking light-blue dot in the top-right corner during I-Sync / F-Sync via RP `1.121926.33` `ui/hud_screen.json`, suppressing routine chat sync clutter.
- **Exaroton-Style Auto-Wake Portal Waiting:**
  - If a portal destination server is `offline`/`starting`, calls `POST /v1/portals/wake`, displays a waiting action-bar countdown (up to 90s), and auto-transfers when the server reports `online`.
