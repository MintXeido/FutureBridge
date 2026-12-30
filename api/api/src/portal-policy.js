'use strict';

const { portalColorKey, sha256, hasXuidField, stripRawPlayerName } = require('./identity');

const PORTAL_MIN_WIDTH = 4;
const PORTAL_MAX_WIDTH = 23;
const PORTAL_MIN_HEIGHT = 5;
const PORTAL_MAX_HEIGHT = 23;
const PORTAL_DEFAULT_WIDTH = 4;
const PORTAL_DEFAULT_HEIGHT = 5;

const ENTITY_MAX_REQUEST_BYTES = 65536;
const ENTITY_MAX_PAYLOAD_BYTES = 32768;
const ENTITY_MAX_BATCH_SIZE = 5;
const ENTITY_MAX_JSON_DEPTH = 10;
const ENTITY_MAX_CONTAINER_DEPTH = 2;
const ENTITY_MAX_CONTAINER_SLOTS = 27;
const ENTITY_MAX_LEAF_ITEMS = 128;
const ENTITY_MAX_NAME_LENGTH = 64;
const ENTITY_MAX_TAGS = 16;
const ENTITY_MAX_TAG_LENGTH = 48;
const ENTITY_MAX_EFFECTS = 8;
const ENTITY_MAX_DYNAMIC_PROPS = 8;
const ENTITY_TYPE_ID_REGEX = /^[a-z0-9_]{1,32}:[a-z0-9_./-]{1,64}$/;
const ENTITY_TAG_REGEX = /^[a-zA-Z0-9_.:-]{1,48}$/;
const RESERVED_TAG_PREFIXES = ['fb:', 'fb_', 'futurebridge:', 'op:', 'admin:'];
const RESERVED_DYNPROP_PREFIXES = ['fb:', 'fb_', 'futurebridge:'];

const TIER0_HARD_BLOCKED_ENTITIES = new Set([
  // Bosses
  'minecraft:wither',
  'minecraft:ender_dragon',
  'minecraft:warden',
  'minecraft:elder_guardian',
  // Explosives / Griefing
  'minecraft:tnt',
  'minecraft:tnt_minecart',
  'minecraft:wither_skull',
  'minecraft:wither_skull_dangerous',
  'minecraft:fireball',
  'minecraft:small_fireball',
  'minecraft:dragon_fireball',
  'minecraft:ender_crystal',
  'minecraft:lightning_bolt',
  // Technical / Command / Internal
  'minecraft:player',
  'minecraft:command_block_minecart',
  'minecraft:npc',
  'minecraft:agent',
  'minecraft:camera',
  'minecraft:tripod_camera',
  'minecraft:chalkboard',
  'minecraft:area_effect_cloud',
  'minecraft:xp_orb',
  'minecraft:item',
  'minecraft:falling_block',
  'minecraft:moving_block',
  'futurebridge:sec_proxy',
  // Projectiles / Transient
  'minecraft:arrow',
  'minecraft:thrown_trident',
  'minecraft:snowball',
  'minecraft:egg',
  'minecraft:ender_pearl',
  'minecraft:eye_of_ender_signal',
  'minecraft:fireworks_rocket',
  'minecraft:fishing_hook',
  'minecraft:lingering_potion',
  'minecraft:splash_potion',
  'minecraft:xp_bottle',
  'minecraft:shulker_bullet',
  'minecraft:llama_spit',
  'minecraft:evocation_fang',
  'minecraft:wind_charge_projectile',
  'minecraft:breeze_wind_charge_projectile'
]);

const HOSTILE_ENTITY_TYPES = new Set([
  'minecraft:blaze',
  'minecraft:bogged',
  'minecraft:breeze',
  'minecraft:cave_spider',
  'minecraft:creaking',
  'minecraft:creeper',
  'minecraft:drowned',
  'minecraft:enderman',
  'minecraft:endermite',
  'minecraft:evocation_illager',
  'minecraft:ghast',
  'minecraft:guardian',
  'minecraft:hoglin',
  'minecraft:husk',
  'minecraft:magma_cube',
  'minecraft:phantom',
  'minecraft:piglin_brute',
  'minecraft:pillager',
  'minecraft:ravager',
  'minecraft:shulker',
  'minecraft:silverfish',
  'minecraft:skeleton',
  'minecraft:slime',
  'minecraft:spider',
  'minecraft:stray',
  'minecraft:vex',
  'minecraft:vindicator',
  'minecraft:witch',
  'minecraft:wither_skeleton',
  'minecraft:zoglin',
  'minecraft:zombie',
  'minecraft:zombie_pigman',
  'minecraft:zombie_villager',
  'minecraft:zombie_villager_v2',
  'minecraft:zombified_piglin'
]);

