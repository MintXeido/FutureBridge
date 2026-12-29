'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  generatePcdName,
  validatePcdImportPayload,
  validateEntriesImportPayload,
  sha256
} = require('../api/api/src/identity');

test('generatePcdName always produces non-empty valid PCD names', () => {
  for (let i = 0; i < 20; i++) {
    const name = generatePcdName();
    assert.equal(typeof name, 'string');
    assert.ok(name.length >= 6 && name.length <= 40, `unexpected length: ${name}`);
    assert.match(name, /^[A-Za-z]+\d{2}$/);
  }
});

test('validatePcdImportPayload accepts valid checksummed payload and rejects tampering', () => {
  const pcd = { pcdName: 'SolarVault42', sharingEnabled: false, allowOpManagement: true, frozen: false, revision: 3 };
  const entries = [{ kind: 'inventory', sourceServer: 'HubServer', record: { typeId: 'minecraft:diamond', amount: 8, slot: 0 } }];
  const goodChecksum = sha256(JSON.stringify({ pcd, entries }));
  const ok = validatePcdImportPayload({ format: 'futurebridge-pcd-v1', pcd, entries, checksum: goodChecksum });
  assert.equal(ok.ok, true);
  assert.equal(ok.entries.length, 1);

  const tampered = validatePcdImportPayload({
    format: 'futurebridge-pcd-v1',
    pcd,
    entries: [{ kind: 'inventory', sourceServer: 'HubServer', record: { typeId: 'minecraft:diamond', amount: 64, slot: 0 } }],
    checksum: goodChecksum
  });
  assert.equal(tampered.ok, false);
  assert.match(tampered.error, /checksum/i);
});

test('validateEntriesImportPayload rejects corrupted item records', () => {
  const badAmount = validateEntriesImportPayload({ entries: [{ kind: 'inventory', record: { typeId: 'minecraft:stone', amount: 999 } }] });
  assert.equal(badAmount.ok, false);
  const badType = validateEntriesImportPayload({ entries: [{ kind: 'inventory', record: { typeId: 'not_namespaced', amount: 1 } }] });
  assert.equal(badType.ok, false);
  const good = validateEntriesImportPayload({ entries: [{ kind: 'equipment', record: { typeId: 'minecraft:netherite_helmet', amount: 1, slot: 'Head' } }] });
  assert.equal(good.ok, true);
});
