# FutureBridge Add-on `1.121926.37` (manifest `1.0.29`)

Requires companion Resource Pack **`FutureBridge-RP-1.121926.32`** (`manifest 1.0.1`, UUID `f8a7c1d2-4e9b-4a3f-9d12-8b7c6e5f4a01`).

## Changes in `1.121926.37`
- **Bug Fix — Teleport loop + 5s hotbar countdown:**
  - Stepping into an active portal shows a **5-second action-bar countdown** (`Teleporting to <server> in 5s...`, canceling if you step out).
  - Players arriving on spawn get a **10-second arrival grace** and must exit the portal once before re-arming, preventing bounce loops.
- **Bug Fix — Portal item duplication:**
  - Portal transfers now lock `portalTransferring` + `localOperations`, sync using `syncOrigin: "fsync"` (replaces prior unconsumed `fsync` entries atomically instead of appending), verify success before transferring, and prevent `beforeEvents.playerLeave` from double-uploading during transfer.
- **Design — Operator-only portal initialization:**
  - Only operators (`playerPermissionLevel >= 2`) can ignite/configure a portal with Flint & Steel.
- **Design — Flat Nether-portal-style inner block:**
  - Added `futurebridge:axis` state (`x` / `z`), `minecraft:geometry: "geometry.fb_portal_plane"` (2px-thick plane in RP `1.121926.32`), and `permutations` rotation (`0°` / `90°`).
  - `fillPortalInterior` sets `BlockPermutation.resolve(blockTypeId, { "futurebridge:axis": axis })`.
- **Design — `4×5` portal frame (hollow `2×3` interior):**
  - Updated `detectQuartzPortal`, `fillPortalInterior`, `playerBreakBlock`, `syncPortalStates`, and `findPortalAt` from `5×7` to `4×5`.
