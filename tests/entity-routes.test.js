'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { randomUUID } = require('node:crypto');
const { createEntityRoutes } = require('../api/api/src/entity-routes');
const { readJson } = require('../api/api/src/http-utils');
const { DEFAULT_ENTITY_TRANSFER_POLICY } = require('../api/api/src/portal-policy');

function makeReq(method, pathname, body, headers = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = pathname;
  req.headers = { ...headers };
  req.destroy = () => {};
  req.resume = () => {};
  const payload = body === undefined ? null : (typeof body === 'string' ? body : JSON.stringify(body));
  if (payload !== null) {
    process.nextTick(() => {
      req.emit('data', Buffer.from(payload, 'utf8'));
      req.emit('end');
    });
  } else {
    process.nextTick(() => req.emit('end'));
  }
  return req;
}

function makeRes() {
  const out = { status: 0, body: null };
  const res = {
    writeHead(status) { out.status = status; },
    end(raw) { out.body = raw ? JSON.parse(raw) : null; }
  };
  return { res, out };
}

function createHarness(overrides = {}) {
  const state = {
    ownership: new Map(), // ownershipId -> row
    transfers: new Map(), // transferId -> row
    pcdOps: new Map(),    // `${playerId}:${opId}` -> result
    rateCounts: new Map(),
    policy: { ...DEFAULT_ENTITY_TRANSFER_POLICY, enabled: true },
    portalsEnabled: true,
    blockedPairs: [],
    blocklist: [],
    blockedPlayers: new Set(), // `${playerId}:${serverId}`
    consentedPlayers: new Set(),
    frozenPlayers: new Set(),
    lockdown: false,
    panic: false,
    scopeFrozen: false,
    activePortalPairs: new Set(['sA->sB', 'sB->sA']),
    servers: new Map([
      ['sA', { server_id: 'sA', status: 'online', auth_token_hash: 'tokA' }],
      ['sB', { server_id: 'sB', status: 'online', auth_token_hash: 'tokB' }],
      ['sC', { server_id: 'sC', status: 'online', auth_token_hash: 'tokC' }]
    ]),
    audits: [],
    ...overrides
  };

  function runSql(sql, params = []) {
    const q = sql.replace(/\s+/g, ' ').trim();
    if (q.startsWith('SELECT server_id, status, auth_token_hash FROM fb_sten_servers')) {
      return [[...state.servers.values()].filter(s => params.includes(s.server_id))];
    }
    if (q.startsWith('SELECT server_id, target_server_id FROM fb_portals')) {
      const [s1, t1, s2, t2] = params;
      const rows = [];
      if (state.activePortalPairs.has(`${s1}->${t1}`)) rows.push({ server_id: s1, target_server_id: t1 });
      if (state.activePortalPairs.has(`${s2}->${t2}`)) rows.push({ server_id: s2, target_server_id: t2 });
      return [rows];
    }
    if (q.startsWith('SELECT result FROM fb_pcd_ops')) {
      const hit = state.pcdOps.get(`${params[0]}:${params[1]}`);
      return [hit ? [{ result: hit }] : []];
    }
    if (q.startsWith('INSERT INTO fb_pcd_ops')) {
      state.pcdOps.set(`${params[0]}:${params[1]}`, params[2]);
      return [{ affectedRows: 1 }];
    }
    if (q.startsWith('SELECT ownership_id, entity_uid, pcd_id, owner_player_id') && q.includes('WHERE entity_uid=?')) {
      const hit = [...state.ownership.values()].find(r => r.entity_uid === params[0]);
      return [hit ? [hit] : []];
    }
    if (q.startsWith('SELECT ownership_id, entity_uid, owner_player_id, status, active_transfer_id, frozen, pcd_id FROM fb_pcd_ownership WHERE ownership_id=?')) {
      const hit = state.ownership.get(params[0]);
      return [hit ? [hit] : []];
    }
    if (q.startsWith('SELECT ownership_id, entity_uid, owner_player_id, status, active_transfer_id, frozen, pcd_id FROM fb_pcd_ownership WHERE entity_uid=?')) {
      const hit = [...state.ownership.values()].find(r => r.entity_uid === params[0]);
      return [hit ? [hit] : []];
    }
    if (q.startsWith('SELECT * FROM fb_pcd_ownership WHERE ownership_id=?')) {
      const hit = state.ownership.get(params[0]);
      return [hit ? [hit] : []];
    }
    if (q.startsWith('SELECT owner_player_id, pcd_id, frozen, revision FROM fb_pcd_ownership WHERE ownership_id=?')) {
      const hit = state.ownership.get(params[0]);
      return [hit ? [hit] : []];
    }
    if (q.startsWith('SELECT transfer_id, status FROM fb_entity_transfers WHERE (')) {
      const activeStatuses = new Set(['staging', 'pending', 'claimed', 'rollback_claimed']);
      const hit = [...state.transfers.values()].find(r =>
        activeStatuses.has(r.status) &&
        ((r.ownership_id && params.includes(r.ownership_id)) || (r.entity_uid && params.includes(r.entity_uid)))
      );
      return [hit ? [{ transfer_id: hit.transfer_id, status: hit.status }] : []];
    }
    if (q.startsWith("SELECT COUNT(*) AS c FROM fb_pcd_ownership WHERE pcd_id=?")) {
      const c = [...state.ownership.values()].filter(r => r.pcd_id === params[0] && ['active', 'in_transit', 'quarantined'].includes(r.status)).length;
      return [[{ c }]];
    }
    if (q.startsWith('INSERT INTO fb_pcd_ownership')) {
      const row = {
        ownership_id: params[0], entity_uid: params[1], pcd_id: params[2], owner_player_id: params[3],
        asset_kind: params[4] || 'entity', entity_type_id: params[5], custom_name: params[6],
        status: 'active', last_server_id: params[7], last_dimension_id: params[8] || null,
        active_transfer_id: null, snapshot_json: params[9] || null, payload_bytes: params[10] || 0,
        frozen: 0, revision: 1, last_seen_at: new Date(), created_at: new Date(), updated_at: new Date()
      };
      state.ownership.set(row.ownership_id, row);
      return [{ affectedRows: 1 }];
    }
    if (q.startsWith("UPDATE fb_pcd_ownership SET status='in_transit'")) {
      const r = state.ownership.get(params[1]);
      if (r) { r.status = 'in_transit'; r.active_transfer_id = params[0]; }
      return [{ affectedRows: r ? 1 : 0 }];
    }
    if (q.startsWith("UPDATE fb_pcd_ownership SET status='quarantined', active_transfer_id=?")) {
      const r = state.ownership.get(params[1]);
      if (r) { r.status = 'quarantined'; r.active_transfer_id = params[0]; }
      return [{ affectedRows: r ? 1 : 0 }];
    }
    if (q.startsWith("UPDATE fb_pcd_ownership SET status='active', last_server_id=?")) {
      const r = state.ownership.get(params[params.length - 1]);
      if (r) { r.status = 'active'; r.last_server_id = params[0]; r.active_transfer_id = null; r.revision += 1; }
      return [{ affectedRows: r ? 1 : 0 }];
    }
    if (q.startsWith('UPDATE fb_pcd_ownership SET owner_player_id=?')) {
      const r = state.ownership.get(params[3]);
      if (r) { r.owner_player_id = params[0]; r.pcd_id = params[1]; r.revision = params[2]; }
      return [{ affectedRows: r ? 1 : 0 }];
    }
    if (q.startsWith('UPDATE fb_pcd_ownership SET custom_name=?')) {
      const r = state.ownership.get(params[6]);
      if (r) { r.custom_name = params[0]; r.last_server_id = params[1]; r.revision = params[5]; }
      return [{ affectedRows: r ? 1 : 0 }];
    }
    if (q.startsWith('UPDATE fb_pcd_ownership SET status=?, active_transfer_id=NULL')) {
      const r = state.ownership.get(params[2]);
      if (r) { r.status = params[0]; r.active_transfer_id = null; r.revision = params[1]; }
      return [{ affectedRows: r ? 1 : 0 }];
    }
    if (q.startsWith('SELECT transfer_id, operation_id, ownership_id, status FROM fb_entity_transfers WHERE source_server_id=? AND operation_id IN')) {
      const src = params[0];
      const ops = new Set(params.slice(1));
      return [[...state.transfers.values()].filter(r => r.source_server_id === src && ops.has(r.operation_id))];
    }
    if (q.startsWith('SELECT transfer_id, operation_id, ownership_id, status FROM fb_entity_transfers WHERE source_server_id=? AND operation_id=?')) {
      const hit = [...state.transfers.values()].find(r => r.source_server_id === params[0] && r.operation_id === params[1]);
      return [hit ? [hit] : []];
    }
    if (q.startsWith("SELECT COUNT(*) AS c FROM fb_entity_transfers WHERE status IN ('staging','pending','claimed')")) {
      const c = [...state.transfers.values()].filter(r => ['staging', 'pending', 'claimed'].includes(r.status)).length;
      return [[{ c }]];
    }
    if (q.startsWith("SELECT COUNT(*) AS c FROM fb_entity_transfers WHERE target_server_id=?")) {
      const c = [...state.transfers.values()].filter(r => r.target_server_id === params[0] && ['staging', 'pending', 'claimed'].includes(r.status)).length;
      return [[{ c }]];
    }
    if (q.startsWith("SELECT COUNT(*) AS c FROM fb_entity_transfers WHERE owner_player_id=?")) {
      const c = [...state.transfers.values()].filter(r => r.owner_player_id === params[0] && ['staging', 'pending', 'claimed'].includes(r.status)).length;
      return [[{ c }]];
    }
    if (q.startsWith('INSERT INTO fb_entity_transfers')) {
      const row = {
        transfer_id: params[0], operation_id: params[1], ownership_id: params[2], entity_uid: params[3],
        owner_player_id: params[4], pcd_id: params[5], source_server_id: params[6], target_server_id: params[7],
        source_portal_id: params[8], target_portal_id: params[9], transfer_mode: params[10],
        entity_type_id: params[11], entity_json: params[12], payload_bytes: params[13], payload_sha256: params[14],
        status: 'staging', claim_token: null, claim_expires_ms: null, claimed_by_server_id: null,
        retry_count: 0, quarantine_reason: null, expires_at_ms: params[15], created_at: new Date(), updated_at: new Date()
      };
      state.transfers.set(row.transfer_id, row);
      return [{ affectedRows: 1 }];
    }
    if (q.startsWith('SELECT transfer_id, source_server_id, target_server_id, transfer_mode FROM fb_entity_transfers WHERE transfer_id IN') ||
        q.startsWith('SELECT transfer_id, source_server_id, target_server_id, ownership_id, owner_player_id, transfer_mode, status, created_at FROM fb_entity_transfers WHERE transfer_id IN') ||
        q.startsWith('SELECT transfer_id, source_server_id, status FROM fb_entity_transfers WHERE transfer_id IN')) {
      return [params.map(id => state.transfers.get(id)).filter(Boolean)];
    }
    if (q.startsWith('SELECT * FROM fb_entity_transfers WHERE transfer_id=?') ||
        q.startsWith('SELECT status, target_server_id, claim_token FROM fb_entity_transfers WHERE transfer_id=?')) {
      const hit = state.transfers.get(params[0]);
      return [hit ? [hit] : []];
    }
    if (q.startsWith("UPDATE fb_entity_transfers SET status='pending', expires_at_ms=?")) {
      const r = state.transfers.get(params[1]);
      if (r) { r.status = 'pending'; r.expires_at_ms = params[0]; }
      return [{ affectedRows: r ? 1 : 0 }];
    }
    if (q.startsWith("UPDATE fb_entity_transfers SET status='cancelled'")) {
      const reason = params[0];
      const src = params[1];
      let count = 0;
      for (const id of params.slice(2)) {
        const r = state.transfers.get(id);
        if (r && r.source_server_id === src && r.status === 'staging') {
          r.status = 'cancelled';
          r.quarantine_reason = reason;
          count++;
        }
      }
      return [{ affectedRows: count }];
    }
    if (q.startsWith("SELECT transfer_id AS transferId, ownership_id AS ownershipId, entity_uid AS entityUid, owner_player_id AS ownerPlayerId")) {
      const target = params[0];
      const now = params[1];
      const rows = [...state.transfers.values()]
        .filter(r => r.target_server_id === target && r.status === 'pending' && r.expires_at_ms > now)
        .map(r => ({
          transferId: r.transfer_id, ownershipId: r.ownership_id, entityUid: r.entity_uid,
          ownerPlayerId: r.owner_player_id, sourceServerId: r.source_server_id, targetServerId: r.target_server_id,
          sourcePortalId: r.source_portal_id, targetPortalId: r.target_portal_id, transferMode: r.transfer_mode,
          entityTypeId: r.entity_type_id, entity: r.entity_json, payloadSha256: r.payload_sha256,
          retryCount: r.retry_count, expiresAtMs: r.expires_at_ms
        }));
      return [rows];
    }
    if (q.startsWith("UPDATE fb_entity_transfers SET status='claimed'")) {
      const r = state.transfers.get(params[4]);
      if (r) {
        r.status = 'claimed'; r.claim_token = params[0]; r.claim_expires_ms = params[1];
        r.claimed_by_server_id = params[2]; r.retry_count = params[3];
      }
      return [{ affectedRows: r ? 1 : 0 }];
    }
    if (q.startsWith("UPDATE fb_entity_transfers SET status='pending', claim_token=NULL")) {
      const r = state.transfers.get(params[0]);
      if (r) { r.status = 'pending'; r.claim_token = null; r.claim_expires_ms = null; r.claimed_by_server_id = null; }
      return [{ affectedRows: r ? 1 : 0 }];
    }
    if (q.startsWith("UPDATE fb_entity_transfers SET status='spawned'")) {
      const r = state.transfers.get(params[0]);
      if (r) { r.status = 'spawned'; r.claim_token = null; r.claim_expires_ms = null; }
      return [{ affectedRows: r ? 1 : 0 }];
    }
    if (q.startsWith("UPDATE fb_entity_transfers SET status='quarantined', quarantine_reason=?")) {
      const r = state.transfers.get(params[params.length - 1]);
      if (r) { r.status = 'quarantined'; r.quarantine_reason = params[0]; r.claim_token = null; r.claim_expires_ms = null; }
      return [{ affectedRows: r ? 1 : 0 }];
    }
    if (q.startsWith("UPDATE fb_entity_transfers SET status='rollback_claimed'")) {
      const r = state.transfers.get(params[3]);
      if (r) { r.status = 'rollback_claimed'; r.claim_token = params[0]; r.claim_expires_ms = params[1]; r.claimed_by_server_id = params[2]; }
      return [{ affectedRows: r ? 1 : 0 }];
    }
    if (q.startsWith("UPDATE fb_entity_transfers SET status='rolled_back'")) {
      const r = state.transfers.get(params[0]);
      if (r) { r.status = 'rolled_back'; r.claim_token = null; r.claim_expires_ms = null; }
      return [{ affectedRows: r ? 1 : 0 }];
    }
    if (q.startsWith("UPDATE fb_entity_transfers SET status='quarantined', claim_token=NULL")) {
      const r = state.transfers.get(params[0]);
      if (r) { r.status = 'quarantined'; r.claim_token = null; r.claim_expires_ms = null; }
      return [{ affectedRows: r ? 1 : 0 }];
    }
    if (q.startsWith('SELECT transfer_id AS transferId, ownership_id AS ownershipId, entity_uid AS entityUid') && q.includes("status IN ('pending','quarantined')")) {
      const src = params[0];
      const owner = params[1];
      const rows = [...state.transfers.values()]
        .filter(r => r.source_server_id === src && ['pending', 'quarantined'].includes(r.status) && (!owner || r.owner_player_id === owner))
        .map(r => ({ transferId: r.transfer_id, status: r.status, quarantineReason: r.quarantine_reason }));
      return [rows];
    }
    throw new Error(`Unhandled mock SQL: ${q}`);
  }

  const conn = {
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
    execute: async (sql, params) => runSql(sql, params)
  };
  const pool = {
    execute: async (sql, params) => runSql(sql, params),
    getConnection: async () => conn
  };

  const routes = createEntityRoutes({
    pool,
    sendJson: (res, status, body) => { res.writeHead(status); res.end(JSON.stringify(body)); },
    readJson,
    requireBoundSpiServer: async (req, res, declared) => {
      const token = req.headers.authorization?.replace(/^Bearer\s+/i, '') || '';
      const srv = [...state.servers.values()].find(s => s.auth_token_hash === token && s.status !== 'suspended' && !state.blocklist.includes(s.server_id));
      if (!srv) { res.writeHead(401); res.end(JSON.stringify({ error: 'spi_server_auth_failed' })); return null; }
      if (declared && declared !== srv.server_id) { res.writeHead(403); res.end(JSON.stringify({ error: 'server_id_mismatch' })); return null; }
      return srv.server_id;
    },
    checkEntityGlobalCircuitBreakers: async (res) => {
      if (state.lockdown) { res.writeHead(423); res.end(JSON.stringify({ error: 'lockdown_active' })); return false; }
      if (state.panic) { res.writeHead(503); res.end(JSON.stringify({ error: 'panic_mode_active' })); return false; }
      if (state.scopeFrozen) { res.writeHead(423); res.end(JSON.stringify({ error: 'scope_frozen' })); return false; }
      return true;
    },
    checkEntityExperimentalFlag: async (res) => {
      if (state.experimentalFeatures && state.experimentalFeatures.entityPortalSync !== true) {
        res.writeHead(403);
        res.end(JSON.stringify({
          error: 'experimental_feature_disabled',
          feature: 'entityPortalSync',
          message: 'Entity Portal Sync is disabled under Experimental Features.'
        }));
        return false;
      }
      return true;
    },
    getEntityTransferPolicy: async () => state.policy,
    consumeEntityRateLimit: async (scopeKey, count, maxCount) => {
      const cur = state.rateCounts.get(scopeKey) || 0;
      if (cur + count > maxCount) return { allowed: false, retryAfterSeconds: 60 };
      state.rateCounts.set(scopeKey, cur + count);
      return { allowed: true, retryAfterSeconds: 0 };
    },
    reclaimExpiredEntityLeases: async () => {},
    getPortalsEnabled: async () => state.portalsEnabled,
    getPortalFlowBlocked: async () => state.blockedPairs,
    getServerBlocklist: async () => state.blocklist,
    getPlayerBlockForServer: async (pid, sid) => state.blockedPlayers.has(`${pid}:${sid}`) || state.blockedPlayers.has(`${pid}:*`) ? { serverId: sid } : null,
    getPlayerFreezeStatus: async (pid) => ({ frozen: state.frozenPlayers.has(pid) }),
    hasCurrentConsent: async (pid) => state.consentedPlayers.has(pid),
    resolvePlayerKey: async (pid) => pid,
    resolveEffectivePcd: async (pid) => ({ pcdId: `pcd-${pid}`, ownPcdId: `pcd-${pid}`, isSharedMember: false }),
    wakeServerById: async () => ({ status: 'starting' }),
    auditEvent: async (type, outcome, meta) => { state.audits.push({ type, outcome, meta }); }
  });

  async function call(method, pathname, body, token) {
    const req = makeReq(method, pathname, body, token ? { authorization: `Bearer ${token}` } : {});
    const { res, out } = makeRes();
    const url = new URL(pathname, 'http://localhost');
    const handled = await routes.handleEntityAndOwnershipRoute(req, res, url);
    assert.equal(handled, true);
    return out;
  }

  return { state, call };
}

