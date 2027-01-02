'use strict';

const { sha256 } = require('./identity');

const NAMESPACE_REGEX = /^[a-z][a-z0-9_-]{1,63}$/;
const ENTRY_KEY_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/;
const OPERATION_ID_REGEX = /^[a-zA-Z0-9_-]{1,100}$/; // leaves room for "custom:" prefix in fb_pcd_ops (VARCHAR(120))

const RESERVED_NAMESPACES = new Set([
  'futurebridge', 'fb', 'minecraft', 'mojang', 'system', 'admin', 'internal', 'core',
  'ppi', 'pcd', 'spi', 'sten', 'pen', 'default', 'global',
  'constructor', 'prototype', '__proto__', 'tostring', 'valueof'
]);

const RESERVED_JS_KEYS = new Set([
  '__proto__', 'constructor', 'prototype', 'tostring', 'valueof'
]);

const PROTOTYPE_POLLUTION_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

// Normalized (lowercase alphanumeric only) identity/PII keys rejected recursively at any depth.
const FORBIDDEN_PII_KEYS = new Set([
  'xuid', 'playerxuid', 'minecraftxuid', 'xboxuid',
  'playername', 'displayname', 'username', 'gamertag',
  'nametag', 'minecraftname', 'mcusername', 'rawusername',
  'sourceserver', 'claimtoken', 'claimowner'
]);

const MAX_PAYLOAD_DEPTH = 8;
const MAX_BATCH_OPS = 32;
const MAX_BATCH_BODY_BYTES = 262144; // 256 KB
const MAX_SINGLE_BODY_BYTES = 65536; // 64 KB (accommodates 32 KB ceiling + envelope)
const MAX_POLICY_LIST_LEN = 256;

const DEFAULT_CUSTOM_PCD_POLICY = Object.freeze({
  enabled: false,
  mode: 'allowlist',
  allowedNamespaces: Object.freeze([]),
  blockedNamespaces: Object.freeze([]),
  maxEntryBytes: 16384,
  maxEntriesPerNamespace: 32,
  maxNamespacesPerPcd: 16,
  maxTotalBytesPerPcd: 262144
});

const POLICY_LIMITS = Object.freeze({
  maxEntryBytes: Object.freeze({ min: 1024, max: 32768 }),
  maxEntriesPerNamespace: Object.freeze({ min: 1, max: 64 }),
  maxNamespacesPerPcd: Object.freeze({ min: 1, max: 32 }),
  maxTotalBytesPerPcd: Object.freeze({ min: 16384, max: 524288 })
});

const VALID_DELIVERY_MODES = new Set(['persistent', 'consume_once']);
const VALID_SYNC_ORIGINS = new Set(['manual', 'fsync', 'script']);

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function validateNamespace(ns) {
  if (typeof ns !== 'string' || !NAMESPACE_REGEX.test(ns)) {
    return {
      ok: false,
      error: 'invalid_namespace',
      message: 'Namespace must match /^[a-z][a-z0-9_-]{1,63}$/.'
    };
  }
  if (RESERVED_NAMESPACES.has(ns)) {
    return {
      ok: false,
      error: 'reserved_namespace',
      message: `Namespace '${ns}' is reserved and cannot be used.`
    };
  }
  return { ok: true, value: ns };
}

function validateEntryKey(key) {
  if (typeof key !== 'string' || !ENTRY_KEY_REGEX.test(key) || key.includes('..')) {
    return {
      ok: false,
      error: 'invalid_entry_key',
      message: 'Entry key must match /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/ and must not contain "..".'
    };
  }
  // Canonical lowercase normalization (Aegis Lock Stage 1 advisory #1) so Communal (*_ci)
  // and Individual collations never collide unexpectedly.
  const normalized = key.toLowerCase();
  if (RESERVED_JS_KEYS.has(normalized)) {
    return {
      ok: false,
      error: 'invalid_entry_key',
      message: 'Entry key uses a reserved identifier.'
    };
  }
  return { ok: true, value: normalized };
}

function validateOperationId(opId) {
  if (typeof opId !== 'string' || !OPERATION_ID_REGEX.test(opId)) {
    return {
      ok: false,
      error: 'invalid_operation_id',
      message: 'operationId must match /^[a-zA-Z0-9_-]{1,100}$/.'
    };
  }
  return { ok: true, value: opId, scoped: `custom:${opId}` };
}

function validateDeliveryMode(mode) {
  if (mode === undefined) return { ok: true, value: 'persistent' };
  if (typeof mode !== 'string' || !VALID_DELIVERY_MODES.has(mode)) {
    return {
      ok: false,
      error: 'invalid_delivery_mode',
      message: 'deliveryMode must be "persistent" or "consume_once".'
    };
  }
  return { ok: true, value: mode };
}

