'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { schema, PEN_SCHEMA, STEN_SCHEMA, seedMandatoryConsent, initDb } = require('../api/api/src/schema');
const {
  PEN_TABLES,
  STEN_TABLES,
  normalizeMode,
  validDbName,
  detectTargetEnv
} = require('../api/api/src/db');

test('every schema table maps strictly to either PEN or STEN with zero overlap or cross-DB FKs', () => {
  assert.equal(PEN_SCHEMA.length + STEN_SCHEMA.length, schema.length);
  assert.equal(PEN_SCHEMA.length, 21);
  assert.equal(STEN_SCHEMA.length, 13);

  for (const stmt of schema) {
    const m = /CREATE TABLE IF NOT EXISTS\s+([a-z_]+)/i.exec(stmt);
    assert.ok(m, `Expected CREATE TABLE statement: ${stmt.slice(0, 60)}`);
    const tbl = m[1].toLowerCase();
    const inPen = PEN_TABLES.has(tbl);
    const inSten = STEN_TABLES.has(tbl);
    assert.equal(inPen !== inSten, true, `Table ${tbl} must belong to exactly one of PEN or STEN`);
  }

  for (const [label, list, ownSet] of [['PEN', PEN_SCHEMA, PEN_TABLES], ['STEN', STEN_SCHEMA, STEN_TABLES]]) {
    for (const stmt of list) {
      for (const fm of stmt.matchAll(/REFERENCES\s+([a-z_]+)/gi)) {
        const ref = fm[1].toLowerCase();
        assert.equal(ownSet.has(ref), true, `Cross-DB FK detected in ${label}: references ${ref}`);
      }
    }
  }
});

test('detectTargetEnv routes confirmed PEN and STEN tables accurately', () => {
  assert.equal(detectTargetEnv('SELECT * FROM fb_ppi WHERE player_id=?'), 'pen');
  assert.equal(detectTargetEnv('SELECT * FROM fb_pcds LIMIT 1'), 'pen');
  assert.equal(detectTargetEnv('SELECT * FROM fb_pcd_chest WHERE pcd_id=?'), 'pen');
  assert.equal(detectTargetEnv('SELECT * FROM fb_pcd_custom_entries WHERE pcd_id=?'), 'pen');
  assert.equal(detectTargetEnv('SELECT * FROM fb_pcd_ownership WHERE owner_player_id=?'), 'pen');
  assert.equal(detectTargetEnv('SELECT * FROM fb_ppi_blocks WHERE server_id=?'), 'pen');
  assert.equal(detectTargetEnv('SELECT * FROM fb_entity_transfers WHERE status=?'), 'pen');
  assert.equal(detectTargetEnv('SELECT * FROM fb_super_ender_chest WHERE player_id=?'), 'pen');

  assert.equal(detectTargetEnv('SELECT * FROM fb_sten_servers'), 'sten');
  assert.equal(detectTargetEnv('SELECT * FROM fb_spi_requests'), 'sten');
  assert.equal(detectTargetEnv('SELECT * FROM fb_portals'), 'sten');
  assert.equal(detectTargetEnv('SELECT * FROM fb_portal_arrivals'), 'sten');
  assert.equal(detectTargetEnv('SELECT * FROM fb_api_admin'), 'sten');
  assert.equal(detectTargetEnv('SELECT * FROM fb_api_sessions'), 'sten');
  assert.equal(detectTargetEnv('SELECT * FROM fb_settings'), 'sten');
  assert.equal(detectTargetEnv('SELECT * FROM fb_freeze_state'), 'sten');
  assert.equal(detectTargetEnv('SELECT * FROM fb_audit_log'), 'sten');
  assert.equal(detectTargetEnv('SELECT * FROM fb_rate_limits'), 'sten');
  assert.equal(detectTargetEnv('SELECT * FROM fb_migrations'), 'sten');
  assert.equal(detectTargetEnv('SELECT * FROM fb_operator_requests'), 'sten');
});

test('normalizeMode and validDbName validate architecture inputs strictly', () => {
  assert.equal(normalizeMode('communal'), 'communal');
  assert.equal(normalizeMode('INDIVIDUAL'), 'individual');
  assert.equal(normalizeMode('hybrid'), null);
  assert.equal(normalizeMode(''), null);

  assert.equal(validDbName('futurebridge_pen', 'fallback'), 'futurebridge_pen');
  assert.equal(validDbName('futurebridge_sten', 'fallback'), 'futurebridge_sten');
  assert.equal(validDbName('bad; DROP TABLE fb_ppi;--', 'fallback'), 'fallback');
  assert.equal(validDbName('', 'fallback'), 'fallback');
});

test('FB122726-1049 schema defines 1:1 XUID-HMAC linking on fb_identities and nullable xuid_hash on fb_onboarding with zero raw XUID columns', () => {
  const identStmt = PEN_SCHEMA.find(s => /CREATE TABLE IF NOT EXISTS\s+fb_identities\b/i.test(s));
  assert.ok(identStmt, 'fb_identities must be in PEN_SCHEMA');
  assert.match(identStmt, /xuid_owner_player_id\s+CHAR\(36\)\s+GENERATED ALWAYS AS\s+\(IF\(provider\s*=\s*'minecraft-xuid-hmac',\s*TRIM\(player_id\),\s*NULL\)\)\s+STORED/i);
  assert.match(identStmt, /KEY\s+idx_identity_player_provider\(player_id,\s*provider\)/i);
  assert.match(identStmt, /UNIQUE KEY\s+uq_identity_one_xuid_per_player\(xuid_owner_player_id\)/i);
  assert.doesNotMatch(identStmt, /\bxuid\s+(?:VARCHAR|CHAR|BIGINT|INT|TEXT)/i, 'fb_identities must never have a raw xuid column');

  const onbStmt = PEN_SCHEMA.find(s => /CREATE TABLE IF NOT EXISTS\s+fb_onboarding\b/i.test(s));
  assert.ok(onbStmt, 'fb_onboarding must be in PEN_SCHEMA');
  assert.match(onbStmt, /\bxuid_hash\s+CHAR\(64\)\s+NULL/i);
  assert.match(onbStmt, /KEY\s+idx_onboarding_xuid\(xuid_hash,\s*server_id,\s*expires_at_ms\)/i);
  assert.doesNotMatch(onbStmt, /\bxuid\s+(?:VARCHAR|CHAR|BIGINT|INT|TEXT)/i, 'fb_onboarding must never have a raw xuid column');
});

test('detectTargetEnv routes XUID-HMAC migration DDL to PEN and migration marker to STEN', () => {
  assert.equal(detectTargetEnv('SHOW COLUMNS FROM fb_identities'), 'pen');
  assert.equal(detectTargetEnv('SHOW INDEX FROM fb_identities'), 'pen');
  assert.equal(
    detectTargetEnv("ALTER TABLE fb_identities ADD COLUMN xuid_owner_player_id CHAR(36) GENERATED ALWAYS AS (IF(provider = 'minecraft-xuid-hmac', TRIM(player_id), NULL)) STORED AFTER player_id"),
    'pen'
  );
  assert.equal(detectTargetEnv('ALTER TABLE fb_identities ADD KEY idx_identity_player_provider(player_id, provider)'), 'pen');
  assert.equal(detectTargetEnv('ALTER TABLE fb_identities ADD UNIQUE KEY uq_identity_one_xuid_per_player(xuid_owner_player_id)'), 'pen');
  assert.equal(detectTargetEnv('SHOW COLUMNS FROM fb_onboarding'), 'pen');
  assert.equal(detectTargetEnv('SHOW INDEX FROM fb_onboarding'), 'pen');
  assert.equal(detectTargetEnv('ALTER TABLE fb_onboarding ADD COLUMN xuid_hash CHAR(64) NULL AFTER username_hash'), 'pen');
  assert.equal(detectTargetEnv('ALTER TABLE fb_onboarding ADD KEY idx_onboarding_xuid(xuid_hash, server_id, expires_at_ms)'), 'pen');
  assert.equal(detectTargetEnv("INSERT IGNORE INTO fb_migrations(migration_key) VALUES ('xuid-hmac-identity-v1')"), 'sten');
});

