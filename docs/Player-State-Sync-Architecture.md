# FutureBridge — Player-State Synchronization & `/pendashboard` Architecture

**Baseline versions:** API `0.6.9` · Add-on `1.121826.316` (manifest `1.0.22`) · Bedrock Dedicated Server `1.26.71.1` · `@minecraft/server 2.11.0`.

> **Identity note:** FutureBridge never uses Minecraft XUID. Persistent identities are opaque UUIDs (`player_id`). Raw Minecraft usernames are never stored in MariaDB; lookups use keyed HMAC-SHA-256 digests (`FB_USERNAME_HASH_KEY`). Per project-owner direction in `0.6.8`, active prototype PPI resolves to one unified `player_id` across enrolled servers (`server_id = NULL` in `player_identities`), while account recovery and PCD sharing rely on proof-of-control (salted `scrypt` 4-digit PIN + salted SHA-256 recovery code).

---

## A & B. Player-State Field Registry & Capability Matrix

Status legend:
- **Implemented:** Active in API `0.6.9` + Add-on `1.121826.316` (runtime-verified items marked `✓`; newly wired extended fields marked `wired` pending in-game Bedrock test).
- **Partial / Guarded:** Probed defensively or captured as metadata only.
- **Unsupported:** Not directly exposed by stable `@minecraft/server 2.11.0`; alternative documented in Section G.

| Category | Field | Readable? | Writable? | Custom Tracking | BP Integration | Scope | Compat Risks | Sync Strategy & Status |
|---|---|---|---|---|---|---|---|---|
| **Identity** | `playerId` (UUID) | API | API | No | No | Global | None | Primary FK across all tables (`✓`) |
| **Identity** | `fbUsername` | API | API | No | No | Global | Uniqueness collision | Optional custom handle distinct from MC name (`0.6.9`) |
| **Identity** | `usernameHash` (HMAC-SHA-256) | API | API | No | No | Global (prototype) | Key rotation; mutable MC names | Keyed lookup only; never proof of ownership (`✓`) |
| **Inventory** | Main slots `0..35` (`typeId`, `amount`, `slot`) | Yes | Yes | No | No | Global | Missing modded items | Preserve exact slot; fallback to free slot; drop if full (`✓`) |
| **Inventory** | Hotbar `0..8` & empty-slot layout | Yes | Yes | No | No | Global | Occupied slot collision | Two-pass restore (original slots before fallbacks) (`wired`) |
| **Inventory** | `selectedSlotIndex` | Yes | Yes | No | No | Global | Out-of-range clamp | Clamp `0..8` (`wired`) |
| **Equipment** | `Head`, `Chest`, `Legs`, `Feet`, `Offhand` | Yes | Yes | No | No | Global | Armor slot already occupied | Restore to matching `EquipmentSlot` first, else inventory/drop (`✓`) |
| **Item State** | `nameTag`, `lore`, `durability`, `enchantments` | Yes | Yes | No | No | Global | Missing enchantment type | Defer entry in cloud if enchantment/component unsupported (`✓`) |
| **Item State** | `keepOnDeath`, `lockMode` | Yes | Yes | No | No | Global | Policy conflicts | Guarded read/write (`wired`) |
| **Item State** | Book & Quill (`writable_book`) pages | Yes (`minecraft:book`) | Yes | No | No | Global | 50 pages / 256 char limit | `getRawPageContent`/`getPageContent` + `setContents` (`✓` stored) |
| **Item State** | Signed Written Book (`written_book`) | Yes (`minecraft:book`) | Yes (`signBook`) | No | No | Global | Reconstruct from `writable_book` | Store pages/title/author/signed; reconstruct & sign (`✓` stored) |
| **Item State** | Bundles (`minecraft:bundle`, `*_bundle`) | Yes (`minecraft:inventory`) | Yes | No | No | Global | Nesting depth / weight limit | Recursive serialization up to depth `8` (`✓` stored) |
| **Item State** | Shulker boxes | Yes (`minecraft:inventory` / `container`) | Yes | No | No | Global | Nested missing items | Same recursive container handler as bundles (`wired`) |
| **Item State** | Potion contents / arbitrary add-on item data | Partial | Partial | Yes | Yes | Global | Divergent packs | Raw NBT is not exposed; requires pack adapter/mapping (unsupported) |
| **Vitals** | Health (`currentValue`, `effectiveMax`) | Yes (`minecraft:health`) | `currentValue` yes | No | No | Global | Different max health | Clamp restored `currentValue` to `[1, effectiveMax]` (`wired`) |
| **Vitals** | Max health modifications | Partial | No (via attr/effect) | Yes | Yes | Global | Effect/gear-driven max HP | Track modifiers via effects/equipment; never hardcode raw max |
| **Vitals** | Hunger (`minecraft:player.hunger`) | Yes | Yes | No | No | Global | Component presence | Clamp to `[0, effectiveMax]` (`wired`) |
| **Vitals** | Saturation (`minecraft:player.saturation`) | Yes | Yes | No | No | Global | Component presence | Clamp to `[0, effectiveMax]` (`wired`) |
| **Vitals** | Exhaustion (`minecraft:player.exhaustion`) | Yes (if exposed) | Limited | No | No | Global | Minor gameplay drift | Captured in snapshot (`wired`) |
| **Vitals** | Absorption health | Partial | Via effect | Yes | No | Global | Effect-backed | Restored via `absorption` active effect with `expiresAtMs` |
| **Vitals** | Air supply / drowning | Partial (`minecraft:breathable`) | Limited | No | No | Global | Dimension hazards | Captured as metadata (`wired`) |
| **Vitals** | Fire ticks (`minecraft:onfire`) | Partial | Limited | No | No | Global | Instant death risk | Captured as metadata (`wired`) |
| **Vitals** | Freeze progress | No (not stable) | No | Yes | No | Global | — | Unsupported; see Section G |
| **Progression** | Experience (`level`, `xpEarnedAtCurrentLevel`) | Yes | Yes (`resetLevel` + add) | No | No | Global | Level/curve mismatch | Reset + add levels + add XP (`wired`) |
| **Progression** | Active effects (`typeId`, `amplifier`, `expiresAtMs`) | Yes (`getEffects`) | Yes (`addEffect`) | No | No | Global | Missing custom effect | Store authoritative `expiresAtMs`; apply remaining ticks (`wired`) |
| **Progression** | Player tags (`getTags` / `addTag`) | Yes | Yes | No | No | Global | Server-local quest tags | Additive merge; consider namespace prefixes (`fb:` vs local) (`wired`) |
| **Ender Chest** | Vanilla Ender Chest contents | **No** | **No** | Yes | Optional | Global | API gap | Defensively probed (`enderChestSupported`); see Section G |
| **Location** | `position`, `dimensionId`, `rotation` | Yes | Yes (`teleport`) | No | No | **Server-specific** | Suffocation / void risk | Stored in `player_server_state`; **never** blindly copied across worlds |
| **Location** | Personal `spawnPoint` (bed/anchor) | Yes | Yes | No | No | **Server-specific** | Different terrain | Stored in `player_server_state` only |
| **Location** | `gameMode`, `isRiding` / mount | Yes (`getGameMode`, `riding`) | Partial | Yes | No | **Server-specific** | Entity IDs invalid across worlds | Metadata only; do not teleport mounts across servers |
| **Recipes** | Unlocked vanilla / custom recipes | **No** | **No** | Yes | Yes | Server/Global | Pack mismatch | Unsupported directly; requires custom tracker + BP integration |
| **Pets** | Tamed animal ownership / stats / inventory | Partial (when loaded) | Partial | Yes | Yes | Server-specific | Duplicate cloning risk | Metadata registry only; never blindly clone entities |
| **Death / Recovery** | Death state / location / gravestone ID | Partial (`entityDie`) | Event-driven | Yes | Yes | Server-specific | Duplicating pre-death drops | Event hook required before restoring pre-death snapshots |
| **Timers** | Cooldowns, ranks, buffs, passes | API | API | Yes | No | Global / Server | Clock skew / reset bugs | Always store authoritative Unix epoch expiration (`expiresAtMs`) |