test('FB122526-1226 ET-01, T-01..T-11, T-16, T-17: 2-phase stage/commit/pending/claim/release/complete/quarantine/rollback', async () => {
  const { state, call } = createHarness();
  const p1 = randomUUID();
  const p2 = randomUUID();
  const entityUid = randomUUID();
  state.consentedPlayers.add(p1);
  state.consentedPlayers.add(p2);

  // Legacy /v1/entities/queue returns 410
  const legacy = await call('POST', '/v1/entities/queue', {}, 'tokA');
  assert.equal(legacy.status, 410);

  // T-01: Unauthenticated & blocklisted rejected
  assert.equal((await call('GET', '/v1/entities/pending', undefined, '')).status, 401);
  state.blocklist.push('sC');
  assert.equal((await call('GET', '/v1/entities/pending', undefined, 'tokC')).status, 401);
  state.blocklist.length = 0;

  // T-02: sourceServerId spoofing rejected (403)
  const spoof = await call('POST', '/v1/entities/stage', {
    sourceServerId: 'sB', targetServerId: 'sB', operationId: 'op-spoof', ownerPlayerId: p1,
    entities: [{ entity: { typeId: 'minecraft:wolf', health: 20 } }]
  }, 'tokA');
  assert.equal(spoof.status, 403);
  assert.equal(spoof.body.error, 'server_id_mismatch');

  // T-04: fb_ppi_blocks on target rejected (403)
  state.blockedPlayers.add(`${p1}:sB`);
  const blk = await call('POST', '/v1/entities/stage', {
    targetServerId: 'sB', operationId: 'op-blk', ownerPlayerId: p1,
    entities: [{ entity: { typeId: 'minecraft:wolf', health: 20 } }]
  }, 'tokA');
  assert.equal(blk.status, 403);
  assert.equal(blk.body.error, 'player_blocked_on_target');
  state.blockedPlayers.clear();

  // T-05: Lockdown / Panic / Freeze / Unconsented rejected
  state.lockdown = true;
  assert.equal((await call('POST', '/v1/entities/stage', { targetServerId: 'sB', operationId: 'op-l', ownerPlayerId: p1, entities: [{ entity: { typeId: 'minecraft:wolf' } }] }, 'tokA')).status, 423);
  state.lockdown = false;
  state.panic = true;
  assert.equal((await call('POST', '/v1/entities/stage', { targetServerId: 'sB', operationId: 'op-p', ownerPlayerId: p1, entities: [{ entity: { typeId: 'minecraft:wolf' } }] }, 'tokA')).status, 503);
  state.panic = false;
  const unconsented = randomUUID();
  assert.equal((await call('POST', '/v1/entities/stage', { targetServerId: 'sB', operationId: 'op-u', ownerPlayerId: unconsented, entities: [{ entity: { typeId: 'minecraft:wolf' } }] }, 'tokA')).status, 403);

  // ET-01 + T-06: Stage + Idempotent replay
  const stage1 = await call('POST', '/v1/entities/stage', {
    targetServerId: 'sB', operationId: 'op-happy-1', ownerPlayerId: p1,
    entities: [{ entityUid, entity: { typeId: 'minecraft:wolf', customName: 'Bolt', health: 20, isTamed: true } }]
  }, 'tokA');
  assert.equal(stage1.status, 201);
  const tid = stage1.body.staged[0].transferId;
  const ownId = stage1.body.staged[0].ownershipId;
  assert.ok(tid && ownId);

  const stageReplay = await call('POST', '/v1/entities/stage', {
    targetServerId: 'sB', operationId: 'op-happy-1', ownerPlayerId: p1,
    entities: [{ entityUid, entity: { typeId: 'minecraft:wolf', customName: 'Bolt', health: 20, isTamed: true } }]
  }, 'tokA');
  assert.equal(stageReplay.status, 200);
  assert.equal(stageReplay.body.staged[0].transferId, tid);
  assert.equal(stageReplay.body.staged[0].reused, true);

  // T-07: Staging row is NOT visible in /pending and CANNOT be claimed
  assert.equal((await call('GET', '/v1/entities/pending', undefined, 'tokB')).body.entities.length, 0);
  assert.equal((await call('POST', '/v1/entities/claim', { transferId: tid }, 'tokB')).status, 409);

  // T-03: anyServer=1 rejected with 400
  assert.equal((await call('GET', '/v1/entities/pending?anyServer=1', undefined, 'tokB')).status, 400);

  // Commit staging -> pending
  const commit = await call('POST', '/v1/entities/commit', { transferIds: [tid] }, 'tokA');
  assert.equal(commit.status, 200);
  assert.equal(commit.body.committed[0].status, 'pending');
  assert.equal(state.ownership.get(ownId).status, 'in_transit');

  // T-03: Server C cannot claim Server B's transfer
  assert.equal((await call('POST', '/v1/entities/claim', { transferId: tid }, 'tokC')).status, 403);

  // Pending visible to Server B
  const pend = await call('GET', '/v1/entities/pending', undefined, 'tokB');
  assert.equal(pend.status, 200);
  assert.equal(pend.body.entities.length, 1);
  assert.equal(pend.body.entities[0].transferId, tid);

  // Claim #1 -> Release -> Claim #2 (ET-01 & T-08)
  const claim1 = await call('POST', '/v1/entities/claim', { transferId: tid }, 'tokB');
  assert.equal(claim1.status, 200);
  const tok1 = claim1.body.claimToken;
  assert.ok(tok1);
  // T-08: Second claim while active returns 409
  assert.equal((await call('POST', '/v1/entities/claim', { transferId: tid }, 'tokB')).status, 409);
  // T-10: Rollback while claimed returns 409 cannot_rollback_claimed_or_spawned
  const rbWhileClaimed = await call('POST', '/v1/entities/rollback', { action: 'claim', transferId: tid, ownerPlayerId: p1 }, 'tokA');
  assert.equal(rbWhileClaimed.status, 409);
  assert.equal(rbWhileClaimed.body.error, 'cannot_rollback_claimed_or_spawned');

  // Release & reclaim
  assert.equal((await call('POST', '/v1/entities/release', { transferId: tid, claimToken: tok1, reason: 'chunk_unloaded' }, 'tokB')).status, 200);
  const claim2 = await call('POST', '/v1/entities/claim', { transferId: tid }, 'tokB');
  assert.equal(claim2.status, 200);
  const tok2 = claim2.body.claimToken;
  assert.notEqual(tok2, tok1);

  // T-09: Wrong claimToken on /complete returns 409
  assert.equal((await call('POST', '/v1/entities/complete', { transferId: tid, claimToken: tok1 }, 'tokB')).status, 409);

  // Complete with valid token -> status='spawned' & ownership active on sB
  const comp = await call('POST', '/v1/entities/complete', { transferId: tid, claimToken: tok2, dimensionId: 'minecraft:overworld' }, 'tokB');
  assert.equal(comp.status, 200);
  assert.equal(comp.body.status, 'spawned');
  assert.equal(state.transfers.get(tid).status, 'spawned');
  assert.equal(state.ownership.get(ownId).status, 'active');
  assert.equal(state.ownership.get(ownId).last_server_id, 'sB');

  // T-10: Rollback after spawned returns 409
  assert.equal((await call('POST', '/v1/entities/rollback', { action: 'claim', transferId: tid, ownerPlayerId: p1 }, 'tokA')).status, 409);

  // T-17: Quarantine round-trip + /pen self-rollback
  const stQ = await call('POST', '/v1/entities/stage', {
    targetServerId: 'sB', operationId: 'op-quar-1', ownerPlayerId: p1,
    entities: [{ ownershipId: ownId, entity: { typeId: 'minecraft:wolf', customName: 'Bolt', health: 20 } }]
  }, 'tokA');
  const qTid = stQ.body.staged[0].transferId;
  await call('POST', '/v1/entities/commit', { transferIds: [qTid] }, 'tokA');
  const qClaim = await call('POST', '/v1/entities/claim', { transferId: qTid }, 'tokB');
  const quar = await call('POST', '/v1/entities/quarantine', { transferId: qTid, claimToken: qClaim.body.claimToken, reason: 'spawn_blocked' }, 'tokB');
  assert.equal(quar.status, 200);
  assert.equal(state.ownership.get(ownId).status, 'quarantined');

  // Another server (sC) or another player (p2) cannot rollback p1's quarantined pet
  assert.equal((await call('POST', '/v1/entities/rollback', { action: 'claim', transferId: qTid, ownerPlayerId: p1 }, 'tokC')).status, 403);
  assert.equal((await call('POST', '/v1/entities/rollback', { action: 'claim', transferId: qTid, ownerPlayerId: p2 }, 'tokA')).status, 403);

  // Player self-rollback on source server sA succeeds
  const rbClaim = await call('POST', '/v1/entities/rollback', { action: 'claim', transferId: qTid, ownerPlayerId: p1, initiatedBy: 'player_pen' }, 'tokA');
  assert.equal(rbClaim.status, 200);
  assert.equal(rbClaim.body.status, 'rollback_claimed');
  const rbComp = await call('POST', '/v1/entities/rollback', { action: 'complete', transferId: qTid, claimToken: rbClaim.body.claimToken, ownerPlayerId: p1, initiatedBy: 'player_pen' }, 'tokA');
  assert.equal(rbComp.status, 200);
  assert.equal(rbComp.body.status, 'rolled_back');
  assert.equal(state.ownership.get(ownId).status, 'active');
  assert.equal(state.ownership.get(ownId).last_server_id, 'sA');

  // T-16: Per-player rate limit returns 429
  state.rateCounts.set(`entity_q_player:${p1}`, 10);
  const rl = await call('POST', '/v1/entities/stage', {
    targetServerId: 'sB', operationId: 'op-rl-1', ownerPlayerId: p1,
    entities: [{ entity: { typeId: 'minecraft:wolf' } }]
  }, 'tokA');
  assert.equal(rl.status, 429);
  assert.equal(rl.body.error, 'rate_limited');
});

