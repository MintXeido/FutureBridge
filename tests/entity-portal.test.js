'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ADDON_SCRIPTS = path.resolve(__dirname, '../addon/releases/functional/FutureBridge-Addon-1.121926.64/scripts');
const RP_TEXTS = path.resolve(__dirname, '../addon/releases/functional/FutureBridge-RP-1.121926.48/texts');

async function loadEsmScript(filename) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `fb-test-${process.pid}-`));
  try {
    fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ type: 'module' }));
    for (const file of ['entity-serialize.js', 'entity-spawn.js', 'entity-mode-b.js']) {
      const src = path.join(ADDON_SCRIPTS, file);
      if (fs.existsSync(src)) {
        fs.copyFileSync(src, path.join(tmpDir, file));
      }
    }
    return await import(pathToFileURL(path.join(tmpDir, filename)).href);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function makeFakeDim(overrideFn) {
  return {
    getBlock({ x, y, z }) {
      if (overrideFn) {
        const res = overrideFn(Math.floor(x), Math.floor(y), Math.floor(z));
        if (res) return res;
      }
      if (y < 64) return { typeId: 'minecraft:stone', isAir: false, isLiquid: false, isSolid: true };
      return { typeId: 'minecraft:air', isAir: true, isLiquid: false, isSolid: false };
    }
  };
}

test('entity-serialize enforces 32 KiB cap, batch cap 5, container depth <= 2, denylists, horse caveats, and zero raw XUID/username', async () => {
  const mod = await loadEsmScript('entity-serialize.js');

  assert.equal(mod.ENTITY_MAX_PAYLOAD_BYTES, 32768);
  assert.equal(mod.ENTITY_MAX_BATCH_SIZE, 5);
  assert.equal(mod.ENTITY_MAX_CONTAINER_DEPTH, 2);

  // Valid wolf companion with raw XUID/username injected — must be stripped completely
  const wolf = mod.serializeEntityForTransfer({
    typeId: 'minecraft:wolf',
    nameTag: 'Nova',
    health: 20,
    tamed: true,
    isSitting: false,
    xuid: '2535412345678901',
    username: 'RawPlayerName',
    ownerUsername: 'RawOwner',
    tags: ['friendly', 'fb_reserved', 'op:hack'],
    equipment: [{ typeId: 'minecraft:leather_horse_armor', amount: 1, playerXuid: '999999', gamertag: 'SecretTag' }],
    dynamicProperties: { nickname: 'good', fb_internal: 'strip', rawXuid: '12345' }
  });
  assert.equal(wolf.ok, true);
  assert.equal(wolf.entity.typeId, 'minecraft:wolf');
  assert.deepEqual(wolf.entity.tags, ['friendly']);
  assert.deepEqual(wolf.entity.dynamicProperties, { nickname: 'good' });
  const wolfJson = JSON.stringify(wolf.entity).toLowerCase();
  assert.ok(!wolfJson.includes('xuid'));
  assert.ok(!wolfJson.includes('rawplayername'));
  assert.ok(!wolfJson.includes('rawowner'));
  assert.ok(!wolfJson.includes('secrettag'));
  assert.equal(wolf.caveats, null);

  // Tier-0 hard-block denylist
  for (const blocked of ['minecraft:wither', 'minecraft:ender_dragon', 'minecraft:tnt', 'minecraft:arrow', 'minecraft:player', 'futurebridge:sec_proxy', 'futurebridge:custom']) {
    const res = mod.serializeEntityForTransfer({ typeId: blocked });
    assert.equal(res.ok, false, `Expected ${blocked} to be hard-blocked`);
    assert.equal(res.error, 'entity_type_hard_blocked');
  }

  // Default denylist blocks minecraft:villager_v2
  const villager = mod.serializeEntityForTransfer({ typeId: 'minecraft:villager_v2' });
  assert.equal(villager.ok, false);
  assert.equal(villager.error, 'entity_type_denied');

  // Horse/mount caveat metadata
  const horse = mod.serializeEntityForTransfer({ typeId: 'minecraft:horse', isSaddled: true, tamed: true });
  assert.equal(horse.ok, true);
  assert.equal(horse.caveats?.horseSpeedJumpCaveat, true);
  assert.equal(horse.entity.caveats?.horseSpeedJumpCaveat, true);

  // Container recursion <= 2 passes; depth 3 rejected
  const depth2Ok = mod.serializeEntityForTransfer({
    typeId: 'minecraft:donkey',
    isChested: true,
    inventoryItems: [{ typeId: 'minecraft:shulker_box', items: [{ typeId: 'minecraft:diamond', amount: 4 }] }]
  });
  assert.equal(depth2Ok.ok, true);

  const depth3Fail = mod.serializeEntityForTransfer({
    typeId: 'minecraft:donkey',
    isChested: true,
    inventoryItems: [{
      typeId: 'minecraft:shulker_box',
      items: [{ typeId: 'minecraft:bundle', items: [{ typeId: 'minecraft:apple', amount: 1 }] }]
    }]
  });
  assert.equal(depth3Fail.ok, false);
  assert.equal(depth3Fail.error, 'payload_depth_exceeded');

  // 32 KiB payload cap
  const oversized = mod.serializeEntityForTransfer({
    typeId: 'minecraft:llama',
    equipment: [{ typeId: 'minecraft:written_book', lore: ['x'.repeat(40000)] }]
  });
  assert.equal(oversized.ok, false);
  assert.equal(oversized.error, 'entity_payload_too_large');

  // Batch cap 5
  const five = mod.validateEntityBatch(Array.from({ length: 5 }, (_, i) => ({ typeId: 'minecraft:wolf', nameTag: `W${i}` })));
  assert.equal(five.ok, true);
  assert.equal(five.serialized.length, 5);
  const six = mod.validateEntityBatch(Array.from({ length: 6 }, (_, i) => ({ typeId: 'minecraft:wolf', nameTag: `W${i}` })));
  assert.equal(six.ok, false);
  assert.equal(six.error, 'batch_limit_exceeded');

  // 200-ID bounded fb_spawned_transfers pruning & deduplication
  const many = Array.from({ length: 250 }, (_, i) => `tx-${i}`);
  many.push('tx-249');
  const pruned = mod.pruneSpawnedTransferJournal(many, 200);
  assert.equal(pruned.length, 200);
  assert.equal(pruned[pruned.length - 1], 'tx-249');
  assert.equal(pruned[0], 'tx-50');
});

