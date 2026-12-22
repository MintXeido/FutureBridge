'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { schema, PEN_SCHEMA, STEN_SCHEMA } = require('../api/api/src/schema');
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
