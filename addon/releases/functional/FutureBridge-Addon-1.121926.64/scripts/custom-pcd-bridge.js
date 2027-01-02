// Pure dependency-injected ScriptEvent bridge for FutureBridge Custom PCD Chest Entries (FB122426-1131 / Issue #7).
// Zero top-level @minecraft/server imports so unit tests run directly in Node.js without Docker or BDS.

export const PROTOCOL_VERSION = 1;
export const MAX_REGISTERED_NAMESPACES = 32;
export const CHUNK_MAX_CHARS = 1400;
export const MAX_CHUNKS = 16;
export const MAX_REASSEMBLED_CHARS = 22400;
export const MAX_GLOBAL_TX_BUFFERS = 32;
export const MAX_PER_NS_PLAYER_TX_BUFFERS = 4;
export const TX_BUFFER_TTL_MS = 3000;
export const SWEEP_INTERVAL_TICKS = 20;
export const SYNC_TOKEN_MAX_TTL_MS = 5000;
export const ISYNC_ACK_TIMEOUT_MS = 3000;
export const FSYNC_WINDOW_MS = 2500;
export const LEAVE_FLUSH_WINDOW_MS = 1000;
export const CLAIM_LEASE_MS = 15000;
export const MAX_BATCH_OPS = 32;
export const MAX_BATCH_BYTES = 262144;
export const MAX_PAYLOAD_DEPTH = 8;
export const ALLOW_OUT_OF_BAND_WRITES = false;

export const NAMESPACE_RE = /^[a-z][a-z0-9_-]{1,63}$/;
export const ENTRY_KEY_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/;
export const TX_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
export const HEX_SEED_RE = /^[0-9a-f]{64}$/i;

export const RESERVED_NAMESPACES = new Set([
  "futurebridge",
  "fb",
  "minecraft",
  "mojang",
  "system",
  "admin",
  "internal",
  "core",
  "ppi",
  "pcd",
  "spi",
  "sten",
  "pen",
  "default",
  "global",
  "constructor",
  "prototype",
  "__proto__",
  "tostring",
  "valueof"
]);

export const RESERVED_JS_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "tostring",
  "valueof"
]);

export const FORBIDDEN_PII_KEYS = new Set([
  "xuid",
  "playerxuid",
  "minecraftxuid",
  "xboxuid",
  "playername",
  "displayname",
  "username",
  "gamertag",
  "nametag",
  "minecraftname",
  "mcusername",
  "rawusername"
]);

const ALLOWED_EVENTS = new Set(["onISyncProcess", "onFSyncProcess"]);
const WARN_THROTTLE_MS = 10000;

// Pure-JS RFC 6234 SHA-256 (zero external dependencies; runs identically in BDS QuickJS and Node.js).
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

function utf8Bytes(str) {
  const out = [];
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i);
    if (code < 0x80) {
      out.push(code);
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + (((code - 0xd800) << 10) | (next - 0xdc00));
        i++;
        out.push(
          0xf0 | (code >> 18),
          0x80 | ((code >> 12) & 0x3f),
          0x80 | ((code >> 6) & 0x3f),
          0x80 | (code & 0x3f)
        );
      } else {
        out.push(0xef, 0xbf, 0xbd);
      }
    } else if (code >= 0xd800 && code <= 0xdfff) {
      out.push(0xef, 0xbf, 0xbd);
    } else {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return out;
}

export function sha256Hex(input) {
  const bytes = utf8Bytes(String(input ?? ""));
  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while ((bytes.length % 64) !== 56) bytes.push(0);
  const hi = Math.floor(bitLen / 0x100000000);
  const lo = bitLen >>> 0;
  bytes.push(
    (hi >>> 24) & 0xff, (hi >>> 16) & 0xff, (hi >>> 8) & 0xff, hi & 0xff,
    (lo >>> 24) & 0xff, (lo >>> 16) & 0xff, (lo >>> 8) & 0xff, lo & 0xff
  );

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  const rotr = (n, x) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < bytes.length; offset += 64) {
    for (let i = 0; i < 16; i++) {
      const j = offset + i * 4;
      w[i] = ((bytes[j] << 24) | (bytes[j + 1] << 16) | (bytes[j + 2] << 8) | bytes[j + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const s0 = (rotr(7, w[i - 15]) ^ rotr(18, w[i - 15]) ^ (w[i - 15] >>> 3)) >>> 0;
      const s1 = (rotr(17, w[i - 2]) ^ rotr(19, w[i - 2]) ^ (w[i - 2] >>> 10)) >>> 0;
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = (rotr(6, e) ^ rotr(11, e) ^ rotr(25, e)) >>> 0;
      const ch = ((e & f) ^ ((~e) & g)) >>> 0;
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = (rotr(2, a) ^ rotr(13, a) ^ rotr(22, a)) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const temp2 = (S0 + maj) >>> 0;

      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7].map(v => v.toString(16).padStart(8, "0")).join("");
}

export function safeTokenEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length === 0 || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function normalizeNamespace(raw) {
  if (typeof raw !== "string") return null;
  const ns = raw.trim().toLowerCase();
  if (!NAMESPACE_RE.test(ns)) return null;
  if (RESERVED_NAMESPACES.has(ns)) return null;
  return ns;
}

export function normalizeEntryKey(raw) {
  if (typeof raw !== "string") return null;
  const key = raw.trim().toLowerCase();
  if (!ENTRY_KEY_RE.test(key)) return null;
  if (key.includes("..")) return null;
  if (RESERVED_JS_KEYS.has(key)) return null;
  return key;
}

function normalizeKeyForPiiCheck(key) {
  return String(key).toLowerCase().replace(/[_-]/g, "");
}

export function validatePayloadSafety(value, depth = 0) {
  if (depth > MAX_PAYLOAD_DEPTH) {
    return { ok: false, reason: "payload_depth_exceeded" };
  }
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return { ok: true };
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? { ok: true } : { ok: false, reason: "non_finite_number" };
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const res = validatePayloadSafety(value[i], depth + 1);
      if (!res.ok) return res;
    }
    return { ok: true };
  }
  if (typeof value === "object") {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      return { ok: false, reason: "invalid_prototype" };
    }
    const keys = Object.getOwnPropertyNames(value);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const lower = k.toLowerCase();
      if (lower === "__proto__" || lower === "constructor" || lower === "prototype") {
        return { ok: false, reason: "prototype_pollution_key" };
      }
      if (FORBIDDEN_PII_KEYS.has(normalizeKeyForPiiCheck(k))) {
        return { ok: false, reason: "forbidden_identity_key" };
      }
      const res = validatePayloadSafety(value[k], depth + 1);
      if (!res.ok) return res;
    }
    return { ok: true };
  }
  return { ok: false, reason: "unsupported_value_type" };
}

