# FutureBridge Add-on `1.121926.46` (manifest `1.0.38`)

Requires companion Resource Pack `FutureBridge-RP-1.121926.34` (`manifest 1.0.3`, UUID `f8a7c1d2-4e9b-4a3f-9d12-8b7c6e5f4a01`).

## Changes in `1.121926.46`
- **Fixed Stuck Sync Indicator:** Clears with non-empty marker `fb_sync_done` + 8s safety auto-clear timeout so the top-right blinking dot + `"Syncing..."` label always disappears immediately after sync finishes.
- **Sync Chat Messages Toggle (Default OFF):** Added **Enable/Disable Sync Messages** in **My Profile** (`/v1/ppi/sync-messages`).
- **Operator PCD Management Requests:** Owners see pending management requests inside **My Cloud** with **Approve Access** / **Decline**. Operators can send requests from **Manage PCD — Denied** or the web dashboard.
- **Server-Wide Cross-Messaging Toggle:** Added toggle inside **My API** (`/v1/api-admin/settings/cross-messaging`), enabled by default.
- **Localization & Cleaner Menus:** Grouped headers in `/pendashboard` & `/stendashboard`, using official `.lang` translation keys across all 29 Bedrock locales in RP `1.121926.34`.
