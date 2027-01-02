'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  PORTAL_MIN_WIDTH,
  PORTAL_MAX_WIDTH,
  PORTAL_MIN_HEIGHT,
  PORTAL_MAX_HEIGHT,
  PORTAL_DEFAULT_WIDTH,
  PORTAL_DEFAULT_HEIGHT,
  ENTITY_MAX_REQUEST_BYTES,
  TIER0_HARD_BLOCKED_ENTITIES,
  DEFAULT_ENTITY_TRANSFER_POLICY,
  isTier0HardBlocked,
  normalizeEntityTransferPolicy,
  evaluateEntityTransferPolicy,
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
} = require('../api/api/src/portal-policy');
const { readJson } = require('../api/api/src/http-utils');
const { EventEmitter } = require('node:events');

function createMockPortalConn({ portals = [], servers = [] } = {}) {
  const state = {
    portals: portals.map(p => ({ ...p })),
    servers: servers.map(s => ({ ...s }))
  };
  return {
    state,
    async execute(sql, params = []) {
      if (sql.startsWith('SELECT portal_id, server_id, target_server_id FROM fb_portals WHERE pattern_key=?')) {
        const [pairKey] = params;
        return [state.portals.filter(p => p.pattern_key === pairKey).map(p => ({ ...p }))];
      }
      if (sql.startsWith('SELECT server_id, status, auth_token_hash FROM fb_sten_servers WHERE server_id IN (?, ?)')) {
        const [a, b] = params;
        return [state.servers.filter(s => s.server_id === a || s.server_id === b).map(s => ({ ...s }))];
      }
      if (sql.startsWith('UPDATE fb_portals SET active=1, color_key=? WHERE pattern_key=?')) {
        const [colorKey, pairKey] = params;
        for (const p of state.portals) {
          if (p.pattern_key === pairKey) {
            p.active = 1;
            p.color_key = colorKey;
          }
        }
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('UPDATE fb_portals SET active=0, color_key=? WHERE pattern_key=?')) {
        const [colorKey, pairKey] = params;
        for (const p of state.portals) {
          if (p.pattern_key === pairKey) {
            p.active = 0;
            p.color_key = colorKey;
          }
        }
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('SELECT DISTINCT server_id, target_server_id FROM fb_portals WHERE server_id=? OR target_server_id=?')) {
        const [sid] = params;
        const rows = state.portals
          .filter(p => p.server_id === sid || p.target_server_id === sid)
          .map(p => ({ server_id: p.server_id, target_server_id: p.target_server_id }));
        return [rows];
      }
      if (sql.startsWith('UPDATE fb_portals SET active=0 WHERE server_id=? OR target_server_id=?')) {
        const [sid] = params;
        for (const p of state.portals) {
          if (p.server_id === sid || p.target_server_id === sid) p.active = 0;
        }
        return [{ affectedRows: 1 }];
      }
      throw new Error(`Unexpected SQL in mock: ${sql}`);
    }
  };
}

test('isServerActivelyEnrolled rejects null auth_token_hash, suspended, and pending_approval', () => {
  assert.equal(isServerActivelyEnrolled({ server_id: 'HubServer', status: 'online', auth_token_hash: 'abc123' }), true);
  assert.equal(isServerActivelyEnrolled({ server_id: 'HubServer', status: 'offline', auth_token_hash: 'abc123' }), true);
  assert.equal(isServerActivelyEnrolled({ server_id: 'HubServer', status: 'registered', auth_token_hash: 'abc123' }), true);
  assert.equal(isServerActivelyEnrolled({ server_id: 'HubServer', status: 'online', auth_token_hash: null }), false);
  assert.equal(isServerActivelyEnrolled({ server_id: 'HubServer', status: 'suspended', auth_token_hash: 'abc123' }), false);
  assert.equal(isServerActivelyEnrolled({ server_id: 'HubServer', status: 'pending_approval', auth_token_hash: 'abc123' }), false);
  assert.equal(isServerActivelyEnrolled(null), false);
});

