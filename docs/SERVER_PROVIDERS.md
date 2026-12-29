# FutureBridge — Provider-Agnostic Server Adapter Guide

FutureBridge is **not** locked to Exaroton. Any Minecraft Bedrock host that can send HTTP heartbeats and optionally receive a wake/sleep webhook can integrate with FutureBridge.

## Server Metadata (`fb_sten_servers`)
Each enrolled SPI server stores:
- `server_provider` (e.g. `exaroton`, `pterodactyl`, `amp`, `docker-local`, `self-hosted`, `vps`, `custom`).
- `mc_version` (e.g. `1.26.71.1`).
- `status`: `registered` | `pending_approval` | `online` | `starting` | `stopping` | `offline` | `suspended`.

## Wake / Sleep Webhook Contract
Set in your root `.env` (never committed to git, never inside MariaDB):
```env
FB_SERVER_WAKE_WEBHOOK_URL=https://your-orchestrator.example/futurebridge/power
FB_SERVER_WAKE_WEBHOOK_TOKEN=replace-with-random-bearer-secret
```

When a player enters an active portal targeting an `offline`/`starting` server (or an operator clicks **Wake** / **Sleep** in the Web Dashboard):
```json
POST <FB_SERVER_WAKE_WEBHOOK_URL>
Authorization: Bearer <FB_SERVER_WAKE_WEBHOOK_TOKEN>
Content-Type: application/json

{
  "serverId": "SurvivalServer",
  "action": "start",
  "requestedAtMs": 1797780000000
}
```

## Example Provider Adapters
| Provider | How to Wire Webhook |
| --- | --- |
| **Exaroton** | Small relay calls `POST https://api.exaroton.com/v1/servers/{id}/start/` or `/stop/`. |
| **Pterodactyl** | Relay calls `POST /api/client/servers/{id}/power` with `{ "signal": "start" | "stop" }`. |
| **CubeCoders AMP** | Relay calls AMP Core API `Start` / `Stop` endpoint. |
| **Docker / Self-Hosted VPS** | Host-side daemon (never mount `docker.sock` inside FutureBridge API or Web containers!) listens on localhost/VPN and runs `docker start <container>`. |
| **Always-On / Manual** | Leave `FB_SERVER_WAKE_WEBHOOK_URL` blank — FutureBridge tracks `starting` status and waits up to 90s for heartbeats. |
