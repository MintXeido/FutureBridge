'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, randomBytes, createHash, createCipheriv, createDecipheriv } = require('node:crypto');
const mysql = require('mysql2/promise');
const {
  hashUsername: computeUsernameHash,
  hashXuid: computeXuidHash,
  unifiedUsernameSubject,
  validId,
  validUuid,
  validPin,
  validPcdName,
  validFbUsername,
  generateFbUsername,
  generatePcdName,
  hashPin,
  verifyPin,
  generateRecoveryCode,
  hashRecoveryCode,
  verifyRecoveryCode,
  generateExportToken,
  portalColorKey,
  sha256,
  safeTokenEqual,
  hasXuidField,
  stripRawPlayerName
} = require('./identity');
const {
  MAX_BATCH_OPS,
  MAX_BATCH_BODY_BYTES,
  MAX_SINGLE_BODY_BYTES,
  DEFAULT_CUSTOM_PCD_POLICY,
  POLICY_LIMITS,
  validateNamespace,
  validateEntryKey,
  validateOperationId,
  validateDeliveryMode,
  validateSchemaVersion,
  validateSyncOrigin,
  validateExpectedRevision,
  validateAndCanonicalizePayload,
  normalizeCustomPcdPolicy,
  validateCustomPcdPolicyPatch,
  isNamespaceAllowed,
  createCustomPcdRateLimiter,
  isCustomPcdFeatureActive
} = require('./custom-pcd');
const { createAdminOps } = require('./admin-ops');
const { createEntityRoutes } = require('./entity-routes');
const { checkForUpdates, getCachedUpdateSummary } = require('./updater');
const { isSmtpConfigured, sendEmail } = require('./mailer');
const { parseProperties, sendJson, readJson, bearerToken, authorized, createWebDashboardProxy } = require('./http-utils');
const { initDb } = require('./schema');
const { createDatabaseRouter, clearArchitectureState } = require('./db');
const { createMcApiClient, clampTimeoutMs, resolveLookupEnabledFlag } = require('./mc-api');
const {
  resolveOnboardingIdentity,
  ensureFutureBridgeProfileTx,
  recoverFreshIdentityBranch2Tx
} = require('./xuid-resolution');
const {
  PORTAL_DEFAULT_WIDTH,
  PORTAL_DEFAULT_HEIGHT,
  ENTITY_MAX_REQUEST_BYTES,
  ENTITY_MAX_BATCH_SIZE,
  ENTITY_TYPE_ID_REGEX,
  TIER0_HARD_BLOCKED_ENTITIES,
  DEFAULT_ENTITY_TRANSFER_POLICY,
  normalizeEntityTransferPolicy,
  evaluateEntityTransferPolicy,
  validateEntityTransferPayload,
  validateEntityPortalRoute,
  validatePortalDimensions,
  portalPairKey,
  isServerActivelyEnrolled,
  recalculatePortalPair: recalculatePortalPairWithConn,
  deactivatePortalsForServer: deactivatePortalsForServerWithConn,
  evaluatePortalList,
  resolveConsentJoinPolicies,
  evaluateLastSessionRedirect
} = require('./portal-policy');

const API_VERSION = '0.9.19';
const SPI_REQUEST_TTL_MS = 5 * 60 * 1000;
const MASTER_ENDER_CHEST_ENABLED = false;
const MAX_CHAT_RING = 150;
const CHAT_TTL_MS = 2 * 60 * 1000;
const PENDING_KICK_TTL_MS = 5 * 60 * 1000;
const VALID_DIFFICULTIES = new Set(['peaceful', 'easy', 'normal', 'hard']);
let chatSeq = 1;
const chatRing = [];
const adminMessageLog = [];
const pendingPlayerKicks = new Map();
const entityWakeDebounce = new Map();
const ENTITY_WAKE_DEBOUNCE_MS = 30 * 1000;
const ENTITY_PLAYER_RATE_LIMIT = 10;
const ENTITY_PORTAL_RATE_LIMIT = 20;
const ENTITY_RATE_WINDOW_MS = 60 * 1000;
const ENTITY_CAP_PER_PLAYER = 12;
const ENTITY_CAP_PER_TARGET = 100;
const ENTITY_CAP_GLOBAL = 500;
const ENTITY_STAGING_TTL_MS = 60 * 1000;
const ENTITY_BOOT_REPLAY_GRACE_MS = 10 * 60 * 1000;
let portalVersion = 1;

function enqueuePlayerKick(playerId, reason) {
  if (!validUuid(playerId)) return;
  pendingPlayerKicks.set(playerId, {
    playerId,
    reason: String(reason || 'Your FutureBridge account was updated. Please rejoin.').slice(0, 180),
    createdAtMs: Date.now(),
    deliveredServers: new Set()
  });
}

function getPendingKicksForServer(serverId, filterPlayerIds = null) {
  const now = Date.now();
  const out = [];
  const allowSet = Array.isArray(filterPlayerIds) ? new Set(filterPlayerIds) : null;
  for (const [pid, item] of pendingPlayerKicks.entries()) {
    if (now - item.createdAtMs > PENDING_KICK_TTL_MS) {
      pendingPlayerKicks.delete(pid);
      continue;
    }
    if (item.deliveredServers.has(serverId)) continue;
    if (allowSet && !allowSet.has(pid)) continue;
    item.deliveredServers.add(serverId);
    out.push({ playerId: item.playerId, reason: item.reason });
  }
  return out;
}

function pruneChatRing(now = Date.now()) {
  const cutoff = now - CHAT_TTL_MS;
  while (chatRing.length && (chatRing.length > MAX_CHAT_RING || chatRing[0].createdAtMs <= cutoff)) {
    chatRing.shift();
  }
}
const WEB_DASHBOARD_URL = (process.env.FB_WEB_DASHBOARD_URL || '').replace(/\/$/, '');
const DB_ADMINER_URL = (process.env.FB_DB_ADMINER_URL || '').replace(/\/$/, '');
const DB_ADMINER_ENABLED = process.env.FB_DB_ADMINER_ENABLED === 'true';
const SERVER_WAKE_WEBHOOK_URL = (process.env.FB_SERVER_WAKE_WEBHOOK_URL || '').trim();
const SERVER_WAKE_WEBHOOK_TOKEN = (process.env.FB_SERVER_WAKE_WEBHOOK_TOKEN || '').trim();
const USERNAME_HASH_KEY = process.env.FB_USERNAME_HASH_KEY || '';
const USERNAME_HASH_KEY_VERSION = process.env.FB_USERNAME_HASH_KEY_VERSION || 'v1';
const XUID_HASH_KEY = (process.env.FB_XUID_HASH_KEY || '').trim();
const XUID_HASH_KEY_VERSION = process.env.FB_XUID_HASH_KEY_VERSION || 'v1';
const MC_API_KEY = (process.env.FB_MC_API_KEY || '').trim();
const XUID_LOOKUP_ENABLED = resolveLookupEnabledFlag(process.env.FB_XUID_LOOKUP_ENABLED, MC_API_KEY);
const MC_API_TIMEOUT_MS = clampTimeoutMs(process.env.FB_MC_API_TIMEOUT_MS);
const DELETION_GRACE_MS = 24 * 60 * 60 * 1000;
const UNOWNED_PCD_GRACE_MS = 48 * 60 * 60 * 1000;
const EXPORT_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
const SERVER_OFFLINE_TIMEOUT_MS = 90 * 1000;
const RATE_LIMIT_MAX_ATTEMPTS = 5;
const RATE_LIMIT_LOCKOUT_MS = 5 * 60 * 1000;
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const TEMP_OPS_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const TEMP_HISTORY_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

