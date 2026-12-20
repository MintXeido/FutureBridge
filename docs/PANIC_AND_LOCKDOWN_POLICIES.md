# FutureBridge — Panic & Lockdown Policies

FutureBridge distinguishes **operational instability** (**Panic Mode**) from **active security breaches** (**Lockdown Mode**).

## 1. Panic Policy (Stability / Outage Protection)
**When to activate:** Database latency spikes, API restarts, unexpected container crashes, or risk of losing connectivity during player sync.

**Behavior while `panic_mode = true`:**
- `/health` returns `status: "panic"` (HTTP `200`).
- `/v1/spi/servers/:serverId` and heartbeat return `panicMode: true`.
- Connected Bedrock servers **keep operators connected** to diagnose and **disconnect non-operators** with a clear maintenance notice so local inventories are never cleared or desynced.
- Operators can still inspect logs, back up MariaDB, check status, and lift Panic Mode cleanly once stable.

**How to toggle:**
- **Web Dashboard:** `/dashboard?tab=db` → **Activate Panic** / **Clear Panic**.
- **Terminal CLI (works even if Web/API is down):**
  ```bash
  docker exec futurebridge-api node api/src/panic-cli.js panic on
  docker exec futurebridge-api node api/src/panic-cli.js panic off
  ```

---

## 2. Lockdown Policy (Breach / Tampering Response)
**When to activate:** Suspected unauthorized database access, leaked server/admin credentials, mass brute-force spikes, or malicious traffic from a compromised Minecraft server.

**Behavior while `lockdown_mode = true`:**
- `/health` returns `status: "lockdown"`.
- **Automatically enforces:**
  - Freezes **ALL** global scopes (`PDS`, `PCD`, `PPI`, `SPI`).
  - Blocks chest merges and claims with `423 lockdown_active`.
  - Forces `force_auto_if_sync = true` and disables `shared_pcd_enabled = false`.
  - Clears all active player onboarding sessions (`DELETE FROM fb_onboarding`).
  - Disconnects non-operators on all servers; operators stay connected only for containment.
- **Lifting Lockdown requires API password confirmation** (Web Dashboard) or direct server terminal access (`panic-cli.js`).

**Recommended Post-Lockdown Checklist:**
1. Inspect `fb_audit_log` for anomalous events.
2. Revoke or blocklist any compromised SPI server in `/dashboard?tab=spi`.
3. Rotate API credentials & API key in `/dashboard?tab=account` (or `reset-admin-cli.js`).
4. If needed, run **Refactor IDs** on affected scopes (`PPI` / `PCD` / `PDS` / `SPI`) after unfreezing.
5. Take a clean MariaDB backup before lifting Lockdown.
6. Lift Lockdown:
   ```bash
   docker exec futurebridge-api node api/src/panic-cli.js lockdown off
   ```
   *(Re-enable Shared PCD manually only after verification.)*
