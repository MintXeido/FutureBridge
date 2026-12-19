# FutureBridge Add-on `1.121926.36` (manifest `1.0.28`)

Requires companion Resource Pack `FutureBridge-RP-1.121926.31` (UUID `f8a7c1d2-4e9b-4a3f-9d12-8b7c6e5f4a01`).

## Changes in `1.121926.36`
- **Portal Redesign (no item frames!):**
  - Removed all item-frame detection, `BlockItemFrameComponent` lookups, and `futurebridge:frame_items` dynamic property tracking.
  - Right-clicking a **5×7** quartz portal frame with **Flint & Steel** opens **Link FutureBridge Portal** listing all other enrolled servers (`GET /v1/portals/targets`).
  - Once you pick a destination server, the portal saves in `pending_pair` state waiting for the partner server to construct a matching portal targeting this server.
  - Added 10s `syncPortalStates()` loop so waiting portals automatically ignite with the shared pair color as soon as both sides target each other (and clear automatically if the partner breaks its portal).
