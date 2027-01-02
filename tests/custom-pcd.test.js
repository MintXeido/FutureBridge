'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');

const {
  RESERVED_NAMESPACES,
  DEFAULT_CUSTOM_PCD_POLICY,
  POLICY_LIMITS,
  validateNamespace,
  validateEntryKey,
  validateOperationId,
  validateDeliveryMode,
  validateSchemaVersion,
  validateSyncOrigin,
  validateExpectedRevision,
  scanCustomPayload,
  canonicalJsonStringify,
  validateAndCanonicalizePayload,
  normalizeCustomPcdPolicy,
  validateCustomPcdPolicyPatch,
  isNamespaceAllowed,
  createCustomPcdRateLimiter,
  isCustomPcdFeatureActive
} = require('../api/api/src/custom-pcd');

const { sendJson, readJson } = require('../api/api/src/http-utils');

const ROOT = path.resolve(__dirname, '..');

test('custom-pcd: validateNamespace accepts valid and rejects invalid/reserved namespaces', () => {
  assert.deepEqual(validateNamespace('rpg_skills'), { ok: true, value: 'rpg_skills' });
  assert.deepEqual(validateNamespace('a1'), { ok: true, value: 'a1' });
  assert.deepEqual(validateNamespace('a'.padEnd(64, 'z')), { ok: true, value: 'a'.padEnd(64, 'z') });

  // Invalid format
  for (const bad of ['', 'a', '1abc', 'Rpg_Skills', 'rpg skills', 'a'.padEnd(65, 'z'), null, 123, 'ns.dot']) {
    const res = validateNamespace(bad);
    assert.equal(res.ok, false, `expected reject for ${String(bad)}`);
    assert.equal(res.error, 'invalid_namespace');
  }

  // All 20 reserved namespaces blocked
  assert.equal(RESERVED_NAMESPACES.size, 20);
  for (const reserved of RESERVED_NAMESPACES) {
    const res = validateNamespace(reserved);
    assert.equal(res.ok, false, `expected reserved reject for ${reserved}`);
    assert.equal(res.error, reserved === '__proto__' ? 'invalid_namespace' : 'reserved_namespace');
  }
});

test('custom-pcd: validateEntryKey normalizes to canonical lowercase and rejects traversal/prototype keys', () => {
  assert.deepEqual(validateEntryKey('mining_xp'), { ok: true, value: 'mining_xp' });
  assert.deepEqual(validateEntryKey('Quest:1.2-A'), { ok: true, value: 'quest:1.2-a' });
  assert.deepEqual(validateEntryKey('MixedCase_Key'), { ok: true, value: 'mixedcase_key' });

  for (const bad of ['', '..', 'a..b', '.leading', 'a'.repeat(65), 'has space', '__proto__', 'constructor', 'prototype', 'toString', 'valueOf', null]) {
    const res = validateEntryKey(bad);
    assert.equal(res.ok, false, `expected reject for ${String(bad)}`);
    assert.equal(res.error, 'invalid_entry_key');
  }
});

test('custom-pcd: metadata validators enforce strict defaults and ranges', () => {
  assert.equal(validateOperationId('fsync-123_abc').scoped, 'custom:fsync-123_abc');
  assert.equal(validateOperationId('a'.repeat(101)).ok, false);
  assert.equal(validateOperationId('bad id!').ok, false);

  assert.deepEqual(validateDeliveryMode(undefined), { ok: true, value: 'persistent' });
  assert.deepEqual(validateDeliveryMode('consume_once'), { ok: true, value: 'consume_once' });
  assert.equal(validateDeliveryMode('other').ok, false);

  assert.deepEqual(validateSchemaVersion(undefined), { ok: true, value: 1 });
  assert.deepEqual(validateSchemaVersion(65535), { ok: true, value: 65535 });
  assert.equal(validateSchemaVersion(0).ok, false);
  assert.equal(validateSchemaVersion(65536).ok, false);
  assert.equal(validateSchemaVersion(1.5).ok, false);

  assert.deepEqual(validateSyncOrigin(undefined), { ok: true, value: 'script' });
  assert.deepEqual(validateSyncOrigin('fsync'), { ok: true, value: 'fsync' });
  assert.equal(validateSyncOrigin('client').ok, false);

  assert.deepEqual(validateExpectedRevision(undefined), { ok: true, value: undefined });
  assert.deepEqual(validateExpectedRevision(0), { ok: true, value: 0 });
  assert.deepEqual(validateExpectedRevision(3), { ok: true, value: 3 });
  assert.equal(validateExpectedRevision(-1).ok, false);
});

