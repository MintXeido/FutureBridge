'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');

const BP_DIR = path.resolve(__dirname, '../addon/releases/functional/FutureBridge-Addon-1.121926.64');
const BRIDGE_PATH = path.join(BP_DIR, 'scripts/custom-pcd-bridge.js');
const MAIN_PATH = path.join(BP_DIR, 'scripts/main.js');
const SDK_PATH = path.resolve(__dirname, '../addon/sdk/futurebridge-pcd-client.js');

const ScriptEventSource = {
  Server: 'Server',
  Entity: 'Entity',
  Block: 'Block',
  NPCDialogue: 'NPCDialogue'
};

const HttpRequestMethod = { Get: 'Get', Post: 'Post', Put: 'Put', Delete: 'Delete' };

function createFakeRuntime({ initialNow = 100000 } = {}) {
  let now = initialNow;
  let tick = 10;
  let nextTimerId = 1;
  const timers = new Map();
  const intervals = new Map();
  const listeners = [];
  const emitted = [];

  const system = {
    get currentTick() { return tick; },
    afterEvents: {
      scriptEventReceive: {
        subscribe(fn, opts) {
          const rec = { fn, namespaces: opts?.namespaces || null };
          listeners.push(rec);
          return rec;
        },
        unsubscribe(rec) {
          const idx = listeners.indexOf(rec);
          if (idx >= 0) listeners.splice(idx, 1);
        }
      }
    },
    sendScriptEvent(id, message) {
      emitted.push({ id, message });
      for (const l of [...listeners]) {
        const ns = id.split(':')[0];
        if (l.namespaces && !l.namespaces.includes(ns)) continue;
        l.fn({ id, message, sourceType: ScriptEventSource.Server });
      }
    },
    run(fn) {
      const id = nextTimerId++;
      timers.set(id, { fn, runAt: now });
      queueMicrotask(() => {
        if (!timers.has(id)) return;
        timers.delete(id);
        fn();
      });
      return id;
    },
    runTimeout(fn, ticks) {
      const id = nextTimerId++;
      timers.set(id, { fn, runAt: now + Math.max(1, ticks) * 50 });
      return id;
    },
    runInterval(fn, ticks) {
      const id = nextTimerId++;
      intervals.set(id, { fn, everyMs: Math.max(1, ticks) * 50, nextAt: now + Math.max(1, ticks) * 50 });
      return id;
    },
    clearRun(id) {
      timers.delete(id);
      intervals.delete(id);
    }
  };

  function advanceMs(ms) {
    const target = now + ms;
    while (true) {
      let earliest = null;
      for (const [id, t] of timers.entries()) {
        if (t.runAt <= target && (!earliest || t.runAt < earliest.at)) {
          earliest = { kind: 'timeout', id, at: t.runAt, fn: t.fn };
        }
      }
      for (const [id, iv] of intervals.entries()) {
        if (iv.nextAt <= target && (!earliest || iv.nextAt < earliest.at)) {
          earliest = { kind: 'interval', id, at: iv.nextAt, fn: iv.fn, iv };
        }
      }
      if (!earliest) break;
      now = earliest.at;
      tick += 1;
      if (earliest.kind === 'timeout') {
        timers.delete(earliest.id);
        earliest.fn();
      } else {
        earliest.iv.nextAt = now + earliest.iv.everyMs;
        earliest.fn();
      }
    }
    now = target;
  }

  function inject(id, message, ...rest) {
    const sourceType = rest.length > 0 ? rest[0] : ScriptEventSource.Server;
    const msgStr = typeof message === 'string' ? message : JSON.stringify(message);
    for (const l of [...listeners]) {
      const ns = id.split(':')[0];
      if (l.namespaces && !l.namespaces.includes(ns)) continue;
      l.fn({ id, message: msgStr, sourceType });
    }
  }

  const world = {
    getAllPlayers() { return [{ id: 'ent-1' }]; }
  };

  return {
    system,
    world,
    emitted,
    nowFn: () => now,
    advanceMs,
    inject
  };
}

