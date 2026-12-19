import { world, system, ItemStack, CustomCommandPermissionLevel, CustomCommandParamType, CustomCommandStatus } from "@minecraft/server";
import { http, HttpRequest, HttpRequestMethod, HttpHeader } from "@minecraft/server-net";

// Docker Compose service DNS name; private to the Compose network.
const API_BASE = "http://futurebridge-api:3000";
const ADDON_VERSION = "1.121726.32";
const MANIFEST_VERSION = "1.0.5";
const PREFIX = "§b[FutureBridge]§r ";
const RESTORE_COMMAND = "!fb restore <snapshot-id>";

function tell(player, message) {
  try { player.sendMessage(PREFIX + message); } catch {}
}

function itemRecord(item, slot) {
  if (!item) return null;
  const record = { slot, typeId: item.typeId, amount: item.amount };
  try { if (item.nameTag) record.nameTag = item.nameTag; } catch {}
  return record;
}

function collectSnapshot(player) {
  const inventory = [];
  const equipment = [];
  const invComponent = player.getComponent("minecraft:inventory");
  if (!invComponent || !invComponent.container) throw new Error("Inventory component/container unavailable");
  const container = invComponent.container;
  for (let slot = 0; slot < container.size; slot++) {
    const record = itemRecord(container.getItem(slot), slot);
    if (record) inventory.push(record);
  }
  const equipmentComponent = player.getComponent("minecraft:equippable");
  if (equipmentComponent) {
    for (const slot of ["Head", "Chest", "Legs", "Feet", "Offhand"]) {
      try {
        const record = itemRecord(equipmentComponent.getEquipment(slot), slot);
        if (record) equipment.push(record);
      } catch (error) {
        console.warn(`[FutureBridge Snapshot] Could not read equipment slot ${slot}: ${error}`);
      }
    }
  }
  return {
    schemaVersion: 1,
    sourceServer: "unknown-test-server",
    capturedAt: new Date().toISOString(),
    playerName: player.name,
    inventory,
    equipment,
    notes: ["Development-only prototype snapshot", "Stores item type, amount, slot, and optional custom name only", "Does not preserve enchantments, durability, lore, or custom item data"]
  };
}

async function apiRequest(path, method, body = undefined) {
  const request = new HttpRequest(`${API_BASE}${path}`);
  request.method = method;
  request.headers = [new HttpHeader("Accept", "application/json")];
  if (body !== undefined) {
    request.headers.push(new HttpHeader("Content-Type", "application/json"));
    request.body = JSON.stringify(body);
  }
  request.timeout = 8;
  return await http.request(request);
}

async function getSnapshot(snapshotId) {
  return await apiRequest(`/v1/snapshots/${encodeURIComponent(snapshotId)}`, HttpRequestMethod.Get);
}

async function postAndVerifySnapshot(player) {
  try {
    const snapshot = collectSnapshot(player);
    const postResponse = await apiRequest("/v1/snapshots", HttpRequestMethod.Post, { playerId: player.name, state: snapshot });
    if (postResponse.status < 200 || postResponse.status >= 300) {
      tell(player, `Snapshot POST failed (HTTP ${postResponse.status}). Check server logs.`);
      console.warn(`[FutureBridge Snapshot] POST error HTTP ${postResponse.status}: ${postResponse.body}`);
      return;
    }
    let created;
    try { created = JSON.parse(postResponse.body); }
    catch { throw new Error(`POST returned invalid JSON: ${postResponse.body}`); }
    const snapshotId = created.id || created.snapshotId || created.snapshot?.id;
    if (!snapshotId) throw new Error(`POST succeeded but response had no snapshot ID: ${postResponse.body}`);
    tell(player, `Snapshot POST succeeded (HTTP ${postResponse.status}). ID: ${snapshotId}`);
    console.warn(`[FutureBridge Snapshot] POST succeeded for ${player.name}; ID=${snapshotId}; response=${postResponse.body}`);

    const getResponse = await getSnapshot(snapshotId);
    if (getResponse.status < 200 || getResponse.status >= 300) {
      tell(player, `Snapshot saved, but GET verification failed (HTTP ${getResponse.status}).`);
      console.warn(`[FutureBridge Snapshot] GET verification failed HTTP ${getResponse.status}: ${getResponse.body}`);
      return;
    }
    const retrieved = JSON.parse(getResponse.body);
    const savedState = retrieved.state || retrieved.snapshot?.state || retrieved.data?.state || retrieved;
    if (!Array.isArray(savedState.inventory)) {
      tell(player, "Snapshot saved and GET returned, but inventory data was not found.");
      console.warn(`[FutureBridge Snapshot] GET response did not contain an inventory array: ${getResponse.body}`);
      return;
    }
    const expectedCount = snapshot.inventory.length;
    const retrievedCount = savedState.inventory.length;
    if (expectedCount !== retrievedCount) {
      tell(player, `GET succeeded, but item-entry count differs: sent ${expectedCount}, retrieved ${retrievedCount}.`);
      console.warn(`[FutureBridge Snapshot] Inventory entry count mismatch; sent=${expectedCount}; retrieved=${retrievedCount}`);
      return;
    }
    tell(player, `GET verification succeeded: retrieved ${retrievedCount} inventory entries. No items changed.`);
    tell(player, `Manual restore test: empty inventory AND equipment safely, then run !fb restore ${snapshotId}`);
    console.warn(`[FutureBridge Snapshot] GET verification succeeded for ${player.name}; ID=${snapshotId}; inventoryEntries=${retrievedCount}; equipmentEntries=${Array.isArray(savedState.equipment) ? savedState.equipment.length : "unknown"}`);
  } catch (error) {
    tell(player, "Snapshot test failed during POST/GET. Check server logs.");
    console.warn(`[FutureBridge Snapshot] POST/GET failed for ${player.name}: ${error}`);
  }
}