test('FB122526-1226 OWN-01..OWN-05: Ownership PCD register, patch revision guard, gift transfer, and release', async () => {
  const { state, call } = createHarness();
  const p1 = randomUUID();
  const p2 = randomUUID();
  const uid = randomUUID();
  state.consentedPlayers.add(p1);
  state.consentedPlayers.add(p2);

  // Register + idempotent replay
  const reg = await call('POST', '/v1/pcd/ownership/register', {
    playerId: p1, entityUid: uid, entityTypeId: 'minecraft:cat', customName: 'Mochi', operationId: 'reg-1'
  }, 'tokA');
  assert.equal(reg.status, 201);
  const oid = reg.body.ownershipId;
  const regReplay = await call('POST', '/v1/pcd/ownership/register', {
    playerId: p1, entityUid: uid, entityTypeId: 'minecraft:cat', customName: 'Mochi', operationId: 'reg-1'
  }, 'tokA');
  assert.equal(regReplay.status, 200);
  assert.equal(regReplay.body.reused, true);

  // Patch optimistic concurrency
  assert.equal((await call('PATCH', `/v1/pcd/ownership/${oid}`, { playerId: p1, expectedRevision: 99, customName: 'Bad' }, 'tokA')).status, 409);
  const patched = await call('PATCH', `/v1/pcd/ownership/${oid}`, { playerId: p1, expectedRevision: 1, customName: 'Mochi II' }, 'tokA');
  assert.equal(patched.status, 200);
  assert.equal(patched.body.revision, 2);

  // Gift transfer p1 -> p2
  const xfer = await call('POST', `/v1/pcd/ownership/${oid}/transfer`, { fromPlayerId: p1, toPlayerId: p2, expectedRevision: 2 }, 'tokA');
  assert.equal(xfer.status, 200);
  assert.equal(xfer.body.toPlayerId, p2);
  assert.equal(state.ownership.get(oid).owner_player_id, p2);

  // Old owner can no longer release
  assert.equal((await call('POST', `/v1/pcd/ownership/${oid}/release`, { playerId: p1 }, 'tokA')).status, 403);
  // New owner releases as deceased
  const rel = await call('POST', `/v1/pcd/ownership/${oid}/release`, { playerId: p2, reason: 'deceased' }, 'tokA');
  assert.equal(rel.status, 200);
  assert.equal(rel.body.status, 'deceased');
});

