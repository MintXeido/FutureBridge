# FutureBridge Add-on 1.121826.314

Preview build (manifest version `1.0.20`). Pack UUIDs are preserved (`7d839e7c-7c37-47b0-9ed0-1fce6e9d07c2`).

## Compatibility
- Requires **FutureBridge API 0.6.7** with dedicated `FB_USERNAME_HASH_KEY` and SPI enrollment endpoints.
- Bedrock Script API dependencies: `@minecraft/server 2.11.0`, `@minecraft/server-net 1.0.0-beta`, `@minecraft/server-ui 2.0.0`.

## Changes in 1.121826.314 (vs 1.121826.313)
- **Visitor Mode gate fix:** `visitorModeApplies()` now requires `enrollmentCheckAttempted && !enrollmentAuthRejected`. Unconfigured worlds, worlds still waiting on their initial SPI check, and servers with rejected/stale credentials (`401`/`403`/`404`) do not impose visitor mode or show `In Visitor Mode` (protected FutureBridge services still fail closed via `isEnrolled()`).
- **Book & Quill / Written Book support:** Serializes and restores pages, title, author, and signed state using `minecraft:book` (`ItemBookComponent`), including `setContents` / `setPageContent` and `signBook(title, author)` for signed books. Logs clear diagnostic warnings if `minecraft:book` is unavailable at runtime.
- **Bundle & storage-item support:** Serializes and restores nested contents recursively (up to depth 8) using `minecraft:inventory` (`ItemInventoryComponent`) with fallback to `minecraft:container`.
- **Equipped armor fixes & diagnostics:** Switches to `EntityComponentTypes.Equippable` and `EquipmentSlot` enum values (`Head`, `Chest`, `Legs`, `Feet`, `Offhand`) for both store and restore, and logs redacted per-slot collection diagnostics on every `/futurebridge:store`.
- Logs startup config status (`serverId=...` or `unconfigured`) without printing tokens.