test('initDb applies XUID-HMAC additive migration once and is idempotent on subsequent startups', async () => {
  const state = {
    identCols: ['provider', 'subject', 'player_id', 'display_name', 'server_id'],
    identIndexes: ['PRIMARY', 'idx_identity_player'],
    onbCols: ['session_id', 'username_hash', 'display_name', 'player_id', 'server_id', 'observed_at', 'expires_at_ms'],
    onbIndexes: ['PRIMARY', 'idx_onboarding_name', 'idx_onboarding_player'],
    migrations: new Set()
  };
  let executedSql = [];

  const mockPool = {
    async query(sql) {
      const s = String(sql).trim();
      executedSql.push(s);
      if (s === 'SHOW TABLES') return [[]];
      if (s === 'SHOW COLUMNS FROM fb_ppi') return [[
        { Field: 'player_id' }, { Field: 'display_name' }, { Field: 'fb_username' },
        { Field: 'auto_if_sync' }, { Field: 'cross_messaging' }, { Field: 'sync_messages' },
        { Field: 'allow_op_management' }, { Field: 'frozen' }
      ]];
      if (s === 'SHOW INDEX FROM fb_ppi') return [[{ Key_name: 'uq_fb_username' }]];
      if (s === 'SHOW COLUMNS FROM fb_presence') return [[{ Field: 'last_server_id' }, { Field: 'last_position_json' }]];
      if (s === 'SHOW COLUMNS FROM fb_pcds') return [[{ Field: 'player_id', Null: 'YES' }, { Field: 'allow_op_management' }, { Field: 'frozen' }]];
      if (s === 'SHOW COLUMNS FROM fb_pcd_chest') return [[{ Field: 'player_id', Null: 'YES' }, { Field: 'frozen' }, { Field: 'sync_origin' }]];
      if (s === 'SHOW COLUMNS FROM fb_pcd_members') return [[{ Field: 'join_mode', Type: "enum('dormant','merge')" }, { Field: 'prev_sharing_enabled' }]];
      if (s === 'SHOW COLUMNS FROM fb_sten_servers') return [[
        { Field: 'status', Type: "enum('registered','pending_approval','online','starting','stopping','offline','suspended')" },
        { Field: 'server_provider' }, { Field: 'mc_version' }, { Field: 'approval_token_hash' },
        { Field: 'auth_token_hash' }, { Field: 'transfer_host' }, { Field: 'transfer_port' }, { Field: 'is_home_server' }
      ]];
      if (s === 'SHOW COLUMNS FROM fb_export_tokens') return [[{ Field: 'token_enc' }]];
      if (s === 'SHOW COLUMNS FROM fb_portals') return [[{ Field: 'axis' }, { Field: 'width' }, { Field: 'height' }]];
      if (s === 'SHOW COLUMNS FROM fb_portal_arrivals') return [[{ Field: 'axis' }, { Field: 'width' }, { Field: 'height' }, { Field: 'is_home_respawn' }, { Field: 'arrival_mode' }, { Field: 'target_player_name' }]];
      if (s === 'SHOW COLUMNS FROM fb_super_ender_chest') return [[{ Field: 'lock_server_id' }, { Field: 'lock_token' }, { Field: 'lock_expires_ms' }]];
      if (s === 'SHOW COLUMNS FROM fb_api_admin') return [[
        { Field: 'api_key_hash', Type: 'varchar(255)' }, { Field: 'display_name' }, { Field: 'email' },
        { Field: 'role' }, { Field: 'prefs_json' }, { Field: 'last_login_at' }, { Field: 'last_login_ip' }
      ]];
      if (s === 'SHOW COLUMNS FROM fb_identities') return [state.identCols.map(Field => ({ Field }))];
      if (s === 'SHOW INDEX FROM fb_identities') return [state.identIndexes.map(Key_name => ({ Key_name }))];
      if (s === 'SHOW COLUMNS FROM fb_onboarding') return [state.onbCols.map(Field => ({ Field }))];
      if (s === 'SHOW INDEX FROM fb_onboarding') return [state.onbIndexes.map(Key_name => ({ Key_name }))];
      if (s === 'SHOW COLUMNS FROM fb_entity_transfers') return [[
        { Field: 'transfer_id' }, { Field: 'operation_id' }, { Field: 'ownership_id' }, { Field: 'entity_uid' },
        { Field: 'owner_player_id', Null: 'YES' }, { Field: 'pcd_id' }, { Field: 'source_server_id' },
        { Field: 'target_server_id' }, { Field: 'source_portal_id' }, { Field: 'target_portal_id' },
        { Field: 'transfer_mode' }, { Field: 'schema_version' }, { Field: 'entity_type_id' },
        { Field: 'entity_json' }, { Field: 'payload_bytes' }, { Field: 'payload_sha256' },
        { Field: 'status', Type: "enum('staging','pending','claimed','spawned','quarantined','rollback_claimed','rolled_back','cancelled','expired')" },
        { Field: 'claim_token' }, { Field: 'claim_expires_ms' }, { Field: 'claimed_by_server_id' },
        { Field: 'retry_count' }, { Field: 'quarantine_reason' }, { Field: 'expires_at_ms' },
        { Field: 'created_at' }, { Field: 'updated_at' }, { Field: 'completed_at' }
      ]];
      if (s === 'SHOW INDEX FROM fb_entity_transfers') return [[
        { Key_name: 'PRIMARY' }, { Key_name: 'uq_entity_op' }, { Key_name: 'idx_entity_target' },
        { Key_name: 'idx_entity_target_poll' }, { Key_name: 'idx_entity_portal_poll' },
        { Key_name: 'idx_entity_owner_status' }, { Key_name: 'idx_entity_pcd_status' },
        { Key_name: 'idx_entity_source_rollback' }, { Key_name: 'idx_entity_ownership' },
        { Key_name: 'idx_entity_claim_exp' }, { Key_name: 'idx_entity_exp' }
      ]];
      if (s.includes('information_schema.TABLE_CONSTRAINTS')) return [[{ CONSTRAINT_NAME: 'fk_transfer_ownership' }]];

      if (s.startsWith('ALTER TABLE fb_identities ADD COLUMN xuid_owner_player_id')) state.identCols.push('xuid_owner_player_id');
      if (s.startsWith('ALTER TABLE fb_identities ADD KEY idx_identity_player_provider')) state.identIndexes.push('idx_identity_player_provider');
      if (s.startsWith('ALTER TABLE fb_identities ADD UNIQUE KEY uq_identity_one_xuid_per_player')) state.identIndexes.push('uq_identity_one_xuid_per_player');
      if (s.startsWith('ALTER TABLE fb_onboarding ADD COLUMN xuid_hash')) state.onbCols.push('xuid_hash');
      if (s.startsWith('ALTER TABLE fb_onboarding ADD KEY idx_onboarding_xuid')) state.onbIndexes.push('idx_onboarding_xuid');

      if (s.startsWith('SELECT COUNT(*) AS c FROM fb_sten_servers')) return [[{ c: 1 }]];
      return [[]];
    },
    async execute(sql, params) {
      const s = String(sql).trim();
      executedSql.push(s);
      const migMatch = /INSERT IGNORE INTO fb_migrations\(migration_key\) VALUES \('([^']+)'\)/.exec(s);
      if (migMatch) state.migrations.add(migMatch[1]);
      if (s.includes("WHERE migration_key='ppi-op-mgmt-default-on-v1'")) return [[{ 1: 1 }]];
      if (s.startsWith('SELECT document_key')) return [[{ document_key: 'mandatory-core', body: '' }]];
      return [[]];
    }
  };

  const deps = {
    pool: mockPool,
    config: { allowList: false },
    ensureAssignedFbUsername: async () => {},
    refreshOfflineServers: async () => {},
    runTempDataCleanup: async () => {},
    runDeletionSweeper: async () => {}
  };

  // Run 1: Legacy open-beta DB missing all XUID-HMAC columns/indexes.
  await initDb(deps);
  const xuidAltersRun1 = executedSql.filter(s =>
    s.startsWith('ALTER TABLE fb_identities') || s.startsWith('ALTER TABLE fb_onboarding')
  );
  assert.equal(xuidAltersRun1.length, 5);
  assert.equal(state.identCols.includes('xuid_owner_player_id'), true);
  assert.equal(state.identIndexes.includes('idx_identity_player_provider'), true);
  assert.equal(state.identIndexes.includes('uq_identity_one_xuid_per_player'), true);
  assert.equal(state.onbCols.includes('xuid_hash'), true);
  assert.equal(state.onbIndexes.includes('idx_onboarding_xuid'), true);
  assert.equal(state.migrations.has('xuid-hmac-identity-v1'), true);

  // Run 2: Already-migrated DB — must execute zero XUID-HMAC ALTER TABLE statements.
  executedSql = [];
  await initDb(deps);
  const xuidAltersRun2 = executedSql.filter(s =>
    s.startsWith('ALTER TABLE fb_identities') || s.startsWith('ALTER TABLE fb_onboarding')
  );
  assert.equal(xuidAltersRun2.length, 0);
});

