# FutureBridge Add-on 1.121726.32

Development-only local snapshot round-trip and guarded manual restoration test.

## Commands
- `/futurebridge:version` — show the add-on and manifest versions.
- `/futurebridge:help` — list commands.
- `/futurebridge:restore <snapshotId>` — operator-only manual restore test. Requires an empty inventory and equipment slots.

These are stable Script API custom commands. This build does not rely on `world.beforeEvents.chatSend`, which is not guaranteed by the stable `@minecraft/server` 2.11.0 dependency.

## Important safety notes
- Back up the test world before restoring.
- The snapshot is not consumed or claimed; repeating restoration can duplicate items.
- Snapshot serialization is incomplete and does not preserve enchantments, durability, lore, or arbitrary custom item data.
- API endpoint is configured for the private Docker Compose network at `http://futurebridge-api:3000`.