test('FB122526-1226 AppSec Cycle-1 Remediation: anti-duplication in-flight guard, PATCH snapshot/server binding, claim flow-block, fallback rate limit, and release freeze', async () => {
  const { portalPairKey } = require('../api/api/src/portal-policy');
  const { state, call } = createHarness();
  const p1 = randomUUID();
  const uid = randomUUID();
  state.consentedPlayers.add(p1);

  // Register owned wolf
  const reg = await call('POST', '/v1/pcd/ownership/register', {
    playerId: p1, entityUid: uid, entityTypeId: 'minecraft:wolf', customName: 'Alpha', operationId: 'reg-sec-1'
  }, 'tokA');
  assert.equal(reg.status, 201);
  const oid = reg.body.ownershipId;

  // Medium #1: PATCH validates snapshot via validateEntityTransferPayload & ignores caller-supplied lastServerId
  const nonObjPatch = await call('PATCH', `/v1/pcd/ownership/${oid}`, {
    playerId: p1, expectedRevision: 1, snapshot: ['not-an-object']
  }, 'tokA');
  assert.equal(nonObjPatch.status, 400);
  assert.equal(nonObjPatch.body.error, 'invalid_entity_payload');

  const badPatch = await call('PATCH', `/v1/pcd/ownership/${oid}`, {
    playerId: p1, expectedRevision: 1, snapshot: { typeId: 'minecraft:wolf', tags: ['fb:spoof'] }
  }, 'tokA');
  assert.equal(badPatch.status, 400);
  assert.equal(badPatch.body.error, 'invalid_entity_tags');

  const okPatch = await call('PATCH', `/v1/pcd/ownership/${oid}`, {
    playerId: p1, expectedRevision: 1, lastServerId: 'sC', customName: 'Alpha2'
  }, 'tokA');
  assert.equal(okPatch.status, 200);
  assert.equal(state.ownership.get(oid).last_server_id, 'sA');

  // HIGH: Stage first transfer -> second concurrent stage for same entityUid/ownershipId MUST return 409 transfer_already_in_flight
  const st1 = await call('POST', '/v1/entities/stage', {
    targetServerId: 'sB', operationId: 'op-dup-1', ownerPlayerId: p1,
    entities: [{ ownershipId: oid, entityUid: uid, entity: { typeId: 'minecraft:wolf', health: 20 } }]
  }, 'tokA');
  assert.equal(st1.status, 201);
  const tid1 = st1.body.staged[0].transferId;

  const stDupStaging = await call('POST', '/v1/entities/stage', {
    targetServerId: 'sB', operationId: 'op-dup-2', ownerPlayerId: p1,
    entities: [{ ownershipId: oid, entityUid: uid, entity: { typeId: 'minecraft:wolf', health: 20 } }]
  }, 'tokA');
  assert.equal(stDupStaging.status, 409);
  assert.equal(stDupStaging.body.error, 'transfer_already_in_flight');

  // HIGH: Unattended/unowned transfer (ownerPlayerId: null) cannot hijack an owned entityUid (even with bogus ownershipId)
  state.policy = { ...state.policy, mode: 'all_allowed' };
  const stHijack = await call('POST', '/v1/entities/stage', {
    targetServerId: 'sB', operationId: 'op-hijack-1', transferMode: 'unattended', ownerPlayerId: null,
    entities: [{ entityUid: uid, entity: { typeId: 'minecraft:wolf', health: 20 } }]
  }, 'tokA');
  assert.equal(stHijack.status, 403);
  assert.equal(stHijack.body.error, 'ownership_mismatch');

  const stHijackBogusOid = await call('POST', '/v1/entities/stage', {
    targetServerId: 'sB', operationId: 'op-hijack-2', transferMode: 'unattended', ownerPlayerId: null,
    entities: [{ ownershipId: randomUUID(), entityUid: uid, entity: { typeId: 'minecraft:wolf', health: 20 } }]
  }, 'tokA');
  assert.equal(stHijackBogusOid.status, 403);
  assert.equal(stHijackBogusOid.body.error, 'ownership_mismatch');

  // Commit st1 -> ownership status='in_transit' -> still blocked from duplicate stage
  await call('POST', '/v1/entities/commit', { transferIds: [tid1] }, 'tokA');
  const stDupInTransit = await call('POST', '/v1/entities/stage', {
    targetServerId: 'sB', operationId: 'op-dup-3', ownerPlayerId: p1,
    entities: [{ ownershipId: oid, entityUid: uid, entity: { typeId: 'minecraft:wolf', health: 20 } }]
  }, 'tokA');
  assert.equal(stDupInTransit.status, 409);
  assert.equal(stDupInTransit.body.error, 'transfer_already_in_flight');

  // Medium #2: POST /v1/entities/claim enforces portal_flow_blocked (T-05)
  state.blockedPairs = [portalPairKey('sA', 'sB')];
  const claimBlocked = await call('POST', '/v1/entities/claim', { transferId: tid1 }, 'tokB');
  assert.equal(claimBlocked.status, 403);
  assert.equal(claimBlocked.body.error, 'portal_flow_blocked');
  state.blockedPairs = [];

  // Low #1: Portal rate limit fallback applies even when sourcePortalId is omitted
  state.rateCounts.set('entity_q_server_pair:sA:sB', 20);
  const pairRateLimited = await call('POST', '/v1/entities/stage', {
    targetServerId: 'sB', operationId: 'op-pair-rl', transferMode: 'unattended', ownerPlayerId: null,
    entities: [{ entity: { typeId: 'minecraft:cow', health: 10 } }]
  }, 'tokA');
  assert.equal(pairRateLimited.status, 429);
  assert.equal(pairRateLimited.body.scope, 'portal');

  // Low #2: POST /v1/pcd/ownership/:id/release enforces account_frozen & entity_frozen
  state.frozenPlayers.add(p1);
  assert.equal((await call('POST', `/v1/pcd/ownership/${oid}/release`, { playerId: p1 }, 'tokA')).status, 423);
  state.frozenPlayers.delete(p1);
  state.ownership.get(oid).frozen = 1;
  assert.equal((await call('POST', `/v1/pcd/ownership/${oid}/release`, { playerId: p1 }, 'tokA')).status, 423);
});

