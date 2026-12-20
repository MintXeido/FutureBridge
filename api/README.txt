FutureBridge API 0.8.8

Key changes in 0.8.8
--------------------
- My PCD owner confirmation uses FutureBridge username:
  - verifyPcdOwnerCredentials checks fb_ppi.fb_username (case-insensitive) via
    confirmHostFbUsername (with fallback reading confirmHostUsername) instead of MC username.
  - Returns 400 fb_username_required if the owner has not set a FutureBridge username yet.
- Force Auto IF-Sync global setting (default ON):
  - New fb_settings table seeded with force_auto_if_sync=true.
  - New POST /v1/api-admin/settings/force-auto-if-sync ({ enabled: boolean }).
  - Included in GET /v1/api-admin/summary (settings.forceAutoIfSync),
    GET /v1/spi/servers/:serverId (forceAutoIfSync), GET /v1/stendashboard/summary
    (features.forceAutoIfSync), and GET /v1/pendashboard/summary (forceAutoIfSync &
    effectiveAutoIfSync).
  - When enabled: POST /v1/ppi/auto-if-sync rejects enabled:false (409), and manual
    /merge and /claim requests without isOperator:true are rejected (403 manual_sync_disabled).
    Auto syncOrigin='fsync' and 'isync' remain allowed.
- Migration key: force-auto-if-sync-and-pcd-fb-confirm-v1.
