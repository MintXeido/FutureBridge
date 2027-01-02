// Pure, testable Stage 5 Mode B (unattended/wild mobs) helpers for FutureBridge Entity Portal Sync (FB122526-1226).
// Zero @minecraft/server imports so Node's built-in test runner can import it directly.
// Privacy invariant: zero raw XUIDs and zero raw usernames may ever appear in serialized payloads or metadata.

import {
  ENTITY_MAX_BATCH_SIZE,
  ENTITY_MAX_PAYLOAD_BYTES,
  isEntityBlocked,
  serializeEntityForTransfer,
  utf8ByteLength
} from "./entity-serialize.js";
import { isPointInPortalAabb } from "./entity-spawn.js";

export const MODE_B_DWELL_MS = 3000; // 3.0s dwell requirement for unattended/wild mobs
export const MODE_B_MAX_QUEUE_SIZE = 64; // Bounded local queue-until-loaded capacity
export const MODE_B_QUEUE_TTL_MS = 5 * 60 * 1000; // 5 minute TTL for stale unloaded-chunk entries
export const MODE_B_MAX_BATCH_SIZE = ENTITY_MAX_BATCH_SIZE; // 5
export const MODE_B_MAX_PAYLOAD_BYTES = ENTITY_MAX_PAYLOAD_BYTES; // 32 KiB

export const MODE_B_COMPOSITE_VEHICLE_TYPES = new Set([
  "minecraft:boat",
  "minecraft:chest_boat",
  "minecraft:minecart",
  "minecraft:chest_minecart",
  "minecraft:hopper_minecart",
  "minecraft:camel"
]);

/**
 * Strictly fail-closed gate for Stage 5 Mode B (unattended/wild mobs).
 * Requires experimentalFeatures.entityPortalSync === true, policy.enabled === true,
 * AND policy.mode === "all_allowed".
 */
export function isModeBEntityTransferEnabled(experimentalFeatures, entityTransferPolicy) {
  return (
    experimentalFeatures?.entityPortalSync === true &&
    entityTransferPolicy?.enabled === true &&
    entityTransferPolicy?.mode === "all_allowed"
  );
}

export function isCompositeVehicleType(typeId) {
  if (typeof typeId !== "string") return false;
  return MODE_B_COMPOSITE_VEHICLE_TYPES.has(typeId.trim().toLowerCase());
}

/**
 * Evaluates offline-owner pet hold policy before any claim/spawn API call.
 * - If transfer has an ownerPlayerId and owner is offline -> hold_offline_owner (no claim churn, no orphan/drop).
 * - If transfer has an ownerPlayerId and owner is online -> allow_owned.
 * - If transfer has no ownerPlayerId -> allow_unattended (caller still enforces Mode B gate).
 */
export function evaluateOwnerPresence(transfer, onlinePlayerIds) {
  const ownerId =
    typeof transfer?.ownerPlayerId === "string" && transfer.ownerPlayerId.trim().length > 0
      ? transfer.ownerPlayerId.trim()
      : null;
  if (!ownerId) {
    return { hasOwner: false, ownerOnline: false, action: "allow_unattended" };
  }
  const isOnline =
    onlinePlayerIds instanceof Set
      ? onlinePlayerIds.has(ownerId)
      : Array.isArray(onlinePlayerIds) && onlinePlayerIds.includes(ownerId);
  if (isOnline) {
    return { hasOwner: true, ownerOnline: true, action: "allow_owned" };
  }
  return { hasOwner: true, ownerOnline: false, action: "hold_offline_owner" };
}

/**
 * Tracks unattended/wild mobs dwelling inside active portal AABBs (4x5 to 23x23).
 * Returns ready entities only after continuous dwell >= dwellMs (default 3000ms),
 * respecting Tier-0 hard-block, DEFAULT_DENYLIST, offline-owner pet hold, and maxBatch cap.
 */