test('custom-pcd: recursive PII, identity, prototype-pollution, depth, and type checks', () => {
  const piiKeys = [
    'xuid', 'player_xuid', 'minecraftXuid', 'xbox-uid',
    'playerName', 'display_name', 'username', 'gamerTag',
    'name_tag', 'minecraft_name', 'mcUsername', 'raw_username',
    'sourceServer', 'claimToken', 'claimOwner'
  ];
  for (const k of piiKeys) {
    assert.equal(scanCustomPayload({ [k]: 'val' }).error, 'pii_field_forbidden', `root ${k}`);
    assert.equal(scanCustomPayload({ nested: { deep: { [k]: 'val' } } }).error, 'pii_field_forbidden', `nested ${k}`);
    assert.equal(scanCustomPayload({ list: [{ [k]: 'val' }] }).error, 'pii_field_forbidden', `array ${k}`);
  }

  const protoPayload = JSON.parse('{"a":{"__proto__":{"polluted":true}}}');
  assert.equal(scanCustomPayload(protoPayload).error, 'prototype_pollution_key');
  assert.equal(scanCustomPayload({ constructor: {} }).error, 'prototype_pollution_key');
  assert.equal(scanCustomPayload({ prototype: {} }).error, 'prototype_pollution_key');

  // Depth 8 passes, depth 9 fails
  let depth8 = 1;
  for (let i = 0; i < 8; i++) depth8 = { n: depth8 };
  assert.equal(scanCustomPayload(depth8).ok, true);
  assert.equal(scanCustomPayload({ n: depth8 }).error, 'payload_depth_exceeded');

  assert.equal(scanCustomPayload(NaN).error, 'invalid_payload_type');
  assert.equal(scanCustomPayload(Infinity).error, 'invalid_payload_type');
  assert.equal(scanCustomPayload(undefined).error, 'invalid_payload_type');
  assert.equal(scanCustomPayload({ fn: () => {} }).error, 'invalid_payload_type');
  assert.equal(validateAndCanonicalizePayload(undefined, 1024).error, 'payload_required');
});

test('custom-pcd: canonicalJsonStringify is deterministic and measures UTF-8 bytes', () => {
  const p1 = validateAndCanonicalizePayload({ b: 1, a: { d: 2, c: 3 } }, 1024);
  const p2 = validateAndCanonicalizePayload({ a: { c: 3, d: 2 }, b: 1 }, 1024);
  assert.equal(p1.ok, true);
  assert.equal(p2.ok, true);
  assert.equal(p1.canonicalJson, '{"a":{"c":3,"d":2},"b":1}');
  assert.equal(p1.canonicalJson, p2.canonicalJson);
  assert.equal(p1.payloadSha256, p2.payloadSha256);

  // Multi-byte UTF-8 sizing
  const emoji = '😀'.repeat(300); // 1200 UTF-8 bytes, 600 JS code units
  const expectedBytes = Buffer.byteLength(canonicalJsonStringify({ s: emoji }), 'utf8');
  assert.equal(validateAndCanonicalizePayload({ s: emoji }, expectedBytes - 1).error, 'payload_too_large');
  assert.equal(validateAndCanonicalizePayload({ s: emoji }, expectedBytes).ok, true);
});

