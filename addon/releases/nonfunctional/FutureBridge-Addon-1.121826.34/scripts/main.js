import { world, system, ItemStack, EnchantmentTypes, CommandPermissionLevel, CustomCommandParamType, CustomCommandStatus } from "@minecraft/server";
import { http, HttpRequest, HttpRequestMethod, HttpHeader } from "@minecraft/server-net";

const API_BASE = "http://futurebridge-api:3000";
const ADDON_VERSION = "1.121826.34";
const MANIFEST_VERSION = "1.0.13";
const PREFIX = "§b[FutureBridge]§r ";
const CLAIM_LEASE_MS = 120000;

function tell(player, message) { try { player.sendMessage(PREFIX + message); } catch {} }
function logDiagnostic(message) { console.warn(`[FutureBridge Diagnostic] ${message}`); }

function itemRecord(item, slot) {
  if (!item) return null;
  const record = { slot, typeId: item.typeId, amount: item.amount, state: {} };
  try { if (item.nameTag) record.state.nameTag = item.nameTag; } catch {}
  try {
    const durability = item.getComponent("minecraft:durability");
    if (durability) record.state.durability = { damage: durability.damage, maxDurability: durability.maxDurability };
  } catch (error) { record.stateWarnings = [...(record.stateWarnings || []), `durability-read:${error}`]; }
  try {
    const lore = typeof item.getLore === "function" ? item.getLore() : [];
    if (Array.isArray(lore) && lore.length) record.state.lore = lore;
  } catch (error) { record.stateWarnings = [...(record.stateWarnings || []), `lore-read:${error}`]; }
  try {
    const enchantable = item.getComponent("minecraft:enchantable");
    if (enchantable && typeof enchantable.getEnchantments === "function") {
      const enchantments = enchantable.getEnchantments().map(enchantment => ({ typeId: enchantment.type?.id, level: enchantment.level }))
        .filter(enchantment => typeof enchantment.typeId === "string" && Number.isInteger(enchantment.level));
      if (enchantments.length) record.state.enchantments = enchantments;
    }
  } catch (error) { record.stateWarnings = [...(record.stateWarnings || []), `enchantment-read:${error}`]; }
  if (item.typeId === "minecraft:written_book" || item.typeId === "minecraft:writable_book") {
    record.stateWarnings = [...(record.stateWarnings || []), "book-content-not-serialized; book page content is not exposed by this build"];
  }
  try {
    if (item.getComponent("minecraft:container")) record.stateWarnings = [...(record.stateWarnings || []), "container-component-detected; nested contents are not serialized by this build"];
  } catch {}
  if (!Object.keys(record.state).length) delete record.state;
  return record;
}

function applyItemState(stack, state, label) {
  if (!state || typeof state !== "object") return;
  if (typeof state.nameTag === "string" && state.nameTag.length) stack.nameTag = state.nameTag;
  if (Array.isArray(state.lore) && typeof stack.setLore === "function") stack.setLore(state.lore);
  if (state.durability && Number.isInteger(state.durability.damage)) {
    const durability = stack.getComponent("minecraft:durability");
    if (!durability) throw new Error(`${label} has durability data but no durability component`);
    if (state.durability.damage < 0 || state.durability.damage > durability.maxDurability) throw new Error(`${label} has out-of-range durability damage`);
    durability.damage = state.durability.damage;
  }
  if (Array.isArray(state.enchantments) && state.enchantments.length) {
    const enchantable = stack.getComponent("minecraft:enchantable");
    if (!enchantable) throw new Error(`${label} has enchantments but no enchantable component`);
    for (const saved of state.enchantments) {
      if (typeof saved.typeId !== "string" || !Number.isInteger(saved.level) || saved.level < 1) throw new Error(`${label} has invalid enchantment data`);
      const type = EnchantmentTypes.get(saved.typeId);
      if (!type) throw new Error(`${label} uses unavailable enchantment type ${saved.typeId}`);
      enchantable.addEnchantment({ type, level: saved.level });
    }
  }
}

function collectPlayerState(player) {
  const inventory = [];
  const equipment = [];
  const inventoryComponent = player.getComponent("minecraft:inventory");
  if (!inventoryComponent?.container) throw new Error("Inventory component/container unavailable");
  const container = inventoryComponent.container;
  for (let slot = 0; slot < container.size; slot++) {
    const record = itemRecord(container.getItem(slot), slot);
    if (record) inventory.push(record);
  }
  const equipmentComponent = player.getComponent("minecraft:equippable");
  if (equipmentComponent) {
    for (const slot of ["Head", "Chest", "Legs", "Feet", "Offhand"]) {
      try { const record = itemRecord(equipmentComponent.getEquipment(slot), slot); if (record) equipment.push(record); }
      catch (error) { console.warn(`[FutureBridge Chest] Could not read equipment slot ${slot}: ${error}`); }
    }
  }
  return {
    schemaVersion: 1,
    sourceServer: "unknown-test-server",
    capturedAt: new Date().toISOString(),
    playerName: player.name,
    inventory,
    equipment,
    notes: ["Player Cloud Data chest merge", "Supported names, durability, lore, and enchantments are serialized where exposed by the runtime", "Written-book contents, nested containers, and arbitrary add-on-specific data remain unsupported"]
  };
}

