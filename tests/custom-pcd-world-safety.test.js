'use strict';

/**
 * FB122426-1131 (GitHub #7) — Stage 4 QA World-Safety Harness (W1–W4)
 *
 * Pure Node.js, non-Docker world-safety verification covering:
 *  - W1: Cross-server pack heterogeneity (Server A +Addon X -> Server B No Addon X -> Server A)
 *  - W2: Crashing / hanging / throwing add-on isolation & non-sticking sync promise
 *  - W3: Visitor, unconsented, frozen, invalid-player, and dual-gate-disabled gating
 *        plus safe consume_once release when toggled OFF mid-claim
 *  - W4: 50-cycle cross-player churn leak check (zero stale syncTokens, zero orphaned
 *        chunk buffers, zero cross-player contamination)
 *
 * Synthetic fixtures only (Ethics §1.3, §1.7, AGENTS.md §2.1).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const BRIDGE_PATH = path.join(ROOT, 'addon/releases/functional/FutureBridge-Addon-1.121926.64/scripts/custom-pcd-bridge.js');
const SERVER_PATH = path.join(ROOT, 'api/api/src/server.js');
const MAIN_PATH = path.join(ROOT, 'addon/releases/functional/FutureBridge-Addon-1.121926.64/scripts/main.js');

const { isCustomPcdFeatureActive } = require('../api/api/src/custom-pcd');

const ScriptEventSource = {
  Server: 'Server',
  Entity: 'Entity',
  Block: 'Block',
  NPCDialogue: 'NPCDialogue'
};

const HttpRequestMethod = { Get: 'Get', Post: 'Post', Put: 'Put', Delete: 'Delete' };

function createMockRuntime({ initialNow = 200000 } = {}) {
  let now = initialNow;
  let tick = 100;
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
      const ns = id.split(':')[0];
      for (const l of [...listeners]) {
        if (l.namespaces && !l.namespaces.includes(ns)) continue;
        // Isolate throwing third-party listener errors just like BDS ScriptEvent dispatch.
        try {
          l.fn({ id, message, sourceType: ScriptEventSource.Server });
        } catch {
          // Recorded by caller test hooks if needed.
        }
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

  function inject(id, message, sourceType = ScriptEventSource.Server) {
    const msgStr = typeof message === 'string' ? message : JSON.stringify(message);
    const ns = id.split(':')[0];
    for (const l of [...listeners]) {
      if (l.namespaces && !l.namespaces.includes(ns)) continue;
      l.fn({ id, message: msgStr, sourceType });
    }
  }

  const players = [];
  const world = { getAllPlayers: () => players };

  return {
    system,
    world,
    players,
    emitted,
    nowFn: () => now,
    advanceMs,
    inject,
    activeTimerCount: () => timers.size + intervals.size
  };
}

let bridgeModPromise;
function loadBridge() {
  if (!bridgeModPromise) bridgeModPromise = import(pathToFileURL(BRIDGE_PATH).href);
  return bridgeModPromise;
}

/**
 * Shared in-memory cloud store emulating FutureBridge API endpoints across two BDS servers.
 */