test('seedMandatoryConsent seeds 2027-01-02-beta-3 with mc-api.io XUID-HMAC and fb_pcd_ownership disclosure idempotently', async () => {
  const docs = new Map([
    ['mandatory-core:2026-12-28-beta-2', {
      document_key: 'mandatory-core',
      version: '2026-12-28-beta-2',
      title: 'FutureBridge Privacy Policy & Terms of Service (Beta 2026-12-28)',
      body: 'prior',
      is_mandatory: 1,
      is_active: 1
    }]
  ]);
  let calls = [];

  const penPool = {
    async execute(sql, params = []) {
      const s = String(sql).trim();
      calls.push({ sql: s, params });
      if (s.startsWith('SELECT document_key, body FROM fb_consent_docs')) {
        const key = `${params[0]}:${params[1]}`;
        const existing = docs.get(key);
        return [existing ? [{ document_key: existing.document_key, body: existing.body }] : []];
      }
      if (s.startsWith("UPDATE fb_consent_docs SET body = REPLACE")) {
        const key = `${params[0]}:${params[1]}`;
        const existing = docs.get(key);
        if (existing && existing.body.includes('/futurebridge:pendashboard')) {
          existing.body = existing.body.replaceAll('/futurebridge:pendashboard', '/futurebridge:pen');
        }
        return [{}];
      }
      if (s.startsWith('UPDATE fb_consent_docs SET is_active=0')) {
        const skipVersion = params[0];
        for (const row of docs.values()) {
          if (row.document_key === 'mandatory-core' && row.is_mandatory === 1 && row.version !== skipVersion) {
            row.is_active = 0;
          }
        }
        return [{}];
      }
      if (s.startsWith('INSERT IGNORE INTO fb_consent_docs')) {
        const [document_key, version, title, body] = params;
        const key = `${document_key}:${version}`;
        if (!docs.has(key)) {
          docs.set(key, { document_key, version, title, body, is_mandatory: 1, is_active: 1 });
        }
        return [{}];
      }
      throw new Error(`Unexpected SQL in seedMandatoryConsent: ${s}`);
    }
  };

  // Run 1: Deactivates prior mandatory-core version and inserts 2027-01-02-beta-3 as active.
  await seedMandatoryConsent({ penPool });
  assert.equal(docs.get('mandatory-core:2026-12-28-beta-2').is_active, 0);
  const current = docs.get('mandatory-core:2027-01-02-beta-3');
  assert.ok(current, '2027-01-02-beta-3 must be inserted');
  assert.equal(current.is_mandatory, 1);
  assert.equal(current.is_active, 1);
  assert.match(current.body, /mc-api\.io/i);
  assert.match(current.body, /minecraft-xuid-hmac/);
  assert.match(current.body, /fb_ppi/);
  assert.match(current.body, /fb_pcd_ownership/);
  assert.match(current.body, /fb_entity_transfers/);
  assert.match(current.body, /Shared Pool Clouds have NO per-player item ownership tracking/i);
  assert.match(current.body, /NEVER stored/i);
  assert.match(current.body, /\/futurebridge:pen\b/);
  assert.doesNotMatch(current.body, /\/futurebridge:pendashboard/);
  assert.equal(calls.length, 3);

  // Run 2: Idempotent — only checks existence and performs no UPDATE or INSERT.
  calls = [];
  await seedMandatoryConsent({ penPool });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].sql.startsWith('SELECT document_key, body FROM fb_consent_docs'), true);
  const activeDocs = [...docs.values()].filter(d => d.document_key === 'mandatory-core' && d.is_active === 1);
  assert.equal(activeDocs.length, 1);
  assert.equal(activeDocs[0].version, '2027-01-02-beta-3');

  // Run 3: Existing deployment with stale /futurebridge:pendashboard is repaired in-place without version bump.
  current.body = current.body.replace('/futurebridge:pen', '/futurebridge:pendashboard');
  calls = [];
  await seedMandatoryConsent({ penPool });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].sql.startsWith("UPDATE fb_consent_docs SET body = REPLACE"), true);
  assert.match(current.body, /\/futurebridge:pen\b/);
  assert.doesNotMatch(current.body, /\/futurebridge:pendashboard/);
  assert.equal(current.is_active, 1);
  assert.equal(current.version, '2027-01-02-beta-3');
});

test('FB122526-1021 schema defines width and height TINYINT UNSIGNED defaults (4x5) on fb_portals and fb_portal_arrivals in STEN_SCHEMA', () => {
  const portalsStmt = STEN_SCHEMA.find(s => /CREATE TABLE IF NOT EXISTS\s+fb_portals\b/i.test(s));
  assert.ok(portalsStmt, 'fb_portals must be in STEN_SCHEMA');
  assert.match(portalsStmt, /axis\s+ENUM\('x','z'\)\s+NOT NULL,\s*width\s+TINYINT UNSIGNED NOT NULL DEFAULT 4,\s*height\s+TINYINT UNSIGNED NOT NULL DEFAULT 5,/i);

  const arrivalsStmt = STEN_SCHEMA.find(s => /CREATE TABLE IF NOT EXISTS\s+fb_portal_arrivals\b/i.test(s));
  assert.ok(arrivalsStmt, 'fb_portal_arrivals must be in STEN_SCHEMA');
  assert.match(arrivalsStmt, /axis\s+ENUM\('x','z'\)\s+NOT NULL,\s*width\s+TINYINT UNSIGNED NOT NULL DEFAULT 4,\s*height\s+TINYINT UNSIGNED NOT NULL DEFAULT 5,/i);
});

test('detectTargetEnv routes FB122526-1021 portal dimension migration DDL and marker strictly to STEN', () => {
  assert.equal(detectTargetEnv('SHOW COLUMNS FROM fb_portals'), 'sten');
  assert.equal(detectTargetEnv('ALTER TABLE fb_portals ADD COLUMN width TINYINT UNSIGNED NOT NULL DEFAULT 4 AFTER axis'), 'sten');
  assert.equal(detectTargetEnv('ALTER TABLE fb_portals ADD COLUMN height TINYINT UNSIGNED NOT NULL DEFAULT 5 AFTER width'), 'sten');
  assert.equal(detectTargetEnv('SHOW COLUMNS FROM fb_portal_arrivals'), 'sten');
  assert.equal(detectTargetEnv('ALTER TABLE fb_portal_arrivals ADD COLUMN width TINYINT UNSIGNED NOT NULL DEFAULT 4 AFTER axis'), 'sten');
  assert.equal(detectTargetEnv('ALTER TABLE fb_portal_arrivals ADD COLUMN height TINYINT UNSIGNED NOT NULL DEFAULT 5 AFTER width'), 'sten');
  assert.equal(detectTargetEnv("INSERT IGNORE INTO fb_migrations(migration_key) VALUES ('portal-dimensions-v1')"), 'sten');
});

