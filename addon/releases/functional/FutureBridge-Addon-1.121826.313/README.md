# FutureBridge Add-on 1.121826.313

Preview build (manifest version `1.0.19`). Pack UUIDs are preserved (`7d839e7c-7c37-47b0-9ed0-1fce6e9d07c2`).

## Compatibility
- Requires **FutureBridge API 0.6.7** with dedicated `FB_USERNAME_HASH_KEY` and SPI enrollment endpoints.
- Bedrock Script API dependencies: `@minecraft/server 2.11.0`, `@minecraft/server-net 1.0.0-beta`, `@minecraft/server-ui 2.0.0`.
- Tested target engine: Bedrock Dedicated Server `1.26.71.1`.

## Identity & privacy contract (no XUID)
- Does **not** read, send, store, or rely on Minecraft XUIDs.
- Observes connected players directly through authenticated SPI API calls (`POST /v1/onboarding/observe` and `GET /v1/onboarding/session`) — host Docker log parsing is no longer required for onboarding.
- Uses opaque FutureBridge player UUIDs (created only after confirmed mandatory consent) for Player Cloud Data (`/v1/chests/:playerId`) and cooldown gating (`/v1/pcd/command/*`).
- Redacts raw Minecraft usernames from console logs (uses opaque `playerId` or runtime entity ID instead).
- Server-scoped username HMAC associations are computed by the API; the add-on does not hold the HMAC key.

## SPI enrollment and setup
- Operator command: `/futurebridge:setup`.
- Enter API base URL, stable server ID (e.g. `HubServer` or `SurvivalServer`), display name, and `SPI_ENROLLMENT_TOKEN`.
- Calls `POST /v1/spi/register`, persists only the server-specific token and server config in world dynamic properties (never the bootstrap enrollment token), then verifies with `GET /v1/spi/servers/{serverId}` and sends a heartbeat.
- After setup succeeds, already-online players are prompted for onboarding automatically.
- Re-running setup rotates the server token and invalidates the previous token.

## Onboarding, consent & visitor mode
- Unconfigured worlds never activate visitor mode, never show `In Visitor Mode`, and never open consent forms (even during an API outage).
- Configured servers keep unverified/unconsented players in best-effort visitor mode and show `In Visitor Mode` on the action bar.
- Duplicate-form guards prevent overlapping consent forms when join/spawn, setup completion, and `/futurebridge:consent` race.
- Reconnects always clear cached state and reverify consent against the API.
- Declining mandatory consent leaves the player in visitor mode and creates no persistent identity.
- Declining an optional agreement never revokes mandatory consent or returns the player to visitor mode.
- If the API returns HTTP `428 mandatory_consent_required` on any protected call, the add-on clears local consent state and fails closed.

## Changes in 1.121826.313 (vs 1.121826.312)
- Fixed malformed `manifest.json` (removed stray top-level `version`, synced `header.version` to `[1, 0, 19]`).
- Added duplicate-form and concurrent-onboarding guards (`onboardingInFlight`, `activeConsentPrompts`).
- Redacted raw `player.name` from all add-on log statements.
- Added fail-closed local consent invalidation on HTTP `428`.
- Added `session.playerId` check in `requireConsentedSession` and player validity checks across async UI/message calls.
- Preserved `onboarding_session_not_found` errors cleanly when retries exhaust.
- Replaced stale XUID documentation.
