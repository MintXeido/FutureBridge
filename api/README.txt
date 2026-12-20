FutureBridge API 0.8.7

Key changes in 0.8.7
--------------------
- Simplified shared PCDs to Pool-only (Contributive mode set aside):
  - Migration pool-only-shared-pcd-v1:
    - Drops fb_pcds.shared_mode.
    - Drops fb_pcd_chest.contributed_by_player_id (removes redundant column;
      shared pool entries have no per-player ownership tracking).
    - Converts any legacy fb_pcd_members.join_mode='contributor' rows to 'merge'
      and narrows join_mode ENUM to ('dormant','merge').
  - Removed sharedMode / contributedByPlayerId / returnedEntries / returnedFromPrevious
    from PCD summary, sharing, preview, join, merge-own, leave, chest, and admin inspect payloads.
  - Auto F-Sync (syncOrigin='fsync') replaces prior unconsumed fsync entries on the Pool PCD.
  - Preserves join preview (/v1/pcd/join/preview), dormant own-PCD merge (/v1/pcd/merge-own),
    and automatic departure from any prior shared PCD when joining a new one.
