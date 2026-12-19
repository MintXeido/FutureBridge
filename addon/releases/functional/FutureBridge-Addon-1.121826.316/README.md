# FutureBridge Add-on 1.121826.316

Preview build (manifest version `1.0.22`). Pack UUIDs are preserved (`7d839e7c-7c37-47b0-9ed0-1fce6e9d07c2`).

## Compatibility
- Requires **FutureBridge API 0.6.9** (`/pendashboard`, PCD Quick Setup, sharing, recovery, 12h export, 24h/48h deletion, extended state snapshots).
- Bedrock Script API dependencies: `@minecraft/server 2.11.0`, `@minecraft/server-net 1.0.0-beta`, `@minecraft/server-ui 2.0.0`.

## Changes in 1.121826.316 (vs 1.121826.315)
- **Clear local inventory & equipment after verified `/futurebridge:store`:** Only clears local slots AFTER both `POST /v1/chests/:playerId/merge` and read-back `GET` verification confirm every added entry exists (prevents item duplication).
- **Two-pass original-slot `/futurebridge:restore`:** Places equipment and inventory items targeting empty original slots first, then falls back to any empty slot, then drops into the world if full.
- **Extended player state (`schemaVersion: 3`):** Captures and restores `selectedSlotIndex`, `health`, `hunger`, `saturation`, `experience`, active `effects` (authoritative `expiresAtMs` so timers don't reset), and `tags`. Stores per-server `position`, `dimensionId`, `rotation`, `spawnPoint`, `gameMode`, and `isRiding` strictly per server (never blindly teleports across worlds). Probes `minecraft:ender_chest` defensively.
- **Item metadata additions:** Preserves `keepOnDeath` and `lockMode` flags where exposed by the runtime.
- **PCD Quick Setup:** Modal form (PCD Name + 4-digit PIN) prompted after mandatory consent if unconfigured, or via `/futurebridge:pendashboard` → `My PCD`. Recovery code is sent privately in chat once (never logged).
- **`/futurebridge:pendashboard` (accessible even with pending/declined consent):**
  - `My PPI`: summary, custom FutureBridge username, Request Data (12h private URL), Request/Cancel Deletion (24h grace; 48h grace for unowned shared PCDs).
  - `My PCD`: summary, Quick Setup, Change Name, Change PIN, Regenerate Recovery Code, Enable/Disable Shared PCD (auto-kicks members on disable), `Manage...` (Shared/Blocked), Leave Shared PCD.
  - `Join PCD`: Host Username + PCD Name + 4-digit PIN (puts joiner's own PCD into dormant state and syncs with host).
  - `Recover`: Recovery Code + 4-digit PIN + PCD Name (preserves original `playerId`, no silent merges).
  - `Consent Status`: review/accept mandatory or optional agreements.