test('FB122526-1226 ET-02 & ET-03/T-11: /cancel staging guard and claim lease-expiry reclaim', async () => {
  const { state, call } = createHarness();
  const p1 = randomUUID();
  const uid1 = randomUUID();
  const uid2 = randomUUID();
  state.consentedPlayers.add(p1);

  // ET-02: Stage -> wrong server cannot cancel (403) -> source server cancels (200) -> ownership stays active
  const stCancel = await call('POST', '/v1/entities/stage', {
    targetServerId: 'sB', operationId: 'op-cancel-1', ownerPlayerId: p1,
    entities: [{ entityUid: uid1, entity: { typeId: 'minecraft:wolf', health: 20 } }]
  }, 'tokA');
  assert.equal(stCancel.status, 201);
  const tidCancel = stCancel.body.staged[0].transferId;
  const oidCancel = stCancel.body.staged[0].ownershipId;

  const wrongCancel = await call('POST', '/v1/entities/cancel', { transferIds: [tidCancel] }, 'tokB');
  assert.equal(wrongCancel.status, 403);
  assert.equal(wrongCancel.body.error, 'server_id_mismatch');

  const okCancel = await call('POST', '/v1/entities/cancel', { transferIds: [tidCancel], reason: 'entity_died_before_remove' }, 'tokA');
  assert.equal(okCancel.status, 200);
  assert.equal(okCancel.body.cancelledCount, 1);
  assert.equal(state.transfers.get(tidCancel).status, 'cancelled');
  assert.equal(state.ownership.get(oidCancel).status, 'active');

  // ET-03 / T-11: Stage -> commit -> claim -> concurrent claim blocked -> lease expires -> reclaim issues fresh token -> stale token rejected
  const stLease = await call('POST', '/v1/entities/stage', {
    targetServerId: 'sB', operationId: 'op-lease-1', ownerPlayerId: p1,
    entities: [{ entityUid: uid2, entity: { typeId: 'minecraft:cat', health: 10 } }]
  }, 'tokA');
  assert.equal(stLease.status, 201);
  const tidLease = stLease.body.staged[0].transferId;

  const commitRes = await call('POST', '/v1/entities/commit', { transferIds: [tidLease] }, 'tokA');
  assert.equal(commitRes.status, 200);

  // Cannot cancel an already-committed (pending) transfer
  const cancelPending = await call('POST', '/v1/entities/cancel', { transferIds: [tidLease] }, 'tokA');
  assert.equal(cancelPending.status, 409);
  assert.equal(cancelPending.body.error, 'cannot_cancel_non_staging');

  const claim1 = await call('POST', '/v1/entities/claim', { transferId: tidLease }, 'tokB');
  assert.equal(claim1.status, 200);
  assert.equal(claim1.body.retryCount, 1);
  const token1 = claim1.body.claimToken;

  // Concurrent claim while lease is active must fail (409)
  const claimConcurrent = await call('POST', '/v1/entities/claim', { transferId: tidLease }, 'tokB');
  assert.equal(claimConcurrent.status, 409);
  assert.equal(claimConcurrent.body.error, 'already_claimed_or_expired');

  // Simulate lease expiry -> target server reclaims with fresh claimToken
  state.transfers.get(tidLease).claim_expires_ms = Date.now() - 1000;
  const claim2 = await call('POST', '/v1/entities/claim', { transferId: tidLease }, 'tokB');
  assert.equal(claim2.status, 200);
  assert.equal(claim2.body.retryCount, 2);
  const token2 = claim2.body.claimToken;
  assert.notEqual(token2, token1);

  // Stale claimToken1 is rejected on /complete (409), fresh claimToken2 succeeds (200)
  const staleComplete = await call('POST', '/v1/entities/complete', { transferId: tidLease, claimToken: token1 }, 'tokB');
  assert.equal(staleComplete.status, 409);
  assert.equal(staleComplete.body.error, 'invalid_or_expired_claim');

  const okComplete = await call('POST', '/v1/entities/complete', { transferId: tidLease, claimToken: token2 }, 'tokB');
  assert.equal(okComplete.status, 200);
  assert.equal(okComplete.body.status, 'spawned');
});

