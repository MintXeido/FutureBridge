# FutureBridge Add-on `1.121926.35` (manifest `1.0.27`)

Requires companion Resource Pack `FutureBridge-RP-1.121926.31` (UUID `f8a7c1d2-4e9b-4a3f-9d12-8b7c6e5f4a01`).

## Changes in `1.121926.35`
- **Bug Fix — Portal Item Frame detection on stable BDS `1.26.71.1`:**
  - Confirmed via live logs that `minecraft:frame` does not expose `BlockItemFrameComponent` on stable `@minecraft/server` `2.11.0`.
  - Now persists items placed into item frames via `playerInteractWithBlock` (`futurebridge:frame_items` dynamic property) and clears them when the frame is broken.
  - For pre-existing frames placed before this update, pops a one-time **Register Portal Frame Item** prompt (pre-filled with `minecraft:emerald`), saves it persistently, and activates the portal immediately.
- **Redesign — `/pendashboard` → `Recover`:**
  - Prompts only `Recovery Code`, `FB Username`, and `PCD Name` (no PIN). Restores ownership and kicks any previous owner.
- **Redesign — `/pendashboard` → `Join PCD`:**
  - When the player has an active PCD, offers **Dormant My PCD**, **Merge My PCD** (with extra warning prompt), and **Join as Contributor** (tracks entries for fair return on leave).
- **Implementation — Player NameTag display:**
  - `syncPlayerNameTag` sets `player.nameTag` to the PCD host's FB username (`displayHostUsername`), or falls back to the player's Minecraft username when not in/owning a configured PCD.
