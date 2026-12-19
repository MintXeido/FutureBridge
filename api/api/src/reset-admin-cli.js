'use strict';

/**
 * Terminal-only API Admin Credential Manager.
 * Usage (inside futurebridge-api container or on the API host with DB env vars):
 *   node api/src/reset-admin-cli.js --clear
 *   node api/src/reset-admin-cli.js [username] [password]
 */
const mysql = require('mysql2/promise');
const { sha256, hashSecret, generateApiKey, generateAdminPassword } = require('./identity');

async function main() {
  const args = process.argv.slice(2);
  const pool = mysql.createPool({
    host: process.env.MARIADB_HOST || '127.0.0.1',
    port: Number(process.env.MARIADB_PORT || 3306),
    user: process.env.MARIADB_USER,
    password: process.env.MARIADB_PASSWORD,
    database: process.env.MARIADB_DATABASE,
    connectionLimit: 1
  });

  try {
    if (args[0] === '--clear') {
      await pool.query('DELETE FROM fb_api_admin');
      await pool.query('DELETE FROM fb_api_sessions');
      console.log('Cleared fb_api_admin and active sessions. Next in-game My API access will show the Register form.');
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
      [username, sha256(apiKey), apiKeyPrefix, hashSecret(password)]
    );
    await pool.query('DELETE FROM fb_api_sessions');
    console.log('API Admin credentials updated (previous sessions cleared):');
    console.log(`  Username : ${username}`);
    console.log(`  API Key  : ${apiKey}`);
    console.log(`  Password : ${password}`);
  } finally {
    await pool.end();
  }
}

main().catch(err => {
  console.error('reset-admin failed:', err.message);
  process.exit(1);
});