test('FB122526-1226 AppSec Fix #4: POST /v1/api-admin/entities/action force_rollback strictly restricts allowed states', async () => {
  const { createAdminOps } = require('../api/api/src/admin-ops');
  const transfers = new Map();
  const ownership = new Map();
  const now = Date.now();

  const conn = {
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
    execute: async (sql, params = []) => {
      const q = sql.replace(/\s+/g, ' ').trim();
      if (q.startsWith('SELECT * FROM fb_entity_transfers WHERE transfer_id=?')) {
        const hit = transfers.get(params[0]);
        return [hit ? [hit] : []];
      }
      if (q.startsWith("UPDATE fb_entity_transfers SET status='quarantined', quarantine_reason='operator_rollback_requested'")) {
        const r = transfers.get(params[1]);
        if (r) { r.status = 'quarantined'; r.quarantine_reason = 'operator_rollback_requested'; r.claim_token = null; r.claim_expires_ms = null; }
        return [{ affectedRows: r ? 1 : 0 }];
      }
      if (q.startsWith("UPDATE fb_pcd_ownership SET status='quarantined'")) {
        const r = ownership.get(params[1]);
        if (r) { r.status = 'quarantined'; r.active_transfer_id = params[0]; }
        return [{ affectedRows: r ? 1 : 0 }];
      }
      throw new Error(`Unhandled admin mock SQL: ${q}`);
    }
  };
  const pool = {
    execute: async (sql, params = []) => {
      const q = sql.replace(/\s+/g, ' ').trim();
      if (q.startsWith('SELECT username, expires_at_ms FROM fb_api_sessions')) {
        return [[{ username: 'admin', expires_at_ms: Date.now() + 60000 }]];
      }
      return conn.execute(sql, params);
    },
    getConnection: async () => conn
  };

  const adminOps = createAdminOps({
    pool,
    sendJson: (res, status, body) => { res.writeHead(status); res.end(JSON.stringify(body)); },
    readJson,
    bearerToken: (req) => (req.headers.authorization || '').replace(/^Bearer\s+/i, ''),
    auditEvent: async () => {},
    getEntityTransferPolicy: async () => ({ quarantineTtlMs: 86400000 })
  });

  async function callForceRollback(transferId) {
    const req = makeReq('POST', '/v1/api-admin/entities/action', { transferId, action: 'force_rollback' }, { authorization: 'Bearer admintok' });
    const { res, out } = makeRes();
    const handled = await adminOps.handleAdminRoute(req, res, new URL('http://localhost/v1/api-admin/entities/action'));
    assert.equal(handled, true);
    return out;
  }

  const cases = [
    { status: 'staging', claim_expires_ms: null, expect: 409, error: 'cannot_rollback_in_current_state' },
    { status: 'claimed', claim_expires_ms: now + 30000, expect: 409, error: 'cannot_rollback_claimed_or_spawned' },
    { status: 'spawned', claim_expires_ms: null, expect: 409, error: 'cannot_rollback_claimed_or_spawned' },
    { status: 'rollback_claimed', claim_expires_ms: now + 30000, expect: 409, error: 'cannot_rollback_in_current_state' },
    { status: 'rollback_claimed', claim_expires_ms: now - 1000, expect: 200, error: null },
    { status: 'pending', claim_expires_ms: null, expect: 200, error: null },
    { status: 'quarantined', claim_expires_ms: null, expect: 200, error: null }
  ];

  for (const c of cases) {
    const tid = randomUUID();
    transfers.set(tid, {
      transfer_id: tid,
      ownership_id: null,
      owner_player_id: null,
      source_server_id: 'sA',
      target_server_id: 'sB',
      status: c.status,
      claim_expires_ms: c.claim_expires_ms
    });
    const res = await callForceRollback(tid);
    assert.equal(res.status, c.expect, `Expected ${c.expect} for status=${c.status} (claim_expires_ms=${c.claim_expires_ms})`);
    if (c.error) assert.equal(res.body.error, c.error);
    if (c.expect === 200) assert.equal(transfers.get(tid).status, 'quarantined');
  }
});

