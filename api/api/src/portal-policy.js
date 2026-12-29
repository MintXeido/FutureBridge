'use strict';

const { portalColorKey } = require('./identity');

function portalPairKey(serverA, serverB) {
  return `pair:${[String(serverA), String(serverB)].sort().join('<->')}`;
}

function isServerActivelyEnrolled(row) {
  return !!(
    row &&
    typeof row.auth_token_hash === 'string' &&
    row.auth_token_hash.length > 0 &&
    row.status !== 'suspended' &&
    row.status !== 'pending_approval'
  );
}

async function recalculatePortalPair(conn, serverA, serverB) {
  const pairKey = portalPairKey(serverA, serverB);
  const colorKey = portalColorKey(pairKey);
  const [rows] = await conn.execute(
    'SELECT portal_id, server_id, target_server_id FROM fb_portals WHERE pattern_key=? ORDER BY created_at ASC',
    [pairKey]
  );
  const [srvRows] = await conn.execute(
    'SELECT server_id, status, auth_token_hash FROM fb_sten_servers WHERE server_id IN (?, ?)',
    [serverA, serverB]
  );
  const enrolledSet = new Set(srvRows.filter(isServerActivelyEnrolled).map(r => r.server_id));
  const bothEnrolled = enrolledSet.has(serverA) && enrolledSet.has(serverB);
  const hasAtoB = rows.some(r => r.server_id === serverA && r.target_server_id === serverB);
  const hasBtoA = rows.some(r => r.server_id === serverB && r.target_server_id === serverA);
  const isPaired = bothEnrolled && hasAtoB && hasBtoA;
  if (isPaired) {
    await conn.execute('UPDATE fb_portals SET active=1, color_key=? WHERE pattern_key=?', [colorKey, pairKey]);
    return { status: 'active', active: true, pairKey, colorKey };
  }
  await conn.execute('UPDATE fb_portals SET active=0, color_key=? WHERE pattern_key=?', [colorKey, pairKey]);
  return { status: bothEnrolled ? 'pending_pair' : 'server_unavailable', active: false, pairKey, colorKey };
}

async function deactivatePortalsForServer(conn, serverId, bumpPortalVersion = () => {}) {
  const [affected] = await conn.execute(
    'SELECT DISTINCT server_id, target_server_id FROM fb_portals WHERE server_id=? OR target_server_id=?',
    [serverId, serverId]
  );
  await conn.execute(
    'UPDATE fb_portals SET active=0 WHERE server_id=? OR target_server_id=?',
    [serverId, serverId]
  );
  const seenPairs = new Set();
  for (const row of affected) {
    if (!row.server_id || !row.target_server_id) continue;
    const key = portalPairKey(row.server_id, row.target_server_id);
    if (seenPairs.has(key)) continue;
    seenPairs.add(key);
    await recalculatePortalPair(conn, row.server_id, row.target_server_id);
  }
  bumpPortalVersion();
  return { affectedPairs: seenPairs.size };
}

function evaluatePortalList(rows, { portalsEnabled = true, blockedPairs = [], enrolledServerIds = new Set() } = {}) {
  const blockedSet = blockedPairs instanceof Set ? blockedPairs : new Set(blockedPairs);
  const enrolledSet = enrolledServerIds instanceof Set ? enrolledServerIds : new Set(enrolledServerIds);
  return rows.map(r => {
    const flowBlocked = !portalsEnabled || blockedSet.has(r.pairKey);
    const targetEnrolled = !!(r.targetServerId && enrolledSet.has(r.targetServerId));
    const active = !!r.active && !flowBlocked && targetEnrolled;
    return { ...r, active, flowBlocked, targetEnrolled };
  });
}

function resolveConsentJoinPolicies({
  playerId = null,
  mandatoryConsent = false,
  presence = null,
  homeJoinOnly = true,
  lastSessionJoin = false,
  forceNewcomersHome = true,
  homeServer = null
} = {}) {
  const lastServerId = playerId ? (presence?.lastServerId || presence?.currentServerId || null) : null;
  const lastPosition = playerId ? (presence?.lastPosition || null) : null;
  const isNewcomer = !playerId || (!lastServerId && !mandatoryConsent);
  const effectiveLastSessionJoin = !!lastSessionJoin;
  const effectiveHomeJoinOnly = effectiveLastSessionJoin ? false : !!homeJoinOnly;
  return {
    lastServerId,
    lastPosition,
    isNewcomer,
    homeJoinOnly: effectiveHomeJoinOnly,
    lastSessionJoin: effectiveLastSessionJoin,
    forceNewcomersHome: !!forceNewcomersHome,
    homeServer: homeServer || null
  };
}

function evaluateLastSessionRedirect({
  serverId,
  lastSessionJoin = false,
  forceNewcomersHome = true,
  presence = null,
  targetServer = null,
  homeServer = null
} = {}) {
  if (!lastSessionJoin) {
    return { status: 200, body: { redirect: false, reason: 'feature_disabled' } };
  }
  const targetId = presence?.lastServerId || null;
  if (!targetId) {
    return {
      status: 200,
      body: {
        redirect: false,
        reason: 'newcomer_no_last_session',
        isNewcomer: true,
        forceNewcomersHome: !!forceNewcomersHome,
        homeServer: homeServer || null
      }
    };
  }
  if (targetId === serverId) {
    return { status: 200, body: { redirect: false, reason: 'same_or_unknown_server' } };
  }
  if (!targetServer) {
    return { status: 200, body: { redirect: false, reason: 'target_missing' } };
  }
  if (!isServerActivelyEnrolled(targetServer)) {
    return { status: 200, body: { redirect: false, reason: 'target_deregistered', serverId: targetServer.serverId } };
  }
  if (targetServer.status !== 'online') {
    return {
      status: 409,
      body: { redirect: false, error: 'target_offline', serverId: targetServer.serverId, serverName: targetServer.serverName }
    };
  }
  if (!targetServer.transferHost || !targetServer.transferPort) {
    return {
      status: 409,
      body: { redirect: false, error: 'missing_endpoint', serverId: targetServer.serverId, serverName: targetServer.serverName }
    };
  }
  return {
    status: 200,
    shouldQueueArrival: true,
    server: targetServer
  };
}

module.exports = {
  portalPairKey,
  isServerActivelyEnrolled,
  recalculatePortalPair,
  deactivatePortalsForServer,
  evaluatePortalList,
  resolveConsentJoinPolicies,
  evaluateLastSessionRedirect
};