export function createModeBDwellTracker({ dwellMs = MODE_B_DWELL_MS } = {}) {
  const effectiveDwellMs = Number.isFinite(dwellMs) && dwellMs > 0 ? dwellMs : MODE_B_DWELL_MS;
  // key: `${portalKey}::${entityId}` -> firstSeenMs
  const dwellStart = new Map();

  function clearPortal(portalKey) {
    const prefix = `${portalKey}::`;
    for (const k of Array.from(dwellStart.keys())) {
      if (k.startsWith(prefix)) dwellStart.delete(k);
    }
  }

  function clearAll() {
    dwellStart.clear();
  }

  function getTrackedCount() {
    return dwellStart.size;
  }

  /**
   * Scan entities around a single active portal.
   * Each entity descriptor: { id, typeId, location, dimensionId?, isTamed?, isOwned?, ownerPlayerId?, entityRef? }
   */
  function updateAndGetReady(
    entities,
    portal,
    {
      nowMs = Date.now(),
      experimentalFeatures,
      policy,
      onlinePlayerIds = new Set(),
      margin = 0.25
    } = {}
  ) {
    if (!isModeBEntityTransferEnabled(experimentalFeatures, policy)) {
      clearAll();
      return [];
    }
    if (!portal || portal.active === false) {
      return [];
    }

    const portalKey =
      portal.portalId ||
      `${portal.dimensionId || "dim"}:${portal.originX},${portal.originY},${portal.originZ}`;
    const maxBatch = Math.min(
      MODE_B_MAX_BATCH_SIZE,
      Number.isInteger(policy?.maxBatchSize) && policy.maxBatchSize > 0
        ? policy.maxBatchSize
        : MODE_B_MAX_BATCH_SIZE
    );

    const presentKeys = new Set();
    const ready = [];
    const list = Array.isArray(entities) ? entities : [];

    for (const ent of list) {
      if (!ent || !ent.id || !ent.location) continue;
      if (portal.dimensionId && ent.dimensionId && ent.dimensionId !== portal.dimensionId) continue;

      const key = `${portalKey}::${ent.id}`;
      const inside = isPointInPortalAabb(ent.location, portal, margin);
      if (!inside) {
        dwellStart.delete(key);
        continue;
      }

      // Skip players unconditionally (handled by player portal transfer).
      const normalizedType = typeof ent.typeId === "string" ? ent.typeId.trim().toLowerCase() : "";
      if (normalizedType === "minecraft:player") {
        dwellStart.delete(key);
        continue;
      }

      // Tier-0 hard-block and policy denylist/allowlist.
      const blockCheck = isEntityBlocked(normalizedType, policy);
      if (blockCheck.blocked) {
        dwellStart.delete(key);
        continue;
      }

      // Unattended Mode B policy: exclude ALL tamed/owned entities (even when owner is online).
      // Owned pets must only transfer via Mode A accompanied transfer.
      const hasOwnerId = typeof ent.ownerPlayerId === "string" && ent.ownerPlayerId.trim().length > 0;
      if (ent.isTamed === true || ent.isOwned === true || ent.tamed === true || hasOwnerId) {
        dwellStart.delete(key);
        continue;
      }

      presentKeys.add(key);
      let firstSeen = dwellStart.get(key);
      if (firstSeen === undefined) {
        firstSeen = nowMs;
        dwellStart.set(key, firstSeen);
      }

      if (nowMs - firstSeen >= effectiveDwellMs) {
        ready.push(ent);
      }
    }

    // Prune entries that left the portal or despawned.
    const prefix = `${portalKey}::`;
    for (const k of Array.from(dwellStart.keys())) {
      if (k.startsWith(prefix) && !presentKeys.has(k)) {
        dwellStart.delete(k);
      }
    }

    return ready.slice(0, maxBatch);
  }

  function forgetEntity(portalKey, entityId) {
    dwellStart.delete(`${portalKey}::${entityId}`);
  }

  return {
    dwellMs: effectiveDwellMs,
    updateAndGetReady,
    forgetEntity,
    clearPortal,
    clearAll,
    getTrackedCount
  };
}

/**
 * Checks whether a destination chunk is currently loaded without creating any tickingarea.
 */
export function isChunkLoadedAt(dim, loc) {
  if (!dim || typeof dim.getBlock !== "function" || !loc) return false;
  const x = Math.floor(Number(loc.x));
  const y = Math.floor(Number(loc.y));
  const z = Math.floor(Number(loc.z));
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return false;
  try {
    const block = dim.getBlock({ x, y, z });
    return block !== null && block !== undefined;
  } catch {
    return false;
  }
}