test('initDb applies portal-dimensions-v1 additive migration once and is idempotent on subsequent startups', async () => {
  const state = {
    portalCols: ['portal_id', 'pattern_key', 'server_id', 'dimension_id', 'origin_x', 'origin_y', 'origin_z', 'axis', 'color_key', 'active', 'target_server_id'],
    arrivalCols: ['player_id', 'target_server_id', 'dimension_id', 'origin_x', 'origin_y', 'origin_z', 'axis', 'is_home_respawn', 'arrival_mode', 'target_player_name', 'expires_at_ms'],
    migrations: new Set()
  };
  let executedSql = [];

  const mockPool = {
    async query(sql) {
      const s = String(sql).trim();
      executedSql.push(s);
      if (s === 'SHOW TABLES') return [[]];
      if (s === 'SHOW COLUMNS FROM fb_ppi') return [[
        { Field: 'player_id' }, { Field: 'display_name' }, { Field: 'fb_username' },
        { Field: 'auto_if_sync' }, { Field: 'cross_messaging' }, { Field: 'sync_messages' },
        { Field: 'allow_op_management' }, { Field: 'frozen' }
      ]];
      if (s === 'SHOW INDEX FROM fb_ppi') return [[{ Key_name: 'uq_fb_username' }]];
      if (s === 'SHOW COLUMNS FROM fb_presence') return [[{ Field: 'last_server_id' }, { Field: 'last_position_json' }]];
      if (s === 'SHOW COLUMNS FROM fb_pcds') return [[{ Field: 'player_id', Null: 'YES' }, { Field: 'allow_op_management' }, { Field: 'frozen' }]];
      if (s === 'SHOW COLUMNS FROM fb_pcd_chest') return [[{ Field: 'player_id', Null: 'YES' }, { Field: 'frozen' }, { Field: 'sync_origin' }]];
      if (s === 'SHOW COLUMNS FROM fb_pcd_members') return [[{ Field: 'join_mode', Type: "enum('dormant','merge')" }, { Field: 'prev_sharing_enabled' }]];
      if (s === 'SHOW COLUMNS FROM fb_sten_servers') return [[
        { Field: 'status', Type: "enum('registered','pending_approval','online','starting','stopping','offline','suspended')" },
        { Field: 'server_provider' }, { Field: 'mc_version' }, { Field: 'approval_token_hash' },
        { Field: 'auth_token_hash' }, { Field: 'transfer_host' }, { Field: 'transfer_port' }, { Field: 'is_home_server' }
      ]];
      if (s === 'SHOW COLUMNS FROM fb_export_tokens') return [[{ Field: 'token_enc' }]];
      if (s === 'SHOW COLUMNS FROM fb_super_ender_chest') return [[{ Field: 'lock_server_id' }, { Field: 'lock_token' }, { Field: 'lock_expires_ms' }]];
      if (s === 'SHOW COLUMNS FROM fb_api_admin') return [[
        { Field: 'api_key_hash', Type: 'varchar(255)' }, { Field: 'display_name' }, { Field: 'email' },
        { Field: 'role' }, { Field: 'prefs_json' }, { Field: 'last_login_at' }, { Field: 'last_login_ip' }
      ]];
      if (s === 'SHOW COLUMNS FROM fb_identities') return [[{ Field: 'provider' }, { Field: 'subject' }, { Field: 'player_id' }, { Field: 'xuid_owner_player_id' }]];
      if (s === 'SHOW INDEX FROM fb_identities') return [[{ Key_name: 'PRIMARY' }, { Key_name: 'idx_identity_player_provider' }, { Key_name: 'uq_identity_one_xuid_per_player' }]];
      if (s === 'SHOW COLUMNS FROM fb_onboarding') return [[{ Field: 'session_id' }, { Field: 'username_hash' }, { Field: 'xuid_hash' }]];
      if (s === 'SHOW INDEX FROM fb_onboarding') return [[{ Key_name: 'PRIMARY' }, { Key_name: 'idx_onboarding_xuid' }]];
      if (s === 'SHOW COLUMNS FROM fb_portals') return [state.portalCols.map(Field => ({ Field }))];
      if (s === 'SHOW COLUMNS FROM fb_portal_arrivals') return [state.arrivalCols.map(Field => ({ Field }))];
      if (s === 'SHOW COLUMNS FROM fb_entity_transfers') return [[
        { Field: 'transfer_id' }, { Field: 'operation_id' }, { Field: 'ownership_id' }, { Field: 'entity_uid' },
        { Field: 'owner_player_id', Null: 'YES' }, { Field: 'pcd_id' }, { Field: 'source_server_id' },
        { Field: 'target_server_id' }, { Field: 'source_portal_id' }, { Field: 'target_portal_id' },
        { Field: 'transfer_mode' }, { Field: 'schema_version' }, { Field: 'entity_type_id' },
        { Field: 'entity_json' }, { Field: 'payload_bytes' }, { Field: 'payload_sha256' },
        { Field: 'status', Type: "enum('staging','pending','claimed','spawned','quarantined','rollback_claimed','rolled_back','cancelled','expired')" },
        { Field: 'claim_token' }, { Field: 'claim_expires_ms' }, { Field: 'claimed_by_server_id' },
        { Field: 'retry_count' }, { Field: 'quarantine_reason' }, { Field: 'expires_at_ms' },
        { Field: 'created_at' }, { Field: 'updated_at' }, { Field: 'completed_at' }
      ]];
      if (s === 'SHOW INDEX FROM fb_entity_transfers') return [[
        { Key_name: 'PRIMARY' }, { Key_name: 'uq_entity_op' }, { Key_name: 'idx_entity_target' },
        { Key_name: 'idx_entity_target_poll' }, { Key_name: 'idx_entity_portal_poll' },
        { Key_name: 'idx_entity_owner_status' }, { Key_name: 'idx_entity_pcd_status' },
        { Key_name: 'idx_entity_source_rollback' }, { Key_name: 'idx_entity_ownership' },
        { Key_name: 'idx_entity_claim_exp' }, { Key_name: 'idx_entity_exp' }
      ]];
      if (s.includes('information_schema.TABLE_CONSTRAINTS')) return [[{ CONSTRAINT_NAME: 'fk_transfer_ownership' }]];

      if (s === 'ALTER TABLE fb_portals ADD COLUMN width TINYINT UNSIGNED NOT NULL DEFAULT 4 AFTER axis') state.portalCols.push('width');
      if (s === 'ALTER TABLE fb_portals ADD COLUMN height TINYINT UNSIGNED NOT NULL DEFAULT 5 AFTER width') state.portalCols.push('height');
      if (s === 'ALTER TABLE fb_portal_arrivals ADD COLUMN width TINYINT UNSIGNED NOT NULL DEFAULT 4 AFTER axis') state.arrivalCols.push('width');
      if (s === 'ALTER TABLE fb_portal_arrivals ADD COLUMN height TINYINT UNSIGNED NOT NULL DEFAULT 5 AFTER width') state.arrivalCols.push('height');

      if (s.startsWith('SELECT COUNT(*) AS c FROM fb_sten_servers')) return [[{ c: 1 }]];
      return [[]];
    },
    async execute(sql) {
      const s = String(sql).trim();
      executedSql.push(s);
      const migMatch = /INSERT IGNORE INTO fb_migrations\(migration_key\) VALUES \('([^']+)'\)/.exec(s);
      if (migMatch) state.migrations.add(migMatch[1]);
      if (s.includes("WHERE migration_key='ppi-op-mgmt-default-on-v1'")) return [[{ 1: 1 }]];
      if (s.startsWith('SELECT document_key')) return [[{ document_key: 'mandatory-core', body: '' }]];
      return [[]];
    }
  };

  const deps = {
    pool: mockPool,
    config: { allowList: false },
    ensureAssignedFbUsername: async () => {},
    refreshOfflineServers: async () => {},
    runTempDataCleanup: async () => {},
    runDeletionSweeper: async () => {}
  };

  // Run 1: Existing deployment missing width/height on fb_portals and fb_portal_arrivals.
  await initDb(deps);
  const portalAltersRun1 = executedSql.filter(s =>
    s.startsWith('ALTER TABLE fb_portals') || s.startsWith('ALTER TABLE fb_portal_arrivals')
  );
  assert.equal(portalAltersRun1.length, 4);
  assert.equal(state.portalCols.includes('width'), true);
  assert.equal(state.portalCols.includes('height'), true);
  assert.equal(state.arrivalCols.includes('width'), true);
  assert.equal(state.arrivalCols.includes('height'), true);
  assert.equal(state.migrations.has('portal-dimensions-v1'), true);

  // Run 2: Already-migrated DB — must execute zero portal ALTER TABLE statements.
  executedSql = [];
  await initDb(deps);
  const portalAltersRun2 = executedSql.filter(s =>
    s.startsWith('ALTER TABLE fb_portals') || s.startsWith('ALTER TABLE fb_portal_arrivals')
  );
  assert.equal(portalAltersRun2.length, 0);
});

