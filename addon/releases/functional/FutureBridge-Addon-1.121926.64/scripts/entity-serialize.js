// Pure, testable entity serialization & policy helpers for FutureBridge Mode A Entity Portal Sync (FB122526-1226).
// Zero @minecraft/server imports so Node's built-in test runner can import it directly.
// Privacy invariant: zero raw XUIDs and zero raw usernames may ever appear in serialized payloads or metadata.

export const ENTITY_MAX_PAYLOAD_BYTES = 32768; // 32 KiB per entity
export const ENTITY_MAX_BATCH_SIZE = 5;
export const ENTITY_MAX_CONTAINER_DEPTH = 2;
export const ENTITY_MAX_CONTAINER_SLOTS = 27;
export const ENTITY_MAX_LEAF_ITEMS = 128;
export const ENTITY_MAX_NAME_LENGTH = 64;
export const ENTITY_MAX_TAGS = 16;
export const ENTITY_MAX_TAG_LENGTH = 48;
export const ENTITY_MAX_EFFECTS = 8;
export const ENTITY_MAX_DYNAMIC_PROPS = 8;
export const SPAWNED_TRANSFERS_MAX_IDS = 200;

export const ENTITY_TYPE_ID_REGEX = /^[a-z0-9_]{1,32}:[a-z0-9_./-]{1,64}$/;
export const ENTITY_TAG_REGEX = /^[a-zA-Z0-9_.:-]{1,48}$/;
export const RESERVED_TAG_PREFIXES = Object.freeze(["fb:", "fb_", "futurebridge:", "op:", "admin:"]);
export const RESERVED_DYNPROP_PREFIXES = Object.freeze(["fb:", "fb_", "futurebridge:"]);

export const TIER0_HARD_BLOCKED_ENTITIES = new Set([
  // Bosses
  "minecraft:wither",
  "minecraft:ender_dragon",
  "minecraft:warden",
  "minecraft:elder_guardian",
  // Explosives / Griefing
  "minecraft:tnt",
  "minecraft:tnt_minecart",
  "minecraft:wither_skull",
  "minecraft:wither_skull_dangerous",
  "minecraft:fireball",
  "minecraft:small_fireball",
  "minecraft:dragon_fireball",
  "minecraft:ender_crystal",
  "minecraft:lightning_bolt",
  // Technical / Command / Internal
  "minecraft:player",
  "minecraft:command_block_minecart",
  "minecraft:npc",
  "minecraft:agent",
  "minecraft:camera",
  "minecraft:tripod_camera",
  "minecraft:chalkboard",
  "minecraft:area_effect_cloud",
  "minecraft:xp_orb",
  "minecraft:item",
  "minecraft:falling_block",
  "minecraft:moving_block",
  "futurebridge:sec_proxy",
  // Projectiles / Transient
  "minecraft:arrow",
  "minecraft:thrown_trident",
  "minecraft:snowball",
  "minecraft:egg",
  "minecraft:ender_pearl",
  "minecraft:eye_of_ender_signal",
  "minecraft:fireworks_rocket",
  "minecraft:fishing_hook",
  "minecraft:lingering_potion",
  "minecraft:splash_potion",
  "minecraft:xp_bottle",
  "minecraft:shulker_bullet",
  "minecraft:llama_spit",
  "minecraft:evocation_fang",
  "minecraft:wind_charge_projectile",
  "minecraft:breeze_wind_charge_projectile"
]);

export const DEFAULT_DENYLIST = Object.freeze(["minecraft:villager_v2"]);

export const HORSE_MOUNT_TYPES = new Set([
  "minecraft:horse",
  "minecraft:donkey",
  "minecraft:mule",
  "minecraft:skeleton_horse",
  "minecraft:zombie_horse",
  "minecraft:camel",
  "minecraft:llama",
  "minecraft:trader_llama"
]);

const RAW_IDENTIFIER_KEYS = new Set([
  "xuid",
  "rawxuid",
  "mcxuid",
  "playerxuid",
  "xboxuserid",
  "ownerxuid",
  "senderxuid",
  "username",
  "rawusername",
  "mcusername",
  "playername",
  "gamertag",
  "ownername",
  "ownerusername",
  "displayusername"
]);