function isInventoryAndEquipmentEmpty(player) {
  const invComponent = player.getComponent("minecraft:inventory");
  if (!invComponent?.container) throw new Error("Inventory component/container unavailable");
  const container = invComponent.container;
  for (let slot = 0; slot < container.size; slot++) {
    if (container.getItem(slot)) return { empty: false, reason: `inventory slot ${slot} is not empty` };
  }
  const equipment = player.getComponent("minecraft:equippable");
  if (equipment) {
    for (const slot of ["Head", "Chest", "Legs", "Feet", "Offhand"]) {
      if (equipment.getEquipment(slot)) return { empty: false, reason: `${slot} equipment slot is not empty` };
    }
  }
  return { empty: true };
}

function prepareItem(record, label) {
  if (!record || typeof record.typeId !== "string" || !record.typeId.includes(":")) throw new Error(`${label} has an invalid typeId`);
  if (!Number.isInteger(record.amount) || record.amount < 1 || record.amount > 64) throw new Error(`${label} has invalid amount ${record.amount}; expected 1–64`);
  const stack = new ItemStack(record.typeId, record.amount);
  if (typeof record.nameTag === "string" && record.nameTag.length > 0) stack.nameTag = record.nameTag;
  return stack;
}

function prepareRestorePlan(state, containerSize) {
  if (!state || !Array.isArray(state.inventory) || !Array.isArray(state.equipment)) throw new Error("Snapshot must contain inventory and equipment arrays");
  const usedInventorySlots = new Set();
  const inventoryPlan = state.inventory.map((record, index) => {
    const slot = record?.slot;
    if (!Number.isInteger(slot) || slot < 0 || slot >= containerSize) throw new Error(`Inventory entry ${index} has invalid slot ${slot}`);
    if (usedInventorySlots.has(slot)) throw new Error(`Snapshot repeats inventory slot ${slot}`);
    usedInventorySlots.add(slot);
    return { slot, stack: prepareItem(record, `Inventory entry ${index}`) };
  });
  const validEquipmentSlots = new Set(["Head", "Chest", "Legs", "Feet", "Offhand"]);
  const usedEquipmentSlots = new Set();
  const equipmentPlan = state.equipment.map((record, index) => {
    const slot = record?.slot;
    if (!validEquipmentSlots.has(slot)) throw new Error(`Equipment entry ${index} has invalid slot ${slot}`);
    if (usedEquipmentSlots.has(slot)) throw new Error(`Snapshot repeats equipment slot ${slot}`);
    usedEquipmentSlots.add(slot);
    return { slot, stack: prepareItem(record, `Equipment entry ${index}`) };
  });
  return { inventoryPlan, equipmentPlan };
}

async function restoreSnapshot(player, snapshotId) {
  try {
    if (!snapshotId || snapshotId.length > 100) { tell(player, `Usage: ${RESTORE_COMMAND}`); return; }
    const emptyCheck = isInventoryAndEquipmentEmpty(player);
    if (!emptyCheck.empty) { tell(player, `Restore blocked: ${emptyCheck.reason}. Empty inventory and equipment first.`); return; }

    tell(player, "Fetching snapshot and validating entries. Nothing will be written until validation passes.");
    const response = await getSnapshot(snapshotId);
    if (response.status < 200 || response.status >= 300) {
      tell(player, `Restore failed: snapshot GET returned HTTP ${response.status}.`);
      console.warn(`[FutureBridge Snapshot] Restore GET failed HTTP ${response.status}: ${response.body}`);
      return;
    }
    const retrieved = JSON.parse(response.body);
    const ownerId = retrieved.playerId || retrieved.snapshot?.playerId || retrieved.data?.playerId;
    if (ownerId !== player.name) {
      tell(player, `Restore blocked: snapshot owner does not match your player name (${player.name}).`);
      console.warn(`[FutureBridge Snapshot] Restore owner mismatch; player=${player.name}; owner=${ownerId}`);
      return;
    }
    const state = retrieved.state || retrieved.snapshot?.state || retrieved.data?.state || retrieved;
    const invComponent = player.getComponent("minecraft:inventory");
    if (!invComponent?.container) throw new Error("Inventory component/container unavailable");
    const plan = prepareRestorePlan(state, invComponent.container.size);

    const finalEmptyCheck = isInventoryAndEquipmentEmpty(player);
    if (!finalEmptyCheck.empty) { tell(player, `Restore cancelled: ${finalEmptyCheck.reason}.`); return; }
    for (const entry of plan.inventoryPlan) invComponent.container.setItem(entry.slot, entry.stack);

    const equipmentComponent = player.getComponent("minecraft:equippable");
    if (plan.equipmentPlan.length > 0 && !equipmentComponent) throw new Error("Equipment component unavailable; inventory may already have been restored, but equipment was not");
    for (const entry of plan.equipmentPlan) equipmentComponent.setEquipment(entry.slot, entry.stack);

    tell(player, `RESTORE TEST completed: placed ${plan.inventoryPlan.length} inventory entries and ${plan.equipmentPlan.length} equipment entries. Source items were not consumed.`);
    console.warn(`[FutureBridge Snapshot] RESTORE TEST completed for ${player.name}; snapshotId=${snapshotId}; inventoryEntries=${plan.inventoryPlan.length}; equipmentEntries=${plan.equipmentPlan.length}`);
  } catch (error) {
    tell(player, `Restore test failed: ${String(error).slice(0, 180)}. Check server logs.`);
    console.warn(`[FutureBridge Snapshot] Restore failed for ${player.name}: ${error}`);
  }
}

