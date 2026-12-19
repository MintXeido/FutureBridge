# FutureBridge Add-on 1.121826.34

Development build introducing Player Cloud Data (PCD) as a persistent, mergeable chest rather than immutable restore snapshots.

## Commands
- `/futurebridge:version` — show installed add-on and manifest versions.
- `/futurebridge:help` — show command guidance.
- `/futurebridge:store` — merge current inventory and equipment item stacks into the player's cloud chest. Existing cloud entries are preserved.
- `/futurebridge:restore` — restore available entries from the player's cloud chest.

## Cloud chest semantics
- Each player has one logical chest at `/v1/chests/{playerId}`.
- Store operations merge item records into existing chest contents; they do not replace the chest.
- Each entry is claimed before delivery to reduce concurrent restoration by multiple servers.
- A successfully placed or dropped item is acknowledged to the API and removed from the cloud chest.
- Unsupported items, occupied/unavailable equipment, or delivery failures remain in the chest for retry.
- For inventory entries, FutureBridge tries the original slot, then another free inventory slot, then drops the item at the player's current location if inventory is full.
- For equipment entries, FutureBridge tries the requested equipment slot, then a free inventory slot, then a world drop.
- Book content, nested container contents, and arbitrary add-on-specific data are not serialized. Such entries remain in the chest and are reported in-game.
- Detailed entry IDs and diagnostics are written to server logs; player chat receives status and item failure messages.

## Important limitations
- A store command adds the currently held inventory/equipment records to the cloud chest but does not clear the local player's inventory. Repeating `/futurebridge:store` creates another merge of those records. Use deliberately during development.
- Minecraft world mutation and an HTTP API update cannot form one atomic transaction. If an item is delivered but the API fails before confirming its removal, the add-on keeps the entry claim temporarily and logs a critical warning. Check logs before retrying after such an error.
- Claims reduce simultaneous cross-server delivery, but cannot eliminate every crash-window duplicate without a durable transaction/receipt mechanism shared by the Minecraft server and API.
- The add-on has syntax checks only; run in-game tests before relying on it for valuable items.

## API requirements
Replace the API's `server.js` with the companion updated `server.js` supplied with this build. The API preserves legacy `/v1/snapshots` routes and adds `/v1/chests` routes. The existing JSON data file is migrated in memory from the previous flat snapshot map and saved in the new `{ snapshots, chests }` structure on the next write. Back up `/data/snapshots.json` before upgrading.
