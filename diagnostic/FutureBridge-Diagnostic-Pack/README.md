# FutureBridge Diagnostic Behavior Pack

This is a minimal, non-destructive Script API diagnostic for the FutureBridge mock servers.

It checks whether the script can access a joining player's inventory component and equipment component, then reports slot counts in chat and the server log. It does **not** serialize, change, remove, or transfer any items, and it does not contact the FutureBridge HTTP API.

## Compatibility

- Target server reported by the project: Minecraft Bedrock Dedicated Server 1.26.71.1
- Script dependency: `@minecraft/server` 2.11.0 (stable)
- The pack has not been executed against your server from this environment. Treat the first server run as a compatibility test.

## Install into the Docker-mounted servers

1. Stop the containers from `~/FutureBridge`:

   ```sh
   docker compose stop
   ```

2. Back up both mounted server data directories before editing them:

   ```sh
   cd ~/FutureBridge
   STAMP=$(date +%Y%m%d-%H%M%S)
   mkdir -p "backups/$STAMP"
   ditto minecraft/<server-a> "backups/$STAMP/server-a"
   ditto minecraft/<server-b> "backups/$STAMP/server-b"
   ```

3. Copy the `FutureBridge_Diagnostic` folder into **each** server's shared behavior-pack directory:

   - `minecraft/<server-a>/behavior_packs/FutureBridge_Diagnostic/`
   - `minecraft/<server-b>/behavior_packs/FutureBridge_Diagnostic/`

   If a `behavior_packs` directory does not exist under the server data directory, create it. Keep `manifest.json` at the root of `FutureBridge_Diagnostic`.

4. Locate the active world folder for each server. It is under that server's `worlds/` directory and contains `level.dat`. In each active world's `world_behavior_packs.json`, append this entry to the existing JSON array, preserving all existing entries:

   ```json
   {
     "pack_id": "REPLACE_WITH_HEADER_UUID_FROM_MANIFEST",
     "version": [1, 0, 0]
   }
   ```

   Use the `header.uuid` value from that server's `FutureBridge_Diagnostic/manifest.json`. The two copies of this pack intentionally use the same UUID, so the same value works for both. Do not replace the existing JSON array or remove existing pack entries. If `world_behavior_packs.json` does not exist, create it as a JSON array containing only this object.

5. Start the servers and check logs:

   ```sh
   docker compose up -d
   docker compose logs --tail=150 <bedrock-server-a-service> <bedrock-server-b-service>
   ```

6. Join each server with a test player. On initial spawn, the player should see three `[FutureBridge Diagnostic]` messages. Logs should also contain `Script loaded` and a JSON summary for the joining player.

## Expected result

A successful diagnostic should report the inventory component as accessible, show the inventory container size and occupied-slot count, and report whether the equipment component is accessible. Test with some ordinary items and at least one armor item equipped so the counts are informative.

## Troubleshooting

- If the script does not load, check the server log for dependency/version, manifest, or syntax errors.
- If no chat message appears, verify the pack is present in the active world's `world_behavior_packs.json`, the JSON remains valid, and the server was restarted.
- Do not enable Beta APIs for this pack; it only declares the stable `@minecraft/server` dependency.
- Remove only this pack's entry from `world_behavior_packs.json` to disable it. Keep your existing pack entries untouched.
