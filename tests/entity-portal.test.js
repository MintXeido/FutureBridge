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
  const src = path.join(ADDON_SCRIPTS, filename);
  const tmpMjs = path.join(os.tmpdir(), `fb-test-${path.basename(filename, '.js')}-${process.pid}-${Date.now()}.mjs`);
  fs.copyFileSync(src, tmpMjs);
  try {
    return await import(pathToFileURL(tmpMjs).href);
  } finally {
    fs.unlinkSync(tmpMjs);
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