export function utf8ByteLength(str) {
  const s = String(str ?? "");
  let bytes = 0;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      // Surrogate pair (4 UTF-8 bytes)
      bytes += 4;
      i++;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export function isTier0HardBlocked(typeId) {
  if (typeof typeId !== "string") return false;
  const normalized = typeId.trim().toLowerCase();
  return TIER0_HARD_BLOCKED_ENTITIES.has(normalized) || normalized.startsWith("futurebridge:");
}

export function isHorseMountType(typeId) {
  if (typeof typeId !== "string") return false;
  return HORSE_MOUNT_TYPES.has(typeId.trim().toLowerCase());
}

export function isEntityTransferFeatureEnabled(experimentalFeatures, entityTransferPolicy) {
  // Default-off, fail-closed gate (FB122926-0431)
  return experimentalFeatures?.entityPortalSync === true && entityTransferPolicy?.enabled === true;
}

export function isEntityBlocked(typeId, policy = {}) {
  const normalized = typeof typeId === "string" ? typeId.trim().toLowerCase() : "";
  if (!ENTITY_TYPE_ID_REGEX.test(normalized)) {
    return { blocked: true, error: "invalid_entity_type", message: "Invalid entity typeId format." };
  }
  if (isTier0HardBlocked(normalized)) {
    return { blocked: true, error: "entity_type_hard_blocked", message: `Entity type ${normalized} is hard-blocked (Tier 0).` };
  }
  const denylist = Array.isArray(policy.denylist) ? policy.denylist : DEFAULT_DENYLIST;
  if (denylist.some(t => typeof t === "string" && t.trim().toLowerCase() === normalized)) {
    return { blocked: true, error: "entity_type_denied", message: `Entity type ${normalized} is denied by policy.` };
  }
  if (Array.isArray(policy.allowlist) && policy.allowlist.length > 0) {
    if (!policy.allowlist.some(t => typeof t === "string" && t.trim().toLowerCase() === normalized)) {
      return { blocked: true, error: "entity_type_not_allowlisted", message: `Entity type ${normalized} is not allowlisted.` };
    }
  }
  return { blocked: false, typeId: normalized };
}

export function stripRawPlayerIdentifiers(value, depth = 0) {
  if (depth > 16 || value === null || value === undefined) return value;
  if (typeof value !== "object") return value;
  if (Array.isArray(value)) {
    return value.map(item => stripRawPlayerIdentifiers(item, depth + 1));
  }
  const out = {};
  for (const [key, val] of Object.entries(value)) {
    const lk = key.toLowerCase();
    if (RAW_IDENTIFIER_KEYS.has(lk) || lk.includes("xuid")) continue;
    out[key] = stripRawPlayerIdentifiers(val, depth + 1);
  }
  return out;
}

export function sanitizeContainerItems(items, depth = 1, state = { leafItems: 0 }) {
  if (!Array.isArray(items)) {
    return { ok: false, error: "container_limit_exceeded", message: "Container items must be an array." };
  }
  if (depth > ENTITY_MAX_CONTAINER_DEPTH) {
    return { ok: false, error: "payload_depth_exceeded", message: `Container recursion exceeds max depth ${ENTITY_MAX_CONTAINER_DEPTH}.` };
  }
  if (items.length > ENTITY_MAX_CONTAINER_SLOTS) {
    return { ok: false, error: "container_limit_exceeded", message: `Container exceeds max ${ENTITY_MAX_CONTAINER_SLOTS} slots.` };
  }
  const out = [];
  for (const item of items) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const clean = stripRawPlayerIdentifiers(item);
    const nestedKey = ["items", "container", "contents", "shulkerItems", "bundleItems"].find(k => clean[k] !== undefined);
    if (nestedKey) {
      if (depth >= ENTITY_MAX_CONTAINER_DEPTH) {
        return { ok: false, error: "payload_depth_exceeded", message: `Container recursion exceeds max depth ${ENTITY_MAX_CONTAINER_DEPTH}.` };
      }
      const sub = sanitizeContainerItems(clean[nestedKey], depth + 1, state);
      if (!sub.ok) return sub;
      clean[nestedKey] = sub.items;
    } else {
      const amount = Number.isInteger(clean.amount) ? clean.amount : (Number.isInteger(clean.count) ? clean.count : 1);
      if (amount < 1 || amount > 64) {
        return { ok: false, error: "container_limit_exceeded", message: "Container item stack size must be 1..64." };
      }
      state.leafItems += 1;
      if (state.leafItems > ENTITY_MAX_LEAF_ITEMS) {
        return { ok: false, error: "container_limit_exceeded", message: `Total container leaf items exceed max ${ENTITY_MAX_LEAF_ITEMS}.` };
      }
      clean.amount = amount;
    }
    out.push(clean);
  }
  return { ok: true, items: out };
}

