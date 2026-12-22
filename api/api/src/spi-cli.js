'use strict';

// Terminal CLI to inspect, approve, or decline pending S-to-A SPI setup requests (5-minute TTL).
// Usage:
//   node api/src/spi-cli.js list
//   node api/src/spi-cli.js approve <requestId>
//   node api/src/spi-cli.js decline <requestId>

const path = require('node:path');
const { randomBytes, createHash, createCipheriv } = require('node:crypto');
const mysql = require('mysql2/promise');
const { parseProperties } = require('./http-utils');
const { sha256 } = require('./identity');
const { resolveDbConfig } = require('./db');

function encryptToken(token) {
  const hashKey = process.env.FB_USERNAME_HASH_KEY || '';
  if (!hashKey) throw new Error('FB_USERNAME_HASH_KEY environment variable is required to approve requests.');
  const key = createHash('sha256').update(`${hashKey}:fb-export-v1`, 'utf8').digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(String(token), 'utf8'), cipher.final()]);
  return `${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${enc.toString('base64url')}`;
}

async function main() {
  const [cmd = 'list', requestId = ''] = process.argv.slice(2);
  const cfg = parseProperties(path.resolve(__dirname, '../../api.properties'));
  const dbCfg = resolveDbConfig(cfg);
  const pool = mysql.createPool({
    host: dbCfg.host,
    port: dbCfg.port,
    user: dbCfg.user,
    password: dbCfg.password || process.env.MARIADB_PASSWORD || '',
    database: process.env.DB_STEN_NAME || dbCfg.stenDatabase,
    connectionLimit: 2
  });
  try {
    const now = Date.now();
    await pool.execute("DELETE FROM fb_spi_requests WHERE status='pending' AND expires_at_ms<=?", [now]);
    if (cmd === 'list') {
      const [rows] = await pool.query("SELECT request_id, server_id, display_name, server_provider, mc_version, is_home_server, expires_at_ms FROM fb_spi_requests WHERE status='pending' ORDER BY created_at ASC");
      if (!rows.length) { console.log('No pending S-to-A SPI requests.'); return; }
      for (const r of rows) {
        const secs = Math.max(0, Math.ceil((Number(r.expires_at_ms) - now) / 1000));
        console.log(`${r.request_id}  ${r.server_id} (${r.display_name})  provider=${r.server_provider || '-'}  mc=${r.mc_version || '-'}  home=${r.is_home_server ? 'yes' : 'no'}  expiresIn=${secs}s`);
      }
      return;
    }
    if (!requestId) { console.error('Usage: node api/src/spi-cli.js <list|approve|decline> [requestId]'); process.exitCode = 1; return; }
    if (cmd === 'decline') {
      const [del] = await pool.execute('DELETE FROM fb_spi_requests WHERE request_id=?', [requestId]);
      console.log(del.affectedRows ? `Declined and discarded ${requestId}.` : `Request not found: ${requestId}`);
      return;
    }
    if (cmd === 'approve') {
      const [rows] = await pool.execute("SELECT * FROM fb_spi_requests WHERE request_id=? AND status='pending' LIMIT 1", [requestId]);
      if (!rows.length) { console.error(`Pending request not found or expired: ${requestId}`); process.exitCode = 1; return; }
      const r = rows[0];
      const serverToken = randomBytes(32).toString('base64url');
      await pool.execute(
        "INSERT INTO fb_sten_servers(server_id,display_name,status,server_provider,mc_version,auth_token_hash,approval_token_hash,last_seen_at) VALUES (?,?,'registered',?,?,?,NULL,NULL) ON DUPLICATE KEY UPDATE display_name=VALUES(display_name),status='registered',server_provider=COALESCE(VALUES(server_provider),server_provider),mc_version=COALESCE(VALUES(mc_version),mc_version),auth_token_hash=VALUES(auth_token_hash),approval_token_hash=NULL,updated_at=CURRENT_TIMESTAMP(3)",
        [r.server_id, r.display_name, r.server_provider, r.mc_version, sha256(serverToken)]
      );
      const [homeCheck] = await pool.query('SELECT COUNT(*) AS c FROM fb_sten_servers WHERE is_home_server=1');
      if (r.is_home_server || Number(homeCheck[0]?.c || 0) === 0) {
        await pool.query('UPDATE fb_sten_servers SET is_home_server=0');
        await pool.execute('UPDATE fb_sten_servers SET is_home_server=1 WHERE server_id=?', [r.server_id]);
      }
      await pool.execute("UPDATE fb_spi_requests SET status='approved', issued_token_enc=?, resolved_at_ms=? WHERE request_id=?", [encryptToken(serverToken), now, requestId]);
      console.log(`Approved S-to-A request ${requestId} for ${r.server_id}. The Minecraft server will finish enrollment automatically on its next poll.`);
      return;
    }
    console.error(`Unknown command: ${cmd}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main().catch(err => { console.error(err); process.exit(1); });
