import { world, system, ItemStack } from "@minecraft/server";
import { http, HttpRequest, HttpRequestMethod, HttpHeader } from "@minecraft/server-net";

// Docker Compose service DNS name; private to the Compose network.
const API_BASE = "http://futurebridge-api:3000";
const PREFIX = "§b[FutureBridge Snapshot]§r ";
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

world.afterEvents.playerSpawn.subscribe((event) => {
  if (!event.initialSpawn) return;
  const player = event.player;
  tell(player, "Reading inventory, saving a snapshot, then retrieving it. No items will be changed.");
  system.runTimeout(() => { void postAndVerifySnapshot(player); }, 20);
});

console.warn("[FutureBridge Snapshot] v1.0.1 loaded. POST/GET verification enabled; no inventory restoration implemented.");
