# FutureBridge Addon 1.121626.31

Preview release 1, created December 16, 2026. This is the POST/GET verification build.

- Preserves the behavior-pack UUID and script UUID.
- On initial player spawn, captures inventory/equipment metadata, POSTs a snapshot to the FutureBridge API, then GETs it back for basic inventory-entry-count verification.
- Read-only: it does not modify, clear, or restore items.
- Stores item type ID, quantity, slot, and optional custom name only. Enchantments, durability, lore, and custom item data are not preserved.

Update the existing pack files rather than installing a second copy. Back up the world and pack before testing. The API is unauthenticated and must remain private during development.