test('entity-spawn solves safe exits across 4x5 and 23x23 portals with anti-suffocation checks', async () => {
  const mod = await loadEsmScript('entity-spawn.js');

  // Standard 4x5 portal on X axis
  const smallPortal = { originX: 0, originY: 63, originZ: 0, width: 4, height: 5, axis: 'x' };
  const dimOpen = makeFakeDim();
  const exitSmall = mod.findSafeEntityExit(dimOpen, smallPortal, { typeId: 'minecraft:wolf' });
  assert.equal(exitSmall.safe, true);
  assert.equal(mod.isPointInPortalAabb(exitSmall, smallPortal), false);

  // Max 23x23 portal on Z axis with horse footprint
  const largePortal = { originX: 10, originY: 63, originZ: 10, width: 23, height: 23, axis: 'z' };
  const exitLarge = mod.findSafeEntityExit(dimOpen, largePortal, { typeId: 'minecraft:horse' });
  assert.equal(exitLarge.safe, true);
  assert.equal(mod.isPointInPortalAabb(exitLarge, largePortal), false);

  // Anti-suffocation: block +X side with solid stone walls and lava floor; solver must pick -X side
  const dimHazardOneSide = makeFakeDim((x, y) => {
    if (x > 10 && y >= 64) return { typeId: 'minecraft:stone', isAir: false, isLiquid: false, isSolid: true };
    if (x > 10 && y === 63) return { typeId: 'minecraft:lava', isAir: false, isLiquid: true, isSolid: false };
    return null;
  });
  const exitSafeSide = mod.findSafeEntityExit(dimHazardOneSide, largePortal, { typeId: 'minecraft:wolf' });
  assert.equal(exitSafeSide.safe, true);
  assert.ok(exitSafeSide.x < 10, `Expected solver to choose -X safe side, got x=${exitSafeSide.x}`);

  // Completely enclosed portal must report safe: false so caller quarantines
  const dimBoxed = makeFakeDim((_x, y) => {
    if (y >= 64) return { typeId: 'minecraft:obsidian', isAir: false, isLiquid: false, isSolid: true };
    return null;
  });
  const exitBlocked = mod.findSafeEntityExit(dimBoxed, smallPortal, { typeId: 'minecraft:horse' });
  assert.equal(exitBlocked.safe, false);
  assert.equal(exitBlocked.reason, 'no_safe_exit');
});

