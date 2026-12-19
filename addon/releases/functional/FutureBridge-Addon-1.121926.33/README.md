# FutureBridge Add-on `1.121926.33` (manifest `1.0.25`)

Requires companion Resource Pack `FutureBridge-RP-1.121926.31` (UUID `f8a7c1d2-4e9b-4a3f-9d12-8b7c6e5f4a01`).

## Changes in `1.121926.33`
- **Bug Fix — FutureBridge Portals silent on flint & steel:**
  - Switched portal ignition listener from removed `world.beforeEvents.itemUseOn` (`@minecraft/server` 1.x) to **`world.beforeEvents.playerInteractWithBlock`** (`@minecraft/server` 2.0+/2.11.0).
  - Keeps `system.run(...)` scanning, all 5 quartz block variants, block + entity item frame detection, and `[FutureBridge Portal]` diagnostics.
- **Improvement — `My API` First-Time DB Registration & Login:**
  - Checks `GET /v1/api-admin/status` when opening **My API** in `/futurebridge:stendashboard`.
  - If not yet configured, displays **My API — First-Time Register** with a server-generated editable password. Once saved, privately sends Username, API Key, and Password to the operator in chat.
  - Permanent once set (cannot be edited in-game; terminal CLI only via `api/src/reset-admin-cli.js`).
  - Subsequent logins accept **API Username or API Key** + Password.
- **Improvement — `My PCD` phrasing:**
  - Renamed `Allow Operator Mgmt` to `Operator Management` in **My PCD**.
- **Suggestion — Player Gamemode synchronization:**
  - `collectExtendedPlayerState` now records `gameMode` in `globalState` and `applyExtendedPlayerState` restores it (`GameMode.Survival`, `Creative`, `Adventure`, `Spectator`) even when the cloud chest has zero item entries.