const DEFAULT_ENTITY_TRANSFER_POLICY = Object.freeze({
  enabled: false,
  mode: 'companions_only',
  allowHostileMobs: false,
  allowCustomNamespaceEntities: false,
  allowUnattendedToSleeping: false,
  maxBatchSize: 5,
  maxOwnedPerPcd: 64,
  claimLeaseMs: 30000,
  maxClaimRetries: 3,
  pendingTtlMs: 180000,
  quarantineTtlMs: 86400000,
  allowlist: Object.freeze([]),
  denylist: Object.freeze(['minecraft:villager_v2']),
  pairOverrides: Object.freeze({})
});

function isTier0HardBlocked(typeId) {
  if (typeof typeId !== 'string') return false;
  const normalized = typeId.trim().toLowerCase();
  return TIER0_HARD_BLOCKED_ENTITIES.has(normalized) || normalized.startsWith('futurebridge:');
}

function normalizeEntityTransferPolicy(raw = {}, { strict = false } = {}) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const clampInt = (val, fallback, min, max) => {
    const n = Number(val);
    if (!Number.isInteger(n)) return fallback;
    return Math.max(min, Math.min(max, n));
  };
  let mode = DEFAULT_ENTITY_TRANSFER_POLICY.mode;
  if (src.mode !== undefined) {
    if (src.mode === 'companions_only' || src.mode === 'all_allowed') {
      mode = src.mode;
    } else if (strict) {
      return { ok: false, error: 'invalid_policy_mode', message: 'Policy mode must be companions_only or all_allowed.' };
    }
  }
  const parseTypeList = (input, fallback, rejectTier0) => {
    if (input === undefined) return [...fallback];
    if (!Array.isArray(input)) {
      if (strict) return { error: 'invalid_entity_list', message: 'Expected array of entity typeIds.' };
      return [...fallback];
    }
    const out = [];
    const seen = new Set();
    for (const item of input) {
      if (typeof item !== 'string') {
        if (strict) return { error: 'invalid_entity_type', message: 'Entity typeId must be a string.' };
        continue;
      }
      const t = item.trim().toLowerCase();
      if (!t) continue;
      if (!ENTITY_TYPE_ID_REGEX.test(t)) {
        if (strict) return { error: 'invalid_entity_type', message: `Invalid entity typeId: ${t}` };
        continue;
      }
      if (rejectTier0 && isTier0HardBlocked(t)) {
        if (strict) return { error: 'tier0_cannot_be_allowlisted', message: `Tier-0 hard-blocked entity cannot be allowlisted: ${t}` };
        continue;
      }
      if (!seen.has(t)) {
        seen.add(t);
        out.push(t);
      }
    }
    return out;
  };
  const allowlist = parseTypeList(src.allowlist, DEFAULT_ENTITY_TRANSFER_POLICY.allowlist, true);
  if (!Array.isArray(allowlist)) return { ok: false, ...allowlist };
  const denylist = parseTypeList(src.denylist, DEFAULT_ENTITY_TRANSFER_POLICY.denylist, false);
  if (!Array.isArray(denylist)) return { ok: false, ...denylist };

  const pairOverrides = {};
  if (src.pairOverrides && typeof src.pairOverrides === 'object' && !Array.isArray(src.pairOverrides)) {
    for (const [key, val] of Object.entries(src.pairOverrides)) {
      if (typeof key !== 'string' || !key.startsWith('pair:') || key.length > 180) continue;
      if (val === null || val === undefined || val === 'inherit') continue;
      if (typeof val === 'string') {
        if (val === 'disabled') pairOverrides[key] = { enabled: false };
        else if (val === 'companions_only' || val === 'all_allowed') pairOverrides[key] = { enabled: true, mode: val };
        continue;
      }
      if (typeof val === 'object' && !Array.isArray(val)) {
        const entry = {};
        if (typeof val.enabled === 'boolean') entry.enabled = val.enabled;
        if (val.mode === 'companions_only' || val.mode === 'all_allowed') entry.mode = val.mode;
        if (Object.keys(entry).length > 0) pairOverrides[key] = entry;
      }
    }
  }

  const policy = {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : DEFAULT_ENTITY_TRANSFER_POLICY.enabled,
    mode,
    allowHostileMobs: typeof src.allowHostileMobs === 'boolean' ? src.allowHostileMobs : DEFAULT_ENTITY_TRANSFER_POLICY.allowHostileMobs,
    allowCustomNamespaceEntities: typeof src.allowCustomNamespaceEntities === 'boolean' ? src.allowCustomNamespaceEntities : DEFAULT_ENTITY_TRANSFER_POLICY.allowCustomNamespaceEntities,
    allowUnattendedToSleeping: typeof src.allowUnattendedToSleeping === 'boolean' ? src.allowUnattendedToSleeping : DEFAULT_ENTITY_TRANSFER_POLICY.allowUnattendedToSleeping,
    maxBatchSize: clampInt(src.maxBatchSize, DEFAULT_ENTITY_TRANSFER_POLICY.maxBatchSize, 1, ENTITY_MAX_BATCH_SIZE),
    maxOwnedPerPcd: clampInt(src.maxOwnedPerPcd, DEFAULT_ENTITY_TRANSFER_POLICY.maxOwnedPerPcd, 1, 256),
    claimLeaseMs: clampInt(src.claimLeaseMs, DEFAULT_ENTITY_TRANSFER_POLICY.claimLeaseMs, 5000, 60000),
    maxClaimRetries: clampInt(src.maxClaimRetries, DEFAULT_ENTITY_TRANSFER_POLICY.maxClaimRetries, 1, 5),
    pendingTtlMs: clampInt(src.pendingTtlMs, DEFAULT_ENTITY_TRANSFER_POLICY.pendingTtlMs, 15000, 600000),
    quarantineTtlMs: clampInt(src.quarantineTtlMs, DEFAULT_ENTITY_TRANSFER_POLICY.quarantineTtlMs, 60000, 604800000),
    allowlist,
    denylist,
    pairOverrides
  };
  return strict ? { ok: true, policy } : policy;
}

