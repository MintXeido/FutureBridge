'use strict';

const { generatePcdName } = require('./identity');
const { PEN_TABLES, STEN_TABLES } = require('./db');

const TABLE_RENAMES = [
  ['player_profiles', 'fb_ppi'],
  ['player_identities', 'fb_identities'],
  ['player_consents', 'fb_consents'],
  ['consent_documents', 'fb_consent_docs'],
  ['onboarding_sessions', 'fb_onboarding'],
  ['sten_servers', 'fb_sten_servers'],
  ['player_pcds', 'fb_pcds'],
  ['pcd_chest_entries', 'fb_pcd_chest'],
  ['pcd_memberships', 'fb_pcd_members'],
  ['pcd_operations', 'fb_pcd_ops'],
  ['pcd_command_cooldowns', 'fb_pcd_cooldowns'],
  ['player_presence', 'fb_presence'],
  ['player_deletion_requests', 'fb_deletion_requests'],
  ['data_export_tokens', 'fb_export_tokens'],
  ['auth_rate_limits', 'fb_rate_limits'],
  ['player_state_snapshots', 'fb_state_snapshots'],
  ['player_server_state', 'fb_server_state'],
  ['security_audit_log', 'fb_audit_log']
];

const schema = [
`CREATE TABLE IF NOT EXISTS fb_ppi (
  player_id CHAR(36) PRIMARY KEY, display_name VARCHAR(80) NULL,
  fb_username VARCHAR(32) NULL,
  auto_if_sync TINYINT(1) NOT NULL DEFAULT 1,
  status ENUM('active','restricted','deleted') NOT NULL DEFAULT 'active',
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_fb_username(fb_username)
) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS fb_identities (
  provider VARCHAR(40) NOT NULL, subject VARCHAR(191) NOT NULL, player_id CHAR(36) NOT NULL,
  xuid_owner_player_id CHAR(36) GENERATED ALWAYS AS (IF(provider = 'minecraft-xuid-hmac', TRIM(player_id), NULL)) STORED,
  display_name VARCHAR(80) NULL, server_id VARCHAR(80) NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY(provider, subject),
  KEY idx_identity_player(player_id),
  KEY idx_identity_player_provider(player_id, provider),
  UNIQUE KEY uq_identity_one_xuid_per_player(xuid_owner_player_id),
  CONSTRAINT fk_identity_player FOREIGN KEY(player_id) REFERENCES fb_ppi(player_id)
) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS fb_sten_servers (
  server_id VARCHAR(80) PRIMARY KEY, display_name VARCHAR(120) NOT NULL,
  status ENUM('registered','pending_approval','online','starting','stopping','offline','suspended') NOT NULL DEFAULT 'registered',
  endpoint VARCHAR(255) NULL, transfer_host VARCHAR(255) NULL, transfer_port INT NULL,
  server_provider VARCHAR(80) NULL, mc_version VARCHAR(40) NULL, approval_token_hash CHAR(64) NULL,
  metadata JSON NULL, auth_token_hash CHAR(64) NULL, last_seen_at TIMESTAMP(3) NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS fb_pcds (
  pcd_id CHAR(36) PRIMARY KEY, player_id CHAR(36) NOT NULL,
  pcd_name VARCHAR(40) NULL, pcd_name_key VARCHAR(40) NULL,
  pin_hash VARCHAR(128) NULL, recovery_code_hash VARCHAR(128) NULL,
  is_configured TINYINT(1) NOT NULL DEFAULT 0,
  sharing_enabled TINYINT(1) NOT NULL DEFAULT 0,
  status ENUM('active','dormant','unowned_pending_delete','deleted') NOT NULL DEFAULT 'active',
  unowned_delete_at_ms BIGINT NULL,
  revision INT NOT NULL DEFAULT 0,
  locked_by_server VARCHAR(80) NULL, lock_expires_ms BIGINT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_pcd_owner(player_id),
  KEY idx_pcd_name_key(pcd_name_key),
  CONSTRAINT fk_pcd_owner FOREIGN KEY(player_id) REFERENCES fb_ppi(player_id)
) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS fb_pcd_members (
  pcd_id CHAR(36) NOT NULL, player_id CHAR(36) NOT NULL,
  role ENUM('member') NOT NULL DEFAULT 'member',
  status ENUM('active','blocked') NOT NULL DEFAULT 'active',
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY(pcd_id, player_id),
  KEY idx_member_player(player_id, status),
  CONSTRAINT fk_member_pcd FOREIGN KEY(pcd_id) REFERENCES fb_pcds(pcd_id),
  CONSTRAINT fk_member_player FOREIGN KEY(player_id) REFERENCES fb_ppi(player_id)
) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS fb_presence (
  player_id CHAR(36) PRIMARY KEY, current_server_id VARCHAR(80) NULL,
  last_server_id VARCHAR(80) NULL,
  last_position_json JSON NULL,
  state ENUM('active','inactive') NOT NULL DEFAULT 'inactive',
  last_joined_at TIMESTAMP(3) NULL,
  last_seen_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_left_at TIMESTAMP(3) NULL,
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_presence_server_state(current_server_id, state),
  CONSTRAINT fk_presence_player FOREIGN KEY(player_id) REFERENCES fb_ppi(player_id)
) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS fb_pcd_chest (
  entry_id CHAR(36) PRIMARY KEY, pcd_id CHAR(36) NULL, player_id CHAR(36) NOT NULL,
  item_kind ENUM('inventory','equipment') NOT NULL, item_record JSON NOT NULL,
  source_server VARCHAR(80) NOT NULL DEFAULT 'unknown', claim_token CHAR(36) NULL,
  claim_owner VARCHAR(100) NULL, claim_expires_ms BIGINT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_chest_player(player_id), KEY idx_chest_pcd(pcd_id), KEY idx_chest_claim(player_id, claim_expires_ms),
  CONSTRAINT fk_chest_player FOREIGN KEY(player_id) REFERENCES fb_ppi(player_id),
  CONSTRAINT fk_chest_pcd FOREIGN KEY(pcd_id) REFERENCES fb_pcds(pcd_id)
) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS fb_pcd_custom_entries (
  entry_id CHAR(36) PRIMARY KEY,
  pcd_id CHAR(36) NOT NULL,
  player_id CHAR(36) NULL,
  namespace VARCHAR(64) NOT NULL,
  entry_key VARCHAR(64) NOT NULL,
  schema_version INT UNSIGNED NOT NULL DEFAULT 1,
  delivery_mode ENUM('persistent','consume_once') NOT NULL DEFAULT 'persistent',
  payload_json JSON NOT NULL,
  payload_bytes INT UNSIGNED NOT NULL,
  payload_sha256 CHAR(64) NOT NULL,
  source_server VARCHAR(80) NOT NULL DEFAULT 'unknown',
  sync_origin ENUM('manual','fsync','script') NOT NULL DEFAULT 'script',
  claim_token CHAR(36) NULL,
  claim_owner VARCHAR(100) NULL,
  claim_expires_ms BIGINT NULL,
  frozen TINYINT(1) NOT NULL DEFAULT 0,
  revision BIGINT UNSIGNED NOT NULL DEFAULT 1,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_custom_pcd_ns_key (pcd_id, namespace, entry_key),
  KEY idx_custom_player (player_id),
  KEY idx_custom_pcd_ns (pcd_id, namespace),
  KEY idx_custom_claim (pcd_id, claim_expires_ms),
  CONSTRAINT fk_custom_pcd FOREIGN KEY (pcd_id) REFERENCES fb_pcds(pcd_id),
  CONSTRAINT fk_custom_player FOREIGN KEY (player_id) REFERENCES fb_ppi(player_id)
) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS fb_pcd_ops (
  player_id CHAR(36) NOT NULL, operation_id VARCHAR(120) NOT NULL, result JSON NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), PRIMARY KEY(player_id, operation_id),
  CONSTRAINT fk_operation_player FOREIGN KEY(player_id) REFERENCES fb_ppi(player_id)
) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS fb_consent_docs (
  document_key VARCHAR(80) NOT NULL, version VARCHAR(40) NOT NULL,
  title VARCHAR(160) NOT NULL, body MEDIUMTEXT NOT NULL,
  is_mandatory TINYINT(1) NOT NULL DEFAULT 0, is_active TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY(document_key, version), KEY idx_consent_active(is_active,is_mandatory)
) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS fb_consents (
  provider VARCHAR(40) NOT NULL, subject VARCHAR(191) NOT NULL,
  document_key VARCHAR(80) NOT NULL, version VARCHAR(40) NOT NULL,
  accepted_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  acceptance_source VARCHAR(40) NOT NULL DEFAULT 'minecraft-addon',
  server_id VARCHAR(80) NULL, display_name VARCHAR(80) NULL,
  PRIMARY KEY(provider,subject,document_key,version),
  KEY idx_consent_subject(provider,subject), KEY idx_consent_document(document_key,version)
) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS fb_onboarding (
  session_id CHAR(36) PRIMARY KEY, username_hash CHAR(64) NOT NULL, xuid_hash CHAR(64) NULL, display_name VARCHAR(80) NULL, player_id CHAR(36) NULL,
  server_id VARCHAR(80) NOT NULL, observed_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  expires_at_ms BIGINT NOT NULL,
  KEY idx_onboarding_name(username_hash,server_id,expires_at_ms),
  KEY idx_onboarding_xuid(xuid_hash,server_id,expires_at_ms),
  KEY idx_onboarding_player(player_id)
) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS fb_pcd_cooldowns (
  player_id CHAR(36) PRIMARY KEY, last_started_ms BIGINT NOT NULL DEFAULT 0,
  active_until_ms BIGINT NOT NULL DEFAULT 0, last_command ENUM('store','restore') NULL,
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_cooldown_player FOREIGN KEY(player_id) REFERENCES fb_ppi(player_id)
) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS fb_deletion_requests (
  player_id CHAR(36) PRIMARY KEY,
  status ENUM('pending','cancelled','completed') NOT NULL DEFAULT 'pending',
  requested_at_ms BIGINT NOT NULL,
  scheduled_for_ms BIGINT NOT NULL,
  cancelled_at_ms BIGINT NULL,
  completed_at_ms BIGINT NULL,
  KEY idx_deletion_pending(status, scheduled_for_ms)
) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS fb_export_tokens (
  token_hash CHAR(64) PRIMARY KEY,
  player_id CHAR(36) NOT NULL,
  created_at_ms BIGINT NOT NULL,
  expires_at_ms BIGINT NOT NULL,
  accessed_count INT NOT NULL DEFAULT 0,
  KEY idx_export_expires(expires_at_ms),
  CONSTRAINT fk_export_player FOREIGN KEY(player_id) REFERENCES fb_ppi(player_id)
) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS fb_rate_limits (
  scope_key VARCHAR(160) PRIMARY KEY,
  failed_count INT NOT NULL DEFAULT 0,
  locked_until_ms BIGINT NOT NULL DEFAULT 0,
  window_started_ms BIGINT NOT NULL DEFAULT 0
) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS fb_state_snapshots (
  snapshot_id CHAR(36) PRIMARY KEY,
  player_id CHAR(36) NOT NULL,
  pcd_id CHAR(36) NOT NULL,
  source_server VARCHAR(80) NOT NULL,
  schema_version INT NOT NULL DEFAULT 3,
  operation_id VARCHAR(120) NOT NULL,
  state_json JSON NOT NULL,
  is_latest TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_state_op(player_id, operation_id),
  KEY idx_state_player_latest(player_id, is_latest),
  CONSTRAINT fk_state_player FOREIGN KEY(player_id) REFERENCES fb_ppi(player_id)
) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS fb_server_state (
  player_id CHAR(36) NOT NULL,
  server_id VARCHAR(80) NOT NULL,
  state_json JSON NOT NULL,
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY(player_id, server_id),
  CONSTRAINT fk_server_state_player FOREIGN KEY(player_id) REFERENCES fb_ppi(player_id)
) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS fb_audit_log (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  event_type VARCHAR(60) NOT NULL,
  player_id CHAR(36) NULL,
  pcd_id CHAR(36) NULL,
  server_id VARCHAR(80) NULL,
  outcome VARCHAR(32) NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_audit_player(player_id, created_at)
) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS fb_portals (
  portal_id CHAR(36) PRIMARY KEY,
  pattern_key VARCHAR(120) NOT NULL,
  server_id VARCHAR(80) NOT NULL,
  dimension_id VARCHAR(80) NOT NULL,
  origin_x INT NOT NULL,
  origin_y INT NOT NULL,
  origin_z INT NOT NULL,
  axis ENUM('x','z') NOT NULL,
  width TINYINT UNSIGNED NOT NULL DEFAULT 4,
  height TINYINT UNSIGNED NOT NULL DEFAULT 5,
  color_key VARCHAR(24) NOT NULL DEFAULT 'cyan',
  active TINYINT(1) NOT NULL DEFAULT 0,
  target_server_id VARCHAR(80) NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_portal_loc(server_id, dimension_id, origin_x, origin_y, origin_z),
  KEY idx_portal_pattern(pattern_key)
) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS fb_migrations (
  migration_key VARCHAR(120) PRIMARY KEY, completed_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS fb_api_sessions (
  token_hash CHAR(64) PRIMARY KEY, username VARCHAR(80) NOT NULL, expires_at_ms BIGINT NOT NULL,
  KEY idx_api_sess_exp(expires_at_ms)
) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS fb_freeze_state (
  scope ENUM('PDS','PCD','PPI','SPI') PRIMARY KEY, frozen TINYINT(1) NOT NULL DEFAULT 0,
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS fb_settings (
  setting_key VARCHAR(80) PRIMARY KEY, value_json JSON NOT NULL,
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS fb_pcd_mgmt_requests (
  request_id CHAR(36) PRIMARY KEY, pcd_id CHAR(36) NOT NULL, owner_player_id CHAR(36) NOT NULL,
  requested_by VARCHAR(80) NOT NULL, status ENUM('pending','approved','declined') NOT NULL DEFAULT 'pending',
  created_at_ms BIGINT NOT NULL, resolved_at_ms BIGINT NULL,
  KEY idx_mgmt_req_owner(owner_player_id, status),
  CONSTRAINT fk_mgmt_req_pcd FOREIGN KEY(pcd_id) REFERENCES fb_pcds(pcd_id) ON DELETE CASCADE
) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS fb_cross_chat (
  msg_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  source_server_id VARCHAR(80) NOT NULL,
  target_server_id VARCHAR(80) NOT NULL,
  sender_display VARCHAR(80) NOT NULL,
  message_text VARCHAR(256) NOT NULL,
  created_at_ms BIGINT NOT NULL,
  KEY idx_xchat_target(target_server_id, msg_id)
) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS fb_portal_arrivals (
  player_id CHAR(36) PRIMARY KEY,
  target_server_id VARCHAR(80) NOT NULL,
  dimension_id VARCHAR(80) NOT NULL,
  origin_x INT NOT NULL,
  origin_y INT NOT NULL,
  origin_z INT NOT NULL,
  axis ENUM('x','z') NOT NULL,
  width TINYINT UNSIGNED NOT NULL DEFAULT 4,
  height TINYINT UNSIGNED NOT NULL DEFAULT 5,
  expires_at_ms BIGINT NOT NULL,
  KEY idx_arrival_exp(expires_at_ms)
) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS fb_api_admin (
  singleton_id TINYINT PRIMARY KEY DEFAULT 1,
  api_username VARCHAR(64) NOT NULL,
  api_key_hash VARCHAR(255) NOT NULL,
  api_key_prefix VARCHAR(16) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  display_name VARCHAR(80) NULL,
  email VARCHAR(160) NULL,
  role VARCHAR(40) NOT NULL DEFAULT 'Operator',
  prefs_json JSON NULL,
  last_login_at TIMESTAMP(3) NULL,
  last_login_ip VARCHAR(64) NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS fb_super_ender_chest (
  player_id CHAR(36) PRIMARY KEY,
  items_json JSON NOT NULL,
  revision INT NOT NULL DEFAULT 0,
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_sec_player FOREIGN KEY(player_id) REFERENCES fb_ppi(player_id)
) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS fb_pcd_ownership (
  ownership_id CHAR(36) PRIMARY KEY,
  entity_uid CHAR(36) NOT NULL,
  pcd_id CHAR(36) NOT NULL,
  owner_player_id CHAR(36) NULL,
  asset_kind VARCHAR(32) NOT NULL DEFAULT 'entity',
  entity_type_id VARCHAR(120) NOT NULL,
  custom_name VARCHAR(64) NULL,
  status ENUM('active','in_transit','quarantined','deceased','released') NOT NULL DEFAULT 'active',
  last_server_id VARCHAR(80) NOT NULL,
  last_dimension_id VARCHAR(80) NULL,
  active_transfer_id CHAR(36) NULL,
  snapshot_json JSON NULL,
  payload_bytes INT UNSIGNED NOT NULL DEFAULT 0,
  frozen TINYINT(1) NOT NULL DEFAULT 0,
  revision INT UNSIGNED NOT NULL DEFAULT 1,
  last_seen_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_ownership_entity_uid (entity_uid),
  KEY idx_ownership_pcd_status (pcd_id, status),
  KEY idx_ownership_owner_status (owner_player_id, status),
  KEY idx_ownership_pcd_owner (pcd_id, owner_player_id),
  KEY idx_ownership_server_status (last_server_id, status),
  KEY idx_ownership_active_transfer (active_transfer_id),
  CONSTRAINT fk_ownership_pcd FOREIGN KEY (pcd_id) REFERENCES fb_pcds(pcd_id),
  CONSTRAINT fk_ownership_player FOREIGN KEY (owner_player_id) REFERENCES fb_ppi(player_id) ON DELETE SET NULL
) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS fb_entity_transfers (
  transfer_id CHAR(36) PRIMARY KEY,
  operation_id VARCHAR(120) NOT NULL,
  ownership_id CHAR(36) NULL,
  entity_uid CHAR(36) NULL,
  owner_player_id CHAR(36) NULL,
  pcd_id CHAR(36) NULL,
  source_server_id VARCHAR(80) NOT NULL,
  target_server_id VARCHAR(80) NOT NULL,
  source_portal_id CHAR(36) NULL,
  target_portal_id CHAR(36) NULL,
  transfer_mode ENUM('accompanied','unattended') NOT NULL DEFAULT 'accompanied',
  schema_version TINYINT UNSIGNED NOT NULL DEFAULT 1,
  entity_type_id VARCHAR(120) NULL,
  entity_json JSON NOT NULL,
  payload_bytes INT UNSIGNED NOT NULL DEFAULT 0,
  payload_sha256 CHAR(64) NULL,
  status ENUM('staging','pending','claimed','spawned','quarantined','rollback_claimed','rolled_back','cancelled','expired') NOT NULL DEFAULT 'staging',
  claim_token CHAR(36) NULL,
  claim_expires_ms BIGINT NULL,
  claimed_by_server_id VARCHAR(80) NULL,
  retry_count TINYINT UNSIGNED NOT NULL DEFAULT 0,
  quarantine_reason VARCHAR(160) NULL,
  expires_at_ms BIGINT NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  completed_at TIMESTAMP(3) NULL,
  UNIQUE KEY uq_entity_op (source_server_id, operation_id),
  KEY idx_entity_target (target_server_id, owner_player_id, status),
  KEY idx_entity_target_poll (target_server_id, status, expires_at_ms),
  KEY idx_entity_portal_poll (target_portal_id, status, expires_at_ms),
  KEY idx_entity_owner_status (owner_player_id, status, expires_at_ms),
  KEY idx_entity_pcd_status (pcd_id, status),
  KEY idx_entity_source_rollback (source_server_id, status, expires_at_ms),
  KEY idx_entity_ownership (ownership_id, status),
  KEY idx_entity_claim_exp (status, claim_expires_ms),
  KEY idx_entity_exp (expires_at_ms),
  CONSTRAINT fk_transfer_ownership FOREIGN KEY (ownership_id) REFERENCES fb_pcd_ownership(ownership_id) ON DELETE SET NULL
) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS fb_operator_requests (
  request_id CHAR(36) PRIMARY KEY,
  desired_username VARCHAR(64) NOT NULL,
  email VARCHAR(160) NOT NULL,
  reason VARCHAR(500) NOT NULL,
  status ENUM('pending','approved','denied') NOT NULL DEFAULT 'pending',
  reviewed_by VARCHAR(64) NULL,
  reviewed_at TIMESTAMP(3) NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_op_req_status(status, created_at)
) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS fb_ppi_blocks (
  block_id CHAR(36) PRIMARY KEY,
  player_id CHAR(36) NOT NULL,
  server_id VARCHAR(80) NOT NULL,
  reason VARCHAR(255) NULL,
  blocked_by VARCHAR(64) NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_ppi_block(player_id, server_id),
  KEY idx_ppi_block_srv(server_id),
  CONSTRAINT fk_ppi_block_player FOREIGN KEY(player_id) REFERENCES fb_ppi(player_id) ON DELETE CASCADE
) ENGINE=InnoDB`,
`CREATE TABLE IF NOT EXISTS fb_spi_requests (
  request_id CHAR(36) PRIMARY KEY,
  server_id VARCHAR(80) NOT NULL,
  display_name VARCHAR(120) NOT NULL,
  server_provider VARCHAR(80) NULL,
  mc_version VARCHAR(40) NULL,
  is_home_server TINYINT(1) NOT NULL DEFAULT 0,
  poll_token_hash CHAR(64) NOT NULL,
  issued_token_enc TEXT NULL,
  status ENUM('pending','approved','declined','expired') NOT NULL DEFAULT 'pending',
  expires_at_ms BIGINT NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  resolved_at_ms BIGINT NULL,
  KEY idx_spi_req_status(status, expires_at_ms),
  KEY idx_spi_req_server(server_id)
) ENGINE=InnoDB`
];