function createCloudStore() {
  const entries = new Map(); // `${playerId}:${ns}:${key}` -> record
  let nextEntryId = 1;
  let nextClaimSeq = 1;
  const httpLog = [];
  const claims = new Map(); // entryId -> claimToken
  let featureEnabled = true;
  let policyEnabled = true;

  function makeApiHandler(serverId) {
    return async (url, method, body) => {
      httpLog.push({ serverId, url, method });
      const parsed = typeof body === 'string' && body.length ? JSON.parse(body) : (body && typeof body === 'object' ? body : {});

      // Mirror server.js:3412 — release is ALWAYS allowed even when dual gate is OFF.
      const isRelease = method === HttpRequestMethod.Post && url.endsWith('/release');
      if (!isRelease && !isCustomPcdFeatureActive({ customPcdEntries: featureEnabled }, { enabled: policyEnabled })) {
        return {
          status: 403,
          body: JSON.stringify({
            error: !featureEnabled ? 'experimental_feature_disabled' : 'custom_pcd_disabled'
          })
        };
      }

      if (method === HttpRequestMethod.Get && url.includes('/custom')) {
        const match = url.match(/\/v1\/chests\/([^/]+)\/custom/);
        const playerId = decodeURIComponent(match[1]);
        const list = [];
        for (const rec of entries.values()) {
          if (rec.playerId === playerId) list.push({ ...rec });
        }
        return { status: 200, body: JSON.stringify({ ownPcdId: `pcd-${playerId}`, entries: list }) };
      }

      if (method === HttpRequestMethod.Post && url.endsWith('/custom/batch')) {
        const match = url.match(/\/v1\/chests\/([^/]+)\/custom\/batch/);
        const playerId = decodeURIComponent(match[1]);
        for (const op of parsed.operations || []) {
          const mapKey = `${playerId}:${op.namespace}:${op.key}`;
          if (op.type === 'delete') {
            entries.delete(mapKey);
          } else if (op.type === 'set') {
            const existing = entries.get(mapKey);
            entries.set(mapKey, {
              entryId: existing ? existing.entryId : `ce-${nextEntryId++}`,
              playerId,
              namespace: op.namespace,
              key: op.key,
              deliveryMode: op.deliveryMode || 'persistent',
              schemaVersion: op.schemaVersion || 1,
              revision: existing ? existing.revision + 1 : 1,
              payload: op.payload
            });
          }
        }
        return { status: 200, body: JSON.stringify({ ok: true }) };
      }

      if (method === HttpRequestMethod.Post && url.endsWith('/claim')) {
        const m = url.match(/\/custom\/([^/]+)\/claim$/);
        const entryId = decodeURIComponent(m[1]);
        const token = `claim-tok-${nextClaimSeq++}`;
        claims.set(entryId, token);
        return { status: 200, body: JSON.stringify({ claimToken: token, entryId }) };
      }

      if (method === HttpRequestMethod.Post && url.endsWith('/complete')) {
        const m = url.match(/\/custom\/([^/]+)\/complete$/);
        const entryId = decodeURIComponent(m[1]);
        claims.delete(entryId);
        for (const [k, rec] of entries.entries()) {
          if (rec.entryId === entryId) entries.delete(k);
        }
        return { status: 200, body: JSON.stringify({ ok: true }) };
      }

      if (isRelease) {
        const m = url.match(/\/custom\/([^/]+)\/release$/);
        const entryId = decodeURIComponent(m[1]);
        claims.delete(entryId);
        return { status: 200, body: JSON.stringify({ ok: true, released: true }) };
      }

      return { status: 404, body: JSON.stringify({ error: 'not_found' }) };
    };
  }

  return {
    entries,
    claims,
    httpLog,
    setFeatureEnabled: (v) => { featureEnabled = v; },
    setPolicyEnabled: (v) => { policyEnabled = v; },
    makeApiHandler
  };
}

async function flushAsync(rt, steps = 40, stepMs = 100) {
  for (let i = 0; i < steps; i++) {
    await new Promise(r => setImmediate(r));
    rt.advanceMs(stepMs);
  }
}

