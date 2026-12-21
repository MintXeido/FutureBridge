'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseSemver,
  compareVersions,
  buildUpdateResult,
  checkForUpdates
} = require('../api/api/src/updater');

test('parseSemver and compareVersions compare release tags accurately', () => {
  assert.deepEqual(parseSemver('v0.9.10'), [0, 9, 10]);
  assert.equal(compareVersions('0.9.8', 'v0.9.9'), 1);
  assert.equal(compareVersions('0.9.9', 'v0.9.9'), 0);
  assert.equal(compareVersions('0.10.0', 'v0.9.9'), -1);
});

test('buildUpdateResult extracts API/BP/RP/checksum assets and safe update command', () => {
  const res = buildUpdateResult({
    currentVersion: '0.9.8',
    repo: 'MintXeido/FutureBridge',
    release: {
      tag_name: 'v0.9.9',
      html_url: 'https://github.com/MintXeido/FutureBridge/releases/tag/v0.9.9',
      published_at: '2026-12-21T12:00:00Z',
      body: 'Bug fixes and updater',
      assets: [
        { name: 'FutureBridge-API-0.9.9.zip', browser_download_url: 'https://example/api.zip', size: 1234 },
        { name: 'FutureBridge-Addon-1.121926.53.zip', browser_download_url: 'https://example/bp.zip', size: 2345 },
        { name: 'checksums.txt', browser_download_url: 'https://example/checksums.txt', size: 99 }
      ]
    }
  });
  assert.equal(res.status, 'update_available');
  assert.equal(res.updateAvailable, true);
  assert.equal(res.checksumAvailable, true);
  assert.equal(res.packUpdateIncluded, true);
  assert.equal(res.updateCommand, 'sudo /opt/futurebridge/vps/fb-update.sh v0.9.9');
});

test('checkForUpdates handles 404 (no releases yet) gracefully', async () => {
  const res = await checkForUpdates('0.9.9', {
    force: true,
    repo: 'MintXeido/FutureBridge',
    fetchImpl: async () => ({ status: 404, ok: false })
  });
  assert.equal(res.status, 'no_releases');
  assert.equal(res.updateAvailable, false);
});
