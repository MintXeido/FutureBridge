# FutureBridge Add-on 1.121826.37

Preview build based on 1.121826.34. Pack UUIDs are preserved.

## Added
- `/futurebridge:consent` to review and accept the current mandatory agreement.
- First-join consent onboarding via API-provided active agreement.
- Consent status checked before protected PCD operations.
- PCD routes use the XUID returned by the trusted onboarding session rather than the display name.
- Shared 10-second per-player cooldown for store/restore, enforced both in the add-on and by MariaDB-backed API gate across participating servers.
- API operation lock prevents overlapping store/restore operations for the same player.
- Visitor restrictions attempt to block block breaking/placing, item use, and player interactions until consent is accepted.

## Existing PCD behavior retained
Cloud chest merge/claim/complete/release flow, supported item metadata, inventory/equipment delivery, and version/help commands are retained from 1.121826.34.

## Important limitations
- This is a preview. Visitor restrictions are best-effort and depend on the events exposed by the installed Bedrock Script API; they do not guarantee fixed health/hunger or prevent every possible inventory/progression action.
- The onboarding session lookup is name-based because the add-on runtime does not expose XUID directly. Restrict API port 3000 to trusted host/server access. Do not expose this prototype to untrusted networks until stronger session proof is implemented.
- API outages fail closed for PCD operations. Existing in-world actions may not all be frozen by visitor restrictions.
- Test with disposable items and both servers before trusting valuable items.

## API requirement
Install FutureBridge API 0.6.0 first, then install this behavior pack on both participating servers. Ensure `SERVER_ID`/bridge container naming is consistent with your environment. The API is expected at `http://futurebridge-api:3000` inside Docker.


Patch 1.121826.37: retries temporary `onboarding_session_not_found` responses up to five attempts, spaced 1.5 seconds apart. API 0.6.1 bridge suppresses duplicate log events for 3 seconds only, so reconnects create fresh onboarding sessions.