---

## C. Versioned Snapshot Schema & Database Design (`0.6.9`)

- **Core identity & consent:** `player_profiles` (`player_id`, `fb_username`, `status`), `player_identities` (`provider='minecraft-name-hmac'`, `subject=<64-hex>`, `player_id`, `server_id=NULL`), `onboarding_sessions`, `consent_documents`, `player_consents`.
- **Dedicated PCD & sharing:** `player_pcds` (`pcd_id`, `player_id`, `pcd_name`, `pcd_name_key`, `pin_hash` salted `scrypt`, `recovery_code_hash` salted SHA-256, `is_configured`, `sharing_enabled`, `status` `active|dormant|unowned_pending_delete|deleted`, `unowned_delete_at_ms`, monotonic `revision`), `pcd_memberships` (`pcd_id`, `player_id`, `status` `active|blocked`), `pcd_chest_entries` (grouped under `pcd_id` with claim lease columns).
- **Presence & privacy:** `player_presence` (`current_server_id`, `state` `active|inactive`, stale >90s), `player_deletion_requests` (24h cancelable grace; 48h grace for unowned shared PCDs), `data_export_tokens` (SHA-256 hash, 12h TTL), `auth_rate_limits` (5 attempts / 5m lockout), `security_audit_log` (opaque IDs only).
- **Snapshots:**
  - `player_state_snapshots` (`schema_version = 3`, `operation_id` idempotency key, `is_latest`, `state_json` for global vitals/XP/effects/tags/selected slot).
  - `player_server_state` (`(player_id, server_id)` PK, `state_json` for world-local coordinates/dimension/rotation/spawn/gameMode/riding).

