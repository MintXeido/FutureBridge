# Experimental Features & Mode A Entity Portal Sync

This guide documents two merged capabilities in **FutureBridge**:

1. **Experimental Features Framework (`FB122926-0431` / Issue `#39`)** — merged in [PR #49](https://github.com/MintXeido/FutureBridge/pull/49).
2. **Stage 3 Mode A Entity Portal Sync (`FB122526-1226` / Issue `#12`)** — merged in [PR #50](https://github.com/MintXeido/FutureBridge/pull/50) (building on Stage 1 schema [PR #41](https://github.com/MintXeido/FutureBridge/pull/41) and Stage 2 API [PR #43](https://github.com/MintXeido/FutureBridge/pull/43)).

> [!WARNING]
> **Default-OFF & Fail-Closed:** `entityPortalSync` defaults to **`false`**. While disabled, all new entity staging, commit, and claim API calls return `403 experimental_feature_disabled`, and no new entities are scanned or transferred. Policy editing, quarantine inspection, and player self-rollback remain reachable so no companion is ever trapped.

---

## 1. Experimental Features (`FB122926-0431` / `#39`)

FutureBridge gates work-in-progress features behind a persisted, validated boolean flag map (`fb_settings.experimental_features`). Unknown keys or non-boolean values are rejected with `400`.

### Default Flag

| Flag Key | Default | Effect When `false` |
| :--- | :--- | :--- |
| `entityPortalSync` | `false` | Fail-closed: blocks entity transfer staging/commit/claim (`403 experimental_feature_disabled`) and disables in-game entity scanning. |

### Where to Toggle

- **Web Dashboard (`?tab=spi#experimental-features`):** Under **SPI → Experimental Features (WIP)**, operators can toggle **Entity Portal Sync (`FB122526-1226`)** ON or OFF with a frameless confirmation modal (`#mentha-confirm-modal`).
- **In-Game (`/sten`):** Operators open **`/sten`** (canonical alias for `/futurebridge:sten`) → **Experimental Features (WIP)** to view the current flag state and toggle `entityPortalSync` ON/OFF (sends `POST /v1/sten/settings/experimental`).
- **API Endpoints:**
  - `GET /v1/api-admin/settings/experimental` — read current flags (API Admin auth).
  - `POST /v1/api-admin/settings/experimental` — update flags (API Admin auth, accepts `{ features: { entityPortalSync: boolean } }` or `{ entityPortalSync: boolean }`, audited as `experimental_feature_updated`).
  - `POST /v1/sten/settings/experimental` — update flags from an enrolled server or `STEN_ADMIN_TOKEN` (audited as `experimental_feature_updated`).
  - `GET /v1/summary` and server sync responses include `experimentalFeatures` so connected servers stay in sync.

---

## 2. Mode A Entity Portal Sync (`FB122526-1226` / `#12`)

Mode A transfers **accompanied owned companions** (tamed pets, mounts, and leashed mobs) alongside a player stepping through an active FutureBridge portal. It is designed around two-phase safety (`stage → commit → claim → spawn → complete`) with strict privacy and anti-duplication invariants.

### What Can Travel & Default Limits

| Rule / Limit | Value |
| :--- | :--- |
| **Transfer Scope** | Accompanied owned pets, mounts, and leashed mobs |
| **Default Policy Mode** | `companions_only` *(recommended for Mode A Open Beta)* |
| **Default Denylist** | `minecraft:villager_v2` *(blocked by default)* |
| **Tier-0 Hard-Blocked** | Bosses (`wither`, `ender_dragon`, `warden`, `elder_guardian`), explosives/griefing (`tnt`, `tnt_minecart`, fireballs, `ender_crystal`, `lightning_bolt`), technical/internal entities (`player`, `npc`, `agent`, `item`, `xp_orb`, `futurebridge:sec_proxy`, etc.), and projectiles |
| **Sitting Pets** | Safely left behind (`fb.entity.sitting_skipped`) |
| **Batch Limit** | Up to **5** companions per portal transfer (`ENTITY_MAX_BATCH_SIZE`) |
| **Payload Cap** | **32 KiB** per entity (`ENTITY_MAX_PAYLOAD_BYTES`) |
| **Container Limits** | Max depth **2**, max **27** slots, max **128** leaf items |
| **Metadata Limits** | Name length **64**, max **16** tags (length **48**, reserved prefixes `fb:`, `fb_`, `futurebridge:`, `op:`, `admin:` stripped/blocked), max **8** effects, max **8** dynamic properties (reserved prefixes `fb:`, `fb_`, `futurebridge:` blocked) |

> [!NOTE]
> **Known Bedrock Script API Caveat (Horses / Mounts):** Horse and mount **speed** and **jump strength** attributes cannot be written by the Bedrock Script API after transfer. Players receive an in-game notice (`fb.entity.horse_caveat`) when applicable.

### Safety, Quarantine & Player Self-Rollback (`/pen` → My Companions)

- **Zero Raw XUIDs / Usernames:** Serialized entity payloads and ownership records (`fb_pcd_ownership`, `fb_entity_transfers`) reference only opaque `fb_ppi` UUIDs and server IDs.
- **No Owner Fallback on Spawn:** `pollAndSpawnIncomingEntities` strictly matches incoming entities to verified target transfers with no unsafe owner fallback.
- **Graceful Quarantine:** If a transfer cannot complete cleanly (for example, no safe exit space near the destination portal or target server deregistration), the companion is moved to `quarantined` rather than dropped or lost.
- **Player Self-Rollback:** Players open **`/pen`** (canonical alias for `/futurebridge:pen`) → **My Companions** to view and recover any pending or quarantined companions. **My Companions remains reachable even when `entityPortalSync` is OFF.**
- **Operator Controls (`?tab=portals`):** In the Web Dashboard under **Portals**, operators can edit **Entity Portal Transfers Policy** (`enabled`, `mode`, `allowlist`, `denylist`, pair overrides) and run quarantine recovery actions (**Retry**, **Force Rollback**, **Purge**) even while the Experimental Features flag is OFF.

### Localization (29 Bedrock Locales)

`FutureBridge-RP-1.121926.48` ships **29 new localization keys** (`fb.entity.*` and `fb.sten.exp_*`) across **all 29 official Minecraft Bedrock Edition locales**. See [`docs/LANGUAGE_SUPPORT.md`](LANGUAGE_SUPPORT.md) for the complete locale matrix.

---

## 3. Pending Consent Disclosure Update (`mandatory-core`)

> [!IMPORTANT]
> **Action Required — Coordinate with Aegis Lock (`role:appsec`) before modifying consent code or bumping version:**
>
> The current mandatory consent document is version **`2026-12-28-beta-2`** (`PRIVACY_POLICY.md`, `TERMS_OF_SERVICE.md`, and `fb_consent_docs`). Because **`fb_pcd_ownership`** introduces persistent ownership records for companions/pets distinct from **Shared Pool** items (which have no per-player item ownership tags), a **single `mandatory-core` consent disclosure summary update** is needed to clarify:
>
> 1. What `fb_pcd_ownership` stores (opaque `fb_ppi` owner ID, `pcd_id`, entity type/custom name, transfer status, and last server/dimension — zero raw XUIDs or usernames).
> 2. The **Shared Pool item-vs-pet ownership distinction** (items merged into a Shared Pool Cloud have no per-player ownership tracking, whereas accompanied companions/pets retain explicit `fb_pcd_ownership` records tied to the owner's `fb_ppi`).
> 3. Data lifecycle parity (player deletion removes associated `fb_pcd_ownership` and `fb_entity_transfers` records; players can recover quarantined companions via **`/pen`** → **My Companions**).
>
> *No consent code or version constant was modified in this docs-only PR; version bump and API enforcement require Aegis Lock review (`security:sensitive`).*

---

## 4. Verification Tests

Offline test suites covering these features (no Docker required):

```bash
node --test tests/entity-portal.test.js tests/entity-routes.test.js tests/web-mentha-csp.test.js
```