test('FB122926-0431: experimentalFeatures.entityPortalSync=false fails closed on stage/commit/claim while keeping quarantine & rollback reachable', async () => {
  const playerId = randomUUID();
  const h = createHarness({
    consentedPlayers: new Set([playerId]),
    experimentalFeatures: { entityPortalSync: false }
  });

  // Seed a claimed transfer and a quarantined transfer before disabling the feature flag
  const claimedTid = randomUUID();
  const claimToken = randomUUID();
  h.state.transfers.set(claimedTid, {
    transfer_id: claimedTid,
    ownership_id: null,
    owner_player_id: playerId,
    source_server_id: 'sA',
    target_server_id: 'sB',
    status: 'claimed',
    claim_token: claimToken,
    claim_expires_ms: Date.now() + 30000,
    expires_at_ms: Date.now() + 120000
  });
  const quarantinedTid = randomUUID();
  h.state.transfers.set(quarantinedTid, {
    transfer_id: quarantinedTid,
    ownership_id: null,
    owner_player_id: playerId,
    source_server_id: 'sA',
    target_server_id: 'sB',
    status: 'quarantined',
    quarantine_reason: 'spawn_failed',
    entity_type_id: 'minecraft:wolf',
    expires_at_ms: Date.now() + 86400000
  });

  // 1. stage, commit, claim must all return 403 experimental_feature_disabled even with policy.enabled=true
  const stageRes = await h.call('POST', '/v1/entities/stage', {
    sourceServerId: 'sA', targetServerId: 'sB', ownerPlayerId: playerId,
    entities: [{ operationId: 'op-exp-1', entityUid: 'e-1', typeId: 'minecraft:wolf', serializedState: { typeId: 'minecraft:wolf' } }]
  }, 'tokA');
  assert.equal(stageRes.status, 403);
  assert.equal(stageRes.body.error, 'experimental_feature_disabled');
  assert.equal(stageRes.body.feature, 'entityPortalSync');

  const commitRes = await h.call('POST', '/v1/entities/commit', {
    sourceServerId: 'sA', transferIds: [claimedTid]
  }, 'tokA');
  assert.equal(commitRes.status, 403);
  assert.equal(commitRes.body.error, 'experimental_feature_disabled');

  const claimRes = await h.call('POST', '/v1/entities/claim', {
    serverId: 'sB', transferId: quarantinedTid
  }, 'tokB');
  assert.equal(claimRes.status, 403);
  assert.equal(claimRes.body.error, 'experimental_feature_disabled');

  // 2. quarantine and player self-rollback (/pen) MUST stay reachable while disabled
  const qRes = await h.call('POST', '/v1/entities/quarantine', {
    serverId: 'sB', transferId: claimedTid, claimToken, reason: 'chunk_unloaded'
  }, 'tokB');
  assert.equal(qRes.status, 200);
  assert.equal(qRes.body.status, 'quarantined');

  const rbListRes = await h.call('POST', '/v1/entities/rollback', {
    sourceServerId: 'sA', action: 'list', initiatedBy: 'player_pen', ownerPlayerId: playerId
  }, 'tokA');
  assert.equal(rbListRes.status, 200);
  assert.ok(Array.isArray(rbListRes.body.transfers));
});

