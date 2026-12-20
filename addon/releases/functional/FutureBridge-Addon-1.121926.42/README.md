# FutureBridge Add-on `1.121926.42` (manifest `1.0.34`)

Requires companion Resource Pack `FutureBridge-RP-1.121926.32` (`manifest 1.0.1`, UUID `f8a7c1d2-4e9b-4a3f-9d12-8b7c6e5f4a01`).

## Changes in `1.121926.42`
- **My PCD Host Confirmation Uses FB Username:**
  - `Change PCD Name`, `Verify Current PIN`, `Enable/Disable Shared PCD`, and `Enable/Disable Operator Management` now prompt for **PCD Host's FutureBridge username** (`confirmHostFbUsername`) instead of Minecraft username.
- **Force Auto IF-Sync (Server Policy, Default ON):**
  - Added **Disable/Enable Force Auto IF-Sync** toggle inside `/futurebridge:stendashboard` → **My API**.
  - When enabled (default), manual `/futurebridge:store` and `/futurebridge:restore` are blocked for non-operators (operators keep access), Auto IF-Sync is forced ON in **My PPI**, and the setting syncs automatically across all enrolled servers.
  - When disabled, both players and operators may run `/futurebridge:store` and `/futurebridge:restore` and toggle Auto IF-Sync individually.
