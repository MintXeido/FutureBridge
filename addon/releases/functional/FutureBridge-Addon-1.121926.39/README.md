# FutureBridge Add-on `1.121926.39` (manifest `1.0.31`)

Requires companion Resource Pack `FutureBridge-RP-1.121926.32` (`manifest 1.0.1`, UUID `f8a7c1d2-4e9b-4a3f-9d12-8b7c6e5f4a01`).

## Changes in `1.121926.39`
- **My PCD Role, Member Count & Pool/Contributive Mode:**
  - Displays `Role: Primary User` / `Role: Secondary User` and member counts **including the primary owner**.
  - Enabling Shared PCD prompts **Pool PCD** (shared item pool) vs **Contributive PCD** (tracks entries per contributor).
  - Secondary users see a read-only summary + **Leave Shared PCD** only; primary users cannot leave their own PCD.
  - **Regenerate Recovery Code** is primary-only and requires confirming only the Host's FB username.
- **Recover Forces New PIN:**
  - After successful recovery clears the old PIN, immediately prompts **Set New PCD PIN** (and blocks `My PCD` until set).
- **Portal Effects & Particles:**
  - Applies `minecraft:nausea` wobble during the 5s portal countdown (cleared on exit/arrival) and spawns ambient `minecraft:portal_reverse_particle` around nearby active portals.
- **Manage PCD Error Visibility (`api-admin-ui.js`):**
  - Displays a clear **Manage PCD — Denied** dialog (instead of a chat line hidden by the re-prompted modal).
- **Cross-Server Messaging:**
  - Added **Cross-Messaging** toggle in **My PPI**, `beforeEvents.chatSend` relay (when exposed), `/futurebridge:xchat` command fallback, and 1s `/v1/chat/poll` broadcast across portal-linked servers.