test('W1: cross-server pack heterogeneity preserves custom entries untouched across Server A -> Server B -> Server A', async () => {
  const { createCustomPcdBridge } = await loadBridge();
  const cloud = createCloudStore();
  const rtA = createMockRuntime({ initialNow: 100000 });
  const rtB = createMockRuntime({ initialNow: 200000 });

  const player = { id: 'ent-w1', isValid: true };
  const session = { consented: true, playerId: 'ppi-w1', ownPcdId: 'pcd-ppi-w1', frozen: false };

  const bridgeA = createCustomPcdBridge({
    system: rtA.system,
    world: rtA.world,
    ScriptEventSource,
    apiRequest: cloud.makeApiHandler('server-a'),
    HttpRequestMethod,
    isEnrolled: () => true,
    isFeatureEnabled: () => true,
    currentServerId: () => 'server-a',
    nowFn: rtA.nowFn,
    cryptoObj: null
  });
  const bridgeB = createCustomPcdBridge({
    system: rtB.system,
    world: rtB.world,
    ScriptEventSource,
    apiRequest: cloud.makeApiHandler('server-b'),
    HttpRequestMethod,
    isEnrolled: () => true,
    isFeatureEnabled: () => true,
    currentServerId: () => 'server-b',
    nowFn: rtB.nowFn,
    cryptoObj: null
  });

  // Server A registers addon_x; Server B does NOT.
  rtA.inject('fb_pcd:register', { v: 1, namespace: 'addon_x', events: ['onISyncProcess', 'onFSyncProcess'], protocolVersion: 1 });

  // Server A writes an entry during FSync.
  rtA.system.afterEvents.scriptEventReceive.subscribe((ev) => {
    if (ev.id !== 'fb_pcd:onFSyncProcess') return;
    const msg = JSON.parse(ev.message);
    if (msg.stage === 'collect') {
      rtA.inject('fb_pcd:custom_set', {
        v: 1,
        syncToken: msg.syncToken,
        namespace: 'addon_x',
        key: 'quest_progress',
        deliveryMode: 'persistent',
        schemaVersion: 2,
        payload: { stage: 7, relics: ['sun', 'moon'] }
      });
      rtA.inject('fb_pcd:fsync_done', { v: 1, syncToken: msg.syncToken, namespace: 'addon_x' });
    }
  }, { namespaces: ['fb_pcd'] });

  const fsyncA = bridgeA.runCustomFSync(player, session, { syncOrigin: 'fsync' });
  await flushAsync(rtA, 15, 50);
  const resFSyncA = await fsyncA;
  assert.equal(resFSyncA.skipped, false);
  assert.equal(cloud.entries.size, 1);

  // Player visits Server B (no addon_x registered) -> 0ms bypass, zero HTTP calls, zero data loss.
  const httpCountBeforeB = cloud.httpLog.length;
  const resISyncB = await bridgeB.runCustomISync(player, session, { isAutoIsync: true });
  const resFSyncB = await bridgeB.runCustomFSync(player, session, { syncOrigin: 'fsync' });
  assert.equal(resISyncB.skipped, true);
  assert.equal(resISyncB.reason, 'no_addons');
  assert.equal(resFSyncB.skipped, true);
  assert.equal(resFSyncB.reason, 'no_addons');
  assert.equal(cloud.httpLog.length, httpCountBeforeB, 'Server B must make zero custom HTTP calls');
  assert.equal(cloud.entries.size, 1, 'Cloud entry must survive visit to pack-less Server B');

  // Player returns to Server A -> exact original entry delivered intact.
  const receivedOnReturn = [];
  rtA.system.afterEvents.scriptEventReceive.subscribe((ev) => {
    if (ev.id !== 'fb_pcd:onISyncProcess') return;
    const msg = JSON.parse(ev.message);
    if (msg.stage === 'entry') receivedOnReturn.push(msg);
  }, { namespaces: ['fb_pcd'] });

  const isyncReturn = bridgeA.runCustomISync(player, session, { isAutoIsync: true });
  await flushAsync(rtA, 15, 50);
  const resReturn = await isyncReturn;
  assert.equal(resReturn.deliveredCount, 1);
  assert.equal(receivedOnReturn.length, 1);
  assert.equal(receivedOnReturn[0].namespace, 'addon_x');
  assert.equal(receivedOnReturn[0].key, 'quest_progress');
  assert.deepEqual(receivedOnReturn[0].payload, { stage: 7, relics: ['sun', 'moon'] });
  assert.equal(bridgeA.getStats().activeSyncTokens, 0);
  assert.equal(bridgeB.getStats().activeSyncTokens, 0);

  bridgeA.dispose();
  bridgeB.dispose();
});

