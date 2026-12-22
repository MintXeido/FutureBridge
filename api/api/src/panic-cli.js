'use strict';
const mysql = require('mysql2/promise');
const { readArchitectureState } = require('./db');

// Usage:
//   node api/src/panic-cli.js panic on|off
//   node api/src/panic-cli.js lockdown on|off
//   node api/src/panic-cli.js status
async function main() {
  const mode = (process.argv[2] || 'status').toLowerCase();
  const state = (process.argv[3] || '').toLowerCase();
  const arch = readArchitectureState();
  const stenDb = process.env.DB_STEN_NAME || arch?.stenDatabase || process.env.DB_NAME || 'futurebridge';
  const pool = mysql.createPool({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    database: stenDb,
    user: process.env.DB_USER || 'futurebridge',
    password: process.env.DB_PASSWORD || ''
  });
  try {
    if (mode === 'status') {
      const [rows] = await pool.execute(
        "SELECT setting_key, value_json FROM fb_settings WHERE setting_key IN ('panic_mode','lockdown_mode','force_auto_if_sync','shared_pcd_enabled','allowlist_enabled')"
      );
      for (const r of rows) console.log(`${r.setting_key}: ${typeof r.value_json === 'string' ? r.value_json : JSON.stringify(r.value_json)}`);
      return;
    }
    if (!['panic', 'lockdown'].includes(mode) || !['on', 'off'].includes(state)) {
      console.error('Usage: node api/src/panic-cli.js [status | panic on|off | lockdown on|off]');
      process.exit(1);
    }
    const enabled = state === 'on';
    const key = mode === 'panic' ? 'panic_mode' : 'lockdown_mode';
    await pool.execute(
      'INSERT INTO fb_settings(setting_key, value_json) VALUES (?, ?) ON DUPLICATE KEY UPDATE value_json=VALUES(value_json)',
      [key, JSON.stringify(enabled)]
    );
    if (mode === 'lockdown' && enabled) {
      for (const sc of ['PDS', 'PCD', 'PPI', 'SPI']) {
        await pool.execute('INSERT INTO fb_freeze_state(scope, frozen) VALUES (?,1) ON DUPLICATE KEY UPDATE frozen=1', [sc]);
      }
      await pool.execute("INSERT INTO fb_settings(setting_key, value_json) VALUES ('force_auto_if_sync','true') ON DUPLICATE KEY UPDATE value_json='true'");
      await pool.execute("INSERT INTO fb_settings(setting_key, value_json) VALUES ('shared_pcd_enabled','false') ON DUPLICATE KEY UPDATE value_json='false'");
      await pool.execute('DELETE FROM fb_onboarding');
      console.log('LOCKDOWN ACTIVATED: all scopes frozen, onboarding cleared, Force Auto IF-Sync ON, Shared PCD OFF.');
    } else if (mode === 'lockdown' && !enabled) {
      for (const sc of ['PDS', 'PCD', 'PPI', 'SPI']) {
        await pool.execute('INSERT INTO fb_freeze_state(scope, frozen) VALUES (?,0) ON DUPLICATE KEY UPDATE frozen=0', [sc]);
      }
      console.log('LOCKDOWN LIFTED: all global freezes cleared. Review policies manually before reopening shared PCDs.');
    } else {
      console.log(`PANIC MODE ${enabled ? 'ENABLED' : 'DISABLED'}.`);
    }
  } finally {
    await pool.end();
  }
}

main().catch(e => { console.error(e.message || e); process.exit(1); });
