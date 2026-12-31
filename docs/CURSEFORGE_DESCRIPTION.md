<p align="center">
  <img src="https://raw.githubusercontent.com/MintXeido/FutureBridge/main/assets/logos/fb_logo.png" alt="FutureBridge Logo" width="88" />
</p>

<h1 align="center">FutureBridge</h1>

<p align="center">
  <strong>Cross-server player identity, consent-gated onboarding, Player Cloud Data (PCD), and animated cross-server portals for Minecraft Bedrock Dedicated Servers.</strong>
</p>

<p align="center">
  <em>Connect your Hub, Survival, and Creative Bedrock worlds into one seamless network—with privacy built in from day one.</em>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Status-Pre--Release_(Not_Production)-d97706?style=flat-square" alt="Status: Pre-Release (Not Production)" />
  <img src="https://img.shields.io/badge/API-v0.9.19-26a69a?style=flat-square" alt="API v0.9.19" />
  <img src="https://img.shields.io/badge/Behavior_Pack-1.121926.64-2ec4b6?style=flat-square" alt="Behavior Pack 1.121926.64" />
  <img src="https://img.shields.io/badge/Resource_Pack-1.121926.48-2ec4b6?style=flat-square" alt="Resource Pack 1.121926.48" />
  <img src="https://img.shields.io/badge/Minecraft_Bedrock-1.26.0%2B-3c8527?style=flat-square" alt="Minecraft Bedrock 1.26.0+" />
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Node.js-22-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 22" />
  <img src="https://img.shields.io/badge/MariaDB-11.4-003545?style=flat-square&logo=mariadb&logoColor=white" alt="MariaDB 11.4" />
  <img src="https://img.shields.io/badge/PHP-8.3_(Optional_Dashboard)-777bb4?style=flat-square&logo=php&logoColor=white" alt="PHP 8.3 Optional Dashboard" />
  <img src="https://img.shields.io/badge/Locales-29_Bedrock_Languages-0284c7?style=flat-square" alt="29 Bedrock Locales" />
  <img src="https://img.shields.io/badge/License-GPL--3.0-1f6feb?style=flat-square" alt="License: GPL-3.0" />
</p>

---

> **⚠️ Pre-Release Warning — Not Ready for Production**
>
> FutureBridge is currently under active development and **is not yet ready for production use**. Features, commands, and database schemas may change without notice, and the project **still requires further security hardening, audits, and revisions** before being deployed on live public servers. Use only in isolated testing environments and maintain regular MariaDB and world backups.

---

## Why Choose FutureBridge?

Running multiple **Minecraft Bedrock Dedicated Servers (BDS)** shouldn't mean splitting your community into disconnected islands. **FutureBridge** links your servers together through a self-hosted **Node.js 22 + MariaDB 11.4 Web API** so players can walk through custom-built quartz portals between worlds—bringing their inventory, armor, enchantments, books, shulker boxes, XP, and player state right along with them.

| Highlight | What You Get |
| :--- | :--- |
| **Privacy-First Identity** | Opaque UUID **FutureBridge Player IDs (`fb_ppi`)** and domain-separated keyed HMAC-SHA-256 lookup digests—**zero raw Minecraft XUIDs** and **zero raw Minecraft usernames** in MariaDB. |
| **Player Cloud Data (PCD) & Auto IF-Sync** | Synchronizes inventory, hotbar, armor, offhand, enchantments, custom names/lore, writable & signed books, bundle/shulker contents, health, hunger, saturation, XP, active effects, tags, selected slot, and gamemode (`Survival`, `Creative`, `Adventure`, `Spectator`). |
| **Personal & Shared Pool Clouds** | Players can keep a personal Cloud or team up in a PIN-protected **Shared Pool Cloud** with Recovery Codes and optional dormant-cloud merging. |
| **Animated Cross-Server Portals** | Build custom quartz frames from **4×5 up to 23×23** (no item frames required) with color-coded flat animated planes, 5-second countdown protection, and automatic pre-transfer sync. |
| **Consent-Gated Onboarding** | Mandatory and optional consent documents are tracked and versioned independently. Declining updated mandatory terms keeps players in **Visitor Mode** for protected services while leaving `/pen` (`/futurebridge:pen`) and privacy/deletion controls accessible. Unconfigured servers never block gameplay. |
| **Built-In Safety & Auto-Wake** | API outage protection, **Panic Mode**, **Lockdown Mode**, and provider-agnostic server auto-wake webhooks (Exaroton, Pterodactyl, AMP, Docker, or VPS). |

