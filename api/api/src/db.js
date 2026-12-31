'use strict';

const fs = require('node:fs');
const path = require('node:path');
let mysqlMod = null;
function getMysql() {
  if (!mysqlMod) mysqlMod = require('mysql2/promise');
  return mysqlMod;
}

const PEN_TABLES = new Set([
  'fb_ppi',
  'fb_identities',
  'fb_pcds',
  'fb_pcd_members',
  'fb_pcd_chest',
  'fb_pcd_custom_entries',
  'fb_pcd_ops',
  'fb_pcd_cooldowns',
  'fb_pcd_mgmt_requests',
  'fb_pcd_ownership',
  'fb_presence',
  'fb_consent_docs',
  'fb_consents',
  'fb_onboarding',
  'fb_deletion_requests',
  'fb_export_tokens',
  'fb_state_snapshots',
  'fb_server_state',
  'fb_ppi_blocks',
  'fb_super_ender_chest',
  'fb_entity_transfers',
  // Legacy names kept during non-destructive rename
  'player_profiles',
  'player_identities',
  'player_pcds',
  'pcd_memberships',
  'pcd_chest_entries',
  'pcd_operations',
  'pcd_command_cooldowns',
  'player_presence',
  'consent_documents',
  'player_consents',
  'onboarding_sessions',
  'player_deletion_requests',
  'data_export_tokens',
  'player_state_snapshots',
  'player_server_state',
  'legacy_snapshots'
]);

const STEN_TABLES = new Set([
  'fb_sten_servers',
  'fb_spi_requests',
  'fb_portals',
  'fb_portal_arrivals',
  'fb_api_admin',
  'fb_api_sessions',
  'fb_operator_requests',
  'fb_audit_log',
  'fb_settings',
  'fb_freeze_state',
  'fb_rate_limits',
  'fb_migrations',
  // Legacy names kept during non-destructive rename
  'sten_servers',
  'security_audit_log',
  'auth_rate_limits',
  'fb_cross_chat'
]);

const VALID_MODES = new Set(['communal', 'individual']);
const ARCH_STATE_FILE = process.env.FB_ARCH_STATE_FILE || (fs.existsSync('/data') ? '/data/architecture.json' : path.resolve(__dirname, '../../data/architecture.json'));

function normalizeMode(value) {
  const v = String(value || '').trim().toLowerCase();
  return VALID_MODES.has(v) ? v : null;
}

function readArchitectureState() {
  try {
    if (!fs.existsSync(ARCH_STATE_FILE)) return null;
    const raw = JSON.parse(fs.readFileSync(ARCH_STATE_FILE, 'utf8'));
    const mode = normalizeMode(raw?.mode);
    if (!mode) return null;
    return {
      mode,
      locked: !!raw.locked,
      penDatabase: typeof raw.penDatabase === 'string' && raw.penDatabase.trim() ? raw.penDatabase.trim() : null,
      stenDatabase: typeof raw.stenDatabase === 'string' && raw.stenDatabase.trim() ? raw.stenDatabase.trim() : null,
      updatedAt: raw.updatedAt || null
    };
  } catch {
    return null;
  }
}

function writeArchitectureState(state) {
  const mode = normalizeMode(state?.mode) || 'communal';
  const payload = {
    mode,
    locked: !!state?.locked,
    penDatabase: state?.penDatabase || null,
    stenDatabase: state?.stenDatabase || null,
    updatedAt: new Date().toISOString()
  };
  fs.mkdirSync(path.dirname(ARCH_STATE_FILE), { recursive: true });
  fs.writeFileSync(ARCH_STATE_FILE, JSON.stringify(payload, null, 2) + '\n', { mode: 0o600 });
  return payload;
}

function clearArchitectureState() {
  try {
    if (fs.existsSync(ARCH_STATE_FILE)) fs.unlinkSync(ARCH_STATE_FILE);
  } catch {}
}

function validDbName(name, fallback) {
  const s = String(name || '').trim();
  return /^[A-Za-z0-9_]{1,64}$/.test(s) ? s : fallback;
}

function resolveDbConfig(config) {
  const envMode = normalizeMode(process.env.FB_DB_MODE);
  const fileState = readArchitectureState();
  const mode = envMode || fileState?.mode || 'communal';
  const baseDb = validDbName(process.env.DB_NAME || config.databaseName, 'futurebridge');
  const penDatabase = mode === 'individual'
    ? validDbName(process.env.DB_PEN_NAME || fileState?.penDatabase || `${baseDb}_pen`, 'futurebridge_pen')
    : baseDb;
  const stenDatabase = mode === 'individual'
    ? validDbName(process.env.DB_STEN_NAME || fileState?.stenDatabase || `${baseDb}_sten`, 'futurebridge_sten')
    : baseDb;
  return {
    mode,
    locked: !!fileState?.locked,
    host: process.env.DB_HOST || config.databaseHost,
    port: Number(process.env.DB_PORT || config.databasePort),
    user: process.env.DB_USER || config.databaseUser,
    password: process.env.DB_PASSWORD || '',
    poolLimit: Math.max(2, Number(process.env.DB_POOL_LIMIT || config.databasePoolSize || 6)),
    baseDatabase: baseDb,
    penDatabase,
    stenDatabase
  };
}

