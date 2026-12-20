# FutureBridge Add-on `1.121926.40` (manifest `1.0.32`)

Requires companion Resource Pack `FutureBridge-RP-1.121926.32` (`manifest 1.0.1`, UUID `f8a7c1d2-4e9b-4a3f-9d12-8b7c6e5f4a01`).

## Changes in `1.121926.40`
- **Clarified Pool vs Contributive Shared PCD Semantics:**
  - **Pool PCD:** Chest entries carry **no** player representation (`contributed_by_player_id = NULL`). Leaving gives no fair-share return.
  - **Contributive PCD:** Chest entries **do** carry player representation (`contributed_by_player_id = playerId`). Leaving (or being kicked/blocked) returns the departing member's fair-share entries to their own PCD.
- **Redesigned Join Shared PCD Flow (`/v1/pcd/join/preview`):**
  - After entering Host Username, PCD Name, and 4-digit PIN, displays a **Confirm Join Shared PCD** dialog showing host PCD name, host FB username, member count (incl. primary owner), whether the target is **Pool** or **Contributive** and its exact consequences, and own dormant entry count.
  - If already in another shared PCD, shows a prominent warning that joining will make the player leave the previous shared PCD first (noting fair-share return if the previous PCD was Contributive).
  - Offers **Join & Keep Own PCD Dormant** or **Join & Merge Own PCD** (with extra Pool/Contributive warning when merging non-empty entries).
- **Merge Dormant Own PCD Later (`/v1/pcd/merge-own`):**
  - Secondary users in **My PCD** now see their **Own Dormant Entries** count and, when `> 0`, a **Merge My Dormant PCD** button with Pool/Contributive confirmation.
