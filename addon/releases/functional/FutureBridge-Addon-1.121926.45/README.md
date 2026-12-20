# FutureBridge Add-on `1.121926.45` (manifest `1.0.37`)

Requires companion Resource Pack `FutureBridge-RP-1.121926.33` (`manifest 1.0.2`, UUID `f8a7c1d2-4e9b-4a3f-9d12-8b7c6e5f4a01`).

## Changes in `1.121926.45` (Hetzner VPS Lightweight Optimizations)
- **Single Combined Heartbeat:** Merged `GET /v1/spi/servers/:id` + `POST .../heartbeat` into one `POST .../heartbeat` returning policies, panic/lockdown flags, `lastChatId`, and `portalVersion`.
- **Batched Presence:** One `POST /v1/presence/batch` per server every 30s (removed per-player summary polling).
- **Zero-Idle Adaptive Cross-Chat Poll:** Outbound chat stays event-based; inbound poll skips completely when 0 players are online and adapts `2s` → `5s` → `10s` during quiet periods.
- **Version-Gated Portal Sync:** Skips when 0 players are online; refreshes immediately when heartbeat `portalVersion` changes (60s safety tick).
