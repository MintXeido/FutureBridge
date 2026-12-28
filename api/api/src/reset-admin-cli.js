'use strict';

/**
 * Terminal-only API Admin Credential Manager.
 * Usage (inside futurebridge-api container or on the API host with DB env vars):
 *   node api/src/reset-admin-cli.js --clear
 *   node api/src/reset-admin-cli.js [username] [password]
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const mysql = require('mysql2/promise');
const { hashSecret, generateApiKey, generateAdminPassword } = require('./identity');
const { readArchitectureState, clearArchitectureState } = require('./db');

async function main() {
  const args = process.argv.slice(2);
  const arch = readArchitectureState();
  const stenDb = process.env.DB_STEN_NAME || arch?.stenDatabase || process.env.MARIADB_DATABASE || process.env.DB_NAME || 'futurebridge';
  const pool = mysql.createPool({
    host: process.env.MARIADB_HOST || process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.MARIADB_PORT || process.env.DB_PORT || 3306),
    user: process.env.MARIADB_USER || process.env.DB_USER,
    password: process.env.MARIADB_PASSWORD || process.env.DB_PASSWORD,
    database: stenDb,
    connectionLimit: 1
  });

  try {
    if (args[0] === '--clear' || args[0] === '--unlock-architecture') {
      await pool.query('DELETE FROM fb_api_admin');
      await pool.query('DELETE FROM fb_api_sessions');
      if (args[0] === '--unlock-architecture') {
        await pool.query("DELETE FROM fb_settings WHERE setting_key='architecture_mode'");
        clearArchitectureState();
        console.log('Cleared fb_api_admin, sessions, and architecture lock. Next /setup lets you choose Communal or Individual.');
        return;
      }
      console.log('Cleared fb_api_admin and active sessions. Next /setup or My API access will show registration.');
      return;
    }

    const username = (args[0] || 'admin').trim();
    const password = (args[1] || generateAdminPassword()).trim();
    if (!/^[A-Za-z0-9_.-]{3,64}$/.test(username)) {
      throw new Error('Username must be 3-64 chars (letters, numbers, _, ., -).');
    }
    if (password.length < 8 || password.length > 128) {
      throw new Error('Password must be 8-128 characters.');
    }

    const apiKey = generateApiKey();
    const apiKeyPrefix = `${apiKey.slice(0, 10)}...`;
    await pool.execute(
      `INSERT INTO fb_api_admin(singleton_id, api_username, api_key_hash, api_key_prefix, password_hash)
       VALUES (1,?,?,?,?)
       ON DUPLICATE KEY UPDATE
         api_username=VALUES(api_username),
         api_key_hash=VALUES(api_key_hash),
         api_key_prefix=VALUES(api_key_prefix),
         password_hash=VALUES(password_hash)`,
      [username, hashSecret(apiKey), apiKeyPrefix, hashSecret(password)]
    );
    await pool.query('DELETE FROM fb_api_sessions');
    const secretDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-admin-'));
    fs.chmodSync(secretDir, 0o700);
    const outFile = path.join(secretDir, 'credentials.txt');
    fs.writeFileSync(
      outFile,
      `Username: ${username}\nAPI Key: ${apiKey}\nPassword: ${password}\n`,
      { mode: 0o600 }
    );
    console.log('API Admin credentials updated (previous sessions cleared).');
    console.log(`One-time credentials saved with 0600 permissions to: ${outFile}`);
    console.log(`Read the file, store the credentials in your password manager, and delete it immediately (rm -rf ${secretDir}).`);
  } finally {
    await pool.end();
  }
}

main().catch(err => {
  console.error('reset-admin failed:', err.message);
  process.exit(1);
});