test('experimental feature gate defaults OFF fail-closed and main.js obeys safety invariants', async () => {
  const mod = await loadEsmScript('entity-serialize.js');
  assert.equal(mod.isEntityTransferFeatureEnabled(undefined, { enabled: true }), false);
  assert.equal(mod.isEntityTransferFeatureEnabled({ entityPortalSync: false }, { enabled: true }), false);
  assert.equal(mod.isEntityTransferFeatureEnabled({ entityPortalSync: true }, { enabled: false }), false);
  assert.equal(mod.isEntityTransferFeatureEnabled({ entityPortalSync: true }, undefined), false);
  assert.equal(mod.isEntityTransferFeatureEnabled({ entityPortalSync: true }, { enabled: true }), true);

  const mainJs = fs.readFileSync(path.join(ADDON_SCRIPTS, 'main.js'), 'utf8');
  assert.ok(mainJs.includes('let experimentalFeaturesCached = { entityPortalSync: false, customPcdEntries: false };'));
  assert.ok(mainJs.includes('fb_pending_commits'));
  assert.ok(mainJs.includes('fb_spawned_transfers'));
  assert.ok(mainJs.includes('fb_portal_must_exit'));
  assert.ok(mainJs.includes('/v1/sten/settings/experimental'));
  assert.ok(mainJs.includes('/v1/entities/stage'));
  assert.ok(mainJs.includes('/v1/entities/commit'));
  assert.ok(mainJs.includes('/v1/entities/cancel'));
  assert.ok(mainJs.includes('/v1/entities/rollback'));
  assert.ok(mainJs.includes('ent.remove();'));
  const mainCodeNoComments = mainJs.replace(/^\s*\/\/.*$/gm, '');
  assert.ok(!mainCodeNoComments.includes('.kill('), 'Must never use entity.kill()');
  assert.ok(!mainJs.includes('// /futurebridge:pendashboard'));
  assert.ok(!mainJs.includes('// /futurebridge:stendashboard'));
});

test('all 29 Bedrock RP .lang files have identical line counts and new entity/experimental keys', () => {
  const files = fs.readdirSync(RP_TEXTS).filter(f => f.endsWith('.lang')).sort();
  assert.equal(files.length, 29);
  const lineCounts = new Set();
  for (const f of files) {
    const content = fs.readFileSync(path.join(RP_TEXTS, f), 'utf8');
    lineCounts.add(content.split('\n').length);
    assert.ok(content.includes('fb.entity.companions_btn='));
    assert.ok(content.includes('fb.entity.rollback_btn=Recover %1$s'));
    assert.ok(content.includes('fb.sten.exp_entity_status=Entity Portal Sync (FB122526-1226): %1$s'));
    assert.ok(content.includes('fb.entity.horse_caveat='));
  }
  assert.equal(lineCounts.size, 1, `Expected identical line counts across 29 locales, got ${[...lineCounts]}`);
});

