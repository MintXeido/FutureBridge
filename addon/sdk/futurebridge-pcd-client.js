// FutureBridge Custom PCD Chest Entry Client SDK (v1)
// Zero external dependencies (@minecraft/server only). Drop into your Behavior Pack's scripts/ directory.
//
// Usage:
//   import { createFutureBridgePcdClient } from "./futurebridge-pcd-client.js";
//   const fbPcd = createFutureBridgePcdClient({
//     namespace: "rpg_skills",
//     events: ["onISyncProcess", "onFSyncProcess"],
//     protocolVersion: 1
//   });
//   fbPcd.onISyncProcess(async (ctx) => { ... });
//   fbPcd.onFSyncProcess(async (ctx) => { ... });
//   fbPcd.register();

const PROTOCOL_VERSION = 1;
const CHUNK_MAX_CHARS = 1400;
const MAX_CHUNKS = 16;
const MAX_REASSEMBLED_CHARS = 22400;
const TX_BUFFER_TTL_MS = 3000;
const NAMESPACE_RE = /^[a-z][a-z0-9_-]{1,63}$/;
const ENTRY_KEY_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/;
const TX_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const ALLOWED_EVENTS = new Set(["onISyncProcess", "onFSyncProcess"]);
const RESERVED_NAMESPACES = new Set([
  "futurebridge", "fb", "minecraft", "mojang", "system", "admin",
  "internal", "core", "ppi", "pcd", "spi", "sten", "pen",
  "default", "global", "constructor", "prototype", "__proto__", "tostring", "valueof"
]);