let bridgeModPromise;
let sdkModPromise;
function loadBridge() {
  if (!bridgeModPromise) bridgeModPromise = import(pathToFileURL(BRIDGE_PATH).href);
  return bridgeModPromise;
}
function loadSdk() {
  if (!sdkModPromise) sdkModPromise = import(pathToFileURL(SDK_PATH).href);
  return sdkModPromise;
}

test('IPC-01: enforces ScriptEventSource.Server before parsing or buffering', async () => {
  const { createCustomPcdBridge } = await loadBridge();
  const rt = createFakeRuntime();
  const bridge = createCustomPcdBridge({
    system: rt.system,
    world: rt.world,
    ScriptEventSource,
    apiRequest: async () => ({ status: 200, body: '{}' }),
    HttpRequestMethod,
    isEnrolled: () => true,
    isFeatureEnabled: () => true,
    nowFn: rt.nowFn,
    cryptoObj: null
  });

  for (const badSource of [ScriptEventSource.Entity, ScriptEventSource.Block, ScriptEventSource.NPCDialogue, undefined, 'Command']) {
    rt.inject('fb_pcd:register', {
      v: 1,
      namespace: 'evil_ns',
      events: ['onISyncProcess'],
      protocolVersion: 1
    }, badSource);
  }
  assert.equal(bridge.getStats().registeredNamespaces, 0);

  rt.inject('fb_pcd:register', {
    v: 1,
    namespace: 'Good_NS',
    events: ['onISyncProcess'],
    protocolVersion: 1
  }, ScriptEventSource.Server);
  assert.equal(bridge.getStats().registeredNamespaces, 1);

  bridge.dispose();
});

test('IPC-02: rejects out-of-band custom_set and custom_delete in v1', async () => {
  const { createCustomPcdBridge, ALLOW_OUT_OF_BAND_WRITES } = await loadBridge();
  assert.equal(ALLOW_OUT_OF_BAND_WRITES, false);
  const rt = createFakeRuntime();
  const calls = [];
  const bridge = createCustomPcdBridge({
    system: rt.system,
    world: rt.world,
    ScriptEventSource,
    apiRequest: async (url, method, body) => { calls.push({ url, method, body }); return { status: 200, body: '{}' }; },
    HttpRequestMethod,
    isEnrolled: () => true,
    isFeatureEnabled: () => true,
    nowFn: rt.nowFn,
    cryptoObj: null
  });

  rt.inject('fb_pcd:register', { v: 1, namespace: 'rpg_skills', events: ['onFSyncProcess'], protocolVersion: 1 });
  rt.inject('fb_pcd:custom_set', {
    v: 1,
    namespace: 'rpg_skills',
    key: 'profile',
    payload: { level: 5 }
  });
  rt.inject('fb_pcd:custom_delete', {
    v: 1,
    namespace: 'rpg_skills',
    key: 'profile'
  });

  assert.equal(calls.length, 0);
  assert.equal(bridge.getStats().txBuffers, 0);
  bridge.dispose();
});