test('FB122926-0431: admin experimental settings enforce strict boolean allowlist and audit; server.js exposes flag in summary/heartbeat/sten route', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { createAdminOps } = require('../api/api/src/admin-ops');

  const audits = [];
  let features = { entityPortalSync: false };
  const setExperimentalFeatures = async (patch) => {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return { ok: false, error: 'invalid_features_payload' };
    const keys = Object.keys(patch);
    if (!keys.length) return { ok: false, error: 'empty_features_patch' };
    for (const k of keys) {
      if (k !== 'entityPortalSync') return { ok: false, error: 'unknown_experimental_feature', feature: k };
      if (typeof patch[k] !== 'boolean') return { ok: false, error: 'invalid_experimental_feature_value', feature: k };
    }
    features = { ...features, ...patch };
    return { ok: true, features: { ...features } };
  };
  const pool = {
    execute: async (sql) => {
      if (sql.includes('fb_api_sessions')) return [[{ username: 'admin', expires_at_ms: Date.now() + 60000 }]];
      return [[]];
    },
    query: async () => [[]]
  };
  const adminOps = createAdminOps({
    pool,
    sendJson: (res, status, body) => { res.writeHead(status); res.end(JSON.stringify(body)); },
    readJson,
    bearerToken: (req) => (req.headers.authorization || '').replace(/^Bearer\s+/i, ''),
    auditEvent: async (ev, outcome) => { audits.push({ ev, outcome }); },
    getExperimentalFeatures: async () => ({ ...features }),
    setExperimentalFeatures
  });

  async function callAdmin(method, pathname, body) {
    const req = makeReq(method, pathname, body, { authorization: 'Bearer admintok' });
    const { res, out } = makeRes();
    const handled = await adminOps.handleAdminRoute(req, res, new URL(`http://localhost${pathname}`));
    assert.equal(handled, true);
    return out;
  }

  const getInitial = await callAdmin('GET', '/v1/api-admin/settings/experimental');
  assert.equal(getInitial.status, 200);
  assert.deepEqual(getInitial.body.features, { entityPortalSync: false });

  const badUnknown = await callAdmin('POST', '/v1/api-admin/settings/experimental', { features: { unknownFlag: true } });
  assert.equal(badUnknown.status, 400);
  assert.equal(badUnknown.body.error, 'unknown_experimental_feature');

  const badType = await callAdmin('POST', '/v1/api-admin/settings/experimental', { features: { entityPortalSync: 'yes' } });
  assert.equal(badType.status, 400);
  assert.equal(badType.body.error, 'invalid_experimental_feature_value');

  const okEnable = await callAdmin('POST', '/v1/api-admin/settings/experimental', { features: { entityPortalSync: true } });
  assert.equal(okEnable.status, 200);
  assert.deepEqual(okEnable.body.features, { entityPortalSync: true });
  assert.equal(audits.at(-1).ev, 'experimental_feature_updated');
  assert.equal(audits.at(-1).outcome, 'eps=1,cpcd=0');

  // Verify server.js exposes experimentalFeatures in summary, heartbeat, and POST /v1/sten/settings/experimental
  const serverSrc = fs.readFileSync(path.resolve(__dirname, '../api/api/src/server.js'), 'utf8');
  assert.match(serverSrc, /DEFAULT_EXPERIMENTAL_FEATURES\s*=\s*Object\.freeze\(\{\s*entityPortalSync:\s*false,\s*customPcdEntries:\s*false\s*\}\)/);
  assert.match(serverSrc, /url\.pathname === '\/v1\/sten\/settings\/experimental'/);
  assert.match(serverSrc, /authorizeSpiServer\(req, serverId\)/);
  assert.match(serverSrc, /experimentalFeatures:\s*await getExperimentalFeatures\(\)/);
  assert.match(serverSrc, /checkEntityExperimentalFlag/);
});

test('Stage 5: unattended transfer to sleeping/offline server rejected when allowUnattendedToSleeping is false', async () => {
  const { call, state } = createHarness();
  state.servers.set('sB', { server_id: 'sB', status: 'offline', auth_token_hash: 'hB' });
  state.policy = { ...state.policy, enabled: true, mode: 'all_allowed', allowUnattendedToSleeping: false };

  const blocked = await call('POST', '/v1/entities/stage', {
    sourceServerId: 'sA',
    targetServerId: 'sB',
    operationId: 'op-sleep-blocked-1',
    transferMode: 'unattended',
    entities: [{ entity: { typeId: 'minecraft:sheep', health: 8, maxHealth: 8 } }]
  }, 'tokA');
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.error, 'unattended_target_sleeping');

  // When allowUnattendedToSleeping is enabled, staging unattended transfer to offline server is allowed.
  state.policy = { ...state.policy, allowUnattendedToSleeping: true };
  const allowed = await call('POST', '/v1/entities/stage', {
    sourceServerId: 'sA',
    targetServerId: 'sB',
    operationId: 'op-sleep-allowed-1',
    transferMode: 'unattended',
    entities: [{ entity: { typeId: 'minecraft:sheep', health: 8, maxHealth: 8 } }]
  }, 'tokA');
  assert.equal(allowed.status, 201);
  assert.equal(allowed.body.staged.length, 1);
});
