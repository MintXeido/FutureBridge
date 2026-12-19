# FutureBridge Add-on `1.121926.32` (manifest `1.0.24`)

Requires companion Resource Pack `FutureBridge-RP-1.121926.31` (UUID `f8a7c1d2-4e9b-4a3f-9d12-8b7c6e5f4a01`).

## Changes in `1.121926.32`
- **Bug Fix — Auto IF-Sync item duplication:**
  - Leave F-Sync now sends `syncOrigin: "fsync"` so the API replaces prior unconsumed `fsync` entries instead of appending.
  - Join Auto I-Sync (`restoreCloudChest(..., { isAutoIsync: true })`) clears stale local inventory & equipment **before** restoring when non-frozen `fsync` entries are present, preventing duplication.
  - Frozen cloud entries are skipped and reported.
- **Bug Fix — FutureBridge Portals silent on flint & steel:**
  - Moved `detectQuartzPortal` and `findTopItemFrame` out of restricted `beforeEvents.itemUseOn` into `system.run(...)`.
  - Accepts all standard quartz blocks (`quartz_block`, `smooth_quartz`, `chiseled_quartz_block`, `quartz_bricks`, `quartz_pillar`).
  - Expanded scan offsets (`uOff: -4..4`, immediate neighbors), added entity `item_frame`/`glow_item_frame` fallback alongside block frames, and added `[FutureBridge Portal]` diagnostics.
- **Allow Operator Management toggles (opt-in, default Disabled):**
  - Added under `/futurebridge:pendashboard` → `My PPI` (confirm MC username) and `My PCD` (confirm 4-digit PIN + Host MC username).
- **Operator `My API` menu under `/futurebridge:stendashboard`:**
  - New module `scripts/api-admin-ui.js` for API login, summary, `Manage DB` (`Reset`, `Refactor`, `Freeze`), `Manage PPI`, and `Manage PCD` (`Remove Entry`, `Freeze PCD`, `Freeze / Unfreeze Entry`, `Blocklist`, `Memberlist` hidden when sharing disabled).
