FutureBridge API 0.8.9

Key changes in 0.8.9
--------------------
- Shared PCD global toggle:
  - fb_settings.shared_pcd_enabled (default true).
  - POST /v1/api-admin/settings/shared-pcd ({ enabled: boolean }): disabling kicks all
    active secondary members and resets all shared PCDs to default private state.
  - Exposed in /v1/api-admin/summary, /v1/spi/servers/:serverId, /v1/stendashboard/summary,
    and /v1/pendashboard/summary.
- Manage PCD PIN reset:
  - POST /v1/api-admin/pcd/action { action: 'reset_pin' } clears pin_hash immediately.
- Web Dashboard API account management:
  - POST /v1/api-admin/account/update changes username, password, or rotates API key
    (requires currentPassword, invalidates old sessions, returns fresh session token).
  - Proxies /login, /register, /logout, /dashboard, and /assets/* to FB_WEB_DASHBOARD_URL
    (http://futurebridge-web:80).
- Exaroton-style server auto-wake:
  - fb_sten_servers.status adds 'starting' and 'stopping'.
  - POST /v1/portals/wake and POST /v1/api-admin/spi/action (wake|sleep|set_endpoint)
    with optional FB_SERVER_WAKE_WEBHOOK_URL / FB_SERVER_WAKE_WEBHOOK_TOKEN.
- Mandatory Consent updated to 2026-12-20-beta-1 embedding Privacy Policy & Terms of Service
  (full documents at PRIVACY_POLICY.md and TERMS_OF_SERVICE.md in repo root).
- Migration key: beta-policy-shared-toggle-wake-v1.