test('IPC-03: chunk-0 pre-validation and anti-DoS buffer caps (32 global / 4 per-ns-player / TTL / purge)', async () => {
  const { createCustomPcdBridge } = await loadBridge();
  const rt = createFakeRuntime();
  const bridge = createCustomPcdBridge({
    system: rt.system,
    world: rt.world,
    ScriptEventSource,
    apiRequest: async () => ({ status: 200, body: '{}' }),
    HttpRequestMethod,
    isEnrolled: () => true,
    isFeatureEnabled: () => true,
    nowFn: rt.nowFn,
    cryptoObj: null
  });

  // Register 10 namespaces so we can exceed global cap of 32 with 4 per (ns, playerId).
  for (let i = 0; i < 10; i++) {
    rt.inject('fb_pcd:register', { v: 1, namespace: `ns_${i}`, events: ['onFSyncProcess'], protocolVersion: 1 });
  }
  const tok = bridge._mintSyncToken({
    playerId: 'ppi-1',
    playerEntityId: 'ent-1',
    pcdId: 'pcd-1',
    phase: 'fsync',
    mode: 'async_window',
    ttlMs: 5000
  });

  // Orphan chunk > 0 MUST NOT allocate buffer.
  rt.inject('fb_pcd:custom_set', { v: 1, syncToken: tok.token, namespace: 'ns_0', txId: 'orphan', chunk: 1, total: 2, data: 'abc' });
  assert.equal(bridge.getStats().txBuffers, 0);

  // Invalid syncToken or unregistered namespace on chunk 0 MUST NOT allocate buffer.
  rt.inject('fb_pcd:custom_set', { v: 1, syncToken: '0'.repeat(32), namespace: 'ns_0', txId: 'badtok', chunk: 0, total: 2, data: 'abc' });
  rt.inject('fb_pcd:custom_set', { v: 1, syncToken: tok.token, namespace: 'unregistered_ns', txId: 'badns', chunk: 0, total: 2, data: 'abc' });
  assert.equal(bridge.getStats().txBuffers, 0);

  // Per-(ns, playerId) cap = 4.
  for (let i = 0; i < 6; i++) {
    rt.inject('fb_pcd:custom_set', { v: 1, syncToken: tok.token, namespace: 'ns_0', txId: `t_${i}`, chunk: 0, total: 2, data: 'a' });
  }
  assert.equal(bridge.getStats().txBuffers, 4);

  // Global cap = 32 across 10 namespaces.
  for (let n = 1; n < 10; n++) {
    for (let i = 0; i < 4; i++) {
      rt.inject('fb_pcd:custom_set', { v: 1, syncToken: tok.token, namespace: `ns_${n}`, txId: `g_${n}_${i}`, chunk: 0, total: 2, data: 'a' });
    }
  }
  assert.equal(bridge.getStats().txBuffers, 32);

  // TTL expiration (3000ms) + sweep (next 20-tick interval at 4000ms).
  rt.advanceMs(4050);
  assert.equal(bridge.getStats().txBuffers, 0);

  // Immediate playerLeave purge.
  const tok2 = bridge._mintSyncToken({
    playerId: 'ppi-2',
    playerEntityId: 'ent-2',
    pcdId: 'pcd-2',
    phase: 'fsync',
    mode: 'async_window',
    ttlMs: 5000
  });
  rt.inject('fb_pcd:custom_set', { v: 1, syncToken: tok2.token, namespace: 'ns_0', txId: 'leave_tx', chunk: 0, total: 2, data: 'a' });
  assert.equal(bridge.getStats().txBuffers, 1);
  bridge.handleAfterPlayerLeave('ent-2', 'ppi-2');
  assert.equal(bridge.getStats().txBuffers, 0);

  bridge.dispose();
});

test('IPC-04: 32-namespace cap, reserved blocklist, canonical lowercase, and bridge_ready handshake', async () => {
  const { createCustomPcdBridge, RESERVED_NAMESPACES } = await loadBridge();
  const rt = createFakeRuntime();
  const bridge = createCustomPcdBridge({
    system: rt.system,
    world: rt.world,
    ScriptEventSource,
    apiRequest: async () => ({ status: 200, body: '{}' }),
    HttpRequestMethod,
    isEnrolled: () => true,
    isFeatureEnabled: () => true,
    nowFn: rt.nowFn,
    cryptoObj: null
  });

  // Handshake fires at tick 1 (~50ms).
  rt.advanceMs(50);
  assert.equal(rt.emitted.some(e => e.id === 'fb_pcd:bridge_ready'), true);

  // Reserved namespaces rejected.
  assert.equal(RESERVED_NAMESPACES.size, 20);
  for (const reserved of ['futurebridge', 'fb', 'minecraft', 'mojang', '__proto__', 'constructor', 'prototype', 'tostring', 'valueof']) {
    rt.inject('fb_pcd:register', { v: 1, namespace: reserved, events: ['onISyncProcess'], protocolVersion: 1 });
  }
  assert.equal(bridge.getStats().registeredNamespaces, 0);

  // Fill to 32.
  for (let i = 0; i < 32; i++) {
    rt.inject('fb_pcd:register', { v: 1, namespace: `addon_${i}`, events: ['onISyncProcess'], protocolVersion: 1 });
  }
  assert.equal(bridge.getStats().registeredNamespaces, 32);

  // Idempotent re-registration updates events without consuming a new slot.
  rt.inject('fb_pcd:register', { v: 1, namespace: 'ADDON_0', events: ['onFSyncProcess'], protocolVersion: 1 });
  assert.equal(bridge.getStats().registeredNamespaces, 32);
  assert.equal(bridge.getStats().fsyncNamespaces, 1);

  // 33rd distinct namespace rejected.
  rt.inject('fb_pcd:register', { v: 1, namespace: 'addon_32', events: ['onISyncProcess'], protocolVersion: 1 });
  assert.equal(bridge.getStats().registeredNamespaces, 32);

  bridge.dispose();
});