/**
 * Hybrid Queue-Until-Loaded bounded spawn queue (zero permanent tickingareas).
 * Holds claimed entities until their destination chunk is loaded, evicting FIFO when full
 * or on TTL expiry so the queue cannot grow unbounded and callers can cleanly release/quarantine.
 */
export function createChunkLoadSpawnQueue({
  maxSize = MODE_B_MAX_QUEUE_SIZE,
  ttlMs = MODE_B_QUEUE_TTL_MS
} = {}) {
  const effectiveMaxSize = Number.isInteger(maxSize) && maxSize > 0 ? maxSize : MODE_B_MAX_QUEUE_SIZE;
  const effectiveTtlMs = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : MODE_B_QUEUE_TTL_MS;
  const items = new Map(); // transferId -> { transferId, payload, portal, ownerPlayerId, enqueuedAt, ... }

  function enqueue(entry, nowMs = Date.now()) {
    const tid = entry?.transferId;
    if (typeof tid !== "string" || !tid) {
      return { ok: false, error: "missing_transfer_id" };
    }
    if (items.has(tid)) {
      return { ok: true, queued: false, deduplicated: true, size: items.size, evicted: null };
    }
    let evicted = null;
    if (items.size >= effectiveMaxSize) {
      const oldestKey = items.keys().next().value;
      if (oldestKey !== undefined) {
        evicted = items.get(oldestKey);
        items.delete(oldestKey);
      }
    }
    items.set(tid, { ...entry, transferId: tid, enqueuedAt: nowMs });
    return { ok: true, queued: true, deduplicated: false, size: items.size, evicted };
  }

  function dequeue(transferId) {
    return items.delete(transferId);
  }

  function has(transferId) {
    return items.has(transferId);
  }

  function size() {
    return items.size;
  }

  function list() {
    return Array.from(items.values());
  }

  function clear() {
    items.clear();
  }

  async function drainLoaded({
    resolveDimension,
    resolveLocation,
    onSpawn,
    nowMs = Date.now()
  } = {}) {
    const spawned = [];
    const failed = [];
    const expired = [];
    let held = 0;

    for (const [tid, entry] of Array.from(items.entries())) {
      if (nowMs - entry.enqueuedAt >= effectiveTtlMs) {
        items.delete(tid);
        expired.push(entry);
        continue;
      }
      const dim = typeof resolveDimension === "function" ? resolveDimension(entry) : null;
      const loc = typeof resolveLocation === "function" ? resolveLocation(entry, dim) : null;
      if (!dim || !loc || !isChunkLoadedAt(dim, loc)) {
        held += 1;
        continue;
      }
      try {
        const res = typeof onSpawn === "function" ? await onSpawn(entry, dim, loc) : { ok: true };
        if (res && res.hold === true) {
          held += 1;
          continue;
        }
        if (res === false || (res && res.ok === false)) {
          items.delete(tid);
          failed.push({ entry, error: res?.error || "spawn_rejected" });
          continue;
        }
        items.delete(tid);
        spawned.push({ entry, result: res });
      } catch (err) {
        items.delete(tid);
        failed.push({ entry, error: String(err) });
      }
    }

    return { spawned, failed, expired, held, remaining: items.size };
  }

  return {
    maxSize: effectiveMaxSize,
    ttlMs: effectiveTtlMs,
    enqueue,
    dequeue,
    has,
    size,
    list,
    clear,
    drainLoaded
  };
}

/**
 * Serializes a rideable/vehicle entity together with its passengers as a single atomic composite group.
 * Enforces:
 * - Zero duplicate entities (deduped by entity id)
 * - Zero player entities in entity batches
 * - Never silently drops passengers: if vehicle + passengers > maxBatch or any entity fails
 *   serialization / Tier-0 / denylist / 32 KiB payload cap, the entire group is rejected cleanly.
 */