test('recalculatePortalPair activates only when both endpoints and both enrolled servers exist (#3, #26)', async () => {
  const pairKey = portalPairKey('HubServer', 'SurvivalServer');
  const conn = createMockPortalConn({
    servers: [
      { server_id: 'HubServer', status: 'online', auth_token_hash: 'hash-a' },
      { server_id: 'SurvivalServer', status: 'online', auth_token_hash: 'hash-b' }
    ],
    portals: [
      { portal_id: 'p1', pattern_key: pairKey, server_id: 'HubServer', target_server_id: 'SurvivalServer', active: 0 },
      { portal_id: 'p2', pattern_key: pairKey, server_id: 'SurvivalServer', target_server_id: 'HubServer', active: 0 }
    ]
  });

  // Both enrolled and paired -> active
  const activeRes = await recalculatePortalPair(conn, 'HubServer', 'SurvivalServer');
  assert.equal(activeRes.active, true);
  assert.equal(activeRes.status, 'active');
  assert.equal(conn.state.portals.every(p => p.active === 1), true);

  // Peer portal broken -> pending_pair and remaining portal deactivated (#3)
  conn.state.portals = conn.state.portals.filter(p => p.portal_id === 'p1');
  const brokenRes = await recalculatePortalPair(conn, 'HubServer', 'SurvivalServer');
  assert.equal(brokenRes.active, false);
  assert.equal(brokenRes.status, 'pending_pair');
  assert.equal(conn.state.portals[0].active, 0);

  // Restore peer portal, then deregister SurvivalServer (auth_token_hash = null) -> server_unavailable (#26)
  conn.state.portals.push({ portal_id: 'p2', pattern_key: pairKey, server_id: 'SurvivalServer', target_server_id: 'HubServer', active: 1 });
  conn.state.servers[1].auth_token_hash = null;
  const revokedRes = await recalculatePortalPair(conn, 'HubServer', 'SurvivalServer');
  assert.equal(revokedRes.active, false);
  assert.equal(revokedRes.status, 'server_unavailable');
  assert.equal(conn.state.portals.every(p => p.active === 0), true);

  // Suspended server -> server_unavailable (#26)
  conn.state.servers[1].auth_token_hash = 'hash-b';
  conn.state.servers[1].status = 'suspended';
  const suspendedRes = await recalculatePortalPair(conn, 'HubServer', 'SurvivalServer');
  assert.equal(suspendedRes.active, false);
  assert.equal(suspendedRes.status, 'server_unavailable');
});

test('deactivatePortalsForServer deactivates portals, recalculates affected pairs, and bumps portalVersion (#26)', async () => {
  const pairKey = portalPairKey('HubServer', 'SurvivalServer');
  const conn = createMockPortalConn({
    servers: [
      { server_id: 'HubServer', status: 'online', auth_token_hash: 'hash-a' },
      { server_id: 'SurvivalServer', status: 'offline', auth_token_hash: null }
    ],
    portals: [
      { portal_id: 'p1', pattern_key: pairKey, server_id: 'HubServer', target_server_id: 'SurvivalServer', active: 1 },
      { portal_id: 'p2', pattern_key: pairKey, server_id: 'SurvivalServer', target_server_id: 'HubServer', active: 1 }
    ]
  });

  let version = 1;
  const out = await deactivatePortalsForServer(conn, 'SurvivalServer', () => { version++; });
  assert.equal(out.affectedPairs, 1);
  assert.equal(version, 2);
  assert.equal(conn.state.portals.every(p => p.active === 0), true);
});

