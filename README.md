# FutureBridge

FutureBridge is a Minecraft Bedrock cross-server player identity, consent, Player Cloud Data (PCD), and portal synchronization system connecting multiple Bedrock Dedicated Servers (currently **CocoaSMP** and **Gildma**).

It uses persistent, opaque FutureBridge Player IDs and server-scoped HMAC-SHA-256 username lookup digests — **never Minecraft XUIDs** and **never raw Minecraft usernames in the database**.

## Current Versions

| Component | Version | Manifest / Notes |
| --- | --- | --- |
| **API** | `0.8.2` | Node.js 22 + MariaDB ([`api/`](api/), [`releases/FutureBridge-API-0.8.2.zip`](releases/FutureBridge-API-0.8.2.zip)) |
| **Behavior Pack** | `1.121926.35` | Manifest `1.0.27`, `@minecraft/server` `2.11.0` ([`addon/releases/functional/FutureBridge-Addon-1.121926.35/`](addon/releases/functional/FutureBridge-Addon-1.121926.35/)) |
| **Resource Pack** | `1.121926.31` | Manifest `1.0.0`, UUID `f8a7c1d2-4e9b-4a3f-9d12-8b7c6e5f4a01`, 6 animated portal textures |

---

## Key Features

### Privacy & Identity (No XUID)
- Opaque UUID-based FutureBridge Player IDs (`fb_ppi`) shared across enrolled servers.
- Raw Minecraft usernames are never persisted; lookups use keyed HMAC-SHA-256 digests (`FB_USERNAME_HASH_KEY`).
- Sensitive credentials (4-digit PINs, recovery codes, API admin password) are stored as salted `scrypt` hashes or SHA-256 digests (`fb_api_sessions`, `fb_api_admin.api_key_hash`).
- Mandatory and optional consent are tracked independently and versioned; declining updated mandatory terms keeps players in Visitor Mode for protected services while leaving `/futurebridge:pendashboard` and privacy/deletion controls accessible.
- Unconfigured servers (or servers whose SPI auth was rejected) do not display Visitor Mode or block gameplay.

### Player Cloud Data (PCD) & State Sync
- **Manual `/futurebridge:store` & `/futurebridge:restore`:** Mergeable cloud chest (`fb_pcd_chest`) grouped under a dedicated `fb_pcds` container. After verified store read-back, local inventory and equipment are cleared to prevent duplication. On restore, items return to original slots first, then free slots, then drop into the world if full.
- **Rich Item & Player State:** Preserves inventory/hotbar layout, equipped armor, offhand, enchantments, custom names/lore, writable/signed book pages, bundles/shulker box contents, health, hunger, saturation, XP, active effects (expiration timestamps), tags, selected hotbar slot, and **gamemode** (`Survival`, `Creative`, `Adventure`, `Spectator`).
- **Auto IF-Sync:** Enabled by default (toggleable per player in `/futurebridge:pendashboard`). Saves on leave with `syncOrigin: "fsync"` (atomically replacing prior non-frozen `fsync` entries scoped per contributor via `<=>`) and clears stale local slots on join before restoring so items never duplicate.
- **API Outage Protection:** If a configured server loses connection to the API, non-operators are kicked with a safety message to protect PCD data; operators stay connected with a warning.