test('IPC-05 & IPC-10: 0ms bypass when no add-ons registered and when experimental flag is OFF', async () => {
  const { createCustomPcdBridge } = await loadBridge();
  const rt = createFakeRuntime();
  let featureOn = true;
  let httpCalls = 0;
  const bridge = createCustomPcdBridge({
    system: rt.system,
    world: rt.world,
    ScriptEventSource,
    apiRequest: async () => { httpCalls++; return { status: 200, body: '{}' }; },
    HttpRequestMethod,
    isEnrolled: () => true,
    isFeatureEnabled: () => featureOn,
    nowFn: rt.nowFn,
    cryptoObj: null
  });

  const player = { id: 'ent-1', isValid: true };
  const session = { consented: true, playerId: 'ppi-1', ownPcdId: 'pcd-1' };

  const r1 = await bridge.runCustomISync(player, session, { isAutoIsync: true });
  const r2 = await bridge.runCustomFSync(player, session, { syncOrigin: 'fsync' });
  assert.equal(r1.skipped, true);
  assert.equal(r1.reason, 'no_addons');
  assert.equal(r2.skipped, true);
  assert.equal(r2.reason, 'no_addons');
  assert.equal(httpCalls, 0);
  assert.equal(rt.emitted.length, 0);

  // Register an add-on, then turn experimental flag OFF -> zero HTTP/IPC overhead.
  rt.inject('fb_pcd:register', { v: 1, namespace: 'rpg_skills', events: ['onISyncProcess', 'onFSyncProcess'], protocolVersion: 1 });
  featureOn = false;
  const r3 = await bridge.runCustomISync(player, session, { isAutoIsync: true });
  const r4 = await bridge.runCustomFSync(player, session, { syncOrigin: 'fsync' });
  const r5 = bridge.startLeaveCustomFSync(player, session, { operationId: 'op-1' });
  assert.equal(r3.reason, 'feature_disabled');
  assert.equal(r4.reason, 'feature_disabled');
  assert.equal(r5.active, false);
  assert.equal(httpCalls, 0);
  assert.equal(rt.emitted.length, 0);

  bridge.dispose();
});

test('IPC-06: pure-JS SHA-256 parity, Tier-2 DRBG ratcheting, syncToken binding & TTL', async () => {
  const { createCustomPcdBridge, sha256Hex } = await loadBridge();
  for (const sample of ['', 'abc', 'futurebridge-pcd-test-vector-1234567890-🚀']) {
    const expected = crypto.createHash('sha256').update(sample, 'utf8').digest('hex');
    assert.equal(sha256Hex(sample), expected);
  }

  const rt = createFakeRuntime();
  const bridge = createCustomPcdBridge({
    system: rt.system,
    world: rt.world,
    ScriptEventSource,
    apiRequest: async () => ({ status: 200, body: '{}' }),
    HttpRequestMethod,
    isEnrolled: () => true,
    isFeatureEnabled: () => true,
    nowFn: rt.nowFn,
    cryptoObj: null
  });

  const seed = crypto.randomBytes(32).toString('hex');
  assert.equal(bridge.reseedEntropy(seed), true);
  assert.equal(bridge.getStats().entropyMode, 'tier2_api_drbg');

  const t1 = bridge._mintSyncToken({ playerId: 'ppi-1', playerEntityId: 'ent-1', pcdId: 'pcd-1', phase: 'isync', mode: 'isync', ttlMs: 5000 });
  const t2 = bridge._mintSyncToken({ playerId: 'ppi-1', playerEntityId: 'ent-1', pcdId: 'pcd-1', phase: 'isync', mode: 'isync', ttlMs: 5000 });
  assert.match(t1.token, /^[0-9a-f]{32}$/);
  assert.notEqual(t1.token, t2.token);

  assert.ok(bridge._validateSyncToken(t1.token, 'isync', 'ppi-1'));
  assert.equal(bridge._validateSyncToken(t1.token, 'fsync', 'ppi-1'), null);
  assert.equal(bridge._validateSyncToken(t1.token, 'isync', 'ppi-2'), null);

  rt.advanceMs(5001);
  assert.equal(bridge._validateSyncToken(t1.token, 'isync', 'ppi-1'), null);

  bridge.dispose();
});