---

## Current Verified Component Versions

| Component | Version | Notes |
| :--- | :--- | :--- |
| **Behavior Pack (BP)** | `1.121926.64` | Manifest `1.0.56`, `min_engine_version` `1.26.0`, `@minecraft/server` `2.13.0-beta` |
| **Resource Pack (RP)** | `1.121926.48` | Manifest `1.0.17`, `min_engine_version` `1.26.0`, flat portals, HUD indicators, **29 locales** |
| **FutureBridge API** | `0.9.19` | Node.js 22 + MariaDB 11.4, **Communal** & **Individual (`PEN` + `STEN`)** database modes |
| **Web Dashboard** *(optional)* | `PHP 8.3` | Docker Compose `--profile web`, Mentha UX redesign, zero direct database access (English-only in beta) |

---

## Working with the FutureBridge BP & RP Add-Ons

### 1. Server Requirements

FutureBridge requires a **Minecraft Bedrock Dedicated Server (BDS)** running **`1.26.0` or newer** with Script API Beta modules enabled.

The Behavior Pack (`FutureBridge-Addon-1.121926.64`) depends on the following Bedrock Script API modules:
- `@minecraft/server` (`2.13.0-beta`)
- `@minecraft/server-net` (`1.0.0-beta`) — required for HTTP communication with the FutureBridge API
- `@minecraft/server-ui` (`2.0.0`) — required for in-game forms and dashboards
- `@minecraft/server-admin` (`1.0.0-beta`) — required for cross-server `transferPlayer` calls

Make sure `@minecraft/server-net` and `@minecraft/server-admin` are explicitly permitted in your Bedrock Dedicated Server's `config/default/permissions.json`:

```json
{
  "allowed_modules": [
    "@minecraft/server-gametest",
    "@minecraft/server",
    "@minecraft/server-ui",
    "@minecraft/server-admin",
    "@minecraft/server-editor",
    "@minecraft/server-net"
  ]
}
```

### 2. Installing the Behavior Pack & Resource Pack

1. **Stop your Bedrock Dedicated Server completely** before installing or updating packs.
2. Copy the Behavior Pack (`FutureBridge-Addon-1.121926.64`) into your server's `behavior_packs/` directory and activate it in `worlds/<world_name>/world_behavior_packs.json`.
3. Copy the companion Resource Pack (`FutureBridge-RP-1.121926.48`) into your server's `resource_packs/` directory and activate it in `worlds/<world_name>/world_resource_packs.json`.
   - The Behavior Pack explicitly depends on the Resource Pack (`f8a7c1d2-4e9b-4a3f-9d12-8b7c6e5f4a01`, version `1.0.17`), so both packs must be installed together.
4. Start your Bedrock Dedicated Server and verify in the console that FutureBridge loaded cleanly, or run `/futurebridge:version` in-game.

> **🛑 Pack Swap Safety Warning**
>
> **Always stop your Bedrock Dedicated Server(s) completely** before swapping, upgrading, or removing FutureBridge Behavior or Resource Packs. Never hot-swap pack folders on a running server. If you are also upgrading the FutureBridge API, always back up MariaDB before applying schema migrations.

### 3. In-Game Commands

All commands are registered under the `futurebridge:` namespace. In-game, players and operators use **`/pen`** (`/futurebridge:pen`), **`/sten`** (`/futurebridge:sten`), and **`/ctp`** (`/futurebridge:ctp`) directly:

| Command | Permission | Description |
| :--- | :--- | :--- |
| `/futurebridge:setup` | Operator | Opens the 2-mode **SPI Setup** wizard (**S-to-A Setup** or **A-to-S Setup**) to enroll this Bedrock server with your FutureBridge API. |
| `/pen` (`/futurebridge:pen`) | All Players | Opens the player identity, privacy, and Cloud dashboard (**My Profile**, **My Cloud**, **Join Cloud**, **Recover**). |
| `/sten` (`/futurebridge:sten`) | Operator | Opens the operator SPI/STEN dashboard (enrolled servers, transfer host/port setup, enrollment verification, and **My API**). |
| `/futurebridge:store` | All Players\* | Manually uploads inventory and equipment to Player Cloud Data. *(Disabled for non-operators while **Force Auto IF-Sync** is enabled; operators retain access.)* |
| `/futurebridge:restore` | All Players\* | Manually restores available entries from Player Cloud Data. *(Disabled for non-operators while **Force Auto IF-Sync** is enabled; operators retain access.)* |
| `/futurebridge:consent` | All Players | Reviews or accepts the active mandatory FutureBridge consent notice. |
| `/ctp` (`/futurebridge:ctp`) | Operator | Cross-server teleport (`/ctp <victim> <dest\|x y z> [server\|@h\|@d]`). Run without arguments to open a form. |
| `/futurebridge:version` | All Players | Displays the installed FutureBridge add-on and manifest version. |
| `/futurebridge:help` | All Players | Lists available FutureBridge commands in chat. |