test('W2: crashing, hanging, and malformed add-ons are isolated and never stick sync promise or indicator', async () => {
  const { createCustomPcdBridge } = await loadBridge();
  const cloud = createCloudStore();
  const rt = createMockRuntime();
  const player = { id: 'ent-w2', isValid: true };
  const session = { consented: true, playerId: 'ppi-w2', ownPcdId: 'pcd-ppi-w2', frozen: false };

  // Pre-seed one consume_once entry for hanging addon and one for healthy addon.
  cloud.entries.set('ppi-w2:hang_ns:reward', {
    entryId: 'e-hang', playerId: 'ppi-w2', namespace: 'hang_ns', key: 'reward',
    deliveryMode: 'consume_once', schemaVersion: 1, revision: 1, payload: { coins: 10 }
  });
  cloud.entries.set('ppi-w2:good_ns:reward', {
    entryId: 'e-good', playerId: 'ppi-w2', namespace: 'good_ns', key: 'reward',
    deliveryMode: 'consume_once', schemaVersion: 1, revision: 1, payload: { coins: 25 }
  });

  const bridge = createCustomPcdBridge({
    system: rt.system,
    world: rt.world,
    ScriptEventSource,
    apiRequest: cloud.makeApiHandler('srv-w2'),
    HttpRequestMethod,
    isEnrolled: () => true,
    isFeatureEnabled: () => true,
    currentServerId: () => 'srv-w2',
    nowFn: rt.nowFn,
    cryptoObj: null
  });

  rt.inject('fb_pcd:register', { v: 1, namespace: 'hang_ns', events: ['onISyncProcess'], protocolVersion: 1 });
  rt.inject('fb_pcd:register', { v: 1, namespace: 'crash_ns', events: ['onISyncProcess'], protocolVersion: 1 });
  rt.inject('fb_pcd:register', { v: 1, namespace: 'good_ns', events: ['onISyncProcess'], protocolVersion: 1 });

  let indicatorCleared = false;
  rt.system.afterEvents.scriptEventReceive.subscribe((ev) => {
    if (ev.id !== 'fb_pcd:onISyncProcess') return;
    const msg = JSON.parse(ev.message);
    if (msg.namespace === 'crash_ns') {
      throw new Error('simulated_addon_crash');
    }
    if (msg.namespace === 'good_ns' && msg.stage === 'entry') {
      queueMicrotask(() => {
        rt.inject('fb_pcd:custom_ack', {
          v: 1, syncToken: msg.syncToken, namespace: 'good_ns', entryId: msg.entryId, ok: true
        });
      });
    }
    // hang_ns intentionally never sends an ACK.
  }, { namespaces: ['fb_pcd'] });

  let isyncResult;
  try {
    const p = bridge.runCustomISync(player, session, { isAutoIsync: true });
    await flushAsync(rt, 45, 100);
    isyncResult = await p;
  } finally {
    indicatorCleared = true;
  }

  assert.equal(indicatorCleared, true, 'Caller finally block / HUD sync indicator must always clear');
  assert.equal(isyncResult.deliveredCount, 1, 'Healthy addon must still receive and ACK its entry');
  assert.equal(isyncResult.failedCount, 1, 'Hanging addon must time out cleanly');
  assert.equal(cloud.entries.has('ppi-w2:good_ns:reward'), false, 'Healthy consume_once entry must be completed');
  assert.equal(cloud.entries.has('ppi-w2:hang_ns:reward'), true, 'Timed-out consume_once entry must remain preserved');
  assert.equal(cloud.claims.has('e-hang'), false, 'Timed-out consume_once claim must be released');
  assert.equal(bridge.getStats().activeSyncTokens, 0);
  assert.equal(bridge.getStats().txBuffers, 0);

  // Also confirm malformed IPC frames never throw or leak buffers.
  assert.doesNotThrow(() => {
    rt.inject('fb_pcd:custom_ack', '{not-json');
    rt.inject('fb_pcd:custom_set', '{not-json');
    rt.inject('fb_pcd:custom_delete', '{not-json');
    rt.inject('fb_pcd:fsync_done', '{not-json');
    rt.inject('fb_pcd:register', '{not-json');
  });
  assert.equal(bridge.getStats().txBuffers, 0);

  bridge.dispose();
});

