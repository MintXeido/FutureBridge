import { world, system, ItemStack, EnchantmentTypes, CommandPermissionLevel, CustomCommandParamType, CustomCommandStatus } from "@minecraft/server";
import { http, HttpRequest, HttpRequestMethod, HttpHeader } from "@minecraft/server-net";

// Docker Compose service DNS name; private to the Compose network.
const API_BASE = "http://futurebridge-api:3000";
const ADDON_VERSION = "1.121826.32";
const MANIFEST_VERSION = "1.0.11";
const PREFIX = "§b[FutureBridge]§r ";

function tell(player, message) {
  try { player.sendMessage(PREFIX + message); } catch {}
}

function logDiagnostic(message) {
  console.warn(`[FutureBridge Diagnostic] ${message}`);
}

function itemRecord(item, slot) {
  if (!item) return null;
  const record = { slot, typeId: item.typeId, amount: item.amount, state: {} };
  try { if (item.nameTag) record.state.nameTag = item.nameTag; } catch {}
  try {
    const durability = item.getComponent("minecraft:durability");
    if (durability) record.state.durability = { damage: durability.damage, maxDurability: durability.maxDurability };
  } catch (error) { record.stateWarnings = [...(record.stateWarnings || []), `durability-read:${error}`]; }
  try {
    if (typeof item.getLore === "function") {
      const lore = item.getLore();
      if (Array.isArray(lore) && lore.length) record.state.lore = lore;
    }
  } catch (error) { record.stateWarnings = [...(record.stateWarnings || []), `lore-read:${error}`]; }
  // Enchantment is an interface, not an importable runtime class. Serialize its type ID and level,
  // then resolve the type through EnchantmentTypes when restoring.
  try {
    const enchantable = item.getComponent("minecraft:enchantable");
    if (enchantable && typeof enchantable.getEnchantments === "function") {
      const enchantments = enchantable.getEnchantments().map((enchantment) => ({
        typeId: enchantment.type?.id,
        level: enchantment.level
      })).filter((enchantment) => typeof enchantment.typeId === "string" && Number.isInteger(enchantment.level));
      if (enchantments.length) record.state.enchantments = enchantments;
    }
  } catch (error) { record.stateWarnings = [...(record.stateWarnings || []), `enchantment-read:${error}`]; }
  // Written-book page/title/author data is not exposed through the supported ItemStack API here.
  if (item.typeId === "minecraft:written_book" || item.typeId === "minecraft:writable_book") {
    record.stateWarnings = [...(record.stateWarnings || []), "book-content-not-serialized; restore will be blocked to prevent silent content loss"];
  }
  // Container/custom add-on payloads are not assumed serializable. Flag known container components for diagnostics.
  try {
    const containerComponent = item.getComponent("minecraft:container");
    if (containerComponent) record.stateWarnings = [...(record.stateWarnings || []), "container-component-detected; nested contents are not serialized by this build"];
  } catch {}
  if (!Object.keys(record.state).length) delete record.state;
  return record;
}

