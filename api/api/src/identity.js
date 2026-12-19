'use strict';

const { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } = require('node:crypto');

const UUID_REGEX = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const PIN_REGEX = /^\d{4}$/;
const FB_USERNAME_REGEX = /^[a-zA-Z0-9_.-]{3,32}$/;
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ID_REGEX_CACHE = new Map();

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

function stripRawPlayerName(state) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return state;
  const { playerName, displayName, username, ...rest } = state;
  return rest;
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
  const bytes = randomBytes(12);
  let chars = '';
  for (let i = 0; i < 12; i++) {
    chars += RECOVERY_ALPHABET[bytes[i] % RECOVERY_ALPHABET.length];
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
  const bytes = randomBytes(16);
  let out = '';
  for (let i = 0; i < 16; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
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
  serverScopedSubject,
  validId,
  validUuid,
  validPin,
  validPcdName,
  validFbUsername,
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