function evaluateEntityTransferPolicy({
  typeId,
  transferMode = 'accompanied',
  ownerPlayerId = null,
  sourceServerId = null,
  targetServerId = null,
  policy = DEFAULT_ENTITY_TRANSFER_POLICY
} = {}) {
  const normalizedType = typeof typeId === 'string' ? typeId.trim().toLowerCase() : '';
  if (!ENTITY_TYPE_ID_REGEX.test(normalizedType)) {
    return { allowed: false, status: 400, error: 'invalid_entity_type', message: 'Invalid entity typeId format.' };
  }
  if (isTier0HardBlocked(normalizedType)) {
    return { allowed: false, status: 403, error: 'entity_type_hard_blocked', message: `Entity type ${normalizedType} is permanently blocked (Tier 0).` };
  }
  const p = normalizeEntityTransferPolicy(policy);
  if (!p.enabled) {
    return { allowed: false, status: 403, error: 'entity_transfers_disabled', message: 'Entity portal transfers are disabled by policy.' };
  }
  let effectiveMode = p.mode;
  if (sourceServerId && targetServerId) {
    const pairKey = portalPairKey(sourceServerId, targetServerId);
    const override = p.pairOverrides?.[pairKey];
    if (override) {
      if (override.enabled === false) {
        return { allowed: false, status: 403, error: 'entity_transfers_disabled_for_pair', message: 'Entity portal transfers are disabled for this portal pair.' };
      }
      if (override.mode) effectiveMode = override.mode;
    }
  }
  if (p.denylist.includes(normalizedType)) {
    return { allowed: false, status: 403, error: 'entity_type_denied', message: `Entity type ${normalizedType} is blocked by the transfer denylist.` };
  }
  if (p.allowlist.length > 0 && !p.allowlist.includes(normalizedType)) {
    return { allowed: false, status: 403, error: 'entity_type_not_allowlisted', message: `Entity type ${normalizedType} is not in the transfer allowlist.` };
  }
  if (!normalizedType.startsWith('minecraft:') && !p.allowCustomNamespaceEntities) {
    return { allowed: false, status: 403, error: 'custom_namespace_not_allowed', message: 'Custom namespace entities are disabled by policy.' };
  }
  if (HOSTILE_ENTITY_TYPES.has(normalizedType) && !p.allowHostileMobs) {
    return { allowed: false, status: 403, error: 'hostile_mob_not_allowed', message: 'Hostile mob transfers are disabled by policy.' };
  }
  if (effectiveMode === 'companions_only' && (transferMode === 'unattended' || !ownerPlayerId)) {
    return { allowed: false, status: 403, error: 'unattended_transfers_not_allowed', message: 'Only owned/accompanied companions are allowed in companions_only mode.' };
  }
  return { allowed: true, effectiveMode, typeId: normalizedType };
}

function measureJsonDepth(value, current = 0, limit = ENTITY_MAX_JSON_DEPTH) {
  if (value === null || typeof value !== 'object') return current;
  const next = current + 1;
  if (next > limit) return next;
  let maxDepth = next;
  const children = Array.isArray(value) ? value : Object.values(value);
  for (const child of children) {
    const d = measureJsonDepth(child, next, limit);
    if (d > maxDepth) maxDepth = d;
    if (maxDepth > limit) return maxDepth;
  }
  return maxDepth;
}