### 4. Player Dashboard UX (`/pen` / `/futurebridge:pen`)

In player-facing forms, FutureBridge uses approachable names for underlying system concepts:

- **My Profile** *(My PPI)* — View your FutureBridge identity summary, set or change your FutureBridge username, request a 12-hour data export link, request or cancel 24-hour account deletion, toggle **Auto IF-Sync**, toggle **Cross-Messaging** (relays chat automatically across portal-linked servers via Bedrock chat events using an ephemeral 2-minute buffer), and toggle opt-in **Operator Management** (disabled by default).
- **My Cloud** *(My PCD)* — View your **Primary User** or **Secondary User** role and total member count. Primary owners can run Quick Setup, rename their Cloud, change their 4-digit PIN, regenerate their **Recovery Code**, enable/disable Shared Pool Cloud, manage shared/blocked members, and toggle opt-in Operator Management. Secondary users can view dormant entries, merge their own dormant Cloud, or leave a shared Cloud.
- **Join Cloud** *(Join PCD)* — Enter a host's FutureBridge username, Cloud name, and 4-digit PIN to preview and join a shared Pool Cloud, either keeping your own Cloud dormant until you leave or permanently merging it into the shared pool.
- **Recover** — Recover Cloud ownership using your **Recovery Code**, FutureBridge username, and Cloud name (no PIN required), then set a new 4-digit PIN.

### 5. Building & Pairing Cross-Server Portals

1. Build a vertical rectangular frame from **4×5 minimum up to 23×23 maximum** using any quartz block variant (`quartz_block`, `smooth_quartz`, `chiseled_quartz_block`, `quartz_bricks`, or `quartz_pillar`) with a hollow interior from **2×3** up to **21×21** (like Nether portals). **No item frames are required.**
2. As an **operator**, right-click the quartz frame with **Flint & Steel** to open the **Link FutureBridge Portal** form and select a registered target server.
3. The portal enters `pending_pair` state until an operator on the partner server builds a reciprocal quartz portal (`4×5` to `23×23`) targeting your server back.
4. Once paired, both portals ignite automatically with flat 2px-thick animated portal planes in a shared deterministic color (`cyan`, `emerald`, `amber`, `rose`, `violet`, or `azure`). Breaking either portal extinguishes its partner automatically.
5. **Traveling through a portal:** Stand inside an active portal for a **5-second hotbar countdown** (step out to cancel). Before transferring, FutureBridge runs a locked, verified `fsync` state upload and queues a portal arrival so you spawn centered inside the destination portal with a **10-second arrival grace** to prevent teleport loops.

### 6. HUD Syncing Indicator & 29 Supported Locales

- **HUD Indicators (`ui/hud_screen.json`):** The Resource Pack displays a subtle blinking light-blue **Syncing** dot in the top-right corner during automatic I-Sync / F-Sync operations (eliminating routine chat clutter) and a blinking red **Sync Error** indicator if a sync fails.
- **Localization:** FutureBridge Resource Pack `1.121926.48` ships with all **29 official Minecraft Bedrock Edition locales** (`en_US`, `en_GB`, `es_ES`, `es_MX`, `pt_PT`, `pt_BR`, `fr_FR`, `fr_CA`, `de_DE`, `nl_NL`, `da_DK`, `fi_FI`, `nb_NO`, `sv_SE`, `bg_BG`, `cs_CZ`, `el_GR`, `hu_HU`, `it_IT`, `pl_PL`, `ru_RU`, `sk_SK`, `tr_TR`, `uk_UA`, `id_ID`, `ja_JP`, `ko_KR`, `zh_CN`, `zh_TW`). Unsupported regional variants fall back automatically to their nearest base locale in the Minecraft client.