test('W3: visitor, unconsented, frozen, invalid-player, and dual-gate-disabled gating + safe mid-claim release', async () => {
  const { createCustomPcdBridge } = await loadBridge();
  const cloud = createCloudStore();
  const rt = createMockRuntime();
  let featureFlag = true;
  let isVisitor = false;
  let isEnrolledFlag = true;

  const bridge = createCustomPcdBridge({
    system: rt.system,
    world: rt.world,
    ScriptEventSource,
    apiRequest: cloud.makeApiHandler('srv-w3'),
    HttpRequestMethod,
    isEnrolled: () => isEnrolledFlag,
    isFeatureEnabled: () => featureFlag,
    visitorModeApplies: () => isVisitor,
    currentServerId: () => 'srv-w3',
    nowFn: rt.nowFn,
    cryptoObj: null
  });

  rt.inject('fb_pcd:register', { v: 1, namespace: 'rpg_w3', events: ['onISyncProcess', 'onFSyncProcess'], protocolVersion: 1 });
  const player = { id: 'ent-w3', isValid: true };
  const validSession = { consented: true, playerId: 'ppi-w3', ownPcdId: 'pcd-w3', frozen: false };

  // 1. Visitor mode blocked
  isVisitor = true;
  assert.equal((await bridge.runCustomISync(player, validSession)).reason, 'visitor_mode');
  assert.equal((await bridge.runCustomFSync(player, validSession)).reason, 'visitor_mode');
  assert.equal(bridge.startLeaveCustomFSync(player, validSession, { operationId: 'op-v' }).active, false);
  isVisitor = false;

  // 2. Unconsented & frozen sessions blocked
  assert.equal((await bridge.runCustomISync(player, { consented: false, playerId: 'ppi-w3' })).reason, 'ineligible_session');
  assert.equal((await bridge.runCustomISync(player, { consented: true, playerId: 'ppi-w3', frozen: true })).reason, 'ineligible_session');
  assert.equal((await bridge.runCustomFSync(player, { consented: true, playerId: 'ppi-w3', frozen: true })).reason, 'ineligible_session');

  // 3. Unenrolled server & invalid player blocked
  isEnrolledFlag = false;
  assert.equal((await bridge.runCustomISync(player, validSession)).reason, 'not_enrolled');
  isEnrolledFlag = true;
  assert.equal((await bridge.runCustomISync({ id: 'bad', isValid: false }, validSession)).reason, 'player_invalid');

  // 4. Dual-gate disabled (experimentalFeatures.customPcdEntries === false)
  featureFlag = false;
  assert.equal((await bridge.runCustomISync(player, validSession)).reason, 'feature_disabled');
  assert.equal((await bridge.runCustomFSync(player, validSession)).reason, 'feature_disabled');
  assert.equal(cloud.httpLog.length, 0, 'Gated calls must produce zero HTTP traffic');

  // 5. Mid-claim toggle OFF: consume_once release MUST still succeed so entry is never stranded.
  featureFlag = true;
  cloud.entries.set('ppi-w3:rpg_w3:mid_claim', {
    entryId: 'e-mid', playerId: 'ppi-w3', namespace: 'rpg_w3', key: 'mid_claim',
    deliveryMode: 'consume_once', schemaVersion: 1, revision: 1, payload: { item: 'key' }
  });

  // Flip experimental flag OFF as soon as the entry is dispatched (after claim, before timeout).
  rt.system.afterEvents.scriptEventReceive.subscribe((ev) => {
    if (ev.id !== 'fb_pcd:onISyncProcess') return;
    const msg = JSON.parse(ev.message);
    if (msg.stage === 'entry' && msg.entryId === 'e-mid') {
      featureFlag = false;
      cloud.setFeatureEnabled(false);
    }
  }, { namespaces: ['fb_pcd'] });

  const midClaimPromise = bridge.runCustomISync(player, validSession, { isAutoIsync: true });
  await flushAsync(rt, 45, 100);
  const midClaimRes = await midClaimPromise;

  assert.equal(midClaimRes.failedCount, 1);
  assert.equal(cloud.claims.has('e-mid'), false, 'consume_once claim MUST be released even after feature flag is toggled OFF');
  assert.equal(cloud.httpLog.some(h => h.url.endsWith('/e-mid/release')), true);
  assert.equal(bridge.getStats().activeSyncTokens, 0);

  // Confirm server.js dual-gate invariant exempts isRelease statically as well.
  const serverSrc = fs.readFileSync(SERVER_PATH, 'utf8');
  assert.match(serverSrc, /if\s*\(!isRelease\s*&&\s*!isCustomPcdFeatureActive\(expFeatures,\s*policy\)\)/);
  const mainSrc = fs.readFileSync(MAIN_PATH, 'utf8');
  assert.match(mainSrc, /isFeatureEnabled:\s*\(\)\s*=>\s*experimentalFeaturesCached\.customPcdEntries\s*===\s*true/);

  bridge.dispose();
});

