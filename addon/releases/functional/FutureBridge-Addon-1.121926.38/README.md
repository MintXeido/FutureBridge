# FutureBridge Add-on `1.121926.38` (manifest `1.0.30`)

Requires companion Resource Pack `FutureBridge-RP-1.121926.32` (`manifest 1.0.1`, UUID `f8a7c1d2-4e9b-4a3f-9d12-8b7c6e5f4a01`).

## Changes in `1.121926.38`
- **Bug Fix — Portal destination arrival position:**
  - Before calling `transferPlayer(...)`, queues `POST /v1/portals/arrival` regardless of Auto IF-Sync setting.
  - On initial join on the destination server, `consumePortalArrival(player, playerId)` calls `POST /v1/portals/arrival/consume`, teleports the player dead-center inside the destination **4×5** portal's **2×3** hollow opening, and re-arms `portalArrivalGrace` + `portalMustExit` so they never bounce back until stepping out.