function validateContainerItems(items, depth, state) {
  if (!Array.isArray(items)) {
    return { ok: false, status: 400, error: 'container_limit_exceeded', message: 'Container items must be an array.' };
  }
  if (depth > ENTITY_MAX_CONTAINER_DEPTH) {
    return { ok: false, status: 400, error: 'payload_depth_exceeded', message: `Container nesting exceeds max depth ${ENTITY_MAX_CONTAINER_DEPTH}.` };
  }
  if (items.length > ENTITY_MAX_CONTAINER_SLOTS) {
    return { ok: false, status: 400, error: 'container_limit_exceeded', message: `Container exceeds max ${ENTITY_MAX_CONTAINER_SLOTS} slots.` };
  }
  for (const item of items) {
    if (item === null || item === undefined) continue;
    if (typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, status: 400, error: 'container_limit_exceeded', message: 'Invalid container item entry.' };
    }
    const nested = item.items || item.container || item.contents || item.shulkerItems || item.bundleItems;
    if (nested !== undefined) {
      if (depth >= ENTITY_MAX_CONTAINER_DEPTH) {
        return { ok: false, status: 400, error: 'payload_depth_exceeded', message: `Container nesting exceeds max depth ${ENTITY_MAX_CONTAINER_DEPTH}.` };
      }
      const sub = validateContainerItems(nested, depth + 1, state);
      if (!sub.ok) return sub;
    } else {
      const amount = item.amount ?? item.count ?? 1;
      if (!Number.isInteger(amount) || amount < 1 || amount > 64) {
        return { ok: false, status: 400, error: 'container_limit_exceeded', message: 'Container item stack size must be integer 1..64.' };
      }
      state.leafItems += 1;
      if (state.leafItems > ENTITY_MAX_LEAF_ITEMS) {
        return { ok: false, status: 400, error: 'container_limit_exceeded', message: `Total container leaf items exceed max ${ENTITY_MAX_LEAF_ITEMS}.` };
      }
    }
  }
  return { ok: true };
}

const RAW_PLAYER_NAME_KEYS = new Set([
  'playername',
  'username',
  'mcusername',
  'gamertag',
  'rawusername',
  'rawplayername',
  'player_name',
  'mc_username',
  'ownername',
  'owner_name'
]);

function stripRawPlayerNameDeep(value, depth = 0) {
  if (value === null || value === undefined || typeof value !== 'object' || depth > 20) return value;
  if (Array.isArray(value)) {
    return value.map(item => stripRawPlayerNameDeep(item, depth + 1));
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (RAW_PLAYER_NAME_KEYS.has(k.toLowerCase())) continue;
    out[k] = stripRawPlayerNameDeep(v, depth + 1);
  }
  return out;
}

function hasNestedXuidField(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 20) return false;
  if (Array.isArray(value)) {
    return value.some(item => hasNestedXuidField(item, depth + 1));
  }
  if (hasXuidField(value)) return true;
  for (const v of Object.values(value)) {
    if (v && typeof v === 'object' && hasNestedXuidField(v, depth + 1)) return true;
  }
  return false;
}

