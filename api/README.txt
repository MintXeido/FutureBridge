FutureBridge API 0.9.2

Key changes in 0.9.2
--------------------
- Sync chat messages preference: fb_ppi.sync_messages TINYINT(1) DEFAULT 0; POST /v1/ppi/sync-messages.
- Server-wide cross-messaging toggle: fb_settings.cross_messaging_enabled DEFAULT true;
  POST /v1/api-admin/settings/cross-messaging.
- Default Allow Operator Management on new PCDs changed to 1 (existing explicit opt-outs preserved).
- Operator PCD management requests:
  - New fb_pcd_mgmt_requests table.
  - POST /v1/api-admin/pcd/request-management (allowed even when allow_op_management=0).
  - POST /v1/pcd/management-request/respond (owner approves/declines inside My Cloud).
- Enriched POST /v1/api-admin/pcd/inspect entries with typeId, amount, slot, and nameTag
  so the web dashboard displays Minecraft item/block icons and removes manual UUID typing.
- Migration key: beta-ux-policies-mgmt-req-v1.
