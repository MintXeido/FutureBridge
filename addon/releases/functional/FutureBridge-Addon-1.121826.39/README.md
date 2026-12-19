# FutureBridge Add-on 1.121826.39

Preview build based on 1.121826.36. Pack UUIDs are preserved.

## SPI enrollment and setup
- Operator command: `/futurebridge:setup`.
- Enter the API base URL, stable server ID, display name, and API-side `SPI_ENROLLMENT_TOKEN`.
- The add-on calls `POST /v1/spi/register`, stores the returned server-specific token plus API/server settings in world dynamic properties, then verifies it with `GET /v1/spi/servers/{serverId}` and sends a heartbeat.
- The enrollment token is used for registration only and is not persisted by the add-on.
- On startup and periodically, the add-on verifies its saved server token. Consent onboarding and Player Cloud Data operations remain disabled until verification succeeds.
- Re-running setup for an already-registered server rotates its API token and invalidates the previous token. Do not repeat setup unless you intend to re-enroll/rotate credentials.
- Use HTTPS for a remotely hosted API. HTTP should be limited to trusted local development networks.

## Existing behavior retained
- `/futurebridge:consent` to review and accept the current mandatory agreement.
- First-join consent onboarding via API-provided active agreement.
- Consent status checked before protected PCD operations.
- PCD routes use the XUID returned by the trusted onboarding session rather than the display name.
- Shared 10-second per-player cooldown for store/restore, enforced by the API gate.
- Cloud chest merge/claim/complete/release flow and supported item metadata serialization.
- Visitor restrictions remain best-effort and depend on exposed Bedrock Script API events.

## Important limitations
- This is a preview. Visitor restrictions do not guarantee fixed health/hunger or prevent every possible inventory/progression action.
- The onboarding session lookup is name-based because the add-on runtime does not expose XUID directly. Restrict API access to trusted server networks until stronger session proof is implemented.
- The server token is stored in world dynamic properties. This is persistent configuration, not a hardware-backed secret vault; protect world backups and operator access.
- The setup form displays the enrollment token in its text field while entered. Only run setup as a trusted operator, and never share screenshots/logs containing credentials.
- Test with disposable items and both servers before trusting valuable items.

## Requirements
- FutureBridge API 0.6.4 with SPI enrollment endpoints.
- Bedrock Script API modules matching the manifest dependencies.
- Configure each server separately, using its own stable server ID and the API's enrollment token.


## 1.121826.39 fixes
- Defers world dynamic-property reads until after early execution.
- Uses the current ModalFormData.textField options object shape for default values.
- Does not apply visitor interaction restrictions until server setup credentials have been saved.