### Dashboards
- **`/futurebridge:pendashboard` (Players):**
  - **My PPI:** View summary, set/change FB username, request 12h data export link, request/cancel 24h deletion (unowned shared PCDs get a 48h grace period), toggle Auto IF-Sync, and toggle opt-in **Operator Management** (default disabled). Sensitive actions require Minecraft username confirmation.
  - **My PCD:** Quick Setup (PCD name + 4-digit PIN, leading zeroes allowed; outputs one-time recovery code in chat), change name, two-step change PIN (verifies current PIN first), regenerate recovery code, enable/disable Shared PCD (disabling kicks shared members), toggle opt-in **Operator Management**, and manage shared/blocked members. Sensitive actions require 4-digit PIN + host Minecraft username.
  - **Join PCD:** Requires host username, PCD name, and 4-digit PIN. When the joining player has an active own PCD, offers three modes:
    1. **Dormant My PCD** — freezes own PCD and disables sharing until leaving (restored on leave).
    2. **Merge My PCD** — extra warning confirmation; permanently moves entries into the host PCD.
    3. **Join as Contributor** — tags moved and newly stored/synced entries with `contributed_by_player_id` so leaving (or being kicked/blocked) returns that player's items cleanly.
  - **Recover:** Accepts `Recovery Code`, `FB Username`, and `PCD Name` (no PIN required). Restores ownership to the recoverer and kicks any previous owner out of that PCD.
  - **Display NameTag:** Players appear as their PCD host's FutureBridge username (`displayHostUsername`), or their Minecraft username if not in/owning a configured PCD.
- **`/futurebridge:stendashboard` (Operators):**
  - SPI summary of enrolled servers (`online`/`offline` via 90s heartbeat timeout), transfer host/port setup, enrollment verification/heartbeat, and **My API**.
  - **My API (`fb_api_admin`):** On first access, displays a **First-Time Register** form with a server-generated editable password and privately sends the permanent Username, API Key (`fbk_...`), and Password in chat. Subsequent logins accept API Username or API Key + Password. Includes:
    - **Manage DB:** Reset (`Factory Reset DB`, wipe `PDS`/`PCD`/`PPI`/`SPI` — re-verifies API password every call), Refactor IDs (`PDS`/`PCD`/`PPI`/`SPI`), and Global Freeze toggles (`PDS`/`PCD`/`PPI`/`SPI`; blocks reset/refactor when frozen).
    - **Manage PPI / Manage PCD:** Requires opt-in `allow_op_management = 1` on the target record plus identifying verification. Supports deletion, ID refactor, freeze/unfreeze (whole PPI/PCD or single entry), entry removal, blocklist, and memberlist (hidden when sharing is disabled, including ownership transfer and member management).

### Cross-Server Portals
- Built as a **5×7** frame of quartz blocks (`quartz_block`, `smooth_quartz`, `chiseled_quartz_block`, `quartz_bricks`, or `quartz_pillar`) with a hollow **3×5** interior and an **Item Frame** (`minecraft:frame` / `minecraft:glow_frame`) on the top-center quartz block containing any item as the pattern key.
- Activated with **Flint & Steel** via `world.beforeEvents.playerInteractWithBlock` (`@minecraft/server` `2.0+` / `2.11.0`).
- Exactly **2 servers** may share a pattern key to form an active linked pair with a deterministic colored animated portal texture (`cyan`, `emerald`, `amber`, `rose`, `violet`, or `azure`). A 3rd server attempting the same item receives HTTP `409 portal_pattern_conflict`.
- Cross-server travel uses `@minecraft/server-admin` `transferPlayer(player, { hostname, port })` after syncing PCD state.
- **Stable BDS `1.26.71.1` note:** Because `BlockItemFrameComponent` is not exposed in stable `@minecraft/server` `2.11.0`, FutureBridge records items placed into frames persistently (`futurebridge:frame_items` dynamic property) and prompts once to register the item ID if a frame existed before tracking started.

---

## Repository Layout

```text
FutureBridge/
├── addon/
│   ├── releases/functional/   # Working BP versions (latest: 1.121926.35) + RP 1.121926.31
│   └── releases/nonfunctional/# Archived earlier prototypes
├── api/
│   ├── api/src/
│   │   ├── server.js          # HTTP API, MariaDB migrations, PEN/PPI/PCD/STEN/SPI/Portals
│   │   ├── admin-ops.js       # /v1/api-admin/* routes (DB, PPI, PCD, freezes, sessions)
│   │   ├── identity.js        # HMAC, scrypt, UUID, recovery-code, and token helpers
│   │   └── reset-admin-cli.js # Terminal-only CLI to rotate or clear fb_api_admin
│   ├── Dockerfile
│   ├── package.json
│   └── README.txt
├── diagnostic/                # Companion diagnostic behavior pack
├── docs/
│   └── Player-State-Sync-Architecture.md
├── minecraft/                 # Local Docker mock server mounts (ignored by git)
├── releases/                  # Packaged API, BP, and RP release zip archives
├── tests/
│   ├── identity.test.js       # Unit tests for identity, hashing, PINs, recovery, portals
│   ├── addon-static.test.js   # Manifest & static privacy/regression checks for latest BP/RP
│   └── api-integration.test.js# Opt-in live API + MariaDB integration test suite
├── compose.yml                # Docker Compose stack (MariaDB, API, Cocoa, Gildma)
└── .env                       # Local secrets (ignored by git — never commit)
```