test('IPC-07: onISyncProcess handles 403, persistent chunking, consume_once ACK/complete, and timeout release', async () => {
  const { createCustomPcdBridge } = await loadBridge();
  const rt = createFakeRuntime();
  const calls = [];
  let mode = 'disabled';

  const bigStr = 'x'.repeat(2500);
  const bridge = createCustomPcdBridge({
    system: rt.system,
    world: rt.world,
    ScriptEventSource,
    apiRequest: async (url, method, body) => {
      calls.push({ url, method, body });
      if (url.endsWith('/custom')) {
        if (mode === 'disabled') return { status: 403, body: JSON.stringify({ error: 'custom_pcd_disabled' }) };
        return {
          status: 200,
          body: JSON.stringify({
            ownPcdId: 'pcd-1',
            entries: [
              { namespace: 'other_addon', key: 'skip', deliveryMode: 'persistent', payload: {} },
              { namespace: 'rpg_skills', key: 'big', entryId: 'e-big', deliveryMode: 'persistent', payload: { blob: bigStr } },
              { namespace: 'rpg_skills', key: 'reward_ok', entryId: 'e-ok', deliveryMode: 'consume_once', payload: { xp: 100 } },
              { namespace: 'rpg_skills', key: 'reward_timeout', entryId: 'e-to', deliveryMode: 'consume_once', payload: { xp: 50 } }
            ]
          })
        };
      }
      if (url.endsWith('/claim')) return { status: 200, body: JSON.stringify({ claimToken: 'ct-1' }) };
      if (url.endsWith('/complete')) return { status: 200, body: '{}' };
      if (url.endsWith('/release')) return { status: 200, body: '{}' };
      return { status: 200, body: '{}' };
    },
    HttpRequestMethod,
    isEnrolled: () => true,
    isFeatureEnabled: () => true,
    currentServerId: () => 'srv-a',
    nowFn: rt.nowFn,
    cryptoObj: null
  });

  rt.inject('fb_pcd:register', { v: 1, namespace: 'rpg_skills', events: ['onISyncProcess'], protocolVersion: 1 });
  const player = { id: 'ent-1', isValid: true };
  const session = { consented: true, playerId: 'ppi-1', ownPcdId: 'pcd-1' };

  const disabledRes = await bridge.runCustomISync(player, session, { isAutoIsync: true });
  assert.equal(disabledRes.reason, 'custom_pcd_disabled');

  mode = 'active';
  // Listen and ACK e-ok, let e-to time out.
  rt.system.afterEvents.scriptEventReceive.subscribe((ev) => {
    if (ev.id !== 'fb_pcd:onISyncProcess') return;
    const msg = JSON.parse(ev.message);
    if (msg.stage === 'entry' && msg.entryId === 'e-ok') {
      queueMicrotask(() => {
        rt.inject('fb_pcd:custom_ack', {
          v: 1,
          syncToken: msg.syncToken,
          namespace: 'rpg_skills',
          entryId: 'e-ok',
          ok: true
        });
      });
    }
  }, { namespaces: ['fb_pcd'] });

  const isyncPromise = bridge.runCustomISync(player, session, { isAutoIsync: true });
  // Advance enough time for e-to's 3000ms timeout to fire after e-ok ACK resolves.
  for (let i = 0; i < 40; i++) {
    await new Promise(r => setImmediate(r));
    rt.advanceMs(100);
  }
  const res = await isyncPromise;

  assert.equal(res.deliveredCount, 2); // persistent big + e-ok
  assert.equal(res.failedCount, 1);    // e-to released on timeout
  assert.equal(calls.some(c => c.url.endsWith('/e-ok/complete')), true);
  assert.equal(calls.some(c => c.url.endsWith('/e-to/release')), true);
  assert.equal(rt.emitted.some(e => e.id === 'fb_pcd:onISyncProcess' && e.message.includes('"chunk":1')), true);
  assert.equal(bridge.getStats().activeSyncTokens, 0);

  bridge.dispose();
});