---

## D. Transfer Protocol (Capture → Verify → Clear → Restore)

1. **Auth & gate:** Verify server SPI enrollment + current mandatory consent + cooldown/concurrency lease (`POST /v1/pcd/command/start`, 10s cooldown, 120s active lease).
2. **Capture:** Read inventory, equipment, books, bundles/shulkers, `lockMode`/`keepOnDeath`, global state (`schemaVersion: 3`), and server-specific metadata.
3. **Persist idempotently:** `POST /v1/chests/:playerId/merge` (`operationId` prevents duplicate merges on retry) routes to the player's **effective PCD** (host PCD if joined, else own PCD). Save `POST /v1/state/save`.
4. **Read-back verify:** `GET /v1/chests/:playerId` confirms every `addedId` exists before touching local items.
5. **Clear local items:** Clear **only** the verified stored inventory/equipment slots locally to prevent duplication. Any merge or verification failure leaves local items untouched.
6. **Release lock:** `POST /v1/pcd/command/finish`.
7. **Restore on target server:**
   - Check presence & consent, acquire command lease.
   - Fetch effective PCD entries; **two-pass sort** (equipment & empty original slots first, then occupied-slot fallbacks, then drop at player location if full).
   - Per item: `claim` (lease token) → construct/apply components → `deliver` → `complete` (delete entry + bump `revision`). If delivery fails before placing item, `release` claim (item stays safe in cloud). If `complete` fails after delivery, keep claim lease (avoid duplicate re-delivery!).
   - Restore global extended state (remaining effect TTL computed from `expiresAtMs - Date.now()`). Never teleport using another server's coordinates.
8. **Crash recovery:** Expired claim leases (120s) automatically make uncompleted items reclaimable; idempotent `operationId` prevents double-inserts on retry.

---

## E. Phased Implementation Plan

- **Phase 1 (Done — `0.6.9` / `1.121826.316`):** No-XUID identity, HMAC lookups, unified PPI, dedicated `player_pcds`, presence tracking, consent gating, duplicate-form guards, books/bundles/equipment, clear-on-verified-store, two-pass restore, extended global/server state snapshots, PCD Quick Setup, `/pendashboard` (PPI, 12h export, 24h/48h deletion, custom FB username, PCD management/sharing/blocking, Join PCD, Recovery).
- **Phase 2 (Next):** In-game Bedrock verification of `1.121826.316` (clear-on-store, two-pass restore, extended vitals/effects/XP/tags, `/pendashboard` flows, Shulker boxes, shared PCD join/kick/disable). Add `/stendashboard` operator UI (separate auth, never bypasses player consent).
- **Phase 3:** Custom **Virtual Ender Chest** (API-backed GUI/block replacing vanilla Ender Chest sync), recipe-unlock tracking, pack-compatibility item mapping table (quarantine unknown modded items cleanly in PCD without deleting), death-event anti-duplication guard.
- **Phase 4:** Hosted deployment (HTTPS, secret manager, Exaroton orchestration, backups, HMAC key-version rotation).

---

## G. Unsupported / Partially Supported Fields & Alternatives

| Field | Limitation in `@minecraft/server 2.11.0` | Recommended Alternative |
|---|---|---|
| **Vanilla Ender Chest** | No direct `Container` component exposed on `Player` in stable Script API | Build a FutureBridge **Virtual Ender Chest** backed by a dedicated API table/container |
| **Arbitrary Mod / Add-on Item NBT** | Script API does not expose raw item NBT or opaque C++ data | Expose opt-in `customData` adapters per supported pack, or quarantine unmapped items in PCD |
| **Potion Effect Contents (item metadata)** | `minecraft:potion` properties vary/are incomplete in stable Script API | Maintain an allowlist / `typeId` + aux mapping when exposed; defer cleanly if unreadable |
| **Freeze Progress** | Not exposed on stable `Player` | Track custom temperature/freeze state if needed by gameplay |
| **Unlocked Recipes / Recipe Book** | No Script API getter/setter | Track custom progression unlocks in a server/global API table |
| **Cross-world Entities / Pets** | Entities are world-local; cloning risks duplication | Record ownership & metadata registry; let destination server spawn on explicit claim |
| **Direct Cross-World Teleport** | Coordinates differ across CocoaSMP and Gildma | Keep `player_server_state` strictly per server; route arrivals to safe arrival points |
| **Direct `/v1/privacy/export/:token` HTTPS** | Local dev uses HTTP `localhost:3000` | Terminate TLS in reverse proxy before public/Exaroton deployment |