test('evaluatePortalList enforces portalsEnabled, flowBlocked, and targetEnrolled (#3, #26)', () => {
  const pairAB = portalPairKey('HubServer', 'SurvivalServer');
  const pairAC = portalPairKey('HubServer', 'CreativeServer');
  const rows = [
    { portalId: 'p1', pairKey: pairAB, targetServerId: 'SurvivalServer', active: 1 },
    { portalId: 'p2', pairKey: pairAC, targetServerId: 'CreativeServer', active: 1 }
  ];

  // Normal active when enrolled and not blocked
  const ok = evaluatePortalList(rows, {
    portalsEnabled: true,
    blockedPairs: [],
    enrolledServerIds: new Set(['SurvivalServer', 'CreativeServer'])
  });
  assert.equal(ok[0].active, true);
  assert.equal(ok[1].active, true);

  // Pair flow blocked -> active=false
  const blocked = evaluatePortalList(rows, {
    portalsEnabled: true,
    blockedPairs: [pairAB],
    enrolledServerIds: new Set(['SurvivalServer', 'CreativeServer'])
  });
  assert.equal(blocked[0].active, false);
  assert.equal(blocked[0].flowBlocked, true);
  assert.equal(blocked[1].active, true);

  // Global portalsEnabled=false -> all active=false
  const globalOff = evaluatePortalList(rows, {
    portalsEnabled: false,
    blockedPairs: [],
    enrolledServerIds: new Set(['SurvivalServer', 'CreativeServer'])
  });
  assert.equal(globalOff.every(p => p.active === false && p.flowBlocked === true), true);

  // Target server deregistered (absent from enrolledServerIds) -> active=false
  const deregistered = evaluatePortalList(rows, {
    portalsEnabled: true,
    blockedPairs: [],
    enrolledServerIds: new Set(['CreativeServer'])
  });
  assert.equal(deregistered[0].active, false);
  assert.equal(deregistered[0].targetEnrolled, false);
  assert.equal(deregistered[1].active, true);
  assert.equal(deregistered[1].targetEnrolled, true);
});

test('resolveConsentJoinPolicies resolves newcomer policy cleanly without homeJoinOnly/lastSessionJoin conflict (#2)', () => {
  const home = { serverId: 'HubServer', serverName: 'Hub Server', status: 'online' };
  const newcomer = resolveConsentJoinPolicies({
    playerId: null,
    mandatoryConsent: false,
    presence: null,
    homeJoinOnly: true,
    lastSessionJoin: true,
    forceNewcomersHome: true,
    homeServer: home
  });
  assert.equal(newcomer.isNewcomer, true);
  assert.equal(newcomer.lastServerId, null);
  assert.equal(newcomer.lastPosition, null);
  assert.equal(newcomer.lastSessionJoin, true);
  assert.equal(newcomer.homeJoinOnly, false);
  assert.equal(newcomer.forceNewcomersHome, true);
  assert.deepEqual(newcomer.homeServer, home);

  const returning = resolveConsentJoinPolicies({
    playerId: '7d839e7c-7c37-47b0-9ed0-1fce6e9d07c2',
    mandatoryConsent: true,
    presence: { lastServerId: 'SurvivalServer', lastPosition: { dimensionId: 'minecraft:overworld', x: 1, y: 64, z: 2 } },
    homeJoinOnly: false,
    lastSessionJoin: true,
    forceNewcomersHome: true,
    homeServer: home
  });
  assert.equal(returning.isNewcomer, false);
  assert.equal(returning.lastServerId, 'SurvivalServer');
});

