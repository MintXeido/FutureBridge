<div align="center">

<img src="assets/logos/fb_logo.png" alt="FutureBridge Logo" width="88" />

# FutureBridge

**Cross-server player identity, consent-gated onboarding, Player Cloud Data (PCD), and animated portals for Minecraft Bedrock Dedicated Servers.**

*Connect your hub, survival, and creative worlds into one seamless network—built with privacy first, zero raw XUIDs, and zero raw usernames in the database.*

<p>
  <img src="https://img.shields.io/badge/Status-Pre--Release_(Not_Production)-d97706?style=flat-square" alt="Status: Pre-Release (Not Production)" />
  <img src="https://img.shields.io/badge/API-v0.9.19-26a69a?style=flat-square" alt="API v0.9.19" />
  <img src="https://img.shields.io/badge/Behavior_Pack-1.121926.64-2ec4b6?style=flat-square" alt="Behavior Pack 1.121926.64" />
  <img src="https://img.shields.io/badge/Resource_Pack-1.121926.48-2ec4b6?style=flat-square" alt="Resource Pack 1.121926.48" />
  <img src="https://img.shields.io/badge/Minecraft_Bedrock-1.26.0%2B-3c8527?style=flat-square" alt="Minecraft Bedrock 1.26.0+" />
</p>

<p>
  <img src="https://img.shields.io/badge/Node.js-22-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 22" />
  <img src="https://img.shields.io/badge/MariaDB-11.4-003545?style=flat-square&logo=mariadb&logoColor=white" alt="MariaDB 11.4" />
  <img src="https://img.shields.io/badge/PHP-8.3_(Optional_Dashboard)-777bb4?style=flat-square&logo=php&logoColor=white" alt="PHP 8.3 Optional Dashboard" />
  <img src="https://img.shields.io/badge/Locales-29_Bedrock_Languages-0284c7?style=flat-square" alt="29 Bedrock Locales" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-GPL--3.0-1f6feb?style=flat-square" alt="License: GPL-3.0" /></a>
</p>

<p>
  <a href="#what-is-futurebridge">Overview</a> &bull;
  <a href="#current-versions">Versions</a> &bull;
  <a href="#key-features">Features</a> &bull;
  <a href="#in-game-dashboards--commands">Dashboards &amp; Commands</a> &bull;
  <a href="#cross-server-portals">Portals</a> &bull;
  <a href="#docker-stack--quick-start">Quick Start</a> &bull;
  <a href="#testing">Testing</a> &bull;
  <a href="#documentation--links">Docs</a>
</p>

</div>

---

> [!WARNING]
> **Pre-Release Notice — Not Ready for Production**
>
> FutureBridge is currently under active development and **is not yet ready for production use**. Features may be unstable or change without notice, and the project **still requires further security hardening, audits, and revisions** before being deployed on live public servers. Use only in isolated testing environments with regular backups.

---

## What Is FutureBridge?

**FutureBridge** connects multiple **Minecraft Bedrock Dedicated Servers (BDS)**—such as a Hub, Survival, and Creative server—through a self-hosted **Node.js 22 + MariaDB 11.4 API** and a companion Bedrock Behavior & Resource Pack add-on. Players can step through custom-built quartz portals to travel between worlds while carrying their inventory, armor, XP, books, shulker boxes, and player state automatically.

Privacy is built into the core architecture: FutureBridge uses persistent, opaque **FutureBridge Player IDs (`fb_ppi`)** and server-scoped keyed **HMAC-SHA-256** username lookup digests—**never Minecraft XUIDs** and **never raw Minecraft usernames in the database**.

