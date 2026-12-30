'use strict';

const { createHash, createHmac, randomBytes, randomInt, scryptSync, timingSafeEqual } = require('node:crypto');

const UUID_REGEX = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const PIN_REGEX = /^\d{4}$/;
const FB_USERNAME_REGEX = /^[a-zA-Z0-9_.-]{3,32}$/;
const XUID_DECIMAL_REGEX = /^[1-9]\d{4,19}$/;
const MAX_UINT64 = 18446744073709551615n;
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ID_REGEX_CACHE = new Map();

function normalizeXuid(rawXuid) {
  if (typeof rawXuid !== 'string') {
    throw new TypeError('XUID must be a string');
  }
  const trimmed = rawXuid.trim();
  if (!XUID_DECIMAL_REGEX.test(trimmed)) {
    throw new RangeError('Invalid Bedrock XUID format');
  }
  const val = BigInt(trimmed);
  if (val < 1n || val > MAX_UINT64) {
    throw new RangeError('XUID must be within unsigned 64-bit integer range');
  }
  return trimmed;
}

function deriveXuidHashKey(usernameHashKey, xuidHashKey = '') {
  if (typeof xuidHashKey === 'string' && xuidHashKey.trim()) {
    return Buffer.from(xuidHashKey.trim(), 'utf8');
  }
  if (typeof usernameHashKey !== 'string' || !usernameHashKey.trim()) {
    throw new Error('FB_XUID_HASH_KEY or FB_USERNAME_HASH_KEY is required for XUID HMAC hashing');
  }
  return createHmac('sha256', usernameHashKey)
    .update('fb-key-derive:minecraft-xuid-hmac:v1', 'utf8')
    .digest();
}

function hashXuid(rawXuid, usernameHashKey, xuidHashKey = '') {
  const normalized = normalizeXuid(rawXuid);
  const effectiveKey = deriveXuidHashKey(usernameHashKey, xuidHashKey);
  return createHmac('sha256', effectiveKey)
    .update(`minecraft-xuid-v1:${normalized}`, 'utf8')
    .digest('hex');
}

function unifiedXuidSubject(xuidHash) {
  if (typeof xuidHash !== 'string' || !/^[a-f0-9]{64}$/i.test(xuidHash)) {
    throw new RangeError('Invalid XUID HMAC digest');
  }
  return xuidHash.toLowerCase();
}

function normalizeUsername(name) {
  if (typeof name !== 'string') {
    throw new TypeError('Username must be a string');
  }
  const normalized = name.normalize('NFC').trim().toLowerCase();
  if (!normalized || normalized.length > 80) {
    throw new RangeError('Username must be 1-80 characters after trimming');
  }
  return normalized;
}

function hashUsername(name, key) {
  if (typeof key !== 'string' || !key.trim()) {
    throw new Error('FB_USERNAME_HASH_KEY is required for username HMAC hashing');
  }
  const normalized = normalizeUsername(name);
  return createHmac('sha256', key).update(normalized, 'utf8').digest('hex');
}

function unifiedUsernameSubject(usernameHash) {
  if (typeof usernameHash !== 'string' || !/^[a-f0-9]{64}$/i.test(usernameHash)) {
    throw new RangeError('Invalid username HMAC digest');
  }
  return usernameHash.toLowerCase();
}

function serverScopedSubject(serverId, usernameHash) {
  if (!validId(serverId, 80)) {
    throw new RangeError('Invalid serverId for scoped subject');
  }
  return `${serverId}:${unifiedUsernameSubject(usernameHash)}`;
}

function validId(value, max = 80) {
  if (typeof value !== 'string') return false;
  let regex = ID_REGEX_CACHE.get(max);
  if (!regex) {
    regex = new RegExp(`^[a-zA-Z0-9_-]{1,${max}}$`);
    ID_REGEX_CACHE.set(max, regex);
  }
  return regex.test(value);
}

function validUuid(value) {
  return typeof value === 'string' && UUID_REGEX.test(value);
}

function sha256(value) {
  return createHash('sha256').update(String(value), 'utf8').digest('hex');
}

