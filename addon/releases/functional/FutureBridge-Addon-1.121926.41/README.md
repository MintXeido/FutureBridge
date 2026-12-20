# FutureBridge Add-on `1.121926.41` (manifest `1.0.33`)

Requires companion Resource Pack `FutureBridge-RP-1.121926.32` (`manifest 1.0.1`, UUID `f8a7c1d2-4e9b-4a3f-9d12-8b7c6e5f4a01`).

## Changes in `1.121926.41`
- **Pool-Only Shared PCDs (Contributive Mode Set Aside):**
  - Removed the Pool vs Contributive mode picker and all per-player fair-share tracking UI.
  - Enabling sharing simply enables a **Shared Pool PCD** (no per-player item tracking or fair-share return on leave).
  - **Join Shared PCD** keeps the `/v1/pcd/join/preview` confirmation screen, the warning when switching from another shared PCD, and **Join & Keep Own PCD Dormant** / **Join & Merge Own PCD** (with permanent-pool merge warning).
  - Secondary users in **My PCD** keep **Own Dormant Entries**, optional **Merge My Dormant PCD** (`/v1/pcd/merge-own`), and **Leave Shared PCD**.