test('Stage 3 polish: PORTAL_ARRIVAL_GRACE_MS === 15000, equipment routed through sanitizeContainerItems, owner check before claim', async () => {
  const serMod = await loadEsmScript('entity-serialize.js');

  // Equipment routed through sanitizeContainerItems: nested depth > 2 rejected
  const badEquipDepth = serMod.serializeEntityForTransfer({
    typeId: 'minecraft:horse',
    equipment: [{
      typeId: 'minecraft:shulker_box',
      items: [{
        typeId: 'minecraft:bundle',
        items: [{ typeId: 'minecraft:diamond', amount: 1 }]
      }]
    }]
  });
  assert.equal(badEquipDepth.ok, false);
  assert.equal(badEquipDepth.error, 'payload_depth_exceeded');

  // Equipment invalid stack size rejected
  const badEquipAmount = serMod.serializeEntityForTransfer({
    typeId: 'minecraft:wolf',
    equipment: [{ typeId: 'minecraft:leather_horse_armor', amount: 99 }]
  });
  assert.equal(badEquipAmount.ok, false);
  assert.equal(badEquipAmount.error, 'container_limit_exceeded');

  // Equipment raw identifiers stripped and amount normalized
  const goodEquip = serMod.serializeEntityForTransfer({
    typeId: 'minecraft:wolf',
    equipment: [{ typeId: 'minecraft:iron_horse_armor', count: 1, xuid: '123456', username: 'HiddenName' }]
  });
  assert.equal(goodEquip.ok, true);
  assert.equal(goodEquip.entity.equipment[0].amount, 1);
  assert.equal(JSON.stringify(goodEquip.entity).toLowerCase().includes('hiddenname'), false);
  assert.equal(JSON.stringify(goodEquip.entity).toLowerCase().includes('xuid'), false);

  // main.js Stage 3 polish assertions
  const mainJs = fs.readFileSync(path.join(ADDON_SCRIPTS, 'main.js'), 'utf8');
  assert.ok(mainJs.includes('const PORTAL_ARRIVAL_GRACE_MS = 15000;'), 'PORTAL_ARRIVAL_GRACE_MS must be 15000');

  // Owner presence check must appear ahead of POST /v1/entities/claim in pollAndSpawnIncomingEntities
  const pollIdx = mainJs.indexOf('async function pollAndSpawnIncomingEntities()');
  assert.ok(pollIdx > 0);
  const pollSlice = mainJs.slice(pollIdx);
  const presenceCheckIdx = pollSlice.indexOf('evaluateOwnerPresence(item, onlinePlayerIds)');
  const claimIdx = pollSlice.indexOf("'/v1/entities/claim'");
  assert.ok(presenceCheckIdx > 0 && claimIdx > 0 && presenceCheckIdx < claimIdx, 'Owner presence check must precede POST /v1/entities/claim');

  // Zero tickingarea usage in executable code
  const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const modeBJs = fs.readFileSync(path.join(ADDON_SCRIPTS, 'entity-mode-b.js'), 'utf8');
  assert.ok(!stripComments(mainJs).includes('tickingarea'), 'Must not create permanent tickingareas in main.js');
  assert.ok(!stripComments(modeBJs).includes('tickingarea'), 'Must not create permanent tickingareas in entity-mode-b.js');

  // /pen quarantined self-rollback stays reachable regardless of feature flag
  const companionsIdx = mainJs.indexOf('async function openMyCompanionsMenu(player, session)');
  assert.ok(companionsIdx > 0);
  const companionsSlice = mainJs.slice(companionsIdx, companionsIdx + 400);
  assert.ok(!companionsSlice.includes('if (!isEntityTransferFeatureEnabled'), 'openMyCompanionsMenu must remain reachable when feature gate is OFF');
});