function hashUsername(name) {
  return computeUsernameHash(name, USERNAME_HASH_KEY);
}
function hashXuid(rawXuid) {
  return computeXuidHash(rawXuid, USERNAME_HASH_KEY, XUID_HASH_KEY);
}
const mcApiClient = createMcApiClient({
  apiKey: MC_API_KEY,
  enabled: XUID_LOOKUP_ENABLED,
  timeoutMs: MC_API_TIMEOUT_MS,
  hashUsernameFn: hashUsername,
  hashXuidFn: hashXuid
});
function exportEncKey() {
  return createHash('sha256').update(`${USERNAME_HASH_KEY}:fb-export-v1`, 'utf8').digest();
}
function encryptExportToken(token) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', exportEncKey(), iv);
  const ct = Buffer.concat([cipher.update(String(token), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${ct.toString('base64url')}`;
}
function decryptExportToken(blob) {
  if (typeof blob !== 'string') return null;
  const parts = blob.split('.');
  if (parts.length !== 3) return null;
  try {
    const [ivB, tagB, ctB] = parts;
    const decipher = createDecipheriv('aes-256-gcm', exportEncKey(), Buffer.from(ivB, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagB, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(ctB, 'base64url')), decipher.final()]).toString('utf8');
  } catch { return null; }
}

const API_ROOT = path.resolve(__dirname, '../..');
const PROPERTIES_FILE = path.join(API_ROOT, 'api.properties');
const ALLOWLIST_FILE = path.join(API_ROOT, 'allowlist.json');
const IDENTITY_BRIDGE_TOKEN = process.env.IDENTITY_BRIDGE_TOKEN || '';
const STEN_ADMIN_TOKEN = process.env.STEN_ADMIN_TOKEN || '';
const SPI_ENROLLMENT_TOKEN = process.env.SPI_ENROLLMENT_TOKEN || '';

let CONFIG;
try {
  CONFIG = parseProperties(PROPERTIES_FILE);
} catch (error) {
  console.error(`[FutureBridge API] Configuration error: ${error.message}`);
  process.exit(1);
}

const PORT = CONFIG.port;
const pool = createDatabaseRouter(CONFIG);

function loadAllowlist() {
  let parsed;
  try { parsed = JSON.parse(fs.readFileSync(ALLOWLIST_FILE, 'utf8')); }
  catch (error) { throw new Error(`Unable to read allowlist.json: ${error.message}`); }
  if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.servers)) throw new Error('allowlist.json must contain version: 1 and a servers array');
  const seen = new Set();
  for (const entry of parsed.servers) {
    if (!entry || typeof entry.serverId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(entry.serverId) || typeof entry.enabled !== 'boolean') {
      throw new Error('Each allowlist entry must contain a valid serverId and boolean enabled');
    }
    if (seen.has(entry.serverId)) throw new Error(`Duplicate serverId in allowlist.json: ${entry.serverId}`);
    seen.add(entry.serverId);
  }
  return parsed.servers;
}
function isServerAllowed(serverId) {
  if (!CONFIG.allowList) return true;
  const entries = loadAllowlist();
  return entries.some(entry => entry.serverId === serverId && entry.enabled === true);
}

async function refreshOfflineServers() {
  const timeoutSec = Math.ceil(SERVER_OFFLINE_TIMEOUT_MS / 1000);
  await pool.query(
    `UPDATE fb_sten_servers SET status='offline' WHERE status='online' AND last_seen_at IS NOT NULL AND last_seen_at < DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL ${timeoutSec} SECOND)`
  );
}

const customPcdRateLimiter = createCustomPcdRateLimiter({
  windowMs: 60_000,
  maxRequests: 60,
  maxBuckets: 10_000
});

async function runWithDeadlockRetry(fn, maxRetries = 3) {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      const isDeadlock = err && (err.code === 'ER_LOCK_DEADLOCK' || err.errno === 1213);
      if (!isDeadlock || attempt >= maxRetries) throw err;
      attempt += 1;
      await new Promise(resolve => setTimeout(resolve, 15 * attempt));
    }
  }
}

async function runTempDataCleanup() {
  const now = Date.now();
  customPcdRateLimiter.prune(now);
  await pool.execute('DELETE FROM fb_onboarding WHERE expires_at_ms<=?', [now]);
  await pool.execute('DELETE FROM fb_export_tokens WHERE expires_at_ms<=?', [now]);
  await pool.execute('DELETE FROM fb_api_sessions WHERE expires_at_ms<=?', [now]);
  await pool.execute('DELETE FROM fb_portal_arrivals WHERE expires_at_ms<=?', [now]);
  pruneChatRing(now);
  await pool.execute('DELETE FROM fb_rate_limits WHERE locked_until_ms<=? AND window_started_ms<?', [now, now - 60 * 60 * 1000]);
  await pool.query(`DELETE FROM fb_pcd_ops WHERE created_at < DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL ${Math.ceil(TEMP_OPS_RETENTION_MS / 86400000)} DAY)`);
  await pool.execute("DELETE FROM fb_deletion_requests WHERE status IN ('completed','cancelled') AND requested_at_ms<?", [now - TEMP_HISTORY_RETENTION_MS]);
  await pool.query(`DELETE FROM fb_audit_log WHERE created_at < DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL ${Math.ceil(TEMP_HISTORY_RETENTION_MS / 86400000)} DAY)`);
  await pool.query(`DELETE FROM fb_presence WHERE state='inactive' AND last_seen_at < DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL ${Math.ceil(TEMP_HISTORY_RETENTION_MS / 86400000)} DAY)`);
  // FB122526-1226: Entity transfer lease reaper & tiered retention (never auto-deletes owned quarantined rows)
  try {
    await pool.query(
      "UPDATE fb_entity_transfers SET status='expired', updated_at=CURRENT_TIMESTAMP(3) WHERE status='staging' AND created_at < DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL 10 MINUTE)"
    );
    await reclaimExpiredEntityLeases();
    await pool.query(
      "DELETE FROM fb_entity_transfers WHERE owner_player_id IS NULL AND status IN ('spawned','expired','rolled_back','cancelled') AND updated_at < DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL 1 HOUR)"
    );
    await pool.query(
      "DELETE FROM fb_entity_transfers WHERE owner_player_id IS NOT NULL AND status IN ('spawned','expired','rolled_back','cancelled') AND updated_at < DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL 7 DAY)"
    );
    await pool.execute(
      "DELETE FROM fb_entity_transfers WHERE owner_player_id IS NULL AND status='quarantined' AND expires_at_ms<=?",
      [now]
    );
  } catch (e) {
    console.error('[DB Cleanup] Entity transfer cleanup error:', e.message);
  }
}

async function auditEvent(eventType, outcome, { playerId = null, pcdId = null, serverId = null } = {}) {
  try {
    await pool.execute(
      'INSERT INTO fb_audit_log(event_type, player_id, pcd_id, server_id, outcome) VALUES (?,?,?,?,?)',
      [String(eventType).slice(0, 60), playerId, pcdId, serverId, String(outcome).slice(0, 32)]
    );
  } catch {}
}

async function checkRateLimit(scopeKey) {
  const now = Date.now();
  const [rows] = await pool.execute('SELECT failed_count, locked_until_ms FROM fb_rate_limits WHERE scope_key=? LIMIT 1', [scopeKey]);
  if (!rows.length) return { allowed: true, retryAfterSeconds: 0 };
  const lockedUntil = Number(rows[0].locked_until_ms);
  if (lockedUntil > now) return { allowed: false, retryAfterSeconds: Math.ceil((lockedUntil - now) / 1000) };
  return { allowed: true, retryAfterSeconds: 0 };
}

async function recordRateLimitFailure(scopeKey) {
  const now = Date.now();
  const [rows] = await pool.execute('SELECT failed_count, window_started_ms FROM fb_rate_limits WHERE scope_key=? LIMIT 1', [scopeKey]);
  if (!rows.length || now - Number(rows[0].window_started_ms) > RATE_LIMIT_WINDOW_MS) {
    await pool.execute(
      'INSERT INTO fb_rate_limits(scope_key, failed_count, locked_until_ms, window_started_ms) VALUES (?,1,0,?) ON DUPLICATE KEY UPDATE failed_count=1, locked_until_ms=0, window_started_ms=VALUES(window_started_ms)',
      [scopeKey, now]
    );
    return;
  }
  const nextCount = Number(rows[0].failed_count) + 1;
  const lockedUntil = nextCount >= RATE_LIMIT_MAX_ATTEMPTS ? now + RATE_LIMIT_LOCKOUT_MS : 0;
  await pool.execute('UPDATE fb_rate_limits SET failed_count=?, locked_until_ms=? WHERE scope_key=?', [nextCount, lockedUntil, scopeKey]);
}

async function clearRateLimit(scopeKey) {
  await pool.execute('DELETE FROM fb_rate_limits WHERE scope_key=?', [scopeKey]);
}

async function verifyPlayerMcUsername(playerId, providedName) {
  if (typeof providedName !== 'string' || !providedName.trim() || providedName.trim().length > 80) return false;
  let subject;
  try { subject = unifiedUsernameSubject(hashUsername(providedName)); }
  catch { return false; }
  const [rows] = await pool.execute(
    "SELECT 1 FROM fb_identities WHERE provider='minecraft-name-hmac' AND subject=? AND player_id=? LIMIT 1",
    [subject, playerId]
  );
  return rows.length > 0;
}

async function currentMandatoryConsent() {
  const [rows] = await pool.query('SELECT document_key AS documentKey,version,title,body,created_at AS createdAt FROM fb_consent_docs WHERE is_active=1 AND is_mandatory=1 ORDER BY created_at DESC LIMIT 1');
  return rows[0] || null;
}
async function hasCurrentConsent(playerId) {
  if (!playerId) return false;
  const mandatory = await currentMandatoryConsent();
  if (!mandatory) return false;
  const [rows] = await pool.execute("SELECT 1 FROM fb_consents WHERE provider='futurebridge-player' AND subject=? AND document_key=? AND version=? LIMIT 1", [String(playerId), mandatory.documentKey, mandatory.version]);
  return rows.length > 0;
}
async function consentRequiredResponse(res) {
  const mandatory = await currentMandatoryConsent();
  return sendJson(res, 428, { error: 'mandatory_consent_required', message: 'Accept the current mandatory FutureBridge consent before using protected services.', requiredDocument: mandatory ? { documentKey: mandatory.documentKey, version: mandatory.version, title: mandatory.title } : null });
}

async function ensurePlayerPcd(playerId, conn = pool) {
  const [rows] = await conn.execute('SELECT pcd_id, revision, pcd_name FROM fb_pcds WHERE player_id=? LIMIT 1', [playerId]);
  if (rows.length) {
    if (!rows[0].pcd_name || !String(rows[0].pcd_name).trim()) {
      const autoName = generatePcdName();
      await conn.execute('UPDATE fb_pcds SET pcd_name=?, pcd_name_key=? WHERE pcd_id=?', [autoName, autoName.toLowerCase(), rows[0].pcd_id]);
      return { pcdId: rows[0].pcd_id, revision: Number(rows[0].revision), pcdName: autoName };
    }
    return { pcdId: rows[0].pcd_id, revision: Number(rows[0].revision), pcdName: rows[0].pcd_name };
  }
  const pcdId = randomUUID();
  const autoName = generatePcdName();
  await conn.execute('INSERT IGNORE INTO fb_pcds(pcd_id, player_id, pcd_name, pcd_name_key, revision) VALUES (?,?,?,?,0)', [pcdId, playerId, autoName, autoName.toLowerCase()]);
  const [after] = await conn.execute('SELECT pcd_id, revision, pcd_name FROM fb_pcds WHERE player_id=? LIMIT 1', [playerId]);
  return { pcdId: after[0].pcd_id, revision: Number(after[0].revision), pcdName: after[0].pcd_name || autoName };
}

async function resolveEffectivePcd(playerId, conn = pool) {
  const own = await ensurePlayerPcd(playerId, conn);
  const [memberships] = await conn.execute(
    `SELECT p.pcd_id, p.player_id AS owner_player_id, p.revision, p.pcd_name, m.join_mode
     FROM fb_pcd_members m JOIN fb_pcds p ON p.pcd_id=m.pcd_id
     WHERE m.player_id=? AND m.status='active' AND p.sharing_enabled=1 AND p.status IN ('active','unowned_pending_delete') LIMIT 1`,
    [playerId]
  );
  if (memberships.length) {
    return {
      pcdId: memberships[0].pcd_id,
      ownerPlayerId: memberships[0].owner_player_id,
      pcdName: memberships[0].pcd_name || null,
      revision: Number(memberships[0].revision),
      isSharedMember: true,
      joinMode: memberships[0].join_mode || 'dormant',
      ownPcdId: own.pcdId
    };
  }
  return { pcdId: own.pcdId, ownerPlayerId: playerId, revision: own.revision, isSharedMember: false, joinMode: 'owner', ownPcdId: own.pcdId };
}

async function restoreDepartingMemberPcd(hostPcdId, memberPlayerId, conn = pool) {
  const [mRows] = await conn.execute(
    "SELECT join_mode, prev_sharing_enabled FROM fb_pcd_members WHERE pcd_id=? AND player_id=? AND status='active' LIMIT 1",
    [hostPcdId, memberPlayerId]
  );
  const joinMode = mRows[0]?.join_mode || 'dormant';
  const prevSharing = mRows[0]?.prev_sharing_enabled ? 1 : 0;
  const own = await ensurePlayerPcd(memberPlayerId, conn);
  await conn.execute(
    "UPDATE fb_pcds SET status='active', sharing_enabled=? WHERE pcd_id=? AND status='dormant'",
    [prevSharing, own.pcdId]
  );
  // FB122526-1226: Immutable owner_player_id — departing player's owned pets/entities always follow them back to personal ownPcdId.
  await conn.execute(
    'UPDATE fb_pcd_ownership SET pcd_id=?, updated_at=CURRENT_TIMESTAMP(3) WHERE owner_player_id=? AND pcd_id=?',
    [own.pcdId, memberPlayerId, hostPcdId]
  );
  await conn.execute(
    'UPDATE fb_entity_transfers SET pcd_id=?, updated_at=CURRENT_TIMESTAMP(3) WHERE owner_player_id=? AND pcd_id=?',
    [own.pcdId, memberPlayerId, hostPcdId]
  );
  return { joinMode, prevSharingEnabled: !!prevSharing };
}

async function kickAllMembersFromPcd(pcdId, conn = pool) {
  const [members] = await conn.execute("SELECT player_id FROM fb_pcd_members WHERE pcd_id=? AND status='active'", [pcdId]);
  if (!members.length) return 0;
  for (const m of members) await restoreDepartingMemberPcd(pcdId, m.player_id, conn);
  await conn.execute("DELETE FROM fb_pcd_members WHERE pcd_id=? AND status='active'", [pcdId]);
  return members.length;
}

async function ensureAssignedFbUsername(playerId, conn = pool) {
  const [cur] = await conn.execute('SELECT fb_username, status FROM fb_ppi WHERE player_id=? LIMIT 1', [playerId]);
  if (!cur.length) return null;
  if (cur[0].status === 'deleted') return null;
  const existing = typeof cur[0].fb_username === 'string' ? cur[0].fb_username.trim() : '';
  if (existing && validFbUsername(existing)) return existing;
  for (let attempt = 0; attempt < 30; attempt++) {
    const candidate = generateFbUsername(attempt >= 18);
    const [taken] = await conn.execute('SELECT player_id FROM fb_ppi WHERE LOWER(fb_username)=LOWER(?) LIMIT 1', [candidate]);
    if (taken.length) continue;
    try {
      await conn.execute('UPDATE fb_ppi SET fb_username=? WHERE player_id=?', [candidate, playerId]);
      return candidate;
    } catch (err) {
      if (err && err.code === 'ER_DUP_ENTRY') continue;
      throw err;
    }
  }
  const fallback = `Bridge${randomBytes(3).toString('hex')}`;
  await conn.execute('UPDATE fb_ppi SET fb_username=? WHERE player_id=?', [fallback, playerId]);
  return fallback;
}

async function ensureFutureBridgeProfile(usernameHash, xuidHash = null) {
  return ensureFutureBridgeProfileTx({
    pool,
    usernameHash,
    xuidHash,
    ensurePlayerPcd,
    ensureAssignedFbUsername,
    randomUUID
  });
}

async function runDeletionSweeper() {
  const now = Date.now();
  const [due] = await pool.execute("SELECT player_id FROM fb_deletion_requests WHERE status='pending' AND scheduled_for_ms<=?", [now]);
  for (const row of due) {
    const playerId = row.player_id;
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      await conn.execute('DELETE FROM fb_state_snapshots WHERE player_id=?', [playerId]);
      await conn.execute('DELETE FROM fb_server_state WHERE player_id=?', [playerId]);
      await conn.execute('DELETE FROM fb_pcd_ops WHERE player_id=?', [playerId]);
      await conn.execute('DELETE FROM fb_pcd_cooldowns WHERE player_id=?', [playerId]);
      await conn.execute('DELETE FROM fb_presence WHERE player_id=?', [playerId]);
      await conn.execute('DELETE FROM fb_export_tokens WHERE player_id=?', [playerId]);
      await conn.execute("DELETE FROM fb_consents WHERE provider='futurebridge-player' AND subject=?", [playerId]);
      await conn.execute('DELETE FROM fb_identities WHERE player_id=?', [playerId]);
      await conn.execute('DELETE FROM fb_onboarding WHERE player_id=?', [playerId]);
      await conn.execute('DELETE FROM fb_pcd_mgmt_requests WHERE owner_player_id=?', [playerId]);
      await conn.execute('DELETE FROM fb_pcd_members WHERE player_id=?', [playerId]);
      await conn.execute('DELETE FROM fb_entity_transfers WHERE owner_player_id=?', [playerId]);
      await conn.execute('DELETE FROM fb_pcd_ownership WHERE owner_player_id=?', [playerId]);

      const [ownPcds] = await conn.execute('SELECT pcd_id FROM fb_pcds WHERE player_id=? LIMIT 1', [playerId]);
      let retainedForShared = false;
      if (ownPcds.length) {
        const pcdId = ownPcds[0].pcd_id;
        const [activeMembers] = await conn.execute("SELECT COUNT(*) AS c FROM fb_pcd_members WHERE pcd_id=? AND status='active'", [pcdId]);
        if (Number(activeMembers[0].c) > 0) {
          await conn.execute("UPDATE fb_pcds SET status='unowned_pending_delete', unowned_delete_at_ms=?, pin_hash=NULL, recovery_code_hash=NULL WHERE pcd_id=?", [now + UNOWNED_PCD_GRACE_MS, pcdId]);
          await conn.execute("UPDATE fb_ppi SET status='deleted', display_name=NULL, fb_username=NULL WHERE player_id=?", [playerId]);
          retainedForShared = true;
        } else {
          await conn.execute('DELETE FROM fb_pcd_custom_entries WHERE pcd_id=? OR player_id=?', [pcdId, playerId]);
          await conn.execute('DELETE FROM fb_pcd_chest WHERE pcd_id=? OR player_id=?', [pcdId, playerId]);
          await conn.execute('DELETE FROM fb_pcd_members WHERE pcd_id=?', [pcdId]);
          await conn.execute('DELETE FROM fb_pcds WHERE pcd_id=?', [pcdId]);
        }
      } else {
        await conn.execute('DELETE FROM fb_pcd_custom_entries WHERE player_id=?', [playerId]);
        await conn.execute('DELETE FROM fb_pcd_chest WHERE player_id=?', [playerId]);
      }
      if (!retainedForShared) await conn.execute('DELETE FROM fb_ppi WHERE player_id=?', [playerId]);
      await conn.execute("UPDATE fb_deletion_requests SET status='completed', completed_at_ms=? WHERE player_id=?", [now, playerId]);
      await conn.commit();
      await auditEvent('deletion_completed', retainedForShared ? 'pcd_48h_grace' : 'deleted', { playerId });
    } catch (error) {
      await conn.rollback();
      console.error(`[PEN/Privacy] Deletion sweeper failed for ${playerId}: ${error.message}`);
    } finally { conn.release(); }
  }

  const [unowned] = await pool.execute("SELECT pcd_id, player_id FROM fb_pcds WHERE status='unowned_pending_delete' AND unowned_delete_at_ms<=?", [now]);
  for (const row of unowned) {
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      await kickAllMembersFromPcd(row.pcd_id, conn);
      await conn.execute('DELETE FROM fb_entity_transfers WHERE pcd_id=?', [row.pcd_id]);
      await conn.execute('DELETE FROM fb_pcd_ownership WHERE pcd_id=?', [row.pcd_id]);
      await conn.execute('DELETE FROM fb_pcd_mgmt_requests WHERE pcd_id=?', [row.pcd_id]);
      await conn.execute('DELETE FROM fb_pcd_custom_entries WHERE pcd_id=?', [row.pcd_id]);
      await conn.execute('DELETE FROM fb_pcd_chest WHERE pcd_id=?', [row.pcd_id]);
      await conn.execute('DELETE FROM fb_pcd_members WHERE pcd_id=?', [row.pcd_id]);
      await conn.execute('DELETE FROM fb_pcds WHERE pcd_id=?', [row.pcd_id]);
      await conn.execute("DELETE FROM fb_ppi WHERE player_id=? AND status='deleted'", [row.player_id]);
      await conn.commit();
      await auditEvent('unowned_pcd_deleted', 'deleted', { pcdId: row.pcd_id });
    } catch (error) {
      await conn.rollback();
      console.error(`[PEN/Privacy] Unowned PCD cleanup failed for ${row.pcd_id}: ${error.message}`);
    } finally { conn.release(); }
  }
}

async function resolvePlayerKey(key) {
  if (!validUuid(key)) return null;
  const [rows] = await pool.execute('SELECT player_id FROM fb_ppi WHERE player_id=? LIMIT 1', [key]);
  return rows[0]?.player_id || null;
}

async function getPresence(playerId) {
  const [rows] = await pool.execute('SELECT player_id AS playerId, current_server_id AS currentServerId, last_server_id AS lastServerId, last_position_json AS lastPositionJson, state, last_joined_at AS lastJoinedAt, last_seen_at AS lastSeenAt, last_left_at AS lastLeftAt FROM fb_presence WHERE player_id=? LIMIT 1', [playerId]);
  if (!rows.length) return { playerId, currentServerId: null, lastServerId: null, lastPosition: null, state: 'inactive', stale: false, lastJoinedAt: null, lastSeenAt: null, lastLeftAt: null };
  const row = rows[0];
  let lastPosition = null;
  if (row.lastPositionJson) {
    try { lastPosition = typeof row.lastPositionJson === 'string' ? JSON.parse(row.lastPositionJson) : row.lastPositionJson; } catch { lastPosition = null; }
  }
  const lastSeenMs = row.lastSeenAt ? new Date(row.lastSeenAt).getTime() : 0;
  return {
    playerId: row.playerId, currentServerId: row.currentServerId, lastServerId: row.lastServerId,
    lastPosition, state: row.state, lastJoinedAt: row.lastJoinedAt, lastSeenAt: row.lastSeenAt, lastLeftAt: row.lastLeftAt,
    stale: row.state === 'active' && lastSeenMs > 0 && Date.now() - lastSeenMs > SERVER_OFFLINE_TIMEOUT_MS
  };
}

function normalizeLastPosition(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const x = Number(raw.x);
  const y = Number(raw.y);
  const z = Number(raw.z);
  const dim = typeof raw.dimensionId === 'string' && /^[a-z0-9_:-]{1,64}$/i.test(raw.dimensionId) ? raw.dimensionId : 'minecraft:overworld';
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  if (Math.abs(x) > 30000000 || Math.abs(z) > 30000000 || y < -1024 || y > 4096) return null;
  return { x: Number(x.toFixed(3)), y: Number(y.toFixed(3)), z: Number(z.toFixed(3)), dimensionId: dim };
}

async function getChest(playerId) {
  const effective = await resolveEffectivePcd(playerId);
  const [rows] = await pool.execute('SELECT * FROM fb_pcd_chest WHERE pcd_id=? ORDER BY created_at,entry_id', [effective.pcdId]);
  const now = Date.now();
  const entries = rows.map(r => ({
    entryId: r.entry_id, pcdId: r.pcd_id, kind: r.item_kind,
    record: typeof r.item_record === 'string' ? JSON.parse(r.item_record) : r.item_record,
    sourceServer: r.source_server, syncOrigin: r.sync_origin || 'manual',
    frozen: !!r.frozen, createdAt: r.created_at,
    ...(r.claim_token ? { claim: { token: r.claim_token, claimant: r.claim_owner, expiresAt: Number(r.claim_expires_ms) } } : {})
  }));
  const presence = await getPresence(playerId);
  return { pcdId: effective.pcdId, ownPcdId: effective.ownPcdId, isSharedMember: effective.isSharedMember, playerId, entries, revision: effective.revision, availableCount: entries.filter(e => !e.frozen && (!e.claim || e.claim.expiresAt <= now)).length, presence };
}

async function recalculatePortalPair(serverA, serverB, conn = pool) {
  return recalculatePortalPairWithConn(conn, serverA, serverB);
}

async function deactivatePortalsForServer(serverId, conn = pool) {
  const result = await deactivatePortalsForServerWithConn(conn, serverId, () => { portalVersion++; });
  // FB122526-1226: Separate PEN update to quarantine owned / expire unowned pending transfers targeting a deregistered server.
  try {
    const policy = await getEntityTransferPolicy();
    const now = Date.now();
    const qExp = now + policy.quarantineTtlMs;
    const [pendingOwned] = await pool.execute(
      "SELECT transfer_id, ownership_id FROM fb_entity_transfers WHERE target_server_id=? AND status='pending' AND owner_player_id IS NOT NULL",
      [serverId]
    );
    if (pendingOwned.length) {
      await pool.execute(
        "UPDATE fb_entity_transfers SET status='quarantined', quarantine_reason='target_server_deregistered', expires_at_ms=?, updated_at=CURRENT_TIMESTAMP(3) WHERE target_server_id=? AND status='pending' AND owner_player_id IS NOT NULL",
        [qExp, serverId]
      );
      for (const r of pendingOwned) {
        if (r.ownership_id) {
          await pool.execute(
            "UPDATE fb_pcd_ownership SET status='quarantined', active_transfer_id=?, updated_at=CURRENT_TIMESTAMP(3) WHERE ownership_id=?",
            [r.transfer_id, r.ownership_id]
          );
        }
      }
    }
    await pool.execute(
      "UPDATE fb_entity_transfers SET status='expired', updated_at=CURRENT_TIMESTAMP(3) WHERE target_server_id=? AND status='pending' AND owner_player_id IS NULL",
      [serverId]
    );
  } catch (e) {
    console.error(`[Portals] Entity deregistration quarantine hook failed for ${serverId}: ${e.message}`);
  }
  return result;
}

async function getSetting(key, fallback, conn = pool) {
  try {
    const [rows] = await conn.execute('SELECT value_json FROM fb_settings WHERE setting_key=? LIMIT 1', [key]);
    if (!rows.length) return fallback;
    const raw = rows[0].value_json;
    return typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch { return fallback; }
}
async function setSetting(key, value, conn = pool) {
  await conn.execute(
    'INSERT INTO fb_settings(setting_key, value_json) VALUES (?, ?) ON DUPLICATE KEY UPDATE value_json=VALUES(value_json)',
    [key, JSON.stringify(value)]
  );
  return value;
}
async function getAllowlistEnabled(conn = pool) { return !!(await getSetting('allowlist_enabled', !!CONFIG.allowList, conn)); }
async function getServerAllowlist(conn = pool) {
  const arr = await getSetting('server_allowlist', [], conn);
  return Array.isArray(arr) ? arr.filter(x => typeof x === 'string') : [];
}
async function getServerBlocklist(conn = pool) {
  const arr = await getSetting('server_blocklist', [], conn);
  return Array.isArray(arr) ? arr.filter(x => typeof x === 'string') : [];
}
async function getCrossMessagingEnabled(conn = pool) {
  return (await getSetting('cross_messaging_enabled', true, conn)) !== false;
}
async function getHomeRespawnEnabled(conn = pool) {
  return (await getSetting('home_respawn_enabled', true, conn)) !== false;
}
async function getHomeJoinOnly(conn = pool) {
  return (await getSetting('home_join_only', true, conn)) !== false;
}
async function getLastSessionJoin(conn = pool) {
  return (await getSetting('last_session_join', false, conn)) === true;
}
async function getForceNewcomersHome(conn = pool) {
  return (await getSetting('force_newcomers_home', true, conn)) !== false;
}
async function setHomeJoinOnlySetting(enabled) {
  const v = !!enabled;
  await setSetting('home_join_only', v);
  if (v) await setSetting('last_session_join', false);
  return v;
}
async function setLastSessionJoinSetting(enabled) {
  const v = !!enabled;
  await setSetting('last_session_join', v);
  if (v) await setSetting('home_join_only', false);
  return v;
}
async function getDifficulty(conn = pool) {
  const v = String(await getSetting('difficulty', 'normal', conn) || 'normal').toLowerCase();
  return VALID_DIFFICULTIES.has(v) ? v : 'normal';
}
const VALID_WEATHERS = new Set(['clear', 'rain', 'thunder']);
const ALLOWED_GAMERULES = new Set([
  'keepinventory', 'pvp', 'dodaylightcycle', 'doweathercycle', 'domobspawning',
  'mobgriefing', 'falldamage', 'firedamage', 'drowningdamage', 'naturalregeneration',
  'showcoordinates', 'dofiretick', 'dotiledrops', 'drowningdamage'
]);
async function getWorldSyncConfig(conn = pool) {
  const legacyEnabled = (await getSetting('world_sync_enabled', false, conn)) === true;
  const gamerulesEnabled = (await getSetting('world_gamerules_sync_enabled', legacyEnabled, conn)) === true;
  const weatherEnabled = (await getSetting('world_weather_sync_enabled', legacyEnabled, conn)) === true;
  const timeEnabled = (await getSetting('world_time_sync_enabled', legacyEnabled, conn)) === true;
  const rawRules = await getSetting('world_gamerules', {}, conn);
  const gamerules = {};
  if (rawRules && typeof rawRules === 'object' && !Array.isArray(rawRules)) {
    for (const [k, v] of Object.entries(rawRules)) {
      const lk = String(k).toLowerCase();
      if (ALLOWED_GAMERULES.has(lk) && typeof v === 'boolean') gamerules[lk] = v;
    }
  }
  const weatherRaw = String(await getSetting('world_weather', 'clear', conn) || 'clear').toLowerCase();
  const weather = VALID_WEATHERS.has(weatherRaw) ? weatherRaw : 'clear';
  const rawTime = Number(await getSetting('world_time_of_day', 1000, conn));
  const timeOfDay = Number.isFinite(rawTime) ? Math.max(0, Math.min(24000, Math.floor(rawTime))) : 1000;
  return {
    enabled: gamerulesEnabled || weatherEnabled || timeEnabled,
    gamerulesEnabled,
    weatherEnabled,
    timeEnabled,
    gamerules,
    weather,
    timeOfDay
  };
}
async function setWorldSyncConfig(patch, conn = pool) {
  const current = await getWorldSyncConfig(conn);
  if (typeof patch.enabled === 'boolean') await setSetting('world_sync_enabled', patch.enabled, conn);
  if (typeof patch.gamerulesEnabled === 'boolean') await setSetting('world_gamerules_sync_enabled', patch.gamerulesEnabled, conn);
  if (typeof patch.weatherEnabled === 'boolean') await setSetting('world_weather_sync_enabled', patch.weatherEnabled, conn);
  if (typeof patch.timeEnabled === 'boolean') await setSetting('world_time_sync_enabled', patch.timeEnabled, conn);
  if (patch.gamerules && typeof patch.gamerules === 'object' && !Array.isArray(patch.gamerules)) {
    const merged = { ...current.gamerules };
    for (const [k, v] of Object.entries(patch.gamerules)) {
      const lk = String(k).toLowerCase();
      if (!ALLOWED_GAMERULES.has(lk)) continue;
      if (v === null || v === undefined || v === '') delete merged[lk];
      else if (typeof v === 'boolean') merged[lk] = v;
    }
    await setSetting('world_gamerules', merged, conn);
  }
  if (typeof patch.weather === 'string' && VALID_WEATHERS.has(patch.weather.toLowerCase())) {
    await setSetting('world_weather', patch.weather.toLowerCase(), conn);
  }
  if (patch.timeOfDay !== undefined && patch.timeOfDay !== null && patch.timeOfDay !== '') {
    const t = Number(patch.timeOfDay);
    if (Number.isFinite(t)) await setSetting('world_time_of_day', Math.max(0, Math.min(24000, Math.floor(t))), conn);
  }
  const updated = await getWorldSyncConfig(conn);
  await setSetting('world_sync_enabled', updated.enabled, conn);
  return updated;
}
async function getPlayerFreezeStatus(playerId, conn = pool) {
  if (!playerId) return { ppiFrozen: false, pcdFrozen: false, frozen: false };
  const [ppiRows] = await conn.execute('SELECT frozen FROM fb_ppi WHERE player_id=? LIMIT 1', [playerId]);
  const ppiFrozen = !!ppiRows[0]?.frozen;
  const effective = await resolveEffectivePcd(playerId, conn);
  const [pcdRows] = await conn.execute('SELECT frozen FROM fb_pcds WHERE pcd_id=? LIMIT 1', [effective.pcdId]);
  const pcdFrozen = !!pcdRows[0]?.frozen;
  const gFreezes = await adminOps.getFreezeMap(conn);
  return {
    ppiFrozen: ppiFrozen || !!gFreezes.PPI,
    pcdFrozen: pcdFrozen || !!gFreezes.PCD,
    frozen: ppiFrozen || pcdFrozen || !!gFreezes.PPI || !!gFreezes.PCD
  };
}
async function getFrozenPlayerIds(conn = pool) {
  const gFreezes = await adminOps.getFreezeMap(conn);
  if (gFreezes.PPI || gFreezes.PCD) {
    const [all] = await conn.query("SELECT player_id FROM fb_ppi WHERE status<>'deleted'");
    return all.map(r => r.player_id);
  }
  const set = new Set();
  const [ppiF] = await conn.query('SELECT player_id FROM fb_ppi WHERE frozen=1');
  for (const r of ppiF) set.add(r.player_id);
  const [pcdOwners] = await conn.query('SELECT player_id FROM fb_pcds WHERE frozen=1 AND player_id IS NOT NULL');
  for (const r of pcdOwners) set.add(r.player_id);
  const [pcdMems] = await conn.query("SELECT m.player_id FROM fb_pcd_members m JOIN fb_pcds p ON p.pcd_id=m.pcd_id WHERE p.frozen=1 AND m.status='active'");
  for (const r of pcdMems) set.add(r.player_id);
  return [...set];
}
async function getPlayerBlockForServer(playerId, serverId, conn = pool) {
  if (!playerId) return null;
  const [rows] = await conn.execute(
    "SELECT server_id AS serverId, reason FROM fb_ppi_blocks WHERE player_id=? AND server_id IN (?, '*') ORDER BY (server_id='*') DESC LIMIT 1",
    [playerId, serverId || '']
  );
  return rows[0] || null;
}
async function getBlockedPlayersForServer(serverId, conn = pool) {
  const [rows] = await conn.execute(
    "SELECT player_id AS playerId, server_id AS scope, reason FROM fb_ppi_blocks WHERE server_id IN (?, '*')",
    [serverId || '']
  );
  return rows;
}
async function getPortalsEnabled(conn = pool) {
  return (await getSetting('portals_enabled', true, conn)) !== false;
}
async function getPortalFlowBlocked(conn = pool) {
  const arr = await getSetting('portal_flow_blocked', [], conn);
  return Array.isArray(arr) ? arr.filter(x => typeof x === 'string') : [];
}
async function getHomeServer(conn = pool) {
  const [rows] = await conn.query("SELECT server_id AS serverId, display_name AS serverName, status, transfer_host AS transferHost, transfer_port AS transferPort FROM fb_sten_servers WHERE is_home_server=1 LIMIT 1");
  return rows[0] || null;
}
async function setHomeServer(serverId, conn = pool) {
  if (!serverId) {
    await conn.query('UPDATE fb_sten_servers SET is_home_server=0');
    return null;
  }
  await conn.query('UPDATE fb_sten_servers SET is_home_server=0');
  await conn.execute('UPDATE fb_sten_servers SET is_home_server=1 WHERE server_id=?', [serverId]);
  return await getHomeServer(conn);
}
async function getPanicMode(conn = pool) { return (await getSetting('panic_mode', false, conn)) === true; }
async function getLockdownMode(conn = pool) { return (await getSetting('lockdown_mode', false, conn)) === true; }

async function revokeServerAccess(serverId, nextStatus = 'offline', conn = pool) {
  await conn.execute('UPDATE fb_sten_servers SET auth_token_hash=NULL, approval_token_hash=NULL, status=? WHERE server_id=?', [nextStatus, serverId]);
  await conn.execute('DELETE FROM fb_onboarding WHERE server_id=?', [serverId]);
  await deactivatePortalsForServer(serverId, conn);
}

async function setLockdownMode(enabled, actor = 'admin') {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await setSetting('lockdown_mode', !!enabled, conn);
    if (enabled) {
      for (const sc of ['PDS', 'PCD', 'PPI', 'SPI']) {
        await conn.execute('INSERT INTO fb_freeze_state(scope, frozen) VALUES (?,1) ON DUPLICATE KEY UPDATE frozen=1', [sc]);
      }
      await setSetting('force_auto_if_sync', true, conn);
      await setSetting('shared_pcd_enabled', false, conn);
      await conn.execute('DELETE FROM fb_onboarding');
    } else {
      for (const sc of ['PDS', 'PCD', 'PPI', 'SPI']) {
        await conn.execute('INSERT INTO fb_freeze_state(scope, frozen) VALUES (?,0) ON DUPLICATE KEY UPDATE frozen=0', [sc]);
      }
    }
    await conn.commit();
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
  await auditEvent(enabled ? 'lockdown_activated' : 'lockdown_lifted', actor);
  return !!enabled;
}

async function checkServerRegistrationPolicy(serverId) {
  const blocklist = await getServerBlocklist();
  if (blocklist.includes(serverId)) return { allowed: false, error: 'server_blocked', message: 'This server ID is blocklisted by FutureBridge.' };
  const allowEnabled = await getAllowlistEnabled();
  if (allowEnabled) {
    const allowlist = await getServerAllowlist();
    if (!allowlist.includes(serverId) && !(CONFIG.allowList && isServerAllowed(serverId))) {
      return { allowed: false, error: 'server_not_allowlisted', message: 'This server ID is not in the FutureBridge allowlist.' };
    }
  }
  return { allowed: true };
}

async function authorizeSpiServer(req, serverId) {
  const token = bearerToken(req);
  if (!token) return false;
  const blocklist = await getServerBlocklist();
  if (blocklist.includes(serverId)) return false;
  const [rows] = await pool.execute('SELECT auth_token_hash,status FROM fb_sten_servers WHERE server_id=? LIMIT 1', [serverId]);
  if (!rows.length || !rows[0].auth_token_hash || rows[0].status === 'suspended' || rows[0].status === 'pending_approval') return false;
  return safeTokenEqual(sha256(token), String(rows[0].auth_token_hash));
}
async function authorizeAnySpiServer(req) {
  if (authorized(req, STEN_ADMIN_TOKEN)) return { type: 'admin' };
  const token = bearerToken(req);
  if (!token) return null;
  const providedHash = sha256(token);
  const [rows] = await pool.execute(
    "SELECT server_id, auth_token_hash, status FROM fb_sten_servers WHERE auth_token_hash=? AND status NOT IN ('suspended','pending_approval') LIMIT 1",
    [providedHash]
  );
  if (!rows.length || !safeTokenEqual(providedHash, String(rows[0].auth_token_hash))) return null;
  const blocklist = await getServerBlocklist();
  if (blocklist.includes(rows[0].server_id)) return null;
  return { type: 'server', serverId: rows[0].server_id };
}
async function requireBoundSpiServer(req, res, declaredServerId = null) {
  const caller = await authorizeAnySpiServer(req);
  if (!caller || caller.type !== 'server') {
    sendJson(res, 401, { error: 'spi_server_auth_failed' });
    return null;
  }
  if (declaredServerId !== null && declaredServerId !== undefined && declaredServerId !== '') {
    if (String(declaredServerId).trim() !== caller.serverId) {
      sendJson(res, 403, { error: 'server_id_mismatch', message: 'Authenticated SPI token does not match declared serverId.' });
      return null;
    }
  }
  return caller.serverId;
}
const DEFAULT_EXPERIMENTAL_FEATURES = Object.freeze({
  entityPortalSync: false,
  customPcdEntries: false
});
const EXPERIMENTAL_FEATURE_KEYS = new Set(Object.keys(DEFAULT_EXPERIMENTAL_FEATURES));
function normalizeExperimentalFeatures(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    entityPortalSync: src.entityPortalSync === true,
    customPcdEntries: src.customPcdEntries === true
  };
}
function validateExperimentalFeaturesPatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return { ok: false, error: 'invalid_features_payload', message: 'features must be a plain object.' };
  }
  const keys = Object.keys(patch);
  if (keys.length === 0) {
    return { ok: false, error: 'empty_features_patch', message: 'At least one experimental feature flag is required.' };
  }
  for (const k of keys) {
    if (!EXPERIMENTAL_FEATURE_KEYS.has(k)) {
      return { ok: false, error: 'unknown_experimental_feature', feature: k, message: `Unknown experimental feature flag: ${k}` };
    }
    if (typeof patch[k] !== 'boolean') {
      return { ok: false, error: 'invalid_experimental_feature_value', feature: k, message: `Experimental feature "${k}" must be a boolean.` };
    }
  }
  return { ok: true };
}
async function getExperimentalFeatures(conn = pool) {
  const raw = await getSetting('experimental_features', DEFAULT_EXPERIMENTAL_FEATURES, conn);
  return normalizeExperimentalFeatures(raw);
}
async function setExperimentalFeatures(patch, conn = pool) {
  const check = validateExperimentalFeaturesPatch(patch);
  if (!check.ok) return check;
  const current = await getExperimentalFeatures(conn);
  const updated = normalizeExperimentalFeatures({ ...current, ...patch });
  await setSetting('experimental_features', updated, conn);
  return { ok: true, features: updated };
}
async function checkEntityExperimentalFlag(res) {
  const features = await getExperimentalFeatures();
  if (features.entityPortalSync !== true) {
    sendJson(res, 403, {
      error: 'experimental_feature_disabled',
      feature: 'entityPortalSync',
      message: 'Entity Portal Sync is disabled under Experimental Features.'
    });
    return false;
  }
  return true;
}
async function getCustomPcdPolicy(conn = pool) {
  const raw = await getSetting('custom_pcd_policy', DEFAULT_CUSTOM_PCD_POLICY, conn);
  return normalizeCustomPcdPolicy(raw);
}
async function setCustomPcdPolicy(patch, conn = pool) {
  const current = await getCustomPcdPolicy(conn);
  const check = validateCustomPcdPolicyPatch(patch, current);
  if (!check.ok) return check;
  await setSetting('custom_pcd_policy', check.policy, conn);
  return { ok: true, policy: check.policy, clamped: check.clamped };
}
function formatExperimentalAuditOutcome(features) {
  const eps = features && features.entityPortalSync === true ? '1' : '0';
  const cpcd = features && features.customPcdEntries === true ? '1' : '0';
  return `eps=${eps},cpcd=${cpcd}`.slice(0, 32);
}
async function getEntityTransferPolicy(conn = pool) {
  const raw = await getSetting('entity_transfer_policy', DEFAULT_ENTITY_TRANSFER_POLICY, conn);
  return normalizeEntityTransferPolicy(raw, { strict: false });
}
async function setEntityTransferPolicy(patch, { strict = true, conn = pool } = {}) {
  const current = await getEntityTransferPolicy(conn);
  const merged = { ...current, ...(patch && typeof patch === 'object' ? patch : {}) };
  if (patch && patch.pairOverrides && typeof patch.pairOverrides === 'object' && !Array.isArray(patch.pairOverrides)) {
    merged.pairOverrides = { ...(current.pairOverrides || {}), ...patch.pairOverrides };
    for (const [k, v] of Object.entries(merged.pairOverrides)) {
      if (v === null || v === undefined || v === 'inherit') delete merged.pairOverrides[k];
    }
  }
  const res = normalizeEntityTransferPolicy(merged, { strict });
  if (strict) {
    if (!res.ok) return res;
    await setSetting('entity_transfer_policy', res.policy, conn);
    portalVersion++;
    return { ok: true, policy: res.policy };
  }
  await setSetting('entity_transfer_policy', res, conn);
  portalVersion++;
  return { ok: true, policy: res };
}
async function checkEntityGlobalCircuitBreakers(res) {
  if (await getLockdownMode()) {
    sendJson(res, 423, { error: 'lockdown_active', message: 'FutureBridge is currently in Lockdown Mode for security.' });
    return false;
  }
  if (await getPanicMode()) {
    sendJson(res, 503, { error: 'panic_mode_active', message: 'FutureBridge is currently in Panic Mode.' });
    return false;
  }
  const freezes = await adminOps.getFreezeMap();
  if (freezes.SPI || freezes.PCD || freezes.PPI) {
    sendJson(res, 423, { error: 'scope_frozen', message: 'Entity transfers are paused while SPI/PCD/PPI scope is frozen.' });
    return false;
  }
  return true;
}
async function consumeEntityRateLimit(scopeKey, count, maxCount, windowMs = ENTITY_RATE_WINDOW_MS) {
  const now = Date.now();
  const [rows] = await pool.execute('SELECT failed_count, window_started_ms FROM fb_rate_limits WHERE scope_key=? LIMIT 1', [scopeKey]);
  if (!rows.length || now - Number(rows[0].window_started_ms) >= windowMs) {
    if (count > maxCount) {
      return { allowed: false, retryAfterSeconds: Math.ceil(windowMs / 1000) };
    }
    await pool.execute(
      'INSERT INTO fb_rate_limits(scope_key, failed_count, locked_until_ms, window_started_ms) VALUES (?,?,0,?) ON DUPLICATE KEY UPDATE failed_count=VALUES(failed_count), locked_until_ms=0, window_started_ms=VALUES(window_started_ms)',
      [scopeKey, count, now]
    );
    return { allowed: true, retryAfterSeconds: 0 };
  }
  const current = Number(rows[0].failed_count) || 0;
  if (current + count > maxCount) {
    const retryAfterSeconds = Math.max(1, Math.ceil((Number(rows[0].window_started_ms) + windowMs - now) / 1000));
    return { allowed: false, retryAfterSeconds };
  }
  await pool.execute('UPDATE fb_rate_limits SET failed_count=? WHERE scope_key=?', [current + count, scopeKey]);
  return { allowed: true, retryAfterSeconds: 0 };
}
async function reclaimExpiredEntityLeases({ targetServerId = null, sourceServerId = null, policy = null, conn = pool } = {}) {
  const p = policy || await getEntityTransferPolicy();
  const now = Date.now();
  const scopeSql = targetServerId ? ' AND target_server_id=?' : (sourceServerId ? ' AND source_server_id=?' : '');
  const scopeParams = targetServerId ? [targetServerId] : (sourceServerId ? [sourceServerId] : []);

  // 1. Reclaim expired 'claimed' leases under retry limit back to 'pending'
  await conn.execute(
    `UPDATE fb_entity_transfers
     SET status='pending', claim_token=NULL, claim_expires_ms=NULL, claimed_by_server_id=NULL, updated_at=CURRENT_TIMESTAMP(3)
     WHERE status='claimed' AND claim_expires_ms IS NOT NULL AND claim_expires_ms<=? AND retry_count<?${scopeSql}`,
    [now, p.maxClaimRetries, ...scopeParams]
  );

  // 2. Exhausted 'claimed' leases -> owned to quarantined, unowned to expired
  const [exhaustedOwned] = await conn.execute(
    `SELECT transfer_id, ownership_id FROM fb_entity_transfers
     WHERE status='claimed' AND claim_expires_ms IS NOT NULL AND claim_expires_ms<=? AND retry_count>=? AND owner_player_id IS NOT NULL${scopeSql}`,
    [now, p.maxClaimRetries, ...scopeParams]
  );
  if (exhaustedOwned.length) {
    const qExp = now + p.quarantineTtlMs;
    await conn.execute(
      `UPDATE fb_entity_transfers
       SET status='quarantined', quarantine_reason='max_claim_retries_exceeded', claim_token=NULL, claim_expires_ms=NULL, claimed_by_server_id=NULL, expires_at_ms=?, updated_at=CURRENT_TIMESTAMP(3)
       WHERE status='claimed' AND claim_expires_ms IS NOT NULL AND claim_expires_ms<=? AND retry_count>=? AND owner_player_id IS NOT NULL${scopeSql}`,
      [qExp, now, p.maxClaimRetries, ...scopeParams]
    );
    for (const r of exhaustedOwned) {
      if (r.ownership_id) {
        await conn.execute(
          "UPDATE fb_pcd_ownership SET status='quarantined', active_transfer_id=?, updated_at=CURRENT_TIMESTAMP(3) WHERE ownership_id=?",
          [r.transfer_id, r.ownership_id]
        );
      }
    }
  }
  await conn.execute(
    `UPDATE fb_entity_transfers
     SET status='expired', claim_token=NULL, claim_expires_ms=NULL, claimed_by_server_id=NULL, updated_at=CURRENT_TIMESTAMP(3)
     WHERE status='claimed' AND claim_expires_ms IS NOT NULL AND claim_expires_ms<=? AND retry_count>=? AND owner_player_id IS NULL${scopeSql}`,
    [now, p.maxClaimRetries, ...scopeParams]
  );

  // 3. Expired 'rollback_claimed' leases -> back to 'quarantined'
  await conn.execute(
    `UPDATE fb_entity_transfers
     SET status='quarantined', claim_token=NULL, claim_expires_ms=NULL, claimed_by_server_id=NULL, updated_at=CURRENT_TIMESTAMP(3)
     WHERE status='rollback_claimed' AND claim_expires_ms IS NOT NULL AND claim_expires_ms<=?${scopeSql}`,
    [now, ...scopeParams]
  );

  // 4. Expired 'pending' rows -> owned to quarantined, unowned to expired
  const [expiredPendingOwned] = await conn.execute(
    `SELECT transfer_id, ownership_id FROM fb_entity_transfers
     WHERE status='pending' AND expires_at_ms<=? AND owner_player_id IS NOT NULL${scopeSql}`,
    [now, ...scopeParams]
  );
  if (expiredPendingOwned.length) {
    const qExp = now + p.quarantineTtlMs;
    await conn.execute(
      `UPDATE fb_entity_transfers
       SET status='quarantined', quarantine_reason='pending_ttl_expired', expires_at_ms=?, updated_at=CURRENT_TIMESTAMP(3)
       WHERE status='pending' AND expires_at_ms<=? AND owner_player_id IS NOT NULL${scopeSql}`,
      [qExp, now, ...scopeParams]
    );
    for (const r of expiredPendingOwned) {
      if (r.ownership_id) {
        await conn.execute(
          "UPDATE fb_pcd_ownership SET status='quarantined', active_transfer_id=?, updated_at=CURRENT_TIMESTAMP(3) WHERE ownership_id=?",
          [r.transfer_id, r.ownership_id]
        );
      }
    }
  }
  await conn.execute(
    `UPDATE fb_entity_transfers
     SET status='expired', updated_at=CURRENT_TIMESTAMP(3)
     WHERE status='pending' AND expires_at_ms<=? AND owner_player_id IS NULL${scopeSql}`,
    [now, ...scopeParams]
  );
}
async function loadSessionWithSpi(req, sessionId, serverId) {
  if (!validUuid(sessionId) || !validId(serverId, 80)) return { error: [400, { error: 'Expected sessionId and serverId' }] };
  if (!(await authorizeSpiServer(req, serverId))) return { error: [401, { error: 'spi_server_auth_failed' }] };
  const [rows] = await pool.execute(
    'SELECT session_id, username_hash, xuid_hash, server_id, player_id FROM fb_onboarding WHERE session_id=? AND server_id=? AND expires_at_ms>? LIMIT 1',
    [sessionId, serverId, Date.now()]
  );
  if (!rows.length) return { error: [404, { error: 'onboarding_session_not_found' }] };
  return { session: rows[0] };
}

async function getForceAutoIfSync(conn = pool) {
  try {
    const [rows] = await conn.execute("SELECT value_json FROM fb_settings WHERE setting_key='force_auto_if_sync' LIMIT 1");
    if (!rows.length) return true;
    const raw = rows[0].value_json;
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return parsed !== false;
  } catch { return true; }
}

async function setForceAutoIfSync(enabled) {
  await pool.execute(
    "INSERT INTO fb_settings(setting_key, value_json) VALUES ('force_auto_if_sync', ?) ON DUPLICATE KEY UPDATE value_json=VALUES(value_json)",
    [JSON.stringify(!!enabled)]
  );
  return !!enabled;
}

async function getSharedPcdEnabled(conn = pool) {
  try {
    const [rows] = await conn.execute("SELECT value_json FROM fb_settings WHERE setting_key='shared_pcd_enabled' LIMIT 1");
    if (!rows.length) return true;
    const raw = rows[0].value_json;
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return parsed !== false;
  } catch { return true; }
}

async function setSharedPcdEnabled(enabled) {
  const conn = await pool.getConnection();
  let kickedCount = 0;
  let resetPcdCount = 0;
  try {
    await conn.beginTransaction();
    await conn.execute(
      "INSERT INTO fb_settings(setting_key, value_json) VALUES ('shared_pcd_enabled', ?) ON DUPLICATE KEY UPDATE value_json=VALUES(value_json)",
      [JSON.stringify(!!enabled)]
    );
    if (!enabled) {
      const [activeMembers] = await conn.execute("SELECT DISTINCT pcd_id FROM fb_pcd_members WHERE status='active'");
      for (const row of activeMembers) {
        kickedCount += await kickAllMembersFromPcd(row.pcd_id, conn);
      }
      const [resPcd] = await conn.execute("UPDATE fb_pcds SET sharing_enabled=0 WHERE sharing_enabled=1");
      resetPcdCount = Number(resPcd.affectedRows || 0);
      await conn.execute("UPDATE fb_pcds SET status='active' WHERE status='dormant'");
    }
    await conn.commit();
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
  return { sharedPcdEnabled: !!enabled, kickedCount, resetPcdCount };
}

async function triggerServerWakeWebhook(serverId, action = 'start') {
  if (!SERVER_WAKE_WEBHOOK_URL) return false;
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (SERVER_WAKE_WEBHOOK_TOKEN) headers.Authorization = `Bearer ${SERVER_WAKE_WEBHOOK_TOKEN}`;
    await fetch(SERVER_WAKE_WEBHOOK_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify({ serverId, action, requestedAtMs: Date.now() }),
      signal: AbortSignal.timeout(4000)
    });
    return true;
  } catch { return false; }
}

async function wakeServerById(serverId, requestedBy = 'portal') {
  const [rows] = await pool.execute('SELECT server_id, display_name, status FROM fb_sten_servers WHERE server_id=? LIMIT 1', [serverId]);
  if (!rows.length) return { error: [404, { error: 'server_not_found' }] };
  if (rows[0].status === 'suspended') return { error: [403, { error: 'server_suspended' }] };
  if (rows[0].status === 'online') return { status: 'online', serverId, serverName: rows[0].display_name, webhookTriggered: false };
  await pool.execute("UPDATE fb_sten_servers SET status='starting' WHERE server_id=? AND status IN ('offline','registered','stopping')", [serverId]);
  const webhookTriggered = await triggerServerWakeWebhook(serverId, 'start');
  await auditEvent('server_wake_requested', requestedBy, { serverId });
  return { status: 'starting', serverId, serverName: rows[0].display_name, webhookTriggered };
}

const proxyToWebDashboard = createWebDashboardProxy(WEB_DASHBOARD_URL);
const proxyToAdminer = createWebDashboardProxy(DB_ADMINER_ENABLED ? DB_ADMINER_URL : '', '/db');

async function verifyPcdOwnerCredentials(res, playerId, currentPin, confirmHostFbUsername, limitScope) {
  if (!validPin(currentPin) || typeof confirmHostFbUsername !== 'string' || !confirmHostFbUsername.trim()) {
    sendJson(res, 400, { error: 'confirmation_required', message: 'Current 4-digit PIN and PCD host FutureBridge username are required.' });
    return null;
  }
  const limit = await checkRateLimit(limitScope);
  if (!limit.allowed) {
    sendJson(res, 429, { error: 'rate_limited', retryAfterSeconds: limit.retryAfterSeconds });
    return null;
  }
  const pcd = await ensurePlayerPcd(playerId);
  const [rows] = await pool.execute(
    'SELECT p.pcd_id, p.player_id, p.pin_hash, pr.fb_username FROM fb_pcds p LEFT JOIN fb_ppi pr ON pr.player_id=p.player_id WHERE p.pcd_id=? LIMIT 1',
    [pcd.pcdId]
  );
  if (!rows.length || !verifyPin(currentPin, rows[0].pin_hash)) {
    await recordRateLimitFailure(limitScope);
    sendJson(res, 401, { error: 'invalid_pin', message: 'Current PIN is incorrect.' });
    return null;
  }
  if (!rows[0].fb_username) {
    sendJson(res, 400, { error: 'fb_username_required', message: 'Set your FutureBridge username in /pen -> My PPI first.' });
    return null;
  }
  if (confirmHostFbUsername.trim().toLowerCase() !== String(rows[0].fb_username).trim().toLowerCase()) {
    await recordRateLimitFailure(limitScope);
    sendJson(res, 403, { error: 'host_confirmation_failed', message: 'Host FutureBridge username did not match the PCD owner.' });
    return null;
  }
  await clearRateLimit(limitScope);
  return rows[0];
}

async function handler(req, res) {
  const url = new URL(req.url, 'http://localhost');

  if (WEB_DASHBOARD_URL && (
    url.pathname === '/login' || url.pathname === '/register' || url.pathname === '/setup' || url.pathname === '/logout' ||
    url.pathname === '/dashboard' || url.pathname.startsWith('/dashboard/') || url.pathname.startsWith('/assets/')
  )) {
    return proxyToWebDashboard(req, res);
  }

  // Optional password-protected Adminer web DB console at /db (OFF unless FB_DB_ADMINER_ENABLED=true)
  if (url.pathname === '/db' || url.pathname.startsWith('/db/')) {
    if (!DB_ADMINER_ENABLED || !DB_ADMINER_URL) {
      return sendJson(res, 404, {
        error: 'db_console_disabled',
        message: 'The web DB console (/db) is disabled. Enable the adminer profile or connect via DBeaver over an SSH tunnel to 127.0.0.1:3306.'
      });
    }
    return proxyToAdminer(req, res);
  }

  if (req.method === 'GET' && url.pathname === '/health') {
    await pool.ping();
    const panicMode = await getPanicMode();
    const lockdownMode = await getLockdownMode();
    const allowListEnabled = await getAllowlistEnabled();
    return sendJson(res, 200, {
      status: lockdownMode ? 'lockdown' : (panicMode ? 'panic' : 'ok'),
      service: 'futurebridge-api', version: API_VERSION, name: CONFIG.apiName,
      storage: 'mariadb', modules: ['PEN','PPI','PCD','STEN','SPI','PORTALS'],
      ...pool.getArchitectureInfo(),
      features: { allowList: allowListEnabled, customConsents: CONFIG.customConsents, panicMode, lockdownMode, dbAdminerEnabled: DB_ADMINER_ENABLED, usernameHashKeyConfigured: !!USERNAME_HASH_KEY, usernameHashKeyVersion: USERNAME_HASH_KEY_VERSION, xuidLookupEnabled: XUID_LOOKUP_ENABLED, mcApiKeyConfigured: !!MC_API_KEY, xuidHashKeyConfigured: !!XUID_HASH_KEY, xuidHashKeyVersion: XUID_HASH_KEY_VERSION }
    });
  }

  // Route /v1/api-admin/* to admin-ops module.
  if (await adminOps.handleAdminRoute(req, res, url)) return;

  // Onboarding
  if (req.method === 'POST' && url.pathname === '/v1/onboarding/observe') {
    try {
      const b = await readJson(req);
      if (hasXuidField(b)) return sendJson(res, 400, { error: 'xuid_not_supported' });
      if (typeof b.name !== 'string' || !b.name.trim() || b.name.trim().length > 80 || !validId(b.serverId, 80)) {
        return sendJson(res, 400, { error: 'Expected name and serverId; XUID is not accepted' });
      }
      if (!authorized(req, IDENTITY_BRIDGE_TOKEN) && !(await authorizeSpiServer(req, b.serverId))) {
        return sendJson(res, 401, { error: 'onboarding_observe_auth_failed' });
      }
      const usernameHash = hashUsername(b.name);
      const sessionId = randomUUID(), expiresAt = Date.now() + 15 * 60 * 1000;
      const xuidResult = await mcApiClient.resolveXuidHash(b.name, usernameHash);
      const resolved = await resolveOnboardingIdentity({
        pool,
        usernameHash,
        xuidResult,
        serverId: b.serverId,
        auditEvent
      });
      if (!resolved.ok) return sendJson(res, resolved.status, resolved.body);
      await pool.execute(
        'INSERT INTO fb_onboarding(session_id,username_hash,xuid_hash,display_name,player_id,server_id,expires_at_ms) VALUES (?,?,?,NULL,?,?,?)',
        [sessionId, usernameHash, resolved.xuidHash, resolved.playerId, b.serverId, expiresAt]
      );
      console.log(`[PEN/Onboarding] Observed identity for server=${b.serverId}; xuidResolved=${!!resolved.xuidHash}; session expires in 15 minutes.`);
      return sendJson(res, 201, { status: 'observed', sessionId, expiresAt });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' || e instanceof TypeError || e instanceof RangeError ? 400 : 500, { error: e.message }); }
  }
  if (req.method === 'GET' && url.pathname === '/v1/onboarding/session') {
    if (url.searchParams.has('xuid')) return sendJson(res, 400, { error: 'xuid_not_supported' });
    const name = url.searchParams.get('name'), serverId = url.searchParams.get('serverId');
    if (!name || name.trim().length > 80 || !validId(serverId, 80)) return sendJson(res, 400, { error: 'Expected name and stable serverId' });
    if (!(await authorizeSpiServer(req, serverId))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
    let usernameHash;
    try { usernameHash = hashUsername(name); }
    catch (e) { return sendJson(res, 400, { error: e.message }); }
    const [rows] = await pool.execute('SELECT session_id AS sessionId,server_id AS serverId,expires_at_ms AS expiresAt,player_id AS playerId FROM fb_onboarding WHERE username_hash=? AND server_id=? AND expires_at_ms>? ORDER BY observed_at DESC LIMIT 1', [usernameHash, serverId, Date.now()]);
    if (!rows.length) return sendJson(res, 404, { error: 'onboarding_session_not_found' });
    return sendJson(res, 200, { sessionId: rows[0].sessionId, serverId: rows[0].serverId, expiresAt: Number(rows[0].expiresAt), playerId: rows[0].playerId || null });
  }

  // PCD cooldown gate
  if (req.method === 'POST' && url.pathname === '/v1/pcd/command/start') {
    try {
      if (!(await authorizeAnySpiServer(req))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      const b = await readJson(req);
      if (hasXuidField(b)) return sendJson(res, 400, { error: 'xuid_not_supported' });
      if (!validUuid(b.playerId) || !['store', 'restore'].includes(b.command)) return sendJson(res, 400, { error: 'Expected FutureBridge playerId and command store|restore' });
      const playerId = await resolvePlayerKey(b.playerId);
      if (!playerId) return sendJson(res, 404, { error: 'PPI player identity not found' });
      if (!(await hasCurrentConsent(playerId))) return await consentRequiredResponse(res);
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        await conn.execute('INSERT IGNORE INTO fb_pcd_cooldowns(player_id,last_started_ms,active_until_ms,last_command) VALUES (?,0,0,NULL)', [playerId]);
        const [rows] = await conn.execute('SELECT last_started_ms,active_until_ms FROM fb_pcd_cooldowns WHERE player_id=? FOR UPDATE', [playerId]);
        const now = Date.now(), row = rows[0];
        if (Number(row.active_until_ms) > now) { await conn.rollback(); return sendJson(res, 409, { error: 'pcd_operation_in_progress' }); }
        const remaining = 10000 - (now - Number(row.last_started_ms));
        if (row.last_started_ms && remaining > 0) { await conn.rollback(); return sendJson(res, 429, { error: 'pcd_cooldown_active', retryAfterMs: remaining, retryAfterSeconds: Math.ceil(remaining / 1000) }); }
        await conn.execute('UPDATE fb_pcd_cooldowns SET last_started_ms=?,active_until_ms=?,last_command=? WHERE player_id=?', [now, now + 120000, b.command, playerId]);
        await conn.commit();
        return sendJson(res, 200, { status: 'started', command: b.command, cooldownMs: 10000, activeLeaseMs: 120000 });
      } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }
  if (req.method === 'POST' && url.pathname === '/v1/pcd/command/finish') {
    try {
      if (!(await authorizeAnySpiServer(req))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      const b = await readJson(req);
      if (hasXuidField(b)) return sendJson(res, 400, { error: 'xuid_not_supported' });
      if (!validUuid(b.playerId)) return sendJson(res, 400, { error: 'Expected FutureBridge playerId' });
      const playerId = await resolvePlayerKey(b.playerId);
      if (!playerId) return sendJson(res, 404, { error: 'PPI player identity not found' });
      await pool.execute('UPDATE fb_pcd_cooldowns SET active_until_ms=0 WHERE player_id=?', [playerId]);
      return sendJson(res, 200, { status: 'finished' });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }

  // Consent
  if (req.method === 'GET' && url.pathname === '/v1/consent/documents') {
    const [rows] = await pool.query('SELECT document_key AS documentKey,version,title,body,is_mandatory AS mandatory,created_at AS createdAt FROM fb_consent_docs WHERE is_active=1 AND (?=1 OR is_mandatory=1) ORDER BY is_mandatory DESC,document_key', [CONFIG.customConsents ? 1 : 0]);
    return sendJson(res, 200, { documents: rows.map(r => ({ ...r, mandatory: !!r.mandatory })) });
  }
  if (req.method === 'GET' && url.pathname === '/v1/consent/status') {
    if (url.searchParams.has('xuid')) return sendJson(res, 400, { error: 'xuid_not_supported' });
    const loaded = await loadSessionWithSpi(req, url.searchParams.get('sessionId'), url.searchParams.get('serverId'));
    if (loaded.error) return sendJson(res, loaded.error[0], loaded.error[1]);
    const playerId = loaded.session.player_id;
    const [documents] = await pool.query('SELECT document_key AS documentKey,version,title,is_mandatory AS mandatory FROM fb_consent_docs WHERE is_active=1 AND (?=1 OR is_mandatory=1) ORDER BY is_mandatory DESC,document_key', [CONFIG.customConsents ? 1 : 0]);
    const [accepted] = playerId ? await pool.execute("SELECT document_key AS documentKey,version,accepted_at AS acceptedAt,server_id AS serverId FROM fb_consents WHERE provider='futurebridge-player' AND subject=? ORDER BY accepted_at DESC", [playerId]) : [[]];
    const acceptedSet = new Set(accepted.map(a => `${a.documentKey}\u0000${a.version}`));
    const statuses = documents.map(d => ({ ...d, mandatory: !!d.mandatory, accepted: acceptedSet.has(`${d.documentKey}\u0000${d.version}`) }));
    const mandatory = statuses.find(d => d.mandatory);
    const freezeStatus = playerId ? await getPlayerFreezeStatus(playerId) : { ppiFrozen: false, pcdFrozen: false, frozen: false };
    const blockInfo = playerId ? await getPlayerBlockForServer(playerId, loaded.session.server_id) : null;
    const presence = playerId ? await getPresence(playerId) : null;
    const homeJoinOnly = await getHomeJoinOnly();
    const lastSessionJoin = await getLastSessionJoin();
    const forceNewcomersHome = await getForceNewcomersHome();
    const homeServer = await getHomeServer();
    const mandatoryConsent = !!playerId && !!mandatory && mandatory.accepted;
    const joinPolicies = resolveConsentJoinPolicies({
      playerId,
      mandatoryConsent,
      presence,
      homeJoinOnly,
      lastSessionJoin,
      forceNewcomersHome,
      homeServer
    });
    return sendJson(res, 200, {
      playerId: playerId || null,
      mandatoryConsent,
      requiredDocument: mandatory ? { documentKey: mandatory.documentKey, version: mandatory.version, title: mandatory.title } : null,
      documents: statuses,
      history: accepted,
      freezeStatus,
      blockInfo,
      ...joinPolicies
    });
  }
  if (req.method === 'POST' && url.pathname === '/v1/consent/accept') {
    try {
      const b = await readJson(req);
      if (hasXuidField(b)) return sendJson(res, 400, { error: 'xuid_not_supported' });
      if (!validUuid(b.sessionId) || !validId(b.documentKey, 80) || typeof b.version !== 'string' || !/^[a-zA-Z0-9._-]{1,40}$/.test(b.version) || b.accepted !== true) {
        return sendJson(res, 400, { error: 'Expected sessionId, documentKey, version, and accepted:true' });
      }
      const [sessions] = await pool.execute('SELECT session_id,username_hash,xuid_hash,server_id,player_id FROM fb_onboarding WHERE session_id=? AND expires_at_ms>? LIMIT 1', [b.sessionId, Date.now()]);
      if (!sessions.length) return sendJson(res, 401, { error: 'onboarding_session_invalid_or_expired' });
      const session = sessions[0];
      if (b.serverId !== undefined && b.serverId !== session.server_id) return sendJson(res, 403, { error: 'onboarding_session_server_mismatch' });
      if (!(await authorizeSpiServer(req, session.server_id))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      const [docs] = await pool.execute('SELECT document_key,version,is_mandatory FROM fb_consent_docs WHERE document_key=? AND version=? AND is_active=1 LIMIT 1', [b.documentKey, b.version]);
      if (!docs.length) return sendJson(res, 409, { error: 'consent_document_not_current' });
      if (!CONFIG.customConsents && !docs[0].is_mandatory) return sendJson(res, 403, { error: 'custom_consents_disabled' });
      let playerId = session.player_id;
      if (playerId && !docs[0].is_mandatory && !(await hasCurrentConsent(playerId))) return sendJson(res, 428, { error: 'mandatory_consent_required' });
      if (!playerId) {
        if (!docs[0].is_mandatory) return sendJson(res, 428, { error: 'mandatory_consent_required' });
        playerId = await ensureFutureBridgeProfile(session.username_hash, session.xuid_hash || null);
      }
      await pool.execute("INSERT IGNORE INTO fb_consents(provider,subject,document_key,version,acceptance_source,server_id,display_name) VALUES ('futurebridge-player',?,?,?,?,?,NULL)", [playerId, b.documentKey, b.version, 'minecraft-addon', session.server_id]);
      const mandatoryAccepted = await hasCurrentConsent(playerId);
      const fbUsername = mandatoryAccepted ? await ensureAssignedFbUsername(playerId) : null;
      const pcd = mandatoryAccepted ? await ensurePlayerPcd(playerId) : null;
      if (mandatoryAccepted) {
        if (session.xuid_hash) {
          await pool.execute('UPDATE fb_onboarding SET player_id=? WHERE xuid_hash=? AND expires_at_ms>?', [playerId, session.xuid_hash, Date.now()]);
        } else {
          await pool.execute('UPDATE fb_onboarding SET player_id=? WHERE username_hash=? AND xuid_hash IS NULL AND expires_at_ms>?', [playerId, session.username_hash, Date.now()]);
        }
      }
      console.log(`[PEN/Consent] ${b.documentKey}@${b.version} accepted for FutureBridge identity ${playerId}; mandatory=${mandatoryAccepted}; server=${session.server_id}`);
      return sendJson(res, 201, { status: 'accepted', playerId, fbUsername, pcdId: pcd?.pcdId || null, documentKey: b.documentKey, version: b.version, mandatoryConsent: mandatoryAccepted, identity: mandatoryAccepted ? { playerId, fbUsername, pcdId: pcd?.pcdId || null, registered: true } : null });
    } catch (e) {
      if (e && e.statusCode === 409 && e.code === 'xuid_verification_required') {
        return sendJson(res, 409, { error: 'xuid_verification_required' });
      }
      return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message });
    }
  }
  if (req.method === 'POST' && url.pathname === '/v1/consent/documents/publish') {
    if (!authorized(req, STEN_ADMIN_TOKEN)) return sendJson(res, 401, { error: 'Consent administration authentication failed' });
    try {
      const b = await readJson(req);
      if (!validId(b.documentKey, 80) || typeof b.version !== 'string' || !/^[a-zA-Z0-9._-]{1,40}$/.test(b.version) || typeof b.title !== 'string' || !b.title.trim() || typeof b.body !== 'string' || !b.body.trim() || typeof b.mandatory !== 'boolean') {
        return sendJson(res, 400, { error: 'Expected documentKey, version, title, body, and mandatory boolean' });
      }
      if (!CONFIG.customConsents && !b.mandatory) return sendJson(res, 403, { error: 'custom_consents_disabled' });
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        if (b.active !== false) {
          if (b.mandatory) await conn.execute('UPDATE fb_consent_docs SET is_active=0 WHERE is_mandatory=1');
          else await conn.execute('UPDATE fb_consent_docs SET is_active=0 WHERE document_key=?', [b.documentKey]);
        }
        await conn.execute('INSERT INTO fb_consent_docs(document_key,version,title,body,is_mandatory,is_active) VALUES (?,?,?,?,?,?) ON DUPLICATE KEY UPDATE title=VALUES(title),body=VALUES(body),is_mandatory=VALUES(is_mandatory),is_active=VALUES(is_active)', [b.documentKey, b.version, b.title.trim(), b.body, b.mandatory ? 1 : 0, b.active === false ? 0 : 1]);
        await conn.commit();
      } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
      return sendJson(res, 201, { status: 'published', documentKey: b.documentKey, version: b.version, mandatory: b.mandatory, active: b.active !== false });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }

  // Retired legacy endpoints
  if (req.method === 'POST' && (url.pathname === '/v1/identities/register' || url.pathname === '/v1/pen/players')) {
    return sendJson(res, 410, { error: 'xuid_identity_retired' });
  }
  if (req.method === 'GET' && /^\/v1\/identities\/by-name\/[^/]+$/.test(url.pathname)) {
    return sendJson(res, 410, { error: 'legacy_identity_lookup_retired' });
  }

  // /pendashboard summary (accessible even without mandatory consent)
  if (req.method === 'GET' && url.pathname === '/v1/pendashboard/summary') {
    const loaded = await loadSessionWithSpi(req, url.searchParams.get('sessionId'), url.searchParams.get('serverId'));
    if (loaded.error) return sendJson(res, loaded.error[0], loaded.error[1]);
    const playerId = loaded.session.player_id;
    const mandatory = await currentMandatoryConsent();
    const hasMandatory = playerId ? await hasCurrentConsent(playerId) : false;
    if (!playerId) {
      return sendJson(res, 200, {
        playerId: null, fbUsername: null, autoIfSync: true, mandatoryConsent: false,
        requiredDocument: mandatory ? { documentKey: mandatory.documentKey, version: mandatory.version, title: mandatory.title } : null,
        deletionRequest: null, ownPcd: null, sharedMembership: null, presence: null
      });
    }
    await ensureAssignedFbUsername(playerId);
    const [prof] = await pool.execute('SELECT fb_username AS fbUsername, auto_if_sync AS autoIfSync, cross_messaging AS crossMessaging, sync_messages AS syncMessages, allow_op_management AS allowOp, frozen, status, created_at AS createdAt FROM fb_ppi WHERE player_id=? LIMIT 1', [playerId]);
    const [delRows] = await pool.execute("SELECT status, requested_at_ms AS requestedAtMs, scheduled_for_ms AS scheduledForMs FROM fb_deletion_requests WHERE player_id=? AND status='pending' LIMIT 1", [playerId]);
    const own = await ensurePlayerPcd(playerId);
    const [pcdRows] = await pool.execute('SELECT pcd_id AS pcdId, pcd_name AS pcdName, is_configured AS isConfigured, pin_hash IS NOT NULL AS hasPin, sharing_enabled AS sharingEnabled, allow_op_management AS allowOp, frozen, status, unowned_delete_at_ms AS unownedDeleteAtMs, revision FROM fb_pcds WHERE pcd_id=? LIMIT 1', [own.pcdId]);
    const [sharedCnt] = await pool.execute("SELECT COUNT(*) AS c FROM fb_pcd_members WHERE pcd_id=? AND status='active'", [own.pcdId]);
    const [blockedCnt] = await pool.execute("SELECT COUNT(*) AS c FROM fb_pcd_members WHERE pcd_id=? AND status='blocked'", [own.pcdId]);
    const [ownEntryCnt] = await pool.execute('SELECT COUNT(*) AS c FROM fb_pcd_chest WHERE pcd_id=?', [own.pcdId]);
    const [memRows] = await pool.execute(
      `SELECT m.pcd_id AS hostPcdId, m.join_mode AS joinMode, p.pcd_name AS hostPcdName, p.status AS hostPcdStatus,
              p.unowned_delete_at_ms AS unownedDeleteAtMs, pr.fb_username AS hostFbUsername,
              (SELECT COUNT(*) FROM fb_pcd_members m2 WHERE m2.pcd_id=p.pcd_id AND m2.status='active') AS hostSharedCount
       FROM fb_pcd_members m JOIN fb_pcds p ON p.pcd_id=m.pcd_id LEFT JOIN fb_ppi pr ON pr.player_id=p.player_id
       WHERE m.player_id=? AND m.status='active' LIMIT 1`,
      [playerId]
    );
    const presence = await getPresence(playerId);
    const sharedMembership = memRows[0] ? {
      hostPcdId: memRows[0].hostPcdId,
      joinMode: memRows[0].joinMode,
      hostPcdName: memRows[0].hostPcdName,
      hostPcdStatus: memRows[0].hostPcdStatus,
      hostFbUsername: memRows[0].hostFbUsername || null,
      unownedDeleteAtMs: memRows[0].unownedDeleteAtMs ? Number(memRows[0].unownedDeleteAtMs) : null,
      memberCount: Number(memRows[0].hostSharedCount || 0) + 1,
      role: 'secondary'
    } : null;
    const displayHostUsername = sharedMembership
      ? (sharedMembership.hostFbUsername || prof[0]?.fbUsername || null)
      : (prof[0]?.fbUsername || null);
    const ownSharedCount = Number(sharedCnt[0].c);
    const forceAutoIfSync = await getForceAutoIfSync();
    const sharedPcdEnabled = await getSharedPcdEnabled();
    const crossMessagingEnabled = await getCrossMessagingEnabled();
    const [mgmtReqRows] = await pool.execute(
      "SELECT request_id AS requestId, pcd_id AS pcdId, requested_by AS requestedBy, created_at_ms AS createdAtMs FROM fb_pcd_mgmt_requests WHERE owner_player_id=? AND status='pending' ORDER BY created_at_ms DESC LIMIT 1",
      [playerId]
    );
    const rawAutoIfSync = prof[0] ? !!prof[0].autoIfSync : true;
    return sendJson(res, 200, {
      playerId,
      fbUsername: prof[0]?.fbUsername || null,
      displayHostUsername,
      activePcdRole: sharedMembership ? 'secondary' : 'primary',
      autoIfSync: rawAutoIfSync,
      forceAutoIfSync,
      sharedPcdEnabled,
      crossMessagingEnabled,
      syncMessages: prof[0] ? !!prof[0].syncMessages : false,
      pendingMgmtRequest: mgmtReqRows[0] || null,
      effectiveAutoIfSync: forceAutoIfSync ? true : rawAutoIfSync,
      crossMessaging: prof[0] ? !!prof[0].crossMessaging : true,
      allowOpManagement: prof[0] ? !!prof[0].allowOp : true,
      frozen: prof[0] ? !!prof[0].frozen : false,
      profileStatus: prof[0]?.status || 'active',
      createdAt: prof[0]?.createdAt || null,
      mandatoryConsent: hasMandatory,
      requiredDocument: mandatory ? { documentKey: mandatory.documentKey, version: mandatory.version, title: mandatory.title } : null,
      deletionRequest: delRows[0] ? { status: delRows[0].status, requestedAtMs: Number(delRows[0].requestedAtMs), scheduledForMs: Number(delRows[0].scheduledForMs) } : null,
      ownPcd: pcdRows[0] ? {
        pcdId: pcdRows[0].pcdId, pcdName: pcdRows[0].pcdName, configured: !!pcdRows[0].isConfigured,
        pinRequired: !!pcdRows[0].isConfigured && !pcdRows[0].hasPin,
        sharingEnabled: !!pcdRows[0].sharingEnabled,
        allowOpManagement: !!pcdRows[0].allowOp,
        frozen: !!pcdRows[0].frozen, status: pcdRows[0].status,
        unownedDeleteAtMs: pcdRows[0].unownedDeleteAtMs ? Number(pcdRows[0].unownedDeleteAtMs) : null,
        revision: Number(pcdRows[0].revision),
        sharedMemberCount: ownSharedCount,
        memberCount: ownSharedCount + 1, // Includes the primary owner!
        entryCount: Number(ownEntryCnt[0].c),
        blockedCount: Number(blockedCnt[0].c)
      } : null,
      sharedMembership,
      presence
    });
  }

  if (req.method === 'POST' && url.pathname === '/v1/ppi/cross-messaging') {
    try {
      const b = await readJson(req);
      const loaded = await loadSessionWithSpi(req, b.sessionId, b.serverId);
      if (loaded.error) return sendJson(res, loaded.error[0], loaded.error[1]);
      const playerId = loaded.session.player_id;
      if (!playerId || !(await hasCurrentConsent(playerId))) return await consentRequiredResponse(res);
      if (typeof b.enabled !== 'boolean') return sendJson(res, 400, { error: 'Expected boolean enabled' });
      await pool.execute('UPDATE fb_ppi SET cross_messaging=? WHERE player_id=?', [b.enabled ? 1 : 0, playerId]);
      await auditEvent('cross_messaging_toggled', b.enabled ? 'enabled' : 'disabled', { playerId, serverId: b.serverId });
      return sendJson(res, 200, { status: 'updated', playerId, crossMessaging: b.enabled });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }

  // Allow Operator Management toggles (My PPI & My PCD)
  if (req.method === 'POST' && url.pathname === '/v1/ppi/op-management') {
    try {
      const b = await readJson(req);
      const loaded = await loadSessionWithSpi(req, b.sessionId, b.serverId);
      if (loaded.error) return sendJson(res, loaded.error[0], loaded.error[1]);
      const playerId = loaded.session.player_id;
      if (!playerId || !(await hasCurrentConsent(playerId))) return await consentRequiredResponse(res);
      if (typeof b.enabled !== 'boolean') return sendJson(res, 400, { error: 'Expected boolean enabled' });
      if (!(await verifyPlayerMcUsername(playerId, b.confirmUsername))) {
        return sendJson(res, 403, { error: 'username_confirmation_failed', message: 'Minecraft username confirmation did not match.' });
      }
      await pool.execute('UPDATE fb_ppi SET allow_op_management=? WHERE player_id=?', [b.enabled ? 1 : 0, playerId]);
      await auditEvent('ppi_op_mgmt_toggle', b.enabled ? 'enabled' : 'disabled', { playerId, serverId: b.serverId });
      return sendJson(res, 200, { status: 'updated', playerId, allowOpManagement: b.enabled });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }
  if (req.method === 'POST' && url.pathname === '/v1/pcd/op-management') {
    try {
      if (!(await authorizeAnySpiServer(req))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      const b = await readJson(req);
      if (!validUuid(b.playerId) || typeof b.enabled !== 'boolean') return sendJson(res, 400, { error: 'Expected playerId and boolean enabled' });
      const playerId = await resolvePlayerKey(b.playerId);
      if (!playerId || !(await hasCurrentConsent(playerId))) return await consentRequiredResponse(res);
      const verified = await verifyPcdOwnerCredentials(res, playerId, b.currentPin, b.confirmHostFbUsername ?? b.confirmHostUsername, `pcd-op-mgmt:${playerId}`);
      if (!verified) return;
      await pool.execute('UPDATE fb_pcds SET allow_op_management=? WHERE pcd_id=?', [b.enabled ? 1 : 0, verified.pcd_id]);
      await auditEvent('pcd_op_mgmt_toggle', b.enabled ? 'enabled' : 'disabled', { playerId, pcdId: verified.pcd_id });
      return sendJson(res, 200, { status: 'updated', pcdId: verified.pcd_id, allowOpManagement: b.enabled });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }

  // Sync chat messages toggle (default OFF for cleaner chat)
  if (req.method === 'POST' && url.pathname === '/v1/ppi/sync-messages') {
    try {
      const b = await readJson(req);
      const loaded = await loadSessionWithSpi(req, b.sessionId, b.serverId);
      if (loaded.error) return sendJson(res, loaded.error[0], loaded.error[1]);
      const playerId = loaded.session.player_id;
      if (!playerId || !(await hasCurrentConsent(playerId))) return await consentRequiredResponse(res);
      if (typeof b.enabled !== 'boolean') return sendJson(res, 400, { error: 'Expected boolean enabled' });
      await pool.execute('UPDATE fb_ppi SET sync_messages=? WHERE player_id=?', [b.enabled ? 1 : 0, playerId]);
      await auditEvent('sync_messages_toggled', b.enabled ? 'enabled' : 'disabled', { playerId, serverId: b.serverId });
      return sendJson(res, 200, { status: 'updated', playerId, syncMessages: b.enabled });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }

  // Primary owner approves/declines an operator's PCD management request
  if (req.method === 'POST' && url.pathname === '/v1/pcd/management-request/respond') {
    try {
      if (!(await authorizeAnySpiServer(req))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      const b = await readJson(req);
      if (!validUuid(b.playerId) || !validUuid(b.requestId) || typeof b.approve !== 'boolean') {
        return sendJson(res, 400, { error: 'Expected playerId, requestId, and boolean approve' });
      }
      const playerId = await resolvePlayerKey(b.playerId);
      if (!playerId || !(await hasCurrentConsent(playerId))) return await consentRequiredResponse(res);
      const [rows] = await pool.execute("SELECT request_id, pcd_id FROM fb_pcd_mgmt_requests WHERE request_id=? AND owner_player_id=? AND status='pending' LIMIT 1", [b.requestId, playerId]);
      if (!rows.length) return sendJson(res, 404, { error: 'request_not_found' });
      await pool.execute('UPDATE fb_pcd_mgmt_requests SET status=?, resolved_at_ms=? WHERE request_id=?', [b.approve ? 'approved' : 'declined', Date.now(), b.requestId]);
      if (b.approve) await pool.execute('UPDATE fb_pcds SET allow_op_management=1 WHERE pcd_id=?', [rows[0].pcd_id]);
      await auditEvent('pcd_mgmt_request_responded', b.approve ? 'approved' : 'declined', { playerId, pcdId: rows[0].pcd_id });
      return sendJson(res, 200, { status: b.approve ? 'approved' : 'declined', pcdId: rows[0].pcd_id, allowOpManagement: b.approve });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }

  // My PPI endpoints (sensitive actions require confirmUsername matching player's MC username HMAC!)
  if (req.method === 'POST' && url.pathname === '/v1/ppi/auto-if-sync') {
    try {
      const b = await readJson(req);
      const loaded = await loadSessionWithSpi(req, b.sessionId, b.serverId);
      if (loaded.error) return sendJson(res, loaded.error[0], loaded.error[1]);
      const playerId = loaded.session.player_id;
      if (!playerId || !(await hasCurrentConsent(playerId))) return await consentRequiredResponse(res);
      if (typeof b.enabled !== 'boolean') return sendJson(res, 400, { error: 'Expected boolean enabled' });
      if (!b.enabled && (await getForceAutoIfSync())) {
        return sendJson(res, 409, { error: 'force_auto_if_sync_enabled', message: 'Force Auto IF-Sync is enabled by the server administrator. Auto IF-Sync cannot be disabled.' });
      }
      await pool.execute('UPDATE fb_ppi SET auto_if_sync=? WHERE player_id=?', [b.enabled ? 1 : 0, playerId]);
      await auditEvent('auto_if_sync_toggled', b.enabled ? 'enabled' : 'disabled', { playerId, serverId: b.serverId });
      return sendJson(res, 200, { status: 'updated', playerId, autoIfSync: b.enabled });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }

  if (req.method === 'POST' && url.pathname === '/v1/ppi/username') {
    try {
      const b = await readJson(req);
      if (hasXuidField(b)) return sendJson(res, 400, { error: 'xuid_not_supported' });
      const loaded = await loadSessionWithSpi(req, b.sessionId, b.serverId);
      if (loaded.error) return sendJson(res, loaded.error[0], loaded.error[1]);
      const playerId = loaded.session.player_id;
      if (!playerId || !(await hasCurrentConsent(playerId))) return await consentRequiredResponse(res);
      if (!(await verifyPlayerMcUsername(playerId, b.confirmUsername))) {
        return sendJson(res, 403, { error: 'username_confirmation_failed', message: 'Minecraft username confirmation did not match.' });
      }
      if (!validFbUsername(b.fbUsername)) return sendJson(res, 400, { error: 'invalid_fb_username', message: 'FB username cannot be empty (3-32 letters, numbers, _, ., -).' });
      const cleanName = b.fbUsername.trim();
      const [taken] = await pool.execute('SELECT player_id FROM fb_ppi WHERE LOWER(fb_username)=LOWER(?) AND player_id<>? LIMIT 1', [cleanName, playerId]);
      if (taken.length) return sendJson(res, 409, { error: 'fb_username_taken' });
      await pool.execute('UPDATE fb_ppi SET fb_username=? WHERE player_id=?', [cleanName, playerId]);
      await auditEvent('fb_username_updated', 'ok', { playerId, serverId: b.serverId });
      return sendJson(res, 200, { status: 'updated', playerId, fbUsername: cleanName });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }

  if (req.method === 'POST' && url.pathname === '/v1/privacy/export/request') {
    try {
      const b = await readJson(req);
      const loaded = await loadSessionWithSpi(req, b.sessionId, b.serverId);
      if (loaded.error) return sendJson(res, loaded.error[0], loaded.error[1]);
      const playerId = loaded.session.player_id;
      if (!playerId) return sendJson(res, 404, { error: 'ppi_not_found' });
      if (!(await verifyPlayerMcUsername(playerId, b.confirmUsername))) {
        return sendJson(res, 403, { error: 'username_confirmation_failed', message: 'Minecraft username confirmation did not match.' });
      }
      const now = Date.now();
      const baseUrl = (process.env.FB_PUBLIC_API_URL || `http://localhost:${PORT}`).replace(/\/+$/, '');
      await pool.execute('DELETE FROM fb_export_tokens WHERE expires_at_ms<=?', [now]);
      const [existing] = await pool.execute(
        'SELECT token_hash, token_enc, expires_at_ms FROM fb_export_tokens WHERE player_id=? AND expires_at_ms>? ORDER BY created_at_ms DESC LIMIT 1',
        [playerId, now]
      );
      if (existing.length) {
        const reusedToken = decryptExportToken(existing[0].token_enc);
        if (reusedToken) {
          const expiresAt = Number(existing[0].expires_at_ms);
          const remainingHours = Math.max(1, Math.ceil((expiresAt - now) / 3600000));
          return sendJson(res, 200, {
            status: 'existing', reused: true, token: reusedToken,
            exportUrl: `${baseUrl}/v1/privacy/export/${reusedToken}`,
            expiresAt, ttlHours: remainingHours
          });
        }
        await pool.execute('DELETE FROM fb_export_tokens WHERE player_id=?', [playerId]);
      }
      const token = generateExportToken();
      const expiresAt = now + EXPORT_TOKEN_TTL_MS;
      await pool.execute(
        'INSERT INTO fb_export_tokens(token_hash, token_enc, player_id, created_at_ms, expires_at_ms, accessed_count) VALUES (?,?,?,?,?,0)',
        [sha256(token), encryptExportToken(token), playerId, now, expiresAt]
      );
      await auditEvent('data_export_requested', 'ok', { playerId, serverId: b.serverId });
      return sendJson(res, 201, { status: 'created', reused: false, token, exportUrl: `${baseUrl}/v1/privacy/export/${token}`, expiresAt, ttlHours: 12 });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }

  const exportMatch = url.pathname.match(/^\/v1\/privacy\/export\/([A-Za-z0-9_-]{32,128})$/);
  if (req.method === 'GET' && exportMatch) {
    const tokenHash = sha256(exportMatch[1]);
    const [rows] = await pool.execute('SELECT player_id, expires_at_ms FROM fb_export_tokens WHERE token_hash=? LIMIT 1', [tokenHash]);
    if (!rows.length || Number(rows[0].expires_at_ms) <= Date.now()) return sendJson(res, 404, { error: 'export_link_invalid_or_expired' });
    const playerId = rows[0].player_id;
    await pool.execute('UPDATE fb_export_tokens SET accessed_count=accessed_count+1 WHERE token_hash=?', [tokenHash]);
    const [prof] = await pool.execute('SELECT player_id AS playerId, fb_username AS fbUsername, auto_if_sync AS autoIfSync, status, created_at AS createdAt, updated_at AS updatedAt FROM fb_ppi WHERE player_id=? LIMIT 1', [playerId]);
    const [consents] = await pool.execute("SELECT document_key AS documentKey, version, accepted_at AS acceptedAt, server_id AS serverId FROM fb_consents WHERE provider='futurebridge-player' AND subject=? ORDER BY accepted_at DESC", [playerId]);
    const [pcds] = await pool.execute('SELECT pcd_id AS pcdId, pcd_name AS pcdName, is_configured AS configured, sharing_enabled AS sharingEnabled, status, revision, created_at AS createdAt FROM fb_pcds WHERE player_id=? LIMIT 1', [playerId]);
    const [entries] = await pool.execute('SELECT entry_id AS entryId, pcd_id AS pcdId, item_kind AS kind, source_server AS sourceServer, item_record AS record, created_at AS createdAt FROM fb_pcd_chest WHERE player_id=? ORDER BY created_at', [playerId]);
    const ownExportPcdId = pcds[0]?.pcdId || null;
    const [customEntries] = ownExportPcdId
      ? await pool.execute(
          'SELECT namespace, entry_key AS `key`, schema_version AS schemaVersion, delivery_mode AS deliveryMode, payload_json AS payload, updated_at AS updatedAt FROM fb_pcd_custom_entries WHERE pcd_id=? ORDER BY namespace, entry_key',
          [ownExportPcdId]
        )
      : [[]];
    const [snaps] = await pool.execute('SELECT snapshot_id AS snapshotId, source_server AS sourceServer, schema_version AS schemaVersion, state_json AS state, created_at AS createdAt FROM fb_state_snapshots WHERE player_id=? AND is_latest=1 LIMIT 1', [playerId]);
    const [srvStates] = await pool.execute('SELECT server_id AS serverId, state_json AS state, updated_at AS updatedAt FROM fb_server_state WHERE player_id=?', [playerId]);
    const [ownedEntities] = await pool.execute(
      'SELECT ownership_id AS ownershipId, entity_uid AS entityUid, pcd_id AS pcdId, asset_kind AS assetKind, entity_type_id AS entityTypeId, custom_name AS customName, status, last_server_id AS lastServerId, last_dimension_id AS lastDimensionId, created_at AS createdAt, updated_at AS updatedAt FROM fb_pcd_ownership WHERE owner_player_id=? ORDER BY created_at ASC',
      [playerId]
    );
    const [entityTransfers] = await pool.execute(
      'SELECT transfer_id AS transferId, ownership_id AS ownershipId, entity_uid AS entityUid, pcd_id AS pcdId, source_server_id AS sourceServerId, target_server_id AS targetServerId, transfer_mode AS transferMode, entity_type_id AS entityTypeId, status, retry_count AS retryCount, quarantine_reason AS quarantineReason, expires_at_ms AS expiresAtMs, created_at AS createdAt, updated_at AS updatedAt, completed_at AS completedAt FROM fb_entity_transfers WHERE owner_player_id=? ORDER BY created_at DESC LIMIT 200',
      [playerId]
    );
    const parseJson = v => (typeof v === 'string' ? JSON.parse(v) : v);
    return sendJson(res, 200, {
      exportedAt: new Date().toISOString(), expiresAt: Number(rows[0].expires_at_ms),
      note: 'Secrets, PIN hashes, recovery code hashes, claim tokens, raw Minecraft usernames, and raw Minecraft XUIDs are excluded.',
      profile: prof[0] ? { ...prof[0], autoIfSync: !!prof[0].autoIfSync } : null,
      presence: await getPresence(playerId), consents,
      pcd: pcds[0] ? { ...pcds[0], configured: !!pcds[0].configured, sharingEnabled: !!pcds[0].sharingEnabled } : null,
      chestEntries: entries.map(e => ({ ...e, record: parseJson(e.record) })),
      customEntries: customEntries.map(e => ({
        namespace: e.namespace,
        key: e.key,
        schemaVersion: Number(e.schemaVersion),
        deliveryMode: e.deliveryMode,
        payload: parseJson(e.payload),
        updatedAt: e.updatedAt
      })),
      ownedEntities,
      entityTransfers: entityTransfers.map(t => ({ ...t, expiresAtMs: Number(t.expiresAtMs), retryCount: Number(t.retryCount || 0) })),
      latestPlayerStateSnapshot: snaps[0] ? { ...snaps[0], state: parseJson(snaps[0].state) } : null,
      serverStates: srvStates.map(s => ({ ...s, state: parseJson(s.state) }))
    });
  }

  if (req.method === 'POST' && url.pathname === '/v1/privacy/deletion/request') {
    try {
      const b = await readJson(req);
      const loaded = await loadSessionWithSpi(req, b.sessionId, b.serverId);
      if (loaded.error) return sendJson(res, loaded.error[0], loaded.error[1]);
      const playerId = loaded.session.player_id;
      if (!playerId) return sendJson(res, 404, { error: 'ppi_not_found' });
      if (!(await verifyPlayerMcUsername(playerId, b.confirmUsername))) {
        return sendJson(res, 403, { error: 'username_confirmation_failed', message: 'Minecraft username confirmation did not match.' });
      }
      const now = Date.now(), scheduledForMs = now + DELETION_GRACE_MS;
      await pool.execute(
        "INSERT INTO fb_deletion_requests(player_id, status, requested_at_ms, scheduled_for_ms, cancelled_at_ms, completed_at_ms) VALUES (?,'pending',?,?,NULL,NULL) ON DUPLICATE KEY UPDATE status='pending', requested_at_ms=VALUES(requested_at_ms), scheduled_for_ms=VALUES(scheduled_for_ms), cancelled_at_ms=NULL, completed_at_ms=NULL",
        [playerId, now, scheduledForMs]
      );
      await auditEvent('deletion_requested', 'pending_24h', { playerId, serverId: b.serverId });
      return sendJson(res, 201, { status: 'pending', playerId, requestedAtMs: now, scheduledForMs, gracePeriodHours: 24, unownedPcdGraceHours: 48 });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }
  if (req.method === 'POST' && url.pathname === '/v1/privacy/deletion/cancel') {
    try {
      const b = await readJson(req);
      const loaded = await loadSessionWithSpi(req, b.sessionId, b.serverId);
      if (loaded.error) return sendJson(res, loaded.error[0], loaded.error[1]);
      const playerId = loaded.session.player_id;
      if (!playerId) return sendJson(res, 404, { error: 'ppi_not_found' });
      const [result] = await pool.execute("UPDATE fb_deletion_requests SET status='cancelled', cancelled_at_ms=? WHERE player_id=? AND status='pending'", [Date.now(), playerId]);
      if (!result.affectedRows) return sendJson(res, 404, { error: 'no_pending_deletion_request' });
      await auditEvent('deletion_cancelled', 'ok', { playerId, serverId: b.serverId });
      return sendJson(res, 200, { status: 'cancelled', playerId });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }

  // PCD Quick Setup & Management (sensitive actions require current PIN + PCD Host username!)
  if (req.method === 'POST' && url.pathname === '/v1/pcd/setup') {
    try {
      const caller = await authorizeAnySpiServer(req);
      if (!caller) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      const b = await readJson(req);
      if (hasXuidField(b)) return sendJson(res, 400, { error: 'xuid_not_supported' });
      if (!validUuid(b.playerId) || !validPcdName(b.pcdName) || !validPin(b.pin)) {
        return sendJson(res, 400, { error: 'invalid_pcd_setup' });
      }
      const playerId = await resolvePlayerKey(b.playerId);
      if (!playerId || !(await hasCurrentConsent(playerId))) return await consentRequiredResponse(res);
      const pcd = await ensurePlayerPcd(playerId);
      const cleanName = b.pcdName.trim();
      const recoveryCode = generateRecoveryCode();
      await pool.execute(
        'UPDATE fb_pcds SET pcd_name=?, pcd_name_key=?, pin_hash=?, recovery_code_hash=?, is_configured=1 WHERE pcd_id=?',
        [cleanName, cleanName.toLowerCase(), hashPin(b.pin), hashRecoveryCode(recoveryCode), pcd.pcdId]
      );
      await auditEvent('pcd_quick_setup', 'ok', { playerId, pcdId: pcd.pcdId, serverId: caller.serverId || null });
      return sendJson(res, 201, { status: 'configured', pcdId: pcd.pcdId, pcdName: cleanName, configured: true, recoveryCode, codeIssuedOnce: true });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }

  if (req.method === 'POST' && url.pathname === '/v1/pcd/pin/verify') {
    try {
      if (!(await authorizeAnySpiServer(req))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      const b = await readJson(req);
      if (!validUuid(b.playerId)) return sendJson(res, 400, { error: 'Expected playerId' });
      const playerId = await resolvePlayerKey(b.playerId);
      if (!playerId || !(await hasCurrentConsent(playerId))) return await consentRequiredResponse(res);
      const verified = await verifyPcdOwnerCredentials(res, playerId, b.currentPin, b.confirmHostFbUsername ?? b.confirmHostUsername, `pin-verify:${playerId}`);
      if (!verified) return;
      return sendJson(res, 200, { status: 'verified', pcdId: verified.pcd_id });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }

  if (req.method === 'POST' && url.pathname === '/v1/pcd/name') {
    try {
      if (!(await authorizeAnySpiServer(req))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      const b = await readJson(req);
      if (!validUuid(b.playerId) || !validPcdName(b.pcdName)) return sendJson(res, 400, { error: 'Expected playerId and pcdName (1-40 chars)' });
      const playerId = await resolvePlayerKey(b.playerId);
      if (!playerId || !(await hasCurrentConsent(playerId))) return await consentRequiredResponse(res);
      const verified = await verifyPcdOwnerCredentials(res, playerId, b.currentPin, b.confirmHostFbUsername ?? b.confirmHostUsername, `pcd-name:${playerId}`);
      if (!verified) return;
      const cleanName = b.pcdName.trim();
      await pool.execute('UPDATE fb_pcds SET pcd_name=?, pcd_name_key=? WHERE pcd_id=?', [cleanName, cleanName.toLowerCase(), verified.pcd_id]);
      await auditEvent('pcd_name_changed', 'ok', { playerId, pcdId: verified.pcd_id });
      return sendJson(res, 200, { status: 'updated', pcdId: verified.pcd_id, pcdName: cleanName });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }

  if (req.method === 'POST' && url.pathname === '/v1/pcd/pin') {
    try {
      if (!(await authorizeAnySpiServer(req))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      const b = await readJson(req);
      if (!validUuid(b.playerId) || !validPin(b.newPin)) return sendJson(res, 400, { error: 'Expected playerId and 4-digit newPin' });
      const playerId = await resolvePlayerKey(b.playerId);
      if (!playerId || !(await hasCurrentConsent(playerId))) return await consentRequiredResponse(res);
      const verified = await verifyPcdOwnerCredentials(res, playerId, b.currentPin, b.confirmHostFbUsername ?? b.confirmHostUsername, `pin-change:${playerId}`);
      if (!verified) return;
      await pool.execute('UPDATE fb_pcds SET pin_hash=? WHERE pcd_id=?', [hashPin(b.newPin), verified.pcd_id]);
      await auditEvent('pcd_pin_change', 'ok', { playerId, pcdId: verified.pcd_id });
      return sendJson(res, 200, { status: 'updated', pcdId: verified.pcd_id });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }

  if (req.method === 'POST' && url.pathname === '/v1/pcd/pin/reset-after-recover') {
    try {
      const b = await readJson(req);
      const loaded = await loadSessionWithSpi(req, b.sessionId, b.serverId);
      if (loaded.error) return sendJson(res, loaded.error[0], loaded.error[1]);
      const playerId = loaded.session.player_id;
      if (!playerId) return sendJson(res, 401, { error: 'player_not_linked' });
      if (!validPin(b.newPin)) return sendJson(res, 400, { error: 'invalid_pin', message: 'PIN must be exactly 4 numeric digits.' });
      const [rows] = await pool.execute('SELECT pcd_id, pin_hash FROM fb_pcds WHERE player_id=? AND is_configured=1 LIMIT 1', [playerId]);
      if (!rows.length) return sendJson(res, 404, { error: 'pcd_not_found' });
      if (rows[0].pin_hash !== null) {
        return sendJson(res, 409, { error: 'pin_already_set', message: 'Use Change PIN to update an existing PIN.' });
      }
      await pool.execute('UPDATE fb_pcds SET pin_hash=? WHERE pcd_id=?', [hashPin(b.newPin), rows[0].pcd_id]);
      await auditEvent('pcd_pin_set_after_recover', 'ok', { playerId, pcdId: rows[0].pcd_id });
      return sendJson(res, 200, { status: 'updated', pcdId: rows[0].pcd_id });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }

  if (req.method === 'POST' && url.pathname === '/v1/pcd/recovery/regenerate') {
    try {
      if (!(await authorizeAnySpiServer(req))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      const b = await readJson(req);
      if (!validUuid(b.playerId)) return sendJson(res, 400, { error: 'Expected playerId' });
      const playerId = await resolvePlayerKey(b.playerId);
      if (!playerId || !(await hasCurrentConsent(playerId))) return await consentRequiredResponse(res);
      // Primary owners only; secondary members cannot regenerate the host's recovery code.
      const [secMem] = await pool.execute("SELECT 1 FROM fb_pcd_members WHERE player_id=? AND status='active' LIMIT 1", [playerId]);
      if (secMem.length) return sendJson(res, 403, { error: 'primary_owner_only', message: 'Only the primary PCD owner can regenerate the recovery code.' });
      const confirmFb = String(b.confirmHostFbUsername || '').trim();
      if (!confirmFb) return sendJson(res, 400, { error: 'Expected confirmHostFbUsername' });
      const [rows] = await pool.execute(
        'SELECT p.pcd_id, pr.fb_username FROM fb_pcds p JOIN fb_ppi pr ON pr.player_id=p.player_id WHERE p.player_id=? AND p.is_configured=1 LIMIT 1',
        [playerId]
      );
      if (!rows.length) return sendJson(res, 404, { error: 'pcd_not_configured' });
      if (!rows[0].fb_username || rows[0].fb_username.toLowerCase() !== confirmFb.toLowerCase()) {
        return sendJson(res, 403, { error: 'host_fb_username_mismatch', message: 'Host FutureBridge username confirmation did not match.' });
      }
      const recoveryCode = generateRecoveryCode();
      await pool.execute('UPDATE fb_pcds SET recovery_code_hash=? WHERE pcd_id=?', [hashRecoveryCode(recoveryCode), rows[0].pcd_id]);
      await auditEvent('recovery_code_regenerated', 'ok', { playerId, pcdId: rows[0].pcd_id });
      return sendJson(res, 200, { status: 'regenerated', pcdId: rows[0].pcd_id, recoveryCode, codeIssuedOnce: true });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }

  if (req.method === 'POST' && url.pathname === '/v1/pcd/sharing') {
    try {
      if (!(await authorizeAnySpiServer(req))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      const b = await readJson(req);
      if (!validUuid(b.playerId) || typeof b.enabled !== 'boolean') return sendJson(res, 400, { error: 'Expected playerId and boolean enabled' });
      const playerId = await resolvePlayerKey(b.playerId);
      if (!playerId || !(await hasCurrentConsent(playerId))) return await consentRequiredResponse(res);
      const verified = await verifyPcdOwnerCredentials(res, playerId, b.currentPin, b.confirmHostFbUsername ?? b.confirmHostUsername, `pcd-sharing:${playerId}`);
      if (!verified) return;
      if (b.enabled && !(await getSharedPcdEnabled())) {
        return sendJson(res, 403, { error: 'shared_pcd_disabled', message: 'Shared Cloud feature is currently disabled by the server administrator.' });
      }
      const conn = await pool.getConnection();
      let kickedCount = 0;
      try {
        await conn.beginTransaction();
        if (b.enabled) {
          await conn.execute('UPDATE fb_pcds SET sharing_enabled=1 WHERE pcd_id=?', [verified.pcd_id]);
        } else {
          await conn.execute('UPDATE fb_pcds SET sharing_enabled=0 WHERE pcd_id=?', [verified.pcd_id]);
          kickedCount = await kickAllMembersFromPcd(verified.pcd_id, conn);
        }
        await conn.commit();
      } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
      await auditEvent('pcd_sharing_toggled', b.enabled ? 'enabled_pool' : `disabled_kicked_${kickedCount}`, { playerId, pcdId: verified.pcd_id });
      return sendJson(res, 200, { status: 'updated', pcdId: verified.pcd_id, sharingEnabled: b.enabled, kickedCount });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }

  if (req.method === 'GET' && url.pathname === '/v1/pcd/members') {
    if (!(await authorizeAnySpiServer(req))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
    const playerId = url.searchParams.get('playerId');
    if (!validUuid(playerId)) return sendJson(res, 400, { error: 'Expected valid playerId' });
    if (!(await hasCurrentConsent(playerId))) return await consentRequiredResponse(res);
    const pcd = await ensurePlayerPcd(playerId);
    const [rows] = await pool.execute('SELECT m.player_id AS memberPlayerId, m.status, m.created_at AS createdAt, pr.fb_username AS fbUsername FROM fb_pcd_members m LEFT JOIN fb_ppi pr ON pr.player_id=m.player_id WHERE m.pcd_id=? ORDER BY m.created_at', [pcd.pcdId]);
    return sendJson(res, 200, { pcdId: pcd.pcdId, shared: rows.filter(r => r.status === 'active'), blocked: rows.filter(r => r.status === 'blocked') });
  }
  if (req.method === 'POST' && ['/v1/pcd/members/kick', '/v1/pcd/members/block', '/v1/pcd/members/unblock'].includes(url.pathname)) {
    try {
      if (!(await authorizeAnySpiServer(req))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      const b = await readJson(req);
      if (!validUuid(b.playerId) || !validUuid(b.memberPlayerId)) return sendJson(res, 400, { error: 'Expected playerId and memberPlayerId' });
      if (!(await hasCurrentConsent(b.playerId))) return await consentRequiredResponse(res);
      const pcd = await ensurePlayerPcd(b.playerId);
      const action = url.pathname.split('/').pop();
      if (action === 'kick') {
        const conn = await pool.getConnection();
        try {
          await conn.beginTransaction();
          await restoreDepartingMemberPcd(pcd.pcdId, b.memberPlayerId, conn);
          await conn.execute("DELETE FROM fb_pcd_members WHERE pcd_id=? AND player_id=? AND status='active'", [pcd.pcdId, b.memberPlayerId]);
          await conn.commit();
        } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
      } else if (action === 'block') {
        const conn = await pool.getConnection();
        try {
          await conn.beginTransaction();
          await restoreDepartingMemberPcd(pcd.pcdId, b.memberPlayerId, conn);
          await conn.execute("INSERT INTO fb_pcd_members(pcd_id, player_id, role, status) VALUES (?,?,'member','blocked') ON DUPLICATE KEY UPDATE status='blocked'", [pcd.pcdId, b.memberPlayerId]);
          await conn.commit();
        } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
      } else {
        await pool.execute("DELETE FROM fb_pcd_members WHERE pcd_id=? AND player_id=? AND status='blocked'", [pcd.pcdId, b.memberPlayerId]);
      }
      await auditEvent(`pcd_member_${action}`, 'ok', { playerId: b.playerId, pcdId: pcd.pcdId });
      return sendJson(res, 200, { status: `${action}ed`, pcdId: pcd.pcdId, memberPlayerId: b.memberPlayerId });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }
  async function resolveJoinTargetPcd(res, b, playerId) {
    const limitKey = `pcd-join:${playerId}`;
    const limit = await checkRateLimit(limitKey);
    if (!limit.allowed) { sendJson(res, 429, { error: 'rate_limited', retryAfterSeconds: limit.retryAfterSeconds }); return null; }
    let hostPlayerId = null;
    const [byFb] = await pool.execute('SELECT player_id FROM fb_ppi WHERE LOWER(fb_username)=LOWER(?) LIMIT 1', [b.hostUsername.trim()]);
    if (byFb.length) hostPlayerId = byFb[0].player_id;
    else {
      try {
        const [byHmac] = await pool.execute("SELECT player_id FROM fb_identities WHERE provider='minecraft-name-hmac' AND subject=? LIMIT 1", [unifiedUsernameSubject(hashUsername(b.hostUsername))]);
        if (byHmac.length) hostPlayerId = byHmac[0].player_id;
      } catch {}
    }
    if (!hostPlayerId || hostPlayerId === playerId) { await recordRateLimitFailure(limitKey); sendJson(res, 401, { error: 'join_pcd_failed', message: 'Host PCD not found or invalid credentials.' }); return null; }
    const [hostPcds] = await pool.execute(
      `SELECT p.pcd_id, p.player_id AS owner_player_id, p.pcd_name, p.pin_hash, p.sharing_enabled, pr.fb_username AS host_fb_username,
              (SELECT COUNT(*) FROM fb_pcd_members m2 WHERE m2.pcd_id=p.pcd_id AND m2.status='active') AS active_member_count
       FROM fb_pcds p LEFT JOIN fb_ppi pr ON pr.player_id=p.player_id
       WHERE p.player_id=? AND p.pcd_name_key=? AND p.status IN ('active','unowned_pending_delete') LIMIT 1`,
      [hostPlayerId, b.pcdName.trim().toLowerCase()]
    );
    if (!hostPcds.length || !hostPcds[0].sharing_enabled || !verifyPin(b.pin, hostPcds[0].pin_hash)) {
      await recordRateLimitFailure(limitKey);
      sendJson(res, 401, { error: 'join_pcd_failed', message: 'Host PCD not found, sharing disabled, or PIN incorrect.' });
      return null;
    }
    const [blocked] = await pool.execute("SELECT 1 FROM fb_pcd_members WHERE pcd_id=? AND player_id=? AND status='blocked' LIMIT 1", [hostPcds[0].pcd_id, playerId]);
    if (blocked.length) { sendJson(res, 403, { error: 'pcd_member_blocked', message: 'You are blocked from joining this PCD.' }); return null; }
    await clearRateLimit(limitKey);
    return hostPcds[0];
  }

  if (req.method === 'POST' && url.pathname === '/v1/pcd/join/preview') {
    try {
      if (!(await authorizeAnySpiServer(req))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      const b = await readJson(req);
      if (hasXuidField(b)) return sendJson(res, 400, { error: 'xuid_not_supported' });
      if (!validUuid(b.playerId) || typeof b.hostUsername !== 'string' || !b.hostUsername.trim() || !validPcdName(b.pcdName) || !validPin(b.pin)) {
        return sendJson(res, 400, { error: 'Expected playerId, hostUsername, pcdName, and 4-digit pin' });
      }
      const playerId = await resolvePlayerKey(b.playerId);
      if (!playerId || !(await hasCurrentConsent(playerId))) return await consentRequiredResponse(res);
      if (!(await getSharedPcdEnabled())) {
        return sendJson(res, 403, { error: 'shared_pcd_disabled', message: 'Shared Cloud feature is currently disabled by the server administrator.' });
      }
      const target = await resolveJoinTargetPcd(res, b, playerId);
      if (!target) return;
      const own = await ensurePlayerPcd(playerId);
      const [ownRow] = await pool.execute('SELECT status FROM fb_pcds WHERE pcd_id=? LIMIT 1', [own.pcdId]);
      const [ownCnt] = await pool.execute('SELECT COUNT(*) AS c FROM fb_pcd_chest WHERE pcd_id=?', [own.pcdId]);
      const [curMem] = await pool.execute(
        "SELECT m.pcd_id, p.pcd_name FROM fb_pcd_members m JOIN fb_pcds p ON p.pcd_id=m.pcd_id WHERE m.player_id=? AND m.status='active' LIMIT 1",
        [playerId]
      );
      const alreadyInOther = curMem.length > 0 && curMem[0].pcd_id !== target.pcd_id;
      return sendJson(res, 200, {
        hostPcdId: target.pcd_id,
        hostPcdName: target.pcd_name,
        hostFbUsername: target.host_fb_username || b.hostUsername.trim(),
        memberCount: Number(target.active_member_count || 0) + 1,
        ownPcdStatus: ownRow[0]?.status || 'active',
        ownEntryCount: Number(ownCnt[0].c),
        alreadyInSharedPcd: alreadyInOther,
        currentHostPcdName: alreadyInOther ? (curMem[0].pcd_name || curMem[0].pcd_id) : null
      });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }

  if (req.method === 'POST' && url.pathname === '/v1/pcd/merge-own') {
    try {
      if (!(await authorizeAnySpiServer(req))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      const b = await readJson(req);
      if (!validUuid(b.playerId)) return sendJson(res, 400, { error: 'Expected playerId' });
      const playerId = await resolvePlayerKey(b.playerId);
      if (!playerId || !(await hasCurrentConsent(playerId))) return await consentRequiredResponse(res);
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        const [mem] = await conn.execute(
          "SELECT m.pcd_id, p.player_id AS owner_player_id, p.pcd_name FROM fb_pcd_members m JOIN fb_pcds p ON p.pcd_id=m.pcd_id WHERE m.player_id=? AND m.status='active' LIMIT 1",
          [playerId]
        );
        if (!mem.length) { await conn.rollback(); return sendJson(res, 400, { error: 'not_in_shared_pcd', message: 'You are not currently in a shared PCD.' }); }
        const own = await ensurePlayerPcd(playerId, conn);
        const host = mem[0];
        const [mv] = await conn.execute(
          'UPDATE fb_pcd_chest SET pcd_id=?, player_id=? WHERE pcd_id=?',
          [host.pcd_id, host.owner_player_id, own.pcdId]
        );
        const movedEntries = Number(mv.affectedRows || 0);
        if (movedEntries > 0) await conn.execute('UPDATE fb_pcds SET revision=revision+1 WHERE pcd_id IN (?,?)', [host.pcd_id, own.pcdId]);
        await conn.commit();
        await auditEvent('pcd_merge_own', 'pool', { playerId, pcdId: host.pcd_id });
        return sendJson(res, 200, { status: 'merged', movedEntries, hostPcdId: host.pcd_id, hostPcdName: host.pcd_name });
      } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }

  if (req.method === 'POST' && url.pathname === '/v1/pcd/join') {
    try {
      if (!(await authorizeAnySpiServer(req))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      const b = await readJson(req);
      if (hasXuidField(b)) return sendJson(res, 400, { error: 'xuid_not_supported' });
      if (!validUuid(b.playerId) || typeof b.hostUsername !== 'string' || !b.hostUsername.trim() || !validPcdName(b.pcdName) || !validPin(b.pin)) {
        return sendJson(res, 400, { error: 'Expected playerId, hostUsername, pcdName, and 4-digit pin' });
      }
      const playerId = await resolvePlayerKey(b.playerId);
      if (!playerId || !(await hasCurrentConsent(playerId))) return await consentRequiredResponse(res);
      if (!(await getSharedPcdEnabled())) {
        return sendJson(res, 403, { error: 'shared_pcd_disabled', message: 'Shared Cloud feature is currently disabled by the server administrator.' });
      }
      const target = await resolveJoinTargetPcd(res, b, playerId);
      if (!target) return;

      const hostPcdId = target.pcd_id;
      const hostOwnerPlayerId = target.owner_player_id;
      const joinMode = b.joinMode === 'merge' ? 'merge' : 'dormant';
      const own = await ensurePlayerPcd(playerId);
      const conn = await pool.getConnection();
      let movedEntries = 0;
      let kickedOwnMembers = 0;
      let leftPreviousHost = null;
      try {
        await conn.beginTransaction();
        // If already a member of another shared Pool PCD, cleanly leave it first.
        const [prevMem] = await conn.execute(
          "SELECT m.pcd_id, p.pcd_name FROM fb_pcd_members m JOIN fb_pcds p ON p.pcd_id=m.pcd_id WHERE m.player_id=? AND m.status='active' LIMIT 1",
          [playerId]
        );
        if (prevMem.length && prevMem[0].pcd_id !== hostPcdId) {
          await restoreDepartingMemberPcd(prevMem[0].pcd_id, playerId, conn);
          leftPreviousHost = prevMem[0].pcd_name || prevMem[0].pcd_id;
          await conn.execute("DELETE FROM fb_pcd_members WHERE pcd_id=? AND player_id=? AND status='active'", [prevMem[0].pcd_id, playerId]);
        }
        const [ownRow] = await conn.execute('SELECT sharing_enabled FROM fb_pcds WHERE pcd_id=? LIMIT 1', [own.pcdId]);
        const prevSharing = ownRow[0]?.sharing_enabled ? 1 : 0;
        if (prevSharing) kickedOwnMembers = await kickAllMembersFromPcd(own.pcdId, conn);
        if (joinMode === 'merge') {
          const [mv] = await conn.execute(
            'UPDATE fb_pcd_chest SET pcd_id=?, player_id=? WHERE pcd_id=?',
            [hostPcdId, hostOwnerPlayerId, own.pcdId]
          );
          movedEntries = Number(mv.affectedRows || 0);
          if (movedEntries > 0) await conn.execute('UPDATE fb_pcds SET revision=revision+1 WHERE pcd_id IN (?,?)', [hostPcdId, own.pcdId]);
        }
        await conn.execute("DELETE FROM fb_pcd_members WHERE player_id=? AND status='active'", [playerId]);
        await conn.execute(
          "INSERT INTO fb_pcd_members(pcd_id, player_id, role, status, join_mode, prev_sharing_enabled) VALUES (?,?,'member','active',?,?)",
          [hostPcdId, playerId, joinMode, prevSharing]
        );
        // FB122526-1226: Associate joining member's pets with shared pool PCD for visibility while keeping owner_player_id immutable.
        await conn.execute(
          'UPDATE fb_pcd_ownership SET pcd_id=?, updated_at=CURRENT_TIMESTAMP(3) WHERE owner_player_id=? AND pcd_id=?',
          [hostPcdId, playerId, own.pcdId]
        );
        await conn.execute(
          'UPDATE fb_entity_transfers SET pcd_id=?, updated_at=CURRENT_TIMESTAMP(3) WHERE owner_player_id=? AND pcd_id=?',
          [hostPcdId, playerId, own.pcdId]
        );
        await conn.execute("UPDATE fb_pcds SET status='dormant', sharing_enabled=0 WHERE pcd_id=?", [own.pcdId]);
        await conn.commit();
      } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
      await auditEvent('pcd_join', `${joinMode}_pool`, { playerId, pcdId: hostPcdId });
      return sendJson(res, 200, {
        status: 'joined', playerId, hostPcdId, hostPcdName: target.pcd_name,
        joinMode, movedEntries, kickedOwnMembers,
        leftPreviousHost, ownPcdStatus: 'dormant'
      });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }
  if (req.method === 'POST' && url.pathname === '/v1/pcd/leave') {
    try {
      if (!(await authorizeAnySpiServer(req))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      const b = await readJson(req);
      if (!validUuid(b.playerId)) return sendJson(res, 400, { error: 'Expected playerId' });
      const conn = await pool.getConnection();
      let result = { joinMode: 'dormant', prevSharingEnabled: false };
      try {
        await conn.beginTransaction();
        const [active] = await conn.execute("SELECT pcd_id FROM fb_pcd_members WHERE player_id=? AND status='active' LIMIT 1", [b.playerId]);
        if (!active.length) {
          await conn.rollback();
          return sendJson(res, 400, { error: 'primary_cannot_leave', message: 'Primary users cannot leave their own PCD.' });
        }
        result = await restoreDepartingMemberPcd(active[0].pcd_id, b.playerId, conn);
        await conn.execute("DELETE FROM fb_pcd_members WHERE pcd_id=? AND player_id=? AND status='active'", [active[0].pcd_id, b.playerId]);
        await conn.commit();
      } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
      await auditEvent('pcd_leave', result.joinMode, { playerId: b.playerId });
      return sendJson(res, 200, { status: 'left', playerId: b.playerId, ownPcdStatus: 'active', ...result });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }
  if (req.method === 'POST' && url.pathname === '/v1/pcd/recover') {
    try {
      const b = await readJson(req);
      if (hasXuidField(b)) return sendJson(res, 400, { error: 'xuid_not_supported' });
      const loaded = await loadSessionWithSpi(req, b.sessionId, b.serverId);
      if (loaded.error) return sendJson(res, loaded.error[0], loaded.error[1]);
      if (!validPcdName(b.pcdName) || !validFbUsername(b.fbUsername) || typeof b.recoveryCode !== 'string' || b.recoveryCode.trim().length < 8) {
        return sendJson(res, 400, { error: 'Expected recoveryCode, fbUsername, and pcdName' });
      }
      const limitKeys = [`recover:${loaded.session.username_hash}`];
      if (loaded.session.xuid_hash) limitKeys.push(`recover:xuid:${loaded.session.xuid_hash}`);
      for (const k of limitKeys) {
        const limit = await checkRateLimit(k);
        if (!limit.allowed) return sendJson(res, 429, { error: 'rate_limited', retryAfterSeconds: limit.retryAfterSeconds });
      }
      const [candidates] = await pool.execute(
        "SELECT p.pcd_id, p.player_id, p.recovery_code_hash, pr.fb_username FROM fb_pcds p JOIN fb_ppi pr ON pr.player_id=p.player_id WHERE p.pcd_name_key=? AND p.is_configured=1 AND p.status<>'deleted'",
        [b.pcdName.trim().toLowerCase()]
      );
      const wantedFb = b.fbUsername.trim().toLowerCase();
      let matched = null;
      for (const row of candidates) {
        if (row.fb_username && row.fb_username.toLowerCase() === wantedFb && verifyRecoveryCode(b.recoveryCode, row.recovery_code_hash)) {
          matched = row;
          break;
        }
      }
      if (!matched) {
        for (const k of limitKeys) await recordRateLimitFailure(k);
        return sendJson(res, 401, { error: 'recovery_failed', message: 'Recovery failed. Check Recovery Code, FB Username, and PCD Name.' });
      }
      for (const k of limitKeys) await clearRateLimit(k);

      const recoveringPlayerId = loaded.session.player_id || null;
      const previousOwnerId = matched.player_id;
      let targetPlayerId = previousOwnerId;
      let kickedPreviousOwner = false;

      if (recoveringPlayerId && recoveringPlayerId !== previousOwnerId) {
        // Recovering from another FutureBridge account: transfer PCD ownership back to the recoverer and kick the previous owner out!
        const conn = await pool.getConnection();
        try {
          await conn.beginTransaction();
          await conn.query('SET FOREIGN_KEY_CHECKS=0');
          const [recOld] = await conn.execute('SELECT pcd_id FROM fb_pcds WHERE player_id=? LIMIT 1', [recoveringPlayerId]);
          if (recOld.length) {
            await conn.execute('DELETE FROM fb_pcd_custom_entries WHERE pcd_id=?', [recOld[0].pcd_id]);
            await conn.execute('DELETE FROM fb_pcd_chest WHERE pcd_id=?', [recOld[0].pcd_id]);
            await conn.execute('DELETE FROM fb_pcds WHERE pcd_id=?', [recOld[0].pcd_id]);
          }
          await conn.execute("UPDATE fb_pcds SET player_id=?, pin_hash=NULL, status='active', unowned_delete_at_ms=NULL WHERE pcd_id=?", [recoveringPlayerId, matched.pcd_id]);
          await conn.execute('UPDATE fb_pcd_custom_entries SET player_id=? WHERE pcd_id=?', [recoveringPlayerId, matched.pcd_id]);
          await conn.execute('UPDATE fb_pcd_chest SET player_id=? WHERE pcd_id=?', [recoveringPlayerId, matched.pcd_id]);
          await conn.execute('DELETE FROM fb_pcd_members WHERE pcd_id=? AND player_id IN (?,?)', [matched.pcd_id, previousOwnerId, recoveringPlayerId]);
          const replacementPcdId = randomUUID();
          await conn.execute("INSERT INTO fb_pcds(pcd_id, player_id, status, revision, is_configured) VALUES (?,?,'active',0,0)", [replacementPcdId, previousOwnerId]);
          await conn.query('SET FOREIGN_KEY_CHECKS=1');
          await conn.commit();
        } catch (e) {
          try { await conn.query('SET FOREIGN_KEY_CHECKS=1'); } catch {}
          await conn.rollback();
          throw e;
        } finally { conn.release(); }
        targetPlayerId = recoveringPlayerId;
        kickedPreviousOwner = true;
      } else {
        // Fresh identity recovering original account: revoke old XUID/name bindings, relink to recoverer, invalidate stale sessions, clear old PIN!
        const relink = await recoverFreshIdentityBranch2Tx({
          pool,
          session: loaded.session,
          previousOwnerId,
          matchedPcdId: matched.pcd_id,
          serverId: b.serverId,
          enqueuePlayerKick,
          auditEvent
        });
        if (!relink.ok) return sendJson(res, relink.status, relink.body);
      }
      await auditEvent('pcd_recover', kickedPreviousOwner ? 'ownership_reclaimed' : 'ok', { playerId: targetPlayerId, pcdId: matched.pcd_id, serverId: b.serverId });
      return sendJson(res, 200, {
        status: 'recovered', playerId: targetPlayerId, pcdId: matched.pcd_id,
        kickedPreviousOwner, requiresNewPin: true
      });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }

  // Portals (5x7 quartz frame; target server chosen via form, no item frames!)
  if (req.method === 'GET' && url.pathname === '/v1/portals/targets') {
    const serverId = url.searchParams.get('serverId');
    if (!validId(serverId, 80)) return sendJson(res, 400, { error: 'Expected serverId' });
    if (!(await authorizeSpiServer(req, serverId))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
    await refreshOfflineServers();
    const [rows] = await pool.execute(
      "SELECT server_id AS serverId, display_name AS serverName, status, transfer_host AS transferHost, transfer_port AS transferPort FROM fb_sten_servers WHERE server_id<>? AND status NOT IN ('suspended','pending_approval') AND auth_token_hash IS NOT NULL ORDER BY display_name ASC",
      [serverId]
    );
    return sendJson(res, 200, { targets: rows });
  }
  if (req.method === 'POST' && url.pathname === '/v1/portals/activate') {
    try {
      const b = await readJson(req);
      if (!validId(b.serverId, 80) || !validId(b.targetServerId, 80) || typeof b.dimensionId !== 'string' || !Number.isInteger(b.originX) || !Number.isInteger(b.originY) || !Number.isInteger(b.originZ) || !['x', 'z'].includes(b.axis)) {
        return sendJson(res, 400, { error: 'Expected serverId, targetServerId, dimensionId, integer originX/Y/Z, and axis x|z' });
      }
      const dims = validatePortalDimensions(b.width, b.height);
      if (!dims.ok) {
        return sendJson(res, 400, { error: dims.error, message: dims.message });
      }
      if (b.serverId === b.targetServerId) {
        return sendJson(res, 400, { error: 'cannot_target_self', message: 'Select a different registered server as the portal destination.' });
      }
      if (!(await authorizeSpiServer(req, b.serverId))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      const [srvRows] = await pool.execute("SELECT server_id AS serverId, display_name AS serverName, transfer_host AS transferHost, transfer_port AS transferPort, status FROM fb_sten_servers WHERE server_id=? AND status NOT IN ('suspended','pending_approval') AND auth_token_hash IS NOT NULL LIMIT 1", [b.targetServerId]);
      if (!srvRows.length) return sendJson(res, 404, { error: 'target_server_not_found', message: 'Selected target server is not enrolled.' });

      const pairKey = portalPairKey(b.serverId, b.targetServerId);
      const colorKey = portalColorKey(pairKey);
      const [existing] = await pool.execute('SELECT portal_id, target_server_id FROM fb_portals WHERE server_id=? AND dimension_id=? AND origin_x=? AND origin_y=? AND origin_z=? LIMIT 1', [b.serverId, b.dimensionId, b.originX, b.originY, b.originZ]);
      const portalId = existing[0]?.portal_id || randomUUID();
      const previousTarget = existing[0]?.target_server_id || null;
      if (existing.length) {
        await pool.execute('UPDATE fb_portals SET pattern_key=?, axis=?, target_server_id=?, color_key=?, width=?, height=? WHERE portal_id=?', [pairKey, b.axis, b.targetServerId, colorKey, dims.width, dims.height, portalId]);
      } else {
        await pool.execute('INSERT INTO fb_portals(portal_id,pattern_key,server_id,dimension_id,origin_x,origin_y,origin_z,axis,width,height,color_key,active,target_server_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,0,?)', [portalId, pairKey, b.serverId, b.dimensionId, b.originX, b.originY, b.originZ, b.axis, dims.width, dims.height, colorKey, b.targetServerId]);
      }
      if (previousTarget && previousTarget !== b.targetServerId) {
        await recalculatePortalPair(b.serverId, previousTarget);
      }
      const outcome = await recalculatePortalPair(b.serverId, b.targetServerId);
      portalVersion++;
      await auditEvent('portal_activate', outcome.status, { serverId: b.serverId });
      return sendJson(res, 200, {
        status: outcome.status,
        portalId,
        pairKey,
        colorKey: outcome.colorKey,
        active: outcome.active,
        width: dims.width,
        height: dims.height,
        targetServer: srvRows[0]
      });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }
  if (req.method === 'POST' && url.pathname === '/v1/portals/lookup') {
    try {
      const b = await readJson(req);
      if (!validId(b.serverId, 80) || typeof b.dimensionId !== 'string' || !Number.isInteger(b.originX) || !Number.isInteger(b.originY) || !Number.isInteger(b.originZ)) {
        return sendJson(res, 400, { error: 'Expected serverId, dimensionId, originX/Y/Z' });
      }
      if (!(await authorizeSpiServer(req, b.serverId))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      const [rows] = await pool.execute('SELECT * FROM fb_portals WHERE server_id=? AND dimension_id=? AND origin_x=? AND origin_y=? AND origin_z=? LIMIT 1', [b.serverId, b.dimensionId, b.originX, b.originY, b.originZ]);
      if (!rows.length) return sendJson(res, 404, { error: 'portal_not_found' });
      const p = rows[0];
      const portalsOn = await getPortalsEnabled();
      const blockedPairs = await getPortalFlowBlocked();
      const flowBlocked = !portalsOn || blockedPairs.includes(p.pattern_key);
      let target = null;
      let targetEnrolled = false;
      if (p.target_server_id) {
        await refreshOfflineServers();
        const [srv] = await pool.execute('SELECT server_id AS serverId, display_name AS serverName, transfer_host AS transferHost, transfer_port AS transferPort, status, auth_token_hash FROM fb_sten_servers WHERE server_id=? LIMIT 1', [p.target_server_id]);
        if (srv.length) {
          targetEnrolled = isServerActivelyEnrolled(srv[0]);
          const { auth_token_hash: _ignored, ...safeTarget } = srv[0];
          target = safeTarget;
        }
      }
      return sendJson(res, 200, { portalId: p.portal_id, pairKey: p.pattern_key, colorKey: p.color_key, width: Number(p.width) || PORTAL_DEFAULT_WIDTH, height: Number(p.height) || PORTAL_DEFAULT_HEIGHT, active: !!p.active && !flowBlocked && targetEnrolled, flowBlocked, targetEnrolled, targetServer: target });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }
  if (req.method === 'POST' && url.pathname === '/v1/portals/unregister') {
    try {
      const b = await readJson(req);
      if (!validId(b.serverId, 80) || typeof b.dimensionId !== 'string' || !Number.isInteger(b.originX) || !Number.isInteger(b.originY) || !Number.isInteger(b.originZ)) {
        return sendJson(res, 400, { error: 'Expected serverId, dimensionId, originX/Y/Z' });
      }
      if (!(await authorizeSpiServer(req, b.serverId))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      const [rows] = await pool.execute('SELECT portal_id, target_server_id FROM fb_portals WHERE server_id=? AND dimension_id=? AND origin_x=? AND origin_y=? AND origin_z=? LIMIT 1', [b.serverId, b.dimensionId, b.originX, b.originY, b.originZ]);
      if (!rows.length) return sendJson(res, 200, { status: 'absent' });
      await pool.execute('DELETE FROM fb_portals WHERE portal_id=?', [rows[0].portal_id]);
      portalVersion++;
      const outcome = rows[0].target_server_id ? await recalculatePortalPair(b.serverId, rows[0].target_server_id) : { status: 'removed' };
      return sendJson(res, 200, { status: 'removed', pairStatus: outcome.status });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }
  if (req.method === 'GET' && url.pathname === '/v1/portals') {
    const serverId = url.searchParams.get('serverId');
    if (!validId(serverId, 80)) return sendJson(res, 400, { error: 'Expected serverId' });
    if (!(await authorizeSpiServer(req, serverId))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
    const [rows] = await pool.execute('SELECT portal_id AS portalId, pattern_key AS pairKey, dimension_id AS dimensionId, origin_x AS originX, origin_y AS originY, origin_z AS originZ, axis, width, height, color_key AS colorKey, active, target_server_id AS targetServerId FROM fb_portals WHERE server_id=?', [serverId]);
    const portalsEnabled = await getPortalsEnabled();
    const blockedPairs = await getPortalFlowBlocked();
    const targetIds = [...new Set(rows.map(r => r.targetServerId).filter(Boolean))];
    const enrolledServerIds = new Set();
    if (targetIds.length) {
      const placeholders = targetIds.map(() => '?').join(',');
      const [srvRows] = await pool.execute(
        `SELECT server_id, status, auth_token_hash FROM fb_sten_servers WHERE server_id IN (${placeholders})`,
        targetIds
      );
      for (const s of srvRows) {
        if (isServerActivelyEnrolled(s)) enrolledServerIds.add(s.server_id);
      }
    }
    const portals = evaluatePortalList(rows, { portalsEnabled, blockedPairs, enrolledServerIds });
    return sendJson(res, 200, { portals, portalVersion });
  }
  if (req.method === 'POST' && url.pathname === '/v1/portals/wake') {
    try {
      const b = await readJson(req);
      if (!validId(b.serverId, 80) || !validId(b.targetServerId, 80)) {
        return sendJson(res, 400, { error: 'Expected serverId and targetServerId' });
      }
      if (!(await authorizeSpiServer(req, b.serverId))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      const outcome = await wakeServerById(b.targetServerId, `portal:${b.serverId}`);
      if (outcome.error) return sendJson(res, outcome.error[0], outcome.error[1]);
      return sendJson(res, 200, outcome);
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }
  if (req.method === 'POST' && url.pathname === '/v1/portals/arrival') {
    try {
      const b = await readJson(req);
      if (!validId(b.serverId, 80) || !validId(b.targetServerId, 80) || !validUuid(b.playerId)) {
        return sendJson(res, 400, { error: 'Expected serverId, targetServerId, and playerId' });
      }
      if (!(await authorizeSpiServer(req, b.serverId))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      const [dest] = await pool.execute(
        'SELECT dimension_id, origin_x, origin_y, origin_z, axis, width, height FROM fb_portals WHERE server_id=? AND target_server_id=? AND active=1 ORDER BY updated_at DESC LIMIT 1',
        [b.targetServerId, b.serverId]
      );
      if (!dest.length) return sendJson(res, 200, { status: 'no_destination_portal', queued: false });
      const d = dest[0];
      const destWidth = Number(d.width) || PORTAL_DEFAULT_WIDTH;
      const destHeight = Number(d.height) || PORTAL_DEFAULT_HEIGHT;
      // 10-minute arrival window so Exaroton/auto-start servers finish booting before ticket expiry.
      const expiresAtMs = Date.now() + 10 * 60 * 1000;
      await pool.execute(
        `INSERT INTO fb_portal_arrivals(player_id, target_server_id, dimension_id, origin_x, origin_y, origin_z, axis, width, height, is_home_respawn, arrival_mode, target_player_name, expires_at_ms)
         VALUES (?,?,?,?,?,?,?,?,?,0,'portal',NULL,?)
         ON DUPLICATE KEY UPDATE
           target_server_id=VALUES(target_server_id),
           dimension_id=VALUES(dimension_id),
           origin_x=VALUES(origin_x),
           origin_y=VALUES(origin_y),
           origin_z=VALUES(origin_z),
           axis=VALUES(axis),
           width=VALUES(width),
           height=VALUES(height),
           is_home_respawn=0,
           arrival_mode='portal',
           target_player_name=NULL,
           expires_at_ms=VALUES(expires_at_ms)`,
        [b.playerId, b.targetServerId, d.dimension_id, d.origin_x, d.origin_y, d.origin_z, d.axis, destWidth, destHeight, expiresAtMs]
      );
      return sendJson(res, 200, {
        status: 'queued',
        queued: true,
        arrival: { dimensionId: d.dimension_id, originX: d.origin_x, originY: d.origin_y, originZ: d.origin_z, axis: d.axis, width: destWidth, height: destHeight },
        expiresAtMs
      });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }
  if (req.method === 'POST' && url.pathname === '/v1/player/home-respawn/queue') {
    try {
      const b = await readJson(req);
      if (!validId(b.serverId, 80) || !validUuid(b.playerId)) return sendJson(res, 400, { error: 'Expected serverId and playerId' });
      if (!(await authorizeSpiServer(req, b.serverId))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      const enabled = await getHomeRespawnEnabled();
      const home = await getHomeServer();
      if (!enabled || !home || !home.transferHost || !home.transferPort || home.serverId === b.serverId) {
        return sendJson(res, 200, { queued: false });
      }
      const expiresAtMs = Date.now() + 120000;
      await pool.execute(
        `INSERT INTO fb_portal_arrivals(player_id, target_server_id, dimension_id, origin_x, origin_y, origin_z, axis, width, height, is_home_respawn, expires_at_ms)
         VALUES (?,?,'minecraft:overworld',0,0,0,'x',4,5,1,?)
         ON DUPLICATE KEY UPDATE target_server_id=VALUES(target_server_id), dimension_id='minecraft:overworld', origin_x=0, origin_y=0, origin_z=0, axis='x', width=4, height=5, is_home_respawn=1, expires_at_ms=VALUES(expires_at_ms)`,
        [b.playerId, home.serverId, expiresAtMs]
      );
      return sendJson(res, 200, { queued: true, homeServer: home, expiresAtMs });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }
  // Cross-server /ctp transfer queue (supports @h home, @d portal drop-off, exact coords, or target player!)
  if (req.method === 'POST' && url.pathname === '/v1/ctp/request') {
    try {
      const b = await readJson(req);
      if (!validId(b.serverId, 80) || !validUuid(b.playerId)) return sendJson(res, 400, { error: 'Expected serverId and playerId' });
      if (!(await authorizeSpiServer(req, b.serverId))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      const rawTarget = String(b.targetServer || '').trim();
      let dest = null;
      if (!rawTarget || rawTarget.toLowerCase() === '@h') {
        dest = await getHomeServer();
      } else {
        const [srvRows] = await pool.execute(
          "SELECT server_id AS serverId, display_name AS serverName, status, transfer_host AS transferHost, transfer_port AS transferPort FROM fb_sten_servers WHERE (LOWER(server_id)=LOWER(?) OR LOWER(display_name)=LOWER(?)) AND status<>'suspended' LIMIT 1",
          [rawTarget, rawTarget]
        );
        dest = srvRows[0] || null;
      }
      if (!dest) return sendJson(res, 404, { error: 'target_server_not_found', message: 'Target server not found or not enrolled.' });
      if (!dest.transferHost || !dest.transferPort) return sendJson(res, 409, { error: 'missing_transfer_endpoint', message: 'Target server is missing its transfer host/port in /sten.' });

      let arrivalMode = ['portal', 'home', 'coords', 'player'].includes(b.arrivalMode) ? b.arrivalMode : 'portal';
      let dimId = typeof b.dimensionId === 'string' && b.dimensionId ? b.dimensionId.slice(0, 80) : 'minecraft:overworld';
      let ox = Number.isFinite(Number(b.x)) ? Math.round(Number(b.x)) : 0;
      let oy = Number.isFinite(Number(b.y)) ? Math.round(Number(b.y)) : 64;
      let oz = Number.isFinite(Number(b.z)) ? Math.round(Number(b.z)) : 0;
      let axis = 'x';
      let width = PORTAL_DEFAULT_WIDTH;
      let height = PORTAL_DEFAULT_HEIGHT;
      let targetPlayerName = typeof b.targetPlayerName === 'string' && b.targetPlayerName.trim() ? b.targetPlayerName.trim().slice(0, 64) : null;
      let isHomeRespawn = arrivalMode === 'home' ? 1 : 0;

      if (arrivalMode === 'portal') {
        const [destPortals] = await pool.execute(
          'SELECT dimension_id, origin_x, origin_y, origin_z, axis, width, height FROM fb_portals WHERE server_id=? ORDER BY (target_server_id=?) DESC, active DESC, created_at ASC LIMIT 1',
          [dest.serverId, b.serverId]
        );
        if (destPortals.length) {
          dimId = destPortals[0].dimension_id;
          ox = Number(destPortals[0].origin_x);
          oy = Number(destPortals[0].origin_y);
          oz = Number(destPortals[0].origin_z);
          axis = destPortals[0].axis || 'x';
          width = Number(destPortals[0].width) || PORTAL_DEFAULT_WIDTH;
          height = Number(destPortals[0].height) || PORTAL_DEFAULT_HEIGHT;
        } else {
          arrivalMode = 'home';
          isHomeRespawn = 1;
        }
      }
      const expiresAtMs = Date.now() + 120000;
      await pool.execute(
        `INSERT INTO fb_portal_arrivals(player_id, target_server_id, dimension_id, origin_x, origin_y, origin_z, axis, width, height, is_home_respawn, arrival_mode, target_player_name, expires_at_ms)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON DUPLICATE KEY UPDATE target_server_id=VALUES(target_server_id), dimension_id=VALUES(dimension_id), origin_x=VALUES(origin_x), origin_y=VALUES(origin_y), origin_z=VALUES(origin_z), axis=VALUES(axis), width=VALUES(width), height=VALUES(height), is_home_respawn=VALUES(is_home_respawn), arrival_mode=VALUES(arrival_mode), target_player_name=VALUES(target_player_name), expires_at_ms=VALUES(expires_at_ms)`,
        [b.playerId, dest.serverId, dimId, ox, oy, oz, axis, width, height, isHomeRespawn, arrivalMode, targetPlayerName, expiresAtMs]
      );
      return sendJson(res, 200, { queued: true, arrivalMode, targetServer: dest, expiresAtMs });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }
  if (req.method === 'POST' && url.pathname === '/v1/portals/arrival/consume') {
    try {
      const b = await readJson(req);
      if (!validId(b.serverId, 80) || !validUuid(b.playerId)) {
        return sendJson(res, 400, { error: 'Expected serverId and playerId' });
      }
      if (!(await authorizeSpiServer(req, b.serverId))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      const conn = await pool.getConnection();
      let arrival = null;
      try {
        await conn.beginTransaction();
        const [rows] = await conn.execute(
          'SELECT dimension_id, origin_x, origin_y, origin_z, axis, width, height, is_home_respawn, arrival_mode, target_player_name, expires_at_ms FROM fb_portal_arrivals WHERE player_id=? AND target_server_id=? FOR UPDATE',
          [b.playerId, b.serverId]
        );
        if (rows.length) {
          await conn.execute('DELETE FROM fb_portal_arrivals WHERE player_id=?', [b.playerId]);
          if (Number(rows[0].expires_at_ms) > Date.now()) {
            arrival = {
              dimensionId: rows[0].dimension_id,
              originX: Number(rows[0].origin_x),
              originY: Number(rows[0].origin_y),
              originZ: Number(rows[0].origin_z),
              axis: rows[0].axis,
              width: Number(rows[0].width) || PORTAL_DEFAULT_WIDTH,
              height: Number(rows[0].height) || PORTAL_DEFAULT_HEIGHT,
              isHomeRespawn: !!rows[0].is_home_respawn,
              arrivalMode: rows[0].arrival_mode || (rows[0].is_home_respawn ? 'home' : 'portal'),
              targetPlayerName: rows[0].target_player_name || null
            };
          }
        }
        await conn.commit();
      } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
      return sendJson(res, 200, { arrival });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }

  // Batch presence heartbeat (1 call per server instead of 1 call per player!)
  if (req.method === 'POST' && url.pathname === '/v1/presence/batch') {
    try {
      const b = await readJson(req);
      if (!validId(b.serverId, 80) || !Array.isArray(b.playerIds)) {
        return sendJson(res, 400, { error: 'Expected serverId and playerIds array' });
      }
      if (!(await authorizeSpiServer(req, b.serverId))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      const ids = b.playerIds.filter(id => validUuid(id)).slice(0, 200);
      for (const pid of ids) {
        await pool.execute(
          "INSERT INTO fb_presence(player_id, current_server_id, last_server_id, state, last_seen_at) VALUES (?,?,?,'active',CURRENT_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE current_server_id=VALUES(current_server_id), last_server_id=VALUES(last_server_id), state='active', last_seen_at=CURRENT_TIMESTAMP(3)",
          [pid, b.serverId, b.serverId]
        );
      }
      return sendJson(res, 200, { status: 'updated', count: ids.length, pendingKicks: getPendingKicksForServer(b.serverId, ids) });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }

  // Cross-Server Messaging (in-memory ephemeral ring buffer — zero DB churn, auto-evicts old messages like MC chat!)
  if (req.method === 'POST' && url.pathname === '/v1/chat/send') {
    try {
      const b = await readJson(req);
      if (!validId(b.serverId, 80) || !validUuid(b.playerId) || typeof b.message !== 'string') {
        return sendJson(res, 400, { error: 'Expected serverId, playerId, and message' });
      }
      if (!(await authorizeSpiServer(req, b.serverId))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      if (!(await getCrossMessagingEnabled())) {
        return sendJson(res, 200, { status: 'server_disabled', deliveredServers: [] });
      }
      const isDeath = b.kind === 'death';
      const msg = b.message.trim().slice(0, 250);
      if (!msg) return sendJson(res, 400, { error: 'empty_message' });
      const [prof] = await pool.execute('SELECT cross_messaging, fb_username FROM fb_ppi WHERE player_id=? LIMIT 1', [b.playerId]);
      if (!isDeath && (!prof.length || !prof[0].cross_messaging)) {
        return sendJson(res, 200, { status: 'local_only', deliveredServers: [] });
      }
      const [partners] = await pool.execute(
        'SELECT DISTINCT target_server_id FROM fb_portals WHERE server_id=? AND active=1 AND target_server_id IS NOT NULL',
        [b.serverId]
      );
      if (!partners.length) return sendJson(res, 200, { status: 'no_connected_servers', deliveredServers: [] });
      const senderDisplay = String((prof[0] && prof[0].fb_username) || b.senderDisplay || 'Player').trim().slice(0, 64) || 'Player';
      const now = Date.now();
      pruneChatRing(now);
      const deliveredServers = [];
      const deathKey = isDeath && typeof b.deathKey === 'string' && /^fb\.death\.[a-z0-9_.]+$/i.test(b.deathKey) ? b.deathKey : null;
      const deathArgs = isDeath && Array.isArray(b.deathArgs) ? b.deathArgs.slice(0, 4).map(x => String(x ?? '').slice(0, 64)) : [];
      for (const row of partners) {
        chatSeq++;
        chatRing.push({
          msgId: chatSeq,
          sourceServerId: b.serverId,
          targetServerId: row.target_server_id,
          senderDisplay,
          message: msg,
          kind: isDeath ? 'death' : 'chat',
          ...(deathKey ? { deathKey, deathArgs } : {}),
          createdAtMs: now
        });
        deliveredServers.push(row.target_server_id);
      }
      pruneChatRing(now);
      return sendJson(res, 201, { status: 'sent', deliveredServers, lastId: chatSeq });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }
  if (req.method === 'GET' && url.pathname === '/v1/chat/poll') {
    const serverId = url.searchParams.get('serverId');
    const afterId = Math.max(0, Number(url.searchParams.get('afterId') || 0));
    if (!validId(serverId, 80)) return sendJson(res, 400, { error: 'Expected serverId' });
    if (!(await authorizeSpiServer(req, serverId))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
    pruneChatRing();
    if (afterId === 0) {
      return sendJson(res, 200, { messages: [], lastId: chatSeq });
    }
    const messages = chatRing.filter(m => (m.targetServerId === serverId || m.targetServerId === '*') && m.msgId > afterId).slice(0, 50);
    return sendJson(res, 200, { messages, lastId: chatSeq });
  }

  // Extended Player-State Snapshots
  if (req.method === 'POST' && url.pathname === '/v1/state/save') {
    try {
      if (!(await authorizeAnySpiServer(req))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      const b = await readJson(req);
      if (hasXuidField(b)) return sendJson(res, 400, { error: 'xuid_not_supported' });
      if (!validUuid(b.playerId) || !validId(b.sourceServer, 80) || typeof b.operationId !== 'string' || !/^[a-zA-Z0-9_-]{1,120}$/.test(b.operationId)) {
        return sendJson(res, 400, { error: 'Expected playerId, sourceServer, and operationId' });
      }
      const playerId = await resolvePlayerKey(b.playerId);
      if (!playerId) return sendJson(res, 404, { error: 'PPI player identity not found' });
      if (!(await hasCurrentConsent(playerId))) return await consentRequiredResponse(res);
      const effective = await resolveEffectivePcd(playerId);
      const globalState = stripRawPlayerName(b.globalState && typeof b.globalState === 'object' ? b.globalState : {});
      const serverState = stripRawPlayerName(b.serverState && typeof b.serverState === 'object' ? b.serverState : null);
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        const [existing] = await conn.execute('SELECT snapshot_id FROM fb_state_snapshots WHERE player_id=? AND operation_id=? LIMIT 1', [playerId, b.operationId]);
        if (existing.length) { await conn.commit(); return sendJson(res, 200, { status: 'already-saved', snapshotId: existing[0].snapshot_id, playerId, pcdId: effective.pcdId }); }
        await conn.execute('UPDATE fb_state_snapshots SET is_latest=0 WHERE player_id=? AND is_latest=1', [playerId]);
        const snapshotId = randomUUID();
        await conn.execute('INSERT INTO fb_state_snapshots(snapshot_id, player_id, pcd_id, source_server, schema_version, operation_id, state_json, is_latest) VALUES (?,?,?,?,3,?,?,1)', [snapshotId, playerId, effective.pcdId, b.sourceServer, b.operationId, JSON.stringify(globalState)]);
        if (serverState) {
          await conn.execute('INSERT INTO fb_server_state(player_id, server_id, state_json) VALUES (?,?,?) ON DUPLICATE KEY UPDATE state_json=VALUES(state_json)', [playerId, b.sourceServer, JSON.stringify(serverState)]);
        }
        await conn.commit();
        return sendJson(res, 201, { status: 'saved', snapshotId, playerId, pcdId: effective.pcdId, schemaVersion: 3 });
      } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }
  if (req.method === 'GET' && url.pathname === '/v1/state/latest') {
    if (!(await authorizeAnySpiServer(req))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
    const playerId = url.searchParams.get('playerId');
    const serverId = url.searchParams.get('serverId');
    if (!validUuid(playerId) || (serverId && !validId(serverId, 80))) return sendJson(res, 400, { error: 'Expected valid playerId' });
    if (!(await hasCurrentConsent(playerId))) return await consentRequiredResponse(res);
    const [snaps] = await pool.execute('SELECT snapshot_id AS snapshotId, pcd_id AS pcdId, source_server AS sourceServer, schema_version AS schemaVersion, state_json AS state, created_at AS createdAt FROM fb_state_snapshots WHERE player_id=? AND is_latest=1 LIMIT 1', [playerId]);
    const [srvRows] = serverId ? await pool.execute('SELECT server_id AS serverId, state_json AS state, updated_at AS updatedAt FROM fb_server_state WHERE player_id=? AND server_id=? LIMIT 1', [playerId, serverId]) : [[]];
    const parseJson = v => (typeof v === 'string' ? JSON.parse(v) : v);
    return sendJson(res, 200, { playerId, snapshot: snaps[0] ? { ...snaps[0], state: parseJson(snaps[0].state) } : null, serverState: srvRows[0] ? { ...srvRows[0], state: parseJson(srvRows[0].state) } : null });
  }

  // Presence
  if (req.method === 'POST' && url.pathname === '/v1/presence/heartbeat') {
    try {
      const b = await readJson(req);
      if (hasXuidField(b)) return sendJson(res, 400, { error: 'xuid_not_supported' });
      if (!validUuid(b.playerId) || !validId(b.serverId, 80) || !['active', 'inactive'].includes(b.state)) return sendJson(res, 400, { error: 'Expected playerId, serverId, state' });
      if (!(await authorizeSpiServer(req, b.serverId))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      const playerId = await resolvePlayerKey(b.playerId);
      if (!playerId) return sendJson(res, 404, { error: 'PPI player identity not found' });
      if (b.state === 'active') {
        await pool.execute(
          `INSERT INTO fb_presence(player_id,current_server_id,last_server_id,state,last_joined_at,last_seen_at,last_left_at)
           VALUES (?,?,?,'active',CURRENT_TIMESTAMP(3),CURRENT_TIMESTAMP(3),NULL)
           ON DUPLICATE KEY UPDATE
             last_joined_at = IF(state='inactive' OR current_server_id IS NULL OR current_server_id<>VALUES(current_server_id), CURRENT_TIMESTAMP(3), last_joined_at),
             current_server_id = VALUES(current_server_id), last_server_id = VALUES(last_server_id), state='active', last_seen_at=CURRENT_TIMESTAMP(3)`,
          [playerId, b.serverId, b.serverId]
        );
      } else {
        const lastPos = normalizeLastPosition(b.lastPosition);
        if (lastPos) {
          await pool.execute("UPDATE fb_presence SET state='inactive', last_server_id=COALESCE(current_server_id, last_server_id), last_position_json=?, current_server_id=NULL, last_left_at=CURRENT_TIMESTAMP(3), last_seen_at=CURRENT_TIMESTAMP(3) WHERE player_id=? AND (current_server_id=? OR current_server_id IS NULL)", [JSON.stringify(lastPos), playerId, b.serverId]);
        } else {
          await pool.execute("UPDATE fb_presence SET state='inactive', last_server_id=COALESCE(current_server_id, last_server_id), current_server_id=NULL, last_left_at=CURRENT_TIMESTAMP(3), last_seen_at=CURRENT_TIMESTAMP(3) WHERE player_id=? AND current_server_id=?", [playerId, b.serverId]);
        }
      }
      return sendJson(res, 200, { ...(await getPresence(playerId)), freezeStatus: await getPlayerFreezeStatus(playerId), blockInfo: await getPlayerBlockForServer(playerId, b.serverId) });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }
  const presenceMatch = url.pathname.match(/^\/v1\/presence\/([a-f0-9-]{36})$/i);
  if (req.method === 'GET' && presenceMatch) {
    if (!(await authorizeAnySpiServer(req))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
    const playerId = await resolvePlayerKey(presenceMatch[1]);
    if (!playerId) return sendJson(res, 404, { error: 'PPI player identity not found' });
    return sendJson(res, 200, await getPresence(playerId));
  }

  // Dedicated PCD inspection + PEN routes
  const playerPcdMatch = url.pathname.match(/^\/v1\/pen\/players\/([a-f0-9-]{36})\/pcd$/i);
  if (req.method === 'GET' && playerPcdMatch) {
    if (!(await authorizeAnySpiServer(req))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
    const playerId = await resolvePlayerKey(playerPcdMatch[1]);
    if (!playerId) return sendJson(res, 404, { error: 'Player profile not found' });
    if (!(await hasCurrentConsent(playerId))) return sendJson(res, 428, { error: 'mandatory_consent_required' });
    return sendJson(res, 200, await getChest(playerId));
  }
  const pcdMatch = url.pathname.match(/^\/v1\/pcds\/([a-f0-9-]{36})$/i);
  if (req.method === 'GET' && pcdMatch) {
    if (!(await authorizeAnySpiServer(req))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
    const [pcdRows] = await pool.execute('SELECT player_id FROM fb_pcds WHERE pcd_id=? LIMIT 1', [pcdMatch[1]]);
    if (!pcdRows.length) return sendJson(res, 404, { error: 'PCD not found' });
    if (!(await hasCurrentConsent(pcdRows[0].player_id))) return sendJson(res, 428, { error: 'mandatory_consent_required' });
    return sendJson(res, 200, await getChest(pcdRows[0].player_id));
  }
  const profileMatch = url.pathname.match(/^\/v1\/pen\/players\/([a-f0-9-]{36})$/i);
  if (req.method === 'GET' && profileMatch) {
    if (!(await authorizeAnySpiServer(req))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
    const [profiles] = await pool.execute('SELECT player_id AS playerId,display_name AS displayName,fb_username AS fbUsername,auto_if_sync AS autoIfSync,status,created_at AS createdAt,updated_at AS updatedAt FROM fb_ppi WHERE player_id=?', [profileMatch[1]]);
    if (!profiles.length) return sendJson(res, 404, { error: 'Player profile not found' });
    if (!(await hasCurrentConsent(profileMatch[1]))) return sendJson(res, 428, { error: 'mandatory_consent_required' });
    const [identities] = await pool.execute('SELECT provider,subject,display_name AS displayName,server_id AS serverId,updated_at AS updatedAt FROM fb_identities WHERE player_id=?', [profileMatch[1]]);
    const pcd = await ensurePlayerPcd(profileMatch[1]);
    return sendJson(res, 200, { ...profiles[0], autoIfSync: !!profiles[0].autoIfSync, pcdId: pcd.pcdId, presence: await getPresence(profileMatch[1]), identities });
  }
  if (req.method === 'GET' && url.pathname === '/v1/pen/identity/resolve') {
    if (!(await authorizeAnySpiServer(req))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
    const provider = url.searchParams.get('provider'); const subject = url.searchParams.get('subject');
    if (!provider || !subject) return sendJson(res, 400, { error: 'Expected provider and subject' });
    if (provider === 'minecraft-xuid') return sendJson(res, 410, { error: 'xuid_identity_retired' });
    if (provider === 'minecraft-xuid-hmac' && !/^[a-f0-9]{64}$/.test(subject)) {
      return sendJson(res, 400, { error: 'invalid_xuid_hmac_subject' });
    }
    const [rows] = await pool.execute('SELECT p.player_id AS playerId,p.display_name AS displayName,p.status,i.provider,i.subject,i.server_id AS serverId FROM fb_identities i JOIN fb_ppi p ON p.player_id=i.player_id WHERE i.provider=? AND i.subject=?', [provider, subject]);
    if (!rows.length) return sendJson(res, 404, { error: 'Identity association not found' });
    if (!(await hasCurrentConsent(rows[0].playerId))) return sendJson(res, 428, { error: 'mandatory_consent_required' });
    return sendJson(res, 200, rows[0]);
  }

  // /stendashboard summary + endpoint configuration
  if (req.method === 'GET' && url.pathname === '/v1/stendashboard/summary') {
    const serverId = url.searchParams.get('serverId');
    if (!validId(serverId, 80)) return sendJson(res, 400, { error: 'Expected serverId' });
    if (!authorized(req, STEN_ADMIN_TOKEN) && !(await authorizeSpiServer(req, serverId))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
    await refreshOfflineServers();
    const [servers] = await pool.query('SELECT server_id AS serverId, display_name AS serverName, status, transfer_host AS transferHost, transfer_port AS transferPort, server_provider AS serverProvider, mc_version AS mcVersion, is_home_server AS isHomeServer, last_seen_at AS lastSeenAt FROM fb_sten_servers ORDER BY server_id');
    const [activePlayers] = await pool.query("SELECT COUNT(*) AS c FROM fb_presence WHERE state='active'");
    const [activePortals] = await pool.query('SELECT COUNT(*) AS c FROM fb_portals WHERE active=1');
    const mappedServers = servers.map(s => ({ ...s, isHomeServer: !!s.isHomeServer }));
    const selfServer = mappedServers.find(s => s.serverId === serverId) || null;
    const homeServer = mappedServers.find(s => s.isHomeServer) || null;
    const forceAutoIfSync = await getForceAutoIfSync();
    const sharedPcdEnabled = await getSharedPcdEnabled();
    const homeRespawnEnabled = await getHomeRespawnEnabled();
    const homeJoinOnly = await getHomeJoinOnly();
    const lastSessionJoin = await getLastSessionJoin();
    const forceNewcomersHome = await getForceNewcomersHome();
    const difficulty = await getDifficulty();
    const portalsEnabled = await getPortalsEnabled();
    const worldSync = await getWorldSyncConfig();
    const experimentalFeatures = await getExperimentalFeatures();
    return sendJson(res, 200, {
      apiVersion: API_VERSION, apiName: CONFIG.apiName,
      features: { allowList: CONFIG.allowList, customConsents: CONFIG.customConsents, forceAutoIfSync, sharedPcdEnabled, homeRespawnEnabled, homeJoinOnly, lastSessionJoin, forceNewcomersHome, difficulty, portalsEnabled, worldSync, experimentalFeatures, offlineTimeoutSeconds: Math.ceil(SERVER_OFFLINE_TIMEOUT_MS / 1000) },
      selfServer, homeServer, servers: mappedServers, activePlayerCount: Number(activePlayers[0].c), activePortalCount: Number(activePortals[0].c)
    });
  }
  if (req.method === 'POST' && url.pathname === '/v1/sten/servers/endpoint') {
    try {
      const b = await readJson(req);
      if (!validId(b.serverId, 80) || typeof b.transferHost !== 'string' || !b.transferHost.trim() || !Number.isInteger(b.transferPort) || b.transferPort < 1 || b.transferPort > 65535) {
        return sendJson(res, 400, { error: 'Expected serverId, transferHost, and integer transferPort (1-65535)' });
      }
      if (!authorized(req, STEN_ADMIN_TOKEN) && !(await authorizeSpiServer(req, b.serverId))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      await pool.execute('UPDATE fb_sten_servers SET transfer_host=?, transfer_port=? WHERE server_id=?', [b.transferHost.trim(), b.transferPort, b.serverId]);
      return sendJson(res, 200, { status: 'updated', serverId: b.serverId, transferHost: b.transferHost.trim(), transferPort: b.transferPort });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }
  if (req.method === 'POST' && url.pathname === '/v1/sten/servers/home') {
    try {
      const b = await readJson(req);
      if (!validId(b.serverId, 80) || typeof b.isHomeServer !== 'boolean') return sendJson(res, 400, { error: 'Expected serverId and boolean isHomeServer' });
      if (!authorized(req, STEN_ADMIN_TOKEN) && !(await authorizeSpiServer(req, b.serverId))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      const home = await setHomeServer(b.isHomeServer ? b.serverId : null);
      await auditEvent(b.isHomeServer ? 'spi_set_home_server' : 'spi_unset_home_server', b.serverId, { serverId: b.serverId });
      return sendJson(res, 200, { status: 'updated', homeServer: home, isHomeServer: b.isHomeServer });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }
  if (req.method === 'POST' && url.pathname === '/v1/sten/settings/home-respawn') {
    try {
      const b = await readJson(req);
      if (!validId(b.serverId, 80) || typeof b.enabled !== 'boolean') return sendJson(res, 400, { error: 'Expected serverId and boolean enabled' });
      if (!authorized(req, STEN_ADMIN_TOKEN) && !(await authorizeSpiServer(req, b.serverId))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      await setSetting('home_respawn_enabled', b.enabled);
      await auditEvent('sten_home_respawn_toggle', b.enabled ? 'enabled' : 'disabled', { serverId: b.serverId });
      return sendJson(res, 200, { status: 'updated', homeRespawnEnabled: b.enabled });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }
  if (req.method === 'POST' && url.pathname === '/v1/sten/settings/home-join-only') {
    try {
      const b = await readJson(req);
      if (!validId(b.serverId, 80) || typeof b.enabled !== 'boolean') return sendJson(res, 400, { error: 'Expected serverId and boolean enabled' });
      if (!authorized(req, STEN_ADMIN_TOKEN) && !(await authorizeSpiServer(req, b.serverId))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      const homeJoinOnly = await setHomeJoinOnlySetting(b.enabled);
      await auditEvent('sten_home_join_only_toggle', homeJoinOnly ? 'enabled' : 'disabled', { serverId: b.serverId });
      return sendJson(res, 200, { status: 'updated', homeJoinOnly, lastSessionJoin: await getLastSessionJoin() });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }
  if (req.method === 'POST' && url.pathname === '/v1/sten/settings/last-session-join') {
    try {
      const b = await readJson(req);
      if (!validId(b.serverId, 80) || typeof b.enabled !== 'boolean') return sendJson(res, 400, { error: 'Expected serverId and boolean enabled' });
      if (!authorized(req, STEN_ADMIN_TOKEN) && !(await authorizeSpiServer(req, b.serverId))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      const lastSessionJoin = await setLastSessionJoinSetting(b.enabled);
      await auditEvent('sten_last_session_join_toggle', lastSessionJoin ? 'enabled' : 'disabled', { serverId: b.serverId });
      return sendJson(res, 200, { status: 'updated', lastSessionJoin, homeJoinOnly: await getHomeJoinOnly() });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }
  if (req.method === 'POST' && url.pathname === '/v1/sten/settings/force-newcomers-home') {
    try {
      const b = await readJson(req);
      if (!validId(b.serverId, 80) || typeof b.enabled !== 'boolean') return sendJson(res, 400, { error: 'Expected serverId and boolean enabled' });
      if (!authorized(req, STEN_ADMIN_TOKEN) && !(await authorizeSpiServer(req, b.serverId))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      await setSetting('force_newcomers_home', b.enabled);
      await auditEvent('sten_force_newcomers_home_toggle', b.enabled ? 'enabled' : 'disabled', { serverId: b.serverId });
      return sendJson(res, 200, { status: 'updated', forceNewcomersHome: b.enabled });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }
  // Last Session Join redirect: queues arrival ticket on player's last_server_id (never same-server or newcomer!)
  if (req.method === 'POST' && url.pathname === '/v1/last-session/redirect') {
    try {
      const b = await readJson(req);
      if (!validId(b.serverId, 80) || !validUuid(b.playerId)) return sendJson(res, 400, { error: 'Expected serverId and playerId' });
      if (!(await authorizeSpiServer(req, b.serverId))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      const lastSessionJoin = await getLastSessionJoin();
      const forceNewcomersHome = await getForceNewcomersHome();
      const homeServer = await getHomeServer();
      const presence = await getPresence(b.playerId);
      const targetId = presence?.lastServerId || null;
      let targetServer = null;
      if (lastSessionJoin && targetId && targetId !== b.serverId) {
        await refreshOfflineServers();
        const [srvRows] = await pool.execute('SELECT server_id AS serverId, display_name AS serverName, status, auth_token_hash, transfer_host AS transferHost, transfer_port AS transferPort FROM fb_sten_servers WHERE server_id=? LIMIT 1', [targetId]);
        targetServer = srvRows[0] || null;
      }
      const decision = evaluateLastSessionRedirect({
        serverId: b.serverId,
        lastSessionJoin,
        forceNewcomersHome,
        presence,
        targetServer,
        homeServer
      });
      if (!decision.shouldQueueArrival) {
        return sendJson(res, decision.status, decision.body);
      }
      const srv = decision.server;
      const pos = normalizeLastPosition(presence.lastPosition);
      if (pos) {
        // Round Y upward on fractional heights (slabs/stairs/jumps) so players never land planted inside the ground.
        const safeOriginY = Math.ceil(pos.y - 0.01);
        await pool.execute(
          `INSERT INTO fb_portal_arrivals(player_id, target_server_id, dimension_id, origin_x, origin_y, origin_z, axis, width, height, is_home_respawn, arrival_mode, target_player_name, expires_at_ms)
           VALUES (?,?,?,?,?,?,'x',4,5,0,'coords',NULL,?)
           ON DUPLICATE KEY UPDATE target_server_id=VALUES(target_server_id), dimension_id=VALUES(dimension_id), origin_x=VALUES(origin_x), origin_y=VALUES(origin_y), origin_z=VALUES(origin_z), width=4, height=5, is_home_respawn=0, arrival_mode='coords', target_player_name=NULL, expires_at_ms=VALUES(expires_at_ms)`,
          [b.playerId, srv.serverId, pos.dimensionId, Math.floor(pos.x), safeOriginY, Math.floor(pos.z), Date.now() + 90 * 1000]
        );
      } else {
        await pool.execute(
          `INSERT INTO fb_portal_arrivals(player_id, target_server_id, dimension_id, origin_x, origin_y, origin_z, axis, width, height, is_home_respawn, arrival_mode, target_player_name, expires_at_ms)
           VALUES (?,?,'minecraft:overworld',0,0,0,'x',4,5,0,'home',NULL,?)
           ON DUPLICATE KEY UPDATE target_server_id=VALUES(target_server_id), width=4, height=5, is_home_respawn=0, arrival_mode='home', target_player_name=NULL, expires_at_ms=VALUES(expires_at_ms)`,
          [b.playerId, srv.serverId, Date.now() + 90 * 1000]
        );
      }
      return sendJson(res, 200, {
        redirect: true,
        serverId: srv.serverId,
        serverName: srv.serverName,
        transferHost: srv.transferHost,
        transferPort: Number(srv.transferPort),
        lastPosition: pos
      });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }
  if (req.method === 'POST' && url.pathname === '/v1/sten/settings/difficulty') {
    try {
      const b = await readJson(req);
      const diff = String(b.difficulty || '').toLowerCase();
      if (!validId(b.serverId, 80) || !VALID_DIFFICULTIES.has(diff)) return sendJson(res, 400, { error: 'Expected serverId and difficulty peaceful|easy|normal|hard' });
      if (!authorized(req, STEN_ADMIN_TOKEN) && !(await authorizeSpiServer(req, b.serverId))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      await setSetting('difficulty', diff);
      await auditEvent('sten_difficulty_set', diff, { serverId: b.serverId });
      return sendJson(res, 200, { status: 'updated', difficulty: diff });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }
  if (req.method === 'POST' && url.pathname === '/v1/sten/settings/world-sync') {
    try {
      const b = await readJson(req);
      if (!validId(b.serverId, 80)) return sendJson(res, 400, { error: 'Expected serverId' });
      if (!authorized(req, STEN_ADMIN_TOKEN) && !(await authorizeSpiServer(req, b.serverId))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      const worldSync = await setWorldSyncConfig(b);
      await auditEvent('sten_world_sync_update', worldSync.enabled ? 'enabled' : 'disabled', { serverId: b.serverId });
      return sendJson(res, 200, { status: 'updated', worldSync });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }
  if (req.method === 'POST' && url.pathname === '/v1/sten/settings/experimental') {
    try {
      const b = await readJson(req);
      const hasServerId = b.serverId !== undefined && b.serverId !== null && b.serverId !== '';
      if (hasServerId && !validId(b.serverId, 80)) return sendJson(res, 400, { error: 'invalid_server_id', message: 'serverId must be a valid identifier.' });
      const serverId = hasServerId ? String(b.serverId).trim() : null;
      const isAdmin = authorized(req, STEN_ADMIN_TOKEN);
      if (!isAdmin && !(serverId && await authorizeSpiServer(req, serverId))) {
        return sendJson(res, 401, { error: 'spi_server_auth_failed' });
      }
      const result = await setExperimentalFeatures(b.features);
      if (!result.ok) {
        return sendJson(res, 400, { error: result.error, feature: result.feature || null, message: result.message });
      }
      await auditEvent('experimental_feature_updated', formatExperimentalAuditOutcome(result.features), { serverId });
      return sendJson(res, 200, { status: 'updated', features: result.features });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }

  // Master Ender Chest (temporarily disabled for Open Beta; DB table preserved for post-Beta re-enable)
  const secMatch = url.pathname.match(/^\/v1\/(?:master|super)-ender-chest\/([a-f0-9-]{36})(?:\/(open|close))?$/i);
  if (secMatch) {
    if (!MASTER_ENDER_CHEST_ENABLED) {
      return sendJson(res, 403, { error: 'master_ender_chest_disabled', message: 'Master Ender Chest is temporarily disabled for Open Beta.' });
    }
    const caller = await authorizeAnySpiServer(req);
    if (!caller) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
    const playerId = await resolvePlayerKey(secMatch[1]);
    const subAction = secMatch[2] || '';
    if (!playerId) return sendJson(res, 404, { error: 'ppi_required', message: 'An active PPI is required to use the Master Ender Chest.' });
    if (!(await hasCurrentConsent(playerId))) return await consentRequiredResponse(res);
    const parseSecItems = (raw) => {
      if (!raw) return [];
      const arr = typeof raw === 'string' ? JSON.parse(raw || '[]') : raw;
      return Array.isArray(arr) ? arr : [];
    };
    const sanitizeSecItems = (arr) => arr.slice(0, 54).map(it => stripRawPlayerName(it)).filter(it => it && typeof it.typeId === 'string' && Number.isInteger(it.amount) && it.amount >= 1 && it.amount <= 64);
    const LEASE_MS = 45 * 1000;

    if (req.method === 'GET' && !subAction) {
      const [rows] = await pool.execute('SELECT items_json, revision, lock_server_id, lock_expires_ms FROM fb_super_ender_chest WHERE player_id=? LIMIT 1', [playerId]);
      const items = rows.length ? parseSecItems(rows[0].items_json) : [];
      const locked = !!(rows[0]?.lock_expires_ms && Number(rows[0].lock_expires_ms) > Date.now());
      return sendJson(res, 200, { playerId, items, revision: rows.length ? Number(rows[0].revision) : 0, locked, lockServerId: locked ? rows[0].lock_server_id : null });
    }
    if (req.method === 'POST' && subAction === 'open') {
      const freeze = await getPlayerFreezeStatus(playerId);
      if (freeze.frozen) return sendJson(res, 423, { error: 'account_frozen', message: 'Your profile or cloud is frozen.' });
      const now = Date.now();
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        await conn.execute('INSERT IGNORE INTO fb_super_ender_chest(player_id, items_json, revision) VALUES (?, \'[]\', 0)', [playerId]);
        const [rows] = await conn.execute('SELECT items_json, revision, lock_server_id, lock_token, lock_expires_ms FROM fb_super_ender_chest WHERE player_id=? FOR UPDATE', [playerId]);
        const row = rows[0];
        if (row.lock_token && Number(row.lock_expires_ms) > now && row.lock_server_id && row.lock_server_id !== caller.serverId) {
          await conn.rollback();
          return sendJson(res, 409, { error: 'chest_locked_elsewhere', message: `Your Master Ender Chest is currently open on ${row.lock_server_id}.` });
        }
        const lockToken = randomUUID();
        const expiresAt = now + LEASE_MS;
        await conn.execute('UPDATE fb_super_ender_chest SET lock_server_id=?, lock_token=?, lock_expires_ms=? WHERE player_id=?', [caller.serverId || 'unknown', lockToken, expiresAt, playerId]);
        await conn.commit();
        return sendJson(res, 200, { status: 'opened', playerId, items: parseSecItems(row.items_json), revision: Number(row.revision || 0), lockToken, expiresAt });
      } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
    }
    if (req.method === 'PUT' && !subAction) {
      const b = await readJson(req);
      if (!Array.isArray(b.items)) return sendJson(res, 400, { error: 'Expected items array' });
      if (b.items.length > 54) return sendJson(res, 400, { error: 'Master Ender Chest holds up to 54 stacks' });
      const freeze = await getPlayerFreezeStatus(playerId);
      if (freeze.frozen) return sendJson(res, 423, { error: 'account_frozen', message: 'Your profile or cloud is frozen.' });
      const cleaned = sanitizeSecItems(b.items);
      const now = Date.now();
      const [rows] = await pool.execute('SELECT lock_token, lock_expires_ms FROM fb_super_ender_chest WHERE player_id=? LIMIT 1', [playerId]);
      if (rows.length && rows[0].lock_token && Number(rows[0].lock_expires_ms) > now && b.lockToken && rows[0].lock_token !== b.lockToken) {
        return sendJson(res, 409, { error: 'lock_mismatch', message: 'Chest lease expired or owned by another session.' });
      }
      const nextExp = b.lockToken ? now + LEASE_MS : null;
      await pool.execute(
        `INSERT INTO fb_super_ender_chest(player_id, items_json, revision, lock_server_id, lock_token, lock_expires_ms) VALUES (?,?,1,?,?,?)
         ON DUPLICATE KEY UPDATE items_json=VALUES(items_json), revision=revision+1, lock_expires_ms=COALESCE(VALUES(lock_expires_ms), lock_expires_ms)`,
        [playerId, JSON.stringify(cleaned), caller.serverId || 'unknown', b.lockToken || null, nextExp]
      );
      const [after] = await pool.execute('SELECT revision FROM fb_super_ender_chest WHERE player_id=? LIMIT 1', [playerId]);
      return sendJson(res, 200, { status: 'saved', playerId, count: cleaned.length, revision: Number(after[0]?.revision || 1) });
    }
    if (req.method === 'POST' && subAction === 'close') {
      const b = await readJson(req).catch(() => ({}));
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        const [rows] = await conn.execute('SELECT lock_token FROM fb_super_ender_chest WHERE player_id=? FOR UPDATE', [playerId]);
        if (rows.length && rows[0].lock_token && b.lockToken && rows[0].lock_token !== b.lockToken) {
          await conn.rollback();
          return sendJson(res, 409, { error: 'lock_mismatch' });
        }
        if (Array.isArray(b.items)) {
          const cleaned = sanitizeSecItems(b.items);
          await conn.execute('UPDATE fb_super_ender_chest SET items_json=?, revision=revision+1, lock_server_id=NULL, lock_token=NULL, lock_expires_ms=NULL WHERE player_id=?', [JSON.stringify(cleaned), playerId]);
        } else {
          await conn.execute('UPDATE fb_super_ender_chest SET lock_server_id=NULL, lock_token=NULL, lock_expires_ms=NULL WHERE player_id=?', [playerId]);
        }
        await conn.commit();
        return sendJson(res, 200, { status: 'closed', playerId });
      } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
    }
  }

  // FB122526-1226: Ownership PCD API (/v1/pcd/ownership/*) & 2-Phase Entity Transfer API (/v1/entities/*)
  if (await entityRoutes.handleEntityAndOwnershipRoute(req, res, url)) return;

  // SPI enrollment & heartbeats
  // S-to-A Setup: Server submits a registration request (auto-approves if allowlist ON & listed; else 5-min pending request)
  if (req.method === 'POST' && url.pathname === '/v1/spi/request') {
    try {
      const ipScope = `spi_req:${String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim().slice(0, 64)}`;
      const limit = await checkRateLimit(ipScope);
      if (!limit.allowed) {
        return sendJson(res, 429, { error: 'rate_limited', retryAfterSeconds: limit.retryAfterSeconds, message: 'Too many SPI enrollment requests. Please wait.' });
      }
      await recordRateLimitFailure(ipScope);
      const b = await readJson(req);
      if (!validId(b.serverId, 80) || typeof b.serverName !== 'string' || !b.serverName.trim()) {
        return sendJson(res, 400, { error: 'invalid_spi_profile', message: 'Valid Server ID and Display Name are required.' });
      }
      const serverId = b.serverId.trim();
      const serverName = b.serverName.trim().slice(0, 120);
      const provider = typeof b.serverProvider === 'string' && b.serverProvider.trim() ? b.serverProvider.trim().slice(0, 80) : null;
      const mcVersion = typeof b.mcVersion === 'string' && b.mcVersion.trim() ? b.mcVersion.trim().slice(0, 40) : null;
      const wantHome = b.isHomeServer === true;

      // Always reject explicitly blocklisted servers.
      const blocklist = await getServerBlocklist();
      if (blocklist.includes(serverId)) {
        return sendJson(res, 403, { error: 'server_blocked', message: `Server "${serverId}" is blocked by the API administrator.` });
      }
      const [existing] = await pool.execute('SELECT status FROM fb_sten_servers WHERE server_id=? LIMIT 1', [serverId]);
      if (existing.length && existing[0].status === 'suspended') {
        return sendJson(res, 403, { error: 'server_suspended', message: 'This server is suspended.' });
      }

      // Auto-approve ONLY when allowlist is enabled AND this serverId is explicitly allowlisted.
      const allowlistEnabled = await getAllowlistEnabled();
      const allowlist = allowlistEnabled ? await getServerAllowlist() : [];
      if (allowlistEnabled && allowlist.includes(serverId)) {
        const serverToken = randomBytes(32).toString('base64url');
        await pool.execute(
          "INSERT INTO fb_sten_servers(server_id,display_name,status,endpoint,metadata,server_provider,mc_version,auth_token_hash,approval_token_hash,last_seen_at) VALUES (?,?,'registered',NULL,NULL,?,?,?,NULL,NULL) ON DUPLICATE KEY UPDATE display_name=VALUES(display_name),status='registered',server_provider=COALESCE(VALUES(server_provider),server_provider),mc_version=COALESCE(VALUES(mc_version),mc_version),auth_token_hash=VALUES(auth_token_hash),approval_token_hash=NULL,updated_at=CURRENT_TIMESTAMP(3)",
          [serverId, serverName, provider, mcVersion, sha256(serverToken)]
        );
        const [homeCheck] = await pool.query('SELECT COUNT(*) AS c FROM fb_sten_servers WHERE is_home_server=1');
        const autoHome = wantHome || Number(homeCheck[0]?.c || 0) === 0;
        if (autoHome) await setHomeServer(serverId);
        await pool.execute('DELETE FROM fb_spi_requests WHERE server_id=?', [serverId]);
        await auditEvent('spi_stoa_auto_approved', 'allowlist', { serverId });
        return sendJson(res, 201, {
          status: 'approved',
          autoApproved: true,
          serverId,
          serverName,
          serverProvider: provider,
          mcVersion,
          isHomeServer: autoHome,
          apiName: CONFIG.apiName,
          serverToken
        });
      }

      // Purge expired pending requests and replace any prior pending request for this serverId.
      const now = Date.now();
      await pool.execute("DELETE FROM fb_spi_requests WHERE status='pending' AND expires_at_ms<=?", [now]);
      await pool.execute("DELETE FROM fb_spi_requests WHERE server_id=? AND status='pending'", [serverId]);
      const requestId = randomUUID();
      const pollToken = randomBytes(24).toString('base64url');
      const expiresAtMs = now + SPI_REQUEST_TTL_MS;
      await pool.execute(
        "INSERT INTO fb_spi_requests(request_id,server_id,display_name,server_provider,mc_version,is_home_server,poll_token_hash,status,expires_at_ms) VALUES (?,?,?,?,?,?,?,'pending',?)",
        [requestId, serverId, serverName, provider, mcVersion, wantHome ? 1 : 0, sha256(pollToken), expiresAtMs]
      );
      await auditEvent('spi_stoa_requested', 'pending', { serverId });
      return sendJson(res, 202, {
        status: 'pending_approval',
        requestId,
        pollToken,
        expiresAtMs,
        ttlSeconds: 300,
        serverId,
        serverName,
        message: 'Request submitted. Approve it in the Web Dashboard (SPI -> Requests) or terminal within 5 minutes.'
      });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: 'spi_request_failed', message: e.message }); }
  }

  // S-to-A Polling: returns pending | approved (delivers serverToken once & deletes request) | declined | expired
  if (req.method === 'POST' && url.pathname === '/v1/spi/request/status') {
    try {
      const ipScope = `spi_poll:${String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim().slice(0, 64)}`;
      const limit = await checkRateLimit(ipScope);
      if (!limit.allowed) {
        return sendJson(res, 429, { error: 'rate_limited', retryAfterSeconds: limit.retryAfterSeconds });
      }
      const b = await readJson(req);
      if (!validUuid(b.requestId) || typeof b.pollToken !== 'string' || !b.pollToken) {
        await recordRateLimitFailure(ipScope);
        return sendJson(res, 400, { error: 'Expected requestId and pollToken' });
      }
      const [rows] = await pool.execute(
        'SELECT request_id, server_id, display_name, server_provider, mc_version, is_home_server, poll_token_hash, issued_token_enc, status, expires_at_ms FROM fb_spi_requests WHERE request_id=? LIMIT 1',
        [b.requestId]
      );
      if (!rows.length) {
        await recordRateLimitFailure(ipScope);
        return sendJson(res, 404, { status: 'expired', error: 'request_not_found' });
      }
      const row = rows[0];
      if (!safeTokenEqual(sha256(b.pollToken), String(row.poll_token_hash))) {
        await recordRateLimitFailure(ipScope);
        return sendJson(res, 401, { error: 'invalid_poll_token' });
      }
      const now = Date.now();
      if (row.status === 'pending' && Number(row.expires_at_ms) <= now) {
        await pool.execute('DELETE FROM fb_spi_requests WHERE request_id=?', [row.request_id]);
        return sendJson(res, 200, { status: 'expired', serverId: row.server_id });
      }
      if (row.status === 'pending') {
        return sendJson(res, 200, { status: 'pending', serverId: row.server_id, expiresAtMs: Number(row.expires_at_ms), remainingSeconds: Math.max(0, Math.ceil((Number(row.expires_at_ms) - now) / 1000)) });
      }
      if (row.status === 'declined') {
        await pool.execute('DELETE FROM fb_spi_requests WHERE request_id=?', [row.request_id]);
        return sendJson(res, 200, { status: 'declined', serverId: row.server_id });
      }
      if (row.status === 'approved' && row.issued_token_enc) {
        const serverToken = decryptExportToken(row.issued_token_enc);
        await pool.execute('DELETE FROM fb_spi_requests WHERE request_id=?', [row.request_id]);
        if (!serverToken) return sendJson(res, 500, { status: 'expired', error: 'token_decrypt_failed' });
        return sendJson(res, 200, {
          status: 'approved',
          serverId: row.server_id,
          serverName: row.display_name,
          serverProvider: row.server_provider || '',
          mcVersion: row.mc_version || '',
          isHomeServer: !!row.is_home_server,
          apiName: CONFIG.apiName,
          serverToken
        });
      }
      await pool.execute('DELETE FROM fb_spi_requests WHERE request_id=?', [row.request_id]);
      return sendJson(res, 200, { status: 'expired', serverId: row.server_id });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: 'spi_request_status_failed' }); }
  }

  // A-to-S Setup: Redeem a pre-created SPI enrollment token (NO time limit; deletes token once redeemed!)
  if (req.method === 'POST' && url.pathname === '/v1/spi/enroll-with-token') {
    try {
      const ipScope = `spi_enroll:${String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim().slice(0, 64)}`;
      const limit = await checkRateLimit(ipScope);
      if (!limit.allowed) {
        return sendJson(res, 429, { error: 'rate_limited', retryAfterSeconds: limit.retryAfterSeconds, message: 'Too many invalid enrollment token attempts. Please wait.' });
      }
      const b = await readJson(req);
      const code = String(b.enrollmentToken || '').trim();
      if (!code || code.length < 6) {
        await recordRateLimitFailure(ipScope);
        return sendJson(res, 400, { error: 'invalid_token', message: 'A valid enrollment token is required.' });
      }
      const [rows] = await pool.execute(
        "SELECT server_id, display_name, server_provider, mc_version, is_home_server, status FROM fb_sten_servers WHERE status='pending_approval' AND approval_token_hash=? LIMIT 1",
        [sha256(code)]
      );
      if (!rows.length) {
        await recordRateLimitFailure(ipScope);
        return sendJson(res, 404, { error: 'token_not_found', message: 'Enrollment token is invalid or has already been redeemed.' });
      }
      await clearRateLimit(ipScope);
      const srv = rows[0];
      const blocklist = await getServerBlocklist();
      if (blocklist.includes(srv.server_id)) {
        return sendJson(res, 403, { error: 'server_blocked', message: `Server "${srv.server_id}" is blocklisted.` });
      }
      const serverToken = randomBytes(32).toString('base64url');
      // Delete approval_token_hash immediately so the token can NEVER be viewed or reused again.
      await pool.execute(
        "UPDATE fb_sten_servers SET status='online', auth_token_hash=?, approval_token_hash=NULL, last_seen_at=CURRENT_TIMESTAMP(3) WHERE server_id=?",
        [sha256(serverToken), srv.server_id]
      );
      const [homeCheck] = await pool.query('SELECT COUNT(*) AS c FROM fb_sten_servers WHERE is_home_server=1');
      const autoHome = !!srv.is_home_server || Number(homeCheck[0]?.c || 0) === 0;
      if (autoHome) await setHomeServer(srv.server_id);
      await auditEvent('spi_atos_enrolled', 'ok', { serverId: srv.server_id });
      return sendJson(res, 200, {
        status: 'registered',
        serverId: srv.server_id,
        serverName: srv.display_name,
        serverProvider: srv.server_provider || '',
        mcVersion: srv.mc_version || '',
        isHomeServer: autoHome,
        apiName: CONFIG.apiName,
        serverToken,
        tokenConsumed: true
      });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: 'spi_enroll_token_failed' }); }
  }

  if (req.method === 'POST' && url.pathname === '/v1/spi/register') {
    if (!SPI_ENROLLMENT_TOKEN) return sendJson(res, 503, { error: 'spi_enrollment_disabled' });
    try {
      const b = await readJson(req);
      if (!validId(b.serverId, 80) || typeof b.serverName !== 'string' || !b.serverName.trim() || typeof b.enrollmentToken !== 'string') {
        return sendJson(res, 400, { error: 'invalid_spi_profile' });
      }
      if (!safeTokenEqual(b.enrollmentToken, SPI_ENROLLMENT_TOKEN)) return sendJson(res, 401, { error: 'spi_enrollment_auth_failed' });
      const policy = await checkServerRegistrationPolicy(b.serverId);
      if (!policy.allowed) return sendJson(res, 403, { error: policy.error, message: policy.message });
      const [existing] = await pool.execute('SELECT status FROM fb_sten_servers WHERE server_id=? LIMIT 1', [b.serverId]);
      if (existing.length && existing[0].status === 'suspended') return sendJson(res, 403, { error: 'server_suspended' });
      if (existing.length && existing[0].status === 'pending_approval') {
        return sendJson(res, 409, { error: 'pending_approval', message: 'This server was pre-created in the dashboard and awaits operator approval with its approval code.' });
      }
      const provider = typeof b.serverProvider === 'string' && b.serverProvider.trim() ? b.serverProvider.trim().slice(0, 80) : null;
      const mcVersion = typeof b.mcVersion === 'string' && b.mcVersion.trim() ? b.mcVersion.trim().slice(0, 40) : null;
      const serverToken = randomBytes(32).toString('base64url');
      await pool.execute(
        "INSERT INTO fb_sten_servers(server_id,display_name,status,endpoint,metadata,server_provider,mc_version,auth_token_hash,last_seen_at) VALUES (?,?,'registered',NULL,NULL,?,?,?,NULL) ON DUPLICATE KEY UPDATE display_name=VALUES(display_name),status='registered',server_provider=COALESCE(VALUES(server_provider),server_provider),mc_version=COALESCE(VALUES(mc_version),mc_version),auth_token_hash=VALUES(auth_token_hash),updated_at=CURRENT_TIMESTAMP(3)",
        [b.serverId, b.serverName.trim(), provider, mcVersion, sha256(serverToken)]
      );
      const [homeCheck] = await pool.query('SELECT COUNT(*) AS c FROM fb_sten_servers WHERE is_home_server=1');
      const autoHome = b.isHomeServer === true || Number(homeCheck[0]?.c || 0) === 0;
      if (autoHome) await setHomeServer(b.serverId);
      console.log(`[SPI] Server enrolled: serverId=${b.serverId} home=${autoHome}`);
      return sendJson(res, 201, { status: 'registered', serverId: b.serverId, serverName: b.serverName.trim(), isHomeServer: autoHome, apiName: CONFIG.apiName, serverToken, tokenIssuedOnce: true });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: 'spi_registration_failed' }); }
  }
  // Check & approve manually pre-created SPI server registrations (one-time approval code required!)
  if (req.method === 'GET' && url.pathname.match(/^\/v1\/spi\/servers\/([a-zA-Z0-9_-]{1,80})\/pending-approval$/)) {
    const serverId = url.pathname.split('/')[4];
    const [rows] = await pool.execute('SELECT server_id AS serverId, display_name AS serverName, server_provider AS serverProvider, mc_version AS mcVersion, status FROM fb_sten_servers WHERE server_id=? LIMIT 1', [serverId]);
    if (!rows.length || rows[0].status !== 'pending_approval') return sendJson(res, 200, { pending: false });
    return sendJson(res, 200, { pending: true, ...rows[0] });
  }
  if (req.method === 'POST' && url.pathname === '/v1/spi/approve') {
    try {
      const b = await readJson(req);
      if (!validId(b.serverId, 80) || typeof b.approve !== 'boolean') return sendJson(res, 400, { error: 'Expected serverId and boolean approve' });
      const [rows] = await pool.execute('SELECT server_id, display_name, status, approval_token_hash FROM fb_sten_servers WHERE server_id=? LIMIT 1', [b.serverId]);
      if (!rows.length || rows[0].status !== 'pending_approval') return sendJson(res, 404, { error: 'no_pending_approval' });
      if (!b.approve) {
        await pool.execute("UPDATE fb_sten_servers SET status='offline', approval_token_hash=NULL WHERE server_id=?", [b.serverId]);
        await deactivatePortalsForServer(b.serverId);
        await auditEvent('spi_manual_approval_declined', 'declined', { serverId: b.serverId });
        return sendJson(res, 200, { status: 'declined', serverId: b.serverId });
      }
      const code = String(b.approvalCode || '').trim();
      if (!code || !rows[0].approval_token_hash || !safeTokenEqual(sha256(code), String(rows[0].approval_token_hash))) {
        return sendJson(res, 401, { error: 'invalid_approval_code', message: 'Approval code did not match.' });
      }
      const policy = await checkServerRegistrationPolicy(b.serverId);
      if (!policy.allowed) return sendJson(res, 403, { error: policy.error, message: policy.message });
      const serverToken = randomBytes(32).toString('base64url');
      await pool.execute(
        "UPDATE fb_sten_servers SET status='online', auth_token_hash=?, approval_token_hash=NULL, last_seen_at=CURRENT_TIMESTAMP(3) WHERE server_id=?",
        [sha256(serverToken), b.serverId]
      );
      const [homeCheck2] = await pool.query('SELECT COUNT(*) AS c FROM fb_sten_servers WHERE is_home_server=1');
      const autoHome2 = b.isHomeServer === true || Number(homeCheck2[0]?.c || 0) === 0;
      if (autoHome2) await setHomeServer(b.serverId);
      await auditEvent('spi_manual_approval_granted', 'approved', { serverId: b.serverId });
      return sendJson(res, 200, { status: 'approved', serverId: b.serverId, serverName: rows[0].display_name, isHomeServer: autoHome2, apiName: CONFIG.apiName, serverToken, tokenIssuedOnce: true });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }
  const spiServerMatch = url.pathname.match(/^\/v1\/spi\/servers\/([a-zA-Z0-9_-]{1,80})(?:\/(heartbeat))?$/);
  if (spiServerMatch && req.method === 'POST' && spiServerMatch[2] === 'heartbeat') {
    const serverId = spiServerMatch[1];
    if (!(await authorizeSpiServer(req, serverId))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
    const b = await readJson(req).catch(() => ({}));
    const provider = typeof b?.serverProvider === 'string' && b.serverProvider.trim() ? b.serverProvider.trim().slice(0, 80) : null;
    const mcVersion = typeof b?.mcVersion === 'string' && b.mcVersion.trim() ? b.mcVersion.trim().slice(0, 40) : null;
    await pool.execute(
      "UPDATE fb_sten_servers SET status='online',last_seen_at=CURRENT_TIMESTAMP(3),server_provider=COALESCE(?,server_provider),mc_version=COALESCE(?,mc_version) WHERE server_id=? AND status<>'suspended'",
      [provider, mcVersion, serverId]
    );
    return sendJson(res, 200, {
      status: 'online', serverId, apiName: CONFIG.apiName,
      forceAutoIfSync: await getForceAutoIfSync(),
      sharedPcdEnabled: await getSharedPcdEnabled(),
      crossMessagingEnabled: await getCrossMessagingEnabled(),
      panicMode: await getPanicMode(),
      lockdownMode: await getLockdownMode(),
      lastChatId: chatSeq,
      portalVersion,
      homeRespawnEnabled: await getHomeRespawnEnabled(),
      homeJoinOnly: await getHomeJoinOnly(),
      lastSessionJoin: await getLastSessionJoin(),
      forceNewcomersHome: await getForceNewcomersHome(),
      difficulty: await getDifficulty(),
      portalsEnabled: await getPortalsEnabled(),
      worldSync: await getWorldSyncConfig(),
      experimentalFeatures: await getExperimentalFeatures(),
      entropySeed: randomBytes(32).toString('hex'),
      homeServer: await getHomeServer(),
      pendingKicks: getPendingKicksForServer(serverId),
      frozenPlayerIds: await getFrozenPlayerIds(),
      blockedPlayers: await getBlockedPlayersForServer(serverId),
      ...(await (async () => {
        const ep = await getEntityTransferPolicy();
        const pairOverridesForServer = {};
        for (const [k, v] of Object.entries(ep.pairOverrides || {})) {
          if (k.includes(serverId)) pairOverridesForServer[k] = v;
        }
        const [pendingPortalRows] = await pool.execute(
          "SELECT target_portal_id AS portalId, COUNT(*) AS count FROM fb_entity_transfers WHERE target_server_id=? AND status='pending' AND expires_at_ms>? GROUP BY target_portal_id",
          [serverId, Date.now()]
        );
        return {
          entityTransferPolicy: {
            enabled: ep.enabled,
            mode: ep.mode,
            allowHostileMobs: ep.allowHostileMobs,
            allowCustomNamespaceEntities: ep.allowCustomNamespaceEntities,
            maxBatchSize: ep.maxBatchSize,
            claimLeaseMs: ep.claimLeaseMs,
            denylist: ep.denylist,
            allowlist: ep.allowlist,
            pairOverridesForServer
          },
          pendingEntityPortals: pendingPortalRows.map(r => ({ portalId: r.portalId, count: Number(r.count || 0) }))
        };
      })())
    });
  }
  if (spiServerMatch && req.method === 'GET' && !spiServerMatch[2]) {
    const serverId = spiServerMatch[1];
    if (!(await authorizeSpiServer(req, serverId))) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
    await refreshOfflineServers();
    const [rows] = await pool.execute('SELECT server_id AS serverId,display_name AS serverName,status,endpoint,transfer_host AS transferHost,transfer_port AS transferPort,server_provider AS serverProvider,mc_version AS mcVersion,metadata,last_seen_at AS lastSeenAt,created_at AS createdAt FROM fb_sten_servers WHERE server_id=?', [serverId]);
    if (!rows.length) return sendJson(res, 404, { error: 'spi_server_not_found' });
    if (typeof rows[0].metadata === 'string') rows[0].metadata = JSON.parse(rows[0].metadata || 'null');
    return sendJson(res, 200, { ...rows[0], apiName: CONFIG.apiName, forceAutoIfSync: await getForceAutoIfSync(), sharedPcdEnabled: await getSharedPcdEnabled(), panicMode: await getPanicMode(), lockdownMode: await getLockdownMode() });
  }

  // STEN routes
  if (req.method === 'GET' && url.pathname === '/v1/sten/servers') {
    await refreshOfflineServers();
    const [rows] = await pool.query('SELECT server_id AS serverId,display_name AS displayName,status,endpoint,transfer_host AS transferHost,transfer_port AS transferPort,metadata,last_seen_at AS lastSeenAt,created_at AS createdAt FROM fb_sten_servers ORDER BY server_id');
    return sendJson(res, 200, { servers: rows.map(r => ({ ...r, metadata: typeof r.metadata === 'string' ? JSON.parse(r.metadata || 'null') : r.metadata })) });
  }
  if (req.method === 'POST' && url.pathname === '/v1/sten/servers/register') {
    if (!authorized(req, STEN_ADMIN_TOKEN)) return sendJson(res, 401, { error: 'STEN admin auth failed' });
    try {
      const b = await readJson(req);
      if (!validId(b.serverId, 80) || typeof b.displayName !== 'string' || !b.displayName.trim()) return sendJson(res, 400, { error: 'Expected serverId and displayName' });
      if (CONFIG.allowList && !isServerAllowed(b.serverId)) return sendJson(res, 403, { error: 'server_not_allowlisted' });
      const metadata = b.metadata && typeof b.metadata === 'object' && !Array.isArray(b.metadata) ? JSON.stringify(b.metadata) : null;
      await pool.execute("INSERT INTO fb_sten_servers(server_id,display_name,status,endpoint,metadata,last_seen_at) VALUES (?,?,'registered',?,?,NULL) ON DUPLICATE KEY UPDATE display_name=VALUES(display_name),endpoint=VALUES(endpoint),metadata=VALUES(metadata),updated_at=CURRENT_TIMESTAMP(3)", [b.serverId, b.displayName.trim(), typeof b.endpoint === 'string' ? b.endpoint.slice(0, 255) : null, metadata]);
      return sendJson(res, 201, { status: 'registered', serverId: b.serverId });
    } catch (e) { return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); }
  }

  // Custom PCD Chest Entries (FB122426-1131 / Issue #7) — personal own.pcdId scope only.
  // Matched BEFORE vanilla chestMatch so /v1/chests/:playerId/custom* never collides.
  const customChestBaseMatch = url.pathname.match(/^\/v1\/chests\/([^/]+)\/custom(?:\/(.*))?$/);
  if (customChestBaseMatch) {
    const safeDecode = seg => {
      try { return { ok: true, value: decodeURIComponent(seg) }; } catch { return { ok: false }; }
    };
    const keyDecoded = safeDecode(customChestBaseMatch[1]);
    if (!keyDecoded.ok) return sendJson(res, 400, { error: 'invalid_path_encoding' });
    const key = keyDecoded.value;
    const tail = customChestBaseMatch[2] || '';
    const rawSegs = tail ? tail.split('/') : [];
    const decodedSegs = [];
    for (const seg of rawSegs) {
      const d = safeDecode(seg);
      if (!d.ok) return sendJson(res, 400, { error: 'invalid_path_encoding' });
      decodedSegs.push(d.value);
    }

    const isList = req.method === 'GET' && decodedSegs.length === 0;
    const isBatch = req.method === 'POST' && decodedSegs.length === 1 && decodedSegs[0] === 'batch';
    const isClaimAction = req.method === 'POST' && decodedSegs.length === 2 && ['claim', 'complete', 'release'].includes(decodedSegs[1]);
    const isPut = req.method === 'PUT' && decodedSegs.length === 2;
    const isDelete = req.method === 'DELETE' && decodedSegs.length === 2;
    if (!isList && !isBatch && !isClaimAction && !isPut && !isDelete) {
      return sendJson(res, 404, { error: 'Not found' });
    }
    const isRelease = isClaimAction && decodedSegs[1] === 'release';

    // Phase 1: STEN auth & global fail-closed dual gate (outside PEN tx).
    const caller = await authorizeAnySpiServer(req);
    if (!caller) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
    const sourceServer = caller.serverId || 'admin';
    if (/^\d{5,20}$/.test(key)) return sendJson(res, 400, { error: 'xuid_not_supported' });

    const expFeatures = await getExperimentalFeatures();
    const policy = await getCustomPcdPolicy();
    if (!isRelease && !isCustomPcdFeatureActive(expFeatures, policy)) {
      if (expFeatures.customPcdEntries !== true) {
        return sendJson(res, 403, {
          error: 'experimental_feature_disabled',
          feature: 'customPcdEntries',
          message: 'Custom PCD Entries are disabled under Experimental Features.'
        });
      }
      return sendJson(res, 403, {
        error: 'custom_pcd_disabled',
        message: 'Custom PCD Entries policy is disabled.'
      });
    }

    if (!isList) {
      if (await getLockdownMode()) {
        return sendJson(res, 423, { error: 'lockdown_active', message: 'FutureBridge is currently in Lockdown Mode for security.' });
      }
      const gFreezes = await adminOps.getFreezeMap();
      if (gFreezes.PCD || gFreezes.PPI) {
        return sendJson(res, 423, { error: 'pcd_or_ppi_frozen', message: 'Your PPI or PCD is currently frozen by an administrator.' });
      }
    }

    // Phase 2: PEN identity/consent pre-check (outside PEN tx).
    const playerId = await resolvePlayerKey(key);
    if (!playerId) return sendJson(res, 404, { error: 'ppi_not_found', message: 'PPI player identity not found' });
    if (!(await hasCurrentConsent(playerId))) return await consentRequiredResponse(res);

    const parsePayloadJson = v => (typeof v === 'string' ? JSON.parse(v) : v);
    const readCustomBody = async (maxBytes) => {
      try {
        return { ok: true, body: await readJson(req, { maxBytes }) };
      } catch (e) {
        if (e && e.code === 'PAYLOAD_TOO_LARGE') {
          sendJson(res, 413, { error: 'payload_too_large', message: 'Request body exceeds maximum allowed size.' });
          return { ok: false };
        }
        sendJson(res, 400, { error: 'invalid_json', message: 'Invalid JSON request body.' });
        return { ok: false };
      }
    };

    const getPenConn = () => (pool.penPool || pool).getConnection();

    // A. GET /v1/chests/:playerId/custom[?namespace=<ns>]
    if (isList) {
      const nsFilterRaw = url.searchParams.get('namespace');
      let nsFilter = null;
      if (nsFilterRaw !== null) {
        const vNs = validateNamespace(nsFilterRaw);
        if (!vNs.ok) return sendJson(res, 400, { error: vNs.error, message: vNs.message });
        if (!isNamespaceAllowed(vNs.value, policy)) {
          await auditEvent('custom_pcd_namespace_denied', vNs.value, { playerId, serverId: caller.serverId || null });
          return sendJson(res, 403, { error: 'namespace_not_allowed', namespace: vNs.value });
        }
        nsFilter = vNs.value;
      }
      const own = await ensurePlayerPcd(playerId);
      const [pcdRows] = await (pool.penPool || pool).execute('SELECT revision FROM fb_pcds WHERE pcd_id=? LIMIT 1', [own.pcdId]);
      const querySql = nsFilter
        ? 'SELECT entry_id, namespace, entry_key, schema_version, delivery_mode, payload_json, payload_bytes, payload_sha256, source_server, sync_origin, claim_token, claim_expires_ms, revision, updated_at FROM fb_pcd_custom_entries WHERE pcd_id=? AND frozen=0 AND namespace=? ORDER BY namespace ASC, entry_key ASC'
        : 'SELECT entry_id, namespace, entry_key, schema_version, delivery_mode, payload_json, payload_bytes, payload_sha256, source_server, sync_origin, claim_token, claim_expires_ms, revision, updated_at FROM fb_pcd_custom_entries WHERE pcd_id=? AND frozen=0 ORDER BY namespace ASC, entry_key ASC';
      const queryParams = nsFilter ? [own.pcdId, nsFilter] : [own.pcdId];
      const [rows] = await (pool.penPool || pool).execute(querySql, queryParams);
      const now = Date.now();
      const entries = [];
      for (const row of rows) {
        if (!isNamespaceAllowed(row.namespace, policy)) continue;
        entries.push({
          entryId: row.entry_id,
          namespace: row.namespace,
          key: row.entry_key,
          schemaVersion: Number(row.schema_version),
          deliveryMode: row.delivery_mode,
          payload: parsePayloadJson(row.payload_json),
          payloadBytes: Number(row.payload_bytes),
          payloadSha256: row.payload_sha256,
          sourceServer: row.source_server,
          syncOrigin: row.sync_origin,
          revision: Number(row.revision),
          claimed: Boolean(row.claim_token && Number(row.claim_expires_ms) > now),
          updatedAt: row.updated_at
        });
      }
      return sendJson(res, 200, {
        playerId,
        pcdId: own.pcdId,
        revision: Number(pcdRows[0]?.revision || 0),
        entries
      });
    }

    // B. PUT /v1/chests/:playerId/custom/:namespace/:key
    if (isPut) {
      const vNs = validateNamespace(decodedSegs[0]);
      if (!vNs.ok) return sendJson(res, 400, { error: vNs.error, message: vNs.message });
      const vKey = validateEntryKey(decodedSegs[1]);
      if (!vKey.ok) return sendJson(res, 400, { error: vKey.error, message: vKey.message });
      if (!isNamespaceAllowed(vNs.value, policy)) {
        await auditEvent('custom_pcd_namespace_denied', vNs.value, { playerId, serverId: caller.serverId || null });
        return sendJson(res, 403, { error: 'namespace_not_allowed', namespace: vNs.value });
      }
      const parsed = await readCustomBody(MAX_SINGLE_BODY_BYTES);
      if (!parsed.ok) return;
      const b = parsed.body;
      if (!b || typeof b !== 'object' || Array.isArray(b)) {
        return sendJson(res, 400, { error: 'invalid_json', message: 'Request body must be a JSON object.' });
      }
      const vMode = validateDeliveryMode(b.deliveryMode);
      if (!vMode.ok) return sendJson(res, 400, { error: vMode.error, message: vMode.message });
      const vVer = validateSchemaVersion(b.schemaVersion);
      if (!vVer.ok) return sendJson(res, 400, { error: vVer.error, message: vVer.message });
      const vOrigin = validateSyncOrigin(b.syncOrigin);
      if (!vOrigin.ok) return sendJson(res, 400, { error: vOrigin.error, message: vOrigin.message });
      const vExpRev = validateExpectedRevision(b.expectedRevision);
      if (!vExpRev.ok) return sendJson(res, 400, { error: vExpRev.error, message: vExpRev.message });
      const vPayload = validateAndCanonicalizePayload(b.payload, policy.maxEntryBytes);
      if (!vPayload.ok) {
        const status = vPayload.error === 'payload_too_large' ? 413 : 400;
        return sendJson(res, status, {
          error: vPayload.error,
          message: vPayload.message,
          ...(vPayload.payloadBytes !== undefined ? { payloadBytes: vPayload.payloadBytes, maxEntryBytes: vPayload.maxEntryBytes } : {})
        });
      }
      const rl = customPcdRateLimiter.consume(sourceServer, playerId, vNs.value, 1);
      if (!rl.allowed) {
        return sendJson(res, 429, { error: 'rate_limited', namespace: vNs.value, retryAfterSeconds: rl.retryAfterSeconds }, { 'Retry-After': String(rl.retryAfterSeconds) });
      }

      const outcome = await runWithDeadlockRetry(async () => {
        const penConn = await getPenConn();
        try {
          await penConn.beginTransaction();
          const own = await ensurePlayerPcd(playerId, penConn);
          const [pcdRows] = await penConn.execute('SELECT pcd_id, frozen, revision FROM fb_pcds WHERE pcd_id=? FOR UPDATE', [own.pcdId]);
          const [ppiRows] = await penConn.execute('SELECT frozen FROM fb_ppi WHERE player_id=? LIMIT 1', [playerId]);
          if (ppiRows[0]?.frozen || pcdRows[0]?.frozen) {
            await penConn.rollback();
            return { status: 423, body: { error: 'pcd_or_ppi_frozen', message: 'Your PPI or PCD is currently frozen by an administrator.' } };
          }
          const now = Date.now();
          const [existingRows] = await penConn.execute(
            'SELECT entry_id, payload_bytes, frozen, revision, delivery_mode, claim_token, claim_expires_ms FROM fb_pcd_custom_entries WHERE pcd_id=? AND namespace=? AND entry_key=? FOR UPDATE',
            [own.pcdId, vNs.value, vKey.value]
          );
          const existing = existingRows[0] || null;
          if (existing) {
            if (existing.frozen) {
              await penConn.rollback();
              return { status: 423, body: { error: 'entry_frozen', message: 'This custom PCD entry is frozen by an administrator.' } };
            }
            if (existing.delivery_mode === 'consume_once' && existing.claim_token && Number(existing.claim_expires_ms) > now) {
              await penConn.rollback();
              return { status: 409, body: { error: 'entry_claimed', expiresAt: Number(existing.claim_expires_ms) } };
            }
            if (vExpRev.value !== undefined && Number(existing.revision) !== vExpRev.value) {
              await penConn.rollback();
              return { status: 409, body: { error: 'revision_conflict', currentRevision: Number(existing.revision) } };
            }
          } else if (vExpRev.value !== undefined && vExpRev.value > 0) {
            await penConn.rollback();
            return { status: 409, body: { error: 'revision_conflict', currentRevision: 0 } };
          }

          const [aggRows] = await penConn.execute(
            'SELECT COUNT(DISTINCT namespace) AS nsCount, COALESCE(SUM(payload_bytes), 0) AS totalBytes FROM fb_pcd_custom_entries WHERE pcd_id=?',
            [own.pcdId]
          );
          const [nsRows] = await penConn.execute(
            'SELECT COUNT(*) AS nsEntries FROM fb_pcd_custom_entries WHERE pcd_id=? AND namespace=?',
            [own.pcdId, vNs.value]
          );
          const curTotalBytes = Number(aggRows[0]?.totalBytes || 0);
          const curNsCount = Number(aggRows[0]?.nsCount || 0);
          const curNsEntries = Number(nsRows[0]?.nsEntries || 0);
          const nextTotalBytes = curTotalBytes - (existing ? Number(existing.payload_bytes) : 0) + vPayload.payloadBytes;
          const nextNsEntries = curNsEntries + (existing ? 0 : 1);
          const nextNsCount = curNsCount + (curNsEntries === 0 ? 1 : 0);

          if (nextNsCount > policy.maxNamespacesPerPcd) {
            await penConn.rollback();
            return { status: 422, audit: 'custom_pcd_quota_exceeded', pcdId: own.pcdId, body: { error: 'quota_exceeded', quota: 'maxNamespacesPerPcd', limit: policy.maxNamespacesPerPcd, current: nextNsCount } };
          }
          if (nextNsEntries > policy.maxEntriesPerNamespace) {
            await penConn.rollback();
            return { status: 422, audit: 'custom_pcd_quota_exceeded', pcdId: own.pcdId, body: { error: 'quota_exceeded', quota: 'maxEntriesPerNamespace', limit: policy.maxEntriesPerNamespace, current: nextNsEntries } };
          }
          if (nextTotalBytes > policy.maxTotalBytesPerPcd) {
            await penConn.rollback();
            return { status: 422, audit: 'custom_pcd_quota_exceeded', pcdId: own.pcdId, body: { error: 'quota_exceeded', quota: 'maxTotalBytesPerPcd', limit: policy.maxTotalBytesPerPcd, current: nextTotalBytes } };
          }

          let entryId;
          let entryRevision;
          if (existing) {
            entryId = existing.entry_id;
            entryRevision = Number(existing.revision) + 1;
            await penConn.execute(
              'UPDATE fb_pcd_custom_entries SET schema_version=?, delivery_mode=?, payload_json=?, payload_bytes=?, payload_sha256=?, source_server=?, sync_origin=?, revision=? WHERE entry_id=? AND pcd_id=?',
              [vVer.value, vMode.value, vPayload.canonicalJson, vPayload.payloadBytes, vPayload.payloadSha256, sourceServer, vOrigin.value, entryRevision, entryId, own.pcdId]
            );
          } else {
            entryId = randomUUID();
            entryRevision = 1;
            await penConn.execute(
              'INSERT INTO fb_pcd_custom_entries(entry_id, pcd_id, player_id, namespace, entry_key, schema_version, delivery_mode, payload_json, payload_bytes, payload_sha256, source_server, sync_origin, revision) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1)',
              [entryId, own.pcdId, playerId, vNs.value, vKey.value, vVer.value, vMode.value, vPayload.canonicalJson, vPayload.payloadBytes, vPayload.payloadSha256, sourceServer, vOrigin.value]
            );
          }
          await penConn.execute('UPDATE fb_pcds SET revision=revision+1 WHERE pcd_id=?', [own.pcdId]);
          const [newPcdRows] = await penConn.execute('SELECT revision FROM fb_pcds WHERE pcd_id=? LIMIT 1', [own.pcdId]);
          await penConn.commit();
          return {
            status: existing ? 200 : 201,
            audit: 'custom_pcd_write',
            pcdId: own.pcdId,
            body: {
              status: existing ? 'updated' : 'created',
              entryId,
              pcdId: own.pcdId,
              namespace: vNs.value,
              key: vKey.value,
              revision: entryRevision,
              pcdRevision: Number(newPcdRows[0]?.revision || 0),
              payloadBytes: vPayload.payloadBytes,
              payloadSha256: vPayload.payloadSha256,
              sourceServer
            }
          };
        } catch (err) {
          try { await penConn.rollback(); } catch {}
          throw err;
        } finally {
          penConn.release();
        }
      });
      if (outcome.audit) {
        await auditEvent(outcome.audit, vNs.value, { playerId, pcdId: outcome.pcdId || null, serverId: caller.serverId || null });
      }
      return sendJson(res, outcome.status, outcome.body);
    }

    // C. POST /v1/chests/:playerId/custom/batch
    if (isBatch) {
      const parsed = await readCustomBody(MAX_BATCH_BODY_BYTES);
      if (!parsed.ok) return;
      const b = parsed.body;
      if (!b || typeof b !== 'object' || Array.isArray(b)) {
        return sendJson(res, 400, { error: 'invalid_json', message: 'Request body must be a JSON object.' });
      }
      const vOpId = validateOperationId(b.operationId);
      if (!vOpId.ok) return sendJson(res, 400, { error: vOpId.error, message: vOpId.message });
      const vOrigin = validateSyncOrigin(b.syncOrigin);
      if (!vOrigin.ok) return sendJson(res, 400, { error: vOrigin.error, message: vOrigin.message });
      if (!Array.isArray(b.ops) || b.ops.length < 1 || b.ops.length > MAX_BATCH_OPS) {
        return sendJson(res, 400, { error: 'batch_limit_exceeded', message: `ops must be an array of 1 to ${MAX_BATCH_OPS} operations.` });
      }
      const validatedOps = [];
      const seenTargets = new Set();
      const nsCostMap = new Map();
      for (let i = 0; i < b.ops.length; i += 1) {
        const rawOp = b.ops[i];
        if (!rawOp || typeof rawOp !== 'object' || Array.isArray(rawOp) || (rawOp.op !== 'set' && rawOp.op !== 'delete')) {
          return sendJson(res, 400, { error: 'invalid_batch_op', index: i, message: 'Each op must have op="set" or op="delete".' });
        }
        const vNs = validateNamespace(rawOp.namespace);
        if (!vNs.ok) return sendJson(res, 400, { error: vNs.error, index: i, message: vNs.message });
        const vKey = validateEntryKey(rawOp.key);
        if (!vKey.ok) return sendJson(res, 400, { error: vKey.error, index: i, message: vKey.message });
        if (!isNamespaceAllowed(vNs.value, policy)) {
          await auditEvent('custom_pcd_namespace_denied', vNs.value, { playerId, serverId: caller.serverId || null });
          return sendJson(res, 403, { error: 'namespace_not_allowed', index: i, namespace: vNs.value });
        }
        const targetKey = `${vNs.value}\0${vKey.value}`;
        if (seenTargets.has(targetKey)) {
          return sendJson(res, 400, { error: 'duplicate_batch_target', index: i, namespace: vNs.value, key: vKey.value });
        }
        seenTargets.add(targetKey);
        const vExpRev = validateExpectedRevision(rawOp.expectedRevision);
        if (!vExpRev.ok) return sendJson(res, 400, { error: vExpRev.error, index: i, message: vExpRev.message });
        nsCostMap.set(vNs.value, (nsCostMap.get(vNs.value) || 0) + 1);
        if (rawOp.op === 'set') {
          const vMode = validateDeliveryMode(rawOp.deliveryMode);
          if (!vMode.ok) return sendJson(res, 400, { error: vMode.error, index: i, message: vMode.message });
          const vVer = validateSchemaVersion(rawOp.schemaVersion);
          if (!vVer.ok) return sendJson(res, 400, { error: vVer.error, index: i, message: vVer.message });
          const vPayload = validateAndCanonicalizePayload(rawOp.payload, policy.maxEntryBytes);
          if (!vPayload.ok) {
            const status = vPayload.error === 'payload_too_large' ? 413 : 400;
            return sendJson(res, status, { error: vPayload.error, index: i, message: vPayload.message });
          }
          validatedOps.push({
            index: i,
            op: 'set',
            namespace: vNs.value,
            key: vKey.value,
            targetKey,
            deliveryMode: vMode.value,
            schemaVersion: vVer.value,
            expectedRevision: vExpRev.value,
            canonicalJson: vPayload.canonicalJson,
            payloadBytes: vPayload.payloadBytes,
            payloadSha256: vPayload.payloadSha256
          });
        } else {
          validatedOps.push({
            index: i,
            op: 'delete',
            namespace: vNs.value,
            key: vKey.value,
            targetKey,
            expectedRevision: vExpRev.value
          });
        }
      }
      for (const [ns, cost] of nsCostMap.entries()) {
        const rl = customPcdRateLimiter.consume(sourceServer, playerId, ns, cost);
        if (!rl.allowed) {
          return sendJson(res, 429, { error: 'rate_limited', namespace: ns, retryAfterSeconds: rl.retryAfterSeconds }, { 'Retry-After': String(rl.retryAfterSeconds) });
        }
      }

      const outcome = await runWithDeadlockRetry(async () => {
        const penConn = await getPenConn();
        try {
          await penConn.beginTransaction();
          // Strict acyclic InnoDB lock DAG: fb_pcd_ops -> fb_pcd_chest -> fb_pcds -> fb_pcd_custom_entries
          const [existingOp] = await penConn.execute(
            'SELECT result FROM fb_pcd_ops WHERE player_id=? AND operation_id=? FOR UPDATE',
            [playerId, vOpId.scoped]
          );
          const own = await ensurePlayerPcd(playerId, penConn);
          if (existingOp.length) {
            await penConn.commit();
            const prior = parsePayloadJson(existingOp[0].result);
            return { status: 200, body: { status: 'already-applied', playerId, pcdId: own.pcdId, ...prior } };
          }
          const [pcdRows] = await penConn.execute('SELECT pcd_id, frozen, revision FROM fb_pcds WHERE pcd_id=? FOR UPDATE', [own.pcdId]);
          const [ppiRows] = await penConn.execute('SELECT frozen FROM fb_ppi WHERE player_id=? LIMIT 1', [playerId]);
          if (ppiRows[0]?.frozen || pcdRows[0]?.frozen) {
            await penConn.rollback();
            return { status: 423, body: { error: 'pcd_or_ppi_frozen', message: 'Your PPI or PCD is currently frozen by an administrator.' } };
          }
          const [currentRows] = await penConn.execute(
            'SELECT entry_id, namespace, entry_key, payload_bytes, frozen, revision, delivery_mode, claim_token, claim_expires_ms FROM fb_pcd_custom_entries WHERE pcd_id=? FOR UPDATE',
            [own.pcdId]
          );
          const stateMap = new Map();
          for (const r of currentRows) {
            stateMap.set(`${r.namespace}\0${r.entry_key}`, {
              entryId: r.entry_id,
              namespace: r.namespace,
              key: r.entry_key,
              payloadBytes: Number(r.payload_bytes),
              frozen: Boolean(r.frozen),
              revision: Number(r.revision),
              deliveryMode: r.delivery_mode,
              claimToken: r.claim_token,
              claimExpiresMs: Number(r.claim_expires_ms || 0)
            });
          }
          const now = Date.now();
          const plannedWrites = [];
          const simBytes = new Map();
          for (const entry of stateMap.values()) {
            simBytes.set(`${entry.namespace}\0${entry.key}`, entry.payloadBytes);
          }
          const simNsMap = new Map();
          for (const entry of stateMap.values()) {
            simNsMap.set(entry.namespace, (simNsMap.get(entry.namespace) || 0) + 1);
          }
          let totalBytes = [...simBytes.values()].reduce((acc, n) => acc + n, 0);

          for (const op of validatedOps) {
            const existing = stateMap.get(op.targetKey) || null;
            if (existing) {
              if (existing.frozen) {
                await penConn.rollback();
                return { status: 423, body: { error: 'entry_frozen', index: op.index, namespace: op.namespace, key: op.key } };
              }
              if (existing.deliveryMode === 'consume_once' && existing.claimToken && existing.claimExpiresMs > now) {
                await penConn.rollback();
                return { status: 409, body: { error: 'entry_claimed', index: op.index, namespace: op.namespace, key: op.key } };
              }
              if (op.expectedRevision !== undefined && existing.revision !== op.expectedRevision) {
                await penConn.rollback();
                return { status: 409, body: { error: 'revision_conflict', index: op.index, namespace: op.namespace, key: op.key, currentRevision: existing.revision } };
              }
            } else if (op.expectedRevision !== undefined && op.expectedRevision > 0) {
              await penConn.rollback();
              return { status: 409, body: { error: 'revision_conflict', index: op.index, namespace: op.namespace, key: op.key, currentRevision: 0 } };
            }

            if (op.op === 'set') {
              if (existing) {
                totalBytes = totalBytes - existing.payloadBytes + op.payloadBytes;
                plannedWrites.push({ op, kind: 'update', entryId: existing.entryId, revision: existing.revision + 1 });
              } else {
                totalBytes += op.payloadBytes;
                simNsMap.set(op.namespace, (simNsMap.get(op.namespace) || 0) + 1);
                plannedWrites.push({ op, kind: 'insert', entryId: randomUUID(), revision: 1 });
              }
            } else if (existing) {
              totalBytes -= existing.payloadBytes;
              const nextCnt = (simNsMap.get(op.namespace) || 1) - 1;
              if (nextCnt <= 0) simNsMap.delete(op.namespace);
              else simNsMap.set(op.namespace, nextCnt);
              plannedWrites.push({ op, kind: 'delete', entryId: existing.entryId, revision: existing.revision });
            } else {
              plannedWrites.push({ op, kind: 'noop', entryId: null, revision: 0 });
            }
          }

          if (simNsMap.size > policy.maxNamespacesPerPcd) {
            await penConn.rollback();
            return { status: 422, auditQuotaNs: [...simNsMap.keys()][0] || 'unknown', pcdId: own.pcdId, body: { error: 'quota_exceeded', quota: 'maxNamespacesPerPcd', limit: policy.maxNamespacesPerPcd, current: simNsMap.size } };
          }
          for (const [ns, cnt] of simNsMap.entries()) {
            if (cnt > policy.maxEntriesPerNamespace) {
              await penConn.rollback();
              return { status: 422, auditQuotaNs: ns, pcdId: own.pcdId, body: { error: 'quota_exceeded', quota: 'maxEntriesPerNamespace', namespace: ns, limit: policy.maxEntriesPerNamespace, current: cnt } };
            }
          }
          if (totalBytes > policy.maxTotalBytesPerPcd) {
            await penConn.rollback();
            return { status: 422, auditQuotaNs: validatedOps[0].namespace, pcdId: own.pcdId, body: { error: 'quota_exceeded', quota: 'maxTotalBytesPerPcd', limit: policy.maxTotalBytesPerPcd, current: totalBytes } };
          }

          const results = [];
          const writeNs = new Set();
          const deleteNs = new Set();
          for (const pw of plannedWrites) {
            const { op } = pw;
            if (pw.kind === 'insert') {
              await penConn.execute(
                'INSERT INTO fb_pcd_custom_entries(entry_id, pcd_id, player_id, namespace, entry_key, schema_version, delivery_mode, payload_json, payload_bytes, payload_sha256, source_server, sync_origin, revision) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1)',
                [pw.entryId, own.pcdId, playerId, op.namespace, op.key, op.schemaVersion, op.deliveryMode, op.canonicalJson, op.payloadBytes, op.payloadSha256, sourceServer, vOrigin.value]
              );
              writeNs.add(op.namespace);
              results.push({ index: op.index, op: 'set', namespace: op.namespace, key: op.key, entryId: pw.entryId, revision: 1, status: 'created' });
            } else if (pw.kind === 'update') {
              await penConn.execute(
                'UPDATE fb_pcd_custom_entries SET schema_version=?, delivery_mode=?, payload_json=?, payload_bytes=?, payload_sha256=?, source_server=?, sync_origin=?, revision=? WHERE entry_id=? AND pcd_id=?',
                [op.schemaVersion, op.deliveryMode, op.canonicalJson, op.payloadBytes, op.payloadSha256, sourceServer, vOrigin.value, pw.revision, pw.entryId, own.pcdId]
              );
              writeNs.add(op.namespace);
              results.push({ index: op.index, op: 'set', namespace: op.namespace, key: op.key, entryId: pw.entryId, revision: pw.revision, status: 'updated' });
            } else if (pw.kind === 'delete') {
              await penConn.execute('DELETE FROM fb_pcd_custom_entries WHERE entry_id=? AND pcd_id=?', [pw.entryId, own.pcdId]);
              deleteNs.add(op.namespace);
              results.push({ index: op.index, op: 'delete', namespace: op.namespace, key: op.key, entryId: pw.entryId, revision: pw.revision, status: 'deleted' });
            } else {
              results.push({ index: op.index, op: 'delete', namespace: op.namespace, key: op.key, entryId: null, revision: 0, status: 'absent' });
            }
          }
          await penConn.execute('UPDATE fb_pcds SET revision=revision+1 WHERE pcd_id=?', [own.pcdId]);
          const [newPcdRows] = await penConn.execute('SELECT revision FROM fb_pcds WHERE pcd_id=? LIMIT 1', [own.pcdId]);
          const pcdRevision = Number(newPcdRows[0]?.revision || 0);
          const summary = {
            operationId: vOpId.value,
            appliedCount: results.filter(r => r.status !== 'absent').length,
            pcdRevision,
            results
          };
          await penConn.execute('INSERT INTO fb_pcd_ops(player_id, operation_id, result) VALUES (?,?,?)', [playerId, vOpId.scoped, JSON.stringify(summary)]);
          await penConn.commit();
          return {
            status: 200,
            pcdId: own.pcdId,
            writeNs: [...writeNs],
            deleteNs: [...deleteNs],
            body: { status: 'applied', playerId, pcdId: own.pcdId, ...summary }
          };
        } catch (err) {
          try { await penConn.rollback(); } catch {}
          throw err;
        } finally {
          penConn.release();
        }
      });
      if (outcome.auditQuotaNs) {
        await auditEvent('custom_pcd_quota_exceeded', outcome.auditQuotaNs, { playerId, pcdId: outcome.pcdId || null, serverId: caller.serverId || null });
      }
      if (outcome.writeNs) {
        for (const ns of outcome.writeNs) await auditEvent('custom_pcd_write', ns, { playerId, pcdId: outcome.pcdId, serverId: caller.serverId || null });
      }
      if (outcome.deleteNs) {
        for (const ns of outcome.deleteNs) await auditEvent('custom_pcd_delete', ns, { playerId, pcdId: outcome.pcdId, serverId: caller.serverId || null });
      }
      return sendJson(res, outcome.status, outcome.body);
    }

    // D. DELETE /v1/chests/:playerId/custom/:namespace/:key
    if (isDelete) {
      const vNs = validateNamespace(decodedSegs[0]);
      if (!vNs.ok) return sendJson(res, 400, { error: vNs.error, message: vNs.message });
      const vKey = validateEntryKey(decodedSegs[1]);
      if (!vKey.ok) return sendJson(res, 400, { error: vKey.error, message: vKey.message });
      if (!isNamespaceAllowed(vNs.value, policy)) {
        await auditEvent('custom_pcd_namespace_denied', vNs.value, { playerId, serverId: caller.serverId || null });
        return sendJson(res, 403, { error: 'namespace_not_allowed', namespace: vNs.value });
      }
      const rl = customPcdRateLimiter.consume(sourceServer, playerId, vNs.value, 1);
      if (!rl.allowed) {
        return sendJson(res, 429, { error: 'rate_limited', namespace: vNs.value, retryAfterSeconds: rl.retryAfterSeconds }, { 'Retry-After': String(rl.retryAfterSeconds) });
      }

      const outcome = await runWithDeadlockRetry(async () => {
        const penConn = await getPenConn();
        try {
          await penConn.beginTransaction();
          const own = await ensurePlayerPcd(playerId, penConn);
          const [pcdRows] = await penConn.execute('SELECT pcd_id, frozen FROM fb_pcds WHERE pcd_id=? FOR UPDATE', [own.pcdId]);
          const [ppiRows] = await penConn.execute('SELECT frozen FROM fb_ppi WHERE player_id=? LIMIT 1', [playerId]);
          if (ppiRows[0]?.frozen || pcdRows[0]?.frozen) {
            await penConn.rollback();
            return { status: 423, body: { error: 'pcd_or_ppi_frozen', message: 'Your PPI or PCD is currently frozen by an administrator.' } };
          }
          const [rows] = await penConn.execute(
            'SELECT entry_id, frozen, delivery_mode, claim_token, claim_expires_ms FROM fb_pcd_custom_entries WHERE pcd_id=? AND namespace=? AND entry_key=? FOR UPDATE',
            [own.pcdId, vNs.value, vKey.value]
          );
          if (!rows.length) {
            await penConn.rollback();
            return { status: 404, body: { error: 'custom_entry_not_found' } };
          }
          const row = rows[0];
          if (row.frozen) {
            await penConn.rollback();
            return { status: 423, body: { error: 'entry_frozen' } };
          }
          if (row.delivery_mode === 'consume_once' && row.claim_token && Number(row.claim_expires_ms) > Date.now()) {
            await penConn.rollback();
            return { status: 409, body: { error: 'entry_claimed', expiresAt: Number(row.claim_expires_ms) } };
          }
          await penConn.execute('DELETE FROM fb_pcd_custom_entries WHERE entry_id=? AND pcd_id=?', [row.entry_id, own.pcdId]);
          await penConn.execute('UPDATE fb_pcds SET revision=revision+1 WHERE pcd_id=?', [own.pcdId]);
          await penConn.commit();
          return {
            status: 200,
            audit: 'custom_pcd_delete',
            pcdId: own.pcdId,
            body: { status: 'deleted', entryId: row.entry_id, pcdId: own.pcdId, namespace: vNs.value, key: vKey.value }
          };
        } catch (err) {
          try { await penConn.rollback(); } catch {}
          throw err;
        } finally {
          penConn.release();
        }
      });
      if (outcome.audit) {
        await auditEvent(outcome.audit, vNs.value, { playerId, pcdId: outcome.pcdId, serverId: caller.serverId || null });
      }
      return sendJson(res, outcome.status, outcome.body);
    }

    // E. POST /v1/chests/:playerId/custom/:entryId/(claim|complete|release)
    if (isClaimAction) {
      const entryId = decodedSegs[0];
      const action = decodedSegs[1];
      if (!validUuid(entryId)) return sendJson(res, 400, { error: 'invalid_entry_id', message: 'entryId must be a valid UUID.' });
      const parsed = await readCustomBody(MAX_SINGLE_BODY_BYTES);
      if (!parsed.ok) return;
      const b = parsed.body && typeof parsed.body === 'object' && !Array.isArray(parsed.body) ? parsed.body : {};

      const outcome = await runWithDeadlockRetry(async () => {
        const penConn = await getPenConn();
        try {
          await penConn.beginTransaction();
          const own = await ensurePlayerPcd(playerId, penConn);
          const [pcdRows] = await penConn.execute('SELECT pcd_id, frozen FROM fb_pcds WHERE pcd_id=? FOR UPDATE', [own.pcdId]);
          const [ppiRows] = await penConn.execute('SELECT frozen FROM fb_ppi WHERE player_id=? LIMIT 1', [playerId]);
          if (ppiRows[0]?.frozen || pcdRows[0]?.frozen) {
            await penConn.rollback();
            return { status: 423, body: { error: 'pcd_or_ppi_frozen', message: 'Your PPI or PCD is currently frozen by an administrator.' } };
          }
          const [rows] = await penConn.execute('SELECT * FROM fb_pcd_custom_entries WHERE pcd_id=? AND entry_id=? FOR UPDATE', [own.pcdId, entryId]);
          if (!rows.length) {
            await penConn.rollback();
            return { status: 404, body: { error: 'custom_entry_not_found' } };
          }
          const entry = rows[0];
          if (action !== 'release' && !isNamespaceAllowed(entry.namespace, policy)) {
            await penConn.rollback();
            return { status: 403, body: { error: 'namespace_not_allowed', namespace: entry.namespace } };
          }
          const rl = customPcdRateLimiter.consume(sourceServer, playerId, entry.namespace, 1);
          if (!rl.allowed) {
            await penConn.rollback();
            return {
              status: 429,
              headers: { 'Retry-After': String(rl.retryAfterSeconds) },
              body: { error: 'rate_limited', namespace: entry.namespace, retryAfterSeconds: rl.retryAfterSeconds }
            };
          }
          if (entry.delivery_mode !== 'consume_once') {
            await penConn.rollback();
            return { status: 409, body: { error: 'not_consume_once' } };
          }
          if (entry.frozen) {
            await penConn.rollback();
            return { status: 423, body: { error: 'entry_frozen' } };
          }
          const now = Date.now();
          if (action === 'claim') {
            if (entry.claim_token && Number(entry.claim_expires_ms) > now) {
              await penConn.rollback();
              return { status: 409, body: { error: 'entry_claimed', expiresAt: Number(entry.claim_expires_ms) } };
            }
            const token = randomUUID();
            const leaseMs = Number.isInteger(b.leaseMs) ? Math.max(3000, Math.min(b.leaseMs, 60000)) : 15000;
            const expiry = now + leaseMs;
            await penConn.execute(
              'UPDATE fb_pcd_custom_entries SET claim_token=?, claim_owner=?, claim_expires_ms=? WHERE entry_id=? AND pcd_id=?',
              [token, sourceServer, expiry, entryId, own.pcdId]
            );
            await penConn.commit();
            return {
              status: 200,
              body: {
                status: 'claimed',
                pcdId: own.pcdId,
                entryId,
                namespace: entry.namespace,
                key: entry.entry_key,
                schemaVersion: Number(entry.schema_version),
                revision: Number(entry.revision),
                payload: parsePayloadJson(entry.payload_json),
                claimToken: token,
                expiresAt: expiry
              }
            };
          }
          if (typeof b.claimToken !== 'string' || !entry.claim_token || !safeTokenEqual(b.claimToken, String(entry.claim_token))) {
            await penConn.rollback();
            return { status: 409, body: { error: 'invalid_claim_token' } };
          }
          if (action === 'complete') {
            if (!(Number(entry.claim_expires_ms) > now)) {
              await penConn.rollback();
              return { status: 409, body: { error: 'claim_expired' } };
            }
            await penConn.execute('DELETE FROM fb_pcd_custom_entries WHERE pcd_id=? AND entry_id=?', [own.pcdId, entryId]);
            await penConn.execute('UPDATE fb_pcds SET revision=revision+1 WHERE pcd_id=?', [own.pcdId]);
            await penConn.commit();
            return {
              status: 200,
              audit: 'custom_pcd_delete',
              auditNs: entry.namespace,
              pcdId: own.pcdId,
              body: { status: 'completed', pcdId: own.pcdId, entryId }
            };
          }
          // release (allowed even when feature flag or policy is disabled)
          await penConn.execute('UPDATE fb_pcd_custom_entries SET claim_token=NULL, claim_owner=NULL, claim_expires_ms=NULL WHERE pcd_id=? AND entry_id=?', [own.pcdId, entryId]);
          await penConn.commit();
          return { status: 200, body: { status: 'released', pcdId: own.pcdId, entryId } };
        } catch (err) {
          try { await penConn.rollback(); } catch {}
          throw err;
        } finally {
          penConn.release();
        }
      });
      if (outcome.audit) {
        await auditEvent(outcome.audit, outcome.auditNs, { playerId, pcdId: outcome.pcdId, serverId: caller.serverId || null });
      }
      return sendJson(res, outcome.status, outcome.body, outcome.headers || null);
    }
  }

  // PCD chest operations (routed through effective PCD!)
  const chestMatch = url.pathname.match(/^\/v1\/chests\/([a-zA-Z0-9_-]{1,80})(?:\/entries\/([a-f0-9-]{36})\/(claim|complete|release)|\/(merge))?$/i);
  if (chestMatch) {
    const caller = await authorizeAnySpiServer(req);
    if (!caller) return sendJson(res, 401, { error: 'spi_server_auth_failed' });
    const [, key, entryId, action, mergeAction] = chestMatch;
    if (/^\d{5,20}$/.test(key)) return sendJson(res, 400, { error: 'xuid_not_supported' });
    const playerId = await resolvePlayerKey(key);
    if (!playerId) return sendJson(res, 404, { error: 'PPI player identity not found' });
    if (!(await hasCurrentConsent(playerId))) return await consentRequiredResponse(res);
    if (req.method === 'GET' && !entryId && !mergeAction) return sendJson(res, 200, { ...(await getChest(playerId)), requestedIdentity: key });
    if (req.method === 'POST' && mergeAction === 'merge') {
      const conn = await pool.getConnection();
      try {
        const b = await readJson(req);
        if (hasXuidField(b)) return sendJson(res, 400, { error: 'xuid_not_supported' });
        if (typeof b.operationId !== 'string' || !/^[a-zA-Z0-9_-]{1,120}$/.test(b.operationId)) return sendJson(res, 400, { error: 'Expected operationId' });
        if (!b.state || !Array.isArray(b.state.inventory) || !Array.isArray(b.state.equipment)) return sendJson(res, 400, { error: 'Expected inventory and equipment arrays' });
        const sanitizedState = stripRawPlayerName(b.state);
        for (const [kind, records] of [['inventory', sanitizedState.inventory], ['equipment', sanitizedState.equipment]]) {
          for (const record of records) if (!record || typeof record.typeId !== 'string' || !Number.isInteger(record.amount) || record.amount < 1 || record.amount > 64) return sendJson(res, 400, { error: `Invalid ${kind} item record` });
        }
        await conn.beginTransaction();
        const effective = await resolveEffectivePcd(playerId, conn);
        const [freezePpi] = await conn.execute('SELECT frozen FROM fb_ppi WHERE player_id=? LIMIT 1', [playerId]);
        const [freezePcd] = await conn.execute('SELECT frozen FROM fb_pcds WHERE pcd_id=? LIMIT 1', [effective.pcdId]);
        const gFreezes = await adminOps.getFreezeMap(conn);
        if (gFreezes.PCD || gFreezes.PPI || freezePpi[0]?.frozen || freezePcd[0]?.frozen) {
          await conn.rollback();
          return sendJson(res, 423, { error: 'pcd_or_ppi_frozen', message: 'Your PPI or PCD is currently frozen by an administrator.' });
        }
        const [existing] = await conn.execute('SELECT result FROM fb_pcd_ops WHERE player_id=? AND operation_id=? FOR UPDATE', [playerId, b.operationId]);
        if (existing.length) {
          await conn.commit();
          const prior = typeof existing[0].result === 'string' ? JSON.parse(existing[0].result) : existing[0].result;
          return sendJson(res, 200, { status: 'already-merged', playerId, pcdId: effective.pcdId, ...prior });
        }
        if (await getLockdownMode(conn)) {
          await conn.rollback();
          return sendJson(res, 423, { error: 'lockdown_active', message: 'FutureBridge is currently in Lockdown Mode for security.' });
        }
        const isFsync = b.syncOrigin === 'fsync';
        if (!isFsync && !b.isOperator && (await getForceAutoIfSync(conn))) {
          await conn.rollback();
          return sendJson(res, 403, { error: 'manual_sync_disabled', message: 'Manual /store is disabled while Force Auto IF-Sync is enabled.' });
        }
        if (isFsync) {
          // Replace prior unconsumed auto F-Sync entries on this Pool PCD.
          await conn.execute("DELETE FROM fb_pcd_chest WHERE pcd_id=? AND sync_origin='fsync' AND frozen=0", [effective.pcdId]);
        }
        const addedIds = []; const now = new Date();
        const sourceServer = typeof sanitizedState.sourceServer === 'string' ? sanitizedState.sourceServer.slice(0, 80) : (caller.serverId || 'unknown');
        for (const [kind, records] of [['inventory', sanitizedState.inventory], ['equipment', sanitizedState.equipment]]) {
          for (const record of records) {
            const id = randomUUID(); addedIds.push(id);
            await conn.execute('INSERT INTO fb_pcd_chest(entry_id,pcd_id,player_id,item_kind,item_record,source_server,sync_origin,created_at) VALUES (?,?,?,?,?,?,?,?)', [id, effective.pcdId, effective.ownerPlayerId, kind, JSON.stringify(stripRawPlayerName(record)), sourceServer, isFsync ? 'fsync' : 'manual', now]);
          }
        }
        await conn.execute('UPDATE fb_pcds SET revision=revision+1 WHERE pcd_id=?', [effective.pcdId]);
        const [revRows] = await conn.execute('SELECT revision FROM fb_pcds WHERE pcd_id=?', [effective.pcdId]);
        const result = { addedCount: addedIds.length, addedIds, revision: Number(revRows[0].revision), pcdId: effective.pcdId, syncOrigin: isFsync ? 'fsync' : 'manual' };
        await conn.execute('INSERT INTO fb_pcd_ops(player_id,operation_id,result) VALUES (?,?,?)', [playerId, b.operationId, JSON.stringify(result)]);
        await conn.commit();
        return sendJson(res, 201, { status: 'merged', playerId, ...result });
      } catch (e) { await conn.rollback(); return sendJson(res, e.message === 'Invalid JSON' ? 400 : 500, { error: e.message }); } finally { conn.release(); }
    }
    if (req.method === 'POST' && entryId && ['claim', 'complete', 'release'].includes(action)) {
      const b = await readJson(req); const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        const effective = await resolveEffectivePcd(playerId, conn);
        const [rows] = await conn.execute('SELECT * FROM fb_pcd_chest WHERE pcd_id=? AND entry_id=? FOR UPDATE', [effective.pcdId, entryId]);
        if (!rows.length) { await conn.rollback(); return sendJson(res, 404, { error: 'Chest entry not found' }); }
        const entry = rows[0]; const now = Date.now();
        if (action === 'claim') {
          if (await getLockdownMode(conn)) {
            await conn.rollback();
            return sendJson(res, 423, { error: 'lockdown_active', message: 'FutureBridge is currently in Lockdown Mode for security.' });
          }
          if (b.syncOrigin !== 'isync' && !b.isOperator && (await getForceAutoIfSync(conn))) {
            await conn.rollback();
            return sendJson(res, 403, { error: 'manual_sync_disabled', message: 'Manual /restore is disabled while Force Auto IF-Sync is enabled.' });
          }
          if (entry.frozen) { await conn.rollback(); return sendJson(res, 423, { error: 'entry_frozen', message: 'This PCD entry is frozen by an administrator.' }); }
          if (entry.claim_token && Number(entry.claim_expires_ms) > now) { await conn.rollback(); return sendJson(res, 409, { error: 'Entry is already claimed', expiresAt: Number(entry.claim_expires_ms) }); }
          const token = randomUUID(); const leaseMs = Number.isInteger(b.leaseMs) ? Math.max(5000, Math.min(b.leaseMs, 120000)) : 30000; const expiry = now + leaseMs;
          await conn.execute('UPDATE fb_pcd_chest SET claim_token=?,claim_owner=?,claim_expires_ms=? WHERE entry_id=?', [token, typeof b.claimant === 'string' ? b.claimant.slice(0, 100) : 'unknown', expiry, entryId]);
          await conn.commit();
          return sendJson(res, 200, { status: 'claimed', pcdId: effective.pcdId, entry: { entryId, pcdId: effective.pcdId, kind: entry.item_kind, record: typeof entry.item_record === 'string' ? JSON.parse(entry.item_record) : entry.item_record, sourceServer: entry.source_server }, claimToken: token, expiresAt: expiry });
        }
        if (!entry.claim_token || typeof b.claimToken !== 'string' || entry.claim_token !== b.claimToken) { await conn.rollback(); return sendJson(res, 409, { error: 'Valid claim token required' }); }
        if (action === 'complete') {
          await conn.execute('DELETE FROM fb_pcd_chest WHERE pcd_id=? AND entry_id=?', [effective.pcdId, entryId]);
          await conn.execute('UPDATE fb_pcds SET revision=revision+1 WHERE pcd_id=?', [effective.pcdId]);
          await conn.commit();
          return sendJson(res, 200, { status: 'removed-from-cloud-chest', pcdId: effective.pcdId, entryId });
        }
        await conn.execute('UPDATE fb_pcd_chest SET claim_token=NULL,claim_owner=NULL,claim_expires_ms=NULL WHERE entry_id=?', [entryId]);
        await conn.commit();
        return sendJson(res, 200, { status: 'released', pcdId: effective.pcdId, entryId });
      } catch (e) { await conn.rollback(); return sendJson(res, 500, { error: e.message }); } finally { conn.release(); }
    }
  }

  return sendJson(res, 404, { error: 'Not found' });
}

const initSchemaFn = () => initDb({
  pool,
  config: CONFIG,
  ensureAssignedFbUsername,
  refreshOfflineServers,
  runTempDataCleanup,
  runDeletionSweeper
});

const adminOps = createAdminOps({
  pool, sendJson, readJson, bearerToken, hashUsername, verifyPlayerMcUsername,
  ensurePlayerPcd, auditEvent, runDeletionSweeper, authorizeAnySpiServer,
  checkRateLimit, recordRateLimitFailure, clearRateLimit,
  initSchema: initSchemaFn,
  clearArchitectureState,
  getForceAutoIfSync, setForceAutoIfSync, getSharedPcdEnabled, setSharedPcdEnabled,
  getCrossMessagingEnabled, setCrossMessagingEnabled: v => setSetting('cross_messaging_enabled', !!v),
  getHomeRespawnEnabled, setHomeRespawnEnabled: v => setSetting('home_respawn_enabled', !!v), setHomeServer,
  getHomeJoinOnly, setHomeJoinOnly: setHomeJoinOnlySetting,
  getLastSessionJoin, setLastSessionJoin: setLastSessionJoinSetting,
  getForceNewcomersHome, setForceNewcomersHome: v => setSetting('force_newcomers_home', !!v),
  getDifficulty, setDifficulty: v => setSetting('difficulty', v),
  getWorldSyncConfig, setWorldSyncConfig,
  generatePcdName,
  encryptExportToken,
  getPortalsEnabled, setPortalsEnabled: v => { portalVersion++; return setSetting('portals_enabled', !!v); },
  getPortalFlowBlocked, setPortalFlowBlocked: v => { portalVersion++; return setSetting('portal_flow_blocked', v); },
  getEntityTransferPolicy, setEntityTransferPolicy,
  getExperimentalFeatures, setExperimentalFeatures,
  getCustomPcdPolicy, setCustomPcdPolicy,
  tier0HardBlockedEntities: [...TIER0_HARD_BLOCKED_ENTITIES],
  bumpPortalVersion: () => { portalVersion++; },
  recalculatePortalPair,
  deactivatePortalsForServer,
  pushAdminMessage: ({ scope, targetServerId, targetPlayerId, senderDisplay, title, message }) => {
    const now = Date.now();
    pruneChatRing(now);
    chatSeq++;
    const entry = {
      msgId: chatSeq,
      sourceServerId: 'FutureBridge',
      targetServerId: scope === 'local' ? targetServerId : '*',
      senderDisplay: senderDisplay || 'Admin',
      title: title || '',
      message,
      kind: scope === 'private' ? 'private' : 'broadcast',
      ...(scope === 'private' ? { targetPlayerId } : {}),
      createdAtMs: now
    };
    chatRing.push(entry);
    adminMessageLog.unshift({ ...entry, scope });
    if (adminMessageLog.length > 25) adminMessageLog.length = 25;
    return entry;
  },
  getAdminMessageLog: () => adminMessageLog,
  wakeServerById, triggerServerWakeWebhook,
  getAllowlistEnabled, setAllowlistEnabled: v => setSetting('allowlist_enabled', !!v),
  getServerAllowlist, setServerAllowlist: v => setSetting('server_allowlist', v),
  getServerBlocklist, setServerBlocklist: v => setSetting('server_blocklist', v),
  getPanicMode, setPanicMode: async v => { await setSetting('panic_mode', !!v); await auditEvent(v ? 'panic_enabled' : 'panic_disabled', 'admin'); return !!v; },
  getLockdownMode, setLockdownMode, revokeServerAccess, enqueuePlayerKick,
  apiVersion: API_VERSION,
  checkForUpdates: (opts) => checkForUpdates(API_VERSION, opts),
  getCachedUpdateSummary,
  isSmtpConfigured,
  sendEmail
});

const entityRoutes = createEntityRoutes({
  pool,
  sendJson,
  readJson,
  requireBoundSpiServer,
  checkEntityGlobalCircuitBreakers,
  checkEntityExperimentalFlag,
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
});

if (!USERNAME_HASH_KEY) {
  console.error('[FutureBridge API] Configuration error: FB_USERNAME_HASH_KEY must be set to a dedicated secret.');
  process.exit(1);
}
const server = http.createServer((req, res) => {
  handler(req, res).catch(e => {
    console.error('[FutureBridge API] Request failed:', e);
    if (!res.headersSent) sendJson(res, 500, { error: 'Internal server error' });
  });
});

initSchemaFn().then(async () => {
  // Lock architecture mode automatically if an admin account already exists.
  try {
    const [adm] = await pool.query('SELECT singleton_id FROM fb_api_admin WHERE singleton_id=1 LIMIT 1');
    if (adm.length && !pool.locked) pool.setLocked(true);
  } catch {}
  if (CONFIG.allowList) loadAllowlist();
  if (!XUID_LOOKUP_ENABLED) {
    try {
      const [xuidBound] = await pool.query("SELECT 1 FROM fb_identities WHERE provider='minecraft-xuid-hmac' LIMIT 1");
      if (xuidBound.length) {
        console.warn('[FutureBridge API] Warning: FB_XUID_LOOKUP_ENABLED is disabled, but XUID-bound identities exist in fb_identities. Falling back to minecraft-name-hmac until re-enabled.');
      }
    } catch {}
  }
  // Lightweight Hetzner VPS intervals: offline status refreshes on demand; cleanup runs every 30 min; deletion sweeper every 15 min.
  setInterval(() => {
    void runTempDataCleanup().catch(e => console.error('[DB Cleanup] Error:', e.message));
  }, 30 * 60 * 1000).unref();
  setInterval(() => {
    void runDeletionSweeper().catch(e => console.error('[PEN/Privacy] Sweeper error:', e.message));
  }, 15 * 60 * 1000).unref();
  server.listen(PORT, '0.0.0.0', () => console.log(`FutureBridge API ${API_VERSION} (${CONFIG.apiName}) listening on ${PORT}; MariaDB connected (${pool.mode}${pool.isIndividual ? ` pen=${pool.penDatabase} sten=${pool.stenDatabase}` : ` db=${pool.penDatabase}`}); allow-list=${CONFIG.allowList}; custom-consents=${CONFIG.customConsents}; hmacKeyVersion=${USERNAME_HASH_KEY_VERSION}; PEN/PPI/PCD/STEN/SPI/PORTALS initialized`));
}).catch(e => { console.error('[FutureBridge API] Startup failed:', e); process.exit(1); });
