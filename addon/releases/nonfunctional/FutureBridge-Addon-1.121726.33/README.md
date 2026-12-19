# FutureBridge Add-on 1.121726.33

Development-only local snapshot round-trip and guarded manual restoration test.

## Commands
- `/futurebridge:version` — show the installed add-on and manifest versions.
- `/futurebridge:help` — list development commands.
- `/futurebridge:restore <snapshotId>` — operator-only manual restore test. Requires an empty inventory and equipment slots.

This build corrects the custom command permission enum import to `CommandPermissionLevel`, the name exported by `@minecraft/server` 2.11.0. It does not rely on `world.beforeEvents.chatSend`.

## Safety
- Back up the test world before restoration.
- Snapshots are not consumed or claimed; repeated restoration can duplicate items.
- Snapshot serialization does not preserve enchantments, durability, lore, or arbitrary custom item data.
- API endpoint is configured for the private Docker Compose network at `http://futurebridge-api:3000`.