test('evaluateLastSessionRedirect never redirects newcomers and handles deregistered targets cleanly (#2)', () => {
  const home = { serverId: 'HubServer', serverName: 'Hub Server', status: 'online' };

  // Newcomer (no lastServerId) joining secondary server with Last Session Join + Force Newcomers Home
  const newcomerRes = evaluateLastSessionRedirect({
    serverId: 'SurvivalServer',
    lastSessionJoin: true,
    forceNewcomersHome: true,
    presence: { lastServerId: null, lastPosition: null },
    targetServer: null,
    homeServer: home
  });
  assert.equal(newcomerRes.status, 200);
  assert.equal(newcomerRes.body.redirect, false);
  assert.equal(newcomerRes.body.reason, 'newcomer_no_last_session');
  assert.equal(newcomerRes.body.isNewcomer, true);
  assert.equal(newcomerRes.body.forceNewcomersHome, true);

  // Deregistered target server (auth_token_hash=null) -> redirect:false without 409 lock-out
  const deregRes = evaluateLastSessionRedirect({
    serverId: 'HubServer',
    lastSessionJoin: true,
    forceNewcomersHome: true,
    presence: { lastServerId: 'SurvivalServer' },
    targetServer: { serverId: 'SurvivalServer', serverName: 'Survival', status: 'offline', auth_token_hash: null, transferHost: '1.2.3.4', transferPort: 19132 },
    homeServer: home
  });
  assert.equal(deregRes.status, 200);
  assert.equal(deregRes.body.redirect, false);
  assert.equal(deregRes.body.reason, 'target_deregistered');

  // Actively enrolled but offline target -> 409 target_offline
  const offlineRes = evaluateLastSessionRedirect({
    serverId: 'HubServer',
    lastSessionJoin: true,
    forceNewcomersHome: true,
    presence: { lastServerId: 'SurvivalServer' },
    targetServer: { serverId: 'SurvivalServer', serverName: 'Survival', status: 'offline', auth_token_hash: 'hash-b', transferHost: '1.2.3.4', transferPort: 19132 },
    homeServer: home
  });
  assert.equal(offlineRes.status, 409);
  assert.equal(offlineRes.body.error, 'target_offline');

  // Actively enrolled, online target with endpoint -> queues arrival redirect
  const okRes = evaluateLastSessionRedirect({
    serverId: 'HubServer',
    lastSessionJoin: true,
    forceNewcomersHome: true,
    presence: { lastServerId: 'SurvivalServer' },
    targetServer: { serverId: 'SurvivalServer', serverName: 'Survival', status: 'online', auth_token_hash: 'hash-b', transferHost: '1.2.3.4', transferPort: 19132 },
    homeServer: home
  });
  assert.equal(okRes.status, 200);
  assert.equal(okRes.shouldQueueArrival, true);
  assert.equal(okRes.server.serverId, 'SurvivalServer');
});

test('validatePortalDimensions enforces 4x5..23x23 bounds, defaults undefined, and rejects invalid inputs (#14)', () => {
  assert.equal(PORTAL_MIN_WIDTH, 4);
  assert.equal(PORTAL_MAX_WIDTH, 23);
  assert.equal(PORTAL_MIN_HEIGHT, 5);
  assert.equal(PORTAL_MAX_HEIGHT, 23);
  assert.equal(PORTAL_DEFAULT_WIDTH, 4);
  assert.equal(PORTAL_DEFAULT_HEIGHT, 5);

  // Undefined defaults (backward compatibility with older add-on builds)
  assert.deepEqual(validatePortalDimensions(undefined, undefined), { ok: true, width: 4, height: 5 });
  assert.deepEqual(validatePortalDimensions(undefined, 10), { ok: true, width: 4, height: 10 });
  assert.deepEqual(validatePortalDimensions(8, undefined), { ok: true, width: 8, height: 5 });

  // Valid min/max bounds & rectangular custom dimensions
  assert.deepEqual(validatePortalDimensions(4, 5), { ok: true, width: 4, height: 5 });
  assert.deepEqual(validatePortalDimensions(23, 23), { ok: true, width: 23, height: 23 });
  assert.deepEqual(validatePortalDimensions(6, 10), { ok: true, width: 6, height: 10 });
  assert.deepEqual(validatePortalDimensions(23, 5), { ok: true, width: 23, height: 5 });
  assert.deepEqual(validatePortalDimensions(4, 23), { ok: true, width: 4, height: 23 });

  // Out-of-range and invalid types
  const invalidCases = [
    [3, 5],
    [24, 5],
    [4, 4],
    [4, 24],
    [0, 5],
    [-4, 5],
    [4.5, 5],
    [6, 7.25],
    [NaN, 5],
    [4, Infinity],
    ['6', 10],
    [6, '10'],
    [true, 5],
    [4, false],
    [null, 5],
    [4, null],
    [{}, 5]
  ];
  for (const [w, h] of invalidCases) {
    const res = validatePortalDimensions(w, h);
    assert.equal(res.ok, false, `Expected (${String(w)}, ${String(h)}) to fail validation`);
    assert.equal(res.error, 'invalid_portal_dimensions');
    assert.equal(typeof res.message, 'string');
    assert.ok(res.message.length > 0);
  }
});