| Pillar | What It Means for Players & Server Owners |
| :--- | :--- |
| **Privacy-First Identity** | Opaque UUIDs (`fb_ppi`), keyed HMAC-SHA-256 lookups, versioned consent documents, self-service 12h data export, and 24h account deletion. |
| **Player Cloud Data (PCD)** | Automatic I-Sync / F-Sync and personal or shared **Pool** clouds preserving inventory, armor, offhand, enchantments, books, bundles/shulkers, XP, effects, and gamemode. |
| **Animated Quartz Portals** | Pair any two enrolled servers with 4×5 to 23×23 quartz frames, color-coded flat animated planes, 5s countdown protection, and Exaroton-style auto-wake webhooks. |
| **Optional Mentha UX Web Dashboard** | Self-hosted PHP 8.3 operator dashboard (`--profile web`) with zero direct DB access, Light Botanical / Dark Mentha Charcoal themes, and strict `default-src 'self'` CSP. |

---

## Current Versions

| Component | Version | Manifest / Notes |
| :--- | :--- | :--- |
| **API** | `0.9.19` | Node.js 22 + MariaDB 11.4, **Communal vs Individual (`PEN` + `STEN`)** dual-DB router locked at `/setup`, rate-limited SPI/admin endpoints, S-to-A & A-to-S SPI setup, `spi-cli.js` ([`api/`](api/), [`releases/FutureBridge-API-0.9.19.zip`](releases/FutureBridge-API-0.9.19.zip)) |
| **Web Dashboard** | `PHP 8.3` *(optional)* | Compose `--profile web`; **Mentha UX** redesign (dual Light Botanical / Dark Mentha Charcoal themes, opt-in custom cursor, frameless confirmation modal, strict `default-src 'self'` CSP with zero inline styles/scripts), 6-step `/setup` wizard, 8-tab `/dashboard` + mobile drawer, **Database → Architecture & `/db`** ([`web/`](web/), [`web/README.md`](web/README.md)) |
| **Behavior Pack** | `1.121926.64` | Manifest `1.0.56`, `min_engine_version` `1.26.0`, `@minecraft/server` `2.13.0-beta`, redesigned 2-mode `/futurebridge:setup` (**S-to-A Setup** w/ auto-poll & **A-to-S Setup** token-only), players-only transfers ([`addon/releases/functional/FutureBridge-Addon-1.121926.64/`](addon/releases/functional/FutureBridge-Addon-1.121926.64/)) |
| **Resource Pack** | `1.121926.48` | Manifest `1.0.17`, `min_engine_version` `1.26.0`, flat portals, sync/error HUD + **29 locales** (`+12` new keys, `en_US`/`es_ES`/`es_MX` complete) ([`docs/LANGUAGE_SUPPORT.md`](docs/LANGUAGE_SUPPORT.md)) |

---

## Key Features

### Privacy & Identity (Zero Raw XUIDs, Zero Raw Usernames)
- **Opaque Player IDs:** Persistent UUID-based FutureBridge Player IDs (`fb_ppi`) shared across all enrolled servers.
- **No Raw Usernames or XUIDs in MariaDB:** Raw Minecraft usernames are never persisted; lookups use keyed HMAC-SHA-256 digests (`FB_USERNAME_HASH_KEY`). Raw Minecraft XUIDs are never stored or accepted from client payloads.
- **Hardened Credential Storage:** Sensitive credentials (4-digit PINs, recovery codes, API admin password) are stored as salted `scrypt` hashes or SHA-256 digests (`fb_api_sessions`, `fb_api_admin.api_key_hash`).
- **Consent-Gated Onboarding:** Mandatory and optional consent are tracked independently and versioned. Declining updated mandatory terms keeps players in **Visitor Mode** for protected services while leaving `/pen` (`/futurebridge:pen`) and privacy/deletion controls accessible. Unconfigured servers (or servers whose SPI auth was rejected) never display Visitor Mode or block gameplay.
- **Legal Documentation:** Full beta [Privacy Policy](PRIVACY_POLICY.md) and [Terms of Service](TERMS_OF_SERVICE.md) live in the repo root and are summarized in mandatory consent version `2026-12-28-beta-2`.

