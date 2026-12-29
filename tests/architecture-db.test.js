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
  assert.equal(PEN_SCHEMA.length, 19);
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
      if (s.startsWith('SELECT document_key FROM fb_consent_docs')) return [[{ document_key: 'mandatory-core' }]];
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

test('seedMandatoryConsent seeds 2026-12-28-beta-2 with mc-api.io XUID-HMAC disclosure idempotently', async () => {
  const docs = new Map([
    ['mandatory-core:2026-12-20-beta-1', {
      document_key: 'mandatory-core',
      version: '2026-12-20-beta-1',
      title: 'FutureBridge Privacy Policy & Terms of Service (Beta)',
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
      if (s.startsWith('SELECT document_key FROM fb_consent_docs')) {
        const key = `${params[0]}:${params[1]}`;
        return [docs.has(key) ? [{ document_key: params[0] }] : []];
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

  // Run 1: Deactivates prior mandatory-core version and inserts 2026-12-28-beta-2 as active.
  await seedMandatoryConsent({ penPool });
  assert.equal(docs.get('mandatory-core:2026-12-20-beta-1').is_active, 0);
  const current = docs.get('mandatory-core:2026-12-28-beta-2');
  assert.ok(current, '2026-12-28-beta-2 must be inserted');
  assert.equal(current.is_mandatory, 1);
  assert.equal(current.is_active, 1);
  assert.match(current.body, /mc-api\.io/i);
  assert.match(current.body, /minecraft-xuid-hmac/);
  assert.match(current.body, /fb_ppi/);
  assert.match(current.body, /NEVER stored/i);
  assert.equal(calls.length, 3);

  // Run 2: Idempotent — only checks existence and performs no UPDATE or INSERT.
  calls = [];
  await seedMandatoryConsent({ penPool });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].sql.startsWith('SELECT document_key FROM fb_consent_docs'), true);
  const activeDocs = [...docs.values()].filter(d => d.document_key === 'mandatory-core' && d.is_active === 1);
  assert.equal(activeDocs.length, 1);
  assert.equal(activeDocs[0].version, '2026-12-28-beta-2');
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
      if (s.startsWith('SELECT document_key FROM fb_consent_docs')) return [[{ document_key: 'mandatory-core' }]];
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
