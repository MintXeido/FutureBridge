# FutureBridge Add-on 1.121926.31

Preview build (manifest version `1.0.23`). Pack UUIDs are preserved (`7d839e7c-7c37-47b0-9ed0-1fce6e9d07c2`).

## Companion Resource Pack
- Requires **`FutureBridge-RP-1.121926.31`** (`f8a7c1d2-4e9b-4a3f-9d12-8b7c6e5f4a01`, `1.0.0`) for animated color-coded portal textures.
- Requires **FutureBridge API 0.7.0** (`fb_` table prefix, portals, IF-Sync, `/stendashboard`, two-step PIN verify, sensitive confirmations).

## Changes in 1.121926.31 (vs 1.121826.316)
- **Consistent Back navigation:** Every `/futurebridge:pendashboard` and `/futurebridge:stendashboard` submenu loops back to its parent cleanly.
- **Sensitive action confirmations:**
  - `My PPI` (`Set/Change FB Username`, `Request Data`, `Request Deletion`) requires confirming the player's own Minecraft username.
  - `My PCD` (`Change PCD Name`, `Change PIN`, `Regenerate Recovery Code`, `Enable/Disable Shared PCD`) requires both the current 4-digit PIN and the PCD Host's Minecraft username.
  - Two-step `Change PIN`: verifies current PIN + host username first via `POST /v1/pcd/pin/verify` before showing the "Create New PIN" form; cancelling leaves the old PIN unchanged.
- **`/futurebridge:stendashboard` (operator-only):** Displays SPI Summary (API version, server status, active players/portals, enrolled server list), Set Transfer Host/Port (for portal `transferPlayer`), and Verify & Send Heartbeat.
- **SPI heartbeat 30s (`600` ticks):** Keeps active servers `online` and lets the API flip stopped servers to `offline` within 90 seconds.
- **API-down security kick:** When a server is configured (`bridgeConfig` exists) and the API is unreachable, non-operators are kicked with a clear PCD-protection message; operators remain connected. Unconfigured servers never kick anyone.
- **Automatic I-Sync & F-Sync (enabled by default, toggleable in `/pendashboard` → `My PPI`):** Restores on join when verified, and captures/stores synchronously on `beforeEvents.playerLeave` then transmits asynchronously.
- **FutureBridge Portals:** Build a **5×7 Block of Quartz** frame with an **Item Frame** on the top-center quartz block holding any item as the pairing pattern. Light with Flint & Steel. Activates **only** when constructed on **exactly 2** servers (more than 2 servers refuses activation with conflict). Fills with an animated, color-coded translucent portal block matching the pattern hash and transfers players via `@minecraft/server-admin` `transferPlayer`.