function validateEntityTransferPayload(entityObj) {
  if (!entityObj || typeof entityObj !== 'object' || Array.isArray(entityObj)) {
    return { ok: false, status: 400, error: 'invalid_entity_payload', message: 'Entity payload must be a JSON object.' };
  }
  if (hasNestedXuidField(entityObj)) {
    return { ok: false, status: 400, error: 'xuid_not_supported', message: 'Raw XUID fields are prohibited.' };
  }
  if (measureJsonDepth(entityObj, 0, ENTITY_MAX_JSON_DEPTH) > ENTITY_MAX_JSON_DEPTH) {
    return { ok: false, status: 400, error: 'payload_depth_exceeded', message: `Entity payload exceeds max JSON depth ${ENTITY_MAX_JSON_DEPTH}.` };
  }
  if (typeof entityObj.typeId !== 'string' || !ENTITY_TYPE_ID_REGEX.test(entityObj.typeId)) {
    return { ok: false, status: 400, error: 'invalid_entity_type', message: 'Entity typeId must match lowercase namespace:identifier format.' };
  }
  const typeId = entityObj.typeId;

  // Name tag / customName validation
  let customName = null;
  for (const field of ['nameTag', 'customName']) {
    if (entityObj[field] !== undefined && entityObj[field] !== null) {
      if (typeof entityObj[field] !== 'string') {
        return { ok: false, status: 400, error: 'invalid_name_tag', message: `${field} must be a string.` };
      }
      if (/[\x00-\x1F\x7F]/.test(entityObj[field]) || entityObj[field].length > ENTITY_MAX_NAME_LENGTH) {
        return { ok: false, status: 400, error: 'invalid_name_tag', message: `${field} must be <= ${ENTITY_MAX_NAME_LENGTH} chars without control characters.` };
      }
      if (customName === null) customName = entityObj[field];
    }
  }

  // Vitals / attributes
  for (const field of ['health', 'maxHealth']) {
    if (entityObj[field] !== undefined && entityObj[field] !== null) {
      if (typeof entityObj[field] !== 'number' || !Number.isFinite(entityObj[field]) || entityObj[field] < 1 || entityObj[field] > 1024) {
        return { ok: false, status: 400, error: 'invalid_entity_attributes', message: `${field} must be a finite number between 1 and 1024.` };
      }
    }
  }
  for (const field of ['variant', 'markVariant', 'color', 'collarColor']) {
    if (entityObj[field] !== undefined && entityObj[field] !== null) {
      if (typeof entityObj[field] !== 'number' || !Number.isInteger(entityObj[field]) || entityObj[field] < 0 || entityObj[field] > 64) {
        return { ok: false, status: 400, error: 'invalid_entity_attributes', message: `${field} must be an integer between 0 and 64.` };
      }
    }
  }
  for (const field of ['isBaby', 'isTamed', 'tamed', 'isSaddled', 'isChested', 'isSitting']) {
    if (entityObj[field] !== undefined && entityObj[field] !== null && typeof entityObj[field] !== 'boolean') {
      return { ok: false, status: 400, error: 'invalid_entity_attributes', message: `${field} must be a boolean.` };
    }
  }

  // Tags
  if (entityObj.tags !== undefined && entityObj.tags !== null) {
    if (!Array.isArray(entityObj.tags) || entityObj.tags.length > ENTITY_MAX_TAGS) {
      return { ok: false, status: 400, error: 'invalid_entity_tags', message: `tags must be an array of at most ${ENTITY_MAX_TAGS} items.` };
    }
    for (const tag of entityObj.tags) {
      if (typeof tag !== 'string' || tag.length > ENTITY_MAX_TAG_LENGTH || !ENTITY_TAG_REGEX.test(tag)) {
        return { ok: false, status: 400, error: 'invalid_entity_tags', message: 'Invalid entity tag format.' };
      }
      const lowerTag = tag.toLowerCase();
      if (RESERVED_TAG_PREFIXES.some(pref => lowerTag.startsWith(pref))) {
        return { ok: false, status: 400, error: 'invalid_entity_tags', message: `Reserved tag prefix is not allowed: ${tag}` };
      }
    }
  }

  // Effects
  if (entityObj.effects !== undefined && entityObj.effects !== null) {
    if (!Array.isArray(entityObj.effects) || entityObj.effects.length > ENTITY_MAX_EFFECTS) {
      return { ok: false, status: 400, error: 'invalid_entity_effects', message: `effects must be an array of at most ${ENTITY_MAX_EFFECTS} items.` };
    }
    const maxExpiresAt = Date.now() + 3_600_000;
    for (const eff of entityObj.effects) {
      if (!eff || typeof eff !== 'object' || Array.isArray(eff)) {
        return { ok: false, status: 400, error: 'invalid_entity_effects', message: 'Each effect must be an object.' };
      }
      const effId = eff.typeId ?? eff.id;
      if (typeof effId !== 'string' || !/^[a-z0-9_.:-]{1,64}$/.test(effId)) {
        return { ok: false, status: 400, error: 'invalid_entity_effects', message: 'Invalid effect identifier.' };
      }
      const amp = eff.amplifier ?? 0;
      if (typeof amp !== 'number' || !Number.isInteger(amp) || amp < 0 || amp > 4) {
        return { ok: false, status: 400, error: 'invalid_entity_effects', message: 'Effect amplifier must be an integer 0..4.' };
      }
      if (eff.duration !== undefined && (!Number.isInteger(eff.duration) || eff.duration < 1 || eff.duration > 72000)) {
        return { ok: false, status: 400, error: 'invalid_entity_effects', message: 'Effect duration must be an integer 1..72000 ticks.' };
      }
      if (eff.expiresAtMs !== undefined && (typeof eff.expiresAtMs !== 'number' || !Number.isFinite(eff.expiresAtMs) || eff.expiresAtMs > maxExpiresAt)) {
        return { ok: false, status: 400, error: 'invalid_entity_effects', message: 'Effect expiresAtMs exceeds 1 hour maximum.' };
      }
    }
  }

  // Dynamic properties
  if (entityObj.dynamicProperties !== undefined && entityObj.dynamicProperties !== null) {
    if (typeof entityObj.dynamicProperties !== 'object' || Array.isArray(entityObj.dynamicProperties)) {
      return { ok: false, status: 400, error: 'invalid_dynamic_properties', message: 'dynamicProperties must be a plain object.' };
    }
    const keys = Object.keys(entityObj.dynamicProperties);
    if (keys.length > ENTITY_MAX_DYNAMIC_PROPS) {
      return { ok: false, status: 400, error: 'invalid_dynamic_properties', message: `dynamicProperties may have at most ${ENTITY_MAX_DYNAMIC_PROPS} keys.` };
    }
    for (const k of keys) {
      const lk = k.toLowerCase();
      if (RESERVED_DYNPROP_PREFIXES.some(pref => lk.startsWith(pref))) {
        return { ok: false, status: 400, error: 'invalid_dynamic_properties', message: `Reserved dynamicProperty prefix is not allowed: ${k}` };
      }
      const v = entityObj.dynamicProperties[k];
      const validVal = (typeof v === 'string' && v.length <= 128) || (typeof v === 'number' && Number.isFinite(v)) || typeof v === 'boolean';
      if (!validVal) {
        return { ok: false, status: 400, error: 'invalid_dynamic_properties', message: `Invalid dynamicProperty value for ${k}.` };
      }
    }
  }

  // Containers
  const containerState = { leafItems: 0 };
  for (const field of ['container', 'inventory', 'containerItems']) {
    if (entityObj[field] !== undefined && entityObj[field] !== null) {
      const check = validateContainerItems(entityObj[field], 1, containerState);
      if (!check.ok) return check;
    }
  }

  // Privacy strip (recursive, case-insensitive) & size check
  const sanitized = stripRawPlayerNameDeep(stripRawPlayerName(entityObj));
  const serialized = JSON.stringify(sanitized);
  const payloadBytes = Buffer.byteLength(serialized, 'utf8');
  if (payloadBytes > ENTITY_MAX_PAYLOAD_BYTES) {
    return { ok: false, status: 413, error: 'entity_payload_too_large', message: `Serialized entity payload exceeds ${ENTITY_MAX_PAYLOAD_BYTES} bytes.` };
  }
  const payloadSha256 = sha256(serialized);
  return { ok: true, sanitized, serialized, payloadBytes, payloadSha256, typeId, customName };
}