---

## Navigating the FutureBridge Web API & Optional Web Dashboard

### 1. Deploying the API & MariaDB with Docker Compose

FutureBridge runs on **Node.js 22** (`futurebridge-api`, port `3000`) and **MariaDB 11.4** (`futurebridge-mariadb`, bound locally to `127.0.0.1:3306`).

1. Configure your root `.env` file with your own generated secrets (such as `MARIADB_PASSWORD`, `MARIADB_ROOT_PASSWORD`, `FB_USERNAME_HASH_KEY`, `STEN_ADMIN_TOKEN`, `SPI_ENROLLMENT_TOKEN`, and `LAN_IP`). **Never commit `.env` or share real secrets.**
2. Start the core stack:
   ```bash
   docker compose up -d
   ```
3. To include the **optional PHP 8.3 Web Dashboard** (bound locally to `127.0.0.1:8089` and proxied through the API):
   ```bash
   docker compose --profile web up -d
   ```

> **🔒 Security Note:** The PHP Web Dashboard has **zero direct database access**—it communicates exclusively with `futurebridge-api` over the internal Docker network using strict CSRF protection, `HttpOnly`/`SameSite=Lax` sessions, and `default-src 'self'` CSP headers.

### 2. First-Time API Setup (`/setup`): Communal vs. Individual Architecture

Open `<your-api-url>/setup` in your browser to choose your MariaDB architecture before enrolling servers. This choice is **permanently locked** after setup (it can only be unlocked via Factory Reset with architecture unlock or `node api/src/reset-admin-cli.js --unlock-architecture`):

| Architecture Mode | Layout | Best For |
| :--- | :--- | :--- |
| **Communal** *(default)* | Single MariaDB database containing both **PEN** and **STEN** tables. | Simplest setup and lowest RAM footprint. |
| **Individual** *(dual-DB)* | Two separate MariaDB databases with **zero cross-database foreign keys**: **PEN** (`futurebridge_pen`, 19 player/cloud/consent tables) and **STEN** (`futurebridge_sten`, 13 server/portal/admin/audit tables). | Strict logical isolation between player data (`PEN`) and server/operator infrastructure (`STEN`). |

For direct database inspection, keep MariaDB bound to `127.0.0.1:3306` and connect with **DBeaver over an SSH tunnel** (`ssh -L 3307:127.0.0.1:3306 <user>@<vps-host>`). An optional web console (`<your-api-url>/db` via Adminer) is disabled by default and can be enabled behind HTTPS/basic auth with `FB_DB_ADMINER_ENABLED=true docker compose --profile web --profile db-console up -d`.

### 3. Enrolling a Bedrock Server with the API (`/futurebridge:setup`)

Once the API is running, join your Bedrock server as an operator and run `/futurebridge:setup`. Choose one of two enrollment flows:

1. **S-to-A Setup (Server to API):**
   - Enter your **API base URL** (for example, `https://api.example.com`), a stable **Server ID** (such as `HubServer` or `SurvivalServer`), **Server display name**, optional **Server provider** and **Minecraft version**, and whether to designate this server as the **Home Server** (only one allowed).
   - If the server is allowlisted, it auto-approves immediately. Otherwise, FutureBridge creates a **5-minute pending request** and auto-polls until you approve it in the Web Dashboard (**SPI → Requests**) or via terminal CLI:
     ```bash
     docker exec futurebridge-api node api/src/spi-cli.js list
     docker exec futurebridge-api node api/src/spi-cli.js approve <requestId>
     ```
2. **A-to-S Setup (API to Server):**
   - Pre-create a server entry in the Web Dashboard (**SPI → Requests**) to generate a one-time **Enrollment Token** (no expiration; automatically deleted upon redemption).
   - In-game, run `/futurebridge:setup` → **A-to-S Setup**, paste your **API base URL** and **Enrollment Token**, and the server enrolls immediately.

After enrollment, configure each server's public **transfer hostname and port** in `/sten` (`/futurebridge:sten`) or the Web Dashboard so cross-server portals can transfer players cleanly.

### 4. Using the Optional Web Dashboard (Mentha UX)

When running with `--profile web`, navigate to:

- **`/setup`** — 6-step Mentha UX API Setup Wizard for initial PEN/STEN database architecture selection and admin bootstrap.
- **`/register`** — First-time API admin account registration (or register in-game via `/sten` / `/futurebridge:sten` → **My API**).
- **`/login`** — Sign in with your API Admin Username (or API Key) and Password.
- **`/dashboard`** — Redesigned **Mentha UX** operator interface with a **Light Botanical / Dark Mentha Charcoal** theme switcher, opt-in custom cursor toggle, accessible frameless confirmation modal, strict `default-src 'self'` CSP (zero inline styles/scripts, zero external CDNs), and a mobile-responsive drawer across 8 tabs (**Overview**, **Database**, **SPI**, **Portals**, **Messages**, **PPI**, **PCD**, **API Account**):
  - **PPI & PCD:** Searchable lists of opted-in profiles and Cloud containers (requires player opt-in `allow_op_management` for operator interventions).
  - **SPI:** Server metadata (provider, Minecraft version, online/offline status), allowlist/blocklist controls, pending S-to-A approvals, A-to-S token pre-creation, and access revocation.
  - **Database & Safety:** Architecture status, **Force Auto IF-Sync** toggle, global freezes (`PDS`/`PCD`/`PPI`/`SPI`), **Panic Mode**, and **Lockdown Mode**.
  - **API Account:** Credential and API key rotation (also manageable from the terminal via `reset-admin-cli.js`).

### 5. Safety Controls: Outage Protection, Panic, Lockdown & Auto-Wake

- **API Outage Protection:** If an enrolled Bedrock server loses connectivity to `futurebridge-api`, non-operators are automatically disconnected with a safety notice to protect their Player Cloud Data from desync or loss, while operators remain connected with a warning.
- **Panic Mode (Stability / Outage):** Toggle in `/dashboard?tab=db` or via `docker exec futurebridge-api node api/src/panic-cli.js panic on|off`. Keeps operators online to diagnose and back up MariaDB while safely disconnecting non-operators.
- **Lockdown Mode (Security Breach / Tampering):** Toggle in `/dashboard?tab=db` or via `panic-cli.js lockdown on|off`. Freezes all global scopes (`PDS`, `PCD`, `PPI`, `SPI`), blocks Cloud merges/claims (`423 lockdown_active`), forces `force_auto_if_sync = true`, disables Shared PCD, clears active onboarding sessions, and disconnects non-operators. Lifting Lockdown requires API password verification or direct terminal access.
- **Provider-Agnostic Auto-Wake Webhooks:** Entering a portal to an `offline` or `starting` server triggers `POST /v1/portals/wake` and an optional outbound webhook (`FB_SERVER_WAKE_WEBHOOK_URL` + `FB_SERVER_WAKE_WEBHOOK_TOKEN`), showing players a waiting countdown of up to 90 seconds and transferring them automatically once the destination server reports `online`. Works with Exaroton, Pterodactyl, CubeCoders AMP, Docker, or custom VPS relays.

---

## Links & Support

- **GitHub Repository:** [MintXeido/FutureBridge](https://github.com/MintXeido/FutureBridge)
- **Bug Reports & Feature Requests:** [GitHub Issues](https://github.com/MintXeido/FutureBridge/issues)
- **Architecture & Sync Design:** [Player State Sync Architecture](https://github.com/MintXeido/FutureBridge/blob/main/docs/Player-State-Sync-Architecture.md)
- **Incident Response:** [Panic & Lockdown Policies](https://github.com/MintXeido/FutureBridge/blob/main/docs/PANIC_AND_LOCKDOWN_POLICIES.md)
- **Server Hosting Adapters:** [Provider-Agnostic Server Adapter Guide](https://github.com/MintXeido/FutureBridge/blob/main/docs/SERVER_PROVIDERS.md)
- **Localization:** [Language Support (29 Bedrock Locales)](https://github.com/MintXeido/FutureBridge/blob/main/docs/LANGUAGE_SUPPORT.md)
- **Legal (Beta):** [Privacy Policy](https://github.com/MintXeido/FutureBridge/blob/main/PRIVACY_POLICY.md) | [Terms of Service](https://github.com/MintXeido/FutureBridge/blob/main/TERMS_OF_SERVICE.md)

---

<p align="center">
  <img src="https://raw.githubusercontent.com/MintXeido/FutureBridge/main/assets/logos/dm_crafts_logo.png" alt="DynaMint Crafts Logo" width="44" />
  <br />
  <sub>Copyright © DynaMint Crafts</sub>
</p>
