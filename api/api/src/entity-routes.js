'use strict';

const { randomUUID } = require('node:crypto');
const {
  validId,
  validUuid,
  safeTokenEqual,
  hasXuidField,
  stripRawPlayerName
} = require('./identity');
const {
  ENTITY_MAX_REQUEST_BYTES,
  ENTITY_MAX_BATCH_SIZE,
  ENTITY_MAX_PAYLOAD_BYTES,
  ENTITY_MAX_NAME_LENGTH,
  ENTITY_TYPE_ID_REGEX,
  portalPairKey,
  hasNestedXuidField,
  evaluateEntityTransferPolicy,
  validateEntityTransferPayload,
  validateEntityPortalRoute
} = require('./portal-policy');

const ENTITY_PLAYER_RATE_LIMIT = 10;
const ENTITY_PORTAL_RATE_LIMIT = 20;
const ENTITY_RATE_WINDOW_MS = 60 * 1000;
const ENTITY_CAP_PER_PLAYER = 12;
const ENTITY_CAP_PER_TARGET = 100;
const ENTITY_CAP_GLOBAL = 500;
const ENTITY_STAGING_TTL_MS = 60 * 1000;
const ENTITY_BOOT_REPLAY_GRACE_MS = 10 * 60 * 1000;
const ENTITY_WAKE_DEBOUNCE_MS = 30 * 1000;

function parseJsonSafe(val) {
  if (val === null || val === undefined) return null;
  if (typeof val === 'string') {
    try { return JSON.parse(val); } catch { return null; }
  }
  return val;
}

function handleJsonError(res, err) {
  if (err && (err.code === 'PAYLOAD_TOO_LARGE' || err.statusCode === 413)) {
    return { status: 413, body: { error: 'payload_too_large', message: 'Request body exceeds 64 KiB limit.' } };
  }
  if (err && err.message === 'Invalid JSON') {
    return { status: 400, body: { error: 'invalid_json', message: 'Request body must be valid JSON.' } };
  }
  return { status: 500, body: { error: err?.message || 'internal_error' } };
}

