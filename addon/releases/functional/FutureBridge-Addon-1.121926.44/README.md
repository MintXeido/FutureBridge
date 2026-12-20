# FutureBridge Add-on `1.121926.44` (manifest `1.0.36`)

Requires companion Resource Pack `FutureBridge-RP-1.121926.33` (`manifest 1.0.2`, UUID `f8a7c1d2-4e9b-4a3f-9d12-8b7c6e5f4a01`).

## Changes in `1.121926.44`
- **SPI Revocation Handling:** If a previously enrolled server is revoked or blocklisted (`401`/`403`/`404`), clears saved credentials so `/futurebridge:setup` must be re-run and forces online players to rejoin.
- **Manual Pre-Created SPI Approval:** `/futurebridge:setup` detects pre-created `pending_approval` servers and opens **Confirm SPI Registration** requiring the one-time Approval Code from the Web Dashboard.
- **Server Provider & MC Version Metadata:** Optional `serverProvider` and `mcVersion` fields in `/futurebridge:setup`, reported on heartbeat and displayed in `/stendashboard`.
- **Panic & Lockdown Awareness:** Caches `panicMode` and `lockdownMode` from API profile checks; disconnects non-operators safely while keeping operators connected to diagnose.