### Player Cloud Data (PCD) & Auto IF-Sync
- **Manual Store & Restore:** `/futurebridge:store` & `/futurebridge:restore` back up and restore items via a mergeable cloud chest (`fb_pcd_chest`) grouped under a dedicated `fb_pcds` container. After verified store read-back, local inventory and equipment are cleared to prevent duplication. On restore, items return to original slots first, then free slots, then drop into the world if full.
- **Rich Item & Player State:** Preserves inventory/hotbar layout, equipped armor, offhand, enchantments, custom names/lore, writable/signed book pages, bundles/shulker box contents, health, hunger, saturation, XP, active effects (expiration timestamps), tags, selected hotbar slot, and **gamemode** (`Survival`, `Creative`, `Adventure`, `Spectator`).
- **Auto IF-Sync & Force Auto IF-Sync:** Enabled by default (`fb_settings.force_auto_if_sync = true`, toggleable in `/sten` / `/futurebridge:sten` → **My API** and the web dashboard). While **Force Auto IF-Sync** is enabled, manual `/futurebridge:store` and `/futurebridge:restore` are disabled for non-operators (operators keep access).
- **Custom PCD Chest Entries (Experimental, default OFF):** Opt-in namespaced storage (`fb_pcd_custom_entries`, strictly isolated from `fb_pcd_chest`) letting third-party Behavior Packs persist custom JSON payloads via the `fb_pcd:*` ScriptEvent bridge & `addon/sdk/futurebridge-pcd-client.js`, gated fail-closed by both `experimentalFeatures.customPcdEntries` and `custom_pcd_policy.enabled`. Full reference: [`docs/CUSTOM_PCD_API.md`](docs/CUSTOM_PCD_API.md).
- **Approachable Player UX Naming:** On `/pen` (`/futurebridge:pen`, player-facing forms), `My PPI` is displayed as **My Profile**, `My PCD` as **My Cloud**, and `Join PCD` as **Join Cloud**.
- **HUD Syncing Indicator:** Resource Pack `1.121926.48` (introduced in `1.121926.33`) renders a blinking light-blue circle in the top-right corner during automatic I-Sync / F-Sync via `ui/hud_screen.json`, suppressing routine chat clutter.
- **API Outage Protection:** If a configured server loses connection to the API, non-operators are kicked with a safety message to protect PCD data; operators stay connected with a warning.

### PEN / STEN Database Architecture (`0.9.18`)
FutureBridge supports two database layouts chosen during **API `/setup`** (locked permanently afterward unless unlocked via **Factory Reset** with architecture unlock or `node api/src/reset-admin-cli.js --unlock-architecture`):

| Architecture Mode | Layout | Best For |
| :--- | :--- | :--- |
| **Communal** *(default)* | Single MariaDB database containing both **PEN** and **STEN** tables. | Simplest setup and lowest RAM footprint. |
| **Individual** *(dual-DB)* | Two strictly separate MariaDB databases with **zero cross-database foreign keys**: **PEN** (`futurebridge_pen`, 19 tables) and **STEN** (`futurebridge_sten`, 13 tables). | Strict logical isolation between player data (`PEN`) and server/operator infrastructure (`STEN`). |

<details>
<summary><strong>View PEN (19 tables) &amp; STEN (13 tables) Breakdown + Direct Database Access</strong></summary>

- **PEN (`futurebridge_pen`):** `fb_ppi`, `fb_identities`, `fb_pcds`, `fb_pcd_members`, `fb_pcd_chest`, `fb_pcd_ops`, `fb_pcd_cooldowns`, `fb_pcd_mgmt_requests`, `fb_pcd_ownership`, `fb_presence`, `fb_consent_docs`, `fb_consents`, `fb_onboarding`, `fb_deletion_requests`, `fb_export_tokens`, `fb_state_snapshots`, `fb_server_state`, `fb_ppi_blocks`, `fb_super_ender_chest`, `fb_entity_transfers`.
- **STEN (`futurebridge_sten`, 13 tables):** `fb_sten_servers`, `fb_spi_requests`, `fb_portals`, `fb_portal_arrivals`, `fb_api_admin`, `fb_api_sessions`, `fb_operator_requests`, `fb_audit_log`, `fb_settings`, `fb_freeze_state`, `fb_rate_limits`, `fb_migrations`.