---

## Docker Stack & Ports

| Service / Container | Purpose | Port(s) |
| --- | --- | --- |
| `futurebridge-mariadb` | MariaDB database (`fb_*` tables) | `127.0.0.1:3306` |
| `futurebridge-api` | FutureBridge HTTP API | `3000` |
| `futurebridge-cocoa` | CocoaSMP mock Bedrock server | `19132` (TCP), `19140–19155` (UDP) |
| `futurebridge-gildma` | Gildma mock Bedrock server | `19133` (TCP), `19160–19175` (UDP) |

### Common Commands

```bash
# Start full stack (or rebuild API only)
docker compose up -d
docker compose up -d --build futurebridge-api

# Stop Bedrock servers (always stop fully before swapping packs)
docker stop futurebridge-cocoa futurebridge-gildma

# Back up MariaDB before migrations
docker exec futurebridge-mariadb sh -c 'mariadb-dump -u"$MARIADB_USER" -p"$MARIADB_PASSWORD" "$MARIADB_DATABASE"' > backups/db-backup.sql

# Rotate or clear permanent My API credentials (terminal-only)
docker exec -it futurebridge-api node api/src/reset-admin-cli.js [username] [password]
docker exec -it futurebridge-api node api/src/reset-admin-cli.js --clear
```

### Environment Variables (`.env`)

Required variables (never commit actual values):
- `LAN_IP`, `SPI_ENROLLMENT_TOKEN`, `STEN_ADMIN_TOKEN`
- `MARIADB_HOST`, `MARIADB_PORT`, `MARIADB_USER`, `MARIADB_PASSWORD`, `MARIADB_NAME`, `MARIADB_ROOT_PASSWORD`
- `FB_USERNAME_HASH_KEY`, `FB_USERNAME_HASH_KEY_VERSION`

*Note:* `IDENTITY_BRIDGE_TOKEN`, `FB_API_ADMIN_USER`, and `FB_API_ADMIN_PASSWORD` are legacy entries no longer required for runtime auth (`fb_api_admin` in MariaDB is authoritative as of API `0.8.1`).

---

## Testing

```bash
# Unit & static checks (no Docker required)
node --test tests/identity.test.js tests/addon-static.test.js

# Live API + MariaDB integration suite (requires running futurebridge-api & futurebridge-mariadb)
FB_INTEGRATION_TEST=1 node --test tests/api-integration.test.js
```

---

## Database Tables (`fb_` prefix)

`fb_ppi`, `fb_identities`, `fb_sten_servers`, `fb_pcds`, `fb_pcd_chest`, `fb_pcd_members`, `fb_pcd_ops`, `fb_pcd_cooldowns`, `fb_consent_docs`, `fb_consents`, `fb_onboarding`, `fb_presence`, `fb_deletion_requests`, `fb_export_tokens`, `fb_rate_limits`, `fb_state_snapshots`, `fb_server_state`, `fb_audit_log`, `fb_portals`, `fb_api_admin`, `fb_api_sessions`, `fb_freeze_state`, `fb_migrations`.

For the exhaustive player-state field registry, Bedrock Script API capability matrix, and snapshot/transfer protocol design, see [docs/Player-State-Sync-Architecture.md](docs/Player-State-Sync-Architecture.md).
