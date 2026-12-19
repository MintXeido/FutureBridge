FutureBridge API 0.8.2

Key changes in 0.8.2
--------------------
- Redesigned POST /v1/pcd/recover:
  - Accepts recoveryCode, fbUsername, and pcdName (no PIN required).
  - Restores PCD ownership to the recoverer; if a different previous owner held it,
    they are kicked out of that PCD and assigned a fresh empty unconfigured PCD.
- Redesigned POST /v1/pcd/join (joinMode: 'dormant' | 'merge' | 'contributor'):
  - dormant: freezes own PCD and disables its sharing (restored when leaving).
  - merge: permanently moves own entries into the host PCD.
  - contributor: moves own entries and tags new stores/fsyncs with contributed_by_player_id
    so leaving/being kicked returns that contributor's entries cleanly to their own PCD.
  - Scoped fsync deduplication per contributed_by_player_id (NULL-safe <=> operator).
- GET /v1/pendashboard/summary returns displayHostUsername (host FB username when in/owning
  a configured PCD, else null so the add-on uses the player's Minecraft username).
- Schema additions: fb_pcd_chest.contributed_by_player_id, fb_pcd_members.join_mode,
  fb_pcd_members.prev_sharing_enabled. Migration key: pcd-join-modes-and-recover-v2.