test('Stage 5 Mode B: fail-closed gate, 3.0s dwell scanner, Tier-0/denylist, and maxBatch 5', async () => {
  const mod = await loadEsmScript('entity-mode-b.js');

  assert.equal(mod.MODE_B_DWELL_MS, 3000);
  assert.equal(mod.MODE_B_MAX_BATCH_SIZE, 5);

  // Fail-closed gate checks
  assert.equal(mod.isModeBEntityTransferEnabled({ entityPortalSync: false }, { enabled: true, mode: 'all_allowed' }), false);
  assert.equal(mod.isModeBEntityTransferEnabled({ entityPortalSync: true }, { enabled: true, mode: 'companions_only' }), false);
  assert.equal(mod.isModeBEntityTransferEnabled({ entityPortalSync: true }, { enabled: false, mode: 'all_allowed' }), false);
  assert.equal(mod.isModeBEntityTransferEnabled(undefined, { enabled: true, mode: 'all_allowed' }), false);
  assert.equal(mod.isModeBEntityTransferEnabled({ entityPortalSync: true }, { enabled: true, mode: 'all_allowed' }), true);

  const portal = { portalId: 'p1', active: true, dimensionId: 'minecraft:overworld', originX: 0, originY: 63, originZ: 0, width: 4, height: 5, axis: 'x' };
  const inside = { x: 1.5, y: 64, z: 0.5 };
  const outside = { x: 20, y: 64, z: 20 };

  const tracker = mod.createModeBDwellTracker({ dwellMs: 3000 });
  const mobs = [
    { id: 'c1', typeId: 'minecraft:cow', location: inside },
    { id: 'c2', typeId: 'minecraft:sheep', location: inside },
    { id: 'c3', typeId: 'minecraft:pig', location: inside },
    { id: 'c4', typeId: 'minecraft:chicken', location: inside },
    { id: 'c5', typeId: 'minecraft:rabbit', location: inside },
    { id: 'c6', typeId: 'minecraft:goat', location: inside },
    { id: 't0', typeId: 'minecraft:wither', location: inside },
    { id: 'v1', typeId: 'minecraft:villager_v2', location: inside },
    { id: 'out1', typeId: 'minecraft:cow', location: outside },
    { id: 'pet-off', typeId: 'minecraft:wolf', location: inside, isTamed: true, ownerPlayerId: 'owner-offline' },
    { id: 'pet-on', typeId: 'minecraft:wolf', location: inside, isTamed: true, isOwned: true, ownerPlayerId: 'owner-online' },
    { id: 'pet-owner-only', typeId: 'minecraft:cat', location: inside, ownerPlayerId: 'owner-online' },
    { id: 'pet-tamed-no-owner', typeId: 'minecraft:parrot', location: inside, isTamed: true, ownerPlayerId: null }
  ];

  // Gate OFF: entityPortalSync false
  assert.deepEqual(tracker.updateAndGetReady(mobs, portal, {
    nowMs: 1000,
    experimentalFeatures: { entityPortalSync: false },
    policy: { enabled: true, mode: 'all_allowed' }
  }), []);

  // Gate OFF: mode companions_only
  assert.deepEqual(tracker.updateAndGetReady(mobs, portal, {
    nowMs: 1000,
    experimentalFeatures: { entityPortalSync: true },
    policy: { enabled: true, mode: 'companions_only' }
  }), []);

  // Gate ON at t=1000: starts dwell tracking, returns empty (under-dwell)
  const expOn = { entityPortalSync: true };
  const polOn = { enabled: true, mode: 'all_allowed', maxBatchSize: 5 };
  const onlineOwners = new Set(['owner-online']);
  assert.deepEqual(tracker.updateAndGetReady(mobs, portal, { nowMs: 1000, experimentalFeatures: expOn, policy: polOn, onlinePlayerIds: onlineOwners }), []);

  // At t=3999 (2999ms): still under dwell
  assert.deepEqual(tracker.updateAndGetReady(mobs, portal, { nowMs: 3999, experimentalFeatures: expOn, policy: polOn, onlinePlayerIds: onlineOwners }), []);

  // At t=4000 (3000ms): eligible, Tier-0/villager/ALL tamed+owned pets (even online) excluded, capped at maxBatch=5
  const ready = tracker.updateAndGetReady(mobs, portal, { nowMs: 4000, experimentalFeatures: expOn, policy: polOn, onlinePlayerIds: onlineOwners });
  assert.equal(ready.length, 5);
  const readyIds = ready.map(r => r.id);
  assert.ok(!readyIds.includes('t0'));
  assert.ok(!readyIds.includes('v1'));
  assert.ok(!readyIds.includes('out1'));
  assert.ok(!readyIds.includes('pet-off'));
  assert.ok(!readyIds.includes('pet-on'));
  assert.ok(!readyIds.includes('pet-owner-only'));
  assert.ok(!readyIds.includes('pet-tamed-no-owner'));
});