function validateEntityPortalRoute({
  sourceServerId,
  targetServerId,
  sourceServerRow = null,
  targetServerRow = null,
  blocklist = [],
  portalsEnabled = true,
  blockedPairs = [],
  activePortalPairExists = false
} = {}) {
  if (!sourceServerId || !targetServerId || sourceServerId === targetServerId) {
    return { ok: false, status: 400, error: 'invalid_portal_route', message: 'Distinct sourceServerId and targetServerId are required.' };
  }
  if (!portalsEnabled) {
    return { ok: false, status: 403, error: 'portals_disabled', message: 'Portals are currently disabled by an administrator.' };
  }
  const blockSet = blocklist instanceof Set ? blocklist : new Set(blocklist);
  if (blockSet.has(sourceServerId) || blockSet.has(targetServerId)) {
    return { ok: false, status: 403, error: 'server_blocked', message: 'Source or target server is blocklisted.' };
  }
  if (!isServerActivelyEnrolled(sourceServerRow) || !isServerActivelyEnrolled(targetServerRow)) {
    return { ok: false, status: 403, error: 'server_not_enrolled', message: 'Both source and target servers must be actively enrolled.' };
  }
  const pairKey = portalPairKey(sourceServerId, targetServerId);
  const blockedSet = blockedPairs instanceof Set ? blockedPairs : new Set(blockedPairs);
  if (blockedSet.has(pairKey) || blockedSet.has(sourceServerId) || blockedSet.has(targetServerId)) {
    return { ok: false, status: 403, error: 'portal_flow_blocked', message: 'Portal flow between these servers is currently blocked.' };
  }
  if (!activePortalPairExists) {
    return { ok: false, status: 409, error: 'portal_pair_inactive', message: 'No active bidirectional portal pair connects source and target servers.' };
  }
  return { ok: true, pairKey };
}

