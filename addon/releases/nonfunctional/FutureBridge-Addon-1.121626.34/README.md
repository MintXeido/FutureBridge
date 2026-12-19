# FutureBridge Add-on 1.121626.34

Development preview for Bedrock Dedicated Server.

## Installation
1. Stop the server completely.
2. Extract this ZIP so that `manifest.json` is directly inside the `FutureBridge-Addon-1.121626.34` folder, with `scripts/main.js` inside its `scripts` subfolder.
3. Place that folder in the server's behavior_packs directory, or replace the files in the existing active pack folder while preserving the pack UUID.
4. Confirm the world's `world_behavior_packs.json` references header UUID `7d839e7c-7c37-47b0-9ed0-1fce6e9d07c2`.
5. Start the server and check for the version announcement, or use `!fb version`.

Do not activate duplicate copies of this pack. Back up the world before testing restoration. Snapshot restoration is not one-time/claimed yet, so repeated restoration can duplicate items.
