# FutureBridge Add-on `1.121926.34` (manifest `1.0.26`)

Requires companion Resource Pack `FutureBridge-RP-1.121926.31` (UUID `f8a7c1d2-4e9b-4a3f-9d12-8b7c6e5f4a01`).

## Changes in `1.121926.34`
- **Portal Item Frame detection & diagnostics:**
  - Added `readItemFromFrameObject` checking `BlockComponentTypes.ItemFrame`, `"minecraft:item_frame"`, `"item_frame"`, `"minecraft:inventory"`, and `"inventory"`, trying `getFramedItem()`, `getItem()`, `.framedItem`, and `container.getItem(0)`.
  - Expanded `findTopItemFrame` to scan all faces around `(cx, topY, cz)` and `(cx, topY - 1, cz)` plus nearby frame entities (`maxDistance: 3.0`), and log exact block types, component names, and states if no framed item is found.
- **My API Login form usability & diagnostics:**
  - Pre-filled `defaultValue` of the `API Username or API Key` login field with the registered username so placeholder text is never mistaken for an entered value.
  - Split empty-field messages (`API username or API key is required.` vs `API password is required.`) and logged non-secret form value shapes (`len` + type/length only).
