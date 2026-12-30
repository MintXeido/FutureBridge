'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const {
  normalizeUsername,
  hashUsername,
  unifiedUsernameSubject,
  normalizeXuid,
  deriveXuidHashKey,
  hashXuid,
  unifiedXuidSubject,
  serverScopedSubject,
  validId,
  validUuid,
  validPin,
  validPcdName,
  validFbUsername,
  generateFbUsername,
  hashPin,
  verifyPin,
  generateRecoveryCode,
  hashRecoveryCode,
  verifyRecoveryCode,
  generateExportToken,
  hashSecret,
  verifySecret,
  generateApiKey,
  generateAdminPassword,
  PORTAL_COLORS,
  portalColorKey,
  sha256,
  safeTokenEqual,
  hasXuidField,
  stripRawPlayerName
} = require('../api/api/src/identity');

const KEY_A = 'test-hmac-key-alpha-0123456789abcdef';
const KEY_B = 'test-hmac-key-beta-fedcba9876543210';

test('normalizeUsername trims, NFC-normalizes, and lowercases while preserving internal spaces', () => {
  assert.equal(normalizeUsername('  Steve  '), 'steve');
  assert.equal(normalizeUsername('Cool Player'), 'cool player');
  assert.equal(normalizeUsername('e\u0301'), '\u00e9');
  assert.throws(() => normalizeUsername(''), RangeError);
  assert.throws(() => normalizeUsername('   '), RangeError);
  assert.throws(() => normalizeUsername('a'.repeat(81)), RangeError);
  assert.throws(() => normalizeUsername(12345), TypeError);
});

test('hashUsername uses keyed HMAC-SHA-256 and never matches unkeyed SHA-256', () => {
  const h1 = hashUsername('TestPlayer', KEY_A);
  const h2 = hashUsername('  testplayer  ', KEY_A);
  assert.equal(h1, h2);
  assert.match(h1, /^[a-f0-9]{64}$/);

  const unkeyed = createHash('sha256').update('testplayer', 'utf8').digest('hex');
  assert.notEqual(h1, unkeyed);

  const hOtherKey = hashUsername('TestPlayer', KEY_B);
  assert.notEqual(h1, hOtherKey);

  assert.throws(() => hashUsername('TestPlayer', ''), /FB_USERNAME_HASH_KEY/);
  assert.throws(() => hashUsername('TestPlayer', undefined), /FB_USERNAME_HASH_KEY/);
});

test('unifiedUsernameSubject produces server-independent HMAC subject', () => {
  const digest = hashUsername('SameName', KEY_A);
  assert.equal(unifiedUsernameSubject(digest), digest.toLowerCase());
  assert.throws(() => unifiedUsernameSubject('not-a-digest'), RangeError);
});

test('serverScopedSubject isolates same username across servers', () => {
  const digest = hashUsername('SameName', KEY_A);
  const hub = serverScopedSubject('HubServer', digest);
  const survival = serverScopedSubject('SurvivalServer', digest);
  assert.notEqual(hub, survival);
  assert.equal(hub, `HubServer:${digest}`);
  assert.equal(survival, `SurvivalServer:${digest}`);
  assert.throws(() => serverScopedSubject('bad server!', digest), RangeError);
  assert.throws(() => serverScopedSubject('HubServer', 'not-a-digest'), RangeError);
});

test('validId and validUuid enforce expected formats', () => {
  assert.equal(validId('HubServer'), true);
  assert.equal(validId('server_1-test'), true);
  assert.equal(validId('bad id'), false);
  assert.equal(validId(''), false);

  assert.equal(validUuid('7d839e7c-7c37-47b0-9ed0-1fce6e9d07c2'), true);
  assert.equal(validUuid('2535412345678901'), false);
  assert.equal(validUuid('not-a-uuid'), false);
});