function validateSchemaVersion(version) {
  if (version === undefined) return { ok: true, value: 1 };
  if (!Number.isInteger(version) || version < 1 || version > 65535) {
    return {
      ok: false,
      error: 'invalid_schema_version',
      message: 'schemaVersion must be an integer between 1 and 65535.'
    };
  }
  return { ok: true, value: version };
}

function validateSyncOrigin(origin) {
  if (origin === undefined) return { ok: true, value: 'script' };
  if (typeof origin !== 'string' || !VALID_SYNC_ORIGINS.has(origin)) {
    return {
      ok: false,
      error: 'invalid_sync_origin',
      message: 'syncOrigin must be "manual", "fsync", or "script".'
    };
  }
  return { ok: true, value: origin };
}

function validateExpectedRevision(value) {
  if (value === undefined) return { ok: true, value: undefined };
  if (!Number.isInteger(value) || value < 0) {
    return {
      ok: false,
      error: 'invalid_expected_revision',
      message: 'expectedRevision must be a non-negative integer.'
    };
  }
  return { ok: true, value };
}

function normalizePiiKey(key) {
  return String(key).toLowerCase().replace(/[^a-z0-9]/g, '');
}

function scanCustomPayload(value, depth = 0) {
  if (depth > MAX_PAYLOAD_DEPTH) {
    return { ok: false, error: 'payload_depth_exceeded', message: `Payload exceeds maximum nesting depth of ${MAX_PAYLOAD_DEPTH}.` };
  }
  if (value === null) return { ok: true };
  const t = typeof value;
  if (t === 'boolean' || t === 'string') return { ok: true };
  if (t === 'number') {
    if (!Number.isFinite(value)) {
      return { ok: false, error: 'invalid_payload_type', message: 'Non-finite numbers are not allowed in custom payloads.' };
    }
    return { ok: true };
  }
  if (t !== 'object') {
    return { ok: false, error: 'invalid_payload_type', message: 'Custom payload contains an unsupported value type.' };
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const res = scanCustomPayload(value[i], depth + 1);
      if (!res.ok) return res;
    }
    return { ok: true };
  }
  if (!isPlainObject(value)) {
    return { ok: false, error: 'invalid_payload_type', message: 'Custom payload objects must be plain JSON objects.' };
  }
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    if (PROTOTYPE_POLLUTION_KEYS.has(key)) {
      return { ok: false, error: 'prototype_pollution_key', message: 'Forbidden object key in custom payload.' };
    }
    const normalized = normalizePiiKey(key);
    if (FORBIDDEN_PII_KEYS.has(normalized)) {
      return { ok: false, error: 'pii_field_forbidden', message: 'Forbidden identity or PII field detected in custom payload.' };
    }
    const res = scanCustomPayload(value[key], depth + 1);
    if (!res.ok) return res;
  }
  return { ok: true };
}

function canonicalJsonStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const parts = new Array(value.length);
    for (let i = 0; i < value.length; i += 1) {
      parts[i] = canonicalJsonStringify(value[i]);
    }
    return '[' + parts.join(',') + ']';
  }
  const keys = Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const parts = new Array(keys.length);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    parts[i] = JSON.stringify(k) + ':' + canonicalJsonStringify(value[k]);
  }
  return '{' + parts.join(',') + '}';
}

function validateAndCanonicalizePayload(payload, maxEntryBytes) {
  if (payload === undefined) {
    return { ok: false, error: 'payload_required', message: 'Request body must include a payload field.' };
  }
  const scan = scanCustomPayload(payload, 0);
  if (!scan.ok) return scan;
  const canonicalJson = canonicalJsonStringify(payload);
  const payloadBytes = Buffer.byteLength(canonicalJson, 'utf8');
  const limit = Number.isInteger(maxEntryBytes) && maxEntryBytes > 0
    ? Math.min(maxEntryBytes, POLICY_LIMITS.maxEntryBytes.max)
    : DEFAULT_CUSTOM_PCD_POLICY.maxEntryBytes;
  if (payloadBytes > limit) {
    return {
      ok: false,
      error: 'payload_too_large',
      message: `Canonical payload (${payloadBytes} bytes) exceeds limit (${limit} bytes).`,
      payloadBytes,
      maxEntryBytes: limit
    };
  }
  const payloadSha256 = sha256(canonicalJson);
  return { ok: true, canonicalJson, payloadBytes, payloadSha256 };
}

function clampLimit(val, field, fallback) {
  const { min, max } = POLICY_LIMITS[field];
  const n = Number(val);
  if (!Number.isFinite(n)) return { value: fallback, clamped: false };
  const intVal = Math.trunc(n);
  if (intVal < min) return { value: min, clamped: true };
  if (intVal > max) return { value: max, clamped: true };
  return { value: intVal, clamped: intVal !== n };
}