function safeParseJson(raw) {
  if (typeof raw !== "string" || raw.length === 0) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

/**
 * Create a FutureBridge Custom PCD ScriptEvent client.
 * Pass optional `runtime: { system, ScriptEventSource }` for unit testing outside BDS.
 */
export function createFutureBridgePcdClient({
  namespace,
  events = ["onISyncProcess", "onFSyncProcess"],
  protocolVersion = PROTOCOL_VERSION,
  runtime = null,
  nowFn = () => Date.now()
} = {}) {
  const ns = typeof namespace === "string" ? namespace.trim().toLowerCase() : "";
  if (!NAMESPACE_RE.test(ns) || RESERVED_NAMESPACES.has(ns)) {
    throw new Error(`Invalid or reserved FutureBridge PCD namespace: ${String(namespace)}`);
  }
  if (!Array.isArray(events) || events.length === 0 || events.some(e => !ALLOWED_EVENTS.has(e))) {
    throw new Error("events must be a non-empty subset of ['onISyncProcess', 'onFSyncProcess']");
  }
  if (protocolVersion !== PROTOCOL_VERSION) {
    throw new Error(`Unsupported protocolVersion: ${String(protocolVersion)}`);
  }

  let isyncHandler = null;
  let fsyncHandler = null;
  let subscription = null;
  let sweepIntervalId = null;
  let activeSystem = runtime?.system || null;
  let activeSourceEnum = runtime?.ScriptEventSource || null;
  let txCounter = 0;
  const rxBuffers = new Map();

  async function resolveRuntime() {
    if (activeSystem && activeSourceEnum) return { system: activeSystem, ScriptEventSource: activeSourceEnum };
    const mod = await import("@minecraft/server");
    activeSystem = mod.system;
    activeSourceEnum = mod.ScriptEventSource;
    return { system: activeSystem, ScriptEventSource: activeSourceEnum };
  }

  function sendJson(eventId, obj) {
    if (!activeSystem) return false;
    try {
      activeSystem.sendScriptEvent(eventId, JSON.stringify(obj));
      return true;
    } catch {
      return false;
    }
  }

  function sendChunked(eventId, syncToken, payloadObj) {
    const serialized = JSON.stringify(payloadObj);
    if (serialized.length <= CHUNK_MAX_CHARS) {
      return sendJson(eventId, payloadObj);
    }
    const total = Math.ceil(serialized.length / CHUNK_MAX_CHARS);
    if (total > MAX_CHUNKS) return false;
    txCounter = (txCounter + 1) >>> 0;
    const txId = `${ns}_${nowFn().toString(36)}_${txCounter.toString(36)}`;
    for (let chunk = 0; chunk < total; chunk++) {
      const data = serialized.slice(chunk * CHUNK_MAX_CHARS, (chunk + 1) * CHUNK_MAX_CHARS);
      if (!sendJson(eventId, {
        v: PROTOCOL_VERSION,
        syncToken,
        namespace: ns,
        txId,
        chunk,
        total,
        data
      })) {
        return false;
      }
    }
    return true;
  }

  function sweepBuffers() {
    const now = nowFn();
    for (const [k, b] of rxBuffers.entries()) {
      if (now > b.expiresAtMs) rxBuffers.delete(k);
    }
  }

  function sendRegistration() {
    return sendJson("fb_pcd:register", {
      v: PROTOCOL_VERSION,
      namespace: ns,
      events: [...events],
      protocolVersion: PROTOCOL_VERSION
    });
  }

  function reassembleIfChunked(msg) {
    const isChunked =
      Object.prototype.hasOwnProperty.call(msg, "txId") ||
      Object.prototype.hasOwnProperty.call(msg, "chunk") ||
      Object.prototype.hasOwnProperty.call(msg, "total") ||
      Object.prototype.hasOwnProperty.call(msg, "data");
    if (!isChunked) return msg;

    if (typeof msg.txId !== "string" || !TX_ID_RE.test(msg.txId)) return null;
    if (!Number.isInteger(msg.chunk) || !Number.isInteger(msg.total)) return null;
    if (msg.total < 1 || msg.total > MAX_CHUNKS) return null;
    if (msg.chunk < 0 || msg.chunk >= msg.total) return null;
    if (typeof msg.data !== "string" || msg.data.length > CHUNK_MAX_CHARS) return null;
    if (typeof msg.namespace === "string" && msg.namespace.trim().toLowerCase() !== ns) return null;

    const now = nowFn();
    const key = `${msg.syncToken || ""}:${msg.txId}`;
    let buf = rxBuffers.get(key);
    if (!buf) {
      if (msg.chunk !== 0) return null;
      buf = {
        total: msg.total,
        chunks: new Array(msg.total),
        received: 0,
        totalChars: 0,
        expiresAtMs: now + TX_BUFFER_TTL_MS
      };
      rxBuffers.set(key, buf);
    } else if (buf.total !== msg.total || now > buf.expiresAtMs || buf.chunks[msg.chunk] !== undefined) {
      rxBuffers.delete(key);
      return null;
    }

    buf.chunks[msg.chunk] = msg.data;
    buf.received += 1;
    buf.totalChars += msg.data.length;
    if (buf.totalChars > MAX_REASSEMBLED_CHARS) {
      rxBuffers.delete(key);
      return null;
    }
    if (buf.received === buf.total) {
      rxBuffers.delete(key);
      return safeParseJson(buf.chunks.join(""));
    }
    return null;
  }

  function dispatchISync(msg) {
    if (!isyncHandler || !msg || msg.v !== PROTOCOL_VERSION) return;
    if (msg.stage === "entry") {
      if (msg.namespace && String(msg.namespace).trim().toLowerCase() !== ns) return;
      let acked = false;
      const ctx = {
        stage: "entry",
        syncToken: msg.syncToken,
        playerId: msg.playerId,
        playerEntityId: msg.playerEntityId,
        pcdId: msg.pcdId || null,
        syncOrigin: msg.syncOrigin || "isync",
        entry: {
          namespace: ns,
          key: msg.key,
          entryId: msg.entryId || null,
          schemaVersion: msg.schemaVersion || 1,
          revision: msg.revision ?? 0,
          deliveryMode: msg.deliveryMode || "persistent",
          payload: msg.payload
        },
        ack(ok, reason) {
          if (acked || !msg.entryId) return false;
          acked = true;
          const body = {
            v: PROTOCOL_VERSION,
            syncToken: msg.syncToken,
            namespace: ns,
            entryId: msg.entryId,
            ok: ok === true
          };
          if (typeof reason === "string" && reason.length) body.reason = reason.slice(0, 64);
          return sendJson("fb_pcd:custom_ack", body);
        }
      };
      Promise.resolve().then(() => isyncHandler(ctx)).catch(() => {
        if (!acked && msg.deliveryMode === "consume_once" && msg.entryId) {
          ctx.ack(false, "handler_error");
        }
      });
      return;
    }
    Promise.resolve().then(() => isyncHandler({
      stage: msg.stage,
      syncToken: msg.syncToken,
      playerId: msg.playerId,
      playerEntityId: msg.playerEntityId,
      pcdId: msg.pcdId || null,
      syncOrigin: msg.syncOrigin || "isync",
      namespaces: msg.namespaces,
      deliveredCount: msg.deliveredCount,
      failedCount: msg.failedCount
    })).catch(() => {});
  }

  function dispatchFSync(msg) {
    if (!fsyncHandler || !msg || msg.v !== PROTOCOL_VERSION) return;
    if (msg.stage === "complete") {
      Promise.resolve().then(() => fsyncHandler({
        stage: "complete",
        syncToken: msg.syncToken,
        playerId: msg.playerId,
        playerEntityId: msg.playerEntityId,
        appliedCount: msg.appliedCount || 0,
        rejectedCount: msg.rejectedCount || 0
      })).catch(() => {});
      return;
    }
    let doneSent = false;
    const sendDone = () => {
      if (doneSent) return false;
      doneSent = true;
      return sendJson("fb_pcd:fsync_done", {
        v: PROTOCOL_VERSION,
        syncToken: msg.syncToken,
        namespace: ns
      });
    };
    const ctx = {
      stage: msg.stage,
      mode: msg.mode,
      syncToken: msg.syncToken,
      playerId: msg.playerId,
      playerEntityId: msg.playerEntityId,
      pcdId: msg.pcdId || null,
      syncOrigin: msg.syncOrigin || "fsync",
      deadlineMs: msg.deadlineMs,
      set(key, payload, opts = {}) {
        const cleanKey = typeof key === "string" ? key.trim().toLowerCase() : "";
        if (!ENTRY_KEY_RE.test(cleanKey) || cleanKey.includes("..")) return false;
        const body = {
          v: PROTOCOL_VERSION,
          syncToken: msg.syncToken,
          namespace: ns,
          key: cleanKey,
          schemaVersion: Number.isInteger(opts.schemaVersion) && opts.schemaVersion >= 1 ? opts.schemaVersion : 1,
          deliveryMode: opts.deliveryMode === "consume_once" ? "consume_once" : "persistent",
          payload
        };
        if (Number.isInteger(opts.expectedRevision) && opts.expectedRevision >= 0) {
          body.expectedRevision = opts.expectedRevision;
        }
        return sendChunked("fb_pcd:custom_set", msg.syncToken, body);
      },
      del(key) {
        const cleanKey = typeof key === "string" ? key.trim().toLowerCase() : "";
        if (!ENTRY_KEY_RE.test(cleanKey) || cleanKey.includes("..")) return false;
        return sendJson("fb_pcd:custom_delete", {
          v: PROTOCOL_VERSION,
          syncToken: msg.syncToken,
          namespace: ns,
          key: cleanKey
        });
      },
      done: sendDone
    };
    Promise.resolve()
      .then(() => fsyncHandler(ctx))
      .then(() => { if (!doneSent) sendDone(); })
      .catch(() => { if (!doneSent) sendDone(); });
  }

  function handleEvent(event) {
    // Strict server-origin trust boundary (fail closed).
    if (!event || !activeSourceEnum || event.sourceType !== activeSourceEnum.Server) return;
    const raw = safeParseJson(event.message);
    if (!raw || typeof raw !== "object") return;
    if (event.id === "fb_pcd:bridge_ready") {
      if (raw.v === PROTOCOL_VERSION) sendRegistration();
      return;
    }
    if (event.id === "fb_pcd:onISyncProcess") {
      const msg = reassembleIfChunked(raw);
      if (msg) dispatchISync(msg);
      return;
    }
    if (event.id === "fb_pcd:onFSyncProcess") {
      dispatchFSync(raw);
    }
  }

  async function register() {
    const rt = await resolveRuntime();
    if (!subscription) {
      subscription = rt.system.afterEvents.scriptEventReceive.subscribe(handleEvent, { namespaces: ["fb_pcd"] });
      sweepIntervalId = rt.system.runInterval(sweepBuffers, 20);
    }
    return sendRegistration();
  }

  function registerSync() {
    if (!activeSystem || !activeSourceEnum) {
      throw new Error("registerSync() requires runtime: { system, ScriptEventSource }");
    }
    if (!subscription) {
      subscription = activeSystem.afterEvents.scriptEventReceive.subscribe(handleEvent, { namespaces: ["fb_pcd"] });
      sweepIntervalId = activeSystem.runInterval(sweepBuffers, 20);
    }
    return sendRegistration();
  }

  function onISyncProcess(cb) {
    isyncHandler = typeof cb === "function" ? cb : null;
  }

  function onFSyncProcess(cb) {
    fsyncHandler = typeof cb === "function" ? cb : null;
  }

  function dispose() {
    if (activeSystem && subscription) {
      try { activeSystem.afterEvents.scriptEventReceive.unsubscribe(subscription); } catch {}
      subscription = null;
    }
    if (activeSystem && sweepIntervalId !== null) {
      try { activeSystem.clearRun(sweepIntervalId); } catch {}
      sweepIntervalId = null;
    }
    rxBuffers.clear();
  }

  return {
    register,
    registerSync,
    onISyncProcess,
    onFSyncProcess,
    dispose
  };
}