test('safeTokenEqual and sha256 work properly', () => {
  assert.equal(safeTokenEqual('secret', 'secret'), true);
  assert.equal(safeTokenEqual('secret', 'secreT'), false);
  assert.equal(safeTokenEqual('short', 'much-longer'), false);
  assert.equal(safeTokenEqual('', ''), false);
  assert.match(sha256('token'), /^[a-f0-9]{64}$/);
});

test('hasXuidField detects xuid case-insensitively', () => {
  assert.equal(hasXuidField({ name: 'a', xuid: '12345' }), true);
  assert.equal(hasXuidField({ name: 'a', XUID: '12345' }), true);
  assert.equal(hasXuidField({ name: 'a', serverId: 'HubServer' }), false);
  assert.equal(hasXuidField(null), false);
});

test('stripRawPlayerName removes raw username keys recursively and case-insensitively without mutating item data', () => {
  const input = {
    sourceServer: 'HubServer',
    playerName: 'RawName',
    displayName: 'RawDisplay',
    username: 'RawUser',
    SourcePlayerName: 'MixedSource',
    XUID: '2535412345678901',
    inventory: [
      {
        slot: 0,
        typeId: 'minecraft:diamond',
        amount: 3,
        meta: {
          PlayerName: 'NestedPlayer',
          owner_name: 'NestedOwner',
          GamerTag: 'NestedTag',
          mc_username: 'NestedMc',
          lore: ['KeepMe']
        }
      }
    ]
  };
  const clean = stripRawPlayerName(input);
  assert.equal('playerName' in clean, false);
  assert.equal('displayName' in clean, false);
  assert.equal('username' in clean, false);
  assert.equal('SourcePlayerName' in clean, false);
  assert.equal('XUID' in clean, false);
  assert.equal(clean.sourceServer, 'HubServer');
  assert.equal(clean.inventory[0].typeId, 'minecraft:diamond');
  assert.equal(clean.inventory[0].amount, 3);
  assert.equal('PlayerName' in clean.inventory[0].meta, false);
  assert.equal('owner_name' in clean.inventory[0].meta, false);
  assert.equal('GamerTag' in clean.inventory[0].meta, false);
  assert.equal('mc_username' in clean.inventory[0].meta, false);
  assert.deepEqual(clean.inventory[0].meta.lore, ['KeepMe']);
});

test('4-digit PIN supports leading zeroes and uses salted scrypt hashing', () => {
  assert.equal(validPin('0123'), true);
  assert.equal(validPin('0000'), true);
  assert.equal(validPin('123'), false);
  assert.equal(validPin('12345'), false);
  assert.equal(validPin('12ab'), false);

  const h1 = hashPin('0123');
  const h2 = hashPin('0123');
  assert.notEqual(h1, h2, 'Salted hashes must differ');
  assert.equal(h1.includes('0123'), false);
  assert.equal(verifyPin('0123', h1), true);
  assert.equal(verifyPin('0124', h1), false);
});