function utf8ByteLength(str) {
  return utf8Bytes(str).length;
}

function parseJsonSafe(raw) {
  if (typeof raw !== "string" || raw.length === 0) return { ok: false, value: null };
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false, value: null };
  }
}

export function createCustomPcdBridge({
  system,
  world,
  ScriptEventSource,
  apiRequest,
  HttpRequestMethod,
  isEnrolled = () => false,
  currentServerId = () => "unconfigured",
  logPlayerRef = (player, session) => (session?.playerId ? `playerId=${session.playerId}` : `runtime=${player?.id ?? "unknown"}`),
  isFeatureEnabled = () => false,
  isPlayerValid = (p) => { try { return !!p && p.isValid !== false; } catch { return false; } },
  visitorModeApplies = () => false,
  invalidateConsent = () => {},
  nowFn = () => Date.now(),
  cryptoObj = globalThis.crypto
}) {
  const registry = new Map();
  const isyncNamespaces = new Set();
  const fsyncNamespaces = new Set();
  const txBuffers = new Map();
  const activeSyncTokens = new Map();
  const ackWaiters = new Map();
  const fsyncCollectors = new Map();
  const lastWarnAt = new Map();

  let entropyPool = null;
  let entropySeededFromApi = false;
  let drbgCounter = 0;
  let tier3Warned = false;
  let disposed = false;
  let txSeq = 0;

  function warnThrottled(bucket, msg) {
    const now = nowFn();
    const prev = lastWarnAt.get(bucket) || 0;
    if (now - prev < WARN_THROTTLE_MS) return;
    lastWarnAt.set(bucket, now);
    console.warn(`[FutureBridge CustomPCD] ${msg}`);
  }

  function getCurrentTick() {
    try { return Number.isFinite(system?.currentTick) ? system.currentTick : 0; } catch { return 0; }
  }

  function reseedEntropy(seedHex) {
    if (typeof seedHex !== "string" || !HEX_SEED_RE.test(seedHex)) return false;
    const prev = entropyPool || "";
    entropyPool = sha256Hex(`fb_pcd_seed_v1|${prev}|${seedHex.toLowerCase()}|${++drbgCounter}|${nowFn()}|${getCurrentTick()}`);
    entropySeededFromApi = true;
    return true;
  }

  function ensureEntropyPool() {
    if (entropyPool) return;
    let playerCount = 0;
    try { playerCount = world?.getAllPlayers?.().length || 0; } catch {}
    const r = [];
    for (let i = 0; i < 8; i++) r.push(Math.random());
    entropyPool = sha256Hex(`fb_pcd_preseed_v1|${r.join(",")}|${nowFn()}|${getCurrentTick()}|${playerCount}`);
    if (!tier3Warned) {
      tier3Warned = true;
      console.warn("[FutureBridge CustomPCD] Running without API entropySeed; upgrade API for Tier-2 CSPRNG seeding");
    }
  }

  function generateRawSyncToken(playerId, pcdId, phase) {
    // Tier 1: Native Web Crypto CSPRNG (when available in runtime).
    if (cryptoObj && typeof cryptoObj.getRandomValues === "function") {
      const buf = new Uint8Array(16);
      cryptoObj.getRandomValues(buf);
      let hex = "";
      for (let i = 0; i < buf.length; i++) {
        hex += buf[i].toString(16).padStart(2, "0");
      }
      return hex;
    }
    // Tier 2 / Tier 3: Ratcheted SHA-256 Counter-DRBG (never touches serverToken).
    ensureEntropyPool();
    const tick = getCurrentTick();
    const ts = nowFn();
    const material = `fb_pcd_tok_v1|${entropyPool}|${++drbgCounter}|${ts}|${tick}|${playerId}|${pcdId || ""}|${phase}|${Math.random()}|${Math.random()}`;
    const digest = sha256Hex(material);
    entropyPool = sha256Hex(`fb_pcd_ratchet_v1|${entropyPool}|${drbgCounter}|${ts}|${Math.random()}`);
    return digest.slice(0, 32);
  }

  function mintSyncToken({ playerId, playerEntityId, pcdId = null, phase, mode, ttlMs = SYNC_TOKEN_MAX_TTL_MS }) {
    const clampedTtl = Math.max(100, Math.min(SYNC_TOKEN_MAX_TTL_MS, Math.floor(ttlMs)));
    const now = nowFn();
    const token = generateRawSyncToken(playerId, pcdId, phase);
    const rec = {
      token,
      playerId,
      playerEntityId,
      pcdId: pcdId || null,
      phase,
      mode,
      createdAtMs: now,
      expiresAtMs: now + clampedTtl
    };
    activeSyncTokens.set(token, rec);
    return rec;
  }

  function validateSyncToken(providedToken, expectedPhase, expectedPlayerId = null) {
    if (typeof providedToken !== "string" || providedToken.length !== 32) return null;
    const rec = activeSyncTokens.get(providedToken);
    if (!rec) return null;
    if (!safeTokenEqual(providedToken, rec.token)) return null;
    if (nowFn() > rec.expiresAtMs) {
      activeSyncTokens.delete(providedToken);
      return null;
    }
    if (expectedPhase && rec.phase !== expectedPhase) return null;
    if (expectedPlayerId !== null && rec.playerId !== expectedPlayerId) return null;
    return rec;
  }

  function nextTxId(prefix = "fb") {
    txSeq = (txSeq + 1) >>> 0;
    return `${prefix}_${nowFn().toString(36)}_${txSeq.toString(36)}`;
  }

  function sendRawEvent(eventId, message) {
    try {
      system.sendScriptEvent(eventId, message);
      return true;
    } catch {
      return false;
    }
  }

  function emitJson(eventId, payloadObj) {
    const serialized = JSON.stringify(payloadObj);
    if (serialized.length <= CHUNK_MAX_CHARS) {
      return sendRawEvent(eventId, serialized);
    }
    return false;
  }

  function emitEntryChunked(eventId, baseEnvelope) {
    const serialized = JSON.stringify(baseEnvelope);
    if (serialized.length <= CHUNK_MAX_CHARS) {
      return sendRawEvent(eventId, serialized);
    }
    const total = Math.ceil(serialized.length / CHUNK_MAX_CHARS);
    if (total > MAX_CHUNKS) {
      warnThrottled(`outbound_too_large:${baseEnvelope.namespace}`, `Dropped oversized outbound entry ns=${baseEnvelope.namespace} chars=${serialized.length}`);
      return false;
    }
    const txId = nextTxId("out");
    for (let chunk = 0; chunk < total; chunk++) {
      const slice = serialized.slice(chunk * CHUNK_MAX_CHARS, (chunk + 1) * CHUNK_MAX_CHARS);
      const frame = JSON.stringify({
        v: PROTOCOL_VERSION,
        syncToken: baseEnvelope.syncToken,
        namespace: baseEnvelope.namespace,
        txId,
        chunk,
        total,
        data: slice
      });
      if (!sendRawEvent(eventId, frame)) return false;
    }
    return true;
  }

  function countTxBuffersFor(namespace, playerId) {
    let count = 0;
    for (const buf of txBuffers.values()) {
      if (buf.namespace === namespace && buf.playerId === playerId) count++;
    }
    return count;
  }

  function purgeTxBuffersForPlayer(playerId) {
    if (!playerId) return;
    for (const [key, buf] of txBuffers.entries()) {
      if (buf.playerId === playerId) txBuffers.delete(key);
    }
  }

  function sweepExpired() {
    const now = nowFn();
    for (const [key, buf] of txBuffers.entries()) {
      if (now > buf.expiresAtMs) txBuffers.delete(key);
    }
    for (const [token, rec] of activeSyncTokens.entries()) {
      if (now > rec.expiresAtMs) activeSyncTokens.delete(token);
    }
  }

  function clearTimeoutSafe(id) {
    if (id === null || id === undefined) return;
    try { system.clearRun(id); } catch {}
  }

  function scheduleTimeoutMs(fn, ms) {
    const ticks = Math.max(1, Math.ceil(ms / 50));
    return system.runTimeout(fn, ticks);
  }

  function handleRegister(rawMessage) {
    if (typeof rawMessage !== "string" || rawMessage.length > CHUNK_MAX_CHARS) return;
    const parsed = parseJsonSafe(rawMessage);
    if (!parsed.ok || !parsed.value || typeof parsed.value !== "object") return;
    const msg = parsed.value;
    if (msg.v !== PROTOCOL_VERSION || msg.protocolVersion !== PROTOCOL_VERSION) return;
    const ns = normalizeNamespace(msg.namespace);
    if (!ns) {
      warnThrottled("reg_invalid_ns", "Rejected fb_pcd:register with invalid or reserved namespace");
      return;
    }
    if (!Array.isArray(msg.events) || msg.events.length === 0) return;
    const eventSet = new Set();
    for (const ev of msg.events) {
      if (typeof ev !== "string" || !ALLOWED_EVENTS.has(ev)) return;
      eventSet.add(ev);
    }
    if (!registry.has(ns) && registry.size >= MAX_REGISTERED_NAMESPACES) {
      warnThrottled("reg_cap", `Rejected fb_pcd:register; namespace cap (${MAX_REGISTERED_NAMESPACES}) reached`);
      return;
    }
    registry.set(ns, { namespace: ns, events: eventSet, registeredAtMs: nowFn() });
    if (eventSet.has("onISyncProcess")) isyncNamespaces.add(ns);
    else isyncNamespaces.delete(ns);
    if (eventSet.has("onFSyncProcess")) fsyncNamespaces.add(ns);
    else fsyncNamespaces.delete(ns);
  }

  function handleCustomAck(rawMessage) {
    if (!isFeatureEnabled()) return;
    if (typeof rawMessage !== "string" || rawMessage.length > CHUNK_MAX_CHARS) return;
    const parsed = parseJsonSafe(rawMessage);
    if (!parsed.ok || !parsed.value || typeof parsed.value !== "object") return;
    const msg = parsed.value;
    if (msg.v !== PROTOCOL_VERSION) return;
    const tokenRec = validateSyncToken(msg.syncToken, "isync");
    if (!tokenRec) return;
    const ns = normalizeNamespace(msg.namespace);
    if (!ns || !registry.has(ns)) return;
    if (typeof msg.entryId !== "string" || !msg.entryId) return;
    const waiterKey = `${msg.syncToken}:${msg.entryId}`;
    const waiter = ackWaiters.get(waiterKey);
    if (!waiter || waiter.namespace !== ns) return;
    ackWaiters.delete(waiterKey);
    waiter.resolve(msg.ok === true);
  }

  function queueFsyncOp(tokenRec, ns, op) {
    const collector = fsyncCollectors.get(tokenRec.token);
    if (!collector || collector.closed) return;
    if (!fsyncNamespaces.has(ns)) return;
    const opKey = `${ns}:${op.key}`;
    const opBytes = utf8ByteLength(JSON.stringify(op));
    if (opBytes > MAX_BATCH_BYTES) {
      warnThrottled(`op_bytes:${ns}`, `Rejected oversized F-Sync op ns=${ns}`);
      return;
    }
    if (collector.opsByKey.has(opKey)) {
      const prev = collector.opsByKey.get(opKey);
      collector.totalBytes -= prev.bytes;
      collector.opsByKey.set(opKey, { op, bytes: opBytes });
      collector.totalBytes += opBytes;
    } else {
      if (collector.opsByKey.size >= MAX_BATCH_OPS) {
        warnThrottled(`op_cap:${ns}`, `Rejected F-Sync op; batch cap (${MAX_BATCH_OPS}) reached`);
        return;
      }
      if (collector.totalBytes + opBytes > MAX_BATCH_BYTES) {
        warnThrottled(`batch_bytes:${ns}`, `Rejected F-Sync op; batch byte cap (${MAX_BATCH_BYTES}) reached`);
        return;
      }
      collector.opsByKey.set(opKey, { op, bytes: opBytes });
      collector.totalBytes += opBytes;
    }
  }

  function processDecodedCustomSet(tokenRec, msg) {
    if (!msg || typeof msg !== "object" || msg.v !== PROTOCOL_VERSION) return;
    const ns = normalizeNamespace(msg.namespace);
    if (!ns || !registry.has(ns)) return;
    const key = normalizeEntryKey(msg.key);
    if (!key) return;
    const deliveryMode = msg.deliveryMode === "consume_once" ? "consume_once" : "persistent";
    const schemaVersion = Number.isInteger(msg.schemaVersion) && msg.schemaVersion >= 1 ? msg.schemaVersion : 1;
    const safety = validatePayloadSafety(msg.payload, 0);
    if (!safety.ok) {
      warnThrottled(`pii_reject:${ns}`, `Rejected fb_pcd:custom_set ns=${ns} reason=${safety.reason}`);
      return;
    }
    const op = {
      type: "set",
      namespace: ns,
      key,
      schemaVersion,
      deliveryMode,
      payload: msg.payload
    };
    if (Number.isInteger(msg.expectedRevision) && msg.expectedRevision >= 0) {
      op.expectedRevision = msg.expectedRevision;
    }
    queueFsyncOp(tokenRec, ns, op);
  }

  function handleCustomSet(rawMessage) {
    if (!isFeatureEnabled()) return;
    // Out-of-band writes are disabled in v1 (ALLOW_OUT_OF_BAND_WRITES = false);
    // every write path below strictly requires an active fsync syncToken.
    const parsed = parseJsonSafe(rawMessage);
    if (!parsed.ok || !parsed.value || typeof parsed.value !== "object") return;
    const frame = parsed.value;
    if (frame.v !== PROTOCOL_VERSION) return;

    const isChunked =
      Object.prototype.hasOwnProperty.call(frame, "txId") ||
      Object.prototype.hasOwnProperty.call(frame, "chunk") ||
      Object.prototype.hasOwnProperty.call(frame, "total") ||
      Object.prototype.hasOwnProperty.call(frame, "data");

    if (!isChunked) {
      if (typeof rawMessage !== "string" || rawMessage.length > CHUNK_MAX_CHARS) return;
      const tokenRec = validateSyncToken(frame.syncToken, "fsync");
      if (!tokenRec) return;
      const ns = normalizeNamespace(frame.namespace);
      if (!ns || !registry.has(ns)) return;
      processDecodedCustomSet(tokenRec, frame);
      return;
    }

    // Strict chunk-0 pre-allocation validation order (Anti-DoS).
    if (typeof frame.txId !== "string" || !TX_ID_RE.test(frame.txId)) return;
    if (!Number.isInteger(frame.chunk) || !Number.isInteger(frame.total)) return;
    if (frame.total < 1 || frame.total > MAX_CHUNKS) return;
    if (frame.chunk < 0 || frame.chunk >= frame.total) return;
    if (typeof frame.data !== "string" || frame.data.length > CHUNK_MAX_CHARS) return;

    const ns = normalizeNamespace(frame.namespace);
    if (!ns || !registry.has(ns)) return;
    const tokenRec = validateSyncToken(frame.syncToken, "fsync");
    if (!tokenRec) return;

    const txKey = `fb_pcd:custom_set:${tokenRec.playerId}:${ns}:${frame.txId}`;
    let existing = txBuffers.get(txKey);
    const now = nowFn();

    if (!existing) {
      if (frame.chunk !== 0) return; // Drop orphan mid-stream chunks before allocating.
      if (txBuffers.size >= MAX_GLOBAL_TX_BUFFERS) {
        warnThrottled("tx_global_cap", `Dropped chunked tx; global cap (${MAX_GLOBAL_TX_BUFFERS}) reached`);
        return;
      }
      if (countTxBuffersFor(ns, tokenRec.playerId) >= MAX_PER_NS_PLAYER_TX_BUFFERS) {
        warnThrottled(`tx_ns_cap:${ns}`, `Dropped chunked tx; per-(ns,player) cap (${MAX_PER_NS_PLAYER_TX_BUFFERS}) reached`);
        return;
      }
      existing = {
        eventId: "fb_pcd:custom_set",
        playerId: tokenRec.playerId,
        namespace: ns,
        syncToken: frame.syncToken,
        total: frame.total,
        chunks: new Array(frame.total),
        received: 0,
        totalChars: 0,
        expiresAtMs: now + TX_BUFFER_TTL_MS
      };
      txBuffers.set(txKey, existing);
    } else {
      if (
        existing.total !== frame.total ||
        !safeTokenEqual(existing.syncToken, frame.syncToken) ||
        now > existing.expiresAtMs ||
        existing.chunks[frame.chunk] !== undefined
      ) {
        txBuffers.delete(txKey);
        return;
      }
    }

    existing.chunks[frame.chunk] = frame.data;
    existing.received += 1;
    existing.totalChars += frame.data.length;

    if (existing.totalChars > MAX_REASSEMBLED_CHARS) {
      txBuffers.delete(txKey);
      return;
    }

    if (existing.received === existing.total) {
      txBuffers.delete(txKey);
      const joined = existing.chunks.join("");
      const inner = parseJsonSafe(joined);
      if (!inner.ok || !inner.value || typeof inner.value !== "object") return;
      // Ensure inner namespace & token match the validated outer frame.
      if (inner.value.namespace !== undefined && normalizeNamespace(inner.value.namespace) !== ns) return;
      processDecodedCustomSet(tokenRec, {
        ...inner.value,
        v: inner.value.v ?? PROTOCOL_VERSION,
        namespace: ns,
        syncToken: tokenRec.token
      });
    }
  }

  function handleCustomDelete(rawMessage) {
    if (!isFeatureEnabled()) return;
    if (typeof rawMessage !== "string" || rawMessage.length > CHUNK_MAX_CHARS) return;
    const parsed = parseJsonSafe(rawMessage);
    if (!parsed.ok || !parsed.value || typeof parsed.value !== "object") return;
    const msg = parsed.value;
    if (msg.v !== PROTOCOL_VERSION) return;
    const tokenRec = validateSyncToken(msg.syncToken, "fsync");
    if (!tokenRec) return;
    const ns = normalizeNamespace(msg.namespace);
    if (!ns || !registry.has(ns)) return;
    const key = normalizeEntryKey(msg.key);
    if (!key) return;
    queueFsyncOp(tokenRec, ns, {
      type: "delete",
      namespace: ns,
      key
    });
  }

  function handleFsyncDone(rawMessage) {
    if (!isFeatureEnabled()) return;
    if (typeof rawMessage !== "string" || rawMessage.length > CHUNK_MAX_CHARS) return;
    const parsed = parseJsonSafe(rawMessage);
    if (!parsed.ok || !parsed.value || typeof parsed.value !== "object") return;
    const msg = parsed.value;
    if (msg.v !== PROTOCOL_VERSION) return;
    const tokenRec = validateSyncToken(msg.syncToken, "fsync");
    if (!tokenRec) return;
    const ns = normalizeNamespace(msg.namespace);
    if (!ns) return;
    const collector = fsyncCollectors.get(tokenRec.token);
    if (!collector || collector.closed) return;
    collector.pendingNamespaces.delete(ns);
    if (collector.pendingNamespaces.size === 0) {
      collector.resolveNow();
    }
  }

  function handleInboundScriptEvent(event) {
    // Line-1 mandatory source enforcement (fail closed).
    if (!event || event.sourceType !== ScriptEventSource.Server) return;
    if (disposed) return;
    switch (event.id) {
      case "fb_pcd:register":
        handleRegister(event.message);
        break;
      case "fb_pcd:custom_ack":
        handleCustomAck(event.message);
        break;
      case "fb_pcd:custom_set":
        handleCustomSet(event.message);
        break;
      case "fb_pcd:custom_delete":
        handleCustomDelete(event.message);
        break;
      case "fb_pcd:fsync_done":
        handleFsyncDone(event.message);
        break;
      default:
        break;
    }
  }

  function parseJsonResponse(resp) {
    if (!resp || typeof resp.body !== "string") return {};
    try { return JSON.parse(resp.body); } catch { return {}; }
  }

  async function runCustomISync(player, session, { isAutoIsync = false, pcdId = null } = {}) {
    if (!isFeatureEnabled()) return { skipped: true, reason: "feature_disabled" };
    if (isyncNamespaces.size === 0) return { skipped: true, reason: "no_addons" };
    if (!isEnrolled()) return { skipped: true, reason: "not_enrolled" };
    if (!isPlayerValid(player)) return { skipped: true, reason: "player_invalid" };
    if (!session?.consented || !session?.playerId || session?.frozen) return { skipped: true, reason: "ineligible_session" };
    if (visitorModeApplies(player)) return { skipped: true, reason: "visitor_mode" };

    let tokenRec = null;
    const localTimers = [];
    const localWaiterKeys = [];
    try {
      const resp = await apiRequest(`/v1/chests/${encodeURIComponent(session.playerId)}/custom`, HttpRequestMethod.Get);
      if (resp?.status === 403) return { skipped: true, reason: "custom_pcd_disabled" };
      if (resp?.status === 428) {
        invalidateConsent(player);
        return { skipped: true, reason: "consent_required" };
      }
      if (!resp || resp.status < 200 || resp.status >= 300) {
        warnThrottled("isync_get_err", `GET custom entries HTTP ${resp?.status} ${logPlayerRef(player, session)}`);
        return { skipped: false, deliveredCount: 0, failedCount: 0, error: "http_error" };
      }
      const body = parseJsonResponse(resp);
      const allEntries = Array.isArray(body.entries) ? body.entries : [];
      const entries = allEntries.filter(e => e && isyncNamespaces.has(normalizeNamespace(e.namespace)));
      const effectivePcdId = pcdId || body.ownPcdId || session.ownPcdId || body.pcdId || null;

      tokenRec = mintSyncToken({
        playerId: session.playerId,
        playerEntityId: player.id,
        pcdId: effectivePcdId,
        phase: "isync",
        mode: "isync",
        ttlMs: SYNC_TOKEN_MAX_TTL_MS
      });

      const syncOrigin = isAutoIsync ? "isync" : "manual";
      emitJson("fb_pcd:onISyncProcess", {
        v: PROTOCOL_VERSION,
        stage: "begin",
        syncToken: tokenRec.token,
        playerId: session.playerId,
        playerEntityId: player.id,
        pcdId: effectivePcdId,
        syncOrigin,
        namespaces: Array.from(isyncNamespaces)
      });

      let deliveredCount = 0;
      let failedCount = 0;

      for (const entry of entries) {
        const ns = normalizeNamespace(entry.namespace);
        const key = normalizeEntryKey(entry.key ?? entry.entryKey);
        if (!ns || !key) continue;

        if (entry.deliveryMode === "consume_once") {
          const entryId = entry.entryId;
          if (typeof entryId !== "string" || !entryId) continue;
          let claimResp;
          try {
            claimResp = await apiRequest(
              `/v1/chests/${encodeURIComponent(session.playerId)}/custom/${encodeURIComponent(entryId)}/claim`,
              HttpRequestMethod.Post,
              { claimant: currentServerId(), leaseMs: CLAIM_LEASE_MS }
            );
          } catch {
            failedCount++;
            continue;
          }
          if (!claimResp || claimResp.status === 409) continue;
          if (claimResp.status < 200 || claimResp.status >= 300) {
            failedCount++;
            continue;
          }
          const claimBody = parseJsonResponse(claimResp);
          const claimToken = claimBody.claimToken;
          if (typeof claimToken !== "string" || !claimToken) {
            failedCount++;
            continue;
          }

          const waiterKey = `${tokenRec.token}:${entryId}`;
          localWaiterKeys.push(waiterKey);
          const ackPromise = new Promise((resolve) => {
            let settled = false;
            const timerId = scheduleTimeoutMs(() => {
              if (settled) return;
              settled = true;
              ackWaiters.delete(waiterKey);
              resolve(false);
            }, ISYNC_ACK_TIMEOUT_MS);
            localTimers.push(timerId);
            ackWaiters.set(waiterKey, {
              namespace: ns,
              resolve: (ok) => {
                if (settled) return;
                settled = true;
                clearTimeoutSafe(timerId);
                resolve(ok === true);
              }
            });
          });

          emitEntryChunked("fb_pcd:onISyncProcess", {
            v: PROTOCOL_VERSION,
            stage: "entry",
            syncToken: tokenRec.token,
            playerId: session.playerId,
            playerEntityId: player.id,
            pcdId: effectivePcdId,
            namespace: ns,
            key,
            entryId,
            schemaVersion: entry.schemaVersion || 1,
            revision: entry.revision ?? 0,
            deliveryMode: "consume_once",
            payload: entry.payload
          });

          const ackOk = await ackPromise;
          if (ackOk) {
            try {
              const comp = await apiRequest(
                `/v1/chests/${encodeURIComponent(session.playerId)}/custom/${encodeURIComponent(entryId)}/complete`,
                HttpRequestMethod.Post,
                { claimToken }
              );
              if (comp && comp.status >= 200 && comp.status < 300) deliveredCount++;
              else failedCount++;
            } catch {
              failedCount++;
            }
          } else {
            try {
              await apiRequest(
                `/v1/chests/${encodeURIComponent(session.playerId)}/custom/${encodeURIComponent(entryId)}/release`,
                HttpRequestMethod.Post,
                { claimToken }
              );
            } catch {}
            failedCount++;
            warnThrottled("isync_ack_timeout", `Released consume_once entry ns=${ns} ${logPlayerRef(player, session)}`);
          }
        } else {
          const sent = emitEntryChunked("fb_pcd:onISyncProcess", {
            v: PROTOCOL_VERSION,
            stage: "entry",
            syncToken: tokenRec.token,
            playerId: session.playerId,
            playerEntityId: player.id,
            pcdId: effectivePcdId,
            namespace: ns,
            key,
            entryId: entry.entryId || null,
            schemaVersion: entry.schemaVersion || 1,
            revision: entry.revision ?? 0,
            deliveryMode: "persistent",
            payload: entry.payload
          });
          if (sent) deliveredCount++;
          else failedCount++;
        }
      }

      emitJson("fb_pcd:onISyncProcess", {
        v: PROTOCOL_VERSION,
        stage: "complete",
        syncToken: tokenRec.token,
        playerId: session.playerId,
        playerEntityId: player.id,
        deliveredCount,
        failedCount
      });

      return { skipped: false, deliveredCount, failedCount };
    } catch (err) {
      warnThrottled("isync_err", `onISyncProcess error ${logPlayerRef(player, session)}: ${err}`);
      return { skipped: false, deliveredCount: 0, failedCount: 0, error: "exception" };
    } finally {
      for (const id of localTimers) clearTimeoutSafe(id);
      for (const k of localWaiterKeys) ackWaiters.delete(k);
      if (tokenRec) activeSyncTokens.delete(tokenRec.token);
    }
  }

  function createFsyncCollector(tokenRec, deadlineMs) {
    let resolveFn = null;
    let timerId = null;
    let settled = false;
    const collector = {
      tokenRec,
      playerId: tokenRec.playerId,
      playerEntityId: tokenRec.playerEntityId,
      mode: tokenRec.mode,
      pendingNamespaces: new Set(fsyncNamespaces),
      opsByKey: new Map(),
      totalBytes: 0,
      closed: false,
      donePromise: null,
      resolveNow() {
        if (settled) return;
        settled = true;
        collector.closed = true;
        clearTimeoutSafe(timerId);
        if (resolveFn) resolveFn();
      },
      cancel() {
        collector.resolveNow();
      }
    };
    collector.donePromise = new Promise((resolve) => {
      resolveFn = resolve;
      if (collector.pendingNamespaces.size === 0) {
        collector.resolveNow();
        return;
      }
      timerId = scheduleTimeoutMs(() => {
        collector.resolveNow();
      }, deadlineMs);
    });
    fsyncCollectors.set(tokenRec.token, collector);
    return collector;
  }

  async function flushCollectorBatch(collector, operationId, syncOrigin) {
    const operations = Array.from(collector.opsByKey.values()).map(x => x.op);
    let appliedCount = 0;
    let rejectedCount = 0;
    if (operations.length === 0) {
      return { appliedCount: 0, rejectedCount: 0, skippedBatch: true };
    }
    const resp = await apiRequest(
      `/v1/chests/${encodeURIComponent(collector.playerId)}/custom/batch`,
      HttpRequestMethod.Post,
      {
        operationId: operationId || `fsync-${nowFn()}-${Math.random().toString(36).slice(2, 10)}`,
        syncOrigin,
        operations
      }
    );
    if (resp?.status === 403) {
      return { appliedCount: 0, rejectedCount: 0, disabled: true };
    }
    if (resp && resp.status >= 200 && resp.status < 300) {
      const body = parseJsonResponse(resp);
      appliedCount = Number.isInteger(body.appliedCount) ? body.appliedCount : operations.length;
      rejectedCount = Number.isInteger(body.rejectedCount) ? body.rejectedCount : 0;
      return { appliedCount, rejectedCount };
    }
    warnThrottled("fsync_batch_err", `POST custom/batch HTTP ${resp?.status}`);
    return { appliedCount: 0, rejectedCount: operations.length, error: "http_error" };
  }

  async function runCustomFSync(player, session, { syncOrigin = "manual", operationId = null, pcdId = null } = {}) {
    if (!isFeatureEnabled()) return { skipped: true, reason: "feature_disabled" };
    if (fsyncNamespaces.size === 0) return { skipped: true, reason: "no_addons" };
    if (!isEnrolled()) return { skipped: true, reason: "not_enrolled" };
    if (!isPlayerValid(player)) return { skipped: true, reason: "player_invalid" };
    if (!session?.consented || !session?.playerId || session?.frozen) return { skipped: true, reason: "ineligible_session" };
    if (visitorModeApplies(player)) return { skipped: true, reason: "visitor_mode" };

    let tokenRec = null;
    let collector = null;
    try {
      const effectivePcdId = pcdId || session.ownPcdId || null;
      tokenRec = mintSyncToken({
        playerId: session.playerId,
        playerEntityId: player.id,
        pcdId: effectivePcdId,
        phase: "fsync",
        mode: "async_window",
        ttlMs: SYNC_TOKEN_MAX_TTL_MS
      });
      collector = createFsyncCollector(tokenRec, FSYNC_WINDOW_MS);

      emitJson("fb_pcd:onFSyncProcess", {
        v: PROTOCOL_VERSION,
        stage: "collect",
        mode: "async_window",
        syncToken: tokenRec.token,
        playerId: session.playerId,
        playerEntityId: player.id,
        pcdId: effectivePcdId,
        syncOrigin,
        deadlineMs: FSYNC_WINDOW_MS
      });

      await collector.donePromise;
      const result = await flushCollectorBatch(collector, operationId, syncOrigin);

      emitJson("fb_pcd:onFSyncProcess", {
        v: PROTOCOL_VERSION,
        stage: "complete",
        syncToken: tokenRec.token,
        playerId: session.playerId,
        playerEntityId: player.id,
        appliedCount: result.appliedCount || 0,
        rejectedCount: result.rejectedCount || 0
      });

      return { skipped: false, ...result };
    } catch (err) {
      warnThrottled("fsync_err", `onFSyncProcess error ${logPlayerRef(player, session)}: ${err}`);
      return { skipped: false, appliedCount: 0, rejectedCount: 0, error: "exception" };
    } finally {
      if (collector) {
        collector.cancel();
        fsyncCollectors.delete(tokenRec.token);
      }
      if (tokenRec) {
        activeSyncTokens.delete(tokenRec.token);
        purgeTxBuffersForPlayer(tokenRec.playerId);
      }
    }
  }

  function startLeaveCustomFSync(player, session, { operationId, pcdId = null } = {}) {
    if (!isFeatureEnabled()) return { active: false, reason: "feature_disabled" };
    if (fsyncNamespaces.size === 0) return { active: false, reason: "no_addons" };
    if (!isEnrolled() || !session?.consented || !session?.playerId || session?.frozen) {
      return { active: false, reason: "ineligible_session" };
    }
    if (visitorModeApplies(player)) return { active: false, reason: "visitor_mode" };

    const effectivePcdId = pcdId || session.ownPcdId || null;
    // Synchronously mint >=128-bit token while player entity is valid.
    const tokenRec = mintSyncToken({
      playerId: session.playerId,
      playerEntityId: player.id,
      pcdId: effectivePcdId,
      phase: "fsync",
      mode: "sync_tick",
      ttlMs: 2500
    });
    const collector = createFsyncCollector(tokenRec, LEAVE_FLUSH_WINDOW_MS);
    const leaveCollectMsg = JSON.stringify({
      v: PROTOCOL_VERSION,
      stage: "leave_collect",
      mode: "sync_tick",
      syncToken: tokenRec.token,
      playerId: session.playerId,
      playerEntityId: player.id,
      pcdId: effectivePcdId,
      syncOrigin: "fsync",
      deadlineMs: LEAVE_FLUSH_WINDOW_MS
    });

    // Attempt direct send; if BDS throws a read-only privilege error in beforeEvents, fall back to system.run.
    if (!sendRawEvent("fb_pcd:onFSyncProcess", leaveCollectMsg)) {
      try {
        system.run(() => {
          sendRawEvent("fb_pcd:onFSyncProcess", leaveCollectMsg);
        });
      } catch {}
    }

    return {
      active: true,
      syncToken: tokenRec.token,
      async waitAndFlush() {
        try {
          await collector.donePromise;
          const result = await flushCollectorBatch(collector, operationId, "fsync");
          emitJson("fb_pcd:onFSyncProcess", {
            v: PROTOCOL_VERSION,
            stage: "complete",
            syncToken: tokenRec.token,
            playerId: session.playerId,
            playerEntityId: player.id,
            appliedCount: result.appliedCount || 0,
            rejectedCount: result.rejectedCount || 0
          });
          return result;
        } catch (err) {
          warnThrottled("leave_fsync_err", `leave_collect flush error ${logPlayerRef(player, session)}: ${err}`);
          return { appliedCount: 0, rejectedCount: 0, error: "exception" };
        } finally {
          collector.cancel();
          fsyncCollectors.delete(tokenRec.token);
          activeSyncTokens.delete(tokenRec.token);
          purgeTxBuffersForPlayer(tokenRec.playerId);
        }
      }
    };
  }

  function handleAfterPlayerLeave(playerEntityId, playerId = null) {
    let hasActiveLeaveSync = false;
    for (const [token, rec] of activeSyncTokens.entries()) {
      const matches = rec.playerEntityId === playerEntityId || (playerId && rec.playerId === playerId);
      if (!matches) continue;
      if (rec.mode === "sync_tick") {
        hasActiveLeaveSync = true;
        continue;
      }
      activeSyncTokens.delete(token);
      const col = fsyncCollectors.get(token);
      if (col) {
        col.cancel();
        fsyncCollectors.delete(token);
      }
    }
    if (!hasActiveLeaveSync && playerId) {
      purgeTxBuffersForPlayer(playerId);
    }
  }

  const subscription = system.afterEvents.scriptEventReceive.subscribe(
    (event) => handleInboundScriptEvent(event),
    { namespaces: ["fb_pcd"] }
  );

  const sweepIntervalId = system.runInterval(() => {
    sweepExpired();
  }, SWEEP_INTERVAL_TICKS);

  const readyTimeoutId = system.runTimeout(() => {
    if (!disposed) {
      emitJson("fb_pcd:bridge_ready", { v: PROTOCOL_VERSION, protocolVersion: PROTOCOL_VERSION });
    }
  }, 1);

  function dispose() {
    if (disposed) return;
    disposed = true;
    try { system.afterEvents.scriptEventReceive.unsubscribe(subscription); } catch {}
    clearTimeoutSafe(sweepIntervalId);
    clearTimeoutSafe(readyTimeoutId);
    for (const col of fsyncCollectors.values()) col.cancel();
    fsyncCollectors.clear();
    ackWaiters.clear();
    txBuffers.clear();
    activeSyncTokens.clear();
  }

  function getStats() {
    return {
      registeredNamespaces: registry.size,
      isyncNamespaces: isyncNamespaces.size,
      fsyncNamespaces: fsyncNamespaces.size,
      activeSyncTokens: activeSyncTokens.size,
      txBuffers: txBuffers.size,
      entropyMode: cryptoObj && typeof cryptoObj.getRandomValues === "function"
        ? "tier1_webcrypto"
        : (entropySeededFromApi ? "tier2_api_drbg" : "tier3_preseed")
    };
  }

  return {
    register: handleRegister,
    reseedEntropy,
    runCustomISync,
    runCustomFSync,
    startLeaveCustomFSync,
    handleAfterPlayerLeave,
    purgeTxBuffersForPlayer,
    sweepExpired,
    dispose,
    getStats,
    // Exposed strictly for deterministic unit testing of internal guards:
    _validateSyncToken: validateSyncToken,
    _mintSyncToken: mintSyncToken
  };
}