function safeTokenEqual(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string' || !expected) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

function hasXuidField(obj) {
  if (!obj || typeof obj !== 'object') return false;
  return Object.keys(obj).some(key => key.toLowerCase() === 'xuid');
}

const PROHIBITED_RAW_IDENTITY_KEYS = new Set([
  'playername',
  'player_name',
  'displayname',
  'display_name',
  'username',
  'user_name',
  'mcusername',
  'mc_username',
  'minecraftusername',
  'minecraft_username',
  'gamertag',
  'gamer_tag',
  'rawusername',
  'raw_username',
  'rawplayername',
  'raw_player_name',
  'ownername',
  'owner_name',
  'sourceplayername',
  'source_player_name',
  'xuid'
]);

function stripRawPlayerName(value, depth = 0) {
  if (value === null || value === undefined || typeof value !== 'object' || depth > 20) return value;
  if (Array.isArray(value)) {
    return value.map(item => stripRawPlayerName(item, depth + 1));
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (PROHIBITED_RAW_IDENTITY_KEYS.has(k.toLowerCase())) continue;
    out[k] = stripRawPlayerName(v, depth + 1);
  }
  return out;
}

function validPin(pin) {
  return typeof pin === 'string' && PIN_REGEX.test(pin);
}

function validPcdName(name) {
  return typeof name === 'string' && name.trim().length >= 1 && name.trim().length <= 40;
}

function validFbUsername(name) {
  return typeof name === 'string' && FB_USERNAME_REGEX.test(name.trim());
}

function hashPin(pin) {
  if (!validPin(pin)) throw new RangeError('PIN must be exactly 4 numeric digits');
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(pin, salt, 32).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPin(pin, stored) {
  if (!validPin(pin) || typeof stored !== 'string') return false;
  const sep = stored.indexOf(':');
  if (sep < 1) return false;
  const salt = stored.slice(0, sep);
  const expected = stored.slice(sep + 1);
  if (!salt || !/^[a-f0-9]{64}$/i.test(expected)) return false;
  const actual = scryptSync(pin, salt, 32).toString('hex');
  return safeTokenEqual(actual, expected.toLowerCase());
}

function normalizeRecoveryCode(code) {
  if (typeof code !== 'string') return '';
  return code.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function generateRecoveryCode() {
  let chars = '';
  for (let i = 0; i < 12; i++) {
    chars += RECOVERY_ALPHABET[randomInt(0, RECOVERY_ALPHABET.length)];
  }
  return `FB-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

function hashRecoveryCode(code) {
  const normalized = normalizeRecoveryCode(code);
  if (!normalized || normalized.length < 8) throw new RangeError('Invalid recovery code');
  const salt = randomBytes(16).toString('hex');
  const digest = createHash('sha256').update(`${salt}:${normalized}`, 'utf8').digest('hex');
  return `${salt}:${digest}`;
}

function verifyRecoveryCode(code, stored) {
  const normalized = normalizeRecoveryCode(code);
  if (!normalized || typeof stored !== 'string') return false;
  const sep = stored.indexOf(':');
  if (sep < 1) return false;
  const salt = stored.slice(0, sep);
  const expected = stored.slice(sep + 1);
  if (!salt || !/^[a-f0-9]{64}$/i.test(expected)) return false;
  const actual = createHash('sha256').update(`${salt}:${normalized}`, 'utf8').digest('hex');
  return safeTokenEqual(actual, expected.toLowerCase());
}

function generateExportToken() {
  return randomBytes(32).toString('base64url');
}

function hashSecret(secret) {
  if (typeof secret !== 'string' || secret.length < 6) {
    throw new RangeError('Secret must be at least 6 characters');
  }
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(secret, salt, 32).toString('hex');
  return `${salt}:${derived}`;
}

function verifySecret(secret, stored) {
  if (typeof secret !== 'string' || !secret || typeof stored !== 'string') return false;
  const sep = stored.indexOf(':');
  if (sep < 1) return false;
  const salt = stored.slice(0, sep);
  const expected = stored.slice(sep + 1);
  if (!salt || !/^[a-f0-9]{64}$/i.test(expected)) return false;
  const actual = scryptSync(secret, salt, 32).toString('hex');
  return safeTokenEqual(actual, expected.toLowerCase());
}

function generateApiKey() {
  return `fbk_${randomBytes(16).toString('hex')}`;
}

function generateAdminPassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  let out = '';
  for (let i = 0; i < 16; i++) out += alphabet[randomInt(0, alphabet.length)];
  return out;
}

const FB_WORD1 = [
  'Red', 'Blue', 'Slime', 'Golden', 'Frost', 'Moss', 'Copper', 'Amber',
  'Star', 'Cloud', 'Ender', 'Oak', 'Pixel', 'Quartz', 'Coral', 'Lunar',
  'Solar', 'Swift', 'Mint', 'Cobalt', 'Crimson', 'Shadow', 'Emerald', 'Honey',
  'Iron', 'Crystal', 'River', 'Storm', 'Cinder', 'Breeze', 'Echo', 'Pine',
  'Sage', 'Pearl', 'Blaze', 'Dusk', 'Dawn', 'Nova', 'Maple', 'Berry',
  'Velvet', 'Silver', 'Spark', 'Lapis', 'Spruce', 'Cedar', 'Meadow', 'Bright'
];
const FB_WORD2 = [
  'Bunny', 'Donut', 'Fox', 'Panda', 'Wolf', 'Bee', 'Axolotl', 'Otter',
  'Hawk', 'Cat', 'Bear', 'Frog', 'Turtle', 'Comet', 'Acorn', 'Waffle',
  'Muffin', 'Mango', 'Peach', 'Pebble', 'Lantern', 'Compass', 'Beacon', 'Feather',
  'Sprout', 'Drift', 'Badger', 'Robin', 'Finch', 'Loom', 'Flint', 'Petal',
  'Nectar', 'Crumb', 'Toast', 'Biscuit', 'Pretzel', 'Noodle', 'Pudding', 'Cookie',
  'Cherry', 'Melon', 'Clover', 'Fern', 'Puffin', 'Quail', 'Gecko', 'Bramble'
];

function generateFbUsername(withSuffix = false) {
  const w1 = FB_WORD1[randomInt(0, FB_WORD1.length)];
  const w2 = FB_WORD2[randomInt(0, FB_WORD2.length)];
  if (!withSuffix) return `${w1}${w2}`;
  const num = randomInt(10, 1000);
  return `${w1}${w2}${num}`.slice(0, 32);
}

const PCD_ADJECTIVES = [
  'Solar', 'Lunar', 'Quartz', 'Mossy', 'Cobalt', 'Amber', 'Velvet', 'Silver',
  'Cloud', 'Frost', 'Crimson', 'Emerald', 'Starlight', 'Azure', 'Echo', 'Nova',
  'Golden', 'Cedar', 'Coral', 'Misty', 'Breezy', 'Copper', 'Pearl', 'Bright'
];
const PCD_NOUNS = [
  'Vault', 'Cloud', 'Archive', 'Cache', 'Crate', 'Satchel', 'Chest', 'Locker',
  'Harbor', 'Keep', 'Sanctum', 'Pocket', 'Coffer', 'Depot', 'Stash', 'Haven'
];

function generatePcdName() {
  const adj = PCD_ADJECTIVES[randomInt(0, PCD_ADJECTIVES.length)];
  const noun = PCD_NOUNS[randomInt(0, PCD_NOUNS.length)];
  const num = randomInt(10, 100);
  return `${adj}${noun}${num}`.slice(0, 40);
}

function validateItemRecordForImport(rec, idx = 0, depth = 0) {
  if (depth > 4) return { ok: false, error: `Entry #${idx}: container nesting exceeds max depth (4)` };
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
    return { ok: false, error: `Entry #${idx}: item record must be an object` };
  }
  if (typeof rec.typeId !== 'string' || !/^[a-z0-9_.-]+:[a-z0-9_./-]+$/i.test(rec.typeId)) {
    return { ok: false, error: `Entry #${idx}: invalid or missing typeId` };
  }
  if (!Number.isInteger(rec.amount) || rec.amount < 1 || rec.amount > 64) {
    return { ok: false, error: `Entry #${idx}: amount must be an integer 1..64` };
  }
  if (rec.slot !== undefined && rec.slot !== null) {
    const validNum = Number.isInteger(rec.slot) && rec.slot >= 0 && rec.slot <= 53;
    const validEquip = typeof rec.slot === 'string' && ['Head', 'Chest', 'Legs', 'Feet', 'Offhand'].includes(rec.slot);
    if (!validNum && !validEquip) {
      return { ok: false, error: `Entry #${idx}: invalid slot reference` };
    }
  }
  if (rec.state !== undefined) {
    if (!rec.state || typeof rec.state !== 'object' || Array.isArray(rec.state)) {
      return { ok: false, error: `Entry #${idx}: state must be an object` };
    }
    if (rec.state.container && Array.isArray(rec.state.container.items)) {
      for (let i = 0; i < rec.state.container.items.length; i++) {
        const sub = validateItemRecordForImport(rec.state.container.items[i], `${idx}.${i}`, depth + 1);
        if (!sub.ok) return sub;
      }
    }
    if (rec.state.enchantments !== undefined && !Array.isArray(rec.state.enchantments)) {
      return { ok: false, error: `Entry #${idx}: enchantments must be an array` };
    }
  }
  return { ok: true };
}

function validateEntriesImportPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, error: 'Root JSON must be an object' };
  }
  const entries = Array.isArray(payload.entries) ? payload.entries : (Array.isArray(payload) ? payload : null);
  if (!entries) return { ok: false, error: 'Expected an "entries" array' };
  if (entries.length > 500) return { ok: false, error: 'Too many entries (max 500 per import)' };
  if (payload.checksum && typeof payload.checksum === 'string') {
    const computed = sha256(JSON.stringify(entries));
    if (!safeTokenEqual(payload.checksum, computed)) {
      return { ok: false, error: 'Checksum mismatch — file appears corrupted or modified' };
    }
  }
  const normalized = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (!e || typeof e !== 'object') return { ok: false, error: `Entry #${i}: must be an object` };
    const kind = e.kind === 'equipment' || e.item_kind === 'equipment' ? 'equipment' : 'inventory';
    const rec = e.record && typeof e.record === 'object' ? e.record : (e.itemRecord && typeof e.itemRecord === 'object' ? e.itemRecord : e);
    const v = validateItemRecordForImport(rec, i);
    if (!v.ok) return v;
    normalized.push({
      kind,
      sourceServer: typeof e.sourceServer === 'string' && e.sourceServer.trim() ? e.sourceServer.trim().slice(0, 80) : 'import',
      record: stripRawPlayerName(rec)
    });
  }
  return { ok: true, entries: normalized };
}

function validatePcdImportPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, error: 'Root JSON must be an object' };
  }
  if (!payload.pcd || typeof payload.pcd !== 'object') {
    return { ok: false, error: 'Missing "pcd" metadata object' };
  }
  if (payload.format && payload.format !== 'futurebridge-pcd-v1') {
    return { ok: false, error: `Unsupported format "${String(payload.format)}" (expected futurebridge-pcd-v1)` };
  }
  if (payload.checksum && typeof payload.checksum === 'string') {
    const computed = sha256(JSON.stringify({ pcd: payload.pcd, entries: payload.entries || [] }));
    if (!safeTokenEqual(payload.checksum, computed)) {
      return { ok: false, error: 'Checksum mismatch — PCD backup appears corrupted or tampered with' };
    }
  }
  const entriesCheck = validateEntriesImportPayload({ entries: payload.entries || [] });
  if (!entriesCheck.ok) return entriesCheck;
  const rawName = typeof payload.pcd.pcdName === 'string' ? payload.pcd.pcdName.trim() : '';
  const pcdName = validPcdName(rawName) ? rawName : generatePcdName();
  return {
    ok: true,
    pcd: {
      pcdName,
      sharingEnabled: !!payload.pcd.sharingEnabled,
      allowOpManagement: payload.pcd.allowOpManagement !== false,
      frozen: !!payload.pcd.frozen,
      revision: Number.isInteger(payload.pcd.revision) && payload.pcd.revision >= 0 ? payload.pcd.revision : 0
    },
    entries: entriesCheck.entries
  };
}

const PORTAL_COLORS = ['cyan', 'emerald', 'amber', 'rose', 'violet', 'azure'];
function portalColorKey(patternKey) {
  const hash = createHash('sha256').update(String(patternKey).trim().toLowerCase(), 'utf8').digest();
  return PORTAL_COLORS[hash[0] % PORTAL_COLORS.length];
}

module.exports = {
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
  generatePcdName,
  validateItemRecordForImport,
  validateEntriesImportPayload,
  validatePcdImportPayload,
  hashPin,
  verifyPin,
  normalizeRecoveryCode,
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
};