test('recovery codes are random, normalized on verify, and never stored plaintext', () => {
  const c1 = generateRecoveryCode();
  const c2 = generateRecoveryCode();
  assert.match(c1, /^FB-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  assert.notEqual(c1, c2);

  const stored = hashRecoveryCode(c1);
  assert.equal(stored.includes(c1), false);
  assert.equal(verifyRecoveryCode(c1, stored), true);
  assert.equal(verifyRecoveryCode(c1.toLowerCase().replace(/-/g, ''), stored), true);
  assert.equal(verifyRecoveryCode('FB-XXXX-XXXX-XXXX', stored), false);
});

test('validPcdName, validFbUsername, and generateExportToken enforce bounds', () => {
  assert.equal(validPcdName('My Vault'), true);
  assert.equal(validPcdName(''), false);
  assert.equal(validPcdName('x'.repeat(41)), false);

  assert.equal(validFbUsername('mint_xeido.1'), true);
  assert.equal(validFbUsername('ab'), false);
  assert.equal(validFbUsername('bad name'), false);

  const token = generateExportToken();
  assert.ok(token.length >= 32);
});

test('portalColorKey is deterministic and always selects a supported color', () => {
  const c1 = portalColorKey('minecraft:emerald');
  const c2 = portalColorKey('  MINECRAFT:EMERALD  ');
  assert.equal(c1, c2);
  assert.equal(PORTAL_COLORS.includes(c1), true);
});

test('API admin secret hashing, key generation, and password generation work securely', () => {
  const pw = generateAdminPassword();
  assert.equal(pw.length, 16);
  const h1 = hashSecret(pw);
  const h2 = hashSecret(pw);
  assert.notEqual(h1, h2);
  assert.equal(h1.includes(pw), false);
  assert.equal(verifySecret(pw, h1), true);
  assert.equal(verifySecret('wrong-password', h1), false);
  assert.throws(() => hashSecret('short'), RangeError);

  const key = generateApiKey();
  assert.match(key, /^fbk_[a-f0-9]{32}$/);
});

test('generateFbUsername produces valid non-empty Word1Word2 usernames', () => {
  const seen = new Set();
  for (let i = 0; i < 30; i++) {
    const name = generateFbUsername(false);
    assert.equal(validFbUsername(name), true);
    assert.match(name, /^[A-Z][a-z]+[A-Z][a-z]+$/);
    seen.add(name);
  }
  assert.ok(seen.size > 15);
  const suffixed = generateFbUsername(true);
  assert.equal(validFbUsername(suffixed), true);
  assert.match(suffixed, /^[A-Z][a-z]+[A-Z][a-z]+\d{2,3}$/);
});

test('normalizeXuid enforces strict unsigned 64-bit decimal string format', () => {
  assert.equal(normalizeXuid('2535412345678901'), '2535412345678901');
  assert.equal(normalizeXuid('  2535412345678901  '), '2535412345678901');
  assert.equal(normalizeXuid('18446744073709551615'), '18446744073709551615');

  // Rejects JS numbers (IEEE-754 precision loss) and non-strings
  assert.throws(() => normalizeXuid(2535412345678901), TypeError);
  assert.throws(() => normalizeXuid(null), TypeError);
  assert.throws(() => normalizeXuid(undefined), TypeError);

  // Rejects 0, negative, leading zeros, too short, >uint64, hex, non-digits
  assert.throws(() => normalizeXuid('0'), RangeError);
  assert.throws(() => normalizeXuid('-2535412345678901'), RangeError);
  assert.throws(() => normalizeXuid('02535412345678901'), RangeError);
  assert.throws(() => normalizeXuid('1234'), RangeError);
  assert.throws(() => normalizeXuid('18446744073709551616'), RangeError);
  assert.throws(() => normalizeXuid('0x000901f012345678'), RangeError);
  assert.throws(() => normalizeXuid('25354abc12345'), RangeError);
  assert.throws(() => normalizeXuid(''), RangeError);
});

test('hashXuid is domain-separated from hashUsername and supports explicit FB_XUID_HASH_KEY or derived fallback', () => {
  const xuid = '2535412345678901';
  const derived = hashXuid(xuid, KEY_A);
  const explicit = hashXuid(xuid, KEY_A, KEY_B);
  const nameDigest = hashUsername(xuid, KEY_A);

  assert.match(derived, /^[a-f0-9]{64}$/);
  assert.match(explicit, /^[a-f0-9]{64}$/);
  assert.notEqual(derived, nameDigest, 'XUID digest must be domain-separated from username digest');
  assert.notEqual(derived, explicit, 'Explicit FB_XUID_HASH_KEY must produce a distinct digest');
  assert.equal(derived, hashXuid(`  ${xuid}  `, KEY_A, ''));
  assert.equal(unifiedXuidSubject(derived.toUpperCase()), derived);
  assert.throws(() => unifiedXuidSubject('not-a-xuid-digest'), RangeError);
  assert.throws(() => deriveXuidHashKey('', ''), /FB_XUID_HASH_KEY/);
  assert.throws(() => hashXuid(xuid, '', ''), /FB_XUID_HASH_KEY/);
});
