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
  validatePortalDimensions,
  portalPairKey,
  isServerActivelyEnrolled,
  recalculatePortalPair,
  deactivatePortalsForServer,
  evaluatePortalList,
  resolveConsentJoinPolicies,
  evaluateLastSessionRedirect
} = require('../api/api/src/portal-policy');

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
});