test('FB122526-1226 schema defines fb_pcd_ownership before fb_entity_transfers in PEN_SCHEMA with canonical ENUMs, scoped unique keys, and zero raw XUID/username columns', () => {
  const ownershipIdx = schema.findIndex(s => /CREATE TABLE IF NOT EXISTS\s+fb_pcd_ownership\b/i.test(s));
  const transfersIdx = schema.findIndex(s => /CREATE TABLE IF NOT EXISTS\s+fb_entity_transfers\b/i.test(s));
  assert.ok(ownershipIdx >= 0, 'fb_pcd_ownership must be in schema[]');
  assert.ok(transfersIdx >= 0, 'fb_entity_transfers must be in schema[]');
  assert.ok(ownershipIdx < transfersIdx, 'fb_pcd_ownership must appear before fb_entity_transfers so clean installs satisfy fk_transfer_ownership');

  const ownershipStmt = PEN_SCHEMA.find(s => /CREATE TABLE IF NOT EXISTS\s+fb_pcd_ownership\b/i.test(s));
  assert.ok(ownershipStmt, 'fb_pcd_ownership must be in PEN_SCHEMA');
  assert.match(ownershipStmt, /asset_kind\s+VARCHAR\(32\)\s+NOT NULL\s+DEFAULT\s+'entity'/i);
  assert.match(ownershipStmt, /status\s+ENUM\('active','in_transit','quarantined','deceased','released'\)\s+NOT NULL\s+DEFAULT\s+'active'/i);
  assert.match(ownershipStmt, /UNIQUE KEY\s+uq_ownership_entity_uid\s*\(entity_uid\)/i);
  assert.match(ownershipStmt, /KEY\s+idx_ownership_pcd_owner\s*\(pcd_id,\s*owner_player_id\)/i);
  assert.match(ownershipStmt, /CONSTRAINT\s+fk_ownership_pcd\s+FOREIGN KEY\s*\(pcd_id\)\s+REFERENCES\s+fb_pcds\(pcd_id\)/i);
  assert.match(ownershipStmt, /CONSTRAINT\s+fk_ownership_player\s+FOREIGN KEY\s*\(owner_player_id\)\s+REFERENCES\s+fb_ppi\(player_id\)\s+ON DELETE SET NULL/i);
  assert.doesNotMatch(ownershipStmt, /\b(?:xuid|raw_xuid|mc_username|minecraft_username|gamertag)\b/i, 'fb_pcd_ownership must never have raw XUID or username columns');

  const transfersStmt = PEN_SCHEMA.find(s => /CREATE TABLE IF NOT EXISTS\s+fb_entity_transfers\b/i.test(s));
  assert.ok(transfersStmt, 'fb_entity_transfers must be in PEN_SCHEMA');
  assert.match(transfersStmt, /owner_player_id\s+CHAR\(36\)\s+NULL/i);
  assert.match(transfersStmt, /pcd_id\s+CHAR\(36\)\s+NULL/i);
  assert.match(transfersStmt, /payload_sha256\s+CHAR\(64\)\s+NULL/i);
  assert.match(transfersStmt, /status\s+ENUM\('staging','pending','claimed','spawned','quarantined','rollback_claimed','rolled_back','cancelled','expired'\)\s+NOT NULL\s+DEFAULT\s+'staging'/i);
  assert.match(transfersStmt, /claim_token\s+CHAR\(36\)\s+NULL/i);
  assert.match(transfersStmt, /claim_expires_ms\s+BIGINT\s+NULL/i);
  assert.match(transfersStmt, /claimed_by_server_id\s+VARCHAR\(80\)\s+NULL/i);
  assert.match(transfersStmt, /retry_count\s+TINYINT UNSIGNED\s+NOT NULL\s+DEFAULT\s+0/i);
  assert.match(transfersStmt, /quarantine_reason\s+VARCHAR\(160\)\s+NULL/i);
  assert.match(transfersStmt, /UNIQUE KEY\s+uq_entity_op\s*\(source_server_id,\s*operation_id\)/i);
  assert.match(transfersStmt, /CONSTRAINT\s+fk_transfer_ownership\s+FOREIGN KEY\s*\(ownership_id\)\s+REFERENCES\s+fb_pcd_ownership\(ownership_id\)\s+ON DELETE SET NULL/i);
  assert.doesNotMatch(transfersStmt, /\b(?:xuid|raw_xuid|mc_username|minecraft_username|gamertag)\b/i, 'fb_entity_transfers must never have raw XUID or username columns');
});

test('detectTargetEnv routes FB122526-1226 DDL to PEN and hyphenated migration marker strictly to STEN', () => {
  assert.equal(detectTargetEnv('SELECT * FROM fb_pcd_ownership WHERE pcd_id=? AND owner_player_id=?'), 'pen');
  assert.equal(detectTargetEnv('SHOW COLUMNS FROM fb_entity_transfers'), 'pen');
  assert.equal(detectTargetEnv('SHOW INDEX FROM fb_entity_transfers'), 'pen');
  assert.equal(
    detectTargetEnv('ALTER TABLE fb_entity_transfers ADD CONSTRAINT fk_transfer_ownership FOREIGN KEY (ownership_id) REFERENCES fb_pcd_ownership(ownership_id) ON DELETE SET NULL'),
    'pen'
  );
  assert.equal(
    detectTargetEnv("INSERT IGNORE INTO fb_migrations(migration_key) VALUES ('v0917-pcd-ownership-and-entity-transfers-v1')"),
    'sten'
  );
});

