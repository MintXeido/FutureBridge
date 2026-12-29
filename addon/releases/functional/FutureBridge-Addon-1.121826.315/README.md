# FutureBridge Add-on 1.121826.315

Preview build (manifest version `1.0.21`). Pack UUIDs are preserved (`7d839e7c-7c37-47b0-9ed0-1fce6e9d07c2`).

## Compatibility
- Requires **FutureBridge API 0.6.8** (unified PPI, dedicated `player_pcds`, and `player_presence` endpoints).
- Bedrock Script API dependencies: `@minecraft/server 2.11.0`, `@minecraft/server-net 1.0.0-beta`, `@minecraft/server-ui 2.0.0`.

## Changes in 1.121826.315 (vs 1.121826.314)
- **Active/inactive presence reporting:** Calls `POST /v1/presence/heartbeat` with `state: "active"` after consent verification/acceptance and every 30 seconds while online, and `state: "inactive"` on `playerLeave`.
- **Unified cross-server identity & dedicated PCD:** Works seamlessly with API `0.6.8` where a player keeps one PPI `playerId` and one dedicated `pcdId` across enrolled servers (allowing `/futurebridge:store` on `Server A` and `/futurebridge:restore` on `Server B`).
- Logs `pcdId` alongside opaque `playerId` on verified chest merges (no raw usernames).
- Retains all `1.121826.314` fixes (visitor-mode auth gate, `minecraft:book` page/signing serialization, `minecraft:inventory` recursive bundle serialization, `EquipmentSlot` armor handling).
