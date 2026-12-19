# FutureBridge Add-on 1.121726.31

Development-only Bedrock behavior pack for FutureBridge snapshot POST/GET verification and guarded manual restoration.

- Add-on version: `1.121726.31` (Preview, take 1 for 2026-12-17)
- Minecraft manifest version: `1.0.5`
- Preserves the existing behavior-pack and script UUIDs.
- Fixes the chat event subscription to use `world.beforeEvents.chatSend`.
- Intercepts `!fb` commands so the command text and snapshot ID are not broadcast in public chat.
- If the chat event is unavailable, logs a warning rather than crashing during listener registration.

This is still a development test. Snapshot restoration is not one-time/claimed and can duplicate items if the same snapshot is restored repeatedly. Use a backed-up test world and nonvaluable items.