function validatePortalDimensions(width, height) {
  const resolvedWidth = width === undefined ? PORTAL_DEFAULT_WIDTH : width;
  const resolvedHeight = height === undefined ? PORTAL_DEFAULT_HEIGHT : height;
  const validW = typeof resolvedWidth === 'number' && Number.isInteger(resolvedWidth) && resolvedWidth >= PORTAL_MIN_WIDTH && resolvedWidth <= PORTAL_MAX_WIDTH;
  const validH = typeof resolvedHeight === 'number' && Number.isInteger(resolvedHeight) && resolvedHeight >= PORTAL_MIN_HEIGHT && resolvedHeight <= PORTAL_MAX_HEIGHT;
  if (!validW || !validH) {
    return {
      ok: false,
      error: 'invalid_portal_dimensions',
      message: `Portal dimensions must be integers with width ${PORTAL_MIN_WIDTH}-${PORTAL_MAX_WIDTH} and height ${PORTAL_MIN_HEIGHT}-${PORTAL_MAX_HEIGHT}.`
    };
  }
  return { ok: true, width: resolvedWidth, height: resolvedHeight };
}

function portalPairKey(serverA, serverB) {
  return `pair:${[String(serverA), String(serverB)].sort().join('<->')}`;
}

function isServerActivelyEnrolled(row) {
  return !!(
    row &&
    typeof row.auth_token_hash === 'string' &&
    row.auth_token_hash.length > 0 &&
    row.status !== 'suspended' &&
    row.status !== 'pending_approval'
  );
}

async function recalculatePortalPair(conn, serverA, serverB) {
  const pairKey = portalPairKey(serverA, serverB);
  const colorKey = portalColorKey(pairKey);
  const [rows] = await conn.execute(
    'SELECT portal_id, server_id, target_server_id FROM fb_portals WHERE pattern_key=? ORDER BY created_at ASC',
    [pairKey]
  );
  const [srvRows] = await conn.execute(
    'SELECT server_id, status, auth_token_hash FROM fb_sten_servers WHERE server_id IN (?, ?)',
    [serverA, serverB]
  );
  const enrolledSet = new Set(srvRows.filter(isServerActivelyEnrolled).map(r => r.server_id));
  const bothEnrolled = enrolledSet.has(serverA) && enrolledSet.has(serverB);
  const hasAtoB = rows.some(r => r.server_id === serverA && r.target_server_id === serverB);
  const hasBtoA = rows.some(r => r.server_id === serverB && r.target_server_id === serverA);
  const isPaired = bothEnrolled && hasAtoB && hasBtoA;
  if (isPaired) {
    await conn.execute('UPDATE fb_portals SET active=1, color_key=? WHERE pattern_key=?', [colorKey, pairKey]);
    return { status: 'active', active: true, pairKey, colorKey };
  }
  await conn.execute('UPDATE fb_portals SET active=0, color_key=? WHERE pattern_key=?', [colorKey, pairKey]);
  return { status: bothEnrolled ? 'pending_pair' : 'server_unavailable', active: false, pairKey, colorKey };
}

async function deactivatePortalsForServer(conn, serverId, bumpPortalVersion = () => {}) {
  const [affected] = await conn.execute(
    'SELECT DISTINCT server_id, target_server_id FROM fb_portals WHERE server_id=? OR target_server_id=?',
    [serverId, serverId]
  );
  await conn.execute(
    'UPDATE fb_portals SET active=0 WHERE server_id=? OR target_server_id=?',
    [serverId, serverId]
  );
  const seenPairs = new Set();
  for (const row of affected) {
    if (!row.server_id || !row.target_server_id) continue;
    const key = portalPairKey(row.server_id, row.target_server_id);
    if (seenPairs.has(key)) continue;
    seenPairs.add(key);
    await recalculatePortalPair(conn, row.server_id, row.target_server_id);
  }
  bumpPortalVersion();
  return { affectedPairs: seenPairs.size };
}

function evaluatePortalList(rows, { portalsEnabled = true, blockedPairs = [], enrolledServerIds = new Set() } = {}) {
  const blockedSet = blockedPairs instanceof Set ? blockedPairs : new Set(blockedPairs);
  const enrolledSet = enrolledServerIds instanceof Set ? enrolledServerIds : new Set(enrolledServerIds);
  return rows.map(r => {
    const flowBlocked = !portalsEnabled || blockedSet.has(r.pairKey);
    const targetEnrolled = !!(r.targetServerId && enrolledSet.has(r.targetServerId));
    const active = !!r.active && !flowBlocked && targetEnrolled;
    const rawW = Number(r.width);
    const rawH = Number(r.height);
    const width = Number.isInteger(rawW) && rawW >= PORTAL_MIN_WIDTH && rawW <= PORTAL_MAX_WIDTH ? rawW : PORTAL_DEFAULT_WIDTH;
    const height = Number.isInteger(rawH) && rawH >= PORTAL_MIN_HEIGHT && rawH <= PORTAL_MAX_HEIGHT ? rawH : PORTAL_DEFAULT_HEIGHT;
    return { ...r, width, height, active, flowBlocked, targetEnrolled };
  });
}