test('evaluatePortalList preserves custom integer width/height and defaults missing values to 4x5 (#14)', () => {
  const pairAB = portalPairKey('HubServer', 'SurvivalServer');
  const pairAC = portalPairKey('HubServer', 'CreativeServer');
  const rows = [
    { portalId: 'p1', pairKey: pairAB, targetServerId: 'SurvivalServer', active: 1, width: 6, height: 10 },
    { portalId: 'p2', pairKey: pairAC, targetServerId: 'CreativeServer', active: 1, width: '23', height: '5' },
    { portalId: 'p3', pairKey: pairAC, targetServerId: 'CreativeServer', active: 1 }
  ];
  const out = evaluatePortalList(rows, {
    portalsEnabled: true,
    blockedPairs: [],
    enrolledServerIds: new Set(['SurvivalServer', 'CreativeServer'])
  });
  assert.equal(out[0].width, 6);
  assert.equal(out[0].height, 10);
  assert.equal(out[1].width, 23);
  assert.equal(out[1].height, 5);
  assert.equal(out[2].width, 4);
  assert.equal(out[2].height, 5);
});

test('server.js wires portal-policy helpers and web/api/tests contain zero legacy server-name references (#2, #3, #14, #25, #26)', () => {
  const root = path.resolve(__dirname, '..');
  const serverSrc = fs.readFileSync(path.join(root, 'api/api/src/server.js'), 'utf8');
  assert.match(serverSrc, /require\('\.\/portal-policy'\)/);
  assert.match(serverSrc, /validatePortalDimensions\(/);
  assert.match(serverSrc, /await deactivatePortalsForServer\(serverId, conn\)/);
  assert.match(serverSrc, /evaluatePortalList\(rows/);
  assert.match(serverSrc, /resolveConsentJoinPolicies\(/);
  assert.match(serverSrc, /evaluateLastSessionRedirect\(/);

  const legacyServerPattern = new RegExp(`${['cocoa', 'smp'].join('')}|${['gild', 'ma'].join('')}`, 'i');
  const filesToCheck = [
    'web/public/index.php',
    'api/identity-bridge.js',
    'tests/identity.test.js',
    'tests/api-integration.test.js',
    'tests/ctp.test.js',
    'tests/v097.test.js',
    'tests/xuid-linking.test.js'
  ];
  for (const rel of filesToCheck) {
    const content = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.equal(legacyServerPattern.test(content), false, `Found legacy server-name reference in ${rel}`);
  }

  // Stage 2 static checks: B-5 blocklist check in authorizeAnySpiServer & zero stale /pendashboard user-facing strings
  const adminOpsSrc = fs.readFileSync(path.join(root, 'api/api/src/admin-ops.js'), 'utf8');
  assert.match(serverSrc, /status NOT IN \('suspended','pending_approval'\)/);
  assert.match(serverSrc, /const blocklist = await getServerBlocklist\(\);/);
  assert.equal(serverSrc.includes('/pendashboard ->'), false, 'Stale /pendashboard user-facing string in server.js');
  assert.equal(adminOpsSrc.includes('/pendashboard ->'), false, 'Stale /pendashboard user-facing string in admin-ops.js');
});

test('FB122526-1226 T-12: Tier-0 hard-blocked entities are non-overridable and cannot be allowlisted', () => {
  const permissive = {
    enabled: true,
    mode: 'all_allowed',
    allowHostileMobs: true,
    allowCustomNamespaceEntities: true,
    denylist: [],
    allowlist: []
  };
  const tier0Samples = [
    'minecraft:wither',
    'minecraft:ender_dragon',
    'minecraft:warden',
    'minecraft:tnt',
    'minecraft:tnt_minecart',
    'minecraft:command_block_minecart',
    'minecraft:player',
    'minecraft:arrow',
    'minecraft:item',
    'futurebridge:sec_proxy',
    'futurebridge:custom_internal'
  ];
  for (const typeId of tier0Samples) {
    assert.equal(isTier0HardBlocked(typeId), true, `Expected ${typeId} to be Tier-0 blocked`);
    const res = evaluateEntityTransferPolicy({
      typeId,
      transferMode: 'accompanied',
      ownerPlayerId: '00000000-0000-4000-8000-000000000001',
      policy: permissive
    });
    assert.equal(res.allowed, false);
    assert.equal(res.status, 403);
    assert.equal(res.error, 'entity_type_hard_blocked');
  }
  const strictRes = normalizeEntityTransferPolicy({ allowlist: ['minecraft:wither'] }, { strict: true });
  assert.equal(strictRes.ok, false);
  assert.equal(strictRes.error, 'tier0_cannot_be_allowlisted');
  assert.ok(TIER0_HARD_BLOCKED_ENTITIES.size >= 30);
});

test('FB122526-1226 T-13: Tier-1 policy defaults block disabled, villagers, hostiles, custom namespaces, and unowned mobs', () => {
  assert.equal(DEFAULT_ENTITY_TRANSFER_POLICY.enabled, false);
  assert.equal(DEFAULT_ENTITY_TRANSFER_POLICY.mode, 'companions_only');
  assert.ok(DEFAULT_ENTITY_TRANSFER_POLICY.denylist.includes('minecraft:villager_v2'));

  // Default disabled
  let res = evaluateEntityTransferPolicy({ typeId: 'minecraft:wolf', ownerPlayerId: '00000000-0000-4000-8000-000000000001' });
  assert.equal(res.allowed, false);
  assert.equal(res.error, 'entity_transfers_disabled');

  const enabledDefault = { ...DEFAULT_ENTITY_TRANSFER_POLICY, enabled: true };
  // Wolf & horse allowed when accompanied + owned
  res = evaluateEntityTransferPolicy({ typeId: 'minecraft:wolf', ownerPlayerId: '00000000-0000-4000-8000-000000000001', policy: enabledDefault });
  assert.equal(res.allowed, true);
  res = evaluateEntityTransferPolicy({ typeId: 'minecraft:horse', ownerPlayerId: '00000000-0000-4000-8000-000000000001', policy: enabledDefault });
  assert.equal(res.allowed, true);

  // Villager blocked by default denylist
  res = evaluateEntityTransferPolicy({ typeId: 'minecraft:villager_v2', ownerPlayerId: '00000000-0000-4000-8000-000000000001', policy: enabledDefault });
  assert.equal(res.allowed, false);
  assert.equal(res.error, 'entity_type_denied');

  // Hostile mob blocked by default
  res = evaluateEntityTransferPolicy({ typeId: 'minecraft:creeper', ownerPlayerId: '00000000-0000-4000-8000-000000000001', policy: enabledDefault });
  assert.equal(res.allowed, false);
  assert.equal(res.error, 'hostile_mob_not_allowed');

  // Custom namespace blocked by default
  res = evaluateEntityTransferPolicy({ typeId: 'custommod:dragon_pet', ownerPlayerId: '00000000-0000-4000-8000-000000000001', policy: enabledDefault });
  assert.equal(res.allowed, false);
  assert.equal(res.error, 'custom_namespace_not_allowed');

  // Unowned/unattended blocked in companions_only
  res = evaluateEntityTransferPolicy({ typeId: 'minecraft:cow', transferMode: 'unattended', ownerPlayerId: null, policy: enabledDefault });
  assert.equal(res.allowed, false);
  assert.equal(res.error, 'unattended_transfers_not_allowed');

  // Per-pair override can disable a specific pair
  const pairKey = portalPairKey('ServerA', 'ServerB');
  const pairPolicy = { ...enabledDefault, pairOverrides: { [pairKey]: { enabled: false } } };
  res = evaluateEntityTransferPolicy({
    typeId: 'minecraft:wolf',
    ownerPlayerId: '00000000-0000-4000-8000-000000000001',
    sourceServerId: 'ServerA',
    targetServerId: 'ServerB',
    policy: pairPolicy
  });
  assert.equal(res.allowed, false);
  assert.equal(res.error, 'entity_transfers_disabled_for_pair');
});

test('FB122526-1226 T-14, T-15, T-18: validateEntityTransferPayload enforces size, depth, container, injection, and privacy bounds', () => {
  const valid = validateEntityTransferPayload({
    typeId: 'minecraft:wolf',
    customName: 'Bolt',
    health: 20,
    maxHealth: 20,
    isTamed: true,
    collarColor: 14,
    tags: ['pet_home'],
    effects: [{ typeId: 'minecraft:speed', amplifier: 1, duration: 200 }],
    dynamicProperties: { nickname: 'good_boy' },
    container: [{ typeId: 'minecraft:bone', amount: 3, meta: { PlayerName: 'NestedMixedCase', username: 'NestedLower', owner_name: 'NestedOwner', sourcePlayerName: 'NestedSource' } }],
    playerName: 'ShouldBeStripped',
    GamerTag: 'MixedCaseTop'
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.sanitized.playerName, undefined);
  assert.equal(valid.sanitized.GamerTag, undefined);
  assert.equal(valid.sanitized.container[0].meta.PlayerName, undefined);
  assert.equal(valid.sanitized.container[0].meta.username, undefined);
  assert.equal(valid.sanitized.container[0].meta.owner_name, undefined);
  assert.equal(valid.sanitized.container[0].meta.sourcePlayerName, undefined);
  assert.equal(valid.payloadSha256.length, 64);

  // T-18: XUID rejected
  const xuidRes = validateEntityTransferPayload({ typeId: 'minecraft:wolf', meta: { xuid: '2535412345678901' } });
  assert.equal(xuidRes.ok, false);
  assert.equal(xuidRes.error, 'xuid_not_supported');

  // T-14: > 32 KiB payload rejected (413)
  const huge = validateEntityTransferPayload({ typeId: 'minecraft:wolf', extra: 'a'.repeat(33000) });
  assert.equal(huge.ok, false);
  assert.equal(huge.status, 413);
  assert.equal(huge.error, 'entity_payload_too_large');

  // T-14: JSON depth > 10 rejected
  let deep = { leaf: true };
  for (let i = 0; i < 12; i++) deep = { nested: deep };
  const deepRes = validateEntityTransferPayload({ typeId: 'minecraft:wolf', deep });
  assert.equal(deepRes.ok, false);
  assert.equal(deepRes.error, 'payload_depth_exceeded');

  // T-14: Shulker-in-shulker container depth > 2 rejected
  const shulkerBomb = validateEntityTransferPayload({
    typeId: 'minecraft:donkey',
    container: [{ typeId: 'minecraft:shulker_box', items: [{ typeId: 'minecraft:shulker_box', items: [{ typeId: 'minecraft:stone', amount: 1 }] }] }]
  });
  assert.equal(shulkerBomb.ok, false);
  assert.equal(shulkerBomb.error, 'payload_depth_exceeded');

  // T-14: > 27 container slots or > 128 leaf items rejected
  const tooManySlots = validateEntityTransferPayload({
    typeId: 'minecraft:donkey',
    container: Array.from({ length: 28 }, () => ({ typeId: 'minecraft:apple', amount: 1 }))
  });
  assert.equal(tooManySlots.ok, false);
  assert.equal(tooManySlots.error, 'container_limit_exceeded');

  const tooManyLeaves = validateEntityTransferPayload({
    typeId: 'minecraft:donkey',
    container: Array.from({ length: 10 }, () => ({
      typeId: 'minecraft:shulker_box',
      items: Array.from({ length: 14 }, () => ({ typeId: 'minecraft:apple', amount: 1 }))
    }))
  });
  assert.equal(tooManyLeaves.ok, false);
  assert.equal(tooManyLeaves.error, 'container_limit_exceeded');

  // T-15: Invalid typeId, fb:* tag, fb:* dynamicProperty, bad health, bad amplifier, control char nameTag
  assert.equal(validateEntityTransferPayload({ typeId: 'INVALID TYPE!' }).error, 'invalid_entity_type');
  assert.equal(validateEntityTransferPayload({ typeId: 'minecraft:wolf', tags: ['fb:owner_spoof'] }).error, 'invalid_entity_tags');
  assert.equal(validateEntityTransferPayload({ typeId: 'minecraft:wolf', dynamicProperties: { 'fb:owner': 'x' } }).error, 'invalid_dynamic_properties');
  assert.equal(validateEntityTransferPayload({ typeId: 'minecraft:wolf', health: 1e9 }).error, 'invalid_entity_attributes');
  assert.equal(validateEntityTransferPayload({ typeId: 'minecraft:wolf', health: NaN }).error, 'invalid_entity_attributes');
  assert.equal(validateEntityTransferPayload({ typeId: 'minecraft:wolf', effects: [{ typeId: 'speed', amplifier: 255 }] }).error, 'invalid_entity_effects');
  assert.equal(validateEntityTransferPayload({ typeId: 'minecraft:wolf', nameTag: 'Bad\x00Name' }).error, 'invalid_name_tag');
  assert.equal(validateEntityTransferPayload({ typeId: 'minecraft:wolf', nameTag: 'x'.repeat(65) }).error, 'invalid_name_tag');
});

test('FB122526-1226 T-14: readJson enforces 64 KiB maxBytes override with PAYLOAD_TOO_LARGE (413)', async () => {
  const fakeReq = new EventEmitter();
  fakeReq.headers = {};
  fakeReq.destroy = () => {};
  const promise = readJson(fakeReq, { maxBytes: ENTITY_MAX_REQUEST_BYTES });
  fakeReq.emit('data', Buffer.alloc(ENTITY_MAX_REQUEST_BYTES + 1, 'a'));
  await assert.rejects(promise, err => err.code === 'PAYLOAD_TOO_LARGE' && err.statusCode === 413);
});

test('FB122526-1226: validateEntityPortalRoute enforces active enrollment, blocklist, flow blocks, and active pair', () => {
  const enrolled = { status: 'online', auth_token_hash: 'h' };
  assert.equal(validateEntityPortalRoute({
    sourceServerId: 'A', targetServerId: 'B', sourceServerRow: enrolled, targetServerRow: enrolled,
    portalsEnabled: false, activePortalPairExists: true
  }).error, 'portals_disabled');

  assert.equal(validateEntityPortalRoute({
    sourceServerId: 'A', targetServerId: 'B', sourceServerRow: enrolled, targetServerRow: enrolled,
    blocklist: ['B'], portalsEnabled: true, activePortalPairExists: true
  }).error, 'server_blocked');

  assert.equal(validateEntityPortalRoute({
    sourceServerId: 'A', targetServerId: 'B', sourceServerRow: enrolled, targetServerRow: enrolled,
    portalsEnabled: true, blockedPairs: [portalPairKey('A', 'B')], activePortalPairExists: true
  }).error, 'portal_flow_blocked');

  assert.equal(validateEntityPortalRoute({
    sourceServerId: 'A', targetServerId: 'B', sourceServerRow: enrolled, targetServerRow: enrolled,
    portalsEnabled: true, activePortalPairExists: false
  }).error, 'portal_pair_inactive');

  assert.equal(validateEntityPortalRoute({
    sourceServerId: 'A', targetServerId: 'B', sourceServerRow: enrolled, targetServerRow: enrolled,
    portalsEnabled: true, activePortalPairExists: true
  }).ok, true);
});

test('Stage 5: allowUnattendedToSleeping defaults false and validates strictly as boolean', () => {
  assert.equal(DEFAULT_ENTITY_TRANSFER_POLICY.allowUnattendedToSleeping, false);
  assert.equal(normalizeEntityTransferPolicy({}).allowUnattendedToSleeping, false);
  assert.equal(normalizeEntityTransferPolicy({ allowUnattendedToSleeping: true }).allowUnattendedToSleeping, true);
  assert.equal(normalizeEntityTransferPolicy({ allowUnattendedToSleeping: 'yes' }, { strict: false }).allowUnattendedToSleeping, false);

  const okTrue = normalizeEntityTransferPolicy({ allowUnattendedToSleeping: true }, { strict: true });
  assert.equal(okTrue.ok, true);
  assert.equal(okTrue.policy.allowUnattendedToSleeping, true);

  const okFalse = normalizeEntityTransferPolicy({ allowUnattendedToSleeping: false }, { strict: true });
  assert.equal(okFalse.ok, true);
  assert.equal(okFalse.policy.allowUnattendedToSleeping, false);

  for (const bad of ['true', '1', 1, 0, null, {}]) {
    const res = normalizeEntityTransferPolicy({ allowUnattendedToSleeping: bad }, { strict: true });
    assert.equal(res.ok, false, `Expected strict rejection for ${JSON.stringify(bad)}`);
    assert.equal(res.error, 'invalid_policy_boolean');
  }
});