test('initDb upgrades legacy 8-column fb_entity_transfers once and is idempotent on subsequent startups', async () => {
  const state = {
    etCols: [
      { Field: 'transfer_id', Null: 'NO', Type: 'char(36)' },
      { Field: 'owner_player_id', Null: 'NO', Type: 'char(36)' },
      { Field: 'source_server_id', Null: 'NO', Type: 'varchar(80)' },
      { Field: 'target_server_id', Null: 'NO', Type: 'varchar(80)' },
      { Field: 'entity_json', Null: 'NO', Type: 'longtext' },
      { Field: 'status', Null: 'NO', Type: "enum('pending','claimed','spawned','expired')" },
      { Field: 'expires_at_ms', Null: 'NO', Type: 'bigint(20)' },
      { Field: 'created_at', Null: 'NO', Type: 'timestamp(3)' }
    ],
    etIndexes: ['PRIMARY', 'idx_entity_target', 'idx_entity_exp'],
    hasFk: false,
    backfillCount: 0,
    migrations: new Set()
  };
  let executedSql = [];

  const mockPool = {
    async query(sql) {
      const s = String(sql).trim();
      executedSql.push(s);
      if (s === 'SHOW TABLES') return [[]];
      if (s === 'SHOW COLUMNS FROM fb_ppi') return [[
        { Field: 'player_id' }, { Field: 'display_name' }, { Field: 'fb_username' },
        { Field: 'auto_if_sync' }, { Field: 'cross_messaging' }, { Field: 'sync_messages' },
        { Field: 'allow_op_management' }, { Field: 'frozen' }
      ]];
      if (s === 'SHOW INDEX FROM fb_ppi') return [[{ Key_name: 'uq_fb_username' }]];
      if (s === 'SHOW COLUMNS FROM fb_presence') return [[{ Field: 'last_server_id' }, { Field: 'last_position_json' }]];
      if (s === 'SHOW COLUMNS FROM fb_pcds') return [[{ Field: 'player_id', Null: 'YES' }, { Field: 'allow_op_management' }, { Field: 'frozen' }]];
      if (s === 'SHOW COLUMNS FROM fb_pcd_chest') return [[{ Field: 'player_id', Null: 'YES' }, { Field: 'frozen' }, { Field: 'sync_origin' }]];
      if (s === 'SHOW COLUMNS FROM fb_pcd_members') return [[{ Field: 'join_mode', Type: "enum('dormant','merge')" }, { Field: 'prev_sharing_enabled' }]];
      if (s === 'SHOW COLUMNS FROM fb_sten_servers') return [[
        { Field: 'status', Type: "enum('registered','pending_approval','online','starting','stopping','offline','suspended')" },
        { Field: 'server_provider' }, { Field: 'mc_version' }, { Field: 'approval_token_hash' },
        { Field: 'auth_token_hash' }, { Field: 'transfer_host' }, { Field: 'transfer_port' }, { Field: 'is_home_server' }
      ]];
      if (s === 'SHOW COLUMNS FROM fb_export_tokens') return [[{ Field: 'token_enc' }]];
      if (s === 'SHOW COLUMNS FROM fb_super_ender_chest') return [[{ Field: 'lock_server_id' }, { Field: 'lock_token' }, { Field: 'lock_expires_ms' }]];
      if (s === 'SHOW COLUMNS FROM fb_api_admin') return [[
        { Field: 'api_key_hash', Type: 'varchar(255)' }, { Field: 'display_name' }, { Field: 'email' },
        { Field: 'role' }, { Field: 'prefs_json' }, { Field: 'last_login_at' }, { Field: 'last_login_ip' }
      ]];
      if (s === 'SHOW COLUMNS FROM fb_identities') return [[{ Field: 'provider' }, { Field: 'subject' }, { Field: 'player_id' }, { Field: 'xuid_owner_player_id' }]];
      if (s === 'SHOW INDEX FROM fb_identities') return [[{ Key_name: 'PRIMARY' }, { Key_name: 'idx_identity_player_provider' }, { Key_name: 'uq_identity_one_xuid_per_player' }]];
      if (s === 'SHOW COLUMNS FROM fb_onboarding') return [[{ Field: 'session_id' }, { Field: 'username_hash' }, { Field: 'xuid_hash' }]];
      if (s === 'SHOW INDEX FROM fb_onboarding') return [[{ Key_name: 'PRIMARY' }, { Key_name: 'idx_onboarding_xuid' }]];
      if (s === 'SHOW COLUMNS FROM fb_portals') return [[{ Field: 'axis' }, { Field: 'width' }, { Field: 'height' }]];
      if (s === 'SHOW COLUMNS FROM fb_portal_arrivals') return [[{ Field: 'axis' }, { Field: 'width' }, { Field: 'height' }, { Field: 'is_home_respawn' }, { Field: 'arrival_mode' }, { Field: 'target_player_name' }]];

      if (s === 'SHOW COLUMNS FROM fb_entity_transfers') return [state.etCols.map(c => ({ ...c }))];
      if (s === 'SHOW INDEX FROM fb_entity_transfers') return [state.etIndexes.map(Key_name => ({ Key_name }))];
      if (s.includes('information_schema.TABLE_CONSTRAINTS')) {
        return [state.hasFk ? [{ CONSTRAINT_NAME: 'fk_transfer_ownership' }] : []];
      }

      if (s === 'ALTER TABLE fb_entity_transfers MODIFY COLUMN owner_player_id CHAR(36) NULL') {
        state.etCols.find(c => c.Field === 'owner_player_id').Null = 'YES';
      } else if (s.startsWith('ALTER TABLE fb_entity_transfers MODIFY COLUMN status ENUM')) {
        state.etCols.find(c => c.Field === 'status').Type = "enum('staging','pending','claimed','spawned','quarantined','rollback_claimed','rolled_back','cancelled','expired')";
      } else if (s.startsWith("UPDATE fb_entity_transfers SET operation_id = CONCAT('legacy:', transfer_id)")) {
        state.backfillCount++;
      } else if (s.startsWith('ALTER TABLE fb_entity_transfers ADD COLUMN ')) {
        const colMatch = /^ALTER TABLE fb_entity_transfers ADD COLUMN\s+([a-z0-9_]+)/i.exec(s);
        if (colMatch && !state.etCols.some(c => c.Field === colMatch[1])) {
          state.etCols.push({ Field: colMatch[1], Null: 'YES', Type: 'varchar(120)' });
        }
      } else if (s.startsWith('ALTER TABLE fb_entity_transfers ADD UNIQUE KEY ')) {
        const idxMatch = /^ALTER TABLE fb_entity_transfers ADD UNIQUE KEY\s+([a-z0-9_]+)/i.exec(s);
        if (idxMatch && !state.etIndexes.includes(idxMatch[1])) state.etIndexes.push(idxMatch[1]);
      } else if (s.startsWith('ALTER TABLE fb_entity_transfers ADD KEY ')) {
        const idxMatch = /^ALTER TABLE fb_entity_transfers ADD KEY\s+([a-z0-9_]+)/i.exec(s);
        if (idxMatch && !state.etIndexes.includes(idxMatch[1])) state.etIndexes.push(idxMatch[1]);
      } else if (s.startsWith('ALTER TABLE fb_entity_transfers ADD CONSTRAINT fk_transfer_ownership')) {
        state.hasFk = true;
      }

      if (s.startsWith('SELECT COUNT(*) AS c FROM fb_sten_servers')) return [[{ c: 1 }]];
      return [[]];
    },
    async execute(sql) {
      const s = String(sql).trim();
      executedSql.push(s);
      const migMatch = /INSERT IGNORE INTO fb_migrations\(migration_key\) VALUES \('([^']+)'\)/.exec(s);
      if (migMatch) state.migrations.add(migMatch[1]);
      if (s.includes("WHERE migration_key='ppi-op-mgmt-default-on-v1'")) return [[{ 1: 1 }]];
      if (s.startsWith('SELECT document_key')) return [[{ document_key: 'mandatory-core', body: '' }]];
      return [[]];
    }
  };

  const deps = {
    pool: mockPool,
    config: { allowList: false },
    ensureAssignedFbUsername: async () => {},
    refreshOfflineServers: async () => {},
    runTempDataCleanup: async () => {},
    runDeletionSweeper: async () => {}
  };

  // Run 1: Legacy 8-column fb_entity_transfers upgraded in-place.
  await initDb(deps);
  const etAltersRun1 = executedSql.filter(s => s.startsWith('ALTER TABLE fb_entity_transfers'));
  // 2 MODIFY (owner_player_id, status) + 2 operation_id (ADD + MODIFY) + 17 ADD COLUMN + 8 ADD KEY/UNIQUE + 1 ADD CONSTRAINT = 30
  assert.equal(etAltersRun1.length, 30);
  assert.equal(state.backfillCount, 1);
  assert.equal(state.etCols.length, 26);
  assert.equal(state.etCols.find(c => c.Field === 'owner_player_id').Null, 'YES');
  assert.equal(state.etIndexes.includes('uq_entity_op'), true);
  assert.equal(state.etIndexes.includes('idx_entity_target_poll'), true);
  assert.equal(state.etIndexes.includes('idx_entity_portal_poll'), true);
  assert.equal(state.etIndexes.includes('idx_entity_owner_status'), true);
  assert.equal(state.etIndexes.includes('idx_entity_pcd_status'), true);
  assert.equal(state.etIndexes.includes('idx_entity_source_rollback'), true);
  assert.equal(state.etIndexes.includes('idx_entity_ownership'), true);
  assert.equal(state.etIndexes.includes('idx_entity_claim_exp'), true);
  assert.equal(state.hasFk, true);
  assert.equal(state.migrations.has('v0917-pcd-ownership-and-entity-transfers-v1'), true);

  // Run 2: Already-migrated DB — zero fb_entity_transfers ALTERs and zero backfill UPDATEs.
  executedSql = [];
  await initDb(deps);
  const etAltersRun2 = executedSql.filter(s => s.startsWith('ALTER TABLE fb_entity_transfers'));
  const etBackfillRun2 = executedSql.filter(s => s.startsWith('UPDATE fb_entity_transfers'));
  assert.equal(etAltersRun2.length, 0);
  assert.equal(etBackfillRun2.length, 0);
});

