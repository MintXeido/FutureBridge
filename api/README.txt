FutureBridge API 0.8.5

Key changes in 0.8.5
--------------------
- Shared PCD roles & types:
  - fb_pcds.shared_mode ENUM('pool','contributive') NOT NULL DEFAULT 'pool'.
  - GET /v1/pendashboard/summary returns activePcdRole, ownPcd.memberCount (includes primary),
    ownPcd.pinRequired, ownPcd.sharedMode, sharedMembership (role, sharedMode, memberCount incl. primary),
    and crossMessaging.
  - POST /v1/pcd/leave rejects primary owners with 400 primary_cannot_leave.
  - POST /v1/pcd/recovery/regenerate requires primary owner + confirmHostFbUsername only (no PIN).
  - POST /v1/pcd/recover clears pin_hash=NULL and returns requiresNewPin:true.
  - New POST /v1/pcd/pin/reset-after-recover sets a new 4-digit PIN when pin_hash IS NULL.
  - Admin /v1/api-admin/pcd/inspect uses LEFT JOIN + explicit errors (host_fb_username_unset,
    host_username_mismatch, operator_management_disabled).
- Cross-Server Messaging (only across active portal-connected servers):
  - fb_ppi.cross_messaging TINYINT(1) NOT NULL DEFAULT 1; POST /v1/ppi/cross-messaging.
  - fb_cross_chat ephemeral table (auto-purged after 2 minutes).
  - POST /v1/chat/send & GET /v1/chat/poll?serverId=...&afterId=...
- Migration key: pcd-shared-mode-and-cross-chat-v1.