function detectTargetEnv(sql) {
  const s = String(sql || '');
  const tokens = s.match(/\b(?:fb_[a-z_]+|player_[a-z_]+|pcd_[a-z_]+|consent_documents|onboarding_sessions|sten_servers|data_export_tokens|auth_rate_limits|security_audit_log|legacy_snapshots)\b/gi);
  if (!tokens || !tokens.length) return 'pen';
  let hasPen = false;
  let hasSten = false;
  for (const raw of tokens) {
    const t = raw.toLowerCase();
    if (PEN_TABLES.has(t)) hasPen = true;
    else if (STEN_TABLES.has(t)) hasSten = true;
  }
  if (hasSten && !hasPen) return 'sten';
  if (hasPen && !hasSten) return 'pen';
  return 'pen';
}

function createMysqlPool(cfg, database) {
  return getMysql().createPool({
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    database,
    waitForConnections: true,
    connectionLimit: cfg.poolLimit,
    queueLimit: 0,
    charset: 'utf8mb4'
  });
}

async function ensureDatabaseExists(cfg, dbName) {
  // First check if the database already exists and is accessible to the configured app user.
  try {
    const checkConn = await getMysql().createConnection({
      host: cfg.host,
      port: cfg.port,
      user: cfg.user,
      password: cfg.password,
      database: dbName,
      charset: 'utf8mb4'
    });
    await checkConn.end();
    return;
  } catch {}
  try {
    const adminConn = await getMysql().createConnection({
      host: cfg.host,
      port: cfg.port,
      user: cfg.user,
      password: cfg.password,
      charset: 'utf8mb4'
    });
    try {
      await adminConn.query(`CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    } finally {
      await adminConn.end();
    }
  } catch (err) {
    throw new Error(
      `Cannot access or create database "${dbName}" as "${cfg.user}". ` +
      `Pre-create it and grant privileges via MariaDB root: ` +
      `CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4; ` +
      `GRANT ALL PRIVILEGES ON \`${dbName}\`.* TO '${cfg.user}'@'%'; FLUSH PRIVILEGES; (${err.code || err.message})`
    );
  }
}

class DualConnection {
  constructor(penPool, stenPool, isIndividual) {
    this.penPool = penPool;
    this.stenPool = stenPool;
    this.isIndividual = isIndividual;
    this._penConn = null;
    this._stenConn = null;
    this._inTx = false;
    this._fkDisabled = false;
  }

  async _get(target) {
    if (!this.isIndividual || target === 'pen') {
      if (!this._penConn) {
        this._penConn = await this.penPool.getConnection();
        if (this._inTx) await this._penConn.beginTransaction();
        if (this._fkDisabled) await this._penConn.query('SET FOREIGN_KEY_CHECKS=0');
      }
      return this._penConn;
    }
    if (!this._stenConn) {
      this._stenConn = await this.stenPool.getConnection();
      if (this._inTx) await this._stenConn.beginTransaction();
      if (this._fkDisabled) await this._stenConn.query('SET FOREIGN_KEY_CHECKS=0');
    }
    return this._stenConn;
  }

  async query(sql, params) {
    if (/^\s*SET\s+FOREIGN_KEY_CHECKS\s*=\s*([01])/i.test(String(sql))) {
      this._fkDisabled = String(sql).includes('0');
      const results = [];
      if (this._penConn) results.push(await this._penConn.query(sql));
      if (this._stenConn) results.push(await this._stenConn.query(sql));
      return results[0] || [null, null];
    }
    const target = detectTargetEnv(sql);
    const conn = await this._get(target);
    return conn.query(sql, params);
  }

  async execute(sql, params) {
    const target = detectTargetEnv(sql);
    const conn = await this._get(target);
    return conn.execute(sql, params);
  }

  async beginTransaction() {
    this._inTx = true;
    if (this._penConn) await this._penConn.beginTransaction();
    if (this._stenConn) await this._stenConn.beginTransaction();
  }

  async commit() {
    this._inTx = false;
    if (this._penConn) await this._penConn.commit();
    if (this._stenConn) await this._stenConn.commit();
  }

  async rollback() {
    this._inTx = false;
    if (this._penConn) { try { await this._penConn.rollback(); } catch {} }
    if (this._stenConn) { try { await this._stenConn.rollback(); } catch {} }
  }

  release() {
    if (this._penConn) { try { this._penConn.release(); } catch {} this._penConn = null; }
    if (this._stenConn) { try { this._stenConn.release(); } catch {} this._stenConn = null; }
  }
}

function createDatabaseRouter(config) {
  const cfg = resolveDbConfig(config);
  let penPool = createMysqlPool(cfg, cfg.penDatabase);
  let stenPool = cfg.mode === 'individual' ? createMysqlPool(cfg, cfg.stenDatabase) : penPool;

  const router = {
    get mode() { return cfg.mode; },
    get locked() { return cfg.locked; },
    get penDatabase() { return cfg.penDatabase; },
    get stenDatabase() { return cfg.stenDatabase; },
    get isIndividual() { return cfg.mode === 'individual'; },
    get penPool() { return penPool; },
    get stenPool() { return stenPool; },
    config: cfg,
    getArchitectureInfo() {
      return {
        architectureMode: cfg.mode,
        architectureLocked: cfg.locked,
        penDatabase: cfg.penDatabase,
        stenDatabase: cfg.stenDatabase,
        separateDatabases: cfg.mode === 'individual'
      };
    },
    setLocked(locked) {
      cfg.locked = !!locked;
      writeArchitectureState({
        mode: cfg.mode,
        locked: cfg.locked,
        penDatabase: cfg.penDatabase,
        stenDatabase: cfg.stenDatabase
      });
    },
    unlockAfterReset() {
      cfg.locked = false;
      clearArchitectureState();
    },
    async switchModeOnSetup(nextMode, { penDbName, stenDbName, initSchema } = {}) {
      const m = normalizeMode(nextMode);
      if (!m) throw new Error('Invalid architecture mode. Expected communal or individual.');
      const nextPen = m === 'individual'
        ? validDbName(penDbName || `${cfg.baseDatabase}_pen`, 'futurebridge_pen')
        : cfg.baseDatabase;
      const nextSten = m === 'individual'
        ? validDbName(stenDbName || `${cfg.baseDatabase}_sten`, 'futurebridge_sten')
        : cfg.baseDatabase;
      if (m === 'individual' && nextPen === nextSten) {
        throw new Error('PEN and STEN database names must be different in Individual mode.');
      }
      if (m === 'individual') {
        await ensureDatabaseExists(cfg, nextPen);
        await ensureDatabaseExists(cfg, nextSten);
        const newPenPool = createMysqlPool(cfg, nextPen);
        const newStenPool = createMysqlPool(cfg, nextSten);
        const oldPen = penPool;
        const oldSten = stenPool;
        penPool = newPenPool;
        stenPool = newStenPool;
        cfg.mode = m;
        cfg.locked = true;
        cfg.penDatabase = nextPen;
        cfg.stenDatabase = nextSten;
        try {
          if (typeof initSchema === 'function') await initSchema();
        } catch (err) {
          penPool = oldPen;
          stenPool = oldSten;
          cfg.mode = 'communal';
          cfg.locked = false;
          cfg.penDatabase = cfg.baseDatabase;
          cfg.stenDatabase = cfg.baseDatabase;
          await newPenPool.end().catch(() => {});
          await newStenPool.end().catch(() => {});
          throw err;
        }
        writeArchitectureState({
          mode: m,
          locked: true,
          penDatabase: nextPen,
          stenDatabase: nextSten
        });
        if (oldPen && oldPen !== penPool) oldPen.end().catch(() => {});
        if (oldSten && oldSten !== oldPen && oldSten !== stenPool) oldSten.end().catch(() => {});
      } else {
        writeArchitectureState({
          mode: m,
          locked: true,
          penDatabase: nextPen,
          stenDatabase: nextSten
        });
        cfg.mode = m;
        cfg.locked = true;
        cfg.penDatabase = nextPen;
        cfg.stenDatabase = nextSten;
      }
      return router.getArchitectureInfo();
    },
    query(sql, params) {
      if (cfg.mode !== 'individual') return penPool.query(sql, params);
      const target = detectTargetEnv(sql);
      return (target === 'sten' ? stenPool : penPool).query(sql, params);
    },
    execute(sql, params) {
      if (cfg.mode !== 'individual') return penPool.execute(sql, params);
      const target = detectTargetEnv(sql);
      return (target === 'sten' ? stenPool : penPool).execute(sql, params);
    },
    async getConnection() {
      if (cfg.mode !== 'individual') return penPool.getConnection();
      return new DualConnection(penPool, stenPool, true);
    },
    async ping() {
      await penPool.query('SELECT 1');
      if (cfg.mode === 'individual') await stenPool.query('SELECT 1');
      return true;
    },
    async end() {
      await penPool.end();
      if (cfg.mode === 'individual') await stenPool.end();
    }
  };

  return router;
}

module.exports = {
  PEN_TABLES,
  STEN_TABLES,
  ARCH_STATE_FILE,
  normalizeMode,
  validDbName,
  readArchitectureState,
  writeArchitectureState,
  clearArchitectureState,
  resolveDbConfig,
  detectTargetEnv,
  ensureDatabaseExists,
  createDatabaseRouter
};
