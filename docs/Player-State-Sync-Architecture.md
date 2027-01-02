# FutureBridge — Player-State Synchronization & `/pen` Architecture

**Baseline versions:** API `0.6.9` · Add-on `1.121826.316` (manifest `1.0.22`) · Bedrock Dedicated Server `1.26.71.1` · `@minecraft/server 2.11.0`.

> **Identity note:** Persistent identities are opaque UUIDs (`fb_ppi.player_id`), which remain the sole identifier for PCDs, chests, snapshots, and presence. Raw Minecraft XUIDs and raw Minecraft usernames are **never** stored in MariaDB, logs, caches, or exports. Lookups use domain-separated keyed HMAC-SHA-256 digests: `minecraft-xuid-hmac` (resolved server-side from the player's Xbox gamertag via `mc-api.io` when `FB_XUID_LOOKUP_ENABLED` / `FB_MC_API_KEY` is configured, keyed via `FB_XUID_HASH_KEY` or derived from `FB_USERNAME_HASH_KEY`, and linked 1:1 to `fb_ppi.player_id`) and `minecraft-name-hmac` (`FB_USERNAME_HASH_KEY`). Inbound API payloads strictly reject client-supplied `xuid` fields. Per project-owner direction in `0.6.8`, active PPI resolves to one unified `player_id` across enrolled servers (`server_id = NULL` in `fb_identities`), while account recovery and PCD sharing rely on proof-of-control (salted `scrypt` 4-digit PIN + salted `scrypt` recovery code).

---

## A & B. Player-State Field Registry & Capability Matrix

Status legend:
- **Implemented:** Active in API `0.6.9` + Add-on `1.121826.316` (runtime-verified items marked `✓`; newly wired extended fields marked `wired` pending in-game Bedrock test).
- **Partial / Guarded:** Probed defensively or captured as metadata only.
- **Unsupported:** Not directly exposed by stable `@minecraft/server 2.11.0`; alternative documented in Section G.

| Category | Field | Readable? | Writable? | Custom Tracking | BP Integration | Scope | Compat Risks | Sync Strategy & Status |
|---|---|---|---|---|---|---|---|---|
| **Identity** | `playerId` (`fb_ppi.player_id`, UUID) | API | API | No | No | Global | None | Sole opaque identifier / primary FK across PCDs, chests, snapshots, and presence (`✓`) |
| **Identity** | `fbUsername` | API | API | No | No | Global | Uniqueness collision | Optional custom handle distinct from MC name (`0.6.9`) |
| **Identity** | `usernameHash` (`minecraft-name-hmac`, HMAC-SHA-256) | API | API | No | No | Global | Key rotation; mutable MC names | Keyed lookup only; never proof of ownership (`✓`) |
| **Identity** | `xuidHash` (`minecraft-xuid-hmac`, HMAC-SHA-256) | API | API | No | No | Global (1:1 per `fb_ppi`) | Key rotation; optional `mc-api.io` availability | Server-side `mc-api.io` resolution + domain-separated keyed HMAC-SHA-256 linked 1:1 to `fb_ppi.player_id`; zero raw XUIDs stored; inbound client `xuid` rejected (`✓`) |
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
| **Pets** | Tamed animal ownership / stats / inventory | Partial (when loaded) | Partial | Yes | Yes | Server-specific (optional Mode A) | Duplicate cloning risk; horse speed/jump read-only | Registry (`fb_pcd_ownership`, `fb_entity_transfers`) + experimental **Mode A Entity Portal Sync** (default OFF; see [`ENTITY_PORTAL_SYNC.md`](ENTITY_PORTAL_SYNC.md)) |
| **Death / Recovery** | Death state / location / gravestone ID | Partial (`entityDie`) | Event-driven | Yes | Yes | Server-specific | Duplicating pre-death drops | Event hook required before restoring pre-death snapshots |
| **Timers** | Cooldowns, ranks, buffs, passes | API | API | Yes | No | Global / Server | Clock skew / reset bugs | Always store authoritative Unix epoch expiration (`expiresAtMs`) |

---

## C. Versioned Snapshot Schema & Database Design (`0.6.9`)

- **Core identity & consent:** `fb_ppi` (`player_id`, `fb_username`, `status`), `fb_identities` (`provider='minecraft-xuid-hmac'` linked 1:1 to `fb_ppi.player_id` via stored generated column `xuid_owner_player_id` and `UNIQUE KEY uq_identity_one_xuid_per_player`, and `provider='minecraft-name-hmac'`, `subject=<64-hex>`, `player_id`, `server_id=NULL`; zero raw XUIDs stored and inbound client `xuid` payloads rejected), `fb_onboarding` (`username_hash`, optional `xuid_hash CHAR(64)` with `idx_onboarding_xuid`), `fb_consent_docs` (`mandatory-core` `2027-01-02-beta-3`), `fb_consents`.
- **Dedicated PCD & sharing:** `player_pcds` (`pcd_id`, `player_id`, `pcd_name`, `pcd_name_key`, `pin_hash` salted `scrypt`, `recovery_code_hash` salted SHA-256, `is_configured`, `sharing_enabled`, `status` `active|dormant|unowned_pending_delete|deleted`, `unowned_delete_at_ms`, monotonic `revision`), `pcd_memberships` (`pcd_id`, `player_id`, `status` `active|blocked`), `pcd_chest_entries` (grouped under `pcd_id` with claim lease columns).
- **Custom PCD entries (experimental, default `OFF`):** `fb_pcd_custom_entries` (migration `custom-pcd-entries-v1`) stores namespaced, schema-versioned third-party add-on payloads strictly isolated from `fb_pcd_chest`, always scoped to the player's **personal** `own.pcdId`, with **zero cross-database FKs** to STEN. Multi-table transactions enforce an **acyclic InnoDB lock DAG** (`fb_pcd_ops → fb_pcd_chest → fb_pcds → fb_pcd_custom_entries`) with deadlock retry (`runWithDeadlockRetry`). `POST /v1/spi/servers/:serverId/heartbeat` emits a fresh 32-byte hex `entropySeed` for BDS QuickJS Tier-2 `syncToken` CSPRNG seeding. Full API, policy, and `fb_pcd:*` ScriptEvent IPC spec: [`CUSTOM_PCD_API.md`](CUSTOM_PCD_API.md).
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

- **Phase 1 (Done — `0.6.9` / `1.121826.316`):** Zero-raw-XUID opaque PPI identity, keyed HMAC lookups (`minecraft-name-hmac` + optional server-side `mc-api.io` `minecraft-xuid-hmac` linked 1:1 to `fb_ppi.player_id`), unified PPI, dedicated `player_pcds`, presence tracking, consent gating, duplicate-form guards, books/bundles/equipment, clear-on-verified-store, two-pass restore, extended global/server state snapshots, PCD Quick Setup, `/pen` (`/futurebridge:pen` — PPI, 12h export, 24h/48h deletion, custom FB username, PCD management/sharing/blocking, Join PCD, Recovery).
- **Phase 2 (Next):** In-game Bedrock verification of `1.121826.316` (clear-on-store, two-pass restore, extended vitals/effects/XP/tags, `/pen` flows, Shulker boxes, shared PCD join/kick/disable). Add `/sten` (`/futurebridge:sten`) operator UI (separate auth, never bypasses player consent).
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
| **Cross-world Entities / Pets** | Entities are world-local; cloning risks duplication; horse speed/jump attrs are read-only in Script API | Experimental **Mode A Entity Portal Sync** (default OFF under `entityPortalSync`): two-phase transfer with `fb_pcd_ownership` / `fb_entity_transfers` & **`/pen`** → **My Companions** recovery (see [`ENTITY_PORTAL_SYNC.md`](ENTITY_PORTAL_SYNC.md)) |
| **Direct Cross-World Teleport** | Coordinates differ across linked servers (e.g., Server A and Server B) | Keep `player_server_state` strictly per server; route arrivals to safe arrival points |
| **Direct `/v1/privacy/export/:token` HTTPS** | Local dev uses HTTP `localhost:3000` | Terminate TLS in reverse proxy before public/Exaroton deployment |