function applyItemState(stack, state, label) {
  if (!state || typeof state !== "object") return;
  if (typeof state.nameTag === "string" && state.nameTag.length > 0) stack.nameTag = state.nameTag;
  if (Array.isArray(state.lore) && typeof stack.setLore === "function") stack.setLore(state.lore);
  if (state.durability && Number.isInteger(state.durability.damage)) {
    const durability = stack.getComponent("minecraft:durability");
    if (!durability) throw new Error(`${label} has durability data but the item does not expose a durability component`);
    if (state.durability.damage < 0 || state.durability.damage > durability.maxDurability) throw new Error(`${label} has out-of-range durability damage`);
    durability.damage = state.durability.damage;
  }
  if (Array.isArray(state.enchantments) && state.enchantments.length) {
    const enchantable = stack.getComponent("minecraft:enchantable");
    if (!enchantable) throw new Error(`${label} has enchantments but does not expose an enchantable component`);
    for (const saved of state.enchantments) {
      if (typeof saved.typeId !== "string" || !Number.isInteger(saved.level) || saved.level < 1) {
        throw new Error(`${label} has invalid enchantment data`);
      }
      const type = EnchantmentTypes.get(saved.typeId);
      if (!type) throw new Error(`${label} uses unavailable enchantment type ${saved.typeId}`);
      // The stable API accepts the Enchantment interface shape { type, level }; there is no Enchantment constructor export.
      enchantable.addEnchantment({ type, level: saved.level });
    }
  }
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
    notes: ["Development-only prototype snapshot", "Serializes supported custom names, durability, lore, and enchantments when exposed by the runtime", "Written/writable book contents, nested container contents, and arbitrary add-on-specific data are not yet serialized"]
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
      logDiagnostic(`Snapshot POST failed for player=${player.name}; HTTP=${postResponse.status}; body=${postResponse.body}`);
      return undefined;
    }
    let created;
    try { created = JSON.parse(postResponse.body); }
    catch { throw new Error(`POST returned invalid JSON: ${postResponse.body}`); }
    const snapshotId = created.id || created.snapshotId || created.snapshot?.id;
    if (!snapshotId) throw new Error(`POST succeeded but response had no snapshot ID: ${postResponse.body}`);
    console.warn(`[FutureBridge Snapshot] POST succeeded for player=${player.name}; restorationId=${snapshotId}; HTTP=${postResponse.status}; response=${postResponse.body}`);

    const getResponse = await getSnapshot(snapshotId);
    if (getResponse.status < 200 || getResponse.status >= 300) {
      logDiagnostic(`Snapshot GET verification failed for player=${player.name}; restorationId=${snapshotId}; HTTP=${getResponse.status}; body=${getResponse.body}`);
      return undefined;
    }
    const retrieved = JSON.parse(getResponse.body);
    const savedState = retrieved.state || retrieved.snapshot?.state || retrieved.data?.state || retrieved;
    if (!Array.isArray(savedState.inventory)) {
      logDiagnostic(`Snapshot GET response did not contain an inventory array for player=${player.name}; restorationId=${snapshotId}; body=${getResponse.body}`);
      return undefined;
    }
    const expectedCount = snapshot.inventory.length;
    const retrievedCount = savedState.inventory.length;
    if (expectedCount !== retrievedCount) {
      logDiagnostic(`Inventory entry count mismatch for player=${player.name}; restorationId=${snapshotId}; sent=${expectedCount}; retrieved=${retrievedCount}`);
      return undefined;
    }
    console.warn(`[FutureBridge Snapshot] GET verification succeeded for player=${player.name}; restorationId=${snapshotId}; inventoryEntries=${retrievedCount}; equipmentEntries=${Array.isArray(savedState.equipment) ? savedState.equipment.length : "unknown"}`);
    return snapshotId;
  } catch (error) {
    console.warn(`[FutureBridge Snapshot] POST/GET failed for player=${player.name}: ${error}`);
    return undefined;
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
  if (Array.isArray(record?.stateWarnings) && record.stateWarnings.some((warning) => String(warning).startsWith("book-content-not-serialized"))) {
    throw new Error(`${label} is a written/writable book whose page content is not serialized; restore blocked to prevent silent content loss`);
  }
  if (!record || typeof record.typeId !== "string" || !record.typeId.includes(":")) throw new Error(`${label} has an invalid typeId`);
  if (!Number.isInteger(record.amount) || record.amount < 1 || record.amount > 64) throw new Error(`${label} has invalid amount ${record.amount}; expected 1–64`);
  const stack = new ItemStack(record.typeId, record.amount);
  const state = record.state || (typeof record.nameTag === "string" ? { nameTag: record.nameTag } : {});
  applyItemState(stack, state, label);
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
    if (!snapshotId || snapshotId.length > 100) { logDiagnostic(`Restore rejected: invalid or missing snapshot ID for player=${player.name}`); return; }
    const emptyCheck = isInventoryAndEquipmentEmpty(player);
    if (!emptyCheck.empty) { logDiagnostic(`Restore blocked for player=${player.name}; reason=${emptyCheck.reason}`); return; }

    console.warn(`[FutureBridge Snapshot] Restore started for player=${player.name}; restorationId=${snapshotId}`);
    const response = await getSnapshot(snapshotId);
    if (response.status < 200 || response.status >= 300) {
      console.warn(`[FutureBridge Snapshot] Restore GET failed for player=${player.name}; restorationId=${snapshotId}; HTTP=${response.status}; body=${response.body}`);
      return;
    }
    const retrieved = JSON.parse(response.body);
    const ownerId = retrieved.playerId || retrieved.snapshot?.playerId || retrieved.data?.playerId;
    if (ownerId !== player.name) {
      console.warn(`[FutureBridge Snapshot] Restore owner mismatch; player=${player.name}; restorationId=${snapshotId}; owner=${ownerId}`);
      return;
    }
    const state = retrieved.state || retrieved.snapshot?.state || retrieved.data?.state || retrieved;
    const invComponent = player.getComponent("minecraft:inventory");
    if (!invComponent?.container) throw new Error("Inventory component/container unavailable");
    const plan = prepareRestorePlan(state, invComponent.container.size);

    const finalEmptyCheck = isInventoryAndEquipmentEmpty(player);
    if (!finalEmptyCheck.empty) { logDiagnostic(`Restore cancelled for player=${player.name}; restorationId=${snapshotId}; reason=${finalEmptyCheck.reason}`); return; }
    for (const entry of plan.inventoryPlan) invComponent.container.setItem(entry.slot, entry.stack);

    const equipmentComponent = player.getComponent("minecraft:equippable");
    if (plan.equipmentPlan.length > 0 && !equipmentComponent) throw new Error("Equipment component unavailable; inventory may already have been restored, but equipment was not");
    for (const entry of plan.equipmentPlan) equipmentComponent.setEquipment(entry.slot, entry.stack);

    console.warn(`[FutureBridge Snapshot] RESTORE TEST completed for ${player.name}; snapshotId=${snapshotId}; inventoryEntries=${plan.inventoryPlan.length}; equipmentEntries=${plan.equipmentPlan.length}`);
  } catch (error) {
    console.warn(`[FutureBridge Snapshot] Restore failed for player=${player.name}; restorationId=${snapshotId}; error=${error}`);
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
    permissionLevel: CommandPermissionLevel.Any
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
    permissionLevel: CommandPermissionLevel.Any
  }, (origin) => {
    const player = getPlayerFromOrigin(origin);
    const message = `FutureBridge ${ADDON_VERSION}. Commands: /futurebridge:version, /futurebridge:help, /futurebridge:store, /futurebridge:restore <snapshotId> (operator only).`;
    if (player) system.run(() => tell(player, message));
    return commandResult(message);
  });

  registry.registerCommand({
    name: "futurebridge:store",
    description: "Store a development snapshot of your current player data (operator only)",
    permissionLevel: CommandPermissionLevel.GameDirectors
  }, (origin) => {
    const player = getPlayerFromOrigin(origin);
    if (!player) return commandResult("FutureBridge store must be invoked by a player in-world.", false);
    system.run(() => {
      console.warn(`[FutureBridge] Store command processing; player=${player.name}; add-on=${ADDON_VERSION}`);
      void postAndVerifySnapshot(player).then((snapshotId) => {
        if (snapshotId) tell(player, "Player data stored successfully. The snapshot ID is available in the server logs.");
        else tell(player, "Player data could not be verified as stored. Check server logs.");
      });
    });
    console.warn(`[FutureBridge] Store command accepted for ${player.name}; add-on=${ADDON_VERSION}.`);
    return commandResult("FutureBridge: storage request accepted. See server logs for the snapshot ID.");
  });

  registry.registerCommand({
    name: "futurebridge:restore",
    description: "Restore a development snapshot (operator only)",
    permissionLevel: CommandPermissionLevel.GameDirectors,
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
      console.warn(`[FutureBridge] Restore command processing; player=${player.name}; restorationId=${snapshotId}; add-on=${ADDON_VERSION}`);
      void restoreSnapshot(player, snapshotId);
    });
    console.warn(`[FutureBridge] Restore command accepted for ${player.name}; add-on=${ADDON_VERSION}.`);
    return commandResult("FutureBridge: restoration request accepted. See server logs for diagnostic details.");
  });

  console.warn(`[FutureBridge] Custom commands registered for add-on ${ADDON_VERSION}.`);
});

world.afterEvents.playerSpawn.subscribe((event) => {
  if (!event.initialSpawn) return;
  const player = event.player;
  tell(player, `FutureBridge ${ADDON_VERSION} (manifest ${MANIFEST_VERSION}). Use /futurebridge:help for commands.`);
  system.runTimeout(() => { void postAndVerifySnapshot(player); }, 20);
});

console.warn(`[FutureBridge] Add-on ${ADDON_VERSION} (manifest ${MANIFEST_VERSION}) loaded. Custom names, durability, lore, and enchantments are serialized where supported; written-book contents, nested containers, and arbitrary add-on-specific data remain unsupported.`);
