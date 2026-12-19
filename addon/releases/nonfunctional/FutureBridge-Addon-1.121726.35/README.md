# FutureBridge Add-on 1.121726.35

Development-only local snapshot round-trip and guarded manual restoration test.

## Commands
- `/futurebridge:version` — show the installed add-on and manifest versions.
- `/futurebridge:help` — list development commands.
- `/futurebridge:restore <snapshotId>` — operator-only manual restore test. Requires empty inventory and equipment slots.

## Item-state support in this build
- Basic item type, amount, inventory/equipment slot.
- Custom item names.
- Durability damage for items exposing the durability component.
- Lore where supported by the ItemStack API.
- Enchantments where the item exposes the enchantable component and the enchantment type is available.
- Unsupported or unreadable state is not assumed to have been preserved.

## Known limitations
- Nested contents of bundles, shulker boxes, and add-on backpacks are not serialized yet.
- Arbitrary add-on-specific data, dynamic properties, and every possible item component are not guaranteed to be preserved.
- Snapshot restoration is still a manual development test. Snapshots are not consumed or claimed; repeated restoration can duplicate items.
- API endpoint is configured for the private Docker Compose network at `http://futurebridge-api:3000`.

## Diagnostics
Player chat is limited to the version announcement and help guidance. Snapshot IDs and detailed results are written to server logs.
