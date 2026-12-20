FutureBridge API 0.8.6

Key changes in 0.8.6
--------------------
- Clarified Pool vs Contributive shared PCD semantics:
  - Pool PCD (shared_mode='pool'): chest entries carry NO player representation
    (contributed_by_player_id=NULL). Switching a shared PCD to 'pool' clears existing
    contributed_by_player_id tags; leaving gives no fair-share return.
  - Contributive PCD (shared_mode='contributive'): chest entries carry player
    representation (contributed_by_player_id=playerId). Leaving, being kicked, or
    being blocked returns the departing member's fair-share entries to their own PCD.
- New POST /v1/pcd/join/preview:
  - Validates host username, PCD name, 4-digit PIN, and blocklist (rate-limited).
  - Returns sharedMode, memberCount (incl. primary), ownPcdStatus, ownEntryCount,
    alreadyInSharedPcd, currentHostPcdName, and currentHostSharedMode.
- New POST /v1/pcd/merge-own:
  - Merges a secondary member's dormant own PCD entries into their active shared PCD,
    tagging contributed_by_player_id strictly if host shared_mode='contributive'.
- Updated POST /v1/pcd/join:
  - Supports joinMode 'dormant' | 'merge'.
  - Cleanly leaves any prior different shared PCD first via restoreDepartingMemberPcd,
    returning leftPreviousHost and returnedFromPrevious.
- Updated GET /v1/pendashboard/summary:
  - Adds ownPcd.entryCount.
- Updated POST /v1/chests/:playerId/merge:
  - Tags contributed_by_player_id strictly when effective.isSharedMember &&
    effective.sharedMode === 'contributive'.