// Use stable Script API custom commands instead of chat interception.
// ChatSend before/after events are pre-release and are not guaranteed by @minecraft/server 2.11.0.
function getPlayerFromOrigin(origin) {
  const entity = origin?.sourceEntity;
  return entity && entity.typeId === "minecraft:player" ? entity : undefined;
}

function commandResult(message, success = true) {
  return {
    status: success ? CustomCommandStatus.Success : CustomCommandStatus.Failure,
    message
  };
}

system.beforeEvents.startup.subscribe((event) => {
  const registry = event.customCommandRegistry;

  registry.registerCommand({
    name: "futurebridge:version",
    description: "Show the installed FutureBridge add-on version",
    permissionLevel: CustomCommandPermissionLevel.Any
  }, (origin) => {
    const player = getPlayerFromOrigin(origin);
    const message = `FutureBridge ${ADDON_VERSION} (manifest ${MANIFEST_VERSION}).`;
    if (player) system.run(() => tell(player, message));
    console.warn(`[FutureBridge] Version command invoked; add-on=${ADDON_VERSION}; source=${origin.sourceType}`);
    return commandResult(message);
  });

  registry.registerCommand({
    name: "futurebridge:help",
    description: "Show FutureBridge development commands",
    permissionLevel: CustomCommandPermissionLevel.Any
  }, (origin) => {
    const player = getPlayerFromOrigin(origin);
    const message = `FutureBridge ${ADDON_VERSION}. Commands: /futurebridge:version, /futurebridge:help, /futurebridge:restore <snapshotId> (operator only).`;
    if (player) system.run(() => tell(player, message));
    return commandResult(message);
  });

  registry.registerCommand({
    name: "futurebridge:restore",
    description: "Restore a development snapshot (operator only)",
    permissionLevel: CustomCommandPermissionLevel.GameDirectors,
    mandatoryParameters: [{ type: CustomCommandParamType.String, name: "snapshotId" }]
  }, (origin, snapshotId) => {
    const player = getPlayerFromOrigin(origin);
    if (!player) {
      console.warn(`[FutureBridge] Restore command rejected: source is not a player.`);
      return commandResult("FutureBridge restore must be invoked by a player in-world.", false);
    }
    if (typeof snapshotId !== "string" || !/^[0-9a-f-]{1,100}$/i.test(snapshotId)) {
      return commandResult("Invalid snapshot ID format.", false);
    }
    system.run(() => {
      tell(player, `Restore command received by ${ADDON_VERSION}; checking inventory and snapshot...`);
      void restoreSnapshot(player, snapshotId);
    });
    console.warn(`[FutureBridge] Restore command accepted for ${player.name}; add-on=${ADDON_VERSION}.`);
    return commandResult("FutureBridge: restoration request accepted. Follow the private in-game status messages.");
  });

  console.warn(`[FutureBridge] Custom commands registered for add-on ${ADDON_VERSION}.`);
});

world.afterEvents.playerSpawn.subscribe((event) => {
  if (!event.initialSpawn) return;
  const player = event.player;
  tell(player, `Add-on active: ${ADDON_VERSION} (manifest ${MANIFEST_VERSION}). Use /futurebridge:version to verify or /futurebridge:help for commands.`);
  tell(player, "Reading inventory, saving a snapshot, then retrieving it. No items will be changed.");
  system.runTimeout(() => { void postAndVerifySnapshot(player); }, 20);
});

console.warn(`[FutureBridge] Add-on ${ADDON_VERSION} (manifest ${MANIFEST_VERSION}) loaded. POST/GET verification and manual restore test enabled.`);