test('Stage 5 Mode B: hybrid queue-until-loaded holds unloaded chunks, spawns loaded, bounds FIFO and TTL', async () => {
  const mod = await loadEsmScript('entity-mode-b.js');

  const q = mod.createChunkLoadSpawnQueue({ maxSize: 3, ttlMs: 10000 });
  const loadedDim = makeFakeDim();
  const unloadedDim = {
    getBlock() {
      throw new Error('Chunk not loaded');
    }
  };

  assert.equal(mod.isChunkLoadedAt(loadedDim, { x: 0, y: 64, z: 0 }), true);
  assert.equal(mod.isChunkLoadedAt(unloadedDim, { x: 0, y: 64, z: 0 }), false);

  // Enqueue 4 entries into maxSize=3 queue -> oldest evicted cleanly
  const e1 = q.enqueue({ transferId: 't1', payload: { typeId: 'minecraft:cow' }, isLoaded: false }, 1000);
  const e2 = q.enqueue({ transferId: 't2', payload: { typeId: 'minecraft:pig' }, isLoaded: true }, 1100);
  const e3 = q.enqueue({ transferId: 't3', payload: { typeId: 'minecraft:sheep' }, isLoaded: false }, 1200);
  assert.equal(e1.evicted, null);
  assert.equal(e2.evicted, null);
  assert.equal(e3.evicted, null);
  const e4 = q.enqueue({ transferId: 't4', payload: { typeId: 'minecraft:goat' }, isLoaded: true }, 1300);
  assert.equal(e4.evicted?.transferId, 't1');
  assert.equal(q.size(), 3);

  // Drain: t2 and t4 spawn & dequeue; t3 held because unloaded
  const spawnedIds = [];
  const res1 = await q.drainLoaded({
    nowMs: 2000,
    resolveDimension: (entry) => entry.isLoaded ? loadedDim : unloadedDim,
    resolveLocation: () => ({ x: 0, y: 64, z: 0 }),
    onSpawn: async (entry) => {
      spawnedIds.push(entry.transferId);
      return { ok: true };
    }
  });
  assert.deepEqual(spawnedIds.sort(), ['t2', 't4']);
  assert.equal(res1.held, 1);
  assert.equal(res1.remaining, 1);
  assert.equal(q.has('t3'), true);

  // TTL expiry evicts t3 cleanly
  const res2 = await q.drainLoaded({
    nowMs: 20000,
    resolveDimension: () => unloadedDim,
    resolveLocation: () => ({ x: 0, y: 64, z: 0 }),
    onSpawn: async () => ({ ok: true })
  });
  assert.equal(res2.expired.length, 1);
  assert.equal(res2.expired[0].transferId, 't3');
  assert.equal(res2.remaining, 0);
});

