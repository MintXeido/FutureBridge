FutureBridge API 0.9.1

Key changes in 0.9.1 (Hetzner VPS Lightweight Optimizations)
----------------------------------------------------------
- Ephemeral in-memory cross-chat ring buffer (100 msgs, 2-min TTL, auto-evicts old messages like
  Minecraft chat); dropped fb_cross_chat table (zero SQL on chat send/poll!).
- Combined POST /v1/spi/servers/:serverId/heartbeat returning forceAutoIfSync, sharedPcdEnabled,
  panicMode, lockdownMode, lastChatId, and portalVersion (halves heartbeat HTTP calls).
- New POST /v1/presence/batch updating all online players on a server in 1 request.
- Sparse background intervals: removed 15s refreshOfflineServers loop (runs on demand),
  runTempDataCleanup every 30 min, runDeletionSweeper every 15 min.
- DB_POOL_LIMIT env override (default 6 in compose) + MariaDB low-RAM flags + Docker log rotation.
- Migration key: lightweight-hetzner-vps-v1.