test('custom-pcd: policy normalization, ceiling clamping, overlap rejection, and access check', () => {
  assert.equal(DEFAULT_CUSTOM_PCD_POLICY.enabled, false);
  assert.equal(DEFAULT_CUSTOM_PCD_POLICY.mode, 'allowlist');
  assert.equal(normalizeCustomPcdPolicy(null).enabled, false);

  const res = validateCustomPcdPolicyPatch({
    enabled: true,
    mode: 'allowlist',
    allowedNamespaces: ['ns_beta', 'ns_alpha', 'ns_alpha'],
    blockedNamespaces: [],
    maxEntryBytes: 999999,
    maxEntriesPerNamespace: 0,
    maxNamespacesPerPcd: 999,
    maxTotalBytesPerPcd: 10
  });
  assert.equal(res.ok, true);
  assert.deepEqual(res.policy.allowedNamespaces, ['ns_alpha', 'ns_beta']);
  assert.equal(res.policy.maxEntryBytes, POLICY_LIMITS.maxEntryBytes.max);
  assert.equal(res.policy.maxEntriesPerNamespace, POLICY_LIMITS.maxEntriesPerNamespace.min);
  assert.equal(res.policy.maxNamespacesPerPcd, POLICY_LIMITS.maxNamespacesPerPcd.max);
  assert.equal(res.policy.maxTotalBytesPerPcd, POLICY_LIMITS.maxTotalBytesPerPcd.min);
  assert.equal(res.clamped.length, 4);

  assert.equal(isNamespaceAllowed('ns_alpha', res.policy), true);
  assert.equal(isNamespaceAllowed('ns_gamma', res.policy), false);

  const blocklistRes = validateCustomPcdPolicyPatch({
    mode: 'blocklist',
    allowedNamespaces: [],
    blockedNamespaces: ['ns_blocked']
  }, res.policy);
  assert.equal(blocklistRes.ok, true);
  assert.equal(isNamespaceAllowed('ns_blocked', blocklistRes.policy), false);
  assert.equal(isNamespaceAllowed('ns_other', blocklistRes.policy), true);

  assert.equal(
    validateCustomPcdPolicyPatch({ allowedNamespaces: ['ns_a'], blockedNamespaces: ['ns_a'] }).error,
    'namespace_in_both_lists'
  );
  assert.equal(
    validateCustomPcdPolicyPatch({ allowedNamespaces: ['minecraft'] }).error,
    'reserved_namespace'
  );
});

test('custom-pcd: bounded sliding-window rate limiter isolates keys, returns retryAfter, and caps memory', () => {
  let now = 1_000_000;
  const rl = createCustomPcdRateLimiter({
    windowMs: 60_000,
    maxRequests: 3,
    maxBuckets: 2,
    nowFn: () => now
  });

  assert.equal(rl.consume('srv1', 'p1', 'ns1', 2).allowed, true);
  assert.equal(rl.consume('srv1', 'p1', 'ns1', 1).allowed, true);
  const denied = rl.consume('srv1', 'p1', 'ns1', 1);
  assert.equal(denied.allowed, false);
  assert.ok(denied.retryAfterSeconds >= 1);

  // Separate namespace / server unaffected
  assert.equal(rl.consume('srv1', 'p1', 'ns2', 1).allowed, true);
  assert.equal(rl.size(), 2);

  // Third distinct bucket evicts oldest while staying <= maxBuckets
  assert.equal(rl.consume('srv2', 'p1', 'ns1', 1).allowed, true);
  assert.equal(rl.size(), 2);

  // Window advances -> recovered
  now += 61_000;
  rl.prune(now);
  assert.equal(rl.size(), 0);
  assert.equal(rl.consume('srv1', 'p1', 'ns1', 3).allowed, true);
});

test('custom-pcd: fail-closed dual gate requires both experimental flag and policy enabled', () => {
  assert.equal(isCustomPcdFeatureActive({ customPcdEntries: false }, { enabled: false }), false);
  assert.equal(isCustomPcdFeatureActive({ customPcdEntries: true }, { enabled: false }), false);
  assert.equal(isCustomPcdFeatureActive({ customPcdEntries: false }, { enabled: true }), false);
  assert.equal(isCustomPcdFeatureActive({ customPcdEntries: true }, { enabled: true }), true);
});