test('IPC-08 & IPC-09: onFSyncProcess async_window, PII rejection, and leave_collect sync_tick', async () => {
  const { createCustomPcdBridge } = await loadBridge();
  const rt = createFakeRuntime();
  const calls = [];
  const bridge = createCustomPcdBridge({
    system: rt.system,
    world: rt.world,
    ScriptEventSource,
    apiRequest: async (url, method, body) => {
      calls.push({ url, method, body });
      return { status: 200, body: JSON.stringify({ appliedCount: body?.operations?.length || 0, rejectedCount: 0 }) };
    },
    HttpRequestMethod,
    isEnrolled: () => true,
    isFeatureEnabled: () => true,
    nowFn: rt.nowFn,
    cryptoObj: null
  });

  rt.inject('fb_pcd:register', { v: 1, namespace: 'rpg_skills', events: ['onFSyncProcess'], protocolVersion: 1 });
  const player = { id: 'ent-1', isValid: true };
  const session = { consented: true, playerId: 'ppi-1', ownPcdId: 'pcd-1' };

  rt.system.afterEvents.scriptEventReceive.subscribe((ev) => {
    if (ev.id !== 'fb_pcd:onFSyncProcess') return;
    const msg = JSON.parse(ev.message);
    if (msg.stage === 'collect' || msg.stage === 'leave_collect') {
      // Attempt forbidden PII payload (must be rejected client-side).
      rt.inject('fb_pcd:custom_set', {
        v: 1, syncToken: msg.syncToken, namespace: 'rpg_skills', key: 'bad',
        payload: { xuid: '12345' }
      });
      // Valid write (last-write-wins dedup on same key).
      rt.inject('fb_pcd:custom_set', {
        v: 1, syncToken: msg.syncToken, namespace: 'rpg_skills', key: 'profile',
        payload: { level: 1 }
      });
      rt.inject('fb_pcd:custom_set', {
        v: 1, syncToken: msg.syncToken, namespace: 'rpg_skills', key: 'profile',
        payload: { level: 2 }
      });
      rt.inject('fb_pcd:fsync_done', { v: 1, syncToken: msg.syncToken, namespace: 'rpg_skills' });
    }
  }, { namespaces: ['fb_pcd'] });

  const fsyncRes = await bridge.runCustomFSync(player, session, { syncOrigin: 'fsync', operationId: 'op-a' });
  assert.equal(fsyncRes.appliedCount, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.operations.length, 1);
  assert.equal(calls[0].body.operations[0].payload.level, 2);

  // Leave sync_tick preserves token across afterEvents.playerLeave until waitAndFlush completes.
  const leaveHandle = bridge.startLeaveCustomFSync(player, session, { operationId: 'op-leave' });
  assert.equal(leaveHandle.active, true);
  bridge.handleAfterPlayerLeave('ent-1', 'ppi-1');
  assert.equal(bridge.getStats().activeSyncTokens, 1);
  const leaveRes = await leaveHandle.waitAndFlush();
  assert.equal(leaveRes.appliedCount, 1);
  assert.equal(bridge.getStats().activeSyncTokens, 0);

  bridge.dispose();
});

