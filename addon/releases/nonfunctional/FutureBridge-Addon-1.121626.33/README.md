# FutureBridge Addon 1.121626.32

Preview release 2, created December 16, 2026. This is the POST/GET verification build with a manual, guarded restoration test.

- Preserves the behavior-pack UUID and script UUID.
- On initial player spawn, POSTs a snapshot and GETs it back for basic entry-count verification.
- Manual command: `!fb restore <snapshot-id>`. Restoration is blocked unless inventory and all five equipment slots are empty, and snapshot playerId must match the current player name.
- Restoration does not consume or claim a snapshot; repeated use can duplicate items. Test only with a backed-up world and nonvaluable items.
- Stores item type ID, quantity, slot, and optional custom name only. Enchantments, durability, lore, and custom item data are not preserved.
- The API is unauthenticated and must remain private during development.


## Version diagnostics (1.121626.33)
- On joining, the add-on announces its package version.
- Run `!fb version` to confirm the loaded version, or `!fb help` for commands.
- A restore command now immediately acknowledges receipt before checking inventory and fetching the snapshot. If no acknowledgement appears, verify that this pack is enabled and check the Bedrock server logs for script errors.
- Restore still requires an entirely empty inventory and all equipment slots to be empty.