test('FB122426-1131 (DB-01/02/03): fb_pcd_custom_entries DDL sits after fb_pcd_chest in PEN_SCHEMA with inherited collation, exact indexes/FKs, and zero raw PII columns', () => {
  const chestIdx = schema.findIndex(s => /CREATE TABLE IF NOT EXISTS\s+fb_pcd_chest\b/i.test(s));
  const customIdx = schema.findIndex(s => /CREATE TABLE IF NOT EXISTS\s+fb_pcd_custom_entries\b/i.test(s));
  assert.ok(chestIdx >= 0, 'fb_pcd_chest must be in schema[]');
  assert.equal(customIdx, chestIdx + 1, 'fb_pcd_custom_entries must sit right after fb_pcd_chest in schema[]');

  const customStmt = PEN_SCHEMA.find(s => /CREATE TABLE IF NOT EXISTS\s+fb_pcd_custom_entries\b/i.test(s));
  assert.ok(customStmt, 'fb_pcd_custom_entries must be in PEN_SCHEMA');
  assert.equal(STEN_SCHEMA.some(s => /CREATE TABLE IF NOT EXISTS\s+fb_pcd_custom_entries\b/i.test(s)), false, 'fb_pcd_custom_entries must not be in STEN_SCHEMA');
  assert.equal(PEN_TABLES.has('fb_pcd_custom_entries'), true);
  assert.equal(STEN_TABLES.has('fb_pcd_custom_entries'), false);

  // Required columns & types
  assert.match(customStmt, /entry_id\s+CHAR\(36\)\s+PRIMARY KEY/i);
  assert.match(customStmt, /pcd_id\s+CHAR\(36\)\s+NOT NULL/i);
  assert.match(customStmt, /player_id\s+CHAR\(36\)\s+NULL/i);
  assert.match(customStmt, /namespace\s+VARCHAR\(64\)\s+NOT NULL/i);
  assert.match(customStmt, /entry_key\s+VARCHAR\(64\)\s+NOT NULL/i);
  assert.match(customStmt, /schema_version\s+INT UNSIGNED\s+NOT NULL\s+DEFAULT\s+1/i);
  assert.match(customStmt, /delivery_mode\s+ENUM\('persistent','consume_once'\)\s+NOT NULL\s+DEFAULT\s+'persistent'/i);
  assert.match(customStmt, /payload_json\s+JSON\s+NOT NULL/i);
  assert.match(customStmt, /payload_bytes\s+INT UNSIGNED\s+NOT NULL/i);
  assert.match(customStmt, /payload_sha256\s+CHAR\(64\)\s+NOT NULL/i);
  assert.match(customStmt, /source_server\s+VARCHAR\(80\)\s+NOT NULL\s+DEFAULT\s+'unknown'/i);
  assert.match(customStmt, /sync_origin\s+ENUM\('manual','fsync','script'\)\s+NOT NULL\s+DEFAULT\s+'script'/i);
  assert.match(customStmt, /claim_token\s+CHAR\(36\)\s+NULL/i);
  assert.match(customStmt, /claim_owner\s+VARCHAR\(100\)\s+NULL/i);
  assert.match(customStmt, /claim_expires_ms\s+BIGINT\s+NULL/i);
  assert.match(customStmt, /frozen\s+TINYINT\(1\)\s+NOT NULL\s+DEFAULT\s+0/i);
  assert.match(customStmt, /revision\s+BIGINT UNSIGNED\s+NOT NULL\s+DEFAULT\s+1/i);

  // Collation inheritance: omit table-level COLLATE so FK columns match Communal & Individual DB collations
  assert.doesNotMatch(customStmt, /\bCOLLATE\b/i, 'fb_pcd_custom_entries must omit table-level COLLATE to avoid errno 150 across DB modes');

  // Required indexes & PEN-only foreign keys
  assert.match(customStmt, /UNIQUE KEY\s+uq_custom_pcd_ns_key\s*\(pcd_id,\s*namespace,\s*entry_key\)/i);
  assert.match(customStmt, /KEY\s+idx_custom_player\s*\(player_id\)/i);
  assert.match(customStmt, /KEY\s+idx_custom_pcd_ns\s*\(pcd_id,\s*namespace\)/i);
  assert.match(customStmt, /KEY\s+idx_custom_claim\s*\(pcd_id,\s*claim_expires_ms\)/i);
  assert.match(customStmt, /CONSTRAINT\s+fk_custom_pcd\s+FOREIGN KEY\s*\(pcd_id\)\s+REFERENCES\s+fb_pcds\(pcd_id\)/i);
  assert.match(customStmt, /CONSTRAINT\s+fk_custom_player\s+FOREIGN KEY\s*\(player_id\)\s+REFERENCES\s+fb_ppi\(player_id\)/i);

  const fkRefs = [...customStmt.matchAll(/REFERENCES\s+([a-z_]+)/gi)].map(m => m[1].toLowerCase());
  assert.deepEqual(fkRefs, ['fb_pcds', 'fb_ppi']);
  for (const ref of fkRefs) {
    assert.equal(PEN_TABLES.has(ref), true, `FK target ${ref} must belong to PEN_TABLES`);
  }

  // Zero raw PII columns
  assert.doesNotMatch(customStmt, /\b(?:xuid|username|gamertag|display_name)\b/i, 'fb_pcd_custom_entries must never have raw identity/PII columns');
});

test('FB122426-1131 (DB-04): detectTargetEnv routes fb_pcd_custom_entries DDL/DML to PEN and migration marker strictly to STEN', () => {
  const customCreate = PEN_SCHEMA.find(s => /CREATE TABLE IF NOT EXISTS\s+fb_pcd_custom_entries\b/i.test(s));
  assert.equal(detectTargetEnv(customCreate), 'pen');
  assert.equal(detectTargetEnv('SELECT * FROM fb_pcd_custom_entries WHERE pcd_id=?'), 'pen');
  assert.equal(detectTargetEnv('INSERT INTO fb_pcd_custom_entries(entry_id, pcd_id) VALUES (?, ?)'), 'pen');
  assert.equal(detectTargetEnv('UPDATE fb_pcd_custom_entries SET revision=revision+1 WHERE entry_id=?'), 'pen');
  assert.equal(detectTargetEnv('DELETE FROM fb_pcd_custom_entries WHERE pcd_id=?'), 'pen');
  assert.equal(detectTargetEnv('SHOW COLUMNS FROM fb_pcd_custom_entries'), 'pen');
  assert.equal(detectTargetEnv('SHOW INDEX FROM fb_pcd_custom_entries'), 'pen');
  assert.equal(detectTargetEnv("INSERT IGNORE INTO fb_migrations(migration_key) VALUES ('custom-pcd-entries-v1')"), 'sten');
});

