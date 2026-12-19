# FutureBridge Add-on 1.121726.34

Development-only local snapshot round-trip and guarded manual restoration test.

## Commands
- `/futurebridge:version` — show the installed add-on and manifest versions.
- `/futurebridge:help` — list development commands.
- `/futurebridge:restore <snapshotId>` — operator-only manual restore test. Requires empty inventory and equipment slots.

## Diagnostic output
- Player chat is limited to the version announcement on join, with advice to use `/futurebridge:help`.
- Snapshot IDs, including restoration IDs, and detailed snapshot/restore diagnostics are written to the server scripting log rather than player chat.
- The restore command returns only a generic acceptance message; inspect server logs for detailed results.

## Safety and limitations
- Back up the test world before restoration.
- Snapshots are not consumed or claimed; repeated restoration can duplicate items.
- Current snapshot serialization does not preserve enchantments, durability, lore, nested container contents, or arbitrary custom item data.
- API endpoint is configured for the private Docker Compose network at `http://futurebridge-api:3000`.