function resolveConsentJoinPolicies({
  playerId = null,
  mandatoryConsent = false,
  presence = null,
  homeJoinOnly = true,
  lastSessionJoin = false,
  forceNewcomersHome = true,
  homeServer = null
} = {}) {
  const lastServerId = playerId ? (presence?.lastServerId || presence?.currentServerId || null) : null;
  const lastPosition = playerId ? (presence?.lastPosition || null) : null;
  const isNewcomer = !playerId || (!lastServerId && !mandatoryConsent);
  const effectiveLastSessionJoin = !!lastSessionJoin;
  const effectiveHomeJoinOnly = effectiveLastSessionJoin ? false : !!homeJoinOnly;
  return {
    lastServerId,
    lastPosition,
    isNewcomer,
    homeJoinOnly: effectiveHomeJoinOnly,
    lastSessionJoin: effectiveLastSessionJoin,
    forceNewcomersHome: !!forceNewcomersHome,
    homeServer: homeServer || null
  };
}

function evaluateLastSessionRedirect({
  serverId,
  lastSessionJoin = false,
  forceNewcomersHome = true,
  presence = null,
  targetServer = null,
  homeServer = null
} = {}) {
  if (!lastSessionJoin) {
    return { status: 200, body: { redirect: false, reason: 'feature_disabled' } };
  }
  const targetId = presence?.lastServerId || null;
  if (!targetId) {
    return {
      status: 200,
      body: {
        redirect: false,
        reason: 'newcomer_no_last_session',
        isNewcomer: true,
        forceNewcomersHome: !!forceNewcomersHome,
        homeServer: homeServer || null
      }
    };
  }
  if (targetId === serverId) {
    return { status: 200, body: { redirect: false, reason: 'same_or_unknown_server' } };
  }
  if (!targetServer) {
    return { status: 200, body: { redirect: false, reason: 'target_missing' } };
  }
  if (!isServerActivelyEnrolled(targetServer)) {
    return { status: 200, body: { redirect: false, reason: 'target_deregistered', serverId: targetServer.serverId } };
  }
  if (targetServer.status !== 'online') {
    return {
      status: 409,
      body: { redirect: false, error: 'target_offline', serverId: targetServer.serverId, serverName: targetServer.serverName }
    };
  }
  if (!targetServer.transferHost || !targetServer.transferPort) {
    return {
      status: 409,
      body: { redirect: false, error: 'missing_endpoint', serverId: targetServer.serverId, serverName: targetServer.serverName }
    };
  }
  return {
    status: 200,
    shouldQueueArrival: true,
    server: targetServer
  };
}

module.exports = {
  PORTAL_MIN_WIDTH,
  PORTAL_MAX_WIDTH,
  PORTAL_MIN_HEIGHT,
  PORTAL_MAX_HEIGHT,
  PORTAL_DEFAULT_WIDTH,
  PORTAL_DEFAULT_HEIGHT,
  ENTITY_MAX_REQUEST_BYTES,
  ENTITY_MAX_PAYLOAD_BYTES,
  ENTITY_MAX_BATCH_SIZE,
  ENTITY_MAX_JSON_DEPTH,
  ENTITY_MAX_CONTAINER_DEPTH,
  ENTITY_MAX_CONTAINER_SLOTS,
  ENTITY_MAX_LEAF_ITEMS,
  ENTITY_MAX_NAME_LENGTH,
  ENTITY_MAX_TAGS,
  ENTITY_MAX_TAG_LENGTH,
  ENTITY_MAX_EFFECTS,
  ENTITY_MAX_DYNAMIC_PROPS,
  ENTITY_TYPE_ID_REGEX,
  TIER0_HARD_BLOCKED_ENTITIES,
  HOSTILE_ENTITY_TYPES,
  DEFAULT_ENTITY_TRANSFER_POLICY,
  isTier0HardBlocked,
  normalizeEntityTransferPolicy,
  evaluateEntityTransferPolicy,
  hasNestedXuidField,
  stripRawPlayerNameDeep,
  validateEntityTransferPayload,
  validateEntityPortalRoute,
  validatePortalDimensions,
  portalPairKey,
  isServerActivelyEnrolled,
  recalculatePortalPair,
  deactivatePortalsForServer,
  evaluatePortalList,
  resolveConsentJoinPolicies,
  evaluateLastSessionRedirect
};