**Database Access (DBeaver & Optional `/db` Console):**
- **Recommended (DBeaver):** Keep MariaDB bound to `127.0.0.1:3306` and connect over an SSH tunnel:
  ```bash
  ssh -L 3307:127.0.0.1:3306 <user>@<vps-host>
  ```
- **Optional web console (`<api_url>/db`):** Disabled by default (`FB_DB_ADMINER_ENABLED=false`). To enable Adminer behind HTTPS/Caddy basic auth:
  ```bash
  FB_DB_ADMINER_ENABLED=true docker compose --profile web --profile db-console up -d
  ```

</details>

### Optional PHP 8.3 Web Dashboard (Mentha UX)
Deployable via `docker compose --profile web up -d`, accessible at `<api_url>/setup` (6-step wizard), `<api_url>/login`, `<api_url>/register`, and `<api_url>/dashboard` (8 tabs: **Overview**, **Database**, **SPI**, **Portals**, **Messages**, **PPI**, **PCD**, **API Account** + responsive mobile drawer; also bound locally to `127.0.0.1:8089`).

- **Local 3-Layer Mentha UX Styling:** Built on `mentha-tokens.css`, `mentha-surfaces.css`, and `mentha-components.css` (zero external CDNs or web fonts) with a **Light Botanical** / **Dark Mentha Charcoal** theme switcher (`fb_mentha_theme`), opt-in `.mentha-cursor` toggle (`fb_mentha_cursor`), and an accessible frameless confirmation modal (`#mentha-confirm-modal`) replacing `window.confirm()`.
- **Strict Security Boundary:** Enforces **zero direct DB access from PHP**, strict `default-src 'self'` CSP (zero inline `style="..."` attributes or inline scripts, verified by `tests/web-mentha-csp.test.js`), strict CSRF (`hash_equals`), `HttpOnly`/`SameSite=Lax` sessions, and opaque `fb_ppi` IDs / FutureBridge aliases only.
- **Reference Docs:** See [`web/README.md`](web/README.md) and the interactive reference prototype & handoff spec in [`docs/design/mentha-ux-prototype/`](docs/design/mentha-ux-prototype/).

### Auto-Wake Webhooks, Providers & Incident Policies
- **Exaroton-Style Auto-Wake:** Entering a portal to an `offline`/`starting` server triggers `POST /v1/portals/wake` (and optional `FB_SERVER_WAKE_WEBHOOK_URL`), shows a waiting countdown up to 90s, and auto-transfers once the target reports `online`.
- **Provider-Agnostic:** Works with Exaroton, Pterodactyl, AMP, Docker, or VPS via webhook ([`docs/SERVER_PROVIDERS.md`](docs/SERVER_PROVIDERS.md)).
- **Panic & Lockdown:** Incident response policies are documented in [`docs/PANIC_AND_LOCKDOWN_POLICIES.md`](docs/PANIC_AND_LOCKDOWN_POLICIES.md) with terminal control via `api/api/src/panic-cli.js`.

---

## In-Game Dashboards & Commands

All commands live under the `futurebridge:` namespace, with short aliases **`/pen`**, **`/sten`**, and **`/ctp`** available directly in-game:

| Command | Permission | Purpose |
| :--- | :--- | :--- |
| `/futurebridge:setup` | Operator | Opens the 2-mode **SPI Setup** wizard (**S-to-A Setup** w/ auto-poll or **A-to-S Setup** token-only) to enroll a Bedrock server. |
| `/pen` (`/futurebridge:pen`) | All Players | Opens the player dashboard (**My Profile**, **My Cloud**, **Join Cloud**, **Recover**). |
| `/sten` (`/futurebridge:sten`) | Operator | Opens the operator SPI/STEN dashboard (enrolled servers, transfer host/port, verification, **My API**). |
| `/ctp` (`/futurebridge:ctp`) | Operator | Cross-server teleport (`/ctp <victim> <dest\|x y z> [server\|@h\|@d]`, or run without args for a form). |
| `/futurebridge:store` / `:restore` | All Players\* | Manual PCD upload/download *(disabled for non-operators while **Force Auto IF-Sync** is enabled; operators retain access)*. |
| `/futurebridge:consent` | All Players | Reviews or accepts the active mandatory FutureBridge consent notice. |
| `/futurebridge:version` / `:help` | All Players | Shows installed add-on/manifest versions or lists available commands. |