test('http-utils: sendJson merges extraHeaders and readJson enforces maxBytes with PAYLOAD_TOO_LARGE', async () => {
  let capturedStatus = 0;
  let capturedHeaders = null;
  let capturedBody = '';
  const mockRes = {
    writeHead(status, headers) {
      capturedStatus = status;
      capturedHeaders = headers;
    },
    end(body) {
      capturedBody = body;
    }
  };
  sendJson(mockRes, 429, { error: 'rate_limited' }, { 'Retry-After': '12' });
  assert.equal(capturedStatus, 429);
  assert.equal(capturedHeaders['Retry-After'], '12');
  assert.deepEqual(JSON.parse(capturedBody), { error: 'rate_limited' });

  const req = Readable.from([JSON.stringify({ x: 'a'.repeat(200) })]);
  req.headers = {};
  req.destroy = () => {};
  await assert.rejects(
    () => readJson(req, { maxBytes: 50 }),
    err => err && err.code === 'PAYLOAD_TOO_LARGE' && err.statusCode === 413
  );
});

test('static contract: Stage 2 server.js, admin-ops.js, and index.php invariants', () => {
  const serverSrc = fs.readFileSync(path.join(ROOT, 'api/api/src/server.js'), 'utf8');
  const adminSrc = fs.readFileSync(path.join(ROOT, 'api/api/src/admin-ops.js'), 'utf8');
  const webSrc = fs.readFileSync(path.join(ROOT, 'web/public/index.php'), 'utf8');

  // Experimental feature flag default OFF
  assert.match(serverSrc, /customPcdEntries:\s*false/);
  // Stage 3 heartbeat entropy seed
  assert.match(serverSrc, /entropySeed:\s*randomBytes\(32\)\.toString\('hex'\)/);
  // Deadlock retry on ER_LOCK_DEADLOCK
  assert.match(serverSrc, /ER_LOCK_DEADLOCK/);
  // Release bypasses dual gate
  assert.match(serverSrc, /!isRelease && !isCustomPcdFeatureActive\(expFeatures, policy\)/);
  // Strict lock DAG order in batch: fb_pcd_ops before fb_pcds before fb_pcd_custom_entries
  const batchIdx = serverSrc.indexOf('// C. POST /v1/chests/:playerId/custom/batch');
  assert.ok(batchIdx > 0);
  const batchSection = serverSrc.slice(batchIdx, batchIdx + 9000);
  const opsLockIdx = batchSection.indexOf('FROM fb_pcd_ops WHERE player_id=? AND operation_id=? FOR UPDATE');
  const pcdLockIdx = batchSection.indexOf('FROM fb_pcds WHERE pcd_id=? FOR UPDATE');
  const customLockIdx = batchSection.indexOf('FROM fb_pcd_custom_entries WHERE pcd_id=? FOR UPDATE');
  assert.ok(opsLockIdx > 0 && pcdLockIdx > opsLockIdx && customLockIdx > pcdLockIdx, 'batch lock DAG order violated');
  // Export omits claim_token/claim_owner
  const exportIdx = serverSrc.indexOf('const [customEntries] = ownExportPcdId');
  assert.ok(exportIdx > 0);
  const exportSnippet = serverSrc.slice(exportIdx, exportIdx + 400);
  assert.ok(!exportSnippet.includes('claim_token') && !exportSnippet.includes('claim_owner'));
  // Admin ops routes & lifecycle hooks
  assert.match(adminSrc, /\/v1\/api-admin\/custom-pcd\/policy/);
  assert.match(adminSrc, /action === 'remove_custom_entry'/);
  assert.match(adminSrc, /action === 'toggle_custom_entry_freeze'/);
  assert.match(adminSrc, /UPDATE fb_pcd_custom_entries SET player_id=\? WHERE player_id=\?/);
  assert.match(adminSrc, /UPDATE fb_pcd_custom_entries SET pcd_id=\? WHERE pcd_id=\?/);
  assert.match(adminSrc, /'fb_pcd_custom_entries','fb_pcd_chest'/);
  // Web dashboard toggle
  assert.match(webSrc, /name="feature" value="customPcdEntries"/);
  assert.ok(!webSrc.includes('new PDO') && !webSrc.includes('mysqli_connect'));
});