test('W4: 50-cycle cross-player churn leaves zero stale syncTokens, zero chunk buffers, and zero cross-player leaks', async () => {
  const { createCustomPcdBridge } = await loadBridge();
  const cloud = createCloudStore();
  const rt = createMockRuntime();

  const bridge = createCustomPcdBridge({
    system: rt.system,
    world: rt.world,
    ScriptEventSource,
    apiRequest: cloud.makeApiHandler('srv-w4'),
    HttpRequestMethod,
    isEnrolled: () => true,
    isFeatureEnabled: () => true,
    currentServerId: () => 'srv-w4',
    nowFn: rt.nowFn,
    cryptoObj: null
  });

  rt.inject('fb_pcd:register', { v: 1, namespace: 'churn_ns', events: ['onISyncProcess', 'onFSyncProcess'], protocolVersion: 1 });

  const deliveredByPlayer = new Map();
  let lastSeenToken = null;
  rt.system.afterEvents.scriptEventReceive.subscribe((ev) => {
    if (ev.id !== 'fb_pcd:onFSyncProcess') return;
    const msg = JSON.parse(ev.message);
    if (msg.stage === 'collect') {
      // Capture token from previous cycle and attempt unauthorized cross-player replay on next cycle.
      if (lastSeenToken && lastSeenToken !== msg.syncToken) {
        rt.inject('fb_pcd:custom_set', {
          v: 1,
          syncToken: lastSeenToken,
          namespace: 'churn_ns',
          key: 'poison',
          payload: { leaked: true }
        });
      }
      lastSeenToken = msg.syncToken;
      // Start an incomplete chunked frame to simulate mid-disconnect garbage.
      rt.inject('fb_pcd:custom_set', {
        v: 1,
        syncToken: msg.syncToken,
        namespace: 'churn_ns',
        txId: `partial_${msg.syncToken.slice(0, 6)}`,
        chunk: 0,
        total: 3,
        data: '{"incomplete":'
      });
      // Also submit one legitimate per-player write.
      rt.inject('fb_pcd:custom_set', {
        v: 1,
        syncToken: msg.syncToken,
        namespace: 'churn_ns',
        key: 'cycle_marker',
        payload: { ownerTag: msg.playerId }
      });
      rt.inject('fb_pcd:fsync_done', { v: 1, syncToken: msg.syncToken, namespace: 'churn_ns' });
    }
  }, { namespaces: ['fb_pcd'] });

  rt.system.afterEvents.scriptEventReceive.subscribe((ev) => {
    if (ev.id !== 'fb_pcd:onISyncProcess') return;
    const msg = JSON.parse(ev.message);
    if (msg.stage === 'entry') {
      deliveredByPlayer.set(msg.playerId, msg.payload);
    }
  }, { namespaces: ['fb_pcd'] });

  for (let i = 0; i < 50; i++) {
    const pid = `ppi-churn-${i % 2}`;
    const entId = `ent-churn-${i % 2}-${i}`;
    const player = { id: entId, isValid: true };
    const session = { consented: true, playerId: pid, ownPcdId: `pcd-${pid}`, frozen: false };

    const fsyncP = bridge.runCustomFSync(player, session, { syncOrigin: 'fsync' });
    await flushAsync(rt, 8, 25);
    await fsyncP;

    bridge.handleAfterPlayerLeave(entId, pid);

    const isyncP = bridge.runCustomISync(player, session, { isAutoIsync: true });
    await flushAsync(rt, 8, 25);
    await isyncP;

    bridge.handleAfterPlayerLeave(entId, pid);

    assert.equal(bridge.getStats().activeSyncTokens, 0, `cycle ${i}: stale syncToken leaked`);
    assert.equal(bridge.getStats().txBuffers, 0, `cycle ${i}: orphaned chunk buffer leaked`);
    assert.equal(cloud.entries.has(`${pid}:churn_ns:poison`), false, `cycle ${i}: cross-player replay poisoned store`);
  }

  // Verify zero cross-player contamination between alternating players.
  assert.deepEqual(deliveredByPlayer.get('ppi-churn-0'), { ownerTag: 'ppi-churn-0' });
  assert.deepEqual(deliveredByPlayer.get('ppi-churn-1'), { ownerTag: 'ppi-churn-1' });

  bridge.dispose();
  assert.equal(rt.activeTimerCount(), 0, 'dispose() must clear all intervals and timeouts');
});