function sanitizeNamespaceList(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  for (const item of raw) {
    if (seen.size >= MAX_POLICY_LIST_LEN) break;
    const v = validateNamespace(item);
    if (v.ok) seen.add(v.value);
  }
  return [...seen].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function normalizeCustomPcdPolicy(raw) {
  if (!isPlainObject(raw)) {
    return {
      enabled: false,
      mode: 'allowlist',
      allowedNamespaces: [],
      blockedNamespaces: [],
      maxEntryBytes: DEFAULT_CUSTOM_PCD_POLICY.maxEntryBytes,
      maxEntriesPerNamespace: DEFAULT_CUSTOM_PCD_POLICY.maxEntriesPerNamespace,
      maxNamespacesPerPcd: DEFAULT_CUSTOM_PCD_POLICY.maxNamespacesPerPcd,
      maxTotalBytesPerPcd: DEFAULT_CUSTOM_PCD_POLICY.maxTotalBytesPerPcd
    };
  }
  const mode = raw.mode === 'blocklist' ? 'blocklist' : 'allowlist';
  const allowedNamespaces = sanitizeNamespaceList(raw.allowedNamespaces);
  const blockedNamespaces = sanitizeNamespaceList(raw.blockedNamespaces);
  return {
    enabled: raw.enabled === true,
    mode,
    allowedNamespaces,
    blockedNamespaces,
    maxEntryBytes: clampLimit(raw.maxEntryBytes, 'maxEntryBytes', DEFAULT_CUSTOM_PCD_POLICY.maxEntryBytes).value,
    maxEntriesPerNamespace: clampLimit(raw.maxEntriesPerNamespace, 'maxEntriesPerNamespace', DEFAULT_CUSTOM_PCD_POLICY.maxEntriesPerNamespace).value,
    maxNamespacesPerPcd: clampLimit(raw.maxNamespacesPerPcd, 'maxNamespacesPerPcd', DEFAULT_CUSTOM_PCD_POLICY.maxNamespacesPerPcd).value,
    maxTotalBytesPerPcd: clampLimit(raw.maxTotalBytesPerPcd, 'maxTotalBytesPerPcd', DEFAULT_CUSTOM_PCD_POLICY.maxTotalBytesPerPcd).value
  };
}

function validateNamespaceListPatch(list, fieldName) {
  if (!Array.isArray(list)) {
    return { ok: false, error: 'invalid_policy', message: `${fieldName} must be an array of namespaces.` };
  }
  if (list.length > MAX_POLICY_LIST_LEN) {
    return { ok: false, error: 'invalid_policy', message: `${fieldName} cannot exceed ${MAX_POLICY_LIST_LEN} entries.` };
  }
  const seen = new Set();
  for (const item of list) {
    const v = validateNamespace(item);
    if (!v.ok) {
      return { ok: false, error: v.error, message: `${fieldName}: ${v.message}` };
    }
    seen.add(v.value);
  }
  return { ok: true, value: [...seen].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)) };
}

function validateCustomPcdPolicyPatch(patch, currentPolicy = DEFAULT_CUSTOM_PCD_POLICY) {
  if (!isPlainObject(patch)) {
    return { ok: false, error: 'invalid_policy', message: 'Policy body must be a JSON object.' };
  }
  const current = normalizeCustomPcdPolicy(currentPolicy);
  const next = {
    enabled: current.enabled,
    mode: current.mode,
    allowedNamespaces: [...current.allowedNamespaces],
    blockedNamespaces: [...current.blockedNamespaces],
    maxEntryBytes: current.maxEntryBytes,
    maxEntriesPerNamespace: current.maxEntriesPerNamespace,
    maxNamespacesPerPcd: current.maxNamespacesPerPcd,
    maxTotalBytesPerPcd: current.maxTotalBytesPerPcd
  };
  const clamped = [];

  if (Object.hasOwn(patch, 'enabled')) {
    if (typeof patch.enabled !== 'boolean') {
      return { ok: false, error: 'invalid_policy', message: 'enabled must be a boolean.' };
    }
    next.enabled = patch.enabled;
  }
  if (Object.hasOwn(patch, 'mode')) {
    if (patch.mode !== 'allowlist' && patch.mode !== 'blocklist') {
      return { ok: false, error: 'invalid_policy', message: 'mode must be "allowlist" or "blocklist".' };
    }
    next.mode = patch.mode;
  }
  if (Object.hasOwn(patch, 'allowedNamespaces')) {
    const r = validateNamespaceListPatch(patch.allowedNamespaces, 'allowedNamespaces');
    if (!r.ok) return r;
    next.allowedNamespaces = r.value;
  }
  if (Object.hasOwn(patch, 'blockedNamespaces')) {
    const r = validateNamespaceListPatch(patch.blockedNamespaces, 'blockedNamespaces');
    if (!r.ok) return r;
    next.blockedNamespaces = r.value;
  }
  const blockedSet = new Set(next.blockedNamespaces);
  for (const ns of next.allowedNamespaces) {
    if (blockedSet.has(ns)) {
      return { ok: false, error: 'namespace_in_both_lists', message: `Namespace '${ns}' cannot appear in both allowedNamespaces and blockedNamespaces.` };
    }
  }
  for (const field of Object.keys(POLICY_LIMITS)) {
    if (Object.hasOwn(patch, field)) {
      if (typeof patch[field] !== 'number' || !Number.isFinite(patch[field])) {
        return { ok: false, error: 'invalid_policy', message: `${field} must be a finite number.` };
      }
      const c = clampLimit(patch[field], field, current[field]);
      next[field] = c.value;
      if (c.clamped) clamped.push(field);
    }
  }
  return { ok: true, policy: next, clamped };
}