async function apiRequest(path, method, body = undefined) {
  const request = new HttpRequest(`${API_BASE}${path}`);
  request.method = method;
  request.headers = [new HttpHeader("Accept", "application/json")];
  if (body !== undefined) { request.headers.push(new HttpHeader("Content-Type", "application/json")); request.body = JSON.stringify(body); }
  request.timeout = 8;
  return await http.request(request);
}
function parseBody(response, label) {
  try { return JSON.parse(response.body); }
  catch { throw new Error(`${label} returned invalid JSON: ${response.body}`); }
}
function chestPath(player) { return `/v1/chests/${encodeURIComponent(player.name)}`; }

async function storePlayerData(player) {
  try {
    const state = collectPlayerState(player);
    const operationId = `store-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const response = await apiRequest(`${chestPath(player)}/merge`, HttpRequestMethod.Post, { operationId, state });
    if (response.status < 200 || response.status >= 300) throw new Error(`Chest merge returned HTTP ${response.status}: ${response.body}`);
    const merged = parseBody(response, "Chest merge");
    const chestResponse = await apiRequest(chestPath(player), HttpRequestMethod.Get);
    if (chestResponse.status < 200 || chestResponse.status >= 300) throw new Error(`Chest verification returned HTTP ${chestResponse.status}: ${chestResponse.body}`);
    const chest = parseBody(chestResponse, "Chest verification");
    const availableIds = new Set((chest.entries || []).map(entry => entry.entryId));
    const verified = Array.isArray(merged.addedIds) && merged.addedIds.every(id => availableIds.has(id));
    if (!verified) throw new Error(`Chest merge was accepted but one or more added entries were not visible during verification; operationId=${operationId}`);
    console.warn(`[FutureBridge Chest] MERGE verified; player=${player.name}; operationId=${operationId}; added=${merged.addedCount}; revision=${chest.revision}; available=${chest.availableCount}`);
    tell(player, `Stored ${merged.addedCount} item stack(s) into Player Cloud Data. Existing cloud contents were preserved.`);
    return true;
  } catch (error) {
    console.warn(`[FutureBridge Chest] STORE failed for player=${player.name}: ${error}`);
    tell(player, "Could not verify Player Cloud Data storage. Check server logs before retrying.");
    return false;
  }
}

function prepareItem(record, label) {
  if (Array.isArray(record?.stateWarnings) && record.stateWarnings.length) throw new Error(`${label} has unsupported or unreadable state: ${record.stateWarnings.join("; ")}`);
  if (!record || typeof record.typeId !== "string" || !record.typeId.includes(":")) throw new Error(`${label} has invalid typeId`);
  if (!Number.isInteger(record.amount) || record.amount < 1 || record.amount > 64) throw new Error(`${label} has invalid amount ${record.amount}`);
  const stack = new ItemStack(record.typeId, record.amount);
  applyItemState(stack, record.state || (typeof record.nameTag === "string" ? { nameTag: record.nameTag } : {}), label);
  return stack;
}
function inventoryContainer(player) {
  const component = player.getComponent("minecraft:inventory");
  if (!component?.container) throw new Error("Inventory component/container unavailable");
  return component.container;
}
function findEmptySlot(container) {
  for (let slot = 0; slot < container.size; slot++) if (!container.getItem(slot)) return slot;
  return -1;
}
function isValidEquipmentSlot(slot) { return ["Head", "Chest", "Legs", "Feet", "Offhand"].includes(slot); }

function deliverEntry(player, entry) {
  const record = entry.record;
  const label = `${entry.kind === "equipment" ? "Equipment" : "Inventory"} item ${record?.typeId || "unknown"}`;
  const stack = prepareItem(record, label);
  const container = inventoryContainer(player);
  const equipment = player.getComponent("minecraft:equippable");

  if (entry.kind === "equipment" && isValidEquipmentSlot(record.slot) && equipment && !equipment.getEquipment(record.slot)) {
    equipment.setEquipment(record.slot, stack);
    return { destination: `equipment ${record.slot}`, dropped: false };
  }

  // Preserve the requested inventory slot when it is valid and empty; otherwise use any free slot.
  if (entry.kind === "inventory" && Number.isInteger(record.slot) && record.slot >= 0 && record.slot < container.size && !container.getItem(record.slot)) {
    container.setItem(record.slot, stack);
    return { destination: `inventory slot ${record.slot}`, dropped: false };
  }
  const freeSlot = findEmptySlot(container);
  if (freeSlot >= 0) {
    container.setItem(freeSlot, stack);
    return { destination: `inventory slot ${freeSlot}`, dropped: false };
  }

  // Inventory full: drop at the player's current location. If spawnItem throws or returns no entity,
  // the caller releases the cloud claim and the item remains in the chest.
  const droppedEntity = player.dimension.spawnItem(stack, player.location);
  if (!droppedEntity) throw new Error("Inventory is full and the world refused to spawn the dropped item; item remains in cloud storage");
  return { destination: "dropped at player's location", dropped: true, entity: droppedEntity };
}

async function claimEntry(player, entryId) {
  const response = await apiRequest(`${chestPath(player)}/entries/${encodeURIComponent(entryId)}/claim`, HttpRequestMethod.Post, {
    claimant: "unknown-test-server",
    leaseMs: CLAIM_LEASE_MS
  });
  if (response.status === 409) return undefined;
  if (response.status < 200 || response.status >= 300) throw new Error(`Claim failed HTTP ${response.status}: ${response.body}`);
  return parseBody(response, "Claim response");
}
async function completeEntry(player, entryId, claimToken) {
  const response = await apiRequest(`${chestPath(player)}/entries/${encodeURIComponent(entryId)}/complete`, HttpRequestMethod.Post, { claimToken });
  if (response.status < 200 || response.status >= 300) throw new Error(`Cloud chest removal failed HTTP ${response.status}: ${response.body}`);
  return parseBody(response, "Complete response");
}
async function releaseEntry(player, entryId, claimToken) {
  const response = await apiRequest(`${chestPath(player)}/entries/${encodeURIComponent(entryId)}/release`, HttpRequestMethod.Post, { claimToken });
  if (response.status < 200 || response.status >= 300) throw new Error(`Claim release failed HTTP ${response.status}: ${response.body}`);
}

async function restoreCloudChest(player) {
  let restored = 0, deferred = 0, skippedClaimed = 0, dropped = 0;
  const failures = [];
  try {
    const response = await apiRequest(chestPath(player), HttpRequestMethod.Get);
    if (response.status < 200 || response.status >= 300) throw new Error(`Cloud chest GET returned HTTP ${response.status}: ${response.body}`);
    const chest = parseBody(response, "Cloud chest GET");
    const entries = Array.isArray(chest.entries) ? chest.entries : [];
    if (!entries.length) {
      tell(player, "Player Cloud Data chest is empty, or its entries are currently being processed by another server.");
      console.warn(`[FutureBridge Chest] RESTORE found no available entries; player=${player.name}; revision=${chest.revision}; available=${chest.availableCount}`);
      return;
    }
    console.warn(`[FutureBridge Chest] RESTORE started; player=${player.name}; entries=${entries.length}; revision=${chest.revision}`);

    for (const listedEntry of entries) {
      const entryId = listedEntry?.entryId;
      if (typeof entryId !== "string") { deferred++; failures.push({ record: listedEntry?.record, reason: "Cloud entry has no valid entry ID" }); continue; }
      let claim;
      try { claim = await claimEntry(player, entryId); }
      catch (error) { deferred++; failures.push({ record: listedEntry.record, reason: `Could not claim cloud entry: ${error.message || error}` }); continue; }
      if (!claim) { skippedClaimed++; continue; }
      const entry = claim.entry;
      const token = claim.claimToken;
      let delivery;
      try {
        delivery = deliverEntry(player, entry);
      } catch (error) {
        const reason = String(error?.message || error);
        try { await releaseEntry(player, entryId, token); }
        catch (releaseError) { console.warn(`[FutureBridge Chest] Could not release failed claim; player=${player.name}; entryId=${entryId}; error=${releaseError}`); }
        deferred++;
        failures.push({ record: entry.record, reason });
        console.warn(`[FutureBridge Chest] ITEM deferred; player=${player.name}; entryId=${entryId}; typeId=${entry.record?.typeId || "unknown"}; reason=${reason}`);
        continue;
      }

      try {
        await completeEntry(player, entryId, token);
        restored++;
        if (delivery.dropped) dropped++;
        console.warn(`[FutureBridge Chest] ITEM delivered and removed from cloud; player=${player.name}; entryId=${entryId}; typeId=${entry.record?.typeId}; destination=${delivery.destination}`);
      } catch (error) {
        // Do not release the claim: the item has already been delivered. Keep the lease to prevent
        // immediate re-delivery while the API is unavailable; inspect logs before retrying.
        deferred++;
        failures.push({ record: entry.record, reason: "Delivered, but cloud removal could not be confirmed; avoid retrying until checked" });
        console.warn(`[FutureBridge Chest] CRITICAL: item delivered but cloud removal unconfirmed; player=${player.name}; entryId=${entryId}; destination=${delivery.destination}; error=${error}`);
      }
    }

    for (const failure of failures.slice(0, 8)) {
      const itemName = typeof failure.record?.state?.nameTag === "string" && failure.record.state.nameTag.length ? failure.record.state.nameTag : (failure.record?.typeId || "Unknown item");
      const reason = failure.reason.length > 115 ? `${failure.reason.slice(0, 112)}...` : failure.reason;
      tell(player, `Could not fully restore ${itemName}: ${reason}. It remains in Player Cloud Data unless logs say delivery occurred.`);
    }
    if (failures.length > 8) tell(player, `${failures.length - 8} additional item(s) were deferred; see server logs.`);
    tell(player, `Cloud chest sync: ${restored} delivered, ${deferred} deferred${dropped ? `, ${dropped} dropped into the world` : ""}${skippedClaimed ? `, ${skippedClaimed} already being processed` : ""}.`);
    console.warn(`[FutureBridge Chest] RESTORE summary; player=${player.name}; restored=${restored}; deferred=${deferred}; dropped=${dropped}; skippedClaimed=${skippedClaimed}; failures=${failures.length}`);
  } catch (error) {
    tell(player, "Player Cloud Data could not be synchronized. Check server logs; cloud contents were not intentionally cleared.");
    console.warn(`[FutureBridge Chest] RESTORE failed for player=${player.name}: ${error}`);
  }
}

function getPlayerFromOrigin(origin) {
  const entity = origin?.sourceEntity;
  return entity && entity.typeId === "minecraft:player" ? entity : undefined;
}
function commandResult(message, success = true) {
  return { status: success ? CustomCommandStatus.Success : CustomCommandStatus.Failure, message };
}

system.beforeEvents.startup.subscribe(event => {
  const registry = event.customCommandRegistry;
  registry.registerCommand({ name: "futurebridge:version", description: "Show the installed FutureBridge add-on version", permissionLevel: CommandPermissionLevel.Any }, origin => {
    const player = getPlayerFromOrigin(origin);
    const message = `FutureBridge ${ADDON_VERSION} (manifest ${MANIFEST_VERSION}).`;
    if (player) system.run(() => tell(player, message));
    console.warn(`[FutureBridge] Version command invoked; add-on=${ADDON_VERSION}; source=${origin.sourceType}`);
    return commandResult(message);
  });
  registry.registerCommand({ name: "futurebridge:help", description: "Show FutureBridge cloud chest commands", permissionLevel: CommandPermissionLevel.Any }, origin => {
    const player = getPlayerFromOrigin(origin);
    const message = `FutureBridge ${ADDON_VERSION}. Commands: /futurebridge:version, /futurebridge:help, /futurebridge:store, /futurebridge:restore. Store merges current item stacks into the cloud chest; restore delivers available entries and removes each only after delivery is confirmed.`;
    if (player) system.run(() => tell(player, message));
    return commandResult(message);
  });
  registry.registerCommand({ name: "futurebridge:store", description: "Merge current player inventory and equipment into Player Cloud Data", permissionLevel: CommandPermissionLevel.GameDirectors }, origin => {
    const player = getPlayerFromOrigin(origin);
    if (!player) return commandResult("FutureBridge store must be invoked by a player in-world.", false);
    system.run(() => { console.warn(`[FutureBridge] Store command processing; player=${player.name}; add-on=${ADDON_VERSION}`); void storePlayerData(player); });
    return commandResult("FutureBridge: cloud chest merge accepted. Check in-game status and server logs.");
  });
  registry.registerCommand({ name: "futurebridge:restore", description: "Restore available entries from Player Cloud Data", permissionLevel: CommandPermissionLevel.GameDirectors }, origin => {
    const player = getPlayerFromOrigin(origin);
    if (!player) return commandResult("FutureBridge restore must be invoked by a player in-world.", false);
    system.run(() => { console.warn(`[FutureBridge] Cloud chest restore processing; player=${player.name}; add-on=${ADDON_VERSION}`); void restoreCloudChest(player); });
    return commandResult("FutureBridge: cloud chest synchronization accepted. Check in-game status and server logs.");
  });
  console.warn(`[FutureBridge] Cloud chest commands registered for add-on ${ADDON_VERSION}.`);
});

console.warn(`[FutureBridge] Add-on ${ADDON_VERSION} (manifest ${MANIFEST_VERSION}) loaded. Player Cloud Data is a persistent mergeable chest; each claimed entry is removed only after delivery confirmation. Unsupported item data remains in the chest.`);