export function buildCompositeVehicleGroup(
  vehicleRaw,
  passengersRaw = [],
  {
    policy = {},
    maxBatch = MODE_B_MAX_BATCH_SIZE,
    maxBytes = MODE_B_MAX_PAYLOAD_BYTES,
    groupId = null
  } = {}
) {
  const effectiveMaxBatch = Math.min(
    MODE_B_MAX_BATCH_SIZE,
    Number.isInteger(maxBatch) && maxBatch > 0 ? maxBatch : MODE_B_MAX_BATCH_SIZE
  );
  if (!vehicleRaw || typeof vehicleRaw !== "object" || Array.isArray(vehicleRaw)) {
    return { ok: false, error: "invalid_vehicle_payload", message: "Vehicle entity data must be an object." };
  }

  const seenIds = new Set();
  if (vehicleRaw.id) seenIds.add(vehicleRaw.id);

  const uniquePassengers = [];
  for (const p of Array.isArray(passengersRaw) ? passengersRaw : []) {
    if (!p || typeof p !== "object") continue;
    const pType = typeof p.typeId === "string" ? p.typeId.trim().toLowerCase() : "";
    if (pType === "minecraft:player") {
      return { ok: false, error: "player_passenger_present", message: "Cannot transfer vehicle with player passenger in unattended mode." };
    }
    const pHasOwnerId = typeof p.ownerPlayerId === "string" && p.ownerPlayerId.trim().length > 0;
    if (p.isTamed === true || p.isOwned === true || p.tamed === true || pHasOwnerId) {
      return {
        ok: false,
        error: "tamed_passenger_held",
        reason: "tamed_passenger_held",
        message: "Cannot transfer vehicle with tamed or owned passenger in unattended mode."
      };
    }
    if (p.id && seenIds.has(p.id)) continue;
    if (p.id) seenIds.add(p.id);
    uniquePassengers.push(p);
  }

  const totalCount = 1 + uniquePassengers.length;
  if (totalCount > effectiveMaxBatch) {
    return {
      ok: false,
      error: "composite_batch_limit_exceeded",
      message: `Composite vehicle group (${totalCount}) exceeds max batch size ${effectiveMaxBatch}.`,
      totalCount,
      maxBatch: effectiveMaxBatch
    };
  }

  const vehicleSer = serializeEntityForTransfer(vehicleRaw, { policy, maxBytes });
  if (!vehicleSer.ok) {
    return { ok: false, error: vehicleSer.error, message: vehicleSer.message, member: "vehicle" };
  }

  const resolvedGroupId = groupId || (vehicleRaw.id ? `veh:${vehicleRaw.id}` : `veh:${Date.now()}`);
  const vehiclePayload = { ...vehicleSer.entity };
  if (uniquePassengers.length > 0) {
    vehiclePayload.compositeGroup = {
      groupId: resolvedGroupId,
      role: "vehicle",
      passengerCount: uniquePassengers.length
    };
  }
  const vehicleBytes = utf8ByteLength(JSON.stringify(vehiclePayload));
  if (vehicleBytes > maxBytes) {
    return {
      ok: false,
      error: "entity_payload_too_large",
      message: `Vehicle payload (${vehicleBytes} bytes) exceeds ${maxBytes} byte limit.`,
      member: "vehicle"
    };
  }

  const members = [
    { role: "vehicle", index: 0, entity: vehiclePayload, byteSize: vehicleBytes, caveats: vehicleSer.caveats, sourceId: vehicleRaw.id || null }
  ];

  for (let i = 0; i < uniquePassengers.length; i++) {
    const pRaw = uniquePassengers[i];
    const pSer = serializeEntityForTransfer(pRaw, { policy, maxBytes });
    if (!pSer.ok) {
      return { ok: false, error: pSer.error, message: pSer.message, member: "passenger", passengerIndex: i };
    }
    const pPayload = {
      ...pSer.entity,
      compositeGroup: {
        groupId: resolvedGroupId,
        role: "passenger",
        seatIndex: i
      }
    };
    const pBytes = utf8ByteLength(JSON.stringify(pPayload));
    if (pBytes > maxBytes) {
      return {
        ok: false,
        error: "entity_payload_too_large",
        message: `Passenger payload (${pBytes} bytes) exceeds ${maxBytes} byte limit.`,
        member: "passenger",
        passengerIndex: i
      };
    }
    members.push({
      role: "passenger",
      index: i + 1,
      entity: pPayload,
      byteSize: pBytes,
      caveats: pSer.caveats,
      sourceId: pRaw.id || null
    });
  }

  return {
    ok: true,
    groupId: resolvedGroupId,
    count: members.length,
    members
  };
}