function isNamespaceAllowed(namespace, policy) {
  const v = validateNamespace(namespace);
  if (!v.ok) return false;
  const p = normalizeCustomPcdPolicy(policy);
  if (p.blockedNamespaces.includes(v.value)) return false;
  if (p.mode === 'blocklist') return true;
  return p.allowedNamespaces.includes(v.value);
}

function createCustomPcdRateLimiter({
  windowMs = 60_000,
  maxRequests = 60,
  maxBuckets = 10_000,
  nowFn = Date.now
} = {}) {
  const buckets = new Map();

  function prune(now = nowFn()) {
    const cutoff = now - windowMs;
    for (const [key, entry] of buckets.entries()) {
      while (entry.length > 0 && entry[0] <= cutoff) {
        entry.shift();
      }
      if (entry.length === 0) buckets.delete(key);
    }
  }

  function consume(serverId, playerId, namespace, cost = 1) {
    const now = nowFn();
    const cutoff = now - windowMs;
    const key = `${serverId}\0${playerId}\0${namespace}`;
    let timestamps = buckets.get(key);
    if (timestamps) {
      while (timestamps.length > 0 && timestamps[0] <= cutoff) {
        timestamps.shift();
      }
      // Refresh insertion order for FIFO/LRU eviction.
      buckets.delete(key);
      buckets.set(key, timestamps);
    } else {
      if (buckets.size >= maxBuckets) {
        prune(now);
        if (buckets.size >= maxBuckets) {
          const oldestKey = buckets.keys().next().value;
          if (oldestKey !== undefined) buckets.delete(oldestKey);
        }
      }
      timestamps = [];
      buckets.set(key, timestamps);
    }

    const reqCost = Number.isInteger(cost) && cost > 0 ? cost : 1;
    if (timestamps.length + reqCost > maxRequests) {
      const oldest = timestamps[0] ?? now;
      const retryAfterMs = Math.max(1000, oldest + windowMs - now);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000)
      };
    }
    for (let i = 0; i < reqCost; i += 1) {
      timestamps.push(now);
    }
    return {
      allowed: true,
      remaining: Math.max(0, maxRequests - timestamps.length),
      retryAfterSeconds: 0
    };
  }

  function size() {
    return buckets.size;
  }

  return { consume, prune, size };
}

function isCustomPcdFeatureActive(experimentalFeatures, policy) {
  return Boolean(experimentalFeatures && experimentalFeatures.customPcdEntries === true)
    && Boolean(policy && policy.enabled === true);
}

module.exports = {
  NAMESPACE_REGEX,
  ENTRY_KEY_REGEX,
  OPERATION_ID_REGEX,
  RESERVED_NAMESPACES,
  RESERVED_JS_KEYS,
  PROTOTYPE_POLLUTION_KEYS,
  FORBIDDEN_PII_KEYS,
  MAX_PAYLOAD_DEPTH,
  MAX_BATCH_OPS,
  MAX_BATCH_BODY_BYTES,
  MAX_SINGLE_BODY_BYTES,
  MAX_POLICY_LIST_LEN,
  DEFAULT_CUSTOM_PCD_POLICY,
  POLICY_LIMITS,
  validateNamespace,
  validateEntryKey,
  validateOperationId,
  validateDeliveryMode,
  validateSchemaVersion,
  validateSyncOrigin,
  validateExpectedRevision,
  scanCustomPayload,
  canonicalJsonStringify,
  validateAndCanonicalizePayload,
  normalizeCustomPcdPolicy,
  validateCustomPcdPolicyPatch,
  isNamespaceAllowed,
  createCustomPcdRateLimiter,
  isCustomPcdFeatureActive
};