test('Stage 5 Mode B: composite vehicle passenger handling and offline-owner pet hold policy', async () => {
  const mod = await loadEsmScript('entity-mode-b.js');

  // Boat with 2 passengers succeeds and deduplicates repeated passenger
  const boatGroup = mod.buildCompositeVehicleGroup(
    { id: 'boat-1', typeId: 'minecraft:boat' },
    [
      { id: 'p-1', typeId: 'minecraft:cow', nameTag: 'Bessie' },
      { id: 'p-1', typeId: 'minecraft:cow', nameTag: 'Bessie' },
      { id: 'p-2', typeId: 'minecraft:sheep', nameTag: 'Woolly' }
    ],
    { policy: { mode: 'all_allowed' }, groupId: 'g-boat' }
  );
  assert.equal(boatGroup.ok, true);
  assert.equal(boatGroup.count, 3);
  assert.equal(boatGroup.members[0].entity.compositeGroup.role, 'vehicle');
  assert.equal(boatGroup.members[0].entity.compositeGroup.passengerCount, 2);
  assert.equal(boatGroup.members[1].entity.compositeGroup.role, 'passenger');
  assert.equal(boatGroup.members[1].entity.compositeGroup.seatIndex, 0);
  assert.equal(boatGroup.members[2].entity.compositeGroup.seatIndex, 1);

  // Minecart with camel/mobs exceeding maxBatch 5 fails atomically (never drops passengers)
  const tooMany = mod.buildCompositeVehicleGroup(
    { id: 'cart-1', typeId: 'minecraft:minecart' },
    [
      { id: 'r1', typeId: 'minecraft:cow' },
      { id: 'r2', typeId: 'minecraft:cow' },
      { id: 'r3', typeId: 'minecraft:cow' },
      { id: 'r4', typeId: 'minecraft:cow' },
      { id: 'r5', typeId: 'minecraft:cow' }
    ],
    { policy: { mode: 'all_allowed' }, maxBatch: 5 }
  );
  assert.equal(tooMany.ok, false);
  assert.equal(tooMany.error, 'composite_batch_limit_exceeded');

  // Camel with player passenger rejected in unattended mode
  const playerRider = mod.buildCompositeVehicleGroup(
    { id: 'camel-1', typeId: 'minecraft:camel' },
    [{ id: 'pl-1', typeId: 'minecraft:player' }],
    { policy: { mode: 'all_allowed' } }
  );
  assert.equal(playerRider.ok, false);
  assert.equal(playerRider.error, 'player_passenger_present');

  // Oversized passenger fails 32 KiB cap atomically
  const bigRider = mod.buildCompositeVehicleGroup(
    { id: 'boat-2', typeId: 'minecraft:chest_boat' },
    [{ id: 'r-big', typeId: 'minecraft:llama', equipment: [{ typeId: 'minecraft:written_book', lore: ['y'.repeat(40000)] }] }],
    { policy: { mode: 'all_allowed' } }
  );
  assert.equal(bigRider.ok, false);
  assert.equal(bigRider.error, 'entity_payload_too_large');

  // Offline-owner pet hold policy
  const online = new Set(['player-a']);
  assert.equal(mod.evaluateOwnerPresence({ ownerPlayerId: 'player-a' }, online).action, 'allow_owned');
  assert.equal(mod.evaluateOwnerPresence({ ownerPlayerId: 'player-b' }, online).action, 'hold_offline_owner');
  assert.equal(mod.evaluateOwnerPresence({ ownerPlayerId: null }, online).action, 'allow_unattended');

  // Cycle 1 security fix: composite vehicle carrying any tamed/owned passenger is atomically rejected
  for (const petRider of [
    { id: 'pet-1', typeId: 'minecraft:wolf', isTamed: true, isOwned: true, ownerPlayerId: 'player-a' },
    { id: 'pet-2', typeId: 'minecraft:cat', isTamed: true, ownerPlayerId: null },
    { id: 'pet-3', typeId: 'minecraft:parrot', isOwned: true },
    { id: 'pet-4', typeId: 'minecraft:wolf', ownerPlayerId: 'player-b' }
  ]) {
    const heldGroup = mod.buildCompositeVehicleGroup(
      { id: 'boat-pet', typeId: 'minecraft:boat' },
      [{ id: 'wild-1', typeId: 'minecraft:sheep' }, petRider],
      { policy: { mode: 'all_allowed' } }
    );
    assert.equal(heldGroup.ok, false, `Expected vehicle with ${petRider.id} to be rejected`);
    assert.equal(heldGroup.error, 'tamed_passenger_held');
    assert.equal(heldGroup.reason, 'tamed_passenger_held');
  }

  // Verify main.js passenger tameable inspection and Low hardening invariants
  const mainJs = fs.readFileSync(path.join(ADDON_SCRIPTS, 'main.js'), 'utf8');
  assert.ok(mainJs.includes('const rTameable = r.getComponent("minecraft:tameable");'), 'Must inspect minecraft:tameable on vehicle passengers');
  assert.ok(mainJs.includes('reason: "mode_b_gate_disabled"'), 'drainModeBSpawnQueue must release unattended entries when Mode B gate is downgraded');
  assert.ok(mainJs.includes('removedTransferIds'), 'scanAndStageModeBEntities must commit only transferIds whose ent.remove() succeeded');
});