function sanitizeTags(tags) {
  if (!Array.isArray(tags)) return [];
  const out = [];
  for (const raw of tags) {
    if (out.length >= ENTITY_MAX_TAGS) break;
    if (typeof raw !== "string") continue;
    const tag = raw.trim();
    if (!tag || tag.length > ENTITY_MAX_TAG_LENGTH || !ENTITY_TAG_REGEX.test(tag)) continue;
    const lower = tag.toLowerCase();
    if (RESERVED_TAG_PREFIXES.some(pref => lower.startsWith(pref))) continue;
    out.push(tag);
  }
  return out;
}

function sanitizeEffects(effects) {
  if (!Array.isArray(effects)) return [];
  const out = [];
  for (const eff of effects) {
    if (out.length >= ENTITY_MAX_EFFECTS) break;
    if (!eff || typeof eff !== "object" || Array.isArray(eff)) continue;
    const typeId = typeof (eff.typeId ?? eff.id) === "string" ? (eff.typeId ?? eff.id).trim().toLowerCase() : "";
    if (!/^[a-z0-9_.:-]{1,64}$/.test(typeId)) continue;
    const amplifier = Number.isInteger(eff.amplifier) ? Math.max(0, Math.min(4, eff.amplifier)) : 0;
    const duration = Number.isInteger(eff.duration) ? Math.max(1, Math.min(72000, eff.duration)) : undefined;
    const rec = { typeId, amplifier };
    if (duration !== undefined) rec.duration = duration;
    out.push(rec);
  }
  return out;
}

function sanitizeDynamicProperties(props) {
  if (!props || typeof props !== "object" || Array.isArray(props)) return undefined;
  const out = {};
  let count = 0;
  for (const [k, v] of Object.entries(props)) {
    if (count >= ENTITY_MAX_DYNAMIC_PROPS) break;
    const lk = k.toLowerCase();
    if (RESERVED_DYNPROP_PREFIXES.some(pref => lk.startsWith(pref)) || RAW_IDENTIFIER_KEYS.has(lk) || lk.includes("xuid")) continue;
    if ((typeof v === "string" && v.length <= 128) || (typeof v === "number" && Number.isFinite(v)) || typeof v === "boolean") {
      out[k] = v;
      count += 1;
    }
  }
  return count > 0 ? out : undefined;
}