function createEntityRoutes({
  pool,
  sendJson,
  readJson,
  requireBoundSpiServer,
  checkEntityGlobalCircuitBreakers,
  checkEntityExperimentalFlag = async () => true,
  getEntityTransferPolicy,
  consumeEntityRateLimit,
  reclaimExpiredEntityLeases,
  getPortalsEnabled,
  getPortalFlowBlocked,
  getServerBlocklist,
  getPlayerBlockForServer,
  getPlayerFreezeStatus,
  hasCurrentConsent,
  resolvePlayerKey,
  resolveEffectivePcd,
  wakeServerById,
  auditEvent
}) {
  const entityWakeDebounce = new Map();

  async function validateRouteFromSten(sourceServerId, targetServerId) {
    const [portalsEnabled, blockedPairs, blocklist] = await Promise.all([
      getPortalsEnabled(),
      getPortalFlowBlocked(),
      getServerBlocklist()
    ]);
    const [srvRows] = await pool.execute(
      'SELECT server_id, status, auth_token_hash FROM fb_sten_servers WHERE server_id IN (?, ?)',
      [sourceServerId, targetServerId]
    );
    const sourceServerRow = srvRows.find(r => r.server_id === sourceServerId) || null;
    const targetServerRow = srvRows.find(r => r.server_id === targetServerId) || null;
    const [portalRows] = await pool.execute(
      'SELECT server_id, target_server_id FROM fb_portals WHERE active=1 AND ((server_id=? AND target_server_id=?) OR (server_id=? AND target_server_id=?))',
      [sourceServerId, targetServerId, targetServerId, sourceServerId]
    );
    const hasAtoB = portalRows.some(r => r.server_id === sourceServerId && r.target_server_id === targetServerId);
    const hasBtoA = portalRows.some(r => r.server_id === targetServerId && r.target_server_id === sourceServerId);
    return {
      route: validateEntityPortalRoute({
        sourceServerId,
        targetServerId,
        sourceServerRow,
        targetServerRow,
        blocklist,
        portalsEnabled,
        blockedPairs,
        activePortalPairExists: hasAtoB && hasBtoA
      }),
      targetServerRow
    };
  }

  async function handleEntityAndOwnershipRoute(req, res, url) {
    const pathname = url.pathname;
    if (!pathname.startsWith('/v1/pcd/ownership') && !pathname.startsWith('/v1/entities/')) {
      return false;
    }

    // =========================================================================
    // 1. OWNERSHIP PCD API (/v1/pcd/ownership/*)
    // =========================================================================

    if (req.method === 'POST' && pathname === '/v1/pcd/ownership/register') {
      let b;
      try { b = await readJson(req, { maxBytes: ENTITY_MAX_REQUEST_BYTES }); }
      catch (e) { const r = handleJsonError(res, e); sendJson(res, r.status, r.body); return true; }

      const serverId = await requireBoundSpiServer(req, res, b.serverId);
      if (!serverId) return true;
      if (hasXuidField(b) || hasNestedXuidField(b)) { sendJson(res, 400, { error: 'xuid_not_supported' }); return true; }
      if (!(await checkEntityGlobalCircuitBreakers(res))) return true;

      if (!validUuid(b.playerId) || !validUuid(b.entityUid)) {
        sendJson(res, 400, { error: 'invalid_request', message: 'Expected valid playerId and entityUid UUIDs.' });
        return true;
      }
      const playerId = await resolvePlayerKey(b.playerId);
      if (!playerId || !(await hasCurrentConsent(playerId))) {
        sendJson(res, 403, { error: 'consent_required', message: 'Current mandatory consent is required.' });
        return true;
      }
      const freeze = await getPlayerFreezeStatus(playerId);
      if (freeze.frozen) {
        sendJson(res, 423, { error: 'account_frozen', message: 'Player PPI or PCD is currently frozen.' });
        return true;
      }

      const rawTypeId = typeof b.entityTypeId === 'string' ? b.entityTypeId.trim().toLowerCase() : (typeof b.snapshot?.typeId === 'string' ? b.snapshot.typeId.trim().toLowerCase() : '');
      if (!ENTITY_TYPE_ID_REGEX.test(rawTypeId)) {
        sendJson(res, 400, { error: 'invalid_entity_type', message: 'Valid entityTypeId is required.' });
        return true;
      }

      let customName = null;
      if (b.customName !== undefined && b.customName !== null) {
        if (typeof b.customName !== 'string' || /[\x00-\x1F\x7F]/.test(b.customName) || b.customName.length > ENTITY_MAX_NAME_LENGTH) {
          sendJson(res, 400, { error: 'invalid_name_tag', message: 'customName must be <= 64 chars with no control characters.' });
          return true;
        }
        customName = b.customName;
      }

      let snapshotJson = null;
      let payloadBytes = 0;
      if (b.snapshot !== undefined && b.snapshot !== null) {
        const val = validateEntityTransferPayload({ ...b.snapshot, typeId: b.snapshot.typeId || rawTypeId });
        if (!val.ok) { sendJson(res, val.status, { error: val.error, message: val.message }); return true; }
        snapshotJson = val.serialized;
        payloadBytes = val.payloadBytes;
        if (customName === null && val.customName !== null) customName = val.customName;
      }

      const assetKind = typeof b.assetKind === 'string' && /^[a-z0-9_-]{1,32}$/.test(b.assetKind) ? b.assetKind : 'entity';
      const lastDimensionId = typeof b.dimensionId === 'string' && b.dimensionId.trim() ? b.dimensionId.trim().slice(0, 80) : null;
      const opId = typeof b.operationId === 'string' && /^[a-zA-Z0-9_.:-]{1,120}$/.test(b.operationId) ? b.operationId : null;
      const policy = await getEntityTransferPolicy();

      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        if (opId) {
          const [existingOp] = await conn.execute('SELECT result FROM fb_pcd_ops WHERE player_id=? AND operation_id=? FOR UPDATE', [playerId, opId]);
          if (existingOp.length) {
            await conn.commit();
            const prior = parseJsonSafe(existingOp[0].result) || {};
            sendJson(res, 200, { ...prior, reused: true });
            return true;
          }
        }
        const effective = await resolveEffectivePcd(playerId, conn);
        const [existing] = await conn.execute(
          'SELECT ownership_id, entity_uid, pcd_id, owner_player_id, entity_type_id, custom_name, status, frozen, revision FROM fb_pcd_ownership WHERE entity_uid=? FOR UPDATE',
          [b.entityUid]
        );
        let result;
        let httpStatus = 201;
        if (existing.length) {
          const row = existing[0];
          if (row.owner_player_id !== playerId) {
            await conn.rollback();
            sendJson(res, 403, { error: 'ownership_mismatch', message: 'Entity is registered to another player.' });
            return true;
          }
          if (row.frozen) {
            await conn.rollback();
            sendJson(res, 423, { error: 'entity_frozen', message: 'Owned entity is currently frozen.' });
            return true;
          }
          const nextRev = Number(row.revision) + 1;
          await conn.execute(
            `UPDATE fb_pcd_ownership
             SET pcd_id=?, entity_type_id=?, custom_name=COALESCE(?, custom_name), last_server_id=?, last_dimension_id=COALESCE(?, last_dimension_id),
                 snapshot_json=COALESCE(?, snapshot_json), payload_bytes=IF(? IS NOT NULL, ?, payload_bytes),
                 last_seen_at=CURRENT_TIMESTAMP(3), revision=?, updated_at=CURRENT_TIMESTAMP(3)
             WHERE ownership_id=?`,
            [effective.pcdId, rawTypeId, customName, serverId, lastDimensionId, snapshotJson, snapshotJson, payloadBytes, nextRev, row.ownership_id]
          );
          httpStatus = 200;
          result = {
            status: 'updated',
            ownershipId: row.ownership_id,
            entityUid: row.entity_uid,
            pcdId: effective.pcdId,
            ownerPlayerId: playerId,
            entityTypeId: rawTypeId,
            customName: customName ?? row.custom_name,
            entityStatus: row.status,
            revision: nextRev,
            reused: false
          };
        } else {
          const [capRows] = await conn.execute(
            "SELECT COUNT(*) AS c FROM fb_pcd_ownership WHERE pcd_id=? AND status IN ('active','in_transit','quarantined')",
            [effective.pcdId]
          );
          if (Number(capRows[0]?.c || 0) >= policy.maxOwnedPerPcd) {
            await conn.rollback();
            sendJson(res, 409, { error: 'ownership_cap_reached', message: `PCD ownership cap (${policy.maxOwnedPerPcd}) reached.` });
            return true;
          }
          const ownershipId = randomUUID();
          await conn.execute(
            `INSERT INTO fb_pcd_ownership(
              ownership_id, entity_uid, pcd_id, owner_player_id, asset_kind, entity_type_id, custom_name,
              status, last_server_id, last_dimension_id, snapshot_json, payload_bytes, frozen, revision
            ) VALUES (?,?,?,?,?,?,?,'active',?,?,?,?,0,1)`,
            [ownershipId, b.entityUid, effective.pcdId, playerId, assetKind, rawTypeId, customName, serverId, lastDimensionId, snapshotJson, payloadBytes]
          );
          result = {
            status: 'registered',
            ownershipId,
            entityUid: b.entityUid,
            pcdId: effective.pcdId,
            ownerPlayerId: playerId,
            entityTypeId: rawTypeId,
            customName,
            entityStatus: 'active',
            revision: 1,
            reused: false
          };
        }
        if (opId) {
          await conn.execute('INSERT INTO fb_pcd_ops(player_id, operation_id, result) VALUES (?,?,?)', [playerId, opId, JSON.stringify(result)]);
        }
        await conn.commit();
        await auditEvent('pcd_ownership_register', result.status, { playerId, pcdId: effective.pcdId, serverId });
        sendJson(res, httpStatus, result);
        return true;
      } catch (e) {
        await conn.rollback();
        throw e;
      } finally {
        conn.release();
      }
    }

    if (req.method === 'GET' && pathname === '/v1/pcd/ownership') {
      const serverId = await requireBoundSpiServer(req, res, url.searchParams.get('serverId'));
      if (!serverId) return true;
      const playerIdParam = url.searchParams.get('playerId');
      if (!validUuid(playerIdParam)) { sendJson(res, 400, { error: 'Expected valid playerId' }); return true; }
      const playerId = await resolvePlayerKey(playerIdParam);
      if (!playerId || !(await hasCurrentConsent(playerId))) {
        sendJson(res, 403, { error: 'consent_required' });
        return true;
      }
      const effective = await resolveEffectivePcd(playerId);
      const validStatuses = new Set(['active', 'in_transit', 'quarantined', 'deceased', 'released']);
      const statusParam = url.searchParams.get('status');
      const statusFilter = statusParam
        ? statusParam.split(',').map(s => s.trim()).filter(s => validStatuses.has(s))
        : [];
      const rawLimit = Number(url.searchParams.get('limit') || 50);
      const limit = Number.isInteger(rawLimit) ? Math.max(1, Math.min(100, rawLimit)) : 50;

      const params = [playerId];
      let statusSql = '';
      if (statusFilter.length) {
        statusSql = ` AND o.status IN (${statusFilter.map(() => '?').join(',')})`;
        params.push(...statusFilter);
      }
      const [rows] = await pool.execute(
        `SELECT o.ownership_id AS ownershipId, o.entity_uid AS entityUid, o.pcd_id AS pcdId, o.owner_player_id AS ownerPlayerId,
                o.asset_kind AS assetKind, o.entity_type_id AS entityTypeId, o.custom_name AS customName, o.status,
                o.last_server_id AS lastServerId, o.last_dimension_id AS lastDimensionId, o.active_transfer_id AS activeTransferId,
                o.frozen, o.revision, o.last_seen_at AS lastSeenAt, o.created_at AS createdAt, o.updated_at AS updatedAt,
                t.status AS transferStatus, t.source_server_id AS transferSourceServerId, t.target_server_id AS transferTargetServerId,
                t.quarantine_reason AS quarantineReason, t.expires_at_ms AS transferExpiresAtMs
         FROM fb_pcd_ownership o
         LEFT JOIN fb_entity_transfers t ON t.transfer_id = o.active_transfer_id
         WHERE o.owner_player_id=?${statusSql}
         ORDER BY o.updated_at DESC
         LIMIT ${limit}`,
        params
      );
      sendJson(res, 200, {
        playerId,
        pcdId: effective.pcdId,
        ownPcdId: effective.ownPcdId,
        isSharedMember: effective.isSharedMember,
        items: rows.map(r => ({
          ownershipId: r.ownershipId,
          entityUid: r.entityUid,
          pcdId: r.pcdId,
          ownerPlayerId: r.ownerPlayerId,
          assetKind: r.assetKind,
          entityTypeId: r.entityTypeId,
          customName: r.customName,
          status: r.status,
          lastServerId: r.lastServerId,
          lastDimensionId: r.lastDimensionId,
          activeTransferId: r.activeTransferId,
          frozen: !!r.frozen,
          revision: Number(r.revision),
          lastSeenAt: r.lastSeenAt,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
          activeTransfer: r.activeTransferId ? {
            transferId: r.activeTransferId,
            status: r.transferStatus,
            sourceServerId: r.transferSourceServerId,
            targetServerId: r.transferTargetServerId,
            quarantineReason: r.quarantineReason,
            expiresAtMs: r.transferExpiresAtMs !== null ? Number(r.transferExpiresAtMs) : null
          } : null
        }))
      });
      return true;
    }

    const ownMatch = pathname.match(/^\/v1\/pcd\/ownership\/([a-f0-9-]{36})(?:\/(transfer|quarantine|release))?$/i);
    if (ownMatch) {
      const ownershipId = ownMatch[1];
      const subAction = ownMatch[2] || null;

      if (req.method === 'GET' && !subAction) {
        const serverId = await requireBoundSpiServer(req, res, url.searchParams.get('serverId'));
        if (!serverId) return true;
        const playerIdParam = url.searchParams.get('playerId');
        if (!validUuid(playerIdParam)) { sendJson(res, 400, { error: 'Expected valid playerId' }); return true; }
        const [rows] = await pool.execute('SELECT * FROM fb_pcd_ownership WHERE ownership_id=? LIMIT 1', [ownershipId]);
        if (!rows.length) { sendJson(res, 404, { error: 'ownership_not_found' }); return true; }
        const row = rows[0];
        const effective = await resolveEffectivePcd(playerIdParam);
        if (row.owner_player_id !== playerIdParam && effective.pcdId !== row.pcd_id) {
          sendJson(res, 403, { error: 'ownership_access_denied' });
          return true;
        }
        sendJson(res, 200, {
          ownership: {
            ownershipId: row.ownership_id,
            entityUid: row.entity_uid,
            pcdId: row.pcd_id,
            ownerPlayerId: row.owner_player_id,
            assetKind: row.asset_kind,
            entityTypeId: row.entity_type_id,
            customName: row.custom_name,
            status: row.status,
            lastServerId: row.last_server_id,
            lastDimensionId: row.last_dimension_id,
            activeTransferId: row.active_transfer_id,
            snapshot: parseJsonSafe(row.snapshot_json),
            frozen: !!row.frozen,
            revision: Number(row.revision),
            lastSeenAt: row.last_seen_at,
            createdAt: row.created_at,
            updatedAt: row.updated_at
          }
        });
        return true;
      }

      if (req.method === 'PATCH' && !subAction) {
        let b;
        try { b = await readJson(req, { maxBytes: ENTITY_MAX_REQUEST_BYTES }); }
        catch (e) { const r = handleJsonError(res, e); sendJson(res, r.status, r.body); return true; }
        const serverId = await requireBoundSpiServer(req, res, b.serverId);
        if (!serverId) return true;
        if (hasXuidField(b) || hasNestedXuidField(b)) { sendJson(res, 400, { error: 'xuid_not_supported' }); return true; }
        if (!(await checkEntityGlobalCircuitBreakers(res))) return true;
        if (!validUuid(b.playerId) || !Number.isInteger(b.expectedRevision) || b.expectedRevision < 1) {
          sendJson(res, 400, { error: 'Expected playerId and integer expectedRevision >= 1' });
          return true;
        }
        if (!(await hasCurrentConsent(b.playerId))) { sendJson(res, 403, { error: 'consent_required' }); return true; }
        if ((await getPlayerFreezeStatus(b.playerId)).frozen) { sendJson(res, 423, { error: 'account_frozen' }); return true; }

        let customName = undefined;
        if (b.customName !== undefined) {
          if (b.customName !== null && (typeof b.customName !== 'string' || /[\x00-\x1F\x7F]/.test(b.customName) || b.customName.length > ENTITY_MAX_NAME_LENGTH)) {
            sendJson(res, 400, { error: 'invalid_name_tag' });
            return true;
          }
          customName = b.customName;
        }
        const lastServerId = serverId;
        const lastDimensionId = typeof b.dimensionId === 'string' && b.dimensionId.trim() ? b.dimensionId.trim().slice(0, 80) : undefined;

        const conn = await pool.getConnection();
        try {
          await conn.beginTransaction();
          const [rows] = await conn.execute('SELECT * FROM fb_pcd_ownership WHERE ownership_id=? FOR UPDATE', [ownershipId]);
          if (!rows.length) { await conn.rollback(); sendJson(res, 404, { error: 'ownership_not_found' }); return true; }
          const row = rows[0];
          if (row.owner_player_id !== b.playerId) { await conn.rollback(); sendJson(res, 403, { error: 'ownership_mismatch' }); return true; }
          if (row.frozen) { await conn.rollback(); sendJson(res, 423, { error: 'entity_frozen' }); return true; }
          if (Number(row.revision) !== b.expectedRevision) {
            await conn.rollback();
            sendJson(res, 409, { error: 'revision_conflict', currentRevision: Number(row.revision) });
            return true;
          }
          let snapshotJson = undefined;
          let payloadBytes = undefined;
          if (b.snapshot !== undefined && b.snapshot !== null) {
            if (typeof b.snapshot !== 'object' || Array.isArray(b.snapshot)) {
              await conn.rollback();
              sendJson(res, 400, { error: 'invalid_entity_payload', message: 'snapshot must be a JSON object.' });
              return true;
            }
            const val = validateEntityTransferPayload({ ...b.snapshot, typeId: b.snapshot.typeId || row.entity_type_id });
            if (!val.ok) {
              await conn.rollback();
              sendJson(res, val.status, { error: val.error, message: val.message });
              return true;
            }
            snapshotJson = val.serialized;
            payloadBytes = val.payloadBytes;
          }
          const nextRev = Number(row.revision) + 1;
          await conn.execute(
            `UPDATE fb_pcd_ownership
             SET custom_name=?, last_server_id=?, last_dimension_id=?, snapshot_json=?, payload_bytes=?,
                 last_seen_at=CURRENT_TIMESTAMP(3), revision=?, updated_at=CURRENT_TIMESTAMP(3)
             WHERE ownership_id=?`,
            [
              customName !== undefined ? customName : row.custom_name,
              lastServerId,
              lastDimensionId !== undefined ? lastDimensionId : row.last_dimension_id,
              snapshotJson !== undefined ? snapshotJson : row.snapshot_json,
              payloadBytes !== undefined ? payloadBytes : row.payload_bytes,
              nextRev,
              ownershipId
            ]
          );
          await conn.commit();
          sendJson(res, 200, { status: 'updated', ownershipId, revision: nextRev });
          return true;
        } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
      }

      if (req.method === 'POST' && subAction === 'transfer') {
        let b;
        try { b = await readJson(req, { maxBytes: ENTITY_MAX_REQUEST_BYTES }); }
        catch (e) { const r = handleJsonError(res, e); sendJson(res, r.status, r.body); return true; }
        const serverId = await requireBoundSpiServer(req, res, b.serverId);
        if (!serverId) return true;
        if (hasXuidField(b) || hasNestedXuidField(b)) { sendJson(res, 400, { error: 'xuid_not_supported' }); return true; }
        if (!(await checkEntityGlobalCircuitBreakers(res))) return true;
        if (!validUuid(b.fromPlayerId) || !validUuid(b.toPlayerId) || b.fromPlayerId === b.toPlayerId) {
          sendJson(res, 400, { error: 'Expected distinct valid fromPlayerId and toPlayerId' });
          return true;
        }
        if (!(await hasCurrentConsent(b.fromPlayerId)) || !(await hasCurrentConsent(b.toPlayerId))) {
          sendJson(res, 403, { error: 'consent_required' });
          return true;
        }
        if ((await getPlayerFreezeStatus(b.fromPlayerId)).frozen || (await getPlayerFreezeStatus(b.toPlayerId)).frozen) {
          sendJson(res, 423, { error: 'account_frozen' });
          return true;
        }
        const policy = await getEntityTransferPolicy();
        const conn = await pool.getConnection();
        try {
          await conn.beginTransaction();
          const [rows] = await conn.execute('SELECT * FROM fb_pcd_ownership WHERE ownership_id=? FOR UPDATE', [ownershipId]);
          if (!rows.length) { await conn.rollback(); sendJson(res, 404, { error: 'ownership_not_found' }); return true; }
          const row = rows[0];
          if (row.owner_player_id !== b.fromPlayerId) { await conn.rollback(); sendJson(res, 403, { error: 'ownership_mismatch' }); return true; }
          if (row.frozen) { await conn.rollback(); sendJson(res, 423, { error: 'entity_frozen' }); return true; }
          if (row.status !== 'active') {
            await conn.rollback();
            sendJson(res, 409, { error: 'cannot_transfer_non_active', currentStatus: row.status });
            return true;
          }
          if (b.expectedRevision !== undefined && Number(row.revision) !== Number(b.expectedRevision)) {
            await conn.rollback();
            sendJson(res, 409, { error: 'revision_conflict', currentRevision: Number(row.revision) });
            return true;
          }
          const targetEffective = await resolveEffectivePcd(b.toPlayerId, conn);
          const [capRows] = await conn.execute(
            "SELECT COUNT(*) AS c FROM fb_pcd_ownership WHERE pcd_id=? AND status IN ('active','in_transit','quarantined')",
            [targetEffective.pcdId]
          );
          if (Number(capRows[0]?.c || 0) >= policy.maxOwnedPerPcd) {
            await conn.rollback();
            sendJson(res, 409, { error: 'ownership_cap_reached' });
            return true;
          }
          const nextRev = Number(row.revision) + 1;
          await conn.execute(
            'UPDATE fb_pcd_ownership SET owner_player_id=?, pcd_id=?, revision=?, updated_at=CURRENT_TIMESTAMP(3) WHERE ownership_id=?',
            [b.toPlayerId, targetEffective.pcdId, nextRev, ownershipId]
          );
          await conn.commit();
          await auditEvent('pcd_ownership_transferred', 'ok', { playerId: b.fromPlayerId, pcdId: targetEffective.pcdId, serverId });
          sendJson(res, 200, { status: 'transferred', ownershipId, fromPlayerId: b.fromPlayerId, toPlayerId: b.toPlayerId, pcdId: targetEffective.pcdId, revision: nextRev });
          return true;
        } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
      }

      if (req.method === 'POST' && subAction === 'quarantine') {
        let b;
        try { b = await readJson(req, { maxBytes: ENTITY_MAX_REQUEST_BYTES }); }
        catch (e) { const r = handleJsonError(res, e); sendJson(res, r.status, r.body); return true; }
        const serverId = await requireBoundSpiServer(req, res, b.serverId);
        if (!serverId) return true;
        if (hasXuidField(b) || hasNestedXuidField(b)) { sendJson(res, 400, { error: 'xuid_not_supported' }); return true; }
        if (!(await checkEntityGlobalCircuitBreakers(res))) return true;
        if (!validUuid(b.playerId)) { sendJson(res, 400, { error: 'Expected valid playerId' }); return true; }
        if ((await getPlayerFreezeStatus(b.playerId)).frozen) { sendJson(res, 423, { error: 'account_frozen' }); return true; }
        const reason = typeof b.reason === 'string' && b.reason.trim() ? b.reason.trim().slice(0, 160) : 'server_quarantine';
        const conn = await pool.getConnection();
        try {
          await conn.beginTransaction();
          const [rows] = await conn.execute('SELECT owner_player_id, pcd_id, frozen, revision FROM fb_pcd_ownership WHERE ownership_id=? FOR UPDATE', [ownershipId]);
          if (!rows.length) { await conn.rollback(); sendJson(res, 404, { error: 'ownership_not_found' }); return true; }
          if (rows[0].owner_player_id !== b.playerId) { await conn.rollback(); sendJson(res, 403, { error: 'ownership_mismatch' }); return true; }
          if (rows[0].frozen) { await conn.rollback(); sendJson(res, 423, { error: 'entity_frozen' }); return true; }
          const nextRev = Number(rows[0].revision) + 1;
          await conn.execute("UPDATE fb_pcd_ownership SET status='quarantined', revision=?, updated_at=CURRENT_TIMESTAMP(3) WHERE ownership_id=?", [nextRev, ownershipId]);
          await conn.commit();
          await auditEvent('pcd_ownership_quarantined', 'ok', { playerId: b.playerId, pcdId: rows[0].pcd_id, serverId });
          sendJson(res, 200, { status: 'quarantined', ownershipId, reason, revision: nextRev });
          return true;
        } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
      }

      if (req.method === 'POST' && subAction === 'release') {
        let b;
        try { b = await readJson(req, { maxBytes: ENTITY_MAX_REQUEST_BYTES }); }
        catch (e) { const r = handleJsonError(res, e); sendJson(res, r.status, r.body); return true; }
        const serverId = await requireBoundSpiServer(req, res, b.serverId);
        if (!serverId) return true;
        if (hasXuidField(b) || hasNestedXuidField(b)) { sendJson(res, 400, { error: 'xuid_not_supported' }); return true; }
        if (!(await checkEntityGlobalCircuitBreakers(res))) return true;
        if (!validUuid(b.playerId)) { sendJson(res, 400, { error: 'Expected valid playerId' }); return true; }
        if ((await getPlayerFreezeStatus(b.playerId)).frozen) { sendJson(res, 423, { error: 'account_frozen' }); return true; }
        const nextStatus = b.reason === 'deceased' || b.status === 'deceased' ? 'deceased' : 'released';
        const conn = await pool.getConnection();
        try {
          await conn.beginTransaction();
          const [rows] = await conn.execute('SELECT owner_player_id, pcd_id, frozen, revision FROM fb_pcd_ownership WHERE ownership_id=? FOR UPDATE', [ownershipId]);
          if (!rows.length) { await conn.rollback(); sendJson(res, 404, { error: 'ownership_not_found' }); return true; }
          if (rows[0].owner_player_id !== b.playerId) { await conn.rollback(); sendJson(res, 403, { error: 'ownership_mismatch' }); return true; }
          if (rows[0].frozen) { await conn.rollback(); sendJson(res, 423, { error: 'entity_frozen' }); return true; }
          const nextRev = Number(rows[0].revision) + 1;
          await conn.execute('UPDATE fb_pcd_ownership SET status=?, active_transfer_id=NULL, revision=?, updated_at=CURRENT_TIMESTAMP(3) WHERE ownership_id=?', [nextStatus, nextRev, ownershipId]);
          await conn.commit();
          await auditEvent('pcd_ownership_released', nextStatus, { playerId: b.playerId, pcdId: rows[0].pcd_id, serverId });
          sendJson(res, 200, { status: nextStatus, ownershipId, revision: nextRev });
          return true;
        } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
      }
    }

    // =========================================================================
    // 2. 2-PHASE ENTITY TRANSFER API (/v1/entities/*)
    // =========================================================================

    if (req.method === 'POST' && pathname === '/v1/entities/queue') {
      const serverId = await requireBoundSpiServer(req, res);
      if (!serverId) return true;
      sendJson(res, 410, { error: 'legacy_endpoint_removed', message: 'Use two-phase POST /v1/entities/stage and POST /v1/entities/commit.' });
      return true;
    }

    // 2.1 POST /v1/entities/stage
    if (req.method === 'POST' && pathname === '/v1/entities/stage') {
      let b;
      try { b = await readJson(req, { maxBytes: ENTITY_MAX_REQUEST_BYTES }); }
      catch (e) { const r = handleJsonError(res, e); sendJson(res, r.status, r.body); return true; }

      const sourceServerId = await requireBoundSpiServer(req, res, b.sourceServerId);
      if (!sourceServerId) return true;
      if (hasXuidField(b) || hasNestedXuidField(b)) { sendJson(res, 400, { error: 'xuid_not_supported' }); return true; }
      if (!(await checkEntityGlobalCircuitBreakers(res))) return true;
      if (!(await checkEntityExperimentalFlag(res))) return true;

      if (!validId(b.targetServerId, 80)) {
        sendJson(res, 400, { error: 'invalid_target_server', message: 'Valid targetServerId is required.' });
        return true;
      }
      const targetServerId = b.targetServerId.trim();
      const sourcePortalId = validUuid(b.sourcePortalId) ? b.sourcePortalId : null;
      const targetPortalId = validUuid(b.targetPortalId) ? b.targetPortalId : null;
      const transferMode = b.transferMode === 'unattended' ? 'unattended' : 'accompanied';
      const ownerPlayerId = b.ownerPlayerId ? (validUuid(b.ownerPlayerId) ? b.ownerPlayerId : null) : null;
      if (b.ownerPlayerId !== undefined && b.ownerPlayerId !== null && !ownerPlayerId) {
        sendJson(res, 400, { error: 'invalid_owner_player_id' });
        return true;
      }
      const policy = await getEntityTransferPolicy();
      const maxBatch = Math.min(ENTITY_MAX_BATCH_SIZE, policy.maxBatchSize);
      if (!Array.isArray(b.entities) || b.entities.length < 1 || b.entities.length > maxBatch) {
        sendJson(res, 400, { error: 'batch_limit_exceeded', message: `entities must be an array of 1..${maxBatch} items.` });
        return true;
      }
      const batchOpId = typeof b.operationId === 'string' && /^[a-zA-Z0-9_.:-]{1,100}$/.test(b.operationId) ? b.operationId : null;

      // Step 1: STEN route validation
      const { route, targetServerRow } = await validateRouteFromSten(sourceServerId, targetServerId);
      if (!route.ok) {
        sendJson(res, route.status, { error: route.error, message: route.message });
        return true;
      }
      const targetStatus = targetServerRow?.status;
      if (transferMode === 'unattended' && (targetStatus === 'offline' || targetStatus === 'registered') && !policy.allowUnattendedToSleeping) {
        sendJson(res, 403, {
          error: 'unattended_target_sleeping',
          message: 'Unattended entity transfers to sleeping or offline servers are disabled by policy.'
        });
        return true;
      }

      // Step 2: Validate every entity payload & Tier-0/Tier-1 policy BEFORE touching DB
      const validatedItems = [];
      for (let i = 0; i < b.entities.length; i++) {
        const item = b.entities[i];
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          sendJson(res, 400, { error: 'invalid_entity_item', index: i });
          return true;
        }
        const itemOpId = typeof item.operationId === 'string' && /^[a-zA-Z0-9_.:-]{1,120}$/.test(item.operationId)
          ? item.operationId
          : (batchOpId ? `${batchOpId}:${i}`.slice(0, 120) : null);
        if (!itemOpId) {
          sendJson(res, 400, { error: 'operation_id_required', message: 'Each entity or batch must include a valid operationId.' });
          return true;
        }
        const payloadVal = validateEntityTransferPayload(item.entity);
        if (!payloadVal.ok) {
          sendJson(res, payloadVal.status, { error: payloadVal.error, message: payloadVal.message, index: i });
          return true;
        }
        const policyEval = evaluateEntityTransferPolicy({
          typeId: payloadVal.typeId,
          transferMode,
          ownerPlayerId,
          sourceServerId,
          targetServerId,
          policy
        });
        if (!policyEval.allowed) {
          sendJson(res, policyEval.status, { error: policyEval.error, message: policyEval.message, index: i, typeId: payloadVal.typeId });
          return true;
        }
        const entityUid = item.entityUid ? (validUuid(item.entityUid) ? item.entityUid : null) : (validUuid(item.entity?.entityUid) ? item.entity.entityUid : null);
        const ownershipId = item.ownershipId ? (validUuid(item.ownershipId) ? item.ownershipId : null) : null;
        validatedItems.push({ itemOpId, entityUid, ownershipId, payloadVal });
      }

      // Step 3: Player consent, freeze & target block checks (PEN)
      if (ownerPlayerId) {
        const blocked = await getPlayerBlockForServer(ownerPlayerId, targetServerId);
        if (blocked) {
          sendJson(res, 403, { error: 'player_blocked_on_target', message: 'Player is blocked on the target server.' });
          return true;
        }
        if (!(await hasCurrentConsent(ownerPlayerId))) {
          sendJson(res, 403, { error: 'consent_required', message: 'Current mandatory consent is required.' });
          return true;
        }
        const freeze = await getPlayerFreezeStatus(ownerPlayerId);
        if (freeze.frozen) {
          sendJson(res, 423, { error: 'account_frozen', message: 'Player PPI or PCD is currently frozen.' });
          return true;
        }
      }

      // Check which operationIds are already staged (idempotent retries bypass rate-limit consumption)
      const opIds = validatedItems.map(v => v.itemOpId);
      const [existingOps] = await pool.execute(
        `SELECT transfer_id, operation_id, ownership_id, status FROM fb_entity_transfers WHERE source_server_id=? AND operation_id IN (${opIds.map(() => '?').join(',')})`,
        [sourceServerId, ...opIds]
      );
      const existingByOp = new Map(existingOps.map(r => [r.operation_id, r]));
      const newCount = validatedItems.filter(v => !existingByOp.has(v.itemOpId)).length;

      // Step 4: STEN sliding-window rate limits (only for new items)
      if (newCount > 0) {
        if (ownerPlayerId) {
          const pLimit = await consumeEntityRateLimit(`entity_q_player:${ownerPlayerId}`, newCount, ENTITY_PLAYER_RATE_LIMIT, ENTITY_RATE_WINDOW_MS);
          if (!pLimit.allowed) {
            sendJson(res, 429, { error: 'rate_limited', scope: 'player', retryAfterSeconds: pLimit.retryAfterSeconds });
            return true;
          }
        }
        const portalRateScope = sourcePortalId
          ? `entity_q_portal:${sourcePortalId}`
          : `entity_q_server_pair:${sourceServerId}:${targetServerId}`;
        const ptLimit = await consumeEntityRateLimit(portalRateScope, newCount, ENTITY_PORTAL_RATE_LIMIT, ENTITY_RATE_WINDOW_MS);
        if (!ptLimit.allowed) {
          sendJson(res, 429, { error: 'rate_limited', scope: 'portal', retryAfterSeconds: ptLimit.retryAfterSeconds });
          return true;
        }
      }

      // Step 5: PEN Atomic Transaction
      const now = Date.now();
      const stagingExpiresMs = now + ENTITY_STAGING_TTL_MS;
      const conn = await pool.getConnection();
      const staged = [];
      try {
        await conn.beginTransaction();
        if (newCount > 0) {
          const [globalCap] = await conn.execute("SELECT COUNT(*) AS c FROM fb_entity_transfers WHERE status IN ('staging','pending','claimed')");
          if (Number(globalCap[0]?.c || 0) + newCount > ENTITY_CAP_GLOBAL) {
            await conn.rollback();
            sendJson(res, 429, { error: 'entity_queue_cap_reached', scope: 'global' });
            return true;
          }
          const [targetCap] = await conn.execute("SELECT COUNT(*) AS c FROM fb_entity_transfers WHERE target_server_id=? AND status IN ('staging','pending','claimed')", [targetServerId]);
          if (Number(targetCap[0]?.c || 0) + newCount > ENTITY_CAP_PER_TARGET) {
            await conn.rollback();
            sendJson(res, 429, { error: 'entity_queue_cap_reached', scope: 'target_server' });
            return true;
          }
          if (ownerPlayerId) {
            const [playerCap] = await conn.execute("SELECT COUNT(*) AS c FROM fb_entity_transfers WHERE owner_player_id=? AND status IN ('staging','pending','claimed')", [ownerPlayerId]);
            if (Number(playerCap[0]?.c || 0) + newCount > ENTITY_CAP_PER_PLAYER) {
              await conn.rollback();
              sendJson(res, 429, { error: 'entity_queue_cap_reached', scope: 'player' });
              return true;
            }
          }
        }

        const effective = ownerPlayerId ? await resolveEffectivePcd(ownerPlayerId, conn) : null;
        const seenBatchOwnershipIds = new Set();
        const seenBatchEntityUids = new Set();

        for (const item of validatedItems) {
          const [dup] = await conn.execute(
            'SELECT transfer_id, operation_id, ownership_id, status FROM fb_entity_transfers WHERE source_server_id=? AND operation_id=? LIMIT 1',
            [sourceServerId, item.itemOpId]
          );
          if (dup.length) {
            staged.push({
              transferId: dup[0].transfer_id,
              operationId: dup[0].operation_id,
              ownershipId: dup[0].ownership_id,
              status: dup[0].status,
              reused: true
            });
            continue;
          }

          let resolvedOwnershipId = null;
          let resolvedEntityUid = item.entityUid;
          if (item.ownershipId || item.entityUid) {
            let ownRows = [];
            if (item.ownershipId) {
              [ownRows] = await conn.execute('SELECT ownership_id, entity_uid, owner_player_id, status, active_transfer_id, frozen, pcd_id FROM fb_pcd_ownership WHERE ownership_id=? FOR UPDATE', [item.ownershipId]);
            }
            if (!ownRows.length && item.entityUid) {
              [ownRows] = await conn.execute('SELECT ownership_id, entity_uid, owner_player_id, status, active_transfer_id, frozen, pcd_id FROM fb_pcd_ownership WHERE entity_uid=? FOR UPDATE', [item.entityUid]);
            }

            if (ownRows.length) {
              const ownRow = ownRows[0];
              if (!ownerPlayerId || ownRow.owner_player_id !== ownerPlayerId) {
                await conn.rollback();
                sendJson(res, 403, { error: 'ownership_mismatch', message: 'Entity ownership belongs to a different player or cannot be transferred unattended.' });
                return true;
              }
              if (ownRow.frozen) {
                await conn.rollback();
                sendJson(res, 423, { error: 'entity_frozen', message: 'Owned entity is frozen.' });
                return true;
              }
              if (ownRow.status !== 'active' || ownRow.active_transfer_id) {
                await conn.rollback();
                sendJson(res, 409, { error: 'transfer_already_in_flight', message: 'Owned entity already has an active or quarantined transfer.' });
                return true;
              }
              resolvedOwnershipId = ownRow.ownership_id;
              if (!resolvedEntityUid && ownRow.entity_uid) resolvedEntityUid = ownRow.entity_uid;
            } else if (ownerPlayerId && item.entityUid && effective) {
              const [capRows] = await conn.execute(
                "SELECT COUNT(*) AS c FROM fb_pcd_ownership WHERE pcd_id=? AND status IN ('active','in_transit','quarantined')",
                [effective.pcdId]
              );
              if (Number(capRows[0]?.c || 0) >= policy.maxOwnedPerPcd) {
                await conn.rollback();
                sendJson(res, 409, { error: 'ownership_cap_reached' });
                return true;
              }
              resolvedOwnershipId = randomUUID();
              await conn.execute(
                `INSERT INTO fb_pcd_ownership(
                  ownership_id, entity_uid, pcd_id, owner_player_id, asset_kind, entity_type_id, custom_name,
                  status, last_server_id, snapshot_json, payload_bytes, frozen, revision
                ) VALUES (?,?,?,?,'entity',?,?,'active',?,?,?,0,1)`,
                [
                  resolvedOwnershipId,
                  item.entityUid,
                  effective.pcdId,
                  ownerPlayerId,
                  item.payloadVal.typeId,
                  item.payloadVal.customName,
                  sourceServerId,
                  item.payloadVal.serialized,
                  item.payloadVal.payloadBytes
                ]
              );
            }
          }

          if (resolvedOwnershipId && seenBatchOwnershipIds.has(resolvedOwnershipId)) {
            await conn.rollback();
            sendJson(res, 409, { error: 'transfer_already_in_flight', message: 'Duplicate ownershipId in same batch.' });
            return true;
          }
          if (resolvedEntityUid && seenBatchEntityUids.has(resolvedEntityUid)) {
            await conn.rollback();
            sendJson(res, 409, { error: 'transfer_already_in_flight', message: 'Duplicate entityUid in same batch.' });
            return true;
          }

          // Anti-duplication guard: reject if any active in-flight transfer already exists for this ownership_id or entity_uid
          if (resolvedOwnershipId || resolvedEntityUid) {
            const inflightConds = [];
            const inflightParams = [];
            if (resolvedOwnershipId) { inflightConds.push('ownership_id=?'); inflightParams.push(resolvedOwnershipId); }
            if (resolvedEntityUid) { inflightConds.push('entity_uid=?'); inflightParams.push(resolvedEntityUid); }
            const [inflight] = await conn.execute(
              `SELECT transfer_id, status FROM fb_entity_transfers WHERE (${inflightConds.join(' OR ')}) AND status IN ('staging','pending','claimed','rollback_claimed') LIMIT 1 FOR UPDATE`,
              inflightParams
            );
            if (inflight.length) {
              await conn.rollback();
              sendJson(res, 409, { error: 'transfer_already_in_flight', existingTransferId: inflight[0].transfer_id, currentStatus: inflight[0].status });
              return true;
            }
          }
          if (resolvedOwnershipId) seenBatchOwnershipIds.add(resolvedOwnershipId);
          if (resolvedEntityUid) seenBatchEntityUids.add(resolvedEntityUid);

          const transferId = randomUUID();
          await conn.execute(
            `INSERT INTO fb_entity_transfers(
              transfer_id, operation_id, ownership_id, entity_uid, owner_player_id, pcd_id,
              source_server_id, target_server_id, source_portal_id, target_portal_id,
              transfer_mode, schema_version, entity_type_id, entity_json, payload_bytes, payload_sha256,
              status, expires_at_ms
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?,'staging',?)`,
            [
              transferId,
              item.itemOpId,
              resolvedOwnershipId,
              resolvedEntityUid,
              ownerPlayerId,
              effective ? effective.pcdId : null,
              sourceServerId,
              targetServerId,
              sourcePortalId,
              targetPortalId,
              transferMode,
              item.payloadVal.typeId,
              item.payloadVal.serialized,
              item.payloadVal.payloadBytes,
              item.payloadVal.payloadSha256,
              stagingExpiresMs
            ]
          );
          staged.push({
            transferId,
            operationId: item.itemOpId,
            ownershipId: resolvedOwnershipId,
            status: 'staging',
            reused: false
          });
        }

        await conn.commit();
      } catch (e) {
        await conn.rollback();
        throw e;
      } finally {
        conn.release();
      }

      const allReused = staged.every(s => s.reused);
      await auditEvent('entity_transfer_staged', allReused ? 'reused' : 'staged', { playerId: ownerPlayerId, serverId: sourceServerId });
      sendJson(res, allReused ? 200 : 201, { status: 'staged', sourceServerId, targetServerId, staged });
      return true;
    }

    // 2.2 POST /v1/entities/commit
    if (req.method === 'POST' && pathname === '/v1/entities/commit') {
      let b;
      try { b = await readJson(req, { maxBytes: ENTITY_MAX_REQUEST_BYTES }); }
      catch (e) { const r = handleJsonError(res, e); sendJson(res, r.status, r.body); return true; }

      const sourceServerId = await requireBoundSpiServer(req, res, b.sourceServerId);
      if (!sourceServerId) return true;
      if (!(await checkEntityGlobalCircuitBreakers(res))) return true;
      if (!(await checkEntityExperimentalFlag(res))) return true;
      if (!Array.isArray(b.transferIds) || b.transferIds.length < 1 || b.transferIds.length > ENTITY_MAX_BATCH_SIZE || !b.transferIds.every(validUuid)) {
        sendJson(res, 400, { error: 'Expected 1..5 valid transferIds' });
        return true;
      }

      const policy = await getEntityTransferPolicy();
      const now = Date.now();
      const pendingExpiresMs = now + policy.pendingTtlMs;
      const quarantineExpiresMs = now + policy.quarantineTtlMs;

      // Pre-fetch rows to check target routes in STEN outside PEN tx
      const [preRows] = await pool.execute(
        `SELECT transfer_id, source_server_id, target_server_id, transfer_mode FROM fb_entity_transfers WHERE transfer_id IN (${b.transferIds.map(() => '?').join(',')})`,
        b.transferIds
      );
      if (preRows.length !== b.transferIds.length) {
        sendJson(res, 404, { error: 'transfer_not_found' });
        return true;
      }
      if (preRows.some(r => r.source_server_id !== sourceServerId)) {
        sendJson(res, 403, { error: 'server_id_mismatch' });
        return true;
      }
      const routeByTarget = new Map();
      for (const r of preRows) {
        if (!routeByTarget.has(r.target_server_id)) {
          routeByTarget.set(r.target_server_id, await validateRouteFromSten(sourceServerId, r.target_server_id));
        }
      }

      const conn = await pool.getConnection();
      const committed = [];
      const targetsToWake = new Set();
      try {
        await conn.beginTransaction();
        const [rows] = await conn.execute(
          `SELECT transfer_id, source_server_id, target_server_id, ownership_id, owner_player_id, transfer_mode, status, created_at
           FROM fb_entity_transfers WHERE transfer_id IN (${b.transferIds.map(() => '?').join(',')}) FOR UPDATE`,
          b.transferIds
        );
        const byId = new Map(rows.map(r => [r.transfer_id, r]));
        for (const tid of b.transferIds) {
          const row = byId.get(tid);
          if (!row) { await conn.rollback(); sendJson(res, 404, { error: 'transfer_not_found', transferId: tid }); return true; }
          if (row.source_server_id !== sourceServerId) { await conn.rollback(); sendJson(res, 403, { error: 'server_id_mismatch' }); return true; }
          if (row.status === 'pending') {
            committed.push({ transferId: tid, status: 'pending', reused: true });
            continue;
          }
          const createdMs = new Date(row.created_at).getTime();
          if (row.status !== 'staging' || (Number.isFinite(createdMs) && now - createdMs > ENTITY_BOOT_REPLAY_GRACE_MS)) {
            await conn.rollback();
            sendJson(res, 409, { error: 'invalid_state_transition', transferId: tid, currentStatus: row.status });
            return true;
          }
          const targetInfo = routeByTarget.get(row.target_server_id);
          if (!targetInfo?.route?.ok) {
            // Target portal became unavailable after local remove(); quarantine safely instead of losing entity!
            await conn.execute(
              "UPDATE fb_entity_transfers SET status='quarantined', quarantine_reason='target_unavailable_on_commit', expires_at_ms=?, updated_at=CURRENT_TIMESTAMP(3) WHERE transfer_id=?",
              [quarantineExpiresMs, tid]
            );
            if (row.ownership_id) {
              await conn.execute(
                "UPDATE fb_pcd_ownership SET status='quarantined', active_transfer_id=?, updated_at=CURRENT_TIMESTAMP(3) WHERE ownership_id=?",
                [tid, row.ownership_id]
              );
            }
            committed.push({ transferId: tid, status: 'quarantined', reason: 'target_unavailable_on_commit', reused: false });
          } else {
            await conn.execute(
              "UPDATE fb_entity_transfers SET status='pending', expires_at_ms=?, updated_at=CURRENT_TIMESTAMP(3) WHERE transfer_id=?",
              [pendingExpiresMs, tid]
            );
            if (row.ownership_id) {
              await conn.execute(
                "UPDATE fb_pcd_ownership SET status='in_transit', active_transfer_id=?, updated_at=CURRENT_TIMESTAMP(3) WHERE ownership_id=?",
                [tid, row.ownership_id]
              );
            }
            committed.push({ transferId: tid, status: 'pending', reused: false });
            const targetStatus = targetInfo.targetServerRow?.status;
            if ((targetStatus === 'offline' || targetStatus === 'registered') && (row.transfer_mode === 'accompanied' || policy.allowUnattendedToSleeping)) {
              targetsToWake.add(row.target_server_id);
            }
          }
        }
        await conn.commit();
      } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }

      let wakeTriggered = false;
      for (const tId of targetsToWake) {
        const lastWake = entityWakeDebounce.get(tId) || 0;
        if (now - lastWake >= ENTITY_WAKE_DEBOUNCE_MS) {
          entityWakeDebounce.set(tId, now);
          wakeTriggered = true;
          void wakeServerById(tId, 'entity_portal').catch(() => {});
        }
      }

      await auditEvent('entity_transfer_committed', 'ok', { serverId: sourceServerId });
      sendJson(res, 200, { status: 'committed', committed, wakeTriggered });
      return true;
    }

    // 2.3 POST /v1/entities/cancel
    if (req.method === 'POST' && pathname === '/v1/entities/cancel') {
      let b;
      try { b = await readJson(req, { maxBytes: ENTITY_MAX_REQUEST_BYTES }); }
      catch (e) { const r = handleJsonError(res, e); sendJson(res, r.status, r.body); return true; }

      const sourceServerId = await requireBoundSpiServer(req, res, b.sourceServerId);
      if (!sourceServerId) return true;
      if (!Array.isArray(b.transferIds) || b.transferIds.length < 1 || b.transferIds.length > ENTITY_MAX_BATCH_SIZE || !b.transferIds.every(validUuid)) {
        sendJson(res, 400, { error: 'Expected 1..5 valid transferIds' });
        return true;
      }
      const reason = typeof b.reason === 'string' && b.reason.trim() ? b.reason.trim().slice(0, 160) : 'cancelled_before_remove';
      const conn = await pool.getConnection();
      let cancelledCount = 0;
      try {
        await conn.beginTransaction();
        const [rows] = await conn.execute(
          `SELECT transfer_id, source_server_id, status FROM fb_entity_transfers WHERE transfer_id IN (${b.transferIds.map(() => '?').join(',')}) FOR UPDATE`,
          b.transferIds
        );
        if (rows.some(r => r.source_server_id !== sourceServerId)) {
          await conn.rollback();
          sendJson(res, 403, { error: 'server_id_mismatch' });
          return true;
        }
        if (rows.some(r => r.status !== 'staging')) {
          await conn.rollback();
          sendJson(res, 409, { error: 'cannot_cancel_non_staging', message: 'Only staging transfers can be cancelled.' });
          return true;
        }
        const [upd] = await conn.execute(
          `UPDATE fb_entity_transfers SET status='cancelled', quarantine_reason=?, updated_at=CURRENT_TIMESTAMP(3)
           WHERE source_server_id=? AND status='staging' AND transfer_id IN (${b.transferIds.map(() => '?').join(',')})`,
          [reason, sourceServerId, ...b.transferIds]
        );
        cancelledCount = Number(upd.affectedRows || 0);
        await conn.commit();
      } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }

      await auditEvent('entity_transfer_cancelled', 'ok', { serverId: sourceServerId });
      sendJson(res, 200, { status: 'cancelled', cancelledCount });
      return true;
    }

    // 2.4 GET /v1/entities/pending
    if (req.method === 'GET' && pathname === '/v1/entities/pending') {
      const targetServerId = await requireBoundSpiServer(req, res, url.searchParams.get('serverId'));
      if (!targetServerId) return true;
      if (url.searchParams.has('anyServer')) {
        sendJson(res, 400, { error: 'any_server_not_supported', message: 'anyServer parameter is prohibited.' });
        return true;
      }
      if (!(await checkEntityGlobalCircuitBreakers(res))) return true;

      const ownerPlayerId = url.searchParams.get('ownerPlayerId');
      if (ownerPlayerId !== null && !validUuid(ownerPlayerId)) {
        sendJson(res, 400, { error: 'invalid_owner_player_id' });
        return true;
      }
      if (ownerPlayerId) {
        const blocked = await getPlayerBlockForServer(ownerPlayerId, targetServerId);
        if (blocked) {
          sendJson(res, 403, { error: 'player_blocked_on_target', message: 'Player is blocked on the target server.' });
          return true;
        }
      }
      const mode = url.searchParams.get('mode');
      if (mode !== null && mode !== 'accompanied' && mode !== 'unattended') {
        sendJson(res, 400, { error: 'invalid_mode' });
        return true;
      }
      const targetPortalId = url.searchParams.get('targetPortalId');
      if (targetPortalId !== null && !validUuid(targetPortalId)) {
        sendJson(res, 400, { error: 'invalid_target_portal_id' });
        return true;
      }
      const rawLimit = Number(url.searchParams.get('limit') || 12);
      const limit = Number.isInteger(rawLimit) ? Math.max(1, Math.min(20, rawLimit)) : 12;

      const policy = await getEntityTransferPolicy();
      await reclaimExpiredEntityLeases({ targetServerId, policy });

      const now = Date.now();
      const where = ["target_server_id=?", "status='pending'", "expires_at_ms>?"];
      const params = [targetServerId, now];
      if (ownerPlayerId) { where.push('owner_player_id=?'); params.push(ownerPlayerId); }
      if (mode) { where.push('transfer_mode=?'); params.push(mode); }
      if (targetPortalId) { where.push('target_portal_id=?'); params.push(targetPortalId); }

      const [rows] = await pool.execute(
        `SELECT transfer_id AS transferId, ownership_id AS ownershipId, entity_uid AS entityUid, owner_player_id AS ownerPlayerId,
                source_server_id AS sourceServerId, target_server_id AS targetServerId, source_portal_id AS sourcePortalId,
                target_portal_id AS targetPortalId, transfer_mode AS transferMode, entity_type_id AS entityTypeId,
                entity_json AS entity, payload_sha256 AS payloadSha256, retry_count AS retryCount, expires_at_ms AS expiresAtMs
         FROM fb_entity_transfers
         WHERE ${where.join(' AND ')}
         ORDER BY created_at ASC
         LIMIT ${limit}`,
        params
      );
      sendJson(res, 200, {
        serverId: targetServerId,
        entities: rows.map(r => ({
          transferId: r.transferId,
          ownershipId: r.ownershipId,
          entityUid: r.entityUid,
          ownerPlayerId: r.ownerPlayerId,
          sourceServerId: r.sourceServerId,
          targetServerId: r.targetServerId,
          sourcePortalId: r.sourcePortalId,
          targetPortalId: r.targetPortalId,
          transferMode: r.transferMode,
          entityTypeId: r.entityTypeId,
          payloadSha256: r.payloadSha256,
          retryCount: Number(r.retryCount || 0),
          expiresAtMs: Number(r.expiresAtMs),
          entity: parseJsonSafe(r.entity)
        }))
      });
      return true;
    }

    // 2.5 POST /v1/entities/claim
    if (req.method === 'POST' && pathname === '/v1/entities/claim') {
      let b;
      try { b = await readJson(req, { maxBytes: ENTITY_MAX_REQUEST_BYTES }); }
      catch (e) { const r = handleJsonError(res, e); sendJson(res, r.status, r.body); return true; }

      const targetServerId = await requireBoundSpiServer(req, res, b.serverId);
      if (!targetServerId) return true;
      if (!validUuid(b.transferId)) { sendJson(res, 400, { error: 'Expected valid transferId' }); return true; }
      if (!(await checkEntityGlobalCircuitBreakers(res))) return true;
      if (!(await checkEntityExperimentalFlag(res))) return true;
      if (!(await getPortalsEnabled())) { sendJson(res, 403, { error: 'portals_disabled' }); return true; }
      const policy = await getEntityTransferPolicy();
      if (!policy.enabled) { sendJson(res, 403, { error: 'entity_transfers_disabled' }); return true; }
      const blockedPairs = await getPortalFlowBlocked();

      const now = Date.now();
      const claimToken = randomUUID();
      const claimExpiresMs = now + policy.claimLeaseMs;
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        const [rows] = await conn.execute('SELECT * FROM fb_entity_transfers WHERE transfer_id=? FOR UPDATE', [b.transferId]);
        if (!rows.length) { await conn.rollback(); sendJson(res, 404, { error: 'transfer_not_found' }); return true; }
        const row = rows[0];
        if (row.target_server_id !== targetServerId) {
          await conn.rollback();
          sendJson(res, 403, { error: 'target_server_mismatch', message: 'Transfer belongs to a different target server.' });
          return true;
        }
        const pairKey = portalPairKey(row.source_server_id, row.target_server_id);
        if (blockedPairs.includes(pairKey) || blockedPairs.includes(row.source_server_id) || blockedPairs.includes(row.target_server_id)) {
          await conn.rollback();
          sendJson(res, 403, { error: 'portal_flow_blocked', message: 'Portal flow between these servers is currently blocked.' });
          return true;
        }
        if (row.owner_player_id) {
          const blocked = await getPlayerBlockForServer(row.owner_player_id, targetServerId, conn);
          if (blocked) { await conn.rollback(); sendJson(res, 403, { error: 'player_blocked_on_target' }); return true; }
          if (!(await hasCurrentConsent(row.owner_player_id))) { await conn.rollback(); sendJson(res, 403, { error: 'consent_required' }); return true; }
          const freeze = await getPlayerFreezeStatus(row.owner_player_id, conn);
          if (freeze.frozen) { await conn.rollback(); sendJson(res, 423, { error: 'account_frozen' }); return true; }
        }
        const canClaimPending = row.status === 'pending' && Number(row.expires_at_ms) > now;
        const canReclaimExpired = row.status === 'claimed' && row.claim_expires_ms !== null && Number(row.claim_expires_ms) <= now && Number(row.retry_count) < policy.maxClaimRetries;
        if (!canClaimPending && !canReclaimExpired) {
          await conn.rollback();
          sendJson(res, 409, { error: 'already_claimed_or_expired', currentStatus: row.status });
          return true;
        }
        const nextRetry = Number(row.retry_count || 0) + 1;
        await conn.execute(
          `UPDATE fb_entity_transfers
           SET status='claimed', claim_token=?, claim_expires_ms=?, claimed_by_server_id=?, retry_count=?, updated_at=CURRENT_TIMESTAMP(3)
           WHERE transfer_id=?`,
          [claimToken, claimExpiresMs, targetServerId, nextRetry, b.transferId]
        );
        await conn.commit();
        sendJson(res, 200, {
          status: 'claimed',
          transferId: row.transfer_id,
          claimToken,
          claimExpiresMs,
          retryCount: nextRetry,
          payloadSha256: row.payload_sha256,
          sourceServerId: row.source_server_id,
          targetPortalId: row.target_portal_id,
          ownerPlayerId: row.owner_player_id,
          ownershipId: row.ownership_id,
          entityUid: row.entity_uid,
          entity: parseJsonSafe(row.entity_json)
        });
        return true;
      } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
    }

    // 2.6 POST /v1/entities/release
    if (req.method === 'POST' && pathname === '/v1/entities/release') {
      let b;
      try { b = await readJson(req, { maxBytes: ENTITY_MAX_REQUEST_BYTES }); }
      catch (e) { const r = handleJsonError(res, e); sendJson(res, r.status, r.body); return true; }

      const targetServerId = await requireBoundSpiServer(req, res, b.serverId);
      if (!targetServerId) return true;
      if (!validUuid(b.transferId) || typeof b.claimToken !== 'string' || !b.claimToken) {
        sendJson(res, 400, { error: 'Expected transferId and claimToken' });
        return true;
      }
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        const [rows] = await conn.execute('SELECT status, target_server_id, claim_token FROM fb_entity_transfers WHERE transfer_id=? FOR UPDATE', [b.transferId]);
        if (!rows.length) { await conn.rollback(); sendJson(res, 404, { error: 'transfer_not_found' }); return true; }
        const row = rows[0];
        if (row.target_server_id !== targetServerId) { await conn.rollback(); sendJson(res, 403, { error: 'target_server_mismatch' }); return true; }
        if (row.status !== 'claimed' || !row.claim_token || !safeTokenEqual(String(row.claim_token), String(b.claimToken))) {
          await conn.rollback();
          sendJson(res, 409, { error: 'invalid_claim_token' });
          return true;
        }
        await conn.execute(
          "UPDATE fb_entity_transfers SET status='pending', claim_token=NULL, claim_expires_ms=NULL, claimed_by_server_id=NULL, updated_at=CURRENT_TIMESTAMP(3) WHERE transfer_id=?",
          [b.transferId]
        );
        await conn.commit();
        sendJson(res, 200, { status: 'released', transferId: b.transferId });
        return true;
      } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
    }

    // 2.7 POST /v1/entities/complete
    if (req.method === 'POST' && pathname === '/v1/entities/complete') {
      let b;
      try { b = await readJson(req, { maxBytes: ENTITY_MAX_REQUEST_BYTES }); }
      catch (e) { const r = handleJsonError(res, e); sendJson(res, r.status, r.body); return true; }

      const targetServerId = await requireBoundSpiServer(req, res, b.serverId);
      if (!targetServerId) return true;
      if (!validUuid(b.transferId) || typeof b.claimToken !== 'string' || !b.claimToken) {
        sendJson(res, 409, { error: 'invalid_or_expired_claim', message: 'Valid transferId and claimToken are required.' });
        return true;
      }
      const dimensionId = typeof b.dimensionId === 'string' && b.dimensionId.trim() ? b.dimensionId.trim().slice(0, 80) : null;
      const now = Date.now();
      const conn = await pool.getConnection();
      let ownershipId = null;
      let ownerPlayerId = null;
      try {
        await conn.beginTransaction();
        const [rows] = await conn.execute('SELECT * FROM fb_entity_transfers WHERE transfer_id=? FOR UPDATE', [b.transferId]);
        if (!rows.length) { await conn.rollback(); sendJson(res, 404, { error: 'transfer_not_found' }); return true; }
        const row = rows[0];
        if (row.target_server_id !== targetServerId) {
          await conn.rollback();
          sendJson(res, 403, { error: 'target_server_mismatch' });
          return true;
        }
        if (
          row.status !== 'claimed' ||
          !row.claim_token ||
          row.claim_expires_ms === null ||
          Number(row.claim_expires_ms) <= now ||
          !safeTokenEqual(String(row.claim_token), String(b.claimToken))
        ) {
          await conn.rollback();
          sendJson(res, 409, { error: 'invalid_or_expired_claim' });
          return true;
        }
        ownershipId = row.ownership_id;
        ownerPlayerId = row.owner_player_id;
        await conn.execute(
          "UPDATE fb_entity_transfers SET status='spawned', claim_token=NULL, claim_expires_ms=NULL, completed_at=CURRENT_TIMESTAMP(3), updated_at=CURRENT_TIMESTAMP(3) WHERE transfer_id=?",
          [b.transferId]
        );
        if (ownershipId) {
          await conn.execute(
            `UPDATE fb_pcd_ownership
             SET status='active', last_server_id=?, last_dimension_id=COALESCE(?, last_dimension_id),
                 active_transfer_id=NULL, last_seen_at=CURRENT_TIMESTAMP(3), revision=revision+1, updated_at=CURRENT_TIMESTAMP(3)
             WHERE ownership_id=?`,
            [targetServerId, dimensionId, ownershipId]
          );
        }
        await conn.commit();
      } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }

      await auditEvent('entity_transfer_spawned', 'ok', { playerId: ownerPlayerId, serverId: targetServerId });
      sendJson(res, 200, { status: 'spawned', transferId: b.transferId, ownershipId });
      return true;
    }

    // 2.8 POST /v1/entities/quarantine
    if (req.method === 'POST' && pathname === '/v1/entities/quarantine') {
      let b;
      try { b = await readJson(req, { maxBytes: ENTITY_MAX_REQUEST_BYTES }); }
      catch (e) { const r = handleJsonError(res, e); sendJson(res, r.status, r.body); return true; }

      const targetServerId = await requireBoundSpiServer(req, res, b.serverId);
      if (!targetServerId) return true;
      if (!validUuid(b.transferId) || typeof b.claimToken !== 'string' || !b.claimToken) {
        sendJson(res, 409, { error: 'invalid_or_expired_claim' });
        return true;
      }
      const reason = typeof b.reason === 'string' && b.reason.trim() ? b.reason.trim().slice(0, 160) : 'spawn_failed';
      const policy = await getEntityTransferPolicy();
      const now = Date.now();
      const quarantineExpiresMs = now + policy.quarantineTtlMs;
      const conn = await pool.getConnection();
      let ownerPlayerId = null;
      try {
        await conn.beginTransaction();
        const [rows] = await conn.execute('SELECT * FROM fb_entity_transfers WHERE transfer_id=? FOR UPDATE', [b.transferId]);
        if (!rows.length) { await conn.rollback(); sendJson(res, 404, { error: 'transfer_not_found' }); return true; }
        const row = rows[0];
        if (row.target_server_id !== targetServerId) {
          await conn.rollback();
          sendJson(res, 403, { error: 'target_server_mismatch' });
          return true;
        }
        if (
          row.status !== 'claimed' ||
          !row.claim_token ||
          row.claim_expires_ms === null ||
          Number(row.claim_expires_ms) <= now ||
          !safeTokenEqual(String(row.claim_token), String(b.claimToken))
        ) {
          await conn.rollback();
          sendJson(res, 409, { error: 'invalid_or_expired_claim' });
          return true;
        }
        ownerPlayerId = row.owner_player_id;
        await conn.execute(
          `UPDATE fb_entity_transfers
           SET status='quarantined', quarantine_reason=?, claim_token=NULL, claim_expires_ms=NULL, claimed_by_server_id=NULL,
               expires_at_ms=?, updated_at=CURRENT_TIMESTAMP(3)
           WHERE transfer_id=?`,
          [reason, quarantineExpiresMs, b.transferId]
        );
        if (row.ownership_id) {
          await conn.execute(
            "UPDATE fb_pcd_ownership SET status='quarantined', active_transfer_id=?, updated_at=CURRENT_TIMESTAMP(3) WHERE ownership_id=?",
            [b.transferId, row.ownership_id]
          );
        }
        await conn.commit();
      } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }

      await auditEvent('entity_transfer_quarantined', 'ok', { playerId: ownerPlayerId, serverId: targetServerId });
      sendJson(res, 200, { status: 'quarantined', transferId: b.transferId, reason });
      return true;
    }

    // 2.9 POST /v1/entities/rollback (Two-phase safe return: /pen self-rollback + operator override)
    if (req.method === 'POST' && pathname === '/v1/entities/rollback') {
      let b;
      try { b = await readJson(req, { maxBytes: ENTITY_MAX_REQUEST_BYTES }); }
      catch (e) { const r = handleJsonError(res, e); sendJson(res, r.status, r.body); return true; }

      const sourceServerId = await requireBoundSpiServer(req, res, b.sourceServerId);
      if (!sourceServerId) return true;
      if (!(await checkEntityGlobalCircuitBreakers(res))) return true;

      const action = b.action || 'claim';
      const initiatedBy = b.initiatedBy === 'operator' ? 'operator' : 'player_pen';
      const policy = await getEntityTransferPolicy();

      if (action === 'list') {
        if (initiatedBy === 'player_pen' && !validUuid(b.ownerPlayerId)) {
          sendJson(res, 400, { error: 'Expected valid ownerPlayerId' });
          return true;
        }
        await reclaimExpiredEntityLeases({ sourceServerId, policy });
        const where = ["source_server_id=?", "status IN ('pending','quarantined')"];
        const params = [sourceServerId];
        if (validUuid(b.ownerPlayerId)) {
          where.push('owner_player_id=?');
          params.push(b.ownerPlayerId);
        }
        const [rows] = await pool.execute(
          `SELECT transfer_id AS transferId, ownership_id AS ownershipId, entity_uid AS entityUid, owner_player_id AS ownerPlayerId,
                  target_server_id AS targetServerId, entity_type_id AS entityTypeId, status, quarantine_reason AS quarantineReason,
                  expires_at_ms AS expiresAtMs, created_at AS createdAt
           FROM fb_entity_transfers
           WHERE ${where.join(' AND ')}
           ORDER BY updated_at DESC LIMIT 20`,
          params
        );
        sendJson(res, 200, { sourceServerId, transfers: rows });
        return true;
      }

      if (!validUuid(b.transferId)) {
        sendJson(res, 400, { error: 'Expected valid transferId' });
        return true;
      }

      const now = Date.now();
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        const [rows] = await conn.execute('SELECT * FROM fb_entity_transfers WHERE transfer_id=? FOR UPDATE', [b.transferId]);
        if (!rows.length) { await conn.rollback(); sendJson(res, 404, { error: 'transfer_not_found' }); return true; }
        const row = rows[0];
        if (row.source_server_id !== sourceServerId) {
          await conn.rollback();
          sendJson(res, 403, { error: 'source_server_mismatch', message: 'Rollback must be initiated by the original source server.' });
          return true;
        }

        if (action === 'claim') {
          if (initiatedBy === 'player_pen') {
            if (!validUuid(b.ownerPlayerId) || row.owner_player_id !== b.ownerPlayerId) {
              await conn.rollback();
              sendJson(res, 403, { error: 'ownership_mismatch' });
              return true;
            }
            if (!(await hasCurrentConsent(b.ownerPlayerId))) {
              await conn.rollback();
              sendJson(res, 403, { error: 'consent_required' });
              return true;
            }
            if ((await getPlayerFreezeStatus(b.ownerPlayerId, conn)).frozen) {
              await conn.rollback();
              sendJson(res, 423, { error: 'account_frozen' });
              return true;
            }
          }
          if (['claimed', 'spawned', 'rolled_back', 'cancelled'].includes(row.status)) {
            await conn.rollback();
            sendJson(res, 409, { error: 'cannot_rollback_claimed_or_spawned', currentStatus: row.status });
            return true;
          }
          const canClaimRollback =
            row.status === 'pending' ||
            row.status === 'quarantined' ||
            (row.status === 'rollback_claimed' && row.claim_expires_ms !== null && Number(row.claim_expires_ms) <= now);
          if (!canClaimRollback) {
            await conn.rollback();
            sendJson(res, 409, { error: 'rollback_already_claimed_or_invalid', currentStatus: row.status });
            return true;
          }
          const claimToken = randomUUID();
          const claimExpiresMs = now + policy.claimLeaseMs;
          await conn.execute(
            `UPDATE fb_entity_transfers
             SET status='rollback_claimed', claim_token=?, claim_expires_ms=?, claimed_by_server_id=?, updated_at=CURRENT_TIMESTAMP(3)
             WHERE transfer_id=?`,
            [claimToken, claimExpiresMs, sourceServerId, b.transferId]
          );
          await conn.commit();
          sendJson(res, 200, {
            status: 'rollback_claimed',
            transferId: row.transfer_id,
            claimToken,
            claimExpiresMs,
            ownershipId: row.ownership_id,
            ownerPlayerId: row.owner_player_id,
            entity: parseJsonSafe(row.entity_json)
          });
          return true;
        }

        if (action === 'complete') {
          if (
            row.status !== 'rollback_claimed' ||
            !row.claim_token ||
            row.claim_expires_ms === null ||
            Number(row.claim_expires_ms) <= now ||
            !safeTokenEqual(String(row.claim_token), String(b.claimToken || ''))
          ) {
            await conn.rollback();
            sendJson(res, 409, { error: 'invalid_or_expired_rollback_claim' });
            return true;
          }
          await conn.execute(
            "UPDATE fb_entity_transfers SET status='rolled_back', claim_token=NULL, claim_expires_ms=NULL, completed_at=CURRENT_TIMESTAMP(3), updated_at=CURRENT_TIMESTAMP(3) WHERE transfer_id=?",
            [b.transferId]
          );
          if (row.ownership_id) {
            await conn.execute(
              "UPDATE fb_pcd_ownership SET status='active', last_server_id=?, active_transfer_id=NULL, last_seen_at=CURRENT_TIMESTAMP(3), revision=revision+1, updated_at=CURRENT_TIMESTAMP(3) WHERE ownership_id=?",
              [sourceServerId, row.ownership_id]
            );
          }
          await conn.commit();
          await auditEvent('entity_rollback_completed', initiatedBy, { playerId: row.owner_player_id, serverId: sourceServerId });
          sendJson(res, 200, { status: 'rolled_back', transferId: b.transferId, ownershipId: row.ownership_id });
          return true;
        }

        if (action === 'release') {
          if (row.status !== 'rollback_claimed' || !row.claim_token || !safeTokenEqual(String(row.claim_token), String(b.claimToken || ''))) {
            await conn.rollback();
            sendJson(res, 409, { error: 'invalid_rollback_claim_token' });
            return true;
          }
          await conn.execute(
            "UPDATE fb_entity_transfers SET status='quarantined', claim_token=NULL, claim_expires_ms=NULL, claimed_by_server_id=NULL, updated_at=CURRENT_TIMESTAMP(3) WHERE transfer_id=?",
            [b.transferId]
          );
          await conn.commit();
          sendJson(res, 200, { status: 'released', transferId: b.transferId });
          return true;
        }

        await conn.rollback();
        sendJson(res, 400, { error: 'invalid_rollback_action' });
        return true;
      } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
    }

    return false;
  }

  return { handleEntityAndOwnershipRoute };
}

module.exports = { createEntityRoutes };
