FutureBridge API 0.9.0

Key changes in 0.9.0
--------------------
- Opt-in PPI & PCD list + search endpoints for Web Dashboard:
  - GET /v1/api-admin/ppi/list?q=... (allow_op_management=1 ONLY)
  - GET /v1/api-admin/pcd/list?q=... (p.allow_op_management=1 ONLY)
- SPI Revoke, Allowlist/Blocklist (mutually exclusive), Metadata & Manual Approval:
  - POST /v1/api-admin/spi/action { action: 'revoke' | 'set_meta' | 'wake' | 'sleep' | 'set_endpoint' }
  - POST /v1/api-admin/settings/allowlist ({ enabled: boolean })
  - POST /v1/api-admin/spi/lists ({ action: 'allow_add'|'allow_remove'|'block_add'|'block_remove', serverId })
    (blocking removes from allowlist and auto-revokes active access even when allowlist is disabled)
  - fb_sten_servers adds server_provider, mc_version, approval_token_hash, status 'pending_approval'
  - POST /v1/api-admin/spi/create returns one-time approvalCode
  - GET /v1/spi/servers/:serverId/pending-approval & POST /v1/spi/approve
- Panic & Lockdown Modes:
  - fb_settings.panic_mode & lockdown_mode; /v1/api-admin/settings/panic & /lockdown
  - Terminal CLI: api/api/src/panic-cli.js [status | panic on|off | lockdown on|off]
  - Exposed on /health, /v1/spi/servers/:serverId, heartbeat, and /v1/api-admin/summary
- Web Dashboard (`futurebridge-web`) moved to optional Docker Compose profile `web`.
- Docs: docs/SERVER_PROVIDERS.md & docs/PANIC_AND_LOCKDOWN_POLICIES.md.
- Migration key: spi-lists-approval-panic-lockdown-v1.
