# FutureBridge Add-on 1.121826.32

Development-only local snapshot round-trip and guarded manual restoration test.

## Commands
- `/futurebridge:version` — show the installed add-on and manifest versions.
- `/futurebridge:help` — list development commands.
- `/futurebridge:store` — operator-only capture and verification of the current player's inventory and equipment snapshot. The snapshot ID is written to server logs.
- `/futurebridge:restore <snapshotId>` — operator-only manual restore test. Requires empty inventory and equipment slots.

## Item-state support in this build
- Basic item type, amount, inventory/equipment slot.
- Custom item names.
- Durability damage for items exposing the durability component.
- Lore where supported by the ItemStack API.
- Enchantment serialization/restoration is implemented through `EnchantmentTypes` and the `Enchantment` interface shape; this path is **not yet confirmed by an in-game runtime test**.
- Written/writable books are flagged because page content is not serialized; restoration is blocked for these records to avoid silent content loss.
- Unsupported or unreadable state is not assumed to have been preserved.

## Known limitations
- Nested contents of bundles, shulker boxes, and add-on backpacks are not serialized yet.
- Arbitrary add-on-specific data, dynamic properties, and every possible item component are not guaranteed to be preserved.
- Snapshot restoration is still a manual development test. Snapshots are not consumed or claimed; repeated restoration can duplicate items.
- API endpoint is configured for the private Docker Compose network at `http://futurebridge-api:3000`.

## Diagnostics
Detailed snapshot IDs and operation results are written to server logs. Player chat gives short status messages and command guidance.