<details>
<summary><strong>Player Dashboard (<code>/pen</code> / <code>/futurebridge:pen</code>) Details</strong></summary>

- **My Profile (My PPI):** View summary, set/change FB username, request 12h data export link, request/cancel 24h deletion (unowned shared PCDs get a 48h grace period), toggle Auto IF-Sync, toggle **Cross-Messaging** (relays chat across portal-linked servers; ephemeral 2-minute buffer), and toggle opt-in **Operator Management** (default disabled). Sensitive actions require Minecraft username confirmation.
- **My Cloud (My PCD):** Shows **Primary User** or **Secondary User** role and total member count **including the primary owner**. Shared PCDs use **Pool-only** mode (shared item pool with no per-player item tracking or fair-share return; Contributive mode was set aside and `shared_mode` / `contributed_by_player_id` were dropped in API `0.8.7`). Primary owners manage Quick Setup, rename, two-step PIN change, **Regenerate Recovery Code**, enable/disable Shared Pool PCD, toggle opt-in **Operator Management** (all owner confirmations use the host's **FutureBridge username**), and manage shared/blocked members (cannot leave own PCD). Secondary users see a read-only summary, **Own Dormant Entries**, an optional **Merge My Dormant PCD** action (when dormant entries > 0), and **Leave Shared PCD**.
- **Join Cloud (Join PCD):** Prompts for host username, PCD name, and 4-digit PIN, then previews the target via `POST /v1/pcd/join/preview` and displays a **Confirm Join Shared PCD** dialog explaining Pool PCD rules (plus a warning if the player is already in another shared PCD that they will leave first). Offers two options:
  1. **Join & Keep Own PCD Dormant** — freezes own PCD and disables sharing until leaving (restored on leave; merging remains available later in **My Cloud** via `POST /v1/pcd/merge-own`).
  2. **Join & Merge Own PCD** — extra warning confirmation that merged entries permanently join the shared pool and cannot be separated on leave.
- **My Companions (Mode A Entity Recovery):** Recover pending or quarantined companions via **`/pen`** → **My Companions** *(reachable even when Experimental Entity Portal Sync is OFF)*. See [`docs/ENTITY_PORTAL_SYNC.md`](docs/ENTITY_PORTAL_SYNC.md).
- **Recover:** Accepts `Recovery Code`, `FB Username`, and `PCD Name` (no PIN required). Restores ownership to the recoverer, kicks any previous owner, clears the old PIN, and prompts to set a new 4-digit PIN.
- **Display NameTag:** Players appear as their PCD host's FutureBridge username (`displayHostUsername`), or their Minecraft username if not in/owning a configured PCD.

</details>

<details>
<summary><strong>Operator Dashboard (<code>/sten</code> / <code>/futurebridge:sten</code>) Details</strong></summary>

- **SPI Summary:** Lists enrolled servers (`online`/`offline` via 90s heartbeat timeout), transfer host/port setup, enrollment verification/heartbeat, and **My API**.
- **My API (`fb_api_admin`):** On first access, displays a **First-Time Register** form with a server-generated editable password and privately sends the permanent Username, API Key (`fbk_...`), and Password in chat. Subsequent logins accept API Username or API Key + Password. Includes:
  - **Experimental Features (WIP):** Toggle work-in-progress flags such as **`entityPortalSync`** (`FB122926-0431` / `#39`, fail-closed **OFF** by default). Also controllable in the Web Dashboard at `?tab=spi#experimental-features`.
  - **Force Auto IF-Sync** (default **Enabled**): Blocks manual `/futurebridge:store` and `/futurebridge:restore` for non-operators (operators keep access) and forces Auto IF-Sync ON across enrolled servers.
  - **Manage DB:** Reset (`Factory Reset DB`, wipe `PDS`/`PCD`/`PPI`/`SPI` — re-verifies API password every call), Refactor IDs (`PDS`/`PCD`/`PPI`/`SPI`), and Global Freeze toggles (`PDS`/`PCD`/`PPI`/`SPI`; blocks reset/refactor when frozen).
  - **Manage PPI / Manage PCD:** Requires opt-in `allow_op_management = 1` on the target record plus identifying verification. Supports deletion, ID refactor, freeze/unfreeze (whole PPI/PCD or single entry), entry removal, blocklist, and memberlist (hidden when sharing is disabled, including ownership transfer and member management).

</details>

---

## Cross-Server Portals

- **Quartz Frame Sizes:** Build a rectangular frame of quartz blocks (`quartz_block`, `smooth_quartz`, `chiseled_quartz_block`, `quartz_bricks`, or `quartz_pillar`) from **4×5 minimum up to 23×23 maximum** (hollow interior **2×3** up to **21×21**, like Nether portals; **no item frames required**).
- **Operator Pairing:** **Operators only** may initialize a portal—right-clicking the frame with **Flint & Steel** (`world.beforeEvents.playerInteractWithBlock`) opens a **Link FutureBridge Portal** form listing all other registered servers (`GET /v1/portals/targets`).
- **Deterministic Ignition & Sync:** Once a target server is selected, the portal waits in `pending_pair` state until the partner server builds a reciprocal quartz portal (`4×5` to `23×23`) targeting this server back. Both portals then fill with flat 2px-thick animated portal planes (`geometry.fb_portal_plane`, rotated via `futurebridge:axis`) in a shared deterministic color (`cyan`, `emerald`, `amber`, `rose`, `violet`, or `azure`). A 10-second `syncPortalStates()` loop lights waiting portals automatically and extinguishes them if the partner breaks its portal.
- **Safe Transfer Flow:** Standing inside an active portal shows a **5-second hotbar countdown** with Nether-portal wobble (`nausea`, cleared on exit/arrival) and swirling particles (step out to cancel). Nearby active portals emit ambient particles. Newly spawned players have a **10-second arrival grace** and must exit the portal once before re-arming to prevent teleport loops.
- **Verified Pre-Transfer Sync:** Before transferring via `@minecraft/server-admin` `transferPlayer(player, { hostname, port })`, FutureBridge performs a locked, verified `syncOrigin: "fsync"` upload (canceling the transfer on failure and skipping duplicate leave F-Sync) and queues `POST /v1/portals/arrival` so the receiving server teleports the player dynamically centered inside its destination portal (`POST /v1/portals/arrival/consume`).
- **Experimental Mode A Entity Portal Sync (`FB122526-1226`, Default OFF):** When enabled under **Experimental Features** (Web Dashboard `?tab=spi#experimental-features` or **`/sten`** → **Experimental Features (WIP)**), accompanied owned pets, mounts, and leashed mobs can travel through portals (`companions_only`, max 5 per transfer, `minecraft:villager_v2` blocked by default, sitting pets left safely behind). Horse/mount speed and jump stats cannot be written by the Bedrock Script API after transfer. Quarantined companions are recoverable in **`/pen`** → **My Companions** even while disabled. Full guide: [`docs/ENTITY_PORTAL_SYNC.md`](docs/ENTITY_PORTAL_SYNC.md).
- **Cross-Server Messaging:** Players with **Cross-Messaging** enabled in **My Profile** (**My PPI**) have messages relayed automatically across all servers connected via active portals via Bedrock chat events (`beforeEvents.chatSend` / `afterEvents.chatSend`). Messages are ephemeral (purged after 2 minutes) and stored with the player's FB username or `"Player"`.

---

## Docker Stack & Quick Start

> [!CAUTION]
> **Pack Swap Safety & Backup Rule**
>
> Always **stop Bedrock Dedicated Server containers completely** before swapping, upgrading, or removing Behavior or Resource Packs—never hot-swap packs on a running server. Always **back up MariaDB** before running schema migrations.

### Services & Ports

| Service / Container | Purpose | Port(s) |
| :--- | :--- | :--- |
| `futurebridge-mariadb` | MariaDB 11.4 database (`fb_*` tables) | `127.0.0.1:3306` |
| `futurebridge-api` | FutureBridge HTTP API (`Node.js 22`) | `3000` |
| `futurebridge-web` *(optional, `--profile web`)* | PHP 8.3 Mentha UX Web Dashboard (zero direct DB access) | `127.0.0.1:8089` |
| `<mock-bedrock-server-a>` | Local mock Bedrock server A (defined in `compose.yml`) | `19132` (TCP), `19140–19155` (UDP) |
| `<mock-bedrock-server-b>` | Local mock Bedrock server B (defined in `compose.yml`) | `19133` (TCP), `19160–19175` (UDP) |

### Common Commands

```bash
# Start full stack (or include the optional PHP 8.3 Web Dashboard)
docker compose up -d
docker compose --profile web up -d

# Rebuild API only
docker compose up -d --build futurebridge-api

# Stop Bedrock servers (always stop fully before swapping packs)
docker stop <bedrock-server-a-container> <bedrock-server-b-container>

# Back up MariaDB before migrations
docker exec futurebridge-mariadb sh -c 'mariadb-dump -u"$MARIADB_USER" -p"$MARIADB_PASSWORD" "$MARIADB_DATABASE"' > backups/db-backup.sql

# Rotate or clear permanent My API credentials (terminal-only)
docker exec -it futurebridge-api node api/src/reset-admin-cli.js [username] [password]
docker exec -it futurebridge-api node api/src/reset-admin-cli.js --clear
```

### Environment Variables (`.env`)

Required variables *(never commit actual values)*:
- `LAN_IP`, `SPI_ENROLLMENT_TOKEN`, `STEN_ADMIN_TOKEN`
- `MARIADB_HOST`, `MARIADB_PORT`, `MARIADB_USER`, `MARIADB_PASSWORD`, `MARIADB_NAME`, `MARIADB_ROOT_PASSWORD`
- `FB_USERNAME_HASH_KEY`, `FB_USERNAME_HASH_KEY_VERSION`

> [!NOTE]
> `IDENTITY_BRIDGE_TOKEN`, `FB_API_ADMIN_USER`, and `FB_API_ADMIN_PASSWORD` are legacy entries no longer required for runtime auth (`fb_api_admin` in MariaDB is authoritative as of API `0.8.1`).

---

## Testing

```bash
# Offline unit & static checks (no Docker required)
node --test tests/identity.test.js tests/addon-static.test.js tests/architecture-db.test.js tests/ctp.test.js tests/updater.test.js tests/v097.test.js tests/web-mentha-csp.test.js tests/entity-portal.test.js tests/entity-routes.test.js

# Live API + MariaDB integration suite (requires running futurebridge-api & futurebridge-mariadb)
FB_INTEGRATION_TEST=1 node --test tests/api-integration.test.js
```

---

## Repository Layout & Schema Reference

<details>
<summary><strong>View Repository Directory Tree</strong></summary>

```text
FutureBridge/
├── addon/
│   ├── releases/functional/   # Working BP versions (latest: 1.121926.64) + RP 1.121926.48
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
├── assets/
│   └── logos/                 # Official FutureBridge & DynaMint Crafts branding assets
├── diagnostic/                # Companion diagnostic behavior pack
├── docs/
│   ├── design/mentha-ux-prototype/ # Interactive Mentha UX prototype & handoff spec
│   ├── CURSEFORGE_DESCRIPTION.md
│   ├── LANGUAGE_SUPPORT.md
│   ├── PANIC_AND_LOCKDOWN_POLICIES.md
│   ├── Player-State-Sync-Architecture.md
│   └── SERVER_PROVIDERS.md
├── minecraft/                 # Local Docker mock server mounts (ignored by git)
├── releases/                  # Packaged API, BP, and RP release zip archives
├── tests/
│   ├── identity.test.js       # Unit tests for identity, hashing, PINs, recovery, portals
│   ├── addon-static.test.js   # Manifest & static privacy/regression checks for latest BP/RP
│   ├── architecture-db.test.js# PEN/STEN dual-DB & migration checks
│   ├── ctp.test.js            # Cross-server teleport command checks
│   ├── updater.test.js        # VPS/updater checks
│   ├── v097.test.js           # API regression suite
│   ├── web-mentha-csp.test.js # Static CSP, Mentha UX dual-theme, and zero-inline-style checks
│   └── api-integration.test.js# Opt-in live API + MariaDB integration test suite
├── web/
│   ├── public/                # Optional PHP 8.3 Mentha UX dashboard (zero direct DB access)
│   │   ├── assets/            # Local Mentha UX CSS layers (tokens/surfaces/components) & app.js
│   │   ├── bootstrap.php      # Session, CSRF, strict CSP, and internal API proxy helpers
│   │   └── index.php          # /setup wizard, /login, /register, and 8-tab /dashboard views
│   └── README.md              # Web Dashboard setup, Mentha UX features, and security guide
├── compose.yml                # Docker Compose stack (MariaDB, API, and local mock Bedrock servers)
└── .env                       # Local secrets (ignored by git — never commit)
```

</details>

<details>
<summary><strong>View Database Tables (<code>fb_</code> prefix)</strong></summary>

`fb_ppi`, `fb_identities`, `fb_sten_servers`, `fb_pcds`, `fb_pcd_chest`, `fb_pcd_members`, `fb_pcd_ops`, `fb_pcd_cooldowns`, `fb_consent_docs`, `fb_consents`, `fb_onboarding`, `fb_presence`, `fb_deletion_requests`, `fb_export_tokens`, `fb_rate_limits`, `fb_state_snapshots`, `fb_server_state`, `fb_audit_log`, `fb_portals`, `fb_portal_arrivals`, `fb_cross_chat`, `fb_api_admin`, `fb_api_sessions`, `fb_freeze_state`, `fb_migrations`.

For the exhaustive player-state field registry, Bedrock Script API capability matrix, and snapshot/transfer protocol design, see [docs/Player-State-Sync-Architecture.md](docs/Player-State-Sync-Architecture.md).

</details>

---

## Documentation & Links

| Document | Description |
| :--- | :--- |
| [CurseForge Description](docs/CURSEFORGE_DESCRIPTION.md) | Player- and server-owner-oriented CurseForge listing & setup guide |
| [Web Dashboard Guide](web/README.md) | Mentha UX PHP 8.3 dashboard setup, theming, and CSP security architecture |
| [Player State Sync Architecture](docs/Player-State-Sync-Architecture.md) | Exhaustive player-state field registry, Script API capability matrix, and sync protocol |
| [Custom PCD Entries API & Bridge](docs/CUSTOM_PCD_API.md) | Experimental (`#7`) namespaced custom PCD API, dual-gate policy, `fb_pcd:*` ScriptEvent IPC, and SDK quickstart |
| [Entity Portal Sync & Experimental Features](docs/ENTITY_PORTAL_SYNC.md) | Experimental Features flag (`#39`), Mode A companion portal sync (`#12`), limits, caveats, and recovery |
| [Panic & Lockdown Policies](docs/PANIC_AND_LOCKDOWN_POLICIES.md) | Incident response procedures and `panic-cli.js` operational controls |
| [Server Providers Guide](docs/SERVER_PROVIDERS.md) | Exaroton, Pterodactyl, AMP, Docker, and VPS auto-wake webhook integration |
| [Language Support](docs/LANGUAGE_SUPPORT.md) | 29 official Minecraft Bedrock Edition locale coverage details |
| [Privacy Policy](PRIVACY_POLICY.md) &amp; [Terms of Service](TERMS_OF_SERVICE.md) | Full beta legal documentation (`2026-12-28-beta-2`) |

---

<div align="center">

<img src="assets/logos/dm_crafts_logo.png" alt="DynaMint Crafts Logo" width="44" />

<sub>Copyright © DynaMint Crafts</sub>

</div>
