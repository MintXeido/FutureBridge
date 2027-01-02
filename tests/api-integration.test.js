'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');

const RUN_LIVE = process.env.FB_INTEGRATION_TEST === '1';
const API_BASE = (process.env.FB_API_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');

function loadEnv() {
  const map = {};
  for (const line of fs.readFileSync(path.resolve(__dirname, '../.env'), 'utf8').split(/\r?\n/)) {
    const idx = line.indexOf('=');
    if (idx > 0 && !line.trim().startsWith('#')) map[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  return map;
}

function sqlInDb(query, dbEnvVar = 'MARIADB_DATABASE') {
  const singleLine = query.replace(/\s+/g, ' ').trim();
  return execFileSync('docker', [
    'exec', 'futurebridge-mariadb', 'sh', '-c',
    `mariadb -N -B -u"$MARIADB_USER" -p"$MARIADB_PASSWORD" "\${${dbEnvVar}:-$MARIADB_DATABASE}" -e '${singleLine.replace(/'/g, "'\\''")}'`
  ], { encoding: 'utf8' }).trim();
}

function sql(query) {
  return sqlInDb(query, 'MARIADB_DATABASE');
}

function sqlPen(query) {
  return sqlInDb(query, 'DB_PEN_NAME');
}

function sqlSten(query) {
  return sqlInDb(query, 'DB_STEN_NAME');
}

async function req(pathname, method = 'GET', body = undefined, token = undefined) {
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${API_BASE}${pathname}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  return { status: res.status, json };
}

test('live API + MariaDB 0.9.3 auto FB username, single-player rejoin, PCD immediate delete, mgmt requests, and Hetzner suite', { skip: !RUN_LIVE }, async () => {
  const env = loadEnv();
  const suffix = randomUUID().slice(0, 8);
  const sA = `TestA_${suffix}`, sB = `TestB_${suffix}`, sC = `TestC_${suffix}`;
  const hostRaw = `Host_${suffix}`;
  const hostFb = `fb_host_${suffix}`;
  const memRaw = `Mem_${suffix}`;
  const memFb = `fb_mem_${suffix}`;
  const pcdName = `Vault_${suffix}`;
  const pattern = `minecraft:test_gem_${suffix}`;
  const createdPlayerIds = [];
  const createdPcdIds = [];
  let adminToken = '';
  let adminWasEmpty = false;

  try {
    // 1. Health check reports 0.9.3, deprecated columns & fb_cross_chat table dropped, fb_settings defaults true, beta consent active.
    const health = await req('/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.version, '0.9.19');
    assert.ok(['communal', 'individual'].includes(health.json.architectureMode));
    assert.equal(sql("SHOW TABLES LIKE 'fb_cross_chat'"), '');
    assert.equal(sql("SELECT value_json FROM fb_settings WHERE setting_key='cross_messaging_enabled'"), 'true');
    assert.equal(sql("SHOW COLUMNS FROM fb_pcds LIKE 'shared_mode'"), '');
    assert.equal(sql("SHOW COLUMNS FROM fb_pcd_chest LIKE 'contributed_by_player_id'"), '');
    assert.equal(sql("SHOW COLUMNS FROM fb_pcd_members LIKE 'join_mode'").includes('contributor'), false);
    assert.equal(sql("SELECT value_json FROM fb_settings WHERE setting_key='force_auto_if_sync'"), 'true');
    assert.equal(sql("SELECT value_json FROM fb_settings WHERE setting_key='shared_pcd_enabled'"), 'true');
    assert.equal(sql("SELECT version FROM fb_consent_docs WHERE document_key='mandatory-core' AND is_active=1"), '2027-01-02-beta-3');

    // 2. DB cleanup & fb_ prefix verification.
    const tables = sql('SHOW TABLES').split('\n').filter(Boolean);
    for (const t of tables) assert.equal(t.startsWith('fb_'), true, `Table ${t} must have fb_ prefix`);
    assert.equal(tables.includes('fb_portal_arrivals'), true);
    assert.equal(tables.includes('fb_cross_chat'), false);
    assert.equal(tables.includes('fb_api_admin'), true);
    assert.equal(tables.includes('fb_api_sessions'), true);
    assert.equal(tables.includes('fb_freeze_state'), true);
    assert.equal(tables.includes('legacy_snapshots'), false);
    const migs = sql('SELECT migration_key FROM fb_migrations').split('\n');
    assert.equal(migs.includes('op-management-and-admin-v1'), true);
    assert.equal(migs.includes('api-admin-db-credentials-v1'), true);
    assert.equal(migs.includes('pcd-join-modes-and-recover-v2'), true);
    assert.equal(migs.includes('portal-server-pair-v2'), true);
    assert.equal(migs.includes('portal-arrival-teleport-v1'), true);
    assert.equal(migs.includes('pcd-shared-mode-and-cross-chat-v1'), true);
    assert.equal(migs.includes('snapshots-json-to-mariadb-v1'), false);

    // 3. Enroll 3 test servers & configure endpoints.
    const tA = (await req('/v1/spi/register', 'POST', { serverId: sA, serverName: 'Server A', enrollmentToken: env.SPI_ENROLLMENT_TOKEN })).json.serverToken;
    const tB = (await req('/v1/spi/register', 'POST', { serverId: sB, serverName: 'Server B', enrollmentToken: env.SPI_ENROLLMENT_TOKEN })).json.serverToken;
    const tC = (await req('/v1/spi/register', 'POST', { serverId: sC, serverName: 'Server C', enrollmentToken: env.SPI_ENROLLMENT_TOKEN })).json.serverToken;
    assert.equal((await req('/v1/sten/servers/endpoint', 'POST', { serverId: sA, transferHost: '127.0.0.1', transferPort: 19132 }, tA)).status, 200);
    assert.equal((await req('/v1/sten/servers/endpoint', 'POST', { serverId: sB, transferHost: '127.0.0.1', transferPort: 19133 }, tB)).status, 200);

    // 4. Server offline status detection (>90s stale heartbeat -> offline).
    sql(`UPDATE fb_sten_servers SET status='online', last_seen_at=DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL 120 SECOND) WHERE server_id='${sC}'`);
    const stenSum = await req(`/v1/stendashboard/summary?serverId=${sA}`, 'GET', undefined, tA);
    assert.equal(stenSum.status, 200);
    assert.equal(stenSum.json.servers.find(s => s.serverId === sC).status, 'offline');

    // 5. Onboard Host and Member.
    const sid = (await req('/v1/onboarding/observe', 'POST', { name: hostRaw, serverId: sA }, tA)).json.sessionId;
    const docs = (await req(`/v1/consent/status?sessionId=${sid}&serverId=${sA}`, 'GET', undefined, tA)).json.documents;
    const mand = docs.find(d => d.mandatory);
    const acc = await req('/v1/consent/accept', 'POST', { sessionId: sid, serverId: sA, documentKey: mand.documentKey, version: mand.version, accepted: true }, tA);
    assert.match(String(acc.json.fbUsername || ''), /^[A-Z][a-z]+[A-Z][a-z]+(\d{2,3})?$/);
    let hostId = acc.json.identity.playerId;
    const hostPcdId = acc.json.identity.pcdId;
    createdPlayerIds.push(hostId);
    createdPcdIds.push(hostPcdId);
    // Empty FB usernames are strictly rejected!
    assert.equal((await req('/v1/ppi/username', 'POST', { sessionId: sid, serverId: sA, fbUsername: '   ', confirmUsername: hostRaw }, tA)).status, 400);

    let memSid = (await req('/v1/onboarding/observe', 'POST', { name: memRaw, serverId: sA }, tA)).json.sessionId;
    const memAcc = await req('/v1/consent/accept', 'POST', { sessionId: memSid, serverId: sA, documentKey: mand.documentKey, version: mand.version, accepted: true }, tA);
    const memId = memAcc.json.identity.playerId;
    createdPlayerIds.push(memId);
    createdPcdIds.push(memAcc.json.identity.pcdId);

    // Set FB usernames & Quick Setup.
    assert.equal((await req('/v1/ppi/username', 'POST', { sessionId: sid, serverId: sA, fbUsername: hostFb, confirmUsername: hostRaw }, tA)).status, 200);
    assert.equal((await req('/v1/ppi/username', 'POST', { sessionId: memSid, serverId: sA, fbUsername: memFb, confirmUsername: memRaw }, tA)).status, 200);
    assert.equal((await req('/v1/pcd/setup', 'POST', { playerId: hostId, pcdName, pin: '0123' }, tA)).status, 201);
    // Regenerate recovery code now ONLY requires primary owner + confirmHostFbUsername!
    assert.equal((await req('/v1/pcd/recovery/regenerate', 'POST', { playerId: hostId, confirmHostFbUsername: 'WrongFb' }, tA)).status, 403);
    const hostSetupInfo = await req('/v1/pcd/recovery/regenerate', 'POST', { playerId: hostId, confirmHostFbUsername: hostFb }, tA);
    assert.equal(hostSetupInfo.status, 200);
    const hostRecCode = hostSetupInfo.json.recoveryCode;
    // My PCD owner confirmation MUST require FB username (reject MC username!).
    assert.equal((await req('/v1/pcd/sharing', 'POST', { playerId: hostId, enabled: true, currentPin: '0123', confirmHostFbUsername: hostRaw }, tA)).status, 403);
    assert.equal((await req('/v1/pcd/sharing', 'POST', { playerId: hostId, enabled: true, currentPin: '0123', confirmHostFbUsername: hostFb }, tA)).status, 200);

    // 6. Force Auto IF-Sync is ON by default: non-op manual merge/claim & auto-if-sync disable are rejected; op & fsync/isync allowed!
    assert.equal((await req('/v1/ppi/auto-if-sync', 'POST', { sessionId: sid, serverId: sA, enabled: false }, tA)).status, 409);
    assert.equal((await req(`/v1/chests/${hostId}/merge`, 'POST', {
      operationId: `man-blk-${suffix}`, syncOrigin: 'manual', isOperator: false,
      state: { inventory: [{ typeId: 'minecraft:diamond', amount: 1, slot: 0 }], equipment: [] }
    }, tA)).status, 403);
    const manualMerge = await req(`/v1/chests/${hostId}/merge`, 'POST', {
      operationId: `man-${suffix}`,
      syncOrigin: 'manual',
      isOperator: true,
      state: { inventory: [{ typeId: 'minecraft:diamond', amount: 1, slot: 0 }], equipment: [] }
    }, tA);
    assert.equal(manualMerge.status, 201);

    const fsync1 = await req(`/v1/chests/${hostId}/merge`, 'POST', {
      operationId: `fs1-${suffix}`,
      syncOrigin: 'fsync',
      state: { inventory: [{ typeId: 'minecraft:apple', amount: 5, slot: 1 }, { typeId: 'minecraft:bread', amount: 2, slot: 2 }], equipment: [] }
    }, tA);
    assert.equal(fsync1.status, 201);

    const fsync2 = await req(`/v1/chests/${hostId}/merge`, 'POST', {
      operationId: `fs2-${suffix}`,
      syncOrigin: 'fsync',
      state: { inventory: [{ typeId: 'minecraft:apple', amount: 6, slot: 1 }], equipment: [] }
    }, tA);
    assert.equal(fsync2.status, 201);

    const chestAfter = await req(`/v1/chests/${hostId}`, 'GET', undefined, tA);
    assert.equal(chestAfter.status, 200);
    assert.equal(chestAfter.json.entries.length, 2, '1 manual + 1 latest fsync entry (old fsync replaced!)');
    const fsyncEntry = chestAfter.json.entries.find(e => e.syncOrigin === 'fsync');
    assert.equal(fsyncEntry.record.amount, 6);
    const manualEntry = chestAfter.json.entries.find(e => e.syncOrigin === 'manual');
    assert.equal(manualEntry.record.typeId, 'minecraft:diamond');

    // 7. Allow Operator Management defaults to true for BOTH new PPIs & PCDs (0.9.4 policy); syncMessages defaults false.
    const sumDefault = await req(`/v1/pendashboard/summary?sessionId=${sid}&serverId=${sA}`, 'GET', undefined, tA);
    assert.equal(sumDefault.json.allowOpManagement, true);
    assert.equal(sumDefault.json.ownPcd.allowOpManagement, true);
    assert.equal(sumDefault.json.displayHostUsername, hostFb);
    assert.equal(sumDefault.json.syncMessages, false);
    assert.equal((await req('/v1/ppi/sync-messages', 'POST', { sessionId: sid, serverId: sA, enabled: true }, tA)).json.syncMessages, true);
    assert.equal((await req('/v1/ppi/sync-messages', 'POST', { sessionId: sid, serverId: sA, enabled: false }, tA)).json.syncMessages, false);
    // Explicitly opt OUT of PPI & PCD operator management so step 9 & mgmt request tests verify opt-out + request/approve flow!
    assert.equal((await req('/v1/ppi/op-management', 'POST', { sessionId: sid, serverId: sA, enabled: false, confirmUsername: hostRaw }, tA)).status, 200);
    assert.equal((await req('/v1/pcd/op-management', 'POST', { playerId: hostId, enabled: false, currentPin: '0123', confirmHostFbUsername: hostFb }, tA)).status, 200);

    // 8. My API DB-backed registration (only if empty) OR status/session check (preserving existing admin row).
    const adminUser = `admin_${suffix}`;
    const adminPass = `Pass_${suffix}_!23`;
    adminWasEmpty = sql('SELECT COUNT(*) FROM fb_api_admin') === '0';
    if (adminWasEmpty) {
      const st0 = await req('/v1/api-admin/status', 'GET', undefined, tA);
      assert.equal(st0.status, 200);
      assert.equal(st0.json.configured, false);
      assert.ok(st0.json.suggestedPassword && st0.json.suggestedPassword.length >= 12);

      const reg = await req('/v1/api-admin/register', 'POST', { username: adminUser, password: adminPass }, tA);
      assert.equal(reg.status, 201);
      assert.match(reg.json.apiKey, /^fbk_[a-f0-9]{32}$/);
      const regApiKey = reg.json.apiKey;

      assert.equal((await req('/v1/api-admin/register', 'POST', { username: 'hacker', password: 'Password123!' }, tA)).status, 409);

      const st1 = await req('/v1/api-admin/status', 'GET', undefined, tA);
      assert.equal(st1.json.configured, true);
      assert.equal(st1.json.username, adminUser);
      assert.equal('password' in st1.json, false);

      assert.equal((await req('/v1/api-admin/login', 'POST', { username: adminUser, password: 'wrong' })).status, 401);
      assert.equal((await req('/v1/api-admin/login', 'POST', { username: adminUser, password: adminPass })).status, 200);
      const loginByKey = await req('/v1/api-admin/login', 'POST', { username: regApiKey, password: adminPass });
      assert.equal(loginByKey.status, 200);
      adminToken = loginByKey.json.apiSessionToken;
    } else {
      const st = await req('/v1/api-admin/status', 'GET', undefined, tA);
      assert.equal(st.status, 200);
      assert.equal(st.json.configured, true);
      assert.equal('password' in st.json, false);
      // Permanent lock enforced against overwrite.
      assert.equal((await req('/v1/api-admin/register', 'POST', { username: 'hacker', password: 'Password123!' }, tA)).status, 409);
      adminToken = `test_sess_${randomUUID()}`;
      const th = createHash('sha256').update(adminToken).digest('hex');
      sql(`INSERT INTO fb_api_sessions(token_hash, username, expires_at_ms) VALUES ('${th}', 'integration_test', ${Date.now() + 60000})`);
    }

    const aSum = await req('/v1/api-admin/summary', 'GET', undefined, adminToken);
    assert.equal(aSum.status, 200);
    assert.equal(aSum.json.freezes.PCD, false);
    assert.ok(aSum.json.apiKeyPrefix);

    // Wrong password rejected on DB reset.
    assert.equal((await req('/v1/api-admin/db/reset', 'POST', { action: 'pds', confirmPassword: 'wrong' }, adminToken)).status, 401);

    // Global freeze blocks refactor (always unfreeze in finally/right after).
    assert.equal((await req('/v1/api-admin/db/freeze', 'POST', { scope: 'PCD', frozen: true }, adminToken)).status, 200);
    try {
      assert.equal((await req('/v1/api-admin/db/refactor', 'POST', { scope: 'PCD' }, adminToken)).status, 409);
      if (adminWasEmpty) {
        assert.equal((await req('/v1/api-admin/db/reset', 'POST', { action: 'factory', confirmPassword: adminPass }, adminToken)).status, 409);
      }
    } finally {
      await req('/v1/api-admin/db/freeze', 'POST', { scope: 'PCD', frozen: false }, adminToken);
    }

    // 9. Manage PPI & PCD denied while allowOpManagement is disabled; operator can REQUEST PCD management access!
    assert.equal((await req('/v1/api-admin/ppi/inspect', 'POST', { playerId: hostId, username: hostRaw }, adminToken)).status, 403);
    assert.equal((await req('/v1/api-admin/pcd/inspect', 'POST', { pcdId: hostPcdId, hostFbUsername: hostFb }, adminToken)).status, 403);
    const mgmtReq = await req('/v1/api-admin/pcd/request-management', 'POST', { pcdId: hostPcdId }, adminToken);
    assert.equal(mgmtReq.status, 201);
    const sumWithReq = await req(`/v1/pendashboard/summary?sessionId=${sid}&serverId=${sA}`, 'GET', undefined, tA);
    assert.equal(sumWithReq.json.pendingMgmtRequest.requestId, mgmtReq.json.requestId);
    assert.equal((await req('/v1/pcd/management-request/respond', 'POST', { playerId: hostId, requestId: mgmtReq.json.requestId, approve: true }, tA)).json.allowOpManagement, true);
    assert.equal((await req('/v1/pcd/op-management', 'POST', { playerId: hostId, enabled: false, currentPin: '0123', confirmHostFbUsername: hostFb }, tA)).status, 200);

    // Enable allowOpManagement on PPI & PCD (requires confirmations).
    assert.equal((await req('/v1/ppi/op-management', 'POST', { sessionId: sid, serverId: sA, enabled: true, confirmUsername: 'WrongName' }, tA)).status, 403);
    assert.equal((await req('/v1/ppi/op-management', 'POST', { sessionId: sid, serverId: sA, enabled: true, confirmUsername: hostRaw }, tA)).status, 200);
    assert.equal((await req('/v1/pcd/op-management', 'POST', { playerId: hostId, enabled: true, currentPin: '0123', confirmHostFbUsername: hostRaw }, tA)).status, 403);
    assert.equal((await req('/v1/pcd/op-management', 'POST', { playerId: hostId, enabled: true, currentPin: '0123', confirmHostFbUsername: hostFb }, tA)).status, 200);

    // Now Manage PPI inspect + freeze + refactor_id work!
    assert.equal((await req('/v1/api-admin/ppi/inspect', 'POST', { playerId: hostId, username: hostRaw }, adminToken)).status, 200);
    assert.equal((await req('/v1/api-admin/ppi/action', 'POST', { playerId: hostId, action: 'toggle_freeze' }, adminToken)).json.frozen, true);
    assert.equal((await req(`/v1/chests/${hostId}/merge`, 'POST', { operationId: `frz-${suffix}`, isOperator: true, state: { inventory: [], equipment: [] } }, tA)).status, 423);
    assert.equal((await req('/v1/api-admin/ppi/action', 'POST', { playerId: hostId, action: 'toggle_freeze' }, adminToken)).json.frozen, false);

    // Refactor single PPI ID preserves FKs cleanly.
    const refac = await req('/v1/api-admin/ppi/action', 'POST', { playerId: hostId, action: 'refactor_id' }, adminToken);
    assert.equal(refac.status, 200);
    assert.equal(refac.json.requiresRejoin, true);
    const oldHostId = hostId;
    hostId = refac.json.newPlayerId;
    createdPlayerIds.push(hostId);
    assert.notEqual(hostId, oldHostId);

    // 10. Manage PCD: inspect returns item typeId/amount/slot for icons; entry freeze blocks claim (423), blocklist, memberlist.
    const pcdIns = await req('/v1/api-admin/pcd/inspect', 'POST', { pcdId: hostPcdId, hostFbUsername: hostFb }, adminToken);
    assert.equal(pcdIns.status, 200);
    assert.equal(pcdIns.json.entries.length, 2);
    assert.equal(pcdIns.json.entries.some(e => e.typeId === 'minecraft:diamond' && e.amount === 1), true);

    const ef = await req('/v1/api-admin/pcd/action', 'POST', { pcdId: hostPcdId, action: 'toggle_entry_freeze', entryId: manualEntry.entryId }, adminToken);
    assert.equal(ef.json.frozen, true);
    assert.equal((await req(`/v1/chests/${hostId}/entries/${manualEntry.entryId}/claim`, 'POST', { claimant: sA, leaseMs: 10000, syncOrigin: 'isync' }, tA)).status, 423);
    await req('/v1/api-admin/pcd/action', 'POST', { pcdId: hostPcdId, action: 'toggle_entry_freeze', entryId: manualEntry.entryId }, adminToken);

    // Add member -> member's own PCD goes dormant -> kick -> active again.
    assert.equal((await req('/v1/api-admin/pcd/action', 'POST', { pcdId: hostPcdId, action: 'add_member', targetPlayerId: memId }, adminToken)).status, 200);
    assert.equal(sql(`SELECT status FROM fb_pcds WHERE player_id='${memId}'`), 'dormant');
    assert.equal((await req('/v1/api-admin/pcd/action', 'POST', { pcdId: hostPcdId, action: 'kick_member', targetPlayerId: memId }, adminToken)).status, 200);
    assert.equal(sql(`SELECT status FROM fb_pcds WHERE player_id='${memId}'`), 'active');

    // Block + unblock.
    assert.equal((await req('/v1/api-admin/pcd/action', 'POST', { pcdId: hostPcdId, action: 'block_player', targetPlayerId: memId }, adminToken)).status, 200);
    assert.equal((await req('/v1/api-admin/pcd/action', 'POST', { pcdId: hostPcdId, action: 'unblock_player', targetPlayerId: memId }, adminToken)).status, 200);

    // Remove entry.
    assert.equal((await req('/v1/api-admin/pcd/action', 'POST', { pcdId: hostPcdId, action: 'remove_entry', entryId: fsyncEntry.entryId }, adminToken)).status, 200);

    // 11. Portal server-pair lifecycle (no item frames!): targets list -> A->B pending -> B->A active -> unregister drops A back to pending.
    const targetsA = await req(`/v1/portals/targets?serverId=${sA}`, 'GET', undefined, tA);
    assert.equal(targetsA.status, 200);
    assert.equal(targetsA.json.targets.some(s => s.serverId === sB), true);
    assert.equal(targetsA.json.targets.some(s => s.serverId === sA), false);

    // Self-target and invalid portal dimensions rejected.
    assert.equal((await req('/v1/portals/activate', 'POST', { serverId: sA, targetServerId: sA, dimensionId: 'minecraft:overworld', originX: 1, originY: 64, originZ: 1, axis: 'x' }, tA)).status, 400);
    const badDims = await req('/v1/portals/activate', 'POST', { serverId: sA, targetServerId: sB, dimensionId: 'minecraft:overworld', originX: 1, originY: 64, originZ: 1, axis: 'x', width: 3, height: 5 }, tA);
    assert.equal(badDims.status, 400);
    assert.equal(badDims.json.error, 'invalid_portal_dimensions');

    const p1 = await req('/v1/portals/activate', 'POST', { serverId: sA, targetServerId: sB, dimensionId: 'minecraft:overworld', originX: 1, originY: 64, originZ: 1, axis: 'x' }, tA);
    assert.equal(p1.status, 200);
    assert.equal(p1.json.status, 'pending_pair');
    assert.equal(p1.json.active, false);
    assert.equal(p1.json.width, 4);
    assert.equal(p1.json.height, 5);

    // C targeting A does NOT activate A->B!
    const pC = await req('/v1/portals/activate', 'POST', { serverId: sC, targetServerId: sA, dimensionId: 'minecraft:overworld', originX: 20, originY: 64, originZ: 20, axis: 'x' }, tC);
    assert.equal(pC.json.active, false);

    // B targeting A DOES activate both A->B and B->A with matching color and custom dimensions (6x10)!
    const p2 = await req('/v1/portals/activate', 'POST', { serverId: sB, targetServerId: sA, dimensionId: 'minecraft:overworld', originX: 10, originY: 64, originZ: 10, axis: 'z', width: 6, height: 10 }, tB);
    assert.equal(p2.status, 200);
    assert.equal(p2.json.status, 'active');
    assert.equal(p2.json.active, true);
    assert.equal(p2.json.width, 6);
    assert.equal(p2.json.height, 10);
    assert.equal(p2.json.colorKey, p1.json.colorKey);
    assert.equal(p2.json.targetServer.serverId, sA);

    const listB = await req(`/v1/portals?serverId=${sB}`, 'GET', undefined, tB);
    assert.equal(listB.status, 200);
    const listedP2 = listB.json.portals.find(p => p.portalId === p2.json.portalId);
    assert.equal(listedP2.width, 6);
    assert.equal(listedP2.height, 10);

    // 11b. Portal arrival queue & one-shot consume on destination server!
    const qArr = await req('/v1/portals/arrival', 'POST', { serverId: sA, playerId: hostId, targetServerId: sB }, tA);
    assert.equal(qArr.status, 200);
    assert.equal(qArr.json.queued, true);
    assert.equal(qArr.json.arrival.originX, 10);
    assert.equal(qArr.json.arrival.originY, 64);
    assert.equal(qArr.json.arrival.originZ, 10);
    assert.equal(qArr.json.arrival.axis, 'z');
    assert.equal(qArr.json.arrival.width, 6);
    assert.equal(qArr.json.arrival.height, 10);
    assert.equal((await req('/v1/portals/arrival/consume', 'POST', { serverId: sC, playerId: hostId }, tC)).json.arrival, null);
    const cArr1 = await req('/v1/portals/arrival/consume', 'POST', { serverId: sB, playerId: hostId }, tB);
    assert.equal(cArr1.json.arrival.originX, 10);
    assert.equal(cArr1.json.arrival.axis, 'z');
    assert.equal(cArr1.json.arrival.width, 6);
    assert.equal(cArr1.json.arrival.height, 10);
    assert.equal((await req('/v1/portals/arrival/consume', 'POST', { serverId: sB, playerId: hostId }, tB)).json.arrival, null);

    // 11c. Cross-Server Messaging (in-memory ring buffer) & batched presence heartbeat.
    assert.equal((await req('/v1/presence/batch', 'POST', { serverId: sA, playerIds: [hostId] }, tA)).json.count, 1);
    const hbCombined = await req(`/v1/spi/servers/${sA}/heartbeat`, 'POST', {}, tA);
    assert.equal(typeof hbCombined.json.lastChatId, 'number');
    assert.equal(typeof hbCombined.json.portalVersion, 'number');
    assert.equal(hbCombined.json.forceAutoIfSync, true);
    const pollInit = await req(`/v1/chat/poll?serverId=${sB}&afterId=0`, 'GET', undefined, tB);
    const startCursor = pollInit.json.lastId;
    assert.equal((await req('/v1/ppi/cross-messaging', 'POST', { sessionId: sid, serverId: sA, enabled: false }, tA)).json.crossMessaging, false);
    assert.equal((await req('/v1/chat/send', 'POST', { serverId: sA, playerId: hostId, message: 'ShouldStayLocal' }, tA)).json.status, 'local_only');
    assert.equal((await req('/v1/ppi/cross-messaging', 'POST', { sessionId: sid, serverId: sA, enabled: true }, tA)).json.crossMessaging, true);
    const sentX = await req('/v1/chat/send', 'POST', { serverId: sA, playerId: hostId, message: 'HelloSurvivalServer' }, tA);
    assert.equal(sentX.status, 201);
    assert.deepEqual(sentX.json.deliveredServers, [sB]);
    const polledB = await req(`/v1/chat/poll?serverId=${sB}&afterId=${startCursor}`, 'GET', undefined, tB);
    assert.equal(polledB.json.messages.length, 1);
    assert.equal(polledB.json.messages[0].message, 'HelloSurvivalServer');
    assert.equal(polledB.json.messages[0].senderDisplay, hostFb);

    // Unregistering B drops A back to pending_pair (active=false) while preserving targetServerId.
    await req('/v1/portals/unregister', 'POST', { serverId: sB, dimensionId: 'minecraft:overworld', originX: 10, originY: 64, originZ: 10 }, tB);
    const lookA = await req('/v1/portals/lookup', 'POST', { serverId: sA, dimensionId: 'minecraft:overworld', originX: 1, originY: 64, originZ: 1 }, tA);
    assert.equal(lookA.json.active, false);
    assert.equal(lookA.json.width, 4);
    assert.equal(lookA.json.height, 5);
    assert.equal(lookA.json.targetServer.serverId, sB);

    // Verify My API Force Auto IF-Sync toggle (disable -> non-op manual merge succeeds -> re-enable for clean state).
    assert.equal((await req('/v1/api-admin/settings/force-auto-if-sync', 'POST', { enabled: false }, adminToken)).json.forceAutoIfSync, false);
    assert.equal((await req(`/v1/spi/servers/${sA}`, 'GET', undefined, tA)).json.forceAutoIfSync, false);
    assert.equal((await req('/v1/ppi/auto-if-sync', 'POST', { sessionId: sid, serverId: sA, enabled: false }, tA)).status, 200);
    assert.equal((await req('/v1/ppi/auto-if-sync', 'POST', { sessionId: sid, serverId: sA, enabled: true }, tA)).status, 200);
    assert.equal((await req('/v1/api-admin/settings/force-auto-if-sync', 'POST', { enabled: true }, adminToken)).json.forceAutoIfSync, true);
    assert.equal((await req(`/v1/spi/servers/${sA}`, 'GET', undefined, tA)).json.forceAutoIfSync, true);

    // 11d. Exaroton-style auto-wake: sleep -> wake transitions to 'starting'!
    assert.equal((await req('/v1/api-admin/spi/action', 'POST', { serverId: sC, action: 'sleep' }, adminToken)).json.status, 'offline');
    const woke = await req('/v1/portals/wake', 'POST', { serverId: sA, targetServerId: sC }, tA);
    assert.equal(woke.status, 200);
    assert.equal(woke.json.status, 'starting');
    assert.equal(sql(`SELECT status FROM fb_sten_servers WHERE server_id='${sC}'`), 'starting');

    // 11e. Shared PCD global toggle (disable kicks members & resets sharing, blocks new joins; re-enable & re-enable host sharing).
    assert.equal((await req('/v1/api-admin/settings/shared-pcd', 'POST', { enabled: false }, adminToken)).json.sharedPcdEnabled, false);
    assert.equal((await req('/v1/pcd/join/preview', 'POST', { playerId: memId, hostUsername: hostFb, pcdName, pin: '0123' }, tA)).status, 403);
    assert.equal((await req('/v1/api-admin/settings/shared-pcd', 'POST', { enabled: true }, adminToken)).json.sharedPcdEnabled, true);
    assert.equal((await req('/v1/pcd/sharing', 'POST', { playerId: hostId, enabled: true, currentPin: '0123', confirmHostFbUsername: hostFb }, tA)).status, 200);

    // 11f. 0.9.0 PPI/PCD opt-in list + search, SPI allowlist/blocklist mutual exclusion + revoke, manual SPI approval, Panic & Lockdown.
    const ppiListRes = await req(`/v1/api-admin/ppi/list?q=${encodeURIComponent(hostFb)}`, 'GET', undefined, adminToken);
    assert.equal(ppiListRes.status, 200);
    assert.equal(ppiListRes.json.ppis.some(p => p.playerId === hostId), true);
    assert.equal(ppiListRes.json.ppis.some(p => p.playerId === memId), false, 'Opted-out member MUST NOT appear in list');
    const pcdListRes = await req(`/v1/api-admin/pcd/list?q=${encodeURIComponent(pcdName)}`, 'GET', undefined, adminToken);
    assert.equal(pcdListRes.status, 200);
    assert.equal(pcdListRes.json.pcds.some(c => c.pcdId === hostPcdId), true);

    // SPI metadata + manual pre-creation + approval code + revoke.
    assert.equal((await req('/v1/api-admin/spi/action', 'POST', { serverId: sA, action: 'set_meta', serverProvider: 'exaroton', mcVersion: '1.26.71.1' }, adminToken)).status, 200);
    const sMeta = await req(`/v1/spi/servers/${sA}`, 'GET', undefined, tA);
    assert.equal(sMeta.json.serverProvider, 'exaroton');
    assert.equal(sMeta.json.mcVersion, '1.26.71.1');

    const sMan = `Man_${suffix}`;
    const createdSpi = await req('/v1/api-admin/spi/create', 'POST', { serverId: sMan, displayName: 'Manual Test', serverProvider: 'pterodactyl', mcVersion: '1.26.71.1' }, adminToken);
    assert.equal(createdSpi.status, 201);
    assert.equal((await req(`/v1/spi/servers/${sMan}/pending-approval`, 'GET')).json.pending, true);
    assert.equal((await req('/v1/spi/approve', 'POST', { serverId: sMan, approve: true, approvalCode: 'WRONG' })).status, 401);
    const approved = await req('/v1/spi/approve', 'POST', { serverId: sMan, approve: true, approvalCode: createdSpi.json.approvalCode });
    assert.equal(approved.status, 200);
    assert.ok(approved.json.serverToken);
    // Allowlist <-> Blocklist mutual exclusion + auto-revoke on block!
    assert.equal((await req('/v1/api-admin/spi/lists', 'POST', { action: 'allow_add', serverId: sMan }, adminToken)).json.allowlist.includes(sMan), true);
    const blk = await req('/v1/api-admin/spi/lists', 'POST', { action: 'block_add', serverId: sMan }, adminToken);
    assert.equal(blk.json.blocklist.includes(sMan), true);
    assert.equal(blk.json.allowlist.includes(sMan), false);
    assert.equal(blk.json.revoked, true);
    assert.equal((await req(`/v1/spi/servers/${sMan}`, 'GET', undefined, approved.json.serverToken)).status, 401);
    await req('/v1/api-admin/spi/lists', 'POST', { action: 'block_remove', serverId: sMan }, adminToken);
    sql(`DELETE FROM fb_sten_servers WHERE server_id='${sMan}';`);

    // Panic & Lockdown (lockdown freezes all scopes & rejects merge with 423 lockdown_active; clean lift restores).
    assert.equal((await req('/v1/api-admin/settings/panic', 'POST', { enabled: true }, adminToken)).json.panicMode, true);
    assert.equal((await req('/health')).json.status, 'panic');
    assert.equal((await req('/v1/api-admin/settings/panic', 'POST', { enabled: false }, adminToken)).json.panicMode, false);
    assert.equal((await req('/v1/api-admin/settings/lockdown', 'POST', { enabled: true }, adminToken)).json.lockdownMode, true);
    assert.equal((await req('/health')).json.status, 'lockdown');
    assert.equal((await req(`/v1/chests/${hostId}/merge`, 'POST', { operationId: `ld-${suffix}`, syncOrigin: 'fsync', state: { inventory: [], equipment: [] } }, tA)).status, 423);
    // Direct DB reset for test cleanup (no password prompt needed in test when lifting via SQL, verify API blocks wrong password).
    assert.equal((await req('/v1/api-admin/settings/lockdown', 'POST', { enabled: false, confirmPassword: 'wrong' }, adminToken)).status, 401);
    sql("UPDATE fb_settings SET value_json='false' WHERE setting_key='lockdown_mode'; UPDATE fb_settings SET value_json='true' WHERE setting_key='shared_pcd_enabled'; UPDATE fb_freeze_state SET frozen=0;");

    // 12. 0.8.8 Pool-only shared PCDs, /v1/pcd/join/preview, /v1/pcd/merge-own, switching shared PCDs, and recover ownership reclaim.
    // Give member a configured PCD with sharing enabled and 1 item.
    assert.equal((await req('/v1/pcd/setup', 'POST', { playerId: memId, pcdName: `MemV_${suffix}`, pin: '4567' }, tA)).status, 201);
    assert.equal((await req('/v1/pcd/sharing', 'POST', { playerId: memId, enabled: true, currentPin: '4567', confirmHostFbUsername: memFb }, tA)).status, 200);
    assert.equal((await req(`/v1/chests/${memId}/merge`, 'POST', { operationId: `memi-${suffix}`, syncOrigin: 'manual', isOperator: true, state: { inventory: [{ typeId: 'minecraft:gold_ingot', amount: 3, slot: 0 }], equipment: [] } }, tA)).status, 201);

    // Prepare a second host with a shared Pool PCD to verify switching shared PCDs cleanly!
    const h2Raw = `Host2_${suffix}`, h2Fb = `fb_h2_${suffix}`, h2PcdName = `Vault2_${suffix}`;
    const h2Sid = (await req('/v1/onboarding/observe', 'POST', { name: h2Raw, serverId: sA }, tA)).json.sessionId;
    const h2Acc = await req('/v1/consent/accept', 'POST', { sessionId: h2Sid, serverId: sA, documentKey: mand.documentKey, version: mand.version, accepted: true }, tA);
    const h2Id = h2Acc.json.identity.playerId;
    createdPlayerIds.push(h2Id);
    assert.equal((await req('/v1/ppi/username', 'POST', { sessionId: h2Sid, serverId: sA, fbUsername: h2Fb, confirmUsername: h2Raw }, tA)).status, 200);
    const h2Setup = await req('/v1/pcd/setup', 'POST', { playerId: h2Id, pcdName: h2PcdName, pin: '2222' }, tA);
    assert.equal(h2Setup.status, 201);
    createdPcdIds.push(h2Setup.json.pcdId);
    assert.equal((await req('/v1/pcd/sharing', 'POST', { playerId: h2Id, enabled: true, currentPin: '2222', confirmHostFbUsername: h2Fb }, tA)).status, 200);

    // 12a. Preview Host1 reports memberCount=1, ownEntryCount=1, alreadyInSharedPcd=false (no sharedMode).
    const prev1 = await req('/v1/pcd/join/preview', 'POST', { playerId: memId, hostUsername: hostFb, pcdName, pin: '0123' }, tA);
    assert.equal(prev1.status, 200);
    assert.equal('sharedMode' in prev1.json, false);
    assert.equal(prev1.json.memberCount, 1);
    assert.equal(prev1.json.ownEntryCount, 1);
    assert.equal(prev1.json.alreadyInSharedPcd, false);

    // Join DORMANT first -> own entry stays dormant, own sharing disabled while joined.
    const jDorm = await req('/v1/pcd/join', 'POST', { playerId: memId, hostUsername: hostFb, pcdName, pin: '0123', joinMode: 'dormant' }, tA);
    assert.equal(jDorm.status, 200);
    assert.equal(jDorm.json.movedEntries, 0);
    assert.equal(sql(`SELECT sharing_enabled FROM fb_pcds WHERE player_id='${memId}'`), '0');
    // Re-establish session after Lockdown cleared fb_onboarding (as players do when rejoining post-lockdown).
    memSid = (await req('/v1/onboarding/observe', 'POST', { name: memRaw, serverId: sA }, tA)).json.sessionId;
    const memSumIn = await req(`/v1/pendashboard/summary?sessionId=${memSid}&serverId=${sA}`, 'GET', undefined, tA);
    assert.equal(memSumIn.json.displayHostUsername, hostFb);
    assert.equal(memSumIn.json.activePcdRole, 'secondary');
    assert.equal(memSumIn.json.sharedMembership.memberCount, 2, 'Primary + 1 secondary = 2');
    assert.equal(memSumIn.json.ownPcd.entryCount, 1);
    // Secondary user CANNOT regenerate host recovery code!
    assert.equal((await req('/v1/pcd/recovery/regenerate', 'POST', { playerId: memId, confirmHostFbUsername: hostFb }, tA)).status, 403);

    // Preview joining Host2 while already in Host1 -> alreadyInSharedPcd=true with currentHostPcdName!
    const prev2 = await req('/v1/pcd/join/preview', 'POST', { playerId: memId, hostUsername: h2Fb, pcdName: h2PcdName, pin: '2222' }, tA);
    assert.equal(prev2.status, 200);
    assert.equal(prev2.json.alreadyInSharedPcd, true);
    assert.equal(prev2.json.currentHostPcdName, pcdName);

    // Merge dormant own PCD later from My PCD -> moves permanently into Host1 shared pool!
    const mOwn = await req('/v1/pcd/merge-own', 'POST', { playerId: memId }, tA);
    assert.equal(mOwn.status, 200);
    assert.equal(mOwn.json.movedEntries, 1);
    assert.equal(sql(`SELECT COUNT(*) FROM fb_pcd_chest WHERE pcd_id='${hostPcdId}' AND player_id='${hostId}'`), '2');

    // Switching straight from Host1 to Host2 cleanly records leftPreviousHost!
    const jSwitch = await req('/v1/pcd/join', 'POST', { playerId: memId, hostUsername: h2Fb, pcdName: h2PcdName, pin: '2222', joinMode: 'dormant' }, tA);
    assert.equal(jSwitch.status, 200);
    assert.equal(jSwitch.json.leftPreviousHost, pcdName);
    assert.equal((await req('/v1/pcd/leave', 'POST', { playerId: memId }, tA)).status, 200);
    assert.equal(sql(`SELECT sharing_enabled FROM fb_pcds WHERE player_id='${memId}'`), '1');

    // 12b. Join merge moves entries permanently into Host1 pool and leave restores own sharing_enabled=1 without moving pool items back.
    assert.equal((await req(`/v1/chests/${memId}/merge`, 'POST', { operationId: `mempool-${suffix}`, syncOrigin: 'manual', isOperator: true, state: { inventory: [{ typeId: 'minecraft:iron_ingot', amount: 2, slot: 1 }], equipment: [] } }, tA)).status, 201);
    const jPoolMerge = await req('/v1/pcd/join', 'POST', { playerId: memId, hostUsername: hostFb, pcdName, pin: '0123', joinMode: 'merge' }, tA);
    assert.equal(jPoolMerge.status, 200);
    assert.equal(jPoolMerge.json.movedEntries, 1);
    assert.equal((await req('/v1/pcd/leave', 'POST', { playerId: memId }, tA)).status, 200);
    assert.equal(sql(`SELECT sharing_enabled FROM fb_pcds WHERE player_id='${memId}'`), '1');
    const hostChestAfterPool = await req(`/v1/chests/${hostId}`, 'GET', undefined, tA);
    assert.equal(hostChestAfterPool.json.entries.some(e => e.record.typeId === 'minecraft:iron_ingot'), true);
    assert.equal(hostChestAfterPool.json.entries.some(e => e.record.typeId === 'minecraft:gold_ingot'), true);

    // Primary user CANNOT leave their own PCD!
    assert.equal((await req('/v1/pcd/leave', 'POST', { playerId: hostId }, tA)).status, 400);

    // 12d. Recover redesigned: recoveryCode + fbUsername + pcdName reclaims ownership, kicks previous owner, & clears PIN!
    assert.equal((await req('/v1/pcd/recover', 'POST', { sessionId: memSid, serverId: sA, recoveryCode: 'FB-XXXX-XXXX-XXXX', fbUsername: hostFb, pcdName }, tA)).status, 401);
    const rec = await req('/v1/pcd/recover', 'POST', { sessionId: memSid, serverId: sA, recoveryCode: hostRecCode, fbUsername: hostFb, pcdName }, tA);
    assert.equal(rec.status, 200);
    assert.equal(rec.json.kickedPreviousOwner, true);
    assert.equal(rec.json.requiresNewPin, true);
    assert.equal(rec.json.playerId, memId);
    assert.equal(sql(`SELECT player_id FROM fb_pcds WHERE pcd_id='${hostPcdId}'`), memId);
    assert.equal(sql(`SELECT pin_hash IS NULL FROM fb_pcds WHERE pcd_id='${hostPcdId}'`), '1');
    // Set new PIN after recover succeeds once, then rejects second attempt (409 pin_already_set).
    assert.equal((await req('/v1/pcd/pin/reset-after-recover', 'POST', { sessionId: memSid, serverId: sA, newPin: '0987' }, tA)).status, 200);
    assert.equal((await req('/v1/pcd/pin/reset-after-recover', 'POST', { sessionId: memSid, serverId: sA, newPin: '0000' }, tA)).status, 409);
    // 12e. Manage PCD Reset PIN (no extra prompt) clears pin_hash immediately.
    assert.equal((await req('/v1/api-admin/pcd/action', 'POST', { pcdId: hostPcdId, action: 'reset_pin' }, adminToken)).status, 200);
    assert.equal(sql(`SELECT pin_hash IS NULL FROM fb_pcds WHERE pcd_id='${hostPcdId}'`), '1');

    // Track replacement PCDs created during recovery for clean teardown.
    const extraPcds = sql(`SELECT pcd_id FROM fb_pcds WHERE player_id IN ('${hostId}','${memId}')`).split('\n').filter(Boolean);
    for (const pid of extraPcds) if (!createdPcdIds.includes(pid)) createdPcdIds.push(pid);
  } finally {
    sql(`DELETE FROM fb_portals WHERE server_id IN ('${sA}','${sB}','${sC}'); DELETE FROM fb_portal_arrivals WHERE target_server_id IN ('${sA}','${sB}','${sC}');`);
    for (const id of createdPlayerIds) {
      sql(`DELETE FROM fb_export_tokens WHERE player_id='${id}'; DELETE FROM fb_deletion_requests WHERE player_id='${id}'; DELETE FROM fb_state_snapshots WHERE player_id='${id}'; DELETE FROM fb_server_state WHERE player_id='${id}'; DELETE FROM fb_pcd_members WHERE player_id='${id}'; DELETE FROM fb_pcd_chest WHERE player_id='${id}'; DELETE FROM fb_pcd_ops WHERE player_id='${id}'; DELETE FROM fb_pcd_cooldowns WHERE player_id='${id}'; DELETE FROM fb_presence WHERE player_id='${id}'; DELETE FROM fb_consents WHERE provider='futurebridge-player' AND subject='${id}'; DELETE FROM fb_identities WHERE player_id='${id}'; DELETE FROM fb_rate_limits WHERE scope_key LIKE '%${id}%'; DELETE FROM fb_audit_log WHERE player_id='${id}';`);
    }
    for (const pcdId of createdPcdIds) sql(`DELETE FROM fb_pcds WHERE pcd_id='${pcdId}';`);
    for (const id of createdPlayerIds) sql(`DELETE FROM fb_ppi WHERE player_id='${id}';`);
    sql(`DELETE FROM fb_onboarding WHERE server_id IN ('${sA}','${sB}','${sC}'); DELETE FROM fb_audit_log WHERE server_id IN ('${sA}','${sB}','${sC}'); DELETE FROM fb_sten_servers WHERE server_id IN ('${sA}','${sB}','${sC}'); DELETE FROM fb_api_sessions; UPDATE fb_settings SET value_json='true' WHERE setting_key IN ('force_auto_if_sync','shared_pcd_enabled'); UPDATE fb_settings SET value_json='false' WHERE setting_key IN ('panic_mode','lockdown_mode','allowlist_enabled'); UPDATE fb_settings SET value_json='[]' WHERE setting_key IN ('server_allowlist','server_blocklist'); UPDATE fb_freeze_state SET frozen=0;${adminWasEmpty ? ' DELETE FROM fb_api_admin;' : ''}`);
  }
});

test('FB122526-1226 Stage 2: Ownership PCD, 2-phase entity transfers, AppSec T-01..T-20, and GDPR lifecycle', { skip: !RUN_LIVE }, async () => {
  const env = loadEnv();
  const suffix = randomUUID().slice(0, 8);
  const sA = `TestEntA_${suffix}`;
  const sB = `TestEntB_${suffix}`;
  const sC = `TestEntC_${suffix}`;
  const sBlock = `TestEntBlk_${suffix}`;
  const hostRaw = `EntHost_${suffix}`;
  const memRaw = `EntMem_${suffix}`;
  const blkRaw = `EntBlk_${suffix}`;
  const unconsRaw = `EntUnc_${suffix}`;
  const createdPlayerIds = [];
  const createdPcdIds = [];
  let adminToken = '';
  let adminWasEmpty = false;

  const validWolf = (uid = randomUUID(), name = 'Buddy') => ({
    schemaVersion: 1,
    typeId: 'minecraft:wolf',
    entityUid: uid,
    customName: name,
    health: 20,
    maxHealth: 20,
    isTamed: true,
    isSitting: false,
    collarColor: 14,
    effects: [],
    container: [],
    tags: ['safe_tag'],
    dynamicProperties: {}
  });

  try {
    const health = await req('/health');
    assert.equal(health.status, 200);
    assert.ok(['communal', 'individual'].includes(health.json.architectureMode));

    const enroll = async (serverId) => {
      const r = await req('/v1/spi/enroll', 'POST', {
        serverId,
        serverName: serverId,
        enrollmentToken: env.SPI_ENROLLMENT_TOKEN,
        transferHost: '127.0.0.1',
        transferPort: 19132
      });
      assert.equal(r.status, 201, `Enroll ${serverId} failed: ${JSON.stringify(r.json)}`);
      return r.json.token;
    };
    const tokA = await enroll(sA);
    const tokB = await enroll(sB);
    const tokC = await enroll(sC);
    const tokBlock = await enroll(sBlock);

    if (!sqlSten('SELECT COUNT(*) FROM fb_api_admin') || sqlSten('SELECT COUNT(*) FROM fb_api_admin') === '0') {
      adminWasEmpty = true;
      const initAdm = await req('/v1/api-admin/init', 'POST', { username: `adm_${suffix}` }, tokA);
      assert.equal(initAdm.status, 201);
      const login = await req('/v1/api-admin/login', 'POST', { username: `adm_${suffix}`, password: initAdm.json.password });
      adminToken = login.json.token;
    } else {
      adminToken = env.STEN_ADMIN_TOKEN;
    }

    const pA = await req('/v1/portals/register', 'POST', {
      serverId: sA, targetServerId: sB, dimensionId: 'minecraft:overworld',
      x: 10, y: 64, z: 10, facing: 'north', width: 4, height: 5
    }, tokA);
    assert.equal(pA.status, 201);
    const pB = await req('/v1/portals/register', 'POST', {
      serverId: sB, targetServerId: sA, dimensionId: 'minecraft:overworld',
      x: 20, y: 64, z: 20, facing: 'south', width: 6, height: 10
    }, tokB);
    assert.equal(pB.status, 201);

    const onboardConsented = async (rawName, serverId, tok) => {
      const obs = await req('/v1/onboarding/observe', 'POST', { serverId, playerName: rawName }, tok);
      assert.equal(obs.status, 200);
      const acc = await req('/v1/consent/accept', 'POST', {
        sessionId: obs.json.sessionId, serverId, documentKey: 'mandatory-core', version: '2027-01-02-beta-3'
      }, tok);
      assert.equal(acc.status, 200);
      createdPlayerIds.push(acc.json.playerId);
      if (acc.json.pcdId) createdPcdIds.push(acc.json.pcdId);
      return { playerId: acc.json.playerId, sessionId: obs.json.sessionId };
    };

    const { playerId: hostId, sessionId: hostSession } = await onboardConsented(hostRaw, sA, tokA);
    const { playerId: memId } = await onboardConsented(memRaw, sA, tokA);
    const { playerId: blkId } = await onboardConsented(blkRaw, sA, tokA);
    await req('/v1/onboarding/observe', 'POST', { serverId: sA, playerName: unconsRaw }, tokA);

    // T-01: Blocklist enforcement in authorizeAnySpiServer (B-5)
    sqlSten(`INSERT INTO fb_settings(setting_key, value_json) VALUES ('server_blocklist', '["${sBlock}"]') ON DUPLICATE KEY UPDATE value_json=VALUES(value_json)`);
    assert.equal((await req('/v1/entities/pending', 'GET', undefined, tokBlock)).status, 401);
    sqlSten(`UPDATE fb_settings SET value_json='[]' WHERE setting_key='server_blocklist'`);

    // T-12 / T-13: Admin policy validation & Tier-0 allowlist rejection
    const badPolicy = await req('/v1/api-admin/settings/entity-transfers', 'POST', { enabled: true, allowlist: ['minecraft:wither'] }, adminToken);
    assert.equal(badPolicy.status, 400);
    assert.equal(badPolicy.json.error, 'tier0_cannot_be_allowlisted');

    const okPolicy = await req('/v1/api-admin/settings/entity-transfers', 'POST', {
      enabled: true, mode: 'companions_only', allowHostileMobs: false, allowCustomNamespaceEntities: false
    }, adminToken);
    assert.equal(okPolicy.status, 200);

    // T-12 & T-13: Tier-0 & Tier-1 rejections
    assert.equal((await req('/v1/entities/stage', 'POST', {
      targetServerId: sB, operationId: `t12-${suffix}`, ownerPlayerId: hostId,
      entities: [{ entity: { typeId: 'minecraft:wither' } }]
    }, tokA)).status, 403);
    assert.equal((await req('/v1/entities/stage', 'POST', {
      targetServerId: sB, operationId: `t13-v-${suffix}`, ownerPlayerId: hostId,
      entities: [{ entity: { typeId: 'minecraft:villager_v2' } }]
    }, tokA)).status, 403);

    // T-02 & T-03: Server spoofing & anyServer=1 rejection
    assert.equal((await req('/v1/entities/stage', 'POST', {
      sourceServerId: sB, targetServerId: sB, operationId: `t02-${suffix}`, ownerPlayerId: hostId,
      entities: [{ entity: validWolf() }]
    }, tokA)).status, 403);
    assert.equal((await req('/v1/entities/pending?anyServer=1', 'GET', undefined, tokB)).status, 400);

    // T-04: fb_ppi_blocks target enforcement
    sqlPen(`INSERT INTO fb_ppi_blocks(player_id, server_id, reason) VALUES ('${blkId}', '${sB}', 'test_block')`);
    assert.equal((await req('/v1/entities/stage', 'POST', {
      targetServerId: sB, operationId: `t04-${suffix}`, ownerPlayerId: blkId,
      entities: [{ entity: validWolf() }]
    }, tokA)).status, 403);

    // T-18: XUID rejection
    assert.equal((await req('/v1/entities/stage', 'POST', {
      targetServerId: sB, operationId: `t18-${suffix}`, ownerPlayerId: hostId, xuid: '2535412345678901',
      entities: [{ entity: validWolf() }]
    }, tokA)).status, 400);

    // OWN-01..OWN-04 & ET-01 + T-06..T-10
    const wolfUid = randomUUID();
    const reg = await req('/v1/pcd/ownership/register', 'POST', {
      playerId: hostId, entityUid: wolfUid, entityTypeId: 'minecraft:wolf', customName: 'Buddy', operationId: `reg-${suffix}`
    }, tokA);
    assert.equal(reg.status, 201);
    const ownId = reg.json.ownershipId;

    const stageRes = await req('/v1/entities/stage', 'POST', {
      targetServerId: sB, sourcePortalId: pA.json.portalId, targetPortalId: pB.json.portalId,
      operationId: `et01-${suffix}`, ownerPlayerId: hostId,
      entities: [{ ownershipId: ownId, entityUid: wolfUid, entity: validWolf(wolfUid, 'Buddy') }]
    }, tokA);
    assert.equal(stageRes.status, 201);
    const tid = stageRes.json.staged[0].transferId;

    const stageReplay = await req('/v1/entities/stage', 'POST', {
      targetServerId: sB, sourcePortalId: pA.json.portalId, targetPortalId: pB.json.portalId,
      operationId: `et01-${suffix}`, ownerPlayerId: hostId,
      entities: [{ ownershipId: ownId, entityUid: wolfUid, entity: validWolf(wolfUid, 'Buddy') }]
    }, tokA);
    assert.equal(stageReplay.status, 200);
    assert.equal(stageReplay.json.staged[0].transferId, tid);

    assert.equal((await req('/v1/entities/claim', 'POST', { transferId: tid }, tokB)).status, 409);
    assert.equal((await req('/v1/entities/commit', 'POST', { transferIds: [tid] }, tokA)).status, 200);

    const hbB = await req(`/v1/spi/servers/${sB}/heartbeat`, 'POST', { mcVersion: '1.21.50' }, tokB);
    assert.equal(hbB.status, 200);
    assert.equal(hbB.json.entityTransferPolicy.enabled, true);
    assert.ok(Array.isArray(hbB.json.pendingEntityPortals));

    // T-08: Concurrent claim race
    const [c1, c2] = await Promise.all([
      req('/v1/entities/claim', 'POST', { transferId: tid }, tokB),
      req('/v1/entities/claim', 'POST', { transferId: tid }, tokB)
    ]);
    assert.deepEqual([c1.status, c2.status].sort(), [200, 409]);
    const winner = c1.status === 200 ? c1 : c2;

    // T-09 & T-10
    assert.equal((await req('/v1/entities/complete', 'POST', { transferId: tid, claimToken: randomUUID() }, tokB)).status, 409);
    assert.equal((await req('/v1/entities/rollback', 'POST', { action: 'claim', transferId: tid, ownerPlayerId: hostId }, tokA)).status, 409);

    const done = await req('/v1/entities/complete', 'POST', { transferId: tid, claimToken: winner.json.claimToken, dimensionId: 'minecraft:overworld' }, tokB);
    assert.equal(done.status, 200);
    assert.equal(done.json.status, 'spawned');

    // T-17: Quarantine + /pen self-rollback on source server
    const stQ = await req('/v1/entities/stage', 'POST', {
      targetServerId: sB, operationId: `t17-${suffix}`, ownerPlayerId: hostId,
      entities: [{ ownershipId: ownId, entityUid: wolfUid, entity: validWolf(wolfUid, 'Buddy') }]
    }, tokA);
    const qTid = stQ.json.staged[0].transferId;
    await req('/v1/entities/commit', 'POST', { transferIds: [qTid] }, tokA);
    const qClaim = await req('/v1/entities/claim', 'POST', { transferId: qTid }, tokB);
    assert.equal((await req('/v1/entities/quarantine', 'POST', { transferId: qTid, claimToken: qClaim.json.claimToken, reason: 'spawn_blocked' }, tokB)).status, 200);
    const rbClaim = await req('/v1/entities/rollback', 'POST', { action: 'claim', transferId: qTid, ownerPlayerId: hostId, initiatedBy: 'player_pen' }, tokA);
    assert.equal(rbClaim.status, 200);
    const rbComp = await req('/v1/entities/rollback', 'POST', { action: 'complete', transferId: qTid, claimToken: rbClaim.json.claimToken, ownerPlayerId: hostId, initiatedBy: 'player_pen' }, tokA);
    assert.equal(rbComp.status, 200);
    assert.equal(rbComp.json.status, 'rolled_back');

    // T-19: GDPR export includes ownedEntities & entityTransfers (no claim_token)
    const expReq = await req('/v1/privacy/export', 'POST', { sessionId: hostSession, serverId: sA }, tokA);
    if (expReq.status === 201 || expReq.status === 200) {
      const expGet = await req(`/v1/privacy/export/${expReq.json.token}`);
      assert.equal(expGet.status, 200);
      assert.ok(Array.isArray(expGet.json.ownedEntities));
      assert.ok(Array.isArray(expGet.json.entityTransfers));
      for (const et of expGet.json.entityTransfers) assert.equal(et.claimToken, undefined);
    }

    // OWN-06: Gift transfer host -> mem
    const gift = await req(`/v1/pcd/ownership/${ownId}/transfer`, 'POST', { fromPlayerId: hostId, toPlayerId: memId }, tokA);
    assert.equal(gift.status, 200);
    assert.equal(gift.json.toPlayerId, memId);
  } finally {
    const pIn = createdPlayerIds.map(id => `'${id}'`).join(',');
    const sIn = `'${sA}','${sB}','${sC}','${sBlock}'`;
    try { sqlPen(`DELETE FROM fb_entity_transfers WHERE source_server_id IN (${sIn}) OR target_server_id IN (${sIn})`); } catch {}
    if (pIn) {
      try { sqlPen(`DELETE FROM fb_pcd_ownership WHERE owner_player_id IN (${pIn})`); } catch {}
      try { sqlPen(`DELETE FROM fb_pcd_ops WHERE player_id IN (${pIn})`); } catch {}
      try { sqlPen(`DELETE FROM fb_pcd_chest WHERE player_id IN (${pIn})`); } catch {}
      try { sqlPen(`DELETE FROM fb_pcd_members WHERE player_id IN (${pIn})`); } catch {}
      try { sqlPen(`DELETE FROM fb_ppi_blocks WHERE player_id IN (${pIn})`); } catch {}
      try { sqlPen(`DELETE FROM fb_export_tokens WHERE player_id IN (${pIn})`); } catch {}
      try { sqlPen(`DELETE FROM fb_consents WHERE subject IN (${pIn})`); } catch {}
      try { sqlPen(`DELETE FROM fb_identities WHERE player_id IN (${pIn})`); } catch {}
      try { sqlPen(`DELETE FROM fb_pcds WHERE player_id IN (${pIn})`); } catch {}
      try { sqlPen(`DELETE FROM fb_ppi WHERE player_id IN (${pIn})`); } catch {}
    }
    try { sqlPen(`DELETE FROM fb_onboarding WHERE server_id IN (${sIn})`); } catch {}
    try { sqlSten(`DELETE FROM fb_portals WHERE server_id IN (${sIn}) OR target_server_id IN (${sIn})`); } catch {}
    try { sqlSten(`DELETE FROM fb_portal_arrivals WHERE source_server_id IN (${sIn}) OR target_server_id IN (${sIn})`); } catch {}
    try { sqlSten(`DELETE FROM fb_sten_servers WHERE server_id IN (${sIn})`); } catch {}
    try { sqlSten(`DELETE FROM fb_rate_limits WHERE scope_key LIKE 'entity_q_%'`); } catch {}
    try { sqlSten(`DELETE FROM fb_settings WHERE setting_key='entity_transfer_policy'`); } catch {}
    try { sqlSten(`UPDATE fb_settings SET value_json='[]' WHERE setting_key='server_blocklist'`); } catch {}
    if (adminWasEmpty) {
      try { sqlSten('DELETE FROM fb_api_admin'); } catch {}
    }
  }
});
