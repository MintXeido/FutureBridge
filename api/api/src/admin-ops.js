'use strict';

const { randomUUID, randomBytes } = require('node:crypto');
const {
  validUuid,
  sha256,
  safeTokenEqual,
  hashSecret,
  verifySecret,
  generateApiKey,
  generateAdminPassword,
  generatePcdName,
  validPcdName,
  validatePcdImportPayload,
  validateEntriesImportPayload,
  validateItemRecordForImport
} = require('./identity');

const ADMIN_SESSION_TTL_MS = 30 * 60 * 1000;
const DELETION_GRACE_MS = 24 * 60 * 60 * 1000;

const {
  DEFAULT_CUSTOM_PCD_POLICY,
  POLICY_LIMITS,
  RESERVED_NAMESPACES,
  normalizeCustomPcdPolicy
} = require('./custom-pcd');

function createAdminOps({
  pool,
  sendJson,
  readJson,
  bearerToken,
  hashUsername,
  verifyPlayerMcUsername,
  ensurePlayerPcd,
  auditEvent,
  runDeletionSweeper,
  authorizeAnySpiServer,
  checkRateLimit = async () => ({ allowed: true, retryAfterSeconds: 0 }),
  recordRateLimitFailure = async () => {},
  clearRateLimit = async () => {},
  initSchema = null,
  clearArchitectureState = () => {},
  getForceAutoIfSync,
  setForceAutoIfSync,
  getSharedPcdEnabled,
  setSharedPcdEnabled,
  getCrossMessagingEnabled,
  setCrossMessagingEnabled,
  getHomeRespawnEnabled,
  setHomeRespawnEnabled,
  setHomeServer,
  getHomeJoinOnly,
  setHomeJoinOnly,
  getLastSessionJoin = async () => false,
  setLastSessionJoin = async () => false,
  getForceNewcomersHome = async () => true,
  setForceNewcomersHome = async () => true,
  getDifficulty,
  setDifficulty,
  getWorldSyncConfig,
  setWorldSyncConfig,
  generatePcdName: generatePcdNameInjected,
  encryptExportToken = null,
  getPortalsEnabled,
  setPortalsEnabled,
  getPortalFlowBlocked,
  setPortalFlowBlocked,
  getEntityTransferPolicy = async () => ({}),
  setEntityTransferPolicy = async () => ({ ok: false, error: 'not_configured' }),
  getExperimentalFeatures = async () => ({ entityPortalSync: false, customPcdEntries: false }),
  setExperimentalFeatures = async () => ({ ok: false, error: 'not_configured' }),
  getCustomPcdPolicy = async () => normalizeCustomPcdPolicy(DEFAULT_CUSTOM_PCD_POLICY),
  setCustomPcdPolicy = async () => ({ ok: false, error: 'not_configured' }),
  tier0HardBlockedEntities = [],
  bumpPortalVersion,
  recalculatePortalPair = null,
  deactivatePortalsForServer = null,
  pushAdminMessage,
  getAdminMessageLog,
  wakeServerById,
  triggerServerWakeWebhook,
  getAllowlistEnabled,
  setAllowlistEnabled,
  getServerAllowlist,
  setServerAllowlist,
  getServerBlocklist,
  setServerBlocklist,
  getPanicMode,
  setPanicMode,
  getLockdownMode,
  setLockdownMode,
  revokeServerAccess,
  enqueuePlayerKick,
  apiVersion = '0.9.16',
  checkForUpdates,
  getCachedUpdateSummary,
  isSmtpConfigured = () => false,
  sendEmail = async () => ({ sent: false, reason: 'smtp_not_configured' })
}) {
  async function getApiAdminRow(conn = pool) {
    const [rows] = await conn.query(
      'SELECT singleton_id, api_username, api_key_hash, api_key_prefix, password_hash, display_name, email, role, prefs_json, last_login_at, last_login_ip, created_at, updated_at FROM fb_api_admin WHERE singleton_id=1 LIMIT 1'
    );
    return rows[0] || null;
  }

  function formatAdminProfile(row) {
    let prefs = { sessionNotifications: true, showAdvancedTools: false };
    try {
      const p = typeof row.prefs_json === 'string' ? JSON.parse(row.prefs_json || '{}') : (row.prefs_json || {});
      if (p && typeof p === 'object') prefs = { ...prefs, ...p };
    } catch {}
    return {
      username: row.api_username,
      displayName: row.display_name || `${row.api_username} (Operator)`,
      email: row.email || '',
      role: row.role || 'Operator',
      accountId: `acc_${sha256(row.api_username).slice(0, 12)}`,
      apiKeyPrefix: row.api_key_prefix,
      prefs,
      lastLoginAt: row.last_login_at,
      lastLoginIp: row.last_login_ip || 'unknown',
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  function checkEntryIntegrity(row) {
    try {
      const rec = typeof row.item_record === 'string' ? JSON.parse(row.item_record) : row.item_record;
      const v = validateItemRecordForImport(rec, 0);
      return v.ok ? { ok: true, rec } : { ok: false, error: v.error, rec: null };
    } catch (e) {
      return { ok: false, error: `Invalid JSON: ${e.message}`, rec: null };
    }
  }

  async function verifyAdminPassword(password) {
    const row = await getApiAdminRow();
    if (!row || typeof password !== 'string') return false;
    return verifySecret(password.trim(), row.password_hash);
  }

  async function issueAdminSession(username) {
    const token = randomBytes(32).toString('base64url');
    const expiresAt = Date.now() + ADMIN_SESSION_TTL_MS;
    await pool.execute(
      'INSERT INTO fb_api_sessions(token_hash, username, expires_at_ms) VALUES (?,?,?)',
      [sha256(token), username, expiresAt]
    );
    return { token, expiresAt };
  }

  async function authorizeAdminSession(req) {
    const token = bearerToken(req);
    if (!token) return null;
    const tokenHash = sha256(token);
    const [rows] = await pool.execute('SELECT username, expires_at_ms FROM fb_api_sessions WHERE token_hash=? LIMIT 1', [tokenHash]);
    if (!rows.length || Number(rows[0].expires_at_ms) <= Date.now()) return null;
    return { username: rows[0].username, tokenHash };
  }

  async function getFreezeMap(conn = pool) {
    const [rows] = await conn.query('SELECT scope, frozen FROM fb_freeze_state');
    const map = { PDS: false, PCD: false, PPI: false, SPI: false };
    for (const r of rows) if (Object.hasOwn(map, r.scope)) map[r.scope] = !!r.frozen;
    return map;
  }

  async function isAnyFrozen(conn = pool) {
    const map = await getFreezeMap(conn);
    return Object.entries(map).filter(([, v]) => v).map(([k]) => k);
  }

  async function refactorPlayerId(conn, oldId, newId) {
    // Re-key all dependent rows inside a transaction with FK checks temporarily paused on this connection.
    const penConn = (pool.isIndividual && conn._get) ? await conn._get('pen') : conn;
    const stenConn = (pool.isIndividual && conn._get) ? await conn._get('sten') : conn;
    await penConn.query('SET FOREIGN_KEY_CHECKS=0');
    try {
      await penConn.execute('UPDATE fb_ppi SET player_id=? WHERE player_id=?', [newId, oldId]);
      await penConn.execute('UPDATE fb_identities SET player_id=? WHERE player_id=?', [newId, oldId]);
      await penConn.execute("UPDATE fb_consents SET subject=? WHERE provider='futurebridge-player' AND subject=?", [newId, oldId]);
      await penConn.execute('UPDATE fb_onboarding SET player_id=? WHERE player_id=?', [newId, oldId]);
      await penConn.execute('UPDATE fb_pcds SET player_id=? WHERE player_id=?', [newId, oldId]);
      await penConn.execute('UPDATE fb_pcd_chest SET player_id=? WHERE player_id=?', [newId, oldId]);
      await penConn.execute('UPDATE fb_pcd_custom_entries SET player_id=? WHERE player_id=?', [newId, oldId]);
      await penConn.execute('UPDATE fb_pcd_members SET player_id=? WHERE player_id=?', [newId, oldId]);
      await penConn.execute('UPDATE fb_pcd_ops SET player_id=? WHERE player_id=?', [newId, oldId]);
      await penConn.execute('UPDATE fb_pcd_cooldowns SET player_id=? WHERE player_id=?', [newId, oldId]);
      await penConn.execute('UPDATE fb_pcd_mgmt_requests SET owner_player_id=? WHERE owner_player_id=?', [newId, oldId]);
      await penConn.execute('UPDATE fb_presence SET player_id=? WHERE player_id=?', [newId, oldId]);
      await penConn.execute('UPDATE fb_deletion_requests SET player_id=? WHERE player_id=?', [newId, oldId]);
      await penConn.execute('UPDATE fb_export_tokens SET player_id=? WHERE player_id=?', [newId, oldId]);
      await penConn.execute('UPDATE fb_state_snapshots SET player_id=? WHERE player_id=?', [newId, oldId]);
      await penConn.execute('UPDATE fb_server_state SET player_id=? WHERE player_id=?', [newId, oldId]);
      await penConn.execute('UPDATE fb_ppi_blocks SET player_id=? WHERE player_id=?', [newId, oldId]);
      await penConn.execute('UPDATE fb_super_ender_chest SET player_id=? WHERE player_id=?', [newId, oldId]);
      await penConn.execute('UPDATE fb_pcd_ownership SET owner_player_id=? WHERE owner_player_id=?', [newId, oldId]);
      await penConn.execute('UPDATE fb_entity_transfers SET owner_player_id=? WHERE owner_player_id=?', [newId, oldId]);
      await stenConn.execute('UPDATE fb_audit_log SET player_id=? WHERE player_id=?', [newId, oldId]);
      await stenConn.execute('UPDATE fb_portal_arrivals SET player_id=? WHERE player_id=?', [newId, oldId]);
    } finally {
      await penConn.query('SET FOREIGN_KEY_CHECKS=1');
    }
  }

  async function refactorPcdId(conn, oldPcdId, newPcdId) {
    const penConn = (pool.isIndividual && conn._get) ? await conn._get('pen') : conn;
    const stenConn = (pool.isIndividual && conn._get) ? await conn._get('sten') : conn;
    await penConn.query('SET FOREIGN_KEY_CHECKS=0');
    try {
      await penConn.execute('UPDATE fb_pcds SET pcd_id=? WHERE pcd_id=?', [newPcdId, oldPcdId]);
      await penConn.execute('UPDATE fb_pcd_chest SET pcd_id=? WHERE pcd_id=?', [newPcdId, oldPcdId]);
      await penConn.execute('UPDATE fb_pcd_custom_entries SET pcd_id=? WHERE pcd_id=?', [newPcdId, oldPcdId]);
      await penConn.execute('UPDATE fb_pcd_ownership SET pcd_id=? WHERE pcd_id=?', [newPcdId, oldPcdId]);
      await penConn.execute('UPDATE fb_entity_transfers SET pcd_id=? WHERE pcd_id=?', [newPcdId, oldPcdId]);
      await penConn.execute('UPDATE fb_pcd_members SET pcd_id=? WHERE pcd_id=?', [newPcdId, oldPcdId]);
      await penConn.execute('UPDATE fb_pcd_mgmt_requests SET pcd_id=? WHERE pcd_id=?', [newPcdId, oldPcdId]);
      await penConn.execute('UPDATE fb_state_snapshots SET pcd_id=? WHERE pcd_id=?', [newPcdId, oldPcdId]);
      await stenConn.execute('UPDATE fb_audit_log SET pcd_id=? WHERE pcd_id=?', [newPcdId, oldPcdId]);
    } finally {
      await penConn.query('SET FOREIGN_KEY_CHECKS=1');
    }
  }

  function clientIpOf(req) {
    return String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim().slice(0, 64);
  }

  function getArchInfo() {
    if (typeof pool.getArchitectureInfo === 'function') return pool.getArchitectureInfo();
    return { architectureMode: 'communal', architectureLocked: false, penDatabase: 'futurebridge', stenDatabase: 'futurebridge', separateDatabases: false };
  }

  async function handleAdminRoute(req, res, url) {
    if (!url.pathname.startsWith('/v1/api-admin/') && !url.pathname.startsWith('/v1/setup/') && url.pathname !== '/v1/auth/request-operator') return false;

    // 0. Check whether permanent API Admin credentials exist in DB (requires enrolled SPI server).
    if (req.method === 'GET' && url.pathname === '/v1/api-admin/status') {
      const serverAuth = await authorizeAnySpiServer(req);
      if (!serverAuth) {
        sendJson(res, 401, { error: 'spi_server_auth_failed', message: 'Enrolled server token required.' });
        return true;
      }
      const row = await getApiAdminRow();
      if (!row) {
        sendJson(res, 200, {
          configured: false,
          suggestedUsername: 'admin',
          suggestedPassword: generateAdminPassword()
        });
        return true;
      }
      sendJson(res, 200, {
        configured: true,
        username: row.api_username,
        apiKeyPrefix: row.api_key_prefix
      });
      return true;
    }

    // 0. Public status (NO auth, returns ONLY configured boolean — zero secrets or username!)
    if (req.method === 'GET' && url.pathname === '/v1/api-admin/public-status') {
      const row = await getApiAdminRow();
      sendJson(res, 200, { configured: !!row });
      return true;
    }

    // Public setup status & wizard save (no secrets returned!)
    if (req.method === 'GET' && url.pathname === '/v1/setup/status') {
      const adminRow = await getApiAdminRow();
      const [srvCount] = await pool.query('SELECT COUNT(*) AS c FROM fb_sten_servers');
      let dbOk = true;
      try {
        if (typeof pool.ping === 'function') await pool.ping();
        else await pool.query('SELECT 1');
      } catch { dbOk = false; }
      sendJson(res, 200, {
        configured: !!adminRow,
        dbOk,
        serverCount: Number(srvCount[0]?.c || 0),
        apiVersion,
        uptimeSeconds: Math.floor(process.uptime()),
        ...getArchInfo()
      });
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/v1/setup/save') {
      const ipScope = `setup:${clientIpOf(req)}`;
      const limit = await checkRateLimit(ipScope);
      if (!limit.allowed) {
        sendJson(res, 429, { error: 'rate_limited', retryAfterSeconds: limit.retryAfterSeconds, message: 'Too many setup attempts. Please wait and retry.' });
        return true;
      }
      const existing = await getApiAdminRow();
      if (existing) {
        sendJson(res, 409, { error: 'already_configured', message: 'API is already initialized. Sign in to the dashboard.' });
        return true;
      }
      const b = await readJson(req);
      const username = String(b.username || '').trim();
      const rawPassword = typeof b.password === 'string' && b.password.trim() ? b.password.trim() : generateAdminPassword();
      if (!/^[A-Za-z0-9_.-]{3,64}$/.test(username)) {
        await recordRateLimitFailure(ipScope);
        sendJson(res, 400, { error: 'invalid_username', message: 'Username must be 3-64 characters.' });
        return true;
      }
      if (rawPassword.length < 8 || rawPassword.length > 128) {
        await recordRateLimitFailure(ipScope);
        sendJson(res, 400, { error: 'invalid_password', message: 'Password must be 8-128 characters.' });
        return true;
      }
      const requestedArch = String(b.architectureMode || getArchInfo().architectureMode || 'communal').trim().toLowerCase();
      if (requestedArch !== 'communal' && requestedArch !== 'individual') {
        sendJson(res, 400, { error: 'invalid_architecture_mode', message: 'Architecture mode must be communal or individual.' });
        return true;
      }
      let archInfo = getArchInfo();
      if (archInfo.architectureLocked && archInfo.architectureMode !== requestedArch) {
        sendJson(res, 409, { error: 'architecture_locked', message: 'Architecture mode is locked. Perform a Factory Reset to change between Communal and Individual.' });
        return true;
      }
      if (typeof pool.switchModeOnSetup === 'function') {
        try {
          archInfo = await pool.switchModeOnSetup(requestedArch, {
            penDbName: b.penDatabase,
            stenDbName: b.stenDatabase,
            initSchema
          });
        } catch (err) {
          sendJson(res, 400, { error: 'architecture_setup_failed', message: err.message });
          return true;
        }
      }
      const apiKey = generateApiKey();
      const apiKeyPrefix = `${apiKey.slice(0, 10)}...`;
      const displayName = typeof b.displayName === 'string' && b.displayName.trim() ? b.displayName.trim().slice(0, 80) : `${username} (Operator)`;
      const email = typeof b.email === 'string' && b.email.trim() ? b.email.trim().slice(0, 160) : null;
      await pool.execute(
        'INSERT INTO fb_api_admin(singleton_id, api_username, api_key_hash, api_key_prefix, password_hash, display_name, email, role) VALUES (1,?,?,?,?,?,?,?)',
        [username, hashSecret(apiKey), apiKeyPrefix, hashSecret(rawPassword), displayName, email, 'Admin']
      );
      await pool.execute(
        "INSERT INTO fb_settings(setting_key, value_json) VALUES ('architecture_mode', ?) ON DUPLICATE KEY UPDATE value_json=VALUES(value_json)",
        [JSON.stringify(archInfo.architectureMode)]
      );
      if (typeof b.difficulty === 'string' && ['peaceful', 'easy', 'normal', 'hard'].includes(b.difficulty.toLowerCase())) {
        await setDifficulty(b.difficulty.toLowerCase());
      }
      if (typeof b.homeJoinOnly === 'boolean') await setHomeJoinOnly(b.homeJoinOnly);
      if (typeof b.crossMessagingEnabled === 'boolean') await setCrossMessagingEnabled(b.crossMessagingEnabled);
      if (typeof b.forceAutoIfSync === 'boolean') await setForceAutoIfSync(b.forceAutoIfSync);
      if (typeof b.worldSyncEnabled === 'boolean' && typeof setWorldSyncConfig === 'function') {
        await setWorldSyncConfig({ enabled: b.worldSyncEnabled });
      }
      await clearRateLimit(ipScope);
      const { token, expiresAt } = await issueAdminSession(username);
      await auditEvent('api_setup_complete', archInfo.architectureMode);
      sendJson(res, 201, {
        status: 'configured',
        username,
        apiKey,
        apiKeyPrefix,
        password: rawPassword,
        apiSessionToken: token,
        expiresAt,
        ...archInfo
      });
      return true;
    }

    // Public Operator Account Request submission (pending admin review).
    if (req.method === 'POST' && url.pathname === '/v1/auth/request-operator') {
      const ipScope = `op_req:${clientIpOf(req)}`;
      const limit = await checkRateLimit(ipScope);
      if (!limit.allowed) {
        sendJson(res, 429, { error: 'rate_limited', retryAfterSeconds: limit.retryAfterSeconds, message: 'Too many requests. Please wait before submitting again.' });
        return true;
      }
      const b = await readJson(req);
      const desiredUsername = String(b.desiredUsername || b.username || '').trim();
      const email = String(b.email || '').trim();
      const reason = String(b.reason || '').trim();
      if (!/^[A-Za-z0-9_.-]{3,64}$/.test(desiredUsername)) {
        await recordRateLimitFailure(ipScope);
        sendJson(res, 400, { error: 'invalid_username', message: 'Desired username must be 3-64 characters (letters, numbers, _, ., -).' });
        return true;
      }
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 160) {
        await recordRateLimitFailure(ipScope);
        sendJson(res, 400, { error: 'invalid_email', message: 'Please enter a valid email address.' });
        return true;
      }
      if (reason.length < 5 || reason.length > 500) {
        await recordRateLimitFailure(ipScope);
        sendJson(res, 400, { error: 'invalid_reason', message: 'Reason must be 5-500 characters.' });
        return true;
      }
      await recordRateLimitFailure(ipScope);
      const requestId = randomUUID();
      await pool.execute(
        "INSERT INTO fb_operator_requests(request_id, desired_username, email, reason, status) VALUES (?,?,?,?,'pending')",
        [requestId, desiredUsername, email, reason]
      );
      await auditEvent('operator_account_request', 'pending');
      const admRow = await getApiAdminRow();
      if (admRow?.email) {
        void sendEmail({
          to: admRow.email,
          subject: '[FutureBridge] New Operator Account Request',
          text: `Username: ${desiredUsername}\nEmail: ${email}\nReason: ${reason}\n\nReview in API Account -> Access & Requests.`
        });
      }
      sendJson(res, 201, { status: 'submitted', requestId, message: 'Request submitted! The FutureBridge API administrator will review your request.' });
      return true;
    }

    // 0a. First-time permanent registration (ONLY allowed when fb_api_admin is empty; requires enrolled SPI server).
    if (req.method === 'POST' && url.pathname === '/v1/api-admin/register') {
      const serverAuth = await authorizeAnySpiServer(req);
      if (!serverAuth) {
        sendJson(res, 401, { error: 'spi_server_auth_failed', message: 'Enrolled server token required.' });
        return true;
      }
      const b = await readJson(req);
      const username = String(b.username || '').trim();
      const rawPassword = typeof b.password === 'string' && b.password.trim()
        ? b.password.trim()
        : generateAdminPassword();
      if (!/^[A-Za-z0-9_.-]{3,64}$/.test(username)) {
        sendJson(res, 400, { error: 'invalid_username', message: 'API username must be 3-64 characters (letters, numbers, _, ., -).' });
        return true;
      }
      if (rawPassword.length < 8 || rawPassword.length > 128) {
        sendJson(res, 400, { error: 'invalid_password', message: 'API password must be 8-128 characters.' });
        return true;
      }
      const apiKey = generateApiKey();
      const apiKeyPrefix = `${apiKey.slice(0, 10)}...`;
      const apiKeyHash = hashSecret(apiKey);
      const passwordHash = hashSecret(rawPassword);
      try {
        await pool.execute(
          'INSERT INTO fb_api_admin(singleton_id, api_username, api_key_hash, api_key_prefix, password_hash) VALUES (1,?,?,?,?)',
          [username, apiKeyHash, apiKeyPrefix, passwordHash]
        );
      } catch (e) {
        if (e && (e.code === 'ER_DUP_ENTRY' || e.errno === 1062)) {
          sendJson(res, 409, {
            error: 'already_configured',
            message: 'API credentials are already set. Reset them from the API server terminal if needed.'
          });
          return true;
        }
        throw e;
      }
      const { token, expiresAt } = await issueAdminSession(username);
      const serverRef = serverAuth.serverId || 'admin';
      await auditEvent('api_admin_register', 'ok', { serverId: serverAuth.serverId || null });
      console.log(`[API Admin] First-time credentials registered via server=${serverRef}.`);
      sendJson(res, 201, {
        status: 'registered',
        username,
        apiKey,
        apiKeyPrefix,
        password: rawPassword,
        apiSessionToken: token,
        expiresAt
      });
      return true;
    }

    // 1. Operator API Login (accepts API Username OR API Key + Password, checked against fb_api_admin).
    if (req.method === 'POST' && url.pathname === '/v1/api-admin/login') {
      const ipScope = `adm_login:${clientIpOf(req)}`;
      const limit = await checkRateLimit(ipScope);
      if (!limit.allowed) {
        sendJson(res, 429, { error: 'rate_limited', retryAfterSeconds: limit.retryAfterSeconds, message: `Too many failed login attempts. Try again in ${limit.retryAfterSeconds}s.` });
        return true;
      }
      const row = await getApiAdminRow();
      if (!row) {
        sendJson(res, 409, {
          error: 'api_admin_not_configured',
          message: 'API credentials have not been set up yet. Open My API to register.'
        });
        return true;
      }
      const b = await readJson(req);
      const identifier = String(b.username || b.apiKey || '').trim();
      const password = String(b.password || '').trim();
      const userMatch = safeTokenEqual(identifier.toLowerCase(), String(row.api_username).toLowerCase());
      const keyMatch = identifier.startsWith('fbk_') && verifySecret(identifier, row.api_key_hash);
      const passMatch = verifySecret(password, row.password_hash);
      if (!identifier || !password || !(userMatch || keyMatch) || !passMatch) {
        await recordRateLimitFailure(ipScope);
        await auditEvent('api_admin_login', 'denied');
        console.warn('[API Admin] Login denied (credential mismatch).');
        sendJson(res, 401, { error: 'api_admin_auth_failed', message: 'Invalid API username/key or password.' });
        return true;
      }
      await clearRateLimit(ipScope);
      const clientIp = clientIpOf(req);
      await pool.execute('UPDATE fb_api_admin SET last_login_at=CURRENT_TIMESTAMP(3), last_login_ip=? WHERE singleton_id=1', [clientIp]).catch(() => {});
      const { token, expiresAt } = await issueAdminSession(row.api_username);
      await auditEvent('api_admin_login', 'ok');
      console.log('[API Admin] Login succeeded.');
      sendJson(res, 200, {
        status: 'authenticated',
        username: row.api_username,
        apiKeyPrefix: row.api_key_prefix,
        apiSessionToken: token,
        expiresAt
      });
      return true;
    }

    // All remaining /v1/api-admin/* routes require a valid My API session token!
    const admin = await authorizeAdminSession(req);
    if (!admin) {
      sendJson(res, 401, { error: 'api_admin_session_invalid', message: 'Please log in to My API again.' });
      return true;
    }

    // 2. API Summary (explicitly split across PEN & STEN pools so Individual mode works cleanly!)
    if (req.method === 'GET' && url.pathname === '/v1/api-admin/summary') {
      const freezes = await getFreezeMap();
      const penTarget = pool.penPool || pool;
      const stenTarget = pool.stenPool || pool;
      const [penCounts] = await penTarget.query(`
        SELECT 'ppi' AS k, COUNT(*) AS c FROM fb_ppi
        UNION ALL SELECT 'pcd', COUNT(*) FROM fb_pcds
        UNION ALL SELECT 'entries', COUNT(*) FROM fb_pcd_chest
        UNION ALL SELECT 'customEntries', COUNT(*) FROM fb_pcd_custom_entries
        UNION ALL SELECT 'pds', COUNT(*) FROM fb_state_snapshots
        UNION ALL SELECT 'ownedEntities', COUNT(*) FROM fb_pcd_ownership WHERE status IN ('active','in_transit','quarantined')
        UNION ALL SELECT 'quarantinedEntities', COUNT(*) FROM fb_entity_transfers WHERE status='quarantined'
      `);
      const [stenCounts] = await stenTarget.query(`
        SELECT 'spi' AS k, COUNT(*) AS c FROM fb_sten_servers
        UNION ALL SELECT 'portals', COUNT(*) FROM fb_portals
      `);
      const stats = Object.fromEntries([...penCounts, ...stenCounts].map(r => [r.k, Number(r.c)]));
      const adminRow = await getApiAdminRow();
      const forceAutoIfSync = await getForceAutoIfSync();
      const sharedPcdEnabled = await getSharedPcdEnabled();
      const crossMessagingEnabled = await getCrossMessagingEnabled();
      const homeRespawnEnabled = await getHomeRespawnEnabled();
      const homeJoinOnly = await getHomeJoinOnly();
      const lastSessionJoin = await getLastSessionJoin();
      const forceNewcomersHome = await getForceNewcomersHome();
      const difficulty = await getDifficulty();
      const portalsEnabled = await getPortalsEnabled();
      const allowlistEnabled = await getAllowlistEnabled();
      const serverAllowlist = await getServerAllowlist();
      const serverBlocklist = await getServerBlocklist();
      const panicMode = await getPanicMode();
      const lockdownMode = await getLockdownMode();
      const worldSync = typeof getWorldSyncConfig === 'function' ? await getWorldSyncConfig() : { enabled: false, gamerules: {}, weather: 'clear', timeOfDay: 1000 };
      const experimentalFeatures = typeof getExperimentalFeatures === 'function' ? await getExperimentalFeatures() : { entityPortalSync: false, customPcdEntries: false };
      const customPcdPolicy = typeof getCustomPcdPolicy === 'function' ? await getCustomPcdPolicy() : normalizeCustomPcdPolicy(DEFAULT_CUSTOM_PCD_POLICY);
      const [pendingOpReqs] = await pool.query("SELECT COUNT(*) AS c FROM fb_operator_requests WHERE status='pending'").catch(() => [[{ c: 0 }]]);
      const [pendingSpiReqs] = await pool.execute("SELECT COUNT(*) AS c FROM fb_spi_requests WHERE status='pending' AND expires_at_ms>?", [Date.now()]).catch(() => [[{ c: 0 }]]);
      const [pendingAToS] = await pool.query("SELECT COUNT(*) AS c FROM fb_sten_servers WHERE status='pending_approval'").catch(() => [[{ c: 0 }]]);
      const [activeSess] = await pool.execute('SELECT COUNT(*) AS c FROM fb_api_sessions WHERE expires_at_ms>?', [Date.now()]).catch(() => [[{ c: 1 }]]);
      const [lastSnap] = await pool.query('SELECT created_at FROM fb_state_snapshots ORDER BY created_at DESC LIMIT 1').catch(() => [[]]);
      const [recentAudit] = await pool.query('SELECT event_type AS eventType, outcome, server_id AS serverId, created_at AS createdAt FROM fb_audit_log ORDER BY created_at DESC LIMIT 8').catch(() => [[]]);
      const [servers] = await pool.query('SELECT server_id AS serverId, display_name AS serverName, status, transfer_host AS transferHost, transfer_port AS transferPort, server_provider AS serverProvider, mc_version AS mcVersion, is_home_server AS isHomeServer, last_seen_at AS lastSeenAt FROM fb_sten_servers ORDER BY server_id');
      sendJson(res, 200, {
        username: admin.username,
        apiKeyPrefix: adminRow?.api_key_prefix || null,
        adminProfile: adminRow ? formatAdminProfile(adminRow) : null,
        freezes,
        settings: { forceAutoIfSync, sharedPcdEnabled, crossMessagingEnabled, homeRespawnEnabled, homeJoinOnly, lastSessionJoin, forceNewcomersHome, difficulty, portalsEnabled, allowlistEnabled, panicMode, lockdownMode, worldSync, experimentalFeatures, customPcdPolicy },
        lists: { allowlist: serverAllowlist, blocklist: serverBlocklist },
        stats,
        activeSessions: Number(activeSess[0]?.c || 1),
        pendingOperatorRequests: Number(pendingOpReqs[0]?.c || 0),
        pendingSpiRequests: Number(pendingSpiReqs[0]?.c || 0),
        pendingAToSServers: Number(pendingAToS[0]?.c || 0),
        lastPdsSaveAt: lastSnap[0]?.created_at || null,
        uptimeSeconds: Math.floor(process.uptime()),
        recentActivity: recentAudit,
        updateSummary: typeof getCachedUpdateSummary === 'function' ? getCachedUpdateSummary() : { updateAvailable: false, latestTag: null, status: 'unchecked' },
        smtpConfigured: isSmtpConfigured(),
        apiVersion,
        ...getArchInfo(),
        dbAdminerEnabled: process.env.FB_DB_ADMINER_ENABLED === 'true',
        servers: servers.map(s => ({ ...s, isHomeServer: !!s.isHomeServer }))
      });
      return true;
    }

    // 2c-2. Server-wide cross-messaging toggle (default ON)
    if (req.method === 'POST' && url.pathname === '/v1/api-admin/settings/cross-messaging') {
      const b = await readJson(req);
      if (typeof b.enabled !== 'boolean') { sendJson(res, 400, { error: 'Expected boolean enabled' }); return true; }
      const crossMessagingEnabled = await setCrossMessagingEnabled(b.enabled);
      await auditEvent('api_cross_messaging_toggle', crossMessagingEnabled ? 'enabled' : 'disabled');
      sendJson(res, 200, { status: 'updated', crossMessagingEnabled });
      return true;
    }

    // 2c-2b. Global Home Server Death Respawn toggle (default ON)
    if (req.method === 'POST' && url.pathname === '/v1/api-admin/settings/home-respawn') {
      const b = await readJson(req);
      if (typeof b.enabled !== 'boolean') { sendJson(res, 400, { error: 'Expected boolean enabled' }); return true; }
      const homeRespawnEnabled = await setHomeRespawnEnabled(b.enabled);
      await auditEvent('api_home_respawn_toggle', homeRespawnEnabled ? 'enabled' : 'disabled');
      sendJson(res, 200, { status: 'updated', homeRespawnEnabled });
      return true;
    }

    // 2c-2c. Home-only direct join lock (mutually exclusive with lastSessionJoin)
    if (req.method === 'POST' && url.pathname === '/v1/api-admin/settings/home-join-only') {
      const b = await readJson(req);
      if (typeof b.enabled !== 'boolean') { sendJson(res, 400, { error: 'Expected boolean enabled' }); return true; }
      const homeJoinOnly = await setHomeJoinOnly(b.enabled);
      await auditEvent('api_home_join_only_toggle', homeJoinOnly ? 'enabled' : 'disabled');
      sendJson(res, 200, { status: 'updated', homeJoinOnly, lastSessionJoin: await getLastSessionJoin() });
      return true;
    }

    // 2c-2c2. Last Session Join (mutually exclusive with homeJoinOnly — redirects player to last server + pos)
    if (req.method === 'POST' && url.pathname === '/v1/api-admin/settings/last-session-join') {
      const b = await readJson(req);
      if (typeof b.enabled !== 'boolean') { sendJson(res, 400, { error: 'Expected boolean enabled' }); return true; }
      const lastSessionJoin = await setLastSessionJoin(b.enabled);
      await auditEvent('api_last_session_join_toggle', lastSessionJoin ? 'enabled' : 'disabled');
      sendJson(res, 200, { status: 'updated', lastSessionJoin, homeJoinOnly: await getHomeJoinOnly() });
      return true;
    }

    // 2c-2c3. Force Newcomers to Home (default ON — independent; kicks players without a PPI on non-home servers)
    if (req.method === 'POST' && url.pathname === '/v1/api-admin/settings/force-newcomers-home') {
      const b = await readJson(req);
      if (typeof b.enabled !== 'boolean') { sendJson(res, 400, { error: 'Expected boolean enabled' }); return true; }
      const forceNewcomersHome = await setForceNewcomersHome(b.enabled);
      await auditEvent('api_force_newcomers_home_toggle', forceNewcomersHome ? 'enabled' : 'disabled');
      sendJson(res, 200, { status: 'updated', forceNewcomersHome });
      return true;
    }

    // 2c-2d. Synchronized game difficulty across all servers
    if (req.method === 'POST' && url.pathname === '/v1/api-admin/settings/difficulty') {
      const b = await readJson(req);
      const diff = String(b.difficulty || '').toLowerCase();
      if (!['peaceful', 'easy', 'normal', 'hard'].includes(diff)) { sendJson(res, 400, { error: 'Expected peaceful|easy|normal|hard' }); return true; }
      await setDifficulty(diff);
      await auditEvent('api_difficulty_set', diff);
      sendJson(res, 200, { status: 'updated', difficulty: diff });
      return true;
    }

    // 2c-2d1. Experimental Features Flags (FB122926-0431)
    if (req.method === 'GET' && url.pathname === '/v1/api-admin/settings/experimental') {
      const features = await getExperimentalFeatures();
      sendJson(res, 200, { features });
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/v1/api-admin/settings/experimental') {
      const b = await readJson(req);
      const patch = b && typeof b === 'object' && !Array.isArray(b) && Object.prototype.hasOwnProperty.call(b, 'features') ? b.features : b;
      const result = await setExperimentalFeatures(patch);
      if (!result.ok) {
        sendJson(res, 400, { error: result.error, feature: result.feature || null, message: result.message });
        return true;
      }
      const eps = result.features.entityPortalSync === true ? '1' : '0';
      const cpcd = result.features.customPcdEntries === true ? '1' : '0';
      await auditEvent('experimental_feature_updated', `eps=${eps},cpcd=${cpcd}`);
      sendJson(res, 200, { status: 'updated', features: result.features });
      return true;
    }

    // 2c-2d1b. Custom PCD Entries Policy (FB122426-1131 / Issue #7)
    if (req.method === 'GET' && url.pathname === '/v1/api-admin/custom-pcd/policy') {
      const policy = await getCustomPcdPolicy();
      sendJson(res, 200, {
        policy,
        limits: POLICY_LIMITS,
        reservedNamespaces: [...RESERVED_NAMESPACES]
      });
      return true;
    }
    if (req.method === 'PUT' && url.pathname === '/v1/api-admin/custom-pcd/policy') {
      let b;
      try { b = await readJson(req); } catch { sendJson(res, 400, { error: 'invalid_json', message: 'Invalid JSON request body.' }); return true; }
      const result = await setCustomPcdPolicy(b);
      if (!result.ok) {
        sendJson(res, 400, { error: result.error, message: result.message });
        return true;
      }
      await auditEvent('api_custom_pcd_policy_update', result.policy.enabled ? result.policy.mode : 'disabled');
      sendJson(res, 200, { status: 'updated', policy: result.policy, clamped: result.clamped || [] });
      return true;
    }

    // 2c-2d2. Entity Portal Transfer Policy & Operator Quarantine Recovery (FB122526-1226)
    if (req.method === 'GET' && url.pathname === '/v1/api-admin/settings/entity-transfers') {
      const policy = await getEntityTransferPolicy();
      sendJson(res, 200, { policy, tier0HardBlocked: tier0HardBlockedEntities });
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/v1/api-admin/settings/entity-transfers') {
      const b = await readJson(req);
      const result = await setEntityTransferPolicy(b, { strict: true });
      if (!result.ok) {
        sendJson(res, 400, { error: result.error, message: result.message });
        return true;
      }
      await auditEvent('entity_transfer_policy_updated', 'ok');
      sendJson(res, 200, { status: 'updated', policy: result.policy, tier0HardBlocked: tier0HardBlockedEntities });
      return true;
    }
    if (req.method === 'GET' && url.pathname === '/v1/api-admin/entities/transfers') {
      const validStatuses = new Set(['staging', 'pending', 'claimed', 'spawned', 'quarantined', 'rollback_claimed', 'rolled_back', 'cancelled', 'expired']);
      const statusParam = url.searchParams.get('status');
      const statuses = statusParam
        ? statusParam.split(',').map(s => s.trim()).filter(s => validStatuses.has(s))
        : ['quarantined', 'pending', 'claimed', 'rollback_claimed'];
      const serverIdFilter = url.searchParams.get('serverId');
      const rawLimit = Number(url.searchParams.get('limit') || 50);
      const limit = Number.isInteger(rawLimit) ? Math.max(1, Math.min(200, rawLimit)) : 50;

      const where = [];
      const params = [];
      if (statuses.length) {
        where.push(`status IN (${statuses.map(() => '?').join(',')})`);
        params.push(...statuses);
      }
      if (serverIdFilter && serverIdFilter.trim()) {
        where.push('(source_server_id=? OR target_server_id=?)');
        params.push(serverIdFilter.trim(), serverIdFilter.trim());
      }
      const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const [rows] = await pool.execute(
        `SELECT transfer_id AS transferId, operation_id AS operationId, ownership_id AS ownershipId, entity_uid AS entityUid,
                owner_player_id AS ownerPlayerId, pcd_id AS pcdId, source_server_id AS sourceServerId, target_server_id AS targetServerId,
                source_portal_id AS sourcePortalId, target_portal_id AS targetPortalId, transfer_mode AS transferMode,
                entity_type_id AS entityTypeId, payload_bytes AS payloadBytes, status, claimed_by_server_id AS claimedByServerId,
                retry_count AS retryCount, quarantine_reason AS quarantineReason, expires_at_ms AS expiresAtMs,
                created_at AS createdAt, updated_at AS updatedAt, completed_at AS completedAt
         FROM fb_entity_transfers
         ${whereSql}
         ORDER BY updated_at DESC
         LIMIT ${limit}`,
        params
      );
      sendJson(res, 200, {
        transfers: rows.map(r => ({
          ...r,
          payloadBytes: Number(r.payloadBytes || 0),
          retryCount: Number(r.retryCount || 0),
          expiresAtMs: Number(r.expiresAtMs || 0)
        }))
      });
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/v1/api-admin/entities/action') {
      const b = await readJson(req);
      if (!validUuid(b.transferId) || !['retry', 'force_rollback', 'purge'].includes(b.action)) {
        sendJson(res, 400, { error: 'Expected transferId and action retry|force_rollback|purge' });
        return true;
      }
      const policy = await getEntityTransferPolicy();
      const now = Date.now();
      const conn = await pool.getConnection();
      let ownerPlayerId = null;
      try {
        await conn.beginTransaction();
        const [rows] = await conn.execute('SELECT * FROM fb_entity_transfers WHERE transfer_id=? FOR UPDATE', [b.transferId]);
        if (!rows.length) { await conn.rollback(); sendJson(res, 404, { error: 'transfer_not_found' }); return true; }
        const row = rows[0];
        ownerPlayerId = row.owner_player_id;

        if (b.action === 'retry') {
          if (row.status !== 'quarantined') {
            await conn.rollback();
            sendJson(res, 409, { error: 'only_quarantined_can_retry', currentStatus: row.status });
            return true;
          }
          const nextExp = now + (policy.pendingTtlMs || 180000);
          await conn.execute(
            "UPDATE fb_entity_transfers SET status='pending', retry_count=0, quarantine_reason=NULL, claim_token=NULL, claim_expires_ms=NULL, claimed_by_server_id=NULL, expires_at_ms=?, updated_at=CURRENT_TIMESTAMP(3) WHERE transfer_id=?",
            [nextExp, b.transferId]
          );
          if (row.ownership_id) {
            await conn.execute(
              "UPDATE fb_pcd_ownership SET status='in_transit', active_transfer_id=?, updated_at=CURRENT_TIMESTAMP(3) WHERE ownership_id=?",
              [b.transferId, row.ownership_id]
            );
          }
          await conn.commit();
          await auditEvent('api_entity_transfer_retry', 'ok', { playerId: ownerPlayerId, serverId: row.target_server_id });
          sendJson(res, 200, { status: 'pending', transferId: b.transferId, expiresAtMs: nextExp });
          return true;
        }

        if (b.action === 'force_rollback') {
          if (['claimed', 'spawned'].includes(row.status)) {
            await conn.rollback();
            sendJson(res, 409, { error: 'cannot_rollback_claimed_or_spawned', currentStatus: row.status });
            return true;
          }
          const canForceRollback =
            row.status === 'pending' ||
            row.status === 'quarantined' ||
            (row.status === 'rollback_claimed' && row.claim_expires_ms !== null && Number(row.claim_expires_ms) <= now);
          if (!canForceRollback) {
            await conn.rollback();
            sendJson(res, 409, { error: 'cannot_rollback_in_current_state', currentStatus: row.status });
            return true;
          }
          const qExp = now + (policy.quarantineTtlMs || 86400000);
          await conn.execute(
            "UPDATE fb_entity_transfers SET status='quarantined', quarantine_reason='operator_rollback_requested', claim_token=NULL, claim_expires_ms=NULL, claimed_by_server_id=NULL, expires_at_ms=?, updated_at=CURRENT_TIMESTAMP(3) WHERE transfer_id=?",
            [qExp, b.transferId]
          );
          if (row.ownership_id) {
            await conn.execute(
              "UPDATE fb_pcd_ownership SET status='quarantined', active_transfer_id=?, updated_at=CURRENT_TIMESTAMP(3) WHERE ownership_id=?",
              [b.transferId, row.ownership_id]
            );
          }
          await conn.commit();
          await auditEvent('api_entity_transfer_force_rollback', 'ok', { playerId: ownerPlayerId, serverId: row.source_server_id });
          sendJson(res, 200, { status: 'quarantined', transferId: b.transferId, reason: 'operator_rollback_requested' });
          return true;
        }

        if (b.action === 'purge') {
          if (!['quarantined', 'expired', 'cancelled'].includes(row.status)) {
            await conn.rollback();
            sendJson(res, 409, { error: 'only_quarantined_or_expired_can_purge', currentStatus: row.status });
            return true;
          }
          await conn.execute('DELETE FROM fb_entity_transfers WHERE transfer_id=?', [b.transferId]);
          if (row.ownership_id) {
            await conn.execute(
              "UPDATE fb_pcd_ownership SET status='released', active_transfer_id=NULL, revision=revision+1, updated_at=CURRENT_TIMESTAMP(3) WHERE ownership_id=?",
              [row.ownership_id]
            );
          }
          await conn.commit();
          await auditEvent('api_entity_transfer_purged', 'ok', { playerId: ownerPlayerId, serverId: row.source_server_id });
          sendJson(res, 200, { status: 'purged', transferId: b.transferId });
          return true;
        }
      } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
    }

    // 2c-2e. Portals Dashboard (Web exclusive): list, toggle, revoke, delete, network flow control
    if (req.method === 'GET' && url.pathname === '/v1/api-admin/portals/list') {
      const [rows] = await pool.query(
        'SELECT portal_id AS portalId, pattern_key AS pairKey, server_id AS serverId, target_server_id AS targetServerId, dimension_id AS dimensionId, origin_x AS originX, origin_y AS originY, origin_z AS originZ, axis, color_key AS colorKey, active, created_at AS createdAt FROM fb_portals ORDER BY pattern_key, server_id'
      );
      const portalsEnabled = await getPortalsEnabled();
      const blockedPairs = await getPortalFlowBlocked();
      const pairMap = new Map();
      for (const r of rows) {
        if (!pairMap.has(r.pairKey)) pairMap.set(r.pairKey, { pairKey: r.pairKey, colorKey: r.colorKey, count: 0, activeCount: 0, blocked: blockedPairs.includes(r.pairKey) });
        const pm = pairMap.get(r.pairKey);
        pm.count++;
        if (r.active) pm.activeCount++;
      }
      sendJson(res, 200, {
        portalsEnabled,
        blockedPairs,
        pairs: [...pairMap.values()],
        portals: rows.map(r => ({ ...r, active: !!r.active, flowBlocked: !portalsEnabled || blockedPairs.includes(r.pairKey) }))
      });
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/v1/api-admin/portals/action') {
      const b = await readJson(req);
      const action = String(b.action || '');
      if (action === 'toggle_global') {
        if (typeof b.enabled !== 'boolean') { sendJson(res, 400, { error: 'Expected boolean enabled' }); return true; }
        const portalsEnabled = await setPortalsEnabled(b.enabled);
        await auditEvent('api_portals_global', portalsEnabled ? 'enabled' : 'disabled');
        sendJson(res, 200, { status: 'updated', portalsEnabled });
        return true;
      }
      if (action === 'toggle_pair_block') {
        const pairKey = String(b.pairKey || b.patternKey || '').trim();
        if (!pairKey) { sendJson(res, 400, { error: 'Expected pairKey' }); return true; }
        const cur = new Set(await getPortalFlowBlocked());
        const block = cur.has(pairKey) ? false : true;
        if (block) cur.add(pairKey); else cur.delete(pairKey);
        await setPortalFlowBlocked([...cur]);
        await auditEvent('api_portal_pair_flow', block ? 'blocked' : 'allowed');
        sendJson(res, 200, { status: 'updated', pairKey, blocked: block });
        return true;
      }
      if (action === 'revoke_pair') {
        const pairKey = String(b.pairKey || b.patternKey || '').trim();
        if (!pairKey) { sendJson(res, 400, { error: 'Expected pairKey' }); return true; }
        const [del] = await pool.execute('DELETE FROM fb_portals WHERE pattern_key=?', [pairKey]);
        bumpPortalVersion();
        await auditEvent('api_portal_pair_revoked', `count_${del.affectedRows || 0}`);
        sendJson(res, 200, { status: 'revoked', pairKey, deletedCount: Number(del.affectedRows || 0) });
        return true;
      }
      const portalId = String(b.portalId || '').trim();
      if (!validUuid(portalId)) { sendJson(res, 400, { error: 'Expected portalId' }); return true; }
      if (action === 'toggle_active') {
        const [pRows] = await pool.execute('SELECT active FROM fb_portals WHERE portal_id=? LIMIT 1', [portalId]);
        if (!pRows.length) { sendJson(res, 404, { error: 'portal_not_found' }); return true; }
        const next = !pRows[0].active;
        await pool.execute('UPDATE fb_portals SET active=? WHERE portal_id=?', [next ? 1 : 0, portalId]);
        bumpPortalVersion();
        sendJson(res, 200, { status: 'updated', portalId, active: next });
        return true;
      }
      if (action === 'delete') {
        const [pRows] = await pool.execute('SELECT pattern_key, server_id, target_server_id FROM fb_portals WHERE portal_id=? LIMIT 1', [portalId]);
        if (!pRows.length) { sendJson(res, 404, { error: 'portal_not_found' }); return true; }
        await pool.execute('DELETE FROM fb_portals WHERE portal_id=?', [portalId]);
        if (typeof recalculatePortalPair === 'function' && pRows[0].server_id && pRows[0].target_server_id) {
          await recalculatePortalPair(pRows[0].server_id, pRows[0].target_server_id);
        } else {
          await pool.execute('UPDATE fb_portals SET active=0 WHERE pattern_key=?', [pRows[0].pattern_key]);
        }
        bumpPortalVersion();
        sendJson(res, 200, { status: 'deleted', portalId });
        return true;
      }
      sendJson(res, 400, { error: 'invalid_portal_action' });
      return true;
    }

    // 2c-2f. Message Board (Web exclusive): send global, local, or private message
    if (req.method === 'GET' && url.pathname === '/v1/api-admin/messages/history') {
      sendJson(res, 200, { messages: getAdminMessageLog() });
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/v1/api-admin/messages/send') {
      const b = await readJson(req);
      const scope = String(b.scope || '');
      const msg = String(b.message || '').trim().slice(0, 280);
      if (!['global', 'local', 'private'].includes(scope) || !msg) {
        sendJson(res, 400, { error: 'Expected scope global|local|private and non-empty message' });
        return true;
      }
      let targetServerId = null;
      let targetPlayerId = null;
      if (scope === 'local') {
        targetServerId = String(b.targetServerId || '').trim();
        if (!targetServerId) { sendJson(res, 400, { error: 'targetServerId required for local messages' }); return true; }
      }
      if (scope === 'private') {
        const target = String(b.targetPlayer || '').trim();
        if (!target) { sendJson(res, 400, { error: 'targetPlayer (FB username or Player ID) required for private messages' }); return true; }
        const [pRows] = validUuid(target)
          ? await pool.execute('SELECT player_id FROM fb_ppi WHERE player_id=? LIMIT 1', [target])
          : await pool.execute('SELECT player_id FROM fb_ppi WHERE LOWER(fb_username)=LOWER(?) LIMIT 1', [target]);
        if (!pRows.length) { sendJson(res, 404, { error: 'player_not_found', message: 'No matching FutureBridge player found.' }); return true; }
        targetPlayerId = pRows[0].player_id;
      }
      const entry = pushAdminMessage({ scope, targetServerId, targetPlayerId, senderDisplay: admin.username, title: String(b.title || '').trim().slice(0, 64), message: msg });
      await auditEvent('api_message_board_send', scope);
      sendJson(res, 201, { status: 'sent', entry });
      return true;
    }

    // 2c-3. Request PCD Management access from primary owner (allowed even when allow_op_management=0!)
    if (req.method === 'POST' && url.pathname === '/v1/api-admin/pcd/request-management') {
      const b = await readJson(req);
      let row = null;
      if (validUuid(b.pcdId)) {
        const [r] = await pool.execute('SELECT pcd_id, player_id, allow_op_management FROM fb_pcds WHERE pcd_id=? LIMIT 1', [b.pcdId]);
        row = r[0] || null;
      } else if (typeof b.ownerFbUsername === 'string' && b.ownerFbUsername.trim() && typeof b.pcdName === 'string' && b.pcdName.trim()) {
        const [r] = await pool.execute(
          'SELECT p.pcd_id, p.player_id, p.allow_op_management FROM fb_pcds p JOIN fb_ppi pr ON pr.player_id=p.player_id WHERE LOWER(pr.fb_username)=LOWER(?) AND p.pcd_name_key=? LIMIT 1',
          [b.ownerFbUsername.trim(), b.pcdName.trim().toLowerCase()]
        );
        row = r[0] || null;
      } else {
        sendJson(res, 400, { error: 'Expected pcdId or ownerFbUsername + pcdName' });
        return true;
      }
      if (!row) { sendJson(res, 404, { error: 'pcd_not_found', message: 'No matching Cloud found.' }); return true; }
      if (row.allow_op_management) { sendJson(res, 200, { status: 'already_enabled', pcdId: row.pcd_id, message: 'Operator Management is already enabled on this Cloud.' }); return true; }
      const requestId = randomUUID();
      await pool.execute("DELETE FROM fb_pcd_mgmt_requests WHERE pcd_id=? AND status='pending'", [row.pcd_id]);
      await pool.execute(
        "INSERT INTO fb_pcd_mgmt_requests(request_id, pcd_id, owner_player_id, requested_by, status, created_at_ms) VALUES (?,?,?,?,'pending',?)",
        [requestId, row.pcd_id, row.player_id, admin.username, Date.now()]
      );
      await auditEvent('pcd_mgmt_requested', 'pending', { pcdId: row.pcd_id, playerId: row.player_id });
      sendJson(res, 201, { status: 'requested', requestId, pcdId: row.pcd_id, message: 'Management access request sent to the Cloud owner (visible in /pen -> My Cloud).' });
      return true;
    }

    // 2f. List & search opted-in PPIs (allow_op_management=1 ONLY)
    if (req.method === 'GET' && url.pathname === '/v1/api-admin/ppi/list') {
      const q = String(url.searchParams.get('q') || '').trim();
      const like = `%${q}%`;
      const now = Date.now();
      const basePpi = `SELECT p.player_id AS playerId, p.fb_username AS fbUsername, p.status, p.frozen, p.auto_if_sync AS autoIfSync, p.cross_messaging AS crossMessaging, p.created_at AS createdAt,
                              (SELECT MAX(e.expires_at_ms) FROM fb_export_tokens e WHERE e.player_id=p.player_id AND e.expires_at_ms>?) AS activeExportExpiresAtMs
                       FROM fb_ppi p WHERE p.allow_op_management=1`;
      const [rows] = q
        ? await pool.execute(`${basePpi} AND (p.player_id LIKE ? OR p.fb_username LIKE ?) ORDER BY p.created_at DESC LIMIT 200`, [now, like, like])
        : await pool.execute(`${basePpi} ORDER BY p.created_at DESC LIMIT 200`, [now]);
      const [blockRows] = await pool.query('SELECT player_id AS playerId, server_id AS serverId, reason, blocked_by AS blockedBy, created_at AS createdAt FROM fb_ppi_blocks ORDER BY created_at DESC').catch(() => [[]]);
      const blockMap = new Map();
      for (const br of blockRows) {
        if (!blockMap.has(br.playerId)) blockMap.set(br.playerId, []);
        blockMap.get(br.playerId).push(br);
      }
      sendJson(res, 200, {
        ppis: rows.map(r => {
          const blocks = blockMap.get(r.playerId) || [];
          return {
            ...r, frozen: !!r.frozen, autoIfSync: !!r.autoIfSync, crossMessaging: !!r.crossMessaging,
            hasActiveExport: !!r.activeExportExpiresAtMs,
            activeExportExpiresAtMs: r.activeExportExpiresAtMs ? Number(r.activeExportExpiresAtMs) : null,
            blocks,
            fullBlocked: blocks.some(b => b.serverId === '*')
          };
        })
      });
      return true;
    }

    if (req.method === 'GET' && url.pathname === '/v1/api-admin/spi/blocks') {
      const serverFilter = String(url.searchParams.get('serverId') || '').trim();
      const [rows] = serverFilter
        ? await pool.execute(
            `SELECT b.block_id AS blockId, b.player_id AS playerId, b.server_id AS serverId, b.reason, b.blocked_by AS blockedBy, b.created_at AS createdAt, p.fb_username AS fbUsername
             FROM fb_ppi_blocks b LEFT JOIN fb_ppi p ON p.player_id=b.player_id
             WHERE b.server_id IN (?, '*') ORDER BY b.created_at DESC`,
            [serverFilter]
          )
        : await pool.query(
            `SELECT b.block_id AS blockId, b.player_id AS playerId, b.server_id AS serverId, b.reason, b.blocked_by AS blockedBy, b.created_at AS createdAt, p.fb_username AS fbUsername
             FROM fb_ppi_blocks b LEFT JOIN fb_ppi p ON p.player_id=b.player_id
             ORDER BY b.created_at DESC LIMIT 200`
          );
      sendJson(res, 200, { blocks: rows });
      return true;
    }

    // 2g. List & search opted-in PCDs (p.allow_op_management=1 ONLY)
    if (req.method === 'GET' && url.pathname === '/v1/api-admin/pcd/list') {
      const q = String(url.searchParams.get('q') || '').trim();
      const like = `%${q}%`;
      const baseSql = `
        SELECT p.pcd_id AS pcdId, p.player_id AS ownerPlayerId, p.pcd_name AS pcdName, pr.fb_username AS ownerFbUsername, p.status, p.frozen, p.sharing_enabled AS sharingEnabled, p.revision,
               p.unowned_delete_at_ms AS unownedDeleteAtMs, p.updated_at AS updatedAt,
               (SELECT COUNT(*) FROM fb_pcd_chest c WHERE c.pcd_id=p.pcd_id) AS entryCount,
               (SELECT COUNT(*) FROM fb_pcd_custom_entries ce WHERE ce.pcd_id=p.pcd_id) AS customEntryCount,
               (SELECT COUNT(*) FROM fb_pcd_members m WHERE m.pcd_id=p.pcd_id AND m.status='active') + IF(p.player_id IS NULL, 0, 1) AS memberCount
        FROM fb_pcds p LEFT JOIN fb_ppi pr ON pr.player_id=p.player_id
        WHERE p.allow_op_management=1`;
      const [rows] = q
        ? await pool.execute(`${baseSql} AND (p.pcd_id LIKE ? OR p.pcd_name LIKE ? OR pr.fb_username LIKE ?) ORDER BY p.pcd_name LIMIT 200`, [like, like, like])
        : await pool.query(`${baseSql} ORDER BY p.pcd_name LIMIT 200`);
      sendJson(res, 200, { pcds: rows.map(r => ({
        ...r,
        pcdName: r.pcdName || generatePcdName(),
        unowned: !r.ownerPlayerId,
        frozen: !!r.frozen,
        sharingEnabled: !!r.sharingEnabled,
        entryCount: Number(r.entryCount),
        customEntryCount: Number(r.customEntryCount || 0),
        memberCount: Number(r.memberCount),
        integrity: 'healthy'
      })) });
      return true;
    }

    // 2h. Panic & Lockdown policies
    if (req.method === 'POST' && url.pathname === '/v1/api-admin/settings/panic') {
      const b = await readJson(req);
      if (typeof b.enabled !== 'boolean') { sendJson(res, 400, { error: 'Expected boolean enabled' }); return true; }
      const panicMode = await setPanicMode(b.enabled);
      const admRow = await getApiAdminRow();
      if (admRow?.email) {
        void sendEmail({
          to: admRow.email,
          subject: `[FutureBridge] Panic Mode ${panicMode ? 'ACTIVATED' : 'Disabled'}`,
          text: `Panic Mode was ${panicMode ? 'activated' : 'disabled'} by ${admin.username}.`
        });
      }
      sendJson(res, 200, { status: 'updated', panicMode });
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/v1/api-admin/settings/lockdown') {
      const b = await readJson(req);
      if (typeof b.enabled !== 'boolean') { sendJson(res, 400, { error: 'Expected boolean enabled' }); return true; }
      if (!b.enabled && !(await verifyAdminPassword(String(b.confirmPassword || '')))) {
        sendJson(res, 401, { error: 'invalid_api_password', message: 'API password confirmation required to lift Lockdown Mode.' });
        return true;
      }
      const lockdownMode = await setLockdownMode(b.enabled, `api-admin:${admin.username}`);
      const admRow = await getApiAdminRow();
      if (admRow?.email) {
        void sendEmail({
          to: admRow.email,
          subject: `[FutureBridge] Lockdown Mode ${lockdownMode ? 'ACTIVATED' : 'Lifted'}`,
          text: `Lockdown Mode was ${lockdownMode ? 'activated' : 'lifted'} by ${admin.username}.`
        });
      }
      sendJson(res, 200, { status: 'updated', lockdownMode });
      return true;
    }

    // 2i. Allowlist mode toggle & Allowlist/Blocklist management (mutual exclusion + auto-revoke on block!)
    if (req.method === 'POST' && url.pathname === '/v1/api-admin/settings/allowlist') {
      const b = await readJson(req);
      if (typeof b.enabled !== 'boolean') { sendJson(res, 400, { error: 'Expected boolean enabled' }); return true; }
      const allowlistEnabled = await setAllowlistEnabled(b.enabled);
      await auditEvent('api_allowlist_toggle', allowlistEnabled ? 'enabled' : 'disabled');
      sendJson(res, 200, { status: 'updated', allowlistEnabled });
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/v1/api-admin/spi/lists') {
      const b = await readJson(req);
      const serverId = String(b.serverId || '').trim();
      if (!/^[a-zA-Z0-9_-]{1,80}$/.test(serverId)) { sendJson(res, 400, { error: 'Invalid serverId' }); return true; }
      const allow = new Set(await getServerAllowlist());
      const block = new Set(await getServerBlocklist());
      let revoked = false;
      if (b.action === 'allow_add') {
        allow.add(serverId);
        block.delete(serverId); // mutually exclusive!
      } else if (b.action === 'allow_remove') {
        allow.delete(serverId);
      } else if (b.action === 'block_add') {
        block.add(serverId);
        allow.delete(serverId); // mutually exclusive!
        const [ex] = await pool.execute('SELECT server_id FROM fb_sten_servers WHERE server_id=? LIMIT 1', [serverId]);
        if (ex.length) {
          await revokeServerAccess(serverId, 'suspended');
          revoked = true;
        }
      } else if (b.action === 'block_remove') {
        block.delete(serverId);
        await pool.execute("UPDATE fb_sten_servers SET status='offline' WHERE server_id=? AND status='suspended'", [serverId]);
      } else {
        sendJson(res, 400, { error: 'Expected action allow_add|allow_remove|block_add|block_remove' });
        return true;
      }
      await setServerAllowlist([...allow]);
      await setServerBlocklist([...block]);
      await auditEvent(`spi_list_${b.action}`, serverId, { serverId });
      sendJson(res, 200, { status: 'updated', allowlist: [...allow], blocklist: [...block], revoked });
      return true;
    }

    // 2j. Manual SPI pre-creation (pending_approval until operator approves in-game with one-time approval code!)
    // List pending S-to-A requests (5-min TTL, auto-purged) & pending A-to-S pre-created servers (no expiry)
    if (req.method === 'GET' && url.pathname === '/v1/api-admin/spi/requests') {
      const now = Date.now();
      await pool.execute("DELETE FROM fb_spi_requests WHERE status='pending' AND expires_at_ms<=?", [now]);
      const [sToARows] = await pool.query(
        "SELECT request_id AS requestId, server_id AS serverId, display_name AS displayName, server_provider AS serverProvider, mc_version AS mcVersion, is_home_server AS isHomeServer, expires_at_ms AS expiresAtMs, created_at AS createdAt FROM fb_spi_requests WHERE status='pending' ORDER BY created_at ASC"
      );
      const [aToSRows] = await pool.query(
        "SELECT server_id AS serverId, display_name AS displayName, server_provider AS serverProvider, mc_version AS mcVersion, transfer_host AS transferHost, transfer_port AS transferPort, created_at AS createdAt FROM fb_sten_servers WHERE status='pending_approval' ORDER BY created_at DESC"
      );
      sendJson(res, 200, {
        sToARequests: sToARows.map(r => ({
          ...r,
          isHomeServer: !!r.isHomeServer,
          expiresAtMs: Number(r.expiresAtMs),
          remainingSeconds: Math.max(0, Math.ceil((Number(r.expiresAtMs) - now) / 1000))
        })),
        aToSPending: aToSRows
      });
      return true;
    }

    // Approve or decline a pending S-to-A setup request
    if (req.method === 'POST' && url.pathname === '/v1/api-admin/spi/requests/decide') {
      const b = await readJson(req);
      const requestId = String(b.requestId || '').trim();
      const decision = String(b.decision || '').trim();
      if (!validUuid(requestId) || !['approve', 'decline'].includes(decision)) {
        sendJson(res, 400, { error: 'Expected valid requestId and decision approve|decline' });
        return true;
      }
      const now = Date.now();
      await pool.execute("DELETE FROM fb_spi_requests WHERE status='pending' AND expires_at_ms<=?", [now]);
      const [rows] = await pool.execute("SELECT * FROM fb_spi_requests WHERE request_id=? AND status='pending' LIMIT 1", [requestId]);
      if (!rows.length) {
        sendJson(res, 404, { error: 'request_expired_or_not_found', message: 'Request was not found or expired after 5 minutes.' });
        return true;
      }
      const r = rows[0];
      if (decision === 'decline') {
        await pool.execute('DELETE FROM fb_spi_requests WHERE request_id=?', [requestId]);
        await auditEvent('spi_stoa_declined', `api-admin:${admin.username}`, { serverId: r.server_id });
        sendJson(res, 200, { status: 'declined', requestId, serverId: r.server_id, message: `Declined and discarded request for ${r.server_id}.` });
        return true;
      }
      if (typeof encryptExportToken !== 'function') {
        sendJson(res, 500, { error: 'token_encrypt_unavailable' });
        return true;
      }
      const serverToken = randomBytes(32).toString('base64url');
      await pool.execute(
        "INSERT INTO fb_sten_servers(server_id,display_name,status,server_provider,mc_version,auth_token_hash,approval_token_hash,last_seen_at) VALUES (?,?,'registered',?,?,?,NULL,NULL) ON DUPLICATE KEY UPDATE display_name=VALUES(display_name),status='registered',server_provider=COALESCE(VALUES(server_provider),server_provider),mc_version=COALESCE(VALUES(mc_version),mc_version),auth_token_hash=VALUES(auth_token_hash),approval_token_hash=NULL,updated_at=CURRENT_TIMESTAMP(3)",
        [r.server_id, r.display_name, r.server_provider, r.mc_version, sha256(serverToken)]
      );
      const [homeCheck] = await pool.query('SELECT COUNT(*) AS c FROM fb_sten_servers WHERE is_home_server=1');
      const autoHome = !!r.is_home_server || Number(homeCheck[0]?.c || 0) === 0;
      if (autoHome) await setHomeServer(r.server_id);
      await pool.execute("UPDATE fb_spi_requests SET status='approved', issued_token_enc=?, resolved_at_ms=? WHERE request_id=?", [encryptExportToken(serverToken), now, requestId]);
      await auditEvent('spi_stoa_approved', `api-admin:${admin.username}`, { serverId: r.server_id });
      sendJson(res, 200, { status: 'approved', requestId, serverId: r.server_id, isHomeServer: autoHome, message: `Approved ${r.server_id}. The Minecraft server will finish enrollment automatically within seconds.` });
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/v1/api-admin/spi/create') {
      const b = await readJson(req);
      const serverId = String(b.serverId || '').trim();
      const displayName = String(b.displayName || serverId).trim().slice(0, 120);
      const provider = String(b.serverProvider || '').trim().slice(0, 80) || null;
      const mcVersion = String(b.mcVersion || '').trim().slice(0, 40) || null;
      const transferHost = String(b.transferHost || '').trim().slice(0, 255) || null;
      const transferPort = Number.isInteger(Number(b.transferPort)) && Number(b.transferPort) >= 1 && Number(b.transferPort) <= 65535 ? Number(b.transferPort) : null;
      if (!/^[a-zA-Z0-9_-]{1,80}$/.test(serverId)) { sendJson(res, 400, { error: 'Invalid serverId' }); return true; }
      const approvalCode = `FB-SPI-${randomBytes(6).toString('hex').toUpperCase()}`;
      await pool.execute(
        "INSERT INTO fb_sten_servers(server_id, display_name, status, transfer_host, transfer_port, server_provider, mc_version, approval_token_hash, auth_token_hash) VALUES (?,?,'pending_approval',?,?,?,?,?,NULL) ON DUPLICATE KEY UPDATE display_name=VALUES(display_name), status='pending_approval', server_provider=VALUES(server_provider), mc_version=VALUES(mc_version), approval_token_hash=VALUES(approval_token_hash), auth_token_hash=NULL",
        [serverId, displayName, transferHost, transferPort, provider, mcVersion, sha256(approvalCode)]
      );
      if (typeof deactivatePortalsForServer === 'function') {
        await deactivatePortalsForServer(serverId);
      }
      await auditEvent('spi_manual_created', 'pending_approval', { serverId });
      sendJson(res, 201, { status: 'pending_approval', serverId, displayName, serverProvider: provider, mcVersion, approvalCode, note: 'Share this one-time approval code with the operator joining this server.' });
      return true;
    }

    // 2b. Force Auto IF-Sync toggle (default ON; disables manual /store & /restore for non-operators)
    if (req.method === 'POST' && url.pathname === '/v1/api-admin/settings/force-auto-if-sync') {
      const b = await readJson(req);
      if (typeof b.enabled !== 'boolean') {
        sendJson(res, 400, { error: 'Expected boolean enabled' });
        return true;
      }
      const forceAutoIfSync = await setForceAutoIfSync(b.enabled);
      await auditEvent('api_force_auto_if_sync_toggle', forceAutoIfSync ? 'enabled' : 'disabled');
      sendJson(res, 200, { status: 'updated', forceAutoIfSync });
      return true;
    }

    // 2c. Shared PCD feature global toggle (disabling kicks all secondary members & resets shared PCDs!)
    if (req.method === 'POST' && url.pathname === '/v1/api-admin/settings/shared-pcd') {
      const b = await readJson(req);
      if (typeof b.enabled !== 'boolean') {
        sendJson(res, 400, { error: 'Expected boolean enabled' });
        return true;
      }
      const result = await setSharedPcdEnabled(b.enabled);
      await auditEvent('api_shared_pcd_toggle', result.sharedPcdEnabled ? 'enabled' : `disabled_kicked_${result.kickedCount}`);
      sendJson(res, 200, { status: 'updated', ...result });
      return true;
    }

    // 2d. Main API Account credentials are STRICTLY terminal-only (operators cannot reset/change/delete via web/API!).
    if (req.method === 'POST' && url.pathname === '/v1/api-admin/account/update') {
      sendJson(res, 403, {
        error: 'terminal_only',
        message: 'For security, the main API account cannot be reset, changed, or deleted from the dashboard. Use the API server terminal (node api/src/reset-admin-cli.js).'
      });
      return true;
    }
    if (req.method === 'DELETE' && url.pathname === '/v1/api-admin/account') {
      sendJson(res, 403, {
        error: 'terminal_only',
        message: 'The main API account cannot be deleted from the dashboard. Use the API server terminal.'
      });
      return true;
    }

    // 2e. Exaroton-style SPI server wake / sleep / endpoint management
    if (req.method === 'POST' && url.pathname === '/v1/api-admin/spi/action') {
      const b = await readJson(req);
      if (typeof b.serverId !== 'string' || !b.serverId.trim()) {
        sendJson(res, 400, { error: 'Expected serverId' });
        return true;
      }
      const serverId = b.serverId.trim();
      if (b.action === 'wake' || b.action === 'start') {
        const outcome = await wakeServerById(serverId, `api-admin:${admin.username}`);
        if (outcome.error) { sendJson(res, outcome.error[0], outcome.error[1]); return true; }
        sendJson(res, 200, outcome);
        return true;
      }
      if (b.action === 'sleep' || b.action === 'stop') {
        await pool.execute("UPDATE fb_sten_servers SET status='offline' WHERE server_id=? AND status<>'suspended'", [serverId]);
        await triggerServerWakeWebhook(serverId, 'stop');
        await auditEvent('server_sleep_requested', `api-admin:${admin.username}`, { serverId });
        sendJson(res, 200, { status: 'offline', serverId });
        return true;
      }
      if (b.action === 'set_endpoint') {
        const port = Number(b.transferPort);
        if (typeof b.transferHost !== 'string' || !b.transferHost.trim() || !Number.isInteger(port) || port < 1 || port > 65535) {
          sendJson(res, 400, { error: 'Expected valid transferHost and transferPort (1-65535)' });
          return true;
        }
        await pool.execute('UPDATE fb_sten_servers SET transfer_host=?, transfer_port=? WHERE server_id=?', [b.transferHost.trim(), port, serverId]);
        sendJson(res, 200, { status: 'updated', serverId, transferHost: b.transferHost.trim(), transferPort: port });
        return true;
      }
      if (b.action === 'revoke') {
        const [targetRows] = await pool.execute('SELECT server_id, is_home_server FROM fb_sten_servers WHERE server_id=? LIMIT 1', [serverId]);
        if (!targetRows.length) {
          sendJson(res, 404, { error: 'server_not_found', message: `Server "${serverId}" is not registered.` });
          return true;
        }
        const wasHome = !!targetRows[0].is_home_server;
        const [onlinePlayers] = await pool.execute("SELECT player_id FROM fb_presence WHERE current_server_id=? AND state='active'", [serverId]);
        let kickedPlayers = 0;
        for (const p of onlinePlayers) {
          try { enqueuePlayerKick(p.player_id, `Server ${serverId} was removed from FutureBridge. Please rejoin after setup.`); kickedPlayers++; } catch {}
        }
        let deletedPortals = 0;
        const conn = await pool.getConnection();
        try {
          await conn.beginTransaction();
          const [pDel] = await conn.execute('DELETE FROM fb_portals WHERE server_id=? OR target_server_id=?', [serverId, serverId]);
          deletedPortals = Number(pDel.affectedRows || 0);
          await conn.execute('DELETE FROM fb_portal_arrivals WHERE target_server_id=?', [serverId]);
          await conn.execute('DELETE FROM fb_ppi_blocks WHERE server_id=?', [serverId]);
          await conn.execute("UPDATE fb_presence SET current_server_id=NULL, state='inactive' WHERE current_server_id=?", [serverId]);
          await conn.execute('DELETE FROM fb_sten_servers WHERE server_id=?', [serverId]);
          await conn.commit();
        } catch (e) {
          await conn.rollback();
          throw e;
        } finally {
          conn.release();
        }
        // Clean allowlist / blocklist entries for the removed server.
        const nextAllow = (await getServerAllowlist()).filter(s => s !== serverId);
        const nextBlock = (await getServerBlocklist()).filter(s => s !== serverId);
        await setServerAllowlist(nextAllow);
        await setServerBlocklist(nextBlock);
        let newHomeServer = null;
        if (wasHome) {
          const [remaining] = await pool.query('SELECT server_id FROM fb_sten_servers ORDER BY created_at ASC, server_id ASC LIMIT 1');
          if (remaining.length) {
            newHomeServer = remaining[0].server_id;
            await setHomeServer(newHomeServer);
          }
        }
        bumpPortalVersion();
        await auditEvent('spi_removed_revoked', `api-admin:${admin.username}`, { serverId });
        sendJson(res, 200, {
          status: 'revoked',
          removed: true,
          serverId,
          deletedPortals,
          kickedPlayers,
          newHomeServer,
          requiresReSetup: true,
          requiresRejoin: true,
          message: `Removed SPI "${serverId}" completely (${deletedPortals} portal(s) deleted, ${kickedPlayers} player(s) queued to rejoin${newHomeServer ? `, Home reassigned to ${newHomeServer}` : ''}).`
        });
        return true;
      }
      if (b.action === 'set_meta') {
        const provider = typeof b.serverProvider === 'string' ? b.serverProvider.trim().slice(0, 80) || null : null;
        const mcVersion = typeof b.mcVersion === 'string' ? b.mcVersion.trim().slice(0, 40) || null : null;
        await pool.execute('UPDATE fb_sten_servers SET server_provider=?, mc_version=? WHERE server_id=?', [provider, mcVersion, serverId]);
        sendJson(res, 200, { status: 'updated', serverId, serverProvider: provider, mcVersion });
        return true;
      }
      if (b.action === 'set_home') {
        const home = await setHomeServer(serverId);
        await auditEvent('spi_set_home_server', serverId, { serverId });
        sendJson(res, 200, { status: 'updated', homeServer: home, serverId, isHomeServer: true });
        return true;
      }
      if (b.action === 'unset_home') {
        await setHomeServer(null);
        await auditEvent('spi_unset_home_server', serverId, { serverId });
        sendJson(res, 200, { status: 'updated', homeServer: null, serverId, isHomeServer: false });
        return true;
      }
      sendJson(res, 400, { error: 'Expected action wake|sleep|set_endpoint|revoke|set_meta|set_home|unset_home' });
      return true;
    }

    // 2.5 DB Architecture & Connection Info (for DBeaver / optional Adminer at /db)
    if (req.method === 'GET' && url.pathname === '/v1/api-admin/db/info') {
      const { PEN_TABLES, STEN_TABLES } = require('./db');
      const activePen = [...PEN_TABLES].filter(t => t.startsWith('fb_')).sort();
      const activeSten = [...STEN_TABLES].filter(t => t.startsWith('fb_')).sort();
      sendJson(res, 200, {
        ...getArchInfo(),
        dbHost: pool.config?.host || 'futurebridge-mariadb',
        dbPort: pool.config?.port || 3306,
        dbUser: pool.config?.user || 'futurebridge',
        adminerEnabled: process.env.FB_DB_ADMINER_ENABLED === 'true',
        penTables: activePen,
        stenTables: activeSten
      });
      return true;
    }

    // 3. Global Freeze / Unfreeze (PDS, PCD, PPI, SPI)
    if (req.method === 'POST' && url.pathname === '/v1/api-admin/db/freeze') {
      const b = await readJson(req);
      if (!['PDS', 'PCD', 'PPI', 'SPI'].includes(b.scope) || typeof b.frozen !== 'boolean') {
        sendJson(res, 400, { error: 'Expected scope PDS|PCD|PPI|SPI and boolean frozen' });
        return true;
      }
      await pool.execute(
        'INSERT INTO fb_freeze_state(scope, frozen) VALUES (?,?) ON DUPLICATE KEY UPDATE frozen=VALUES(frozen)',
        [b.scope, b.frozen ? 1 : 0]
      );
      await auditEvent('api_freeze_toggle', `${b.scope}_${b.frozen ? 'frozen' : 'unfrozen'}`);
      sendJson(res, 200, { status: 'updated', freezes: await getFreezeMap() });
      return true;
    }

    // 4. Reset / Wipe routes (ALWAYS re-prompt and verify API password!)
    if (req.method === 'POST' && url.pathname === '/v1/api-admin/db/reset') {
      const b = await readJson(req);
      if (!(await verifyAdminPassword(String(b.confirmPassword || '')))) {
        sendJson(res, 401, { error: 'invalid_api_password', message: 'API password confirmation failed.' });
        return true;
      }
      const action = b.action || b.target;
      if (!['factory', 'pds', 'pcd', 'ppi', 'spi'].includes(action)) {
        sendJson(res, 400, { error: 'Expected action factory|pds|pcd|ppi|spi' });
        return true;
      }
      const frozenScopes = await isAnyFrozen();
      if (action === 'factory' && frozenScopes.length) {
        sendJson(res, 409, { error: 'db_frozen', message: `Unfreeze all categories first (${frozenScopes.join(', ')}).` });
        return true;
      }
      const scopeMap = { pds: 'PDS', pcd: 'PCD', ppi: 'PPI', spi: 'SPI' };
      if (action !== 'factory' && frozenScopes.includes(scopeMap[action])) {
        sendJson(res, 409, { error: 'scope_frozen', message: `${scopeMap[action]} is currently frozen.` });
        return true;
      }
      const unlockArch = action === 'factory' && b.resetArchitecture === true;
      const activePlayers = (action === 'factory' || action === 'ppi' || action === 'spi')
        ? (await (pool.penPool || pool).query("SELECT player_id FROM fb_presence WHERE state='active'"))[0]
        : [];
      const penConn = await (pool.penPool || pool).getConnection();
      const stenConn = pool.isIndividual ? await pool.stenPool.getConnection() : penConn;
      let requiresRejoin = false;
      try {
        await penConn.query('SET FOREIGN_KEY_CHECKS=0');
        if (stenConn !== penConn) await stenConn.query('SET FOREIGN_KEY_CHECKS=0');
        const penFactory = ['fb_pcd_custom_entries','fb_pcd_chest','fb_pcd_members','fb_pcd_ops','fb_pcd_cooldowns','fb_pcd_mgmt_requests','fb_pcd_ownership','fb_state_snapshots','fb_server_state','fb_presence','fb_deletion_requests','fb_export_tokens','fb_consents','fb_identities','fb_onboarding','fb_pcds','fb_ppi','fb_ppi_blocks','fb_super_ender_chest','fb_entity_transfers'];
        const stenFactory = ['fb_rate_limits','fb_portals','fb_portal_arrivals','fb_spi_requests','fb_sten_servers','fb_operator_requests','fb_audit_log','fb_api_sessions'];
        if (action === 'factory') {
          for (const t of penFactory) await penConn.query(`TRUNCATE TABLE \`${t}\``);
          for (const t of stenFactory) await stenConn.query(`TRUNCATE TABLE \`${t}\``);
          if (unlockArch) {
            await stenConn.query('TRUNCATE TABLE fb_api_admin');
            await stenConn.execute("DELETE FROM fb_settings WHERE setting_key='architecture_mode'");
            if (typeof pool.unlockAfterReset === 'function') pool.unlockAfterReset();
            else clearArchitectureState();
          }
          requiresRejoin = true;
        } else if (action === 'pds') {
          await penConn.query('TRUNCATE TABLE fb_state_snapshots');
          await penConn.query('TRUNCATE TABLE fb_server_state');
        } else if (action === 'pcd') {
          await penConn.query('UPDATE fb_entity_transfers SET ownership_id=NULL, pcd_id=NULL WHERE ownership_id IS NOT NULL OR pcd_id IS NOT NULL');
          for (const t of ['fb_pcd_custom_entries','fb_pcd_chest','fb_pcd_members','fb_pcd_ops','fb_pcd_mgmt_requests','fb_pcd_ownership','fb_pcds']) {
            await penConn.query(`TRUNCATE TABLE \`${t}\``);
          }
        } else if (action === 'ppi') {
          for (const t of penFactory) await penConn.query(`TRUNCATE TABLE \`${t}\``);
          requiresRejoin = true;
        } else if (action === 'spi') {
          for (const t of ['fb_portals','fb_portal_arrivals','fb_spi_requests','fb_sten_servers']) {
            await stenConn.query(`TRUNCATE TABLE \`${t}\``);
          }
          await penConn.query('TRUNCATE TABLE fb_ppi_blocks');
          requiresRejoin = true;
        }
        await penConn.query('SET FOREIGN_KEY_CHECKS=1');
        if (stenConn !== penConn) await stenConn.query('SET FOREIGN_KEY_CHECKS=1');
      } finally {
        try { await penConn.query('SET FOREIGN_KEY_CHECKS=1'); } catch {}
        if (stenConn !== penConn) { try { await stenConn.query('SET FOREIGN_KEY_CHECKS=1'); } catch {} stenConn.release(); }
        penConn.release();
      }
      if (action === 'factory' || action === 'spi') {
        bumpPortalVersion();
      }
      if (requiresRejoin && typeof enqueuePlayerKick === 'function') {
        for (const p of activePlayers) {
          try { enqueuePlayerKick(p.player_id, 'FutureBridge was reset by an administrator. Please rejoin.'); } catch {}
        }
      }
      if (!unlockArch) await auditEvent(`api_reset_${action}`, 'ok');
      sendJson(res, 200, { status: 'completed', action, requiresRejoin, architectureUnlocked: unlockArch });
      return true;
    }

    // 5. Refactor IDs (blocked if category is frozen!)
    if (req.method === 'POST' && url.pathname === '/v1/api-admin/db/refactor') {
      const b = await readJson(req);
      const scope = b.scope;
      if (!['PDS', 'PCD', 'PPI', 'SPI'].includes(scope)) {
        sendJson(res, 400, { error: 'Expected scope PDS|PCD|PPI|SPI' });
        return true;
      }
      const freezes = await getFreezeMap();
      if (freezes[scope]) {
        sendJson(res, 409, { error: 'scope_frozen', message: `${scope} is frozen; unfreeze before refactoring.` });
        return true;
      }
      const conn = await pool.getConnection();
      let count = 0;
      let requiresRejoin = false;
      try {
        await conn.beginTransaction();
        if (scope === 'PDS') {
          const [rows] = await conn.query('SELECT snapshot_id FROM fb_state_snapshots');
          for (const r of rows) {
            await conn.execute('UPDATE fb_state_snapshots SET snapshot_id=? WHERE snapshot_id=?', [randomUUID(), r.snapshot_id]);
            count++;
          }
        } else if (scope === 'PCD') {
          const [rows] = await conn.query('SELECT pcd_id FROM fb_pcds');
          for (const r of rows) {
            await refactorPcdId(conn, r.pcd_id, randomUUID());
            count++;
          }
        } else if (scope === 'PPI') {
          const [rows] = await conn.query('SELECT player_id FROM fb_ppi');
          for (const r of rows) {
            await refactorPlayerId(conn, r.player_id, randomUUID());
            count++;
          }
          requiresRejoin = true;
        } else if (scope === 'SPI') {
          // Rotate SPI server token hashes (operators re-enroll to obtain fresh tokens).
          const [rows] = await conn.query('SELECT server_id FROM fb_sten_servers');
          for (const r of rows) {
            const newHash = sha256(randomBytes(32).toString('base64url'));
            await conn.execute("UPDATE fb_sten_servers SET auth_token_hash=?, status='registered' WHERE server_id=?", [newHash, r.server_id]);
            count++;
          }
          requiresRejoin = true;
        }
        await conn.commit();
      } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
      await auditEvent(`api_refactor_${scope}`, `count_${count}`);
      sendJson(res, 200, { status: 'refactored', scope, count, requiresRejoin });
      return true;
    }

    // 6. Manage PPI (requires playerId + MC username AND allow_op_management === 1!)
    if (req.method === 'POST' && url.pathname === '/v1/api-admin/ppi/inspect') {
      const b = await readJson(req);
      if (!validUuid(b.playerId) || typeof b.username !== 'string' || !b.username.trim()) {
        sendJson(res, 400, { error: 'Expected playerId and username' });
        return true;
      }
      const [rows] = await pool.execute('SELECT player_id AS playerId, fb_username AS fbUsername, status, frozen, allow_op_management AS allowOp, auto_if_sync AS autoIfSync, created_at AS createdAt FROM fb_ppi WHERE player_id=? LIMIT 1', [b.playerId]);
      if (!rows.length) { sendJson(res, 404, { error: 'ppi_not_found' }); return true; }
      const nameOk = await verifyPlayerMcUsername(b.playerId, b.username);
      if (!nameOk) { sendJson(res, 403, { error: 'username_mismatch', message: 'Player username did not match PPI ID.' }); return true; }
      if (!rows[0].allowOp) { sendJson(res, 403, { error: 'operator_management_disabled', message: 'This player has disabled Allow Operator Management.' }); return true; }
      const [exp] = await pool.execute('SELECT MAX(expires_at_ms) AS exp FROM fb_export_tokens WHERE player_id=? AND expires_at_ms>?', [b.playerId, Date.now()]);
      const activeExp = exp[0]?.exp ? Number(exp[0].exp) : null;
      sendJson(res, 200, { ppi: { ...rows[0], frozen: !!rows[0].frozen, allowOpManagement: !!rows[0].allowOp, autoIfSync: !!rows[0].autoIfSync, hasActiveExport: !!activeExp, activeExportExpiresAtMs: activeExp } });
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/v1/api-admin/ppi/action') {
      const b = await readJson(req);
      if (!validUuid(b.playerId) || !['delete_now', 'delete_grace', 'refactor_id', 'toggle_freeze', 'delete_export'].includes(b.action)) {
        sendJson(res, 400, { error: 'Expected playerId and valid action' });
        return true;
      }
      const [rows] = await pool.execute('SELECT player_id, frozen, allow_op_management FROM fb_ppi WHERE player_id=? LIMIT 1', [b.playerId]);
      if (!rows.length) { sendJson(res, 404, { error: 'ppi_not_found' }); return true; }
      if (!rows[0].allow_op_management) { sendJson(res, 403, { error: 'operator_management_disabled' }); return true; }
      if (b.action === 'delete_export') {
        const [del] = await pool.execute('DELETE FROM fb_export_tokens WHERE player_id=?', [b.playerId]);
        await auditEvent('api_ppi_export_deleted', `count_${del.affectedRows || 0}`, { playerId: b.playerId });
        sendJson(res, 200, { status: 'export_deleted', playerId: b.playerId, deletedCount: Number(del.affectedRows || 0), message: `Deleted ${del.affectedRows || 0} privacy export(s).` });
        return true;
      }
      if (b.action === 'toggle_freeze') {
        const nextFrozen = !rows[0].frozen;
        await pool.execute('UPDATE fb_ppi SET frozen=? WHERE player_id=?', [nextFrozen ? 1 : 0, b.playerId]);
        await auditEvent('api_ppi_freeze', nextFrozen ? 'frozen' : 'unfrozen', { playerId: b.playerId });
        sendJson(res, 200, { status: 'updated', playerId: b.playerId, frozen: nextFrozen });
        return true;
      }
      if (b.action === 'delete_now') {
        const now = Date.now();
        await pool.execute("INSERT INTO fb_deletion_requests(player_id, status, requested_at_ms, scheduled_for_ms) VALUES (?,'pending',?,?) ON DUPLICATE KEY UPDATE status='pending', requested_at_ms=VALUES(requested_at_ms), scheduled_for_ms=VALUES(scheduled_for_ms)", [b.playerId, now, now - 1000]);
        await runDeletionSweeper();
        if (typeof enqueuePlayerKick === 'function') {
          enqueuePlayerKick(b.playerId, 'Your FutureBridge account was deleted. Please rejoin.');
        }
        sendJson(res, 200, { status: 'deleted', playerId: b.playerId, requiresRejoin: true, rejoinScope: 'player' });
        return true;
      }
      if (b.action === 'delete_grace') {
        const now = Date.now();
        await pool.execute("INSERT INTO fb_deletion_requests(player_id, status, requested_at_ms, scheduled_for_ms) VALUES (?,'pending',?,?) ON DUPLICATE KEY UPDATE status='pending', requested_at_ms=VALUES(requested_at_ms), scheduled_for_ms=VALUES(scheduled_for_ms)", [b.playerId, now, now + DELETION_GRACE_MS]);
        sendJson(res, 200, { status: 'pending_24h', playerId: b.playerId, scheduledForMs: now + DELETION_GRACE_MS });
        return true;
      }
      if (b.action === 'kick') {
        if (typeof enqueuePlayerKick === 'function') {
          enqueuePlayerKick(b.playerId, String(b.reason || 'You were kicked by a FutureBridge operator.').slice(0, 180));
        }
        await auditEvent('api_ppi_kick', 'ok', { playerId: b.playerId });
        sendJson(res, 200, { status: 'kicked', playerId: b.playerId, message: 'Kick queued for player on their current server.' });
        return true;
      }
      if (b.action === 'block_server' || b.action === 'block_full') {
        const targetServer = b.action === 'block_full' ? '*' : String(b.serverId || '').trim();
        if (b.action === 'block_server' && !/^[a-zA-Z0-9_-]{1,80}$/.test(targetServer)) {
          sendJson(res, 400, { error: 'Expected valid serverId to block.' });
          return true;
        }
        const reason = String(b.reason || (targetServer === '*' ? 'Blocked across all FutureBridge servers.' : `Blocked from ${targetServer}.`)).trim().slice(0, 255);
        await pool.execute(
          `INSERT INTO fb_ppi_blocks(block_id, player_id, server_id, reason, blocked_by) VALUES (?,?,?,?,?)
           ON DUPLICATE KEY UPDATE reason=VALUES(reason), blocked_by=VALUES(blocked_by), created_at=CURRENT_TIMESTAMP(3)`,
          [randomUUID(), b.playerId, targetServer, reason, admin.username]
        );
        if (typeof enqueuePlayerKick === 'function') enqueuePlayerKick(b.playerId, reason);
        await auditEvent(b.action === 'block_full' ? 'api_ppi_full_block' : 'api_ppi_server_block', targetServer, { playerId: b.playerId, serverId: targetServer === '*' ? null : targetServer });
        sendJson(res, 200, { status: 'blocked', playerId: b.playerId, serverId: targetServer, reason, message: targetServer === '*' ? 'Player fully blocked from ALL registered servers.' : `Player blocked from ${targetServer}.` });
        return true;
      }
      if (b.action === 'unblock') {
        const targetServer = String(b.serverId || '*').trim();
        await pool.execute('DELETE FROM fb_ppi_blocks WHERE player_id=? AND server_id=?', [b.playerId, targetServer]);
        await auditEvent('api_ppi_unblock', targetServer, { playerId: b.playerId, serverId: targetServer === '*' ? null : targetServer });
        sendJson(res, 200, { status: 'unblocked', playerId: b.playerId, serverId: targetServer, message: targetServer === '*' ? 'Removed global Full Block.' : `Unblocked player from ${targetServer}.` });
        return true;
      }
      if (b.action === 'refactor_id') {
        if (rows[0].frozen || (await getFreezeMap()).PPI) {
          sendJson(res, 409, { error: 'ppi_frozen', message: 'Unfreeze PPI before refactoring ID.' });
          return true;
        }
        const newId = randomUUID();
        const conn = await pool.getConnection();
        try {
          await conn.beginTransaction();
          await refactorPlayerId(conn, b.playerId, newId);
          await conn.commit();
        } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
        await auditEvent('api_ppi_refactor', 'ok', { playerId: newId });
        if (typeof enqueuePlayerKick === 'function') {
          enqueuePlayerKick(b.playerId, 'Your FutureBridge identity was updated. Please rejoin.');
        }
        sendJson(res, 200, { status: 'refactored', oldPlayerId: b.playerId, newPlayerId: newId, requiresRejoin: true, rejoinScope: 'player' });
        return true;
      }
    }

    // Phase 1 Updater: On-demand (6h cached) GitHub Releases check (zero background polling)
    if (req.method === 'GET' && url.pathname === '/v1/api-admin/updates/check') {
      const force = url.searchParams.get('force') === '1';
      if (typeof checkForUpdates !== 'function') {
        sendJson(res, 503, { error: 'updater_unavailable' });
        return true;
      }
      const report = await checkForUpdates({ force });
      sendJson(res, 200, report);
      return true;
    }

    // API Account Profile & Preferences
    if (req.method === 'GET' && url.pathname === '/v1/api-admin/account/profile') {
      const row = await getApiAdminRow();
      if (!row) { sendJson(res, 404, { error: 'not_found' }); return true; }
      const [activeSess] = await pool.execute('SELECT COUNT(*) AS c FROM fb_api_sessions WHERE expires_at_ms>?', [Date.now()]);
      sendJson(res, 200, { profile: formatAdminProfile(row), activeSessions: Number(activeSess[0]?.c || 1) });
      return true;
    }
    if (req.method === 'PUT' && url.pathname === '/v1/api-admin/account/profile') {
      const b = await readJson(req);
      const row = await getApiAdminRow();
      if (!row) { sendJson(res, 404, { error: 'not_found' }); return true; }
      const displayName = typeof b.displayName === 'string' ? b.displayName.trim().slice(0, 80) : row.display_name;
      const email = typeof b.email === 'string' ? b.email.trim().slice(0, 160) : row.email;
      let prefs = { sessionNotifications: true, showAdvancedTools: false };
      try {
        const cur = typeof row.prefs_json === 'string' ? JSON.parse(row.prefs_json || '{}') : (row.prefs_json || {});
        if (cur && typeof cur === 'object') prefs = { ...prefs, ...cur };
      } catch {}
      if (b.prefs && typeof b.prefs === 'object') {
        if (typeof b.prefs.sessionNotifications === 'boolean') prefs.sessionNotifications = b.prefs.sessionNotifications;
        if (typeof b.prefs.showAdvancedTools === 'boolean') prefs.showAdvancedTools = b.prefs.showAdvancedTools;
      }
      await pool.execute('UPDATE fb_api_admin SET display_name=?, email=?, prefs_json=? WHERE singleton_id=1', [displayName || null, email || null, JSON.stringify(prefs)]);
      const updated = await getApiAdminRow();
      sendJson(res, 200, { status: 'updated', profile: formatAdminProfile(updated) });
      return true;
    }

    // Operator Account Requests Queue
    if (req.method === 'GET' && url.pathname === '/v1/api-admin/operator-requests') {
      const [rows] = await pool.query('SELECT request_id AS requestId, desired_username AS desiredUsername, email, reason, status, reviewed_by AS reviewedBy, reviewed_at AS reviewedAt, created_at AS createdAt FROM fb_operator_requests ORDER BY created_at DESC LIMIT 100');
      sendJson(res, 200, { requests: rows });
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/v1/api-admin/operator-requests/decide') {
      const b = await readJson(req);
      if (!validUuid(b.requestId) || !['approve', 'deny'].includes(b.decision)) {
        sendJson(res, 400, { error: 'Expected requestId and decision approve|deny' });
        return true;
      }
      const nextStatus = b.decision === 'approve' ? 'approved' : 'denied';
      const [reqRows] = await pool.execute('SELECT desired_username, email FROM fb_operator_requests WHERE request_id=? LIMIT 1', [b.requestId]);
      await pool.execute('UPDATE fb_operator_requests SET status=?, reviewed_by=?, reviewed_at=CURRENT_TIMESTAMP(3) WHERE request_id=?', [nextStatus, admin.username, b.requestId]);
      await auditEvent('operator_request_decided', nextStatus);
      if (reqRows[0]?.email) {
        void sendEmail({
          to: reqRows[0].email,
          subject: `[FutureBridge] Operator Request ${nextStatus.toUpperCase()}`,
          text: `Hi ${reqRows[0].desired_username},\n\nYour FutureBridge operator account request has been ${nextStatus} by ${admin.username}.`
        });
      }
      sendJson(res, 200, { status: nextStatus, requestId: b.requestId });
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/v1/api-admin/operator-requests/clear-denied') {
      const [del] = await pool.execute("DELETE FROM fb_operator_requests WHERE status='denied'");
      await auditEvent('operator_requests_cleared', `denied_${del.affectedRows || 0}`);
      sendJson(res, 200, { status: 'cleared', removedCount: Number(del.affectedRows || 0), message: `Cleared ${Number(del.affectedRows || 0)} denied request(s).` });
      return true;
    }

    // World Sync (Gamerules / Weather / Time)
    if (req.method === 'POST' && url.pathname === '/v1/api-admin/settings/world-sync') {
      const b = await readJson(req);
      const worldSync = await setWorldSyncConfig(b);
      await auditEvent('api_world_sync_update', worldSync.enabled ? 'enabled' : 'disabled');
      sendJson(res, 200, { status: 'updated', worldSync });
      return true;
    }

    // Extended PCD: Create Empty Unowned PCD (no-ownership policy)
    if (req.method === 'POST' && url.pathname === '/v1/api-admin/pcds/create-empty') {
      const b = await readJson(req);
      const rawName = typeof b.pcdName === 'string' ? b.pcdName.trim() : '';
      const pcdName = validPcdName(rawName) ? rawName : (generatePcdNameInjected ? generatePcdNameInjected() : generatePcdName());
      const pcdId = randomUUID();
      const unownedDeleteAtMs = Date.now() + 48 * 60 * 60 * 1000;
      await pool.execute(
        "INSERT INTO fb_pcds(pcd_id, player_id, pcd_name, pcd_name_key, sharing_enabled, status, unowned_delete_at_ms, allow_op_management, revision) VALUES (?, NULL, ?, ?, ?, 'unowned_pending_delete', ?, 1, 0)",
        [pcdId, pcdName, pcdName.toLowerCase(), b.sharingEnabled ? 1 : 0, unownedDeleteAtMs]
      );
      await auditEvent('api_pcd_create_empty', 'ok', { pcdId });
      sendJson(res, 201, { status: 'created', pcdId, pcdName, unownedDeleteAtMs, message: `Empty unowned PCD "${pcdName}" created (no-ownership 48h timer active unless a player is assigned).` });
      return true;
    }

    // Extended PCD: Export full PCD (.json)
    const pcdExportMatch = url.pathname.match(/^\/v1\/api-admin\/pcds\/([a-f0-9-]{36})\/export$/i);
    if (req.method === 'GET' && pcdExportMatch) {
      const pcdId = pcdExportMatch[1];
      const [pRows] = await pool.execute('SELECT p.pcd_id AS pcdId, p.pcd_name AS pcdName, p.sharing_enabled AS sharingEnabled, p.allow_op_management AS allowOpManagement, p.frozen, p.status, p.revision, pr.fb_username AS ownerFbUsername FROM fb_pcds p LEFT JOIN fb_ppi pr ON pr.player_id=p.player_id WHERE p.pcd_id=? LIMIT 1', [pcdId]);
      if (!pRows.length) { sendJson(res, 404, { error: 'pcd_not_found' }); return true; }
      const pcd = pRows[0];
      if (!pcd.allowOpManagement) { sendJson(res, 403, { error: 'operator_management_disabled' }); return true; }
      const [eRows] = await pool.execute('SELECT entry_id AS entryId, item_kind AS kind, item_record AS itemRecord, source_server AS sourceServer, frozen FROM fb_pcd_chest WHERE pcd_id=? ORDER BY created_at', [pcdId]);
      const pcdMeta = {
        pcdId: pcd.pcdId,
        pcdName: pcd.pcdName || generatePcdName(),
        sharingEnabled: !!pcd.sharingEnabled,
        allowOpManagement: !!pcd.allowOpManagement,
        frozen: !!pcd.frozen,
        status: pcd.status,
        revision: Number(pcd.revision),
        ownerFbUsername: pcd.ownerFbUsername || null
      };
      const entries = eRows.map(e => {
        let rec = {};
        try { rec = typeof e.itemRecord === 'string' ? JSON.parse(e.itemRecord) : e.itemRecord; } catch {}
        return { entryId: e.entryId, kind: e.kind, sourceServer: e.sourceServer, frozen: !!e.frozen, record: rec };
      });
      const checksum = sha256(JSON.stringify({ pcd: pcdMeta, entries }));
      sendJson(res, 200, { format: 'futurebridge-pcd-v1', exportedAt: new Date().toISOString(), pcd: pcdMeta, entries, checksum });
      return true;
    }

    // Extended PCD: Import full PCD (.json) with strict corruption check
    if (req.method === 'POST' && url.pathname === '/v1/api-admin/pcds/import') {
      const b = await readJson(req);
      const payload = b.payload || b;
      const check = validatePcdImportPayload(payload);
      if (!check.ok) { sendJson(res, 400, { error: 'corrupted_or_invalid_pcd', message: check.error }); return true; }
      const targetPcdId = validUuid(b.targetPcdId) ? b.targetPcdId : null;
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        let pcdId = targetPcdId;
        let ownerPlayerId = null;
        if (pcdId) {
          const [ex] = await conn.execute('SELECT pcd_id, player_id, allow_op_management FROM fb_pcds WHERE pcd_id=? LIMIT 1', [pcdId]);
          if (!ex.length) { await conn.rollback(); sendJson(res, 404, { error: 'target_pcd_not_found' }); return true; }
          if (!ex[0].allow_op_management) { await conn.rollback(); sendJson(res, 403, { error: 'operator_management_disabled' }); return true; }
          ownerPlayerId = ex[0].player_id || null;
          await conn.execute('UPDATE fb_pcds SET pcd_name=?, pcd_name_key=?, sharing_enabled=?, frozen=?, revision=revision+1 WHERE pcd_id=?', [check.pcd.pcdName, check.pcd.pcdName.toLowerCase(), check.pcd.sharingEnabled ? 1 : 0, check.pcd.frozen ? 1 : 0, pcdId]);
          if (b.replaceEntries) await conn.execute('DELETE FROM fb_pcd_chest WHERE pcd_id=?', [pcdId]);
        } else {
          pcdId = randomUUID();
          await conn.execute(
            "INSERT INTO fb_pcds(pcd_id, player_id, pcd_name, pcd_name_key, sharing_enabled, status, unowned_delete_at_ms, allow_op_management, frozen, revision) VALUES (?, NULL, ?, ?, ?, 'unowned_pending_delete', ?, 1, ?, 1)",
            [pcdId, check.pcd.pcdName, check.pcd.pcdName.toLowerCase(), check.pcd.sharingEnabled ? 1 : 0, Date.now() + 48 * 60 * 60 * 1000, check.pcd.frozen ? 1 : 0]
          );
        }
        for (const ent of check.entries) {
          await conn.execute(
            "INSERT INTO fb_pcd_chest(entry_id, pcd_id, player_id, item_kind, item_record, source_server, sync_origin) VALUES (?,?,?,?,?,?,'manual')",
            [randomUUID(), pcdId, ownerPlayerId, ent.kind, JSON.stringify(ent.record), ent.sourceServer]
          );
        }
        await conn.commit();
        await auditEvent('api_pcd_import', `entries_${check.entries.length}`, { pcdId });
        sendJson(res, 201, { status: 'imported', pcdId, pcdName: check.pcd.pcdName, importedEntries: check.entries.length });
      } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
      return true;
    }

    // Extended PCD: Export Chest Entries (.json)
    const pcdEntriesExportMatch = url.pathname.match(/^\/v1\/api-admin\/pcds\/([a-f0-9-]{36})\/entries\/export$/i);
    if (req.method === 'GET' && pcdEntriesExportMatch) {
      const pcdId = pcdEntriesExportMatch[1];
      const [pRows] = await pool.execute('SELECT pcd_id, pcd_name, allow_op_management FROM fb_pcds WHERE pcd_id=? LIMIT 1', [pcdId]);
      if (!pRows.length) { sendJson(res, 404, { error: 'pcd_not_found' }); return true; }
      if (!pRows[0].allow_op_management) { sendJson(res, 403, { error: 'operator_management_disabled' }); return true; }
      const [eRows] = await pool.execute('SELECT entry_id AS entryId, item_kind AS kind, item_record AS itemRecord, source_server AS sourceServer, frozen FROM fb_pcd_chest WHERE pcd_id=? ORDER BY created_at', [pcdId]);
      const entries = eRows.map(e => {
        let rec = {};
        try { rec = typeof e.itemRecord === 'string' ? JSON.parse(e.itemRecord) : e.itemRecord; } catch {}
        return { kind: e.kind, sourceServer: e.sourceServer, record: rec };
      });
      const checksum = sha256(JSON.stringify(entries));
      sendJson(res, 200, { format: 'futurebridge-pcd-entries-v1', pcdId, pcdName: pRows[0].pcd_name, exportedAt: new Date().toISOString(), entries, checksum });
      return true;
    }

    // Extended PCD: Import Chest Entries (.json) with strict corruption check
    const pcdEntriesImportMatch = url.pathname.match(/^\/v1\/api-admin\/pcds\/([a-f0-9-]{36})\/entries\/import$/i);
    if (req.method === 'POST' && pcdEntriesImportMatch) {
      const pcdId = pcdEntriesImportMatch[1];
      const [pRows] = await pool.execute('SELECT pcd_id, player_id, allow_op_management FROM fb_pcds WHERE pcd_id=? LIMIT 1', [pcdId]);
      if (!pRows.length) { sendJson(res, 404, { error: 'pcd_not_found' }); return true; }
      if (!pRows[0].allow_op_management) { sendJson(res, 403, { error: 'operator_management_disabled' }); return true; }
      const b = await readJson(req);
      const check = validateEntriesImportPayload(b.payload || b);
      if (!check.ok) { sendJson(res, 400, { error: 'corrupted_or_invalid_entries', message: check.error }); return true; }
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        if (b.replaceExisting) await conn.execute('DELETE FROM fb_pcd_chest WHERE pcd_id=?', [pcdId]);
        for (const ent of check.entries) {
          await conn.execute(
            "INSERT INTO fb_pcd_chest(entry_id, pcd_id, player_id, item_kind, item_record, source_server, sync_origin) VALUES (?,?,?,?,?,?,'manual')",
            [randomUUID(), pcdId, pRows[0].player_id || null, ent.kind, JSON.stringify(ent.record), ent.sourceServer]
          );
        }
        await conn.execute('UPDATE fb_pcds SET revision=revision+1 WHERE pcd_id=?', [pcdId]);
        await conn.commit();
        await auditEvent('api_pcd_entries_import', `count_${check.entries.length}`, { pcdId });
        sendJson(res, 200, { status: 'imported', pcdId, importedEntries: check.entries.length });
      } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
      return true;
    }

    // Extended PCD: Raw JSON Maintenance Editor (GET & PUT) with validation
    const pcdRawMatch = url.pathname.match(/^\/v1\/api-admin\/pcds\/([a-f0-9-]{36})\/raw$/i);
    if (pcdRawMatch && req.method === 'GET') {
      const pcdId = pcdRawMatch[1];
      const [pRows] = await pool.execute('SELECT pcd_id AS pcdId, player_id AS ownerPlayerId, pcd_name AS pcdName, sharing_enabled AS sharingEnabled, allow_op_management AS allowOpManagement, frozen, status, revision FROM fb_pcds WHERE pcd_id=? LIMIT 1', [pcdId]);
      if (!pRows.length) { sendJson(res, 404, { error: 'pcd_not_found' }); return true; }
      if (!pRows[0].allowOpManagement) { sendJson(res, 403, { error: 'operator_management_disabled' }); return true; }
      const [eRows] = await pool.execute('SELECT entry_id AS entryId, item_kind AS kind, item_record AS itemRecord, source_server AS sourceServer, frozen FROM fb_pcd_chest WHERE pcd_id=? ORDER BY created_at', [pcdId]);
      const corruptionIssues = [];
      const entries = eRows.map(e => {
        const chk = checkEntryIntegrity({ item_record: e.itemRecord });
        if (!chk.ok) corruptionIssues.push(`Entry ${e.entryId}: ${chk.error}`);
        let rawRec = chk.rec;
        if (!rawRec) { try { rawRec = typeof e.itemRecord === 'string' ? JSON.parse(e.itemRecord) : e.itemRecord; } catch { rawRec = { corruptRaw: String(e.itemRecord) }; } }
        return { kind: e.kind, sourceServer: e.sourceServer, record: rawRec };
      });
      sendJson(res, 200, {
        pcd: {
          pcdId: pRows[0].pcdId,
          pcdName: pRows[0].pcdName || generatePcdName(),
          sharingEnabled: !!pRows[0].sharingEnabled,
          allowOpManagement: !!pRows[0].allowOpManagement,
          frozen: !!pRows[0].frozen,
          status: pRows[0].status,
          revision: Number(pRows[0].revision)
        },
        entries,
        integrity: { healthy: corruptionIssues.length === 0, issues: corruptionIssues }
      });
      return true;
    }
    if (pcdRawMatch && req.method === 'PUT') {
      const pcdId = pcdRawMatch[1];
      const [pRows] = await pool.execute('SELECT pcd_id, player_id, allow_op_management FROM fb_pcds WHERE pcd_id=? LIMIT 1', [pcdId]);
      if (!pRows.length) { sendJson(res, 404, { error: 'pcd_not_found' }); return true; }
      if (!pRows[0].allow_op_management) { sendJson(res, 403, { error: 'operator_management_disabled' }); return true; }
      const b = await readJson(req);
      let parsed = b.raw;
      if (typeof parsed === 'string') {
        try { parsed = JSON.parse(parsed); } catch (e) { sendJson(res, 400, { error: 'invalid_json', message: `JSON syntax error: ${e.message}` }); return true; }
      }
      const check = validatePcdImportPayload({ format: 'futurebridge-pcd-v1', ...parsed });
      if (!check.ok) { sendJson(res, 400, { error: 'validation_failed', message: check.error }); return true; }
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        await conn.execute('UPDATE fb_pcds SET pcd_name=?, pcd_name_key=?, sharing_enabled=?, frozen=?, revision=revision+1 WHERE pcd_id=?', [check.pcd.pcdName, check.pcd.pcdName.toLowerCase(), check.pcd.sharingEnabled ? 1 : 0, check.pcd.frozen ? 1 : 0, pcdId]);
        await conn.execute('DELETE FROM fb_pcd_chest WHERE pcd_id=?', [pcdId]);
        for (const ent of check.entries) {
          await conn.execute(
            "INSERT INTO fb_pcd_chest(entry_id, pcd_id, player_id, item_kind, item_record, source_server, sync_origin) VALUES (?,?,?,?,?,?,'manual')",
            [randomUUID(), pcdId, pRows[0].player_id || null, ent.kind, JSON.stringify(ent.record), ent.sourceServer]
          );
        }
        await conn.commit();
        await auditEvent('api_pcd_raw_edit', `entries_${check.entries.length}`, { pcdId });
        sendJson(res, 200, { status: 'saved', pcdId, pcdName: check.pcd.pcdName, entriesCount: check.entries.length });
      } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
      return true;
    }

    // 7. Manage PCD (requires pcdId + host FB username for owned PCDs AND allow_op_management === 1!)
    if (req.method === 'POST' && url.pathname === '/v1/api-admin/pcd/inspect') {
      const b = await readJson(req);
      if (!validUuid(b.pcdId)) {
        sendJson(res, 400, { error: 'Expected pcdId' });
        return true;
      }
      const [rows] = await pool.execute(
        'SELECT p.pcd_id AS pcdId, p.player_id AS ownerPlayerId, p.pcd_name AS pcdName, p.sharing_enabled AS sharingEnabled, p.frozen, p.allow_op_management AS allowOp, p.status, p.revision, pr.fb_username AS ownerFbUsername FROM fb_pcds p LEFT JOIN fb_ppi pr ON pr.player_id=p.player_id WHERE p.pcd_id=? LIMIT 1',
        [b.pcdId]
      );
      if (!rows.length) { sendJson(res, 404, { error: 'pcd_not_found', message: 'No PCD found with that UUID.' }); return true; }
      const pcd = rows[0];
      if (pcd.ownerPlayerId) {
        if (typeof b.hostFbUsername !== 'string' || !b.hostFbUsername.trim()) {
          sendJson(res, 400, { error: 'Expected pcdId and hostFbUsername' });
          return true;
        }
        if (!pcd.ownerFbUsername) {
          sendJson(res, 403, { error: 'host_fb_username_unset', message: 'The PCD owner has not set a FutureBridge username in My PPI yet.' });
          return true;
        }
        if (pcd.ownerFbUsername.toLowerCase() !== b.hostFbUsername.trim().toLowerCase()) {
          sendJson(res, 403, { error: 'host_username_mismatch', message: 'Host FutureBridge username did not match PCD owner (note: use the FB username, not PCD name).' });
          return true;
        }
      }
      if (!pcd.allowOp) { sendJson(res, 403, { error: 'operator_management_disabled', message: 'Operator Management is disabled on this PCD. Send a management request or ask the owner to enable it in My Cloud.' }); return true; }
      const [entries] = await pool.execute('SELECT entry_id AS entryId, item_kind AS kind, item_record AS itemRecord, source_server AS sourceServer, frozen FROM fb_pcd_chest WHERE pcd_id=? ORDER BY created_at', [pcd.pcdId]);
      const [customEntriesRows] = await pool.execute(
        'SELECT entry_id AS entryId, namespace, entry_key AS `key`, schema_version AS schemaVersion, delivery_mode AS deliveryMode, payload_json AS payloadJson, payload_bytes AS payloadBytes, payload_sha256 AS payloadSha256, source_server AS sourceServer, sync_origin AS syncOrigin, frozen, revision, claim_token AS claimToken, claim_expires_ms AS claimExpiresMs, updated_at AS updatedAt FROM fb_pcd_custom_entries WHERE pcd_id=? ORDER BY namespace, entry_key',
        [pcd.pcdId]
      );
      const inspectNow = Date.now();
      const [members] = await pool.execute('SELECT m.player_id AS playerId, m.status, pr.fb_username AS fbUsername, pr.status AS profileStatus FROM fb_pcd_members m LEFT JOIN fb_ppi pr ON pr.player_id=m.player_id WHERE m.pcd_id=? ORDER BY m.created_at', [pcd.pcdId]);
      sendJson(res, 200, {
        pcd: { ...pcd, sharingEnabled: !!pcd.sharingEnabled, frozen: !!pcd.frozen, allowOpManagement: !!pcd.allowOp },
        entries: entries.map(e => {
          let rec = {};
          try { rec = typeof e.itemRecord === 'string' ? JSON.parse(e.itemRecord) : (e.itemRecord || {}); } catch {}
          return {
            entryId: e.entryId,
            kind: e.kind,
            sourceServer: e.sourceServer,
            frozen: !!e.frozen,
            typeId: typeof rec.typeId === 'string' ? rec.typeId : 'unknown',
            amount: Number(rec.amount || 1),
            slot: rec.slot ?? null,
            nameTag: typeof rec.state?.nameTag === 'string' ? rec.state.nameTag : (typeof rec.nameTag === 'string' ? rec.nameTag : null)
          };
        }),
        customEntries: customEntriesRows.map(r => {
          let payload = null;
          try { payload = typeof r.payloadJson === 'string' ? JSON.parse(r.payloadJson) : r.payloadJson; } catch {}
          return {
            entryId: r.entryId,
            namespace: r.namespace,
            key: r.key,
            schemaVersion: Number(r.schemaVersion),
            deliveryMode: r.deliveryMode,
            payload,
            payloadBytes: Number(r.payloadBytes),
            payloadSha256: r.payloadSha256,
            sourceServer: r.sourceServer,
            syncOrigin: r.syncOrigin,
            frozen: !!r.frozen,
            revision: Number(r.revision),
            claimed: Boolean(r.claimToken && Number(r.claimExpiresMs) > inspectNow),
            updatedAt: r.updatedAt
          };
        }),
        blocked: members.filter(m => m.status === 'blocked'),
        members: [
          ...(pcd.ownerPlayerId ? [{ playerId: pcd.ownerPlayerId, role: 'owner', fbUsername: pcd.ownerFbUsername, profileStatus: 'active' }] : []),
          ...members.filter(m => m.status === 'active').map(m => ({ ...m, role: 'member' }))
        ]
      });
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/v1/api-admin/pcd/action') {
      const b = await readJson(req);
      if (!validUuid(b.pcdId)) { sendJson(res, 400, { error: 'Expected pcdId' }); return true; }
      const [rows] = await pool.execute('SELECT pcd_id, player_id, frozen, allow_op_management FROM fb_pcds WHERE pcd_id=? LIMIT 1', [b.pcdId]);
      if (!rows.length) { sendJson(res, 404, { error: 'pcd_not_found' }); return true; }
      if (!rows[0].allow_op_management) { sendJson(res, 403, { error: 'operator_management_disabled' }); return true; }
      const pcd = rows[0];
      const action = b.action;

      if (action === 'toggle_freeze') {
        const nextFrozen = !pcd.frozen;
        await pool.execute('UPDATE fb_pcds SET frozen=? WHERE pcd_id=?', [nextFrozen ? 1 : 0, pcd.pcd_id]);
        await pool.execute('UPDATE fb_pcd_ownership SET frozen=? WHERE pcd_id=?', [nextFrozen ? 1 : 0, pcd.pcd_id]);
        sendJson(res, 200, { status: 'updated', pcdId: pcd.pcd_id, frozen: nextFrozen });
        return true;
      }
      if (action === 'reset_pin') {
        await pool.execute('UPDATE fb_pcds SET pin_hash=NULL WHERE pcd_id=?', [pcd.pcd_id]);
        await auditEvent('api_pcd_pin_reset', 'ok', { pcdId: pcd.pcd_id, playerId: pcd.player_id });
        sendJson(res, 200, { status: 'pin_reset', pcdId: pcd.pcd_id, message: 'PIN cleared. Remind the player to set a new 4-digit PIN in My Cloud.' });
        return true;
      }
      if (action === 'delete_grace') {
        const scheduledForMs = Date.now() + DELETION_GRACE_MS;
        await pool.execute("UPDATE fb_pcds SET status='unowned_pending_delete', unowned_delete_at_ms=? WHERE pcd_id=?", [scheduledForMs, pcd.pcd_id]);
        await auditEvent('api_pcd_delete_grace', 'pending_24h', { pcdId: pcd.pcd_id, playerId: pcd.player_id });
        sendJson(res, 200, { status: 'pending_24h', pcdId: pcd.pcd_id, scheduledForMs, message: 'PCD scheduled for deletion in 24 hours (can be cancelled before expiry).' });
        return true;
      }
      if (action === 'cancel_delete') {
        await pool.execute("UPDATE fb_pcds SET status='active', unowned_delete_at_ms=NULL WHERE pcd_id=?", [pcd.pcd_id]);
        await auditEvent('api_pcd_delete_cancel', 'ok', { pcdId: pcd.pcd_id, playerId: pcd.player_id });
        sendJson(res, 200, { status: 'restored', pcdId: pcd.pcd_id, message: 'Scheduled deletion cancelled; PCD is active again.' });
        return true;
      }
      if (action === 'delete_now') {
        const conn = await pool.getConnection();
        let kickedMembers = 0;
        try {
          await conn.beginTransaction();
          const [activeMems] = await conn.execute("SELECT player_id FROM fb_pcd_members WHERE pcd_id=? AND status='active'", [pcd.pcd_id]);
          for (const m of activeMems) {
            await conn.execute("UPDATE fb_pcds SET status='active' WHERE player_id=? AND status='dormant'", [m.player_id]);
            const [memberOwn] = await conn.execute('SELECT pcd_id FROM fb_pcds WHERE player_id=? LIMIT 1', [m.player_id]);
            if (memberOwn.length && memberOwn[0].pcd_id !== pcd.pcd_id) {
              await conn.execute('UPDATE fb_pcd_ownership SET pcd_id=? WHERE pcd_id=? AND owner_player_id=?', [memberOwn[0].pcd_id, pcd.pcd_id, m.player_id]);
            }
            kickedMembers++;
          }
          await conn.execute('DELETE FROM fb_pcd_mgmt_requests WHERE pcd_id=?', [pcd.pcd_id]);
          await conn.execute('DELETE FROM fb_pcd_ownership WHERE pcd_id=?', [pcd.pcd_id]);
          await conn.execute('DELETE FROM fb_pcd_custom_entries WHERE pcd_id=?', [pcd.pcd_id]);
          await conn.execute('DELETE FROM fb_pcd_chest WHERE pcd_id=?', [pcd.pcd_id]);
          await conn.execute('DELETE FROM fb_pcd_members WHERE pcd_id=?', [pcd.pcd_id]);
          await conn.execute('DELETE FROM fb_pcds WHERE pcd_id=?', [pcd.pcd_id]);
          await conn.commit();
        } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
        await auditEvent('api_pcd_delete_now', `kicked_${kickedMembers}`, { pcdId: pcd.pcd_id, playerId: pcd.player_id });
        sendJson(res, 200, { status: 'deleted', pcdId: pcd.pcd_id, kickedMembers, message: `PCD deleted immediately (${kickedMembers} member(s) returned to their own Clouds).` });
        return true;
      }
      if (action === 'remove_entry') {
        if (!validUuid(b.entryId)) { sendJson(res, 400, { error: 'Expected entryId' }); return true; }
        const [del] = await pool.execute('DELETE FROM fb_pcd_chest WHERE pcd_id=? AND entry_id=?', [pcd.pcd_id, b.entryId]);
        if (!del.affectedRows) { sendJson(res, 404, { error: 'entry_not_found' }); return true; }
        await pool.execute('UPDATE fb_pcds SET revision=revision+1 WHERE pcd_id=?', [pcd.pcd_id]);
        sendJson(res, 200, { status: 'entry_removed', entryId: b.entryId });
        return true;
      }
      if (action === 'toggle_entry_freeze') {
        if (!validUuid(b.entryId)) { sendJson(res, 400, { error: 'Expected entryId' }); return true; }
        const [eRows] = await pool.execute('SELECT frozen FROM fb_pcd_chest WHERE pcd_id=? AND entry_id=? LIMIT 1', [pcd.pcd_id, b.entryId]);
        if (!eRows.length) { sendJson(res, 404, { error: 'entry_not_found' }); return true; }
        const nextFrozen = !eRows[0].frozen;
        await pool.execute('UPDATE fb_pcd_chest SET frozen=? WHERE pcd_id=? AND entry_id=?', [nextFrozen ? 1 : 0, pcd.pcd_id, b.entryId]);
        sendJson(res, 200, { status: 'updated', entryId: b.entryId, frozen: nextFrozen });
        return true;
      }
      if (action === 'remove_custom_entry') {
        if (!validUuid(b.entryId)) { sendJson(res, 400, { error: 'Expected entryId' }); return true; }
        const [eRows] = await pool.execute('SELECT namespace FROM fb_pcd_custom_entries WHERE pcd_id=? AND entry_id=? LIMIT 1', [pcd.pcd_id, b.entryId]);
        if (!eRows.length) { sendJson(res, 404, { error: 'custom_entry_not_found' }); return true; }
        await pool.execute('DELETE FROM fb_pcd_custom_entries WHERE pcd_id=? AND entry_id=?', [pcd.pcd_id, b.entryId]);
        await pool.execute('UPDATE fb_pcds SET revision=revision+1 WHERE pcd_id=?', [pcd.pcd_id]);
        await auditEvent('api_pcd_custom_entry_removed', eRows[0].namespace, { pcdId: pcd.pcd_id, playerId: pcd.player_id });
        sendJson(res, 200, { status: 'custom_entry_removed', entryId: b.entryId });
        return true;
      }
      if (action === 'toggle_custom_entry_freeze') {
        if (!validUuid(b.entryId)) { sendJson(res, 400, { error: 'Expected entryId' }); return true; }
        const [eRows] = await pool.execute('SELECT namespace, frozen FROM fb_pcd_custom_entries WHERE pcd_id=? AND entry_id=? LIMIT 1', [pcd.pcd_id, b.entryId]);
        if (!eRows.length) { sendJson(res, 404, { error: 'custom_entry_not_found' }); return true; }
        const nextFrozen = !eRows[0].frozen;
        await pool.execute('UPDATE fb_pcd_custom_entries SET frozen=? WHERE pcd_id=? AND entry_id=?', [nextFrozen ? 1 : 0, pcd.pcd_id, b.entryId]);
        await auditEvent('api_pcd_custom_entry_freeze', eRows[0].namespace, { pcdId: pcd.pcd_id, playerId: pcd.player_id });
        sendJson(res, 200, { status: 'updated', entryId: b.entryId, frozen: nextFrozen });
        return true;
      }
      if (action === 'block_player' || action === 'unblock_player' || action === 'kick_member' || action === 'add_member' || action === 'transfer_ownership') {
        if (!validUuid(b.targetPlayerId)) { sendJson(res, 400, { error: 'Expected targetPlayerId' }); return true; }
        if (action === 'block_player') {
          await pool.execute("INSERT INTO fb_pcd_members(pcd_id, player_id, role, status) VALUES (?,?,'member','blocked') ON DUPLICATE KEY UPDATE status='blocked'", [pcd.pcd_id, b.targetPlayerId]);
          await pool.execute("UPDATE fb_pcds SET status='active' WHERE player_id=? AND status='dormant'", [b.targetPlayerId]);
          const [targetOwn] = await pool.execute('SELECT pcd_id FROM fb_pcds WHERE player_id=? LIMIT 1', [b.targetPlayerId]);
          if (targetOwn.length && targetOwn[0].pcd_id !== pcd.pcd_id) {
            await pool.execute('UPDATE fb_pcd_ownership SET pcd_id=? WHERE pcd_id=? AND owner_player_id=?', [targetOwn[0].pcd_id, pcd.pcd_id, b.targetPlayerId]);
          }
          sendJson(res, 200, { status: 'blocked', targetPlayerId: b.targetPlayerId });
          return true;
        }
        if (action === 'unblock_player') {
          await pool.execute("DELETE FROM fb_pcd_members WHERE pcd_id=? AND player_id=? AND status='blocked'", [pcd.pcd_id, b.targetPlayerId]);
          sendJson(res, 200, { status: 'unblocked', targetPlayerId: b.targetPlayerId });
          return true;
        }
        if (action === 'kick_member') {
          await pool.execute("DELETE FROM fb_pcd_members WHERE pcd_id=? AND player_id=? AND status='active'", [pcd.pcd_id, b.targetPlayerId]);
          await pool.execute("UPDATE fb_pcds SET status='active' WHERE player_id=? AND status='dormant'", [b.targetPlayerId]);
          const [targetOwn] = await pool.execute('SELECT pcd_id FROM fb_pcds WHERE player_id=? LIMIT 1', [b.targetPlayerId]);
          if (targetOwn.length && targetOwn[0].pcd_id !== pcd.pcd_id) {
            await pool.execute('UPDATE fb_pcd_ownership SET pcd_id=? WHERE pcd_id=? AND owner_player_id=?', [targetOwn[0].pcd_id, pcd.pcd_id, b.targetPlayerId]);
          }
          sendJson(res, 200, { status: 'kicked', targetPlayerId: b.targetPlayerId });
          return true;
        }
        if (action === 'add_member') {
          const targetOwn = await ensurePlayerPcd(b.targetPlayerId);
          await pool.execute("DELETE FROM fb_pcd_members WHERE player_id=? AND status='active'", [b.targetPlayerId]);
          await pool.execute("INSERT INTO fb_pcd_members(pcd_id, player_id, role, status) VALUES (?,?,'member','active') ON DUPLICATE KEY UPDATE status='active'", [pcd.pcd_id, b.targetPlayerId]);
          await pool.execute("UPDATE fb_pcds SET status='dormant' WHERE pcd_id=?", [targetOwn.pcdId]);
          sendJson(res, 200, { status: 'member_added', targetPlayerId: b.targetPlayerId });
          return true;
        }
        if (action === 'transfer_ownership') {
          if (b.targetPlayerId === pcd.player_id) { sendJson(res, 400, { error: 'already_owner' }); return true; }
          const conn = await pool.getConnection();
          try {
            await conn.beginTransaction();
            await conn.query('SET FOREIGN_KEY_CHECKS=0');
            // Swap ownership cleanly: previous owner's slot gets a fresh empty PCD, target's old dormant PCD is replaced.
            // Companion owner_player_id is immutable: pets follow their owner's active PCD without re-parenting owner_player_id.
            const [targetOld] = await conn.execute('SELECT pcd_id FROM fb_pcds WHERE player_id=? LIMIT 1', [b.targetPlayerId]);
            if (targetOld.length) {
              await conn.execute('UPDATE fb_pcd_ownership SET pcd_id=? WHERE pcd_id=? AND owner_player_id=?', [pcd.pcd_id, targetOld[0].pcd_id, b.targetPlayerId]);
              await conn.execute('DELETE FROM fb_pcd_ownership WHERE pcd_id=?', [targetOld[0].pcd_id]);
              await conn.execute('DELETE FROM fb_pcd_custom_entries WHERE pcd_id=?', [targetOld[0].pcd_id]);
              await conn.execute('DELETE FROM fb_pcd_chest WHERE pcd_id=?', [targetOld[0].pcd_id]);
              await conn.execute('DELETE FROM fb_pcds WHERE pcd_id=?', [targetOld[0].pcd_id]);
            }
            await conn.execute('UPDATE fb_pcds SET player_id=?, status=\'active\' WHERE pcd_id=?', [b.targetPlayerId, pcd.pcd_id]);
            await conn.execute('UPDATE fb_pcd_custom_entries SET player_id=? WHERE pcd_id=?', [b.targetPlayerId, pcd.pcd_id]);
            await conn.execute('UPDATE fb_pcd_chest SET player_id=? WHERE pcd_id=?', [b.targetPlayerId, pcd.pcd_id]);
            await conn.execute('DELETE FROM fb_pcd_members WHERE pcd_id=? AND player_id=?', [pcd.pcd_id, b.targetPlayerId]);
            const newOwnerPcd = randomUUID();
            await conn.execute("INSERT INTO fb_pcds(pcd_id, player_id, status, revision) VALUES (?,?,'active',0)", [newOwnerPcd, pcd.player_id]);
            if (pcd.player_id) {
              await conn.execute('UPDATE fb_pcd_ownership SET pcd_id=? WHERE pcd_id=? AND owner_player_id=?', [newOwnerPcd, pcd.pcd_id, pcd.player_id]);
            }
            await conn.query('SET FOREIGN_KEY_CHECKS=1');
            await conn.commit();
          } catch (e) {
            try { await conn.query('SET FOREIGN_KEY_CHECKS=1'); } catch {}
            await conn.rollback();
            throw e;
          } finally { conn.release(); }
          await auditEvent('api_pcd_ownership_transfer', 'ok', { pcdId: pcd.pcd_id, playerId: b.targetPlayerId });
          sendJson(res, 200, { status: 'ownership_transferred', pcdId: pcd.pcd_id, newOwnerPlayerId: b.targetPlayerId });
          return true;
        }
      }
      sendJson(res, 400, { error: 'invalid_pcd_action' });
      return true;
    }

    sendJson(res, 404, { error: 'Not found' });
    return true;
  }

  return { handleAdminRoute, getFreezeMap };
}

module.exports = { createAdminOps };