test('FB122426-1131 (DB-06): initDb creates fb_pcd_custom_entries on PEN and records custom-pcd-entries-v1 on STEN idempotently', async () => {
  const state = {
    tables: new Set(),
    migrations: new Set()
  };
  let routedQueries = [];

  const mockPool = {
    isIndividual: true,
    penPool: {
      async query(sql) {
        const s = String(sql).trim();
        routedQueries.push({ target: 'pen', sql: s });
        if (s === 'SHOW TABLES') return [[]];
        if (s.startsWith('SELECT COUNT(*) AS c FROM fb_sten_servers')) return [[{ c: 1 }]];
        return [[]];
      },
      async execute(sql) {
        const s = String(sql).trim();
        routedQueries.push({ target: 'pen', sql: s });
        if (s.startsWith('SELECT document_key')) return [[{ document_key: 'mandatory-core', body: '' }]];
        return [[]];
      }
    },
    stenPool: {
      async query(sql) {
        const s = String(sql).trim();
        routedQueries.push({ target: 'sten', sql: s });
        if (s === 'SHOW TABLES') return [[]];
        return [[]];
      },
      async execute(sql) {
        const s = String(sql).trim();
        routedQueries.push({ target: 'sten', sql: s });
        const migMatch = /INSERT IGNORE INTO fb_migrations\(migration_key\) VALUES \('([^']+)'\)/.exec(s);
        if (migMatch) state.migrations.add(migMatch[1]);
        return [[]];
      }
    },
    async query(sql) {
      const s = String(sql).trim();
      const target = detectTargetEnv(s);
      routedQueries.push({ target, sql: s });
      if (/^CREATE TABLE IF NOT EXISTS\s+fb_pcd_custom_entries\b/i.test(s)) {
        state.tables.add('fb_pcd_custom_entries');
      }
      if (s === 'SHOW COLUMNS FROM fb_ppi') return [[
        { Field: 'player_id' }, { Field: 'display_name' }, { Field: 'fb_username' },
        { Field: 'auto_if_sync' }, { Field: 'cross_messaging' }, { Field: 'sync_messages' },
        { Field: 'allow_op_management' }, { Field: 'frozen' }
      ]];
      if (s === 'SHOW INDEX FROM fb_ppi') return [[{ Key_name: 'uq_fb_username' }]];
      if (s === 'SHOW COLUMNS FROM fb_presence') return [[{ Field: 'last_server_id' }, { Field: 'last_position_json' }]];
      if (s === 'SHOW COLUMNS FROM fb_pcds') return [[{ Field: 'player_id', Null: 'YES' }, { Field: 'allow_op_management' }, { Field: 'frozen' }]];
      if (s === 'SHOW COLUMNS FROM fb_pcd_chest') return [[{ Field: 'player_id', Null: 'YES' }, { Field: 'frozen' }, { Field: 'sync_origin' }]];
      if (s === 'SHOW COLUMNS FROM fb_pcd_members') return [[{ Field: 'join_mode', Type: "enum('dormant','merge')" }, { Field: 'prev_sharing_enabled' }]];
      if (s === 'SHOW COLUMNS FROM fb_sten_servers') return [[
        { Field: 'status', Type: "enum('registered','pending_approval','online','starting','stopping','offline','suspended')" },
        { Field: 'server_provider' }, { Field: 'mc_version' }, { Field: 'approval_token_hash' },
        { Field: 'auth_token_hash' }, { Field: 'transfer_host' }, { Field: 'transfer_port' }, { Field: 'is_home_server' }
      ]];
      if (s === 'SHOW COLUMNS FROM fb_export_tokens') return [[{ Field: 'token_enc' }]];
      if (s === 'SHOW COLUMNS FROM fb_portals') return [[{ Field: 'axis' }, { Field: 'width' }, { Field: 'height' }]];
      if (s === 'SHOW COLUMNS FROM fb_portal_arrivals') return [[{ Field: 'axis' }, { Field: 'width' }, { Field: 'height' }, { Field: 'is_home_respawn' }, { Field: 'arrival_mode' }, { Field: 'target_player_name' }]];
      if (s === 'SHOW COLUMNS FROM fb_super_ender_chest') return [[{ Field: 'lock_server_id' }, { Field: 'lock_token' }, { Field: 'lock_expires_ms' }]];
      if (s === 'SHOW COLUMNS FROM fb_api_admin') return [[
        { Field: 'api_key_hash', Type: 'varchar(255)' }, { Field: 'display_name' }, { Field: 'email' },
        { Field: 'role' }, { Field: 'prefs_json' }, { Field: 'last_login_at' }, { Field: 'last_login_ip' }
      ]];
      if (s === 'SHOW COLUMNS FROM fb_identities') return [[{ Field: 'provider' }, { Field: 'subject' }, { Field: 'player_id' }, { Field: 'xuid_owner_player_id' }]];
      if (s === 'SHOW INDEX FROM fb_identities') return [[{ Key_name: 'PRIMARY' }, { Key_name: 'idx_identity_player_provider' }, { Key_name: 'uq_identity_one_xuid_per_player' }]];
      if (s === 'SHOW COLUMNS FROM fb_onboarding') return [[{ Field: 'session_id' }, { Field: 'username_hash' }, { Field: 'xuid_hash' }]];
      if (s === 'SHOW INDEX FROM fb_onboarding') return [[{ Key_name: 'PRIMARY' }, { Key_name: 'idx_onboarding_xuid' }]];
      if (s === 'SHOW COLUMNS FROM fb_entity_transfers') return [[
        { Field: 'transfer_id' }, { Field: 'operation_id' }, { Field: 'ownership_id' }, { Field: 'entity_uid' },
        { Field: 'owner_player_id', Null: 'YES' }, { Field: 'pcd_id' }, { Field: 'source_server_id' },
        { Field: 'target_server_id' }, { Field: 'source_portal_id' }, { Field: 'target_portal_id' },
        { Field: 'transfer_mode' }, { Field: 'schema_version' }, { Field: 'entity_type_id' },
        { Field: 'entity_json' }, { Field: 'payload_bytes' }, { Field: 'payload_sha256' },
        { Field: 'status', Type: "enum('staging','pending','claimed','spawned','quarantined','rollback_claimed','rolled_back','cancelled','expired')" },
        { Field: 'claim_token' }, { Field: 'claim_expires_ms' }, { Field: 'claimed_by_server_id' },
        { Field: 'retry_count' }, { Field: 'quarantine_reason' }, { Field: 'expires_at_ms' },
        { Field: 'created_at' }, { Field: 'updated_at' }, { Field: 'completed_at' }
      ]];
      if (s === 'SHOW INDEX FROM fb_entity_transfers') return [[
        { Key_name: 'PRIMARY' }, { Key_name: 'uq_entity_op' }, { Key_name: 'idx_entity_target' },
        { Key_name: 'idx_entity_target_poll' }, { Key_name: 'idx_entity_portal_poll' },
        { Key_name: 'idx_entity_owner_status' }, { Key_name: 'idx_entity_pcd_status' },
        { Key_name: 'idx_entity_source_rollback' }, { Key_name: 'idx_entity_ownership' },
        { Key_name: 'idx_entity_claim_exp' }, { Key_name: 'idx_entity_exp' }
      ]];
      if (s.includes('information_schema.TABLE_CONSTRAINTS')) return [[{ CONSTRAINT_NAME: 'fk_transfer_ownership' }]];
      if (s.startsWith('SELECT COUNT(*) AS c FROM fb_sten_servers')) return [[{ c: 1 }]];
      return [[]];
    },
    async execute(sql) {
      const s = String(sql).trim();
      const target = detectTargetEnv(s);
      routedQueries.push({ target, sql: s });
      const migMatch = /INSERT IGNORE INTO fb_migrations\(migration_key\) VALUES \('([^']+)'\)/.exec(s);
      if (migMatch) state.migrations.add(migMatch[1]);
      if (s.includes("WHERE migration_key='ppi-op-mgmt-default-on-v1'")) return [[{ 1: 1 }]];
      if (s.startsWith('SELECT document_key')) return [[{ document_key: 'mandatory-core', body: '' }]];
      return [[]];
    }
  };

  const deps = {
    pool: mockPool,
    config: { allowList: false },
    ensureAssignedFbUsername: async () => {},
    refreshOfflineServers: async () => {},
    runTempDataCleanup: async () => {},
    runDeletionSweeper: async () => {}
  };

  // Run 1: Creates fb_pcd_custom_entries on PEN and records custom-pcd-entries-v1 on STEN.
  await initDb(deps);
  assert.equal(state.tables.has('fb_pcd_custom_entries'), true);
  assert.equal(state.migrations.has('custom-pcd-entries-v1'), true);
  assert.equal(
    routedQueries.some(q => q.target === 'pen' && /^CREATE TABLE IF NOT EXISTS\s+fb_pcd_custom_entries\b/i.test(q.sql)),
    true,
    'CREATE TABLE fb_pcd_custom_entries must route to PEN'
  );
  assert.equal(
    routedQueries.some(q => q.target === 'sten' && q.sql.includes("'custom-pcd-entries-v1'")),
    true,
    'custom-pcd-entries-v1 migration marker must route to STEN'
  );

  // Run 2: Already-migrated DB — zero ALTER TABLE statements on fb_pcd_custom_entries.
  routedQueries = [];
  await initDb(deps);
  const customAlters = routedQueries.filter(q => /^ALTER TABLE\s+fb_pcd_custom_entries\b/i.test(q.sql));
  assert.equal(customAlters.length, 0);
  assert.equal(state.migrations.has('custom-pcd-entries-v1'), true);
});