test('IPC-11: zero-dependency SDK round-trips with custom-pcd-bridge.js', async () => {
  const { createCustomPcdBridge } = await loadBridge();
  const { createFutureBridgePcdClient } = await loadSdk();
  const rt = createFakeRuntime();
  const batches = [];

  const bridge = createCustomPcdBridge({
    system: rt.system,
    world: rt.world,
    ScriptEventSource,
    apiRequest: async (url, method, body) => {
      if (url.endsWith('/batch')) {
        batches.push(body);
        return { status: 200, body: JSON.stringify({ appliedCount: body.operations.length, rejectedCount: 0 }) };
      }
      return { status: 200, body: '{}' };
    },
    HttpRequestMethod,
    isEnrolled: () => true,
    isFeatureEnabled: () => true,
    nowFn: rt.nowFn,
    cryptoObj: null
  });

  const client = createFutureBridgePcdClient({
    namespace: 'sdk_demo',
    events: ['onISyncProcess', 'onFSyncProcess'],
    runtime: { system: rt.system, ScriptEventSource },
    nowFn: rt.nowFn
  });

  const bigPayload = { data: 'z'.repeat(2100) };
  client.onFSyncProcess(async (ctx) => {
    if (ctx.stage !== 'collect') return;
    ctx.set('big_profile', bigPayload, { schemaVersion: 1, deliveryMode: 'persistent' });
    ctx.del('old_key');
    ctx.done();
  });

  assert.equal(client.registerSync(), true);
  assert.equal(bridge.getStats().registeredNamespaces, 1);

  const player = { id: 'ent-sdk', isValid: true };
  const session = { consented: true, playerId: 'ppi-sdk', ownPcdId: 'pcd-sdk' };
  const res = await bridge.runCustomFSync(player, session, { syncOrigin: 'manual', operationId: 'op-sdk' });
  assert.equal(res.appliedCount, 2);
  assert.equal(batches.length, 1);
  const setOp = batches[0].operations.find(o => o.type === 'set');
  const delOp = batches[0].operations.find(o => o.type === 'delete');
  assert.deepEqual(setOp.payload, bigPayload);
  assert.equal(delOp.key, 'old_key');

  client.dispose();
  bridge.dispose();
});

test('static contracts: bridge, SDK, and main.js wiring match Stage 3 blueprint', () => {
  const bridgeSrc = fs.readFileSync(BRIDGE_PATH, 'utf8');
  const mainSrc = fs.readFileSync(MAIN_PATH, 'utf8');
  const sdkSrc = fs.readFileSync(SDK_PATH, 'utf8');

  // Trust boundary in both bridge and SDK.
  assert.equal(bridgeSrc.includes('event.sourceType !== ScriptEventSource.Server'), true);
  assert.equal(sdkSrc.includes('event.sourceType !== activeSourceEnum.Server'), true);
  assert.equal(bridgeSrc.includes('namespaces: ["fb_pcd"]'), true);
  assert.equal(sdkSrc.includes('namespaces: ["fb_pcd"]'), true);

  // Anti-DoS constants & v1 out-of-band write lock.
  for (const token of [
    'MAX_REGISTERED_NAMESPACES = 32',
    'CHUNK_MAX_CHARS = 1400',
    'MAX_CHUNKS = 16',
    'MAX_REASSEMBLED_CHARS = 22400',
    'MAX_GLOBAL_TX_BUFFERS = 32',
    'MAX_PER_NS_PLAYER_TX_BUFFERS = 4',
    'TX_BUFFER_TTL_MS = 3000',
    'ALLOW_OUT_OF_BAND_WRITES = false'
  ]) {
    assert.equal(bridgeSrc.includes(token), true, `Expected ${token} in custom-pcd-bridge.js`);
  }

  // main.js wiring + no XUID / no player.name logging.
  for (const token of [
    'ScriptEventSource',
    'createCustomPcdBridge',
    'customPcdEntries',
    'reseedEntropy',
    'runCustomISync',
    'runCustomFSync',
    'startLeaveCustomFSync',
    'handleAfterPlayerLeave'
  ]) {
    assert.equal(mainSrc.includes(token), true, `Expected ${token} in main.js`);
  }
  assert.equal(/xuid/i.test(mainSrc), false);
});