export function serializeEntityForTransfer(raw, { policy = {}, maxBytes = ENTITY_MAX_PAYLOAD_BYTES } = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "invalid_entity_payload", message: "Entity data must be an object." };
  }
  const typeCheck = isEntityBlocked(raw.typeId, policy);
  if (typeCheck.blocked) {
    return { ok: false, error: typeCheck.error, message: typeCheck.message };
  }
  const typeId = typeCheck.typeId;

  const entity = { typeId };

  if (typeof raw.nameTag === "string" && raw.nameTag.length > 0) {
    const cleanName = raw.nameTag.replace(/[\x00-\x1F\x7F]/g, "").slice(0, ENTITY_MAX_NAME_LENGTH);
    if (cleanName) entity.nameTag = cleanName;
  }
  if (typeof raw.health === "number" && Number.isFinite(raw.health)) {
    entity.health = Math.max(1, Math.min(1024, raw.health));
  }
  if (typeof raw.maxHealth === "number" && Number.isFinite(raw.maxHealth)) {
    entity.maxHealth = Math.max(1, Math.min(1024, raw.maxHealth));
  }
  for (const field of ["variant", "markVariant", "color", "collarColor"]) {
    if (Number.isInteger(raw[field]) && raw[field] >= 0 && raw[field] <= 64) {
      entity[field] = raw[field];
    }
  }
  for (const field of ["isBaby", "isTamed", "tamed", "isSaddled", "isChested", "isSitting"]) {
    if (typeof raw[field] === "boolean") entity[field] = raw[field];
  }

  const tags = sanitizeTags(raw.tags);
  if (tags.length > 0) entity.tags = tags;

  const effects = sanitizeEffects(raw.effects);
  if (effects.length > 0) entity.effects = effects;

  const dynProps = sanitizeDynamicProperties(raw.dynamicProperties);
  if (dynProps) entity.dynamicProperties = dynProps;

  const containerState = { leafItems: 0 };
  if (Array.isArray(raw.equipment) && raw.equipment.length > 0) {
    const eqCheck = sanitizeContainerItems(raw.equipment.slice(0, 6), 1, containerState);
    if (!eqCheck.ok) return eqCheck;
    if (eqCheck.items.length > 0) entity.equipment = eqCheck.items;
  }
  const rawInv = raw.inventoryItems ?? raw.containerItems ?? raw.container;
  if (rawInv !== undefined && rawInv !== null) {
    const invCheck = sanitizeContainerItems(rawInv, 1, containerState);
    if (!invCheck.ok) return invCheck;
    if (invCheck.items.length > 0) entity.containerItems = invCheck.items;
  }

  const isHorse = isHorseMountType(typeId);
  const caveats = isHorse
    ? { horseSpeedJumpCaveat: true, reason: "bedrock_script_api_stats_not_writable" }
    : null;
  if (caveats) {
    entity.caveats = caveats;
  }

  const scrubbed = stripRawPlayerIdentifiers(entity);
  const byteSize = utf8ByteLength(JSON.stringify(scrubbed));
  if (byteSize > maxBytes) {
    return { ok: false, error: "entity_payload_too_large", message: `Entity payload (${byteSize} bytes) exceeds ${maxBytes} byte limit.` };
  }

  return { ok: true, entity: scrubbed, byteSize, caveats };
}

export function validateEntityBatch(rawEntities, { policy = {}, maxBatch = ENTITY_MAX_BATCH_SIZE, maxBytes = ENTITY_MAX_PAYLOAD_BYTES } = {}) {
  const effectiveMaxBatch = Math.min(ENTITY_MAX_BATCH_SIZE, Number.isInteger(maxBatch) && maxBatch > 0 ? maxBatch : ENTITY_MAX_BATCH_SIZE);
  if (!Array.isArray(rawEntities) || rawEntities.length === 0) {
    return { ok: false, error: "empty_entity_batch", message: "Entity batch must contain at least 1 entity." };
  }
  if (rawEntities.length > effectiveMaxBatch) {
    return { ok: false, error: "batch_limit_exceeded", message: `Entity batch exceeds max size ${effectiveMaxBatch}.` };
  }
  const serialized = [];
  const rejected = [];
  for (let i = 0; i < rawEntities.length; i++) {
    const res = serializeEntityForTransfer(rawEntities[i], { policy, maxBytes });
    if (res.ok) {
      serialized.push({ index: i, entity: res.entity, byteSize: res.byteSize, caveats: res.caveats });
    } else {
      rejected.push({ index: i, error: res.error, message: res.message });
    }
  }
  return { ok: rejected.length === 0, serialized, rejected, maxBatch: effectiveMaxBatch };
}

export function pruneSpawnedTransferJournal(journal, maxIds = SPAWNED_TRANSFERS_MAX_IDS) {
  const list = Array.isArray(journal) ? journal.filter(id => typeof id === "string" && id.length > 0) : [];
  const deduped = [];
  const seen = new Set();
  for (let i = list.length - 1; i >= 0; i--) {
    const id = list[i];
    if (!seen.has(id)) {
      seen.add(id);
      deduped.push(id);
    }
    if (deduped.length >= maxIds) break;
  }
  deduped.reverse();
  return deduped;
}