async function initDb({ pool, config, ensureAssignedFbUsername, refreshOfflineServers, runTempDataCleanup, runDeletionSweeper }) {
  const penTarget = pool.penPool || pool;
  const stenTarget = pool.stenPool || pool;
  const isIndividual = !!pool.isIndividual && penTarget !== stenTarget;

  let lastError;
  for (let attempt = 1; attempt <= 30; attempt++) {
    try {
      await penTarget.query('SELECT 1');
      if (isIndividual) await stenTarget.query('SELECT 1');
      lastError = null;
      break;
    } catch (error) {
      lastError = error;
      if (attempt === 30) break;
      console.warn(`[FutureBridge API] Waiting for MariaDB (${attempt}/30): ${error.code || error.message}`);
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  }
  if (lastError) throw lastError;

  // Rename legacy tables non-destructively to the unified fb_ prefix.
  const renameOnPool = async (target, tableSet) => {
    const [existingRows] = await target.query('SHOW TABLES');
    const existingTables = new Set(existingRows.map(r => Object.values(r)[0]));
    for (const [oldName, newName] of TABLE_RENAMES) {
      if (!tableSet.has(oldName) && !tableSet.has(newName)) continue;
      if (existingTables.has(oldName) && !existingTables.has(newName)) {
        await target.query(`RENAME TABLE \`${oldName}\` TO \`${newName}\``);
        existingTables.delete(oldName);
        existingTables.add(newName);
        console.log(`[FutureBridge DB] Renamed ${oldName} -> ${newName}`);
      }
    }
  };
  if (isIndividual) {
    await renameOnPool(penTarget, PEN_TABLES);
    await renameOnPool(stenTarget, STEN_TABLES);
  } else {
    const [existingRows] = await penTarget.query('SHOW TABLES');
    const existingTables = new Set(existingRows.map(r => Object.values(r)[0]));
    for (const [oldName, newName] of TABLE_RENAMES) {
      if (existingTables.has(oldName) && !existingTables.has(newName)) {
        await penTarget.query(`RENAME TABLE \`${oldName}\` TO \`${newName}\``);
        existingTables.delete(oldName);
        existingTables.add(newName);
        console.log(`[FutureBridge DB] Renamed ${oldName} -> ${newName}`);
      }
    }
  }

  for (const statement of schema) await pool.query(statement);

  // Drop deprecated legacy_snapshots table.
  await penTarget.query('DROP TABLE IF EXISTS legacy_snapshots');

  // Ensure new 0.7.0 columns exist on existing renamed tables.
  const [ppiCols] = await pool.query('SHOW COLUMNS FROM fb_ppi');
  const ppiNames = new Set(ppiCols.map(c => c.Field));
  if (!ppiNames.has('fb_username')) await pool.query('ALTER TABLE fb_ppi ADD COLUMN fb_username VARCHAR(32) NULL AFTER display_name');
  if (!ppiNames.has('auto_if_sync')) await pool.query('ALTER TABLE fb_ppi ADD COLUMN auto_if_sync TINYINT(1) NOT NULL DEFAULT 1 AFTER fb_username');
  if (!ppiNames.has('cross_messaging')) await pool.query('ALTER TABLE fb_ppi ADD COLUMN cross_messaging TINYINT(1) NOT NULL DEFAULT 1 AFTER auto_if_sync');
  if (!ppiNames.has('sync_messages')) await pool.query('ALTER TABLE fb_ppi ADD COLUMN sync_messages TINYINT(1) NOT NULL DEFAULT 0 AFTER cross_messaging');
  if (!ppiNames.has('allow_op_management')) await pool.query('ALTER TABLE fb_ppi ADD COLUMN allow_op_management TINYINT(1) NOT NULL DEFAULT 1 AFTER auto_if_sync');
  if (!ppiNames.has('frozen')) await pool.query('ALTER TABLE fb_ppi ADD COLUMN frozen TINYINT(1) NOT NULL DEFAULT 0 AFTER allow_op_management');
  const [ppiIndexes] = await pool.query('SHOW INDEX FROM fb_ppi');
  if (!ppiIndexes.some(i => i.Key_name === 'uq_fb_username')) await pool.query('ALTER TABLE fb_ppi ADD UNIQUE KEY uq_fb_username(fb_username)');

  const [presCols] = await pool.query('SHOW COLUMNS FROM fb_presence');
  const presNames = new Set(presCols.map(c => c.Field));
  if (!presNames.has('last_server_id')) {
    await pool.query('ALTER TABLE fb_presence ADD COLUMN last_server_id VARCHAR(80) NULL AFTER current_server_id');
    await pool.query('UPDATE fb_presence SET last_server_id=current_server_id WHERE last_server_id IS NULL AND current_server_id IS NOT NULL');
  }
  if (!presNames.has('last_position_json')) {
    await pool.query('ALTER TABLE fb_presence ADD COLUMN last_position_json JSON NULL AFTER last_server_id');
  }

  const [pcdCols08] = await pool.query('SHOW COLUMNS FROM fb_pcds');
  const pcdNames08 = new Set(pcdCols08.map(c => c.Field));
  if (!pcdNames08.has('allow_op_management')) await pool.query('ALTER TABLE fb_pcds ADD COLUMN allow_op_management TINYINT(1) NOT NULL DEFAULT 0 AFTER sharing_enabled');
  if (pcdNames08.has('shared_mode')) await pool.query('ALTER TABLE fb_pcds DROP COLUMN shared_mode');
  if (!pcdNames08.has('frozen')) await pool.query('ALTER TABLE fb_pcds ADD COLUMN frozen TINYINT(1) NOT NULL DEFAULT 0 AFTER allow_op_management');

  const [chestCols08] = await pool.query('SHOW COLUMNS FROM fb_pcd_chest');
  const chestNames08 = new Set(chestCols08.map(c => c.Field));
  if (!chestNames08.has('frozen')) await pool.query('ALTER TABLE fb_pcd_chest ADD COLUMN frozen TINYINT(1) NOT NULL DEFAULT 0 AFTER claim_expires_ms');
  if (!chestNames08.has('sync_origin')) await pool.query("ALTER TABLE fb_pcd_chest ADD COLUMN sync_origin ENUM('manual','fsync') NOT NULL DEFAULT 'manual' AFTER source_server");
  if (chestNames08.has('contributed_by_player_id')) await pool.query('ALTER TABLE fb_pcd_chest DROP COLUMN contributed_by_player_id');

  const [memCols082] = await pool.query('SHOW COLUMNS FROM fb_pcd_members');
  const memNames082 = new Set(memCols082.map(c => c.Field));
  if (!memNames082.has('join_mode')) {
    await pool.query("ALTER TABLE fb_pcd_members ADD COLUMN join_mode ENUM('dormant','merge') NOT NULL DEFAULT 'dormant' AFTER status");
  } else {
    const jmCol = memCols082.find(c => c.Field === 'join_mode');
    if (jmCol && String(jmCol.Type || '').includes('contributor')) {
      await pool.query("UPDATE fb_pcd_members SET join_mode='merge' WHERE join_mode='contributor'");
      await pool.query("ALTER TABLE fb_pcd_members MODIFY COLUMN join_mode ENUM('dormant','merge') NOT NULL DEFAULT 'dormant'");
    }
  }
  if (!memNames082.has('prev_sharing_enabled')) await pool.query('ALTER TABLE fb_pcd_members ADD COLUMN prev_sharing_enabled TINYINT(1) NOT NULL DEFAULT 0 AFTER join_mode');

  for (const scope of ['PDS', 'PCD', 'PPI', 'SPI']) {
    await pool.execute('INSERT IGNORE INTO fb_freeze_state(scope, frozen) VALUES (?,0)', [scope]);
  }
  await pool.execute("INSERT IGNORE INTO fb_migrations(migration_key) VALUES ('op-management-and-admin-v1')");
  await pool.execute("INSERT IGNORE INTO fb_migrations(migration_key) VALUES ('api-admin-db-credentials-v1')");
  await pool.execute("INSERT IGNORE INTO fb_migrations(migration_key) VALUES ('pcd-join-modes-and-recover-v2')");
  await pool.execute("INSERT IGNORE INTO fb_migrations(migration_key) VALUES ('portal-server-pair-v2')");
  await pool.execute("INSERT IGNORE INTO fb_migrations(migration_key) VALUES ('portal-arrival-teleport-v1')");
  await pool.execute("INSERT IGNORE INTO fb_migrations(migration_key) VALUES ('pcd-shared-mode-and-cross-chat-v1')");
  await pool.execute("INSERT IGNORE INTO fb_settings(setting_key, value_json) VALUES ('force_auto_if_sync', 'true')");
  await pool.execute("INSERT IGNORE INTO fb_settings(setting_key, value_json) VALUES ('shared_pcd_enabled', 'true')");
  await pool.execute("INSERT IGNORE INTO fb_settings(setting_key, value_json) VALUES ('allowlist_enabled', ?)", [JSON.stringify(!!config.allowList)]);
  await pool.execute("INSERT IGNORE INTO fb_settings(setting_key, value_json) VALUES ('server_allowlist', '[]')");
  await pool.execute("INSERT IGNORE INTO fb_settings(setting_key, value_json) VALUES ('server_blocklist', '[]')");
  await pool.execute("INSERT IGNORE INTO fb_settings(setting_key, value_json) VALUES ('panic_mode', 'false')");
  await pool.execute("INSERT IGNORE INTO fb_settings(setting_key, value_json) VALUES ('lockdown_mode', 'false')");
  await pool.execute("INSERT IGNORE INTO fb_migrations(migration_key) VALUES ('pool-only-shared-pcd-v1')");
  await pool.execute("INSERT IGNORE INTO fb_migrations(migration_key) VALUES ('force-auto-if-sync-and-pcd-fb-confirm-v1')");
  await pool.execute("INSERT IGNORE INTO fb_migrations(migration_key) VALUES ('beta-policy-shared-toggle-wake-v1')");
  await pool.execute("INSERT IGNORE INTO fb_migrations(migration_key) VALUES ('spi-lists-approval-panic-lockdown-v1')");
  await pool.execute("INSERT IGNORE INTO fb_settings(setting_key, value_json) VALUES ('cross_messaging_enabled', 'true')");
  await pool.execute("INSERT IGNORE INTO fb_migrations(migration_key) VALUES ('lightweight-hetzner-vps-v1')");
  await pool.execute("INSERT IGNORE INTO fb_migrations(migration_key) VALUES ('beta-ux-policies-mgmt-req-v1')");
  // Default Allow Operator Management on new PCDs AND PPIs to enabled (1).
  await pool.query('ALTER TABLE fb_pcds MODIFY COLUMN allow_op_management TINYINT(1) NOT NULL DEFAULT 1');
  await pool.query('ALTER TABLE fb_ppi MODIFY COLUMN allow_op_management TINYINT(1) NOT NULL DEFAULT 1');
  const [ppiDefaultMig] = await pool.execute("SELECT 1 FROM fb_migrations WHERE migration_key='ppi-op-mgmt-default-on-v1' LIMIT 1");
  if (!ppiDefaultMig.length) {
    await pool.query("UPDATE fb_ppi SET allow_op_management=1 WHERE status<>'deleted'");
    await pool.execute("INSERT IGNORE INTO fb_migrations(migration_key) VALUES ('ppi-op-mgmt-default-on-v1')");
  }
  await pool.query('DROP TABLE IF EXISTS fb_cross_chat');

  const [stenCols089] = await pool.query("SHOW COLUMNS FROM fb_sten_servers");
  const stenColMap = new Map(stenCols089.map(c => [c.Field, c]));
  const stType = String(stenColMap.get('status')?.Type || '');
  if (!stType.includes('pending_approval') || !stType.includes('starting')) {
    await pool.query("ALTER TABLE fb_sten_servers MODIFY COLUMN status ENUM('registered','pending_approval','online','starting','stopping','offline','suspended') NOT NULL DEFAULT 'registered'");
  }
  if (!stenColMap.has('server_provider')) await pool.query('ALTER TABLE fb_sten_servers ADD COLUMN server_provider VARCHAR(80) NULL AFTER transfer_port');
  if (!stenColMap.has('mc_version')) await pool.query('ALTER TABLE fb_sten_servers ADD COLUMN mc_version VARCHAR(40) NULL AFTER server_provider');
  if (!stenColMap.has('approval_token_hash')) await pool.query('ALTER TABLE fb_sten_servers ADD COLUMN approval_token_hash CHAR(64) NULL AFTER mc_version');

  const [stenCols] = await pool.query('SHOW COLUMNS FROM fb_sten_servers');
  const stenNames = new Set(stenCols.map(c => c.Field));
  if (!stenNames.has('auth_token_hash')) await pool.query('ALTER TABLE fb_sten_servers ADD COLUMN auth_token_hash CHAR(64) NULL AFTER metadata');
  if (!stenNames.has('transfer_host')) await pool.query('ALTER TABLE fb_sten_servers ADD COLUMN transfer_host VARCHAR(255) NULL AFTER endpoint');
  if (!stenNames.has('transfer_port')) await pool.query('ALTER TABLE fb_sten_servers ADD COLUMN transfer_port INT NULL AFTER transfer_host');
  if (!stenNames.has('is_home_server')) await pool.query('ALTER TABLE fb_sten_servers ADD COLUMN is_home_server TINYINT(1) NOT NULL DEFAULT 0 AFTER mc_version');

  const [expCols] = await pool.query('SHOW COLUMNS FROM fb_export_tokens');
  const expNames = new Set(expCols.map(c => c.Field));
  if (!expNames.has('token_enc')) await pool.query('ALTER TABLE fb_export_tokens ADD COLUMN token_enc TEXT NULL AFTER token_hash');
  // Deduplicate existing active export rows so each player holds at most 1 active export.
  const [dupExports] = await pool.query('SELECT player_id, token_hash FROM fb_export_tokens WHERE expires_at_ms>? ORDER BY player_id, created_at_ms DESC', [Date.now()]);
  const seenExp = new Set();
  for (const r of dupExports) {
    if (seenExp.has(r.player_id)) await pool.execute('DELETE FROM fb_export_tokens WHERE token_hash=?', [r.token_hash]);
    else seenExp.add(r.player_id);
  }

  const [arrCols] = await pool.query('SHOW COLUMNS FROM fb_portal_arrivals');
  const arrNames = new Set(arrCols.map(c => c.Field));
  if (!arrNames.has('is_home_respawn')) await pool.query('ALTER TABLE fb_portal_arrivals ADD COLUMN is_home_respawn TINYINT(1) NOT NULL DEFAULT 0 AFTER axis');
  if (!arrNames.has('arrival_mode')) await pool.query("ALTER TABLE fb_portal_arrivals ADD COLUMN arrival_mode ENUM('portal','home','coords','player') NOT NULL DEFAULT 'portal' AFTER is_home_respawn");
  if (!arrNames.has('target_player_name')) await pool.query('ALTER TABLE fb_portal_arrivals ADD COLUMN target_player_name VARCHAR(64) NULL AFTER arrival_mode');
  await pool.execute("INSERT IGNORE INTO fb_settings(setting_key, value_json) VALUES ('home_respawn_enabled', 'true')");
  await pool.execute("INSERT IGNORE INTO fb_settings(setting_key, value_json) VALUES ('home_join_only', 'true')");
  await pool.execute("INSERT IGNORE INTO fb_settings(setting_key, value_json) VALUES ('last_session_join', 'false')");
  await pool.execute("INSERT IGNORE INTO fb_settings(setting_key, value_json) VALUES ('force_newcomers_home', 'true')");
  await pool.execute("INSERT IGNORE INTO fb_settings(setting_key, value_json) VALUES ('difficulty', '\"normal\"')");
  await pool.execute("INSERT IGNORE INTO fb_settings(setting_key, value_json) VALUES ('portals_enabled', 'true')");
  await pool.execute("INSERT IGNORE INTO fb_settings(setting_key, value_json) VALUES ('portal_flow_blocked', '[]')");
  await pool.execute("INSERT IGNORE INTO fb_settings(setting_key, value_json) VALUES ('world_sync_enabled', 'false')");
  await pool.execute("INSERT IGNORE INTO fb_settings(setting_key, value_json) VALUES ('world_gamerules', '{}')");
  await pool.execute("INSERT IGNORE INTO fb_settings(setting_key, value_json) VALUES ('world_weather', '\"clear\"')");
  await pool.execute("INSERT IGNORE INTO fb_settings(setting_key, value_json) VALUES ('world_time_of_day', '1000')");
  await pool.execute("INSERT IGNORE INTO fb_migrations(migration_key) VALUES ('home-server-single-export-death-chat-v1')");
  await pool.execute("INSERT IGNORE INTO fb_migrations(migration_key) VALUES ('difficulty-portals-ctp-homeonly-v1')");
  await pool.execute("INSERT IGNORE INTO fb_migrations(migration_key) VALUES ('v097-sec-entity-worldsync-unownedpcd-v1')");

  // Allow NULL player_id on fb_pcds and fb_pcd_chest so empty/unowned PCDs can exist under the no-ownership policy.
  const [pcdCols097] = await pool.query('SHOW COLUMNS FROM fb_pcds');
  const pcdColMap097 = new Map(pcdCols097.map(c => [c.Field, c]));
  if (String(pcdColMap097.get('player_id')?.Null || '').toUpperCase() === 'NO') {
    await pool.query('ALTER TABLE fb_pcds MODIFY COLUMN player_id CHAR(36) NULL');
  }
  const [chestCols097] = await pool.query('SHOW COLUMNS FROM fb_pcd_chest');
  const chestColMap097 = new Map(chestCols097.map(c => [c.Field, c]));
  if (String(chestColMap097.get('player_id')?.Null || '').toUpperCase() === 'NO') {
    await pool.query('ALTER TABLE fb_pcd_chest MODIFY COLUMN player_id CHAR(36) NULL');
  }

  // Extend fb_super_ender_chest with distributed lease lock columns for dupe-safe drag-and-drop proxy entity sync.
  const [secCols0911] = await pool.query('SHOW COLUMNS FROM fb_super_ender_chest');
  const secNames0911 = new Set(secCols0911.map(c => c.Field));
  if (!secNames0911.has('lock_server_id')) await pool.query('ALTER TABLE fb_super_ender_chest ADD COLUMN lock_server_id VARCHAR(80) NULL AFTER revision');
  if (!secNames0911.has('lock_token')) await pool.query('ALTER TABLE fb_super_ender_chest ADD COLUMN lock_token CHAR(36) NULL AFTER lock_server_id');
  if (!secNames0911.has('lock_expires_ms')) await pool.query('ALTER TABLE fb_super_ender_chest ADD COLUMN lock_expires_ms BIGINT NULL AFTER lock_token');
  await pool.execute("INSERT IGNORE INTO fb_migrations(migration_key) VALUES ('v0911-mec-lease-and-entity-rollback')");
  await pool.execute("INSERT IGNORE INTO fb_migrations(migration_key) VALUES ('v0912-ppi-blocks-and-live-freeze')");

  // FB122726-1049: Additive, idempotent schema migration for XUID-HMAC identity linking (1:1 per PPI).
  const [identCols] = await pool.query('SHOW COLUMNS FROM fb_identities');
  const identNames = new Set(identCols.map(c => c.Field));
  if (!identNames.has('xuid_owner_player_id')) {
    await pool.query(
      "ALTER TABLE fb_identities ADD COLUMN xuid_owner_player_id CHAR(36) GENERATED ALWAYS AS (IF(provider = 'minecraft-xuid-hmac', TRIM(player_id), NULL)) STORED AFTER player_id"
    );
  }
  const [identIndexes] = await pool.query('SHOW INDEX FROM fb_identities');
  if (!identIndexes.some(i => i.Key_name === 'idx_identity_player_provider')) {
    await pool.query('ALTER TABLE fb_identities ADD KEY idx_identity_player_provider(player_id, provider)');
  }
  if (!identIndexes.some(i => i.Key_name === 'uq_identity_one_xuid_per_player')) {
    await pool.query('ALTER TABLE fb_identities ADD UNIQUE KEY uq_identity_one_xuid_per_player(xuid_owner_player_id)');
  }

  const [onbCols] = await pool.query('SHOW COLUMNS FROM fb_onboarding');
  const onbNames = new Set(onbCols.map(c => c.Field));
  if (!onbNames.has('xuid_hash')) {
    await pool.query('ALTER TABLE fb_onboarding ADD COLUMN xuid_hash CHAR(64) NULL AFTER username_hash');
  }
  const [onbIndexes] = await pool.query('SHOW INDEX FROM fb_onboarding');
  if (!onbIndexes.some(i => i.Key_name === 'idx_onboarding_xuid')) {
    await pool.query('ALTER TABLE fb_onboarding ADD KEY idx_onboarding_xuid(xuid_hash, server_id, expires_at_ms)');
  }
  await pool.execute("INSERT IGNORE INTO fb_migrations(migration_key) VALUES ('xuid-hmac-identity-v1')");

  // FB122526-1021 (#14): Additive, idempotent schema migration for custom portal dimensions (4x5 to 23x23).
  const [portalCols] = await pool.query('SHOW COLUMNS FROM fb_portals');
  const portalNames = new Set(portalCols.map(c => c.Field));
  if (!portalNames.has('width')) await pool.query('ALTER TABLE fb_portals ADD COLUMN width TINYINT UNSIGNED NOT NULL DEFAULT 4 AFTER axis');
  if (!portalNames.has('height')) await pool.query('ALTER TABLE fb_portals ADD COLUMN height TINYINT UNSIGNED NOT NULL DEFAULT 5 AFTER width');

  const [arrDimCols] = await pool.query('SHOW COLUMNS FROM fb_portal_arrivals');
  const arrDimNames = new Set(arrDimCols.map(c => c.Field));
  if (!arrDimNames.has('width')) await pool.query('ALTER TABLE fb_portal_arrivals ADD COLUMN width TINYINT UNSIGNED NOT NULL DEFAULT 4 AFTER axis');
  if (!arrDimNames.has('height')) await pool.query('ALTER TABLE fb_portal_arrivals ADD COLUMN height TINYINT UNSIGNED NOT NULL DEFAULT 5 AFTER width');
  await pool.execute("INSERT IGNORE INTO fb_migrations(migration_key) VALUES ('portal-dimensions-v1')");

  // FB122526-1226 (#12 Stage 1): Additive, idempotent schema migration for fb_pcd_ownership & hardened fb_entity_transfers.
  const [etCols] = await pool.query('SHOW COLUMNS FROM fb_entity_transfers');
  const etColMap = new Map(etCols.map(c => [c.Field, c]));
  if (String(etColMap.get('owner_player_id')?.Null || '').toUpperCase() === 'NO') {
    await pool.query('ALTER TABLE fb_entity_transfers MODIFY COLUMN owner_player_id CHAR(36) NULL');
  }
  const etStatusType = String(etColMap.get('status')?.Type || '').toLowerCase();
  if (!etStatusType.includes("'staging'") || !etStatusType.includes("'rollback_claimed'") || !etStatusType.includes("'cancelled'")) {
    await pool.query(
      "ALTER TABLE fb_entity_transfers MODIFY COLUMN status ENUM('staging','pending','claimed','spawned','quarantined','rollback_claimed','rolled_back','cancelled','expired') NOT NULL DEFAULT 'staging'"
    );
  }
  if (!etColMap.has('operation_id')) {
    await pool.query('ALTER TABLE fb_entity_transfers ADD COLUMN operation_id VARCHAR(120) NULL AFTER transfer_id');
    await pool.query("UPDATE fb_entity_transfers SET operation_id = CONCAT('legacy:', transfer_id) WHERE operation_id IS NULL OR TRIM(operation_id) = ''");
    await pool.query('ALTER TABLE fb_entity_transfers MODIFY COLUMN operation_id VARCHAR(120) NOT NULL');
  }
  if (!etColMap.has('ownership_id')) await pool.query('ALTER TABLE fb_entity_transfers ADD COLUMN ownership_id CHAR(36) NULL AFTER operation_id');
  if (!etColMap.has('entity_uid')) await pool.query('ALTER TABLE fb_entity_transfers ADD COLUMN entity_uid CHAR(36) NULL AFTER ownership_id');
  if (!etColMap.has('pcd_id')) await pool.query('ALTER TABLE fb_entity_transfers ADD COLUMN pcd_id CHAR(36) NULL AFTER owner_player_id');
  if (!etColMap.has('source_portal_id')) await pool.query('ALTER TABLE fb_entity_transfers ADD COLUMN source_portal_id CHAR(36) NULL AFTER target_server_id');
  if (!etColMap.has('target_portal_id')) await pool.query('ALTER TABLE fb_entity_transfers ADD COLUMN target_portal_id CHAR(36) NULL AFTER source_portal_id');
  if (!etColMap.has('transfer_mode')) await pool.query("ALTER TABLE fb_entity_transfers ADD COLUMN transfer_mode ENUM('accompanied','unattended') NOT NULL DEFAULT 'accompanied' AFTER target_portal_id");
  if (!etColMap.has('schema_version')) await pool.query('ALTER TABLE fb_entity_transfers ADD COLUMN schema_version TINYINT UNSIGNED NOT NULL DEFAULT 1 AFTER transfer_mode');
  if (!etColMap.has('entity_type_id')) await pool.query('ALTER TABLE fb_entity_transfers ADD COLUMN entity_type_id VARCHAR(120) NULL AFTER schema_version');
  if (!etColMap.has('payload_bytes')) await pool.query('ALTER TABLE fb_entity_transfers ADD COLUMN payload_bytes INT UNSIGNED NOT NULL DEFAULT 0 AFTER entity_json');
  if (!etColMap.has('payload_sha256')) await pool.query('ALTER TABLE fb_entity_transfers ADD COLUMN payload_sha256 CHAR(64) NULL AFTER payload_bytes');
  if (!etColMap.has('claim_token')) await pool.query('ALTER TABLE fb_entity_transfers ADD COLUMN claim_token CHAR(36) NULL AFTER status');
  if (!etColMap.has('claim_expires_ms')) await pool.query('ALTER TABLE fb_entity_transfers ADD COLUMN claim_expires_ms BIGINT NULL AFTER claim_token');
  if (!etColMap.has('claimed_by_server_id')) await pool.query('ALTER TABLE fb_entity_transfers ADD COLUMN claimed_by_server_id VARCHAR(80) NULL AFTER claim_expires_ms');
  if (!etColMap.has('retry_count')) await pool.query('ALTER TABLE fb_entity_transfers ADD COLUMN retry_count TINYINT UNSIGNED NOT NULL DEFAULT 0 AFTER claimed_by_server_id');
  if (!etColMap.has('quarantine_reason')) await pool.query('ALTER TABLE fb_entity_transfers ADD COLUMN quarantine_reason VARCHAR(160) NULL AFTER retry_count');
  if (!etColMap.has('updated_at')) await pool.query('ALTER TABLE fb_entity_transfers ADD COLUMN updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3) AFTER created_at');
  if (!etColMap.has('completed_at')) await pool.query('ALTER TABLE fb_entity_transfers ADD COLUMN completed_at TIMESTAMP(3) NULL AFTER updated_at');

  const [etIndexes] = await pool.query('SHOW INDEX FROM fb_entity_transfers');
  const etIdxNames = new Set(etIndexes.map(i => i.Key_name));
  if (!etIdxNames.has('uq_entity_op')) await pool.query('ALTER TABLE fb_entity_transfers ADD UNIQUE KEY uq_entity_op (source_server_id, operation_id)');
  if (!etIdxNames.has('idx_entity_target_poll')) await pool.query('ALTER TABLE fb_entity_transfers ADD KEY idx_entity_target_poll (target_server_id, status, expires_at_ms)');
  if (!etIdxNames.has('idx_entity_portal_poll')) await pool.query('ALTER TABLE fb_entity_transfers ADD KEY idx_entity_portal_poll (target_portal_id, status, expires_at_ms)');
  if (!etIdxNames.has('idx_entity_owner_status')) await pool.query('ALTER TABLE fb_entity_transfers ADD KEY idx_entity_owner_status (owner_player_id, status, expires_at_ms)');
  if (!etIdxNames.has('idx_entity_pcd_status')) await pool.query('ALTER TABLE fb_entity_transfers ADD KEY idx_entity_pcd_status (pcd_id, status)');
  if (!etIdxNames.has('idx_entity_source_rollback')) await pool.query('ALTER TABLE fb_entity_transfers ADD KEY idx_entity_source_rollback (source_server_id, status, expires_at_ms)');
  if (!etIdxNames.has('idx_entity_ownership')) await pool.query('ALTER TABLE fb_entity_transfers ADD KEY idx_entity_ownership (ownership_id, status)');
  if (!etIdxNames.has('idx_entity_claim_exp')) await pool.query('ALTER TABLE fb_entity_transfers ADD KEY idx_entity_claim_exp (status, claim_expires_ms)');

  const [etFkRows] = await penTarget.query(
    "SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'fb_entity_transfers' AND CONSTRAINT_NAME = 'fk_transfer_ownership' AND CONSTRAINT_TYPE = 'FOREIGN KEY'"
  );
  if (!etFkRows.length) {
    await penTarget.query(
      'ALTER TABLE fb_entity_transfers ADD CONSTRAINT fk_transfer_ownership FOREIGN KEY (ownership_id) REFERENCES fb_pcd_ownership(ownership_id) ON DELETE SET NULL'
    );
  }
  await pool.execute("INSERT IGNORE INTO fb_migrations(migration_key) VALUES ('v0917-pcd-ownership-and-entity-transfers-v1')");

  // FB122426-1131 (#7 Stage 1): Additive, idempotent schema migration marker for fb_pcd_custom_entries.
  await pool.execute("INSERT IGNORE INTO fb_migrations(migration_key) VALUES ('custom-pcd-entries-v1')");

  // Extend fb_api_admin with profile/preference metadata columns & scrypt-sized api_key_hash.
  const [admCols097] = await pool.query('SHOW COLUMNS FROM fb_api_admin');
  const admNames097 = new Set(admCols097.map(c => c.Field));
  const apiKeyHashCol = admCols097.find(c => c.Field === 'api_key_hash');
  if (apiKeyHashCol && String(apiKeyHashCol.Type || '').toLowerCase() === 'char(64)') {
    await pool.query('ALTER TABLE fb_api_admin MODIFY COLUMN api_key_hash VARCHAR(255) NOT NULL');
  }
  if (!admNames097.has('display_name')) await pool.query('ALTER TABLE fb_api_admin ADD COLUMN display_name VARCHAR(80) NULL AFTER password_hash');
  if (!admNames097.has('email')) await pool.query('ALTER TABLE fb_api_admin ADD COLUMN email VARCHAR(160) NULL AFTER display_name');
  if (!admNames097.has('role')) await pool.query("ALTER TABLE fb_api_admin ADD COLUMN role VARCHAR(40) NOT NULL DEFAULT 'Operator' AFTER email");
  if (!admNames097.has('prefs_json')) await pool.query('ALTER TABLE fb_api_admin ADD COLUMN prefs_json JSON NULL AFTER role');
  if (!admNames097.has('last_login_at')) await pool.query('ALTER TABLE fb_api_admin ADD COLUMN last_login_at TIMESTAMP(3) NULL AFTER prefs_json');
  if (!admNames097.has('last_login_ip')) await pool.query('ALTER TABLE fb_api_admin ADD COLUMN last_login_ip VARCHAR(64) NULL AFTER last_login_at');

  // Auto-assign random non-empty PCD names to any existing PCD missing one.
  const [unnamedPcds] = await pool.query("SELECT pcd_id FROM fb_pcds WHERE status<>'deleted' AND (pcd_name IS NULL OR TRIM(pcd_name)='')");
  for (const r of unnamedPcds) {
    const pName = generatePcdName();
    await pool.execute('UPDATE fb_pcds SET pcd_name=?, pcd_name_key=? WHERE pcd_id=?', [pName, pName.toLowerCase(), r.pcd_id]);
  }
  // Ensure an existing enrolled server becomes home if none is marked yet.
  const [hasHomeRows] = await pool.query('SELECT COUNT(*) AS c FROM fb_sten_servers WHERE is_home_server=1');
  if (Number(hasHomeRows[0]?.c || 0) === 0) {
    const [firstSrv] = await pool.query('SELECT server_id FROM fb_sten_servers ORDER BY created_at ASC, server_id ASC LIMIT 1');
    if (firstSrv.length) await pool.execute('UPDATE fb_sten_servers SET is_home_server=1 WHERE server_id=?', [firstSrv[0].server_id]);
  }

  // Clean/rename migration keys per 0.7.0 naming standard.
  await pool.query("DELETE FROM fb_migrations WHERE migration_key='snapshots-json-to-mariadb-v1'");
  await pool.query("UPDATE IGNORE fb_migrations SET migration_key='bridge-identity-v1' WHERE migration_key='xuid-free-identity-v1'");
  await pool.query("DELETE FROM fb_migrations WHERE migration_key='xuid-free-identity-v1'");
  await pool.query("UPDATE IGNORE fb_migrations SET migration_key='bridge-identity-v2' WHERE migration_key='xuid-free-identity-v2'");
  await pool.query("DELETE FROM fb_migrations WHERE migration_key='xuid-free-identity-v2'");
  await pool.execute("INSERT IGNORE INTO fb_migrations(migration_key) VALUES ('bridge-identity-v1'),('bridge-identity-v2'),('fb-table-prefix-v1'),('portals-and-ifsync-v1')");

  // Ensure display_name remains redacted on all persistent tables.
  await pool.query('UPDATE fb_onboarding SET display_name=NULL WHERE display_name IS NOT NULL');
  await pool.query('UPDATE fb_ppi SET display_name=NULL WHERE display_name IS NOT NULL');
  await pool.query('UPDATE fb_identities SET display_name=NULL WHERE display_name IS NOT NULL');
  await pool.query('UPDATE fb_consents SET display_name=NULL WHERE display_name IS NOT NULL');

  // Auto-resolve any missing/blank FB usernames on active profiles so PCD logic never breaks.
  await pool.execute("INSERT IGNORE INTO fb_migrations(migration_key) VALUES ('auto-fb-username-and-single-rejoin-v1')");
  const [missingNames] = await pool.query("SELECT player_id FROM fb_ppi WHERE status<>'deleted' AND (fb_username IS NULL OR TRIM(fb_username)='')");
  for (const row of missingNames) {
    try { await ensureAssignedFbUsername(row.player_id); } catch (e) { console.warn(`[PEN] Auto-assign FB username skipped for ${row.player_id}: ${e.message}`); }
  }

  await seedMandatoryConsent(pool);
  await refreshOfflineServers();
  await runTempDataCleanup();
  await runDeletionSweeper();
}

async function seedMandatoryConsent(pool) {
  const target = pool.penPool || pool;
  const version = '2027-01-02-beta-3';
  const [rows] = await target.execute('SELECT document_key, body FROM fb_consent_docs WHERE document_key=? AND version=?', ['mandatory-core', version]);
  if (rows.length) {
    if (String(rows[0].body || '').includes('/futurebridge:pendashboard')) {
      await target.execute(
        "UPDATE fb_consent_docs SET body = REPLACE(body, '/futurebridge:pendashboard', '/futurebridge:pen') WHERE document_key=? AND version=? AND body LIKE '%/futurebridge:pendashboard%'",
        ['mandatory-core', version]
      );
    }
    return;
  }
  const body = [
    'FutureBridge Mandatory Consent — Privacy Policy & Terms of Service (Beta 2027-01-02)',
    '',
    'PRIVACY POLICY SUMMARY:',
    '- When XUID lookup is enabled, FutureBridge performs a server-side Bedrock XUID lookup via third-party processor mc-api.io using your Xbox gamertag to recognize your account across username changes.',
    '- Raw Minecraft XUIDs and raw Minecraft usernames are NEVER stored in MariaDB, logs, caches, or exports; only a domain-separated keyed HMAC-SHA-256 digest of your XUID (minecraft-xuid-hmac) and a keyed HMAC-SHA-256 username digest are saved for lookup.',
    '- Stored data: opaque FutureBridge Player ID (fb_ppi) referencing all PCDs, chests, snapshots, and presence; custom FB username, consent version/timestamp, Cloud data (inventory, hotbar, armor, offhand, books, bundles, shulkers), extended player state, presence, portal links, and ephemeral cross-chat (purged after 2 minutes).',
    '- Persistent companion/pet ownership (fb_pcd_ownership): stores only your opaque fb_ppi owner ID, pcd_id, entity type/custom name, transfer status, and last server/dimension (zero raw XUIDs or usernames). Associated fb_pcd_ownership and fb_entity_transfers records are removed on player deletion.',
    '- Cloud PINs and recovery codes are stored only as salted scrypt hashes. Operator Management is opt-in per Profile and Cloud.',
    '- Data export links expire after 12 hours. Deletion requests have a 24-hour grace period (48 hours for unowned shared Clouds).',
    '',
    'TERMS OF SERVICE SUMMARY:',
    '- Do NOT exploit bugs, duplicate items, bypass Force Auto IF-Sync, cheat, brute-force credentials, harass/spam in cross-chat, or interfere with FutureBridge servers/APIs.',
    '- Shared Pool Clouds have NO per-player item ownership tracking; merging your dormant Cloud into a shared Pool Cloud is permanent. By contrast, accompanied companions/pets retain explicit fb_pcd_ownership records tied to your fb_ppi and can be recovered when quarantined via /futurebridge:pen → My Companions.',
    '- Keep your PIN, recovery code, and export links private. Operators may temporarily freeze accounts/Clouds or reset PINs upon request for safety.',
    '- Beta disclaimer: provided as-is during beta testing. Full documents: PRIVACY_POLICY.md & TERMS_OF_SERVICE.md.',
    '',
    'You may decline and remain in Visitor Mode while keeping access to /futurebridge:pen to export or delete your data.'
  ].join('\n');
  await target.execute("UPDATE fb_consent_docs SET is_active=0 WHERE document_key='mandatory-core' AND is_mandatory=1 AND version<>?", [version]);
  await target.execute(
    'INSERT IGNORE INTO fb_consent_docs(document_key,version,title,body,is_mandatory,is_active) VALUES (?,?,?,?,1,1)',
    ['mandatory-core', version, 'FutureBridge Privacy Policy & Terms of Service (Beta 2027-01-02)', body]
  );
}

const PEN_SCHEMA = schema.filter(stmt => {
  const m = /CREATE TABLE IF NOT EXISTS\s+([a-z_]+)/i.exec(stmt);
  return m && PEN_TABLES.has(m[1].toLowerCase());
});
const STEN_SCHEMA = schema.filter(stmt => {
  const m = /CREATE TABLE IF NOT EXISTS\s+([a-z_]+)/i.exec(stmt);
  return m && STEN_TABLES.has(m[1].toLowerCase());
});

module.exports = { TABLE_RENAMES, schema, PEN_SCHEMA, STEN_SCHEMA, seedMandatoryConsent, initDb };
