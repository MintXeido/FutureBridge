'use strict';

const { normalizeUsername, normalizeXuid, hashUsername, hashXuid } = require('./identity');

const MC_API_ORIGIN = 'https://mc-api.io';
const DEFAULT_TIMEOUT_MS = 3000;
const MIN_TIMEOUT_MS = 500;
const MAX_TIMEOUT_MS = 8000;
const DEFAULT_POSITIVE_TTL_MS = 10 * 60 * 1000;
const DEFAULT_NEGATIVE_TTL_MS = 2 * 60 * 1000;
const DEFAULT_MAX_CACHE_ENTRIES = 5000;
const MAX_RESPONSE_BYTES = 8192;
const DEFAULT_CIRCUIT_FAILURE_THRESHOLD = 3;
const DEFAULT_CIRCUIT_COOLDOWN_MS = 30 * 1000;
const MAX_RETRY_AFTER_SECONDS = 60;
const BEDROCK_UUID_REGEX = /^00000000-0000-0000-([0-9a-f]{4})-([0-9a-f]{12})$/i;
const DISALLOWED_GAMERTAG_CHARS = /[\x00-\x1f\x7f/\\?#%]/;

function clampTimeoutMs(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return DEFAULT_TIMEOUT_MS;
  return Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Math.floor(parsed)));
}

function sanitizeGamertagForLookup(rawName) {
  if (typeof rawName !== 'string') return null;
  const trimmed = rawName.trim();
  if (!trimmed || trimmed.length > 32) return null;
  if (trimmed === '.' || trimmed === '..') return null;
  if (DISALLOWED_GAMERTAG_CHARS.test(trimmed)) return null;
  return trimmed;
}

function parseRetryAfterSeconds(headerValue) {
  if (typeof headerValue !== 'string' || !headerValue.trim()) return 30;
  const parsed = Number.parseInt(headerValue.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 30;
  return Math.min(MAX_RETRY_AFTER_SECONDS, parsed);
}

async function readBoundedText(response, maxBytes = MAX_RESPONSE_BYTES) {
  if (response && response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const buf = Buffer.isBuffer(value) ? value : Buffer.from(value);
        total += buf.byteLength;
        if (total > maxBytes) {
          try { await reader.cancel(); } catch {}
          return { ok: false, reason: 'response_too_large' };
        }
        chunks.push(buf);
      }
      return { ok: true, text: Buffer.concat(chunks, total).toString('utf8') };
    } finally {
      try { reader.releaseLock(); } catch {}
    }
  }
  if (response && typeof response.arrayBuffer === 'function') {
    const ab = await response.arrayBuffer();
    if (ab.byteLength > maxBytes) return { ok: false, reason: 'response_too_large' };
    return { ok: true, text: Buffer.from(ab).toString('utf8') };
  }
  if (response && typeof response.text === 'function') {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) return { ok: false, reason: 'response_too_large' };
    return { ok: true, text };
  }
  return { ok: false, reason: 'unreadable_response' };
}

function parseBedrockLookupPayload(body, expectedGamertag) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, reason: 'invalid_payload' };
  }
  if (typeof body.xuid !== 'string') {
    return { ok: false, reason: 'missing_xuid' };
  }
  let normalizedXuid;
  try {
    normalizedXuid = normalizeXuid(body.xuid);
  } catch {
    return { ok: false, reason: 'invalid_xuid' };
  }
  if (typeof body.uuid === 'string') {
    const match = BEDROCK_UUID_REGEX.exec(body.uuid.trim());
    if (!match) return { ok: false, reason: 'invalid_bedrock_uuid' };
    const uuidXuid = BigInt(`0x${match[1]}${match[2]}`);
    if (uuidXuid !== BigInt(normalizedXuid)) {
      return { ok: false, reason: 'uuid_xuid_mismatch' };
    }
  }
  if (typeof body.name === 'string' && body.name.trim()) {
    try {
      if (normalizeUsername(body.name) !== normalizeUsername(expectedGamertag)) {
        return { ok: false, reason: 'name_mismatch' };
      }
    } catch {
      return { ok: false, reason: 'name_mismatch' };
    }
  }
  return { ok: true, normalizedXuid };
}

function resolveLookupEnabledFlag(rawFlag, apiKey) {
  if (typeof rawFlag === 'boolean') return rawFlag;
  const normalized = String(rawFlag ?? '').trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') return true;
  if (normalized === 'false' || normalized === '0') return false;
  return Boolean(typeof apiKey === 'string' && apiKey.trim());
}

function createMcApiClient(options = {}) {
  const apiKey = typeof options.apiKey === 'string' ? options.apiKey.trim() : '';
  const enabled = resolveLookupEnabledFlag(options.enabled, apiKey);
  const timeoutMs = clampTimeoutMs(options.timeoutMs);
  const positiveTtlMs = Number.isFinite(Number(options.positiveTtlMs)) && Number(options.positiveTtlMs) > 0
    ? Number(options.positiveTtlMs)
    : DEFAULT_POSITIVE_TTL_MS;
  const negativeTtlMs = Number.isFinite(Number(options.negativeTtlMs)) && Number(options.negativeTtlMs) > 0
    ? Number(options.negativeTtlMs)
    : DEFAULT_NEGATIVE_TTL_MS;
  const maxCacheEntries = Number.isInteger(options.maxCacheEntries) && options.maxCacheEntries > 0
    ? options.maxCacheEntries
    : DEFAULT_MAX_CACHE_ENTRIES;
  const circuitFailureThreshold = Number.isInteger(options.circuitFailureThreshold) && options.circuitFailureThreshold > 0
    ? options.circuitFailureThreshold
    : DEFAULT_CIRCUIT_FAILURE_THRESHOLD;
  const circuitCooldownMs = Number.isFinite(Number(options.circuitCooldownMs)) && Number(options.circuitCooldownMs) > 0
    ? Number(options.circuitCooldownMs)
    : DEFAULT_CIRCUIT_COOLDOWN_MS;

  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const nowFn = typeof options.nowFn === 'function' ? options.nowFn : () => Date.now();
  const logger = options.logger || console;

  const hashUsernameFn = typeof options.hashUsernameFn === 'function'
    ? options.hashUsernameFn
    : (name) => hashUsername(name, options.usernameHashKey);
  const hashXuidFn = typeof options.hashXuidFn === 'function'
    ? options.hashXuidFn
    : (rawXuid) => hashXuid(rawXuid, options.usernameHashKey, options.xuidHashKey);

  // Bounded LRU TTL cache keyed strictly by usernameHash (HMAC digest), storing ONLY xuidHash (never raw XUID or gamertag).
  const cache = new Map();
  const inFlight = new Map();
  let consecutiveFailures = 0;
  let circuitOpenUntilMs = 0;

  function getCached(cacheKey, now) {
    const entry = cache.get(cacheKey);
    if (!entry) return null;
    if (entry.expiresAtMs <= now) {
      cache.delete(cacheKey);
      return null;
    }
    // Refresh recency for LRU eviction.
    cache.delete(cacheKey);
    cache.set(cacheKey, entry);
    return entry;
  }

  function setCached(cacheKey, entry) {
    if (cache.has(cacheKey)) {
      cache.delete(cacheKey);
    } else if (cache.size >= maxCacheEntries) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) cache.delete(oldestKey);
    }
    cache.set(cacheKey, entry);
  }

  function recordTransientFailure(now) {
    consecutiveFailures += 1;
    if (consecutiveFailures >= circuitFailureThreshold) {
      circuitOpenUntilMs = now + circuitCooldownMs;
      consecutiveFailures = 0;
    }
  }

  async function executeUpstreamLookup(trimmedName, cacheKey) {
    const startMs = nowFn();
    if (startMs < circuitOpenUntilMs) {
      return { status: 'unavailable', reason: 'circuit_open' };
    }
    if (typeof fetchImpl !== 'function') {
      return { status: 'unavailable', reason: 'fetch_unavailable' };
    }

    const url = `${MC_API_ORIGIN}/uuid/${encodeURIComponent(trimmedName)}/BEDROCK`;
    const headers = { Accept: 'application/json' };
    if (apiKey) headers['X-API-Key'] = apiKey;

    let response;
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch {
      const now = nowFn();
      recordTransientFailure(now);
      logger.warn?.(`[PEN/XUID] mc-api.io lookup failed (network/timeout, latencyMs=${Math.max(0, now - startMs)})`);
      return { status: 'unavailable', reason: 'network_error' };
    }

    const now = nowFn();
    const latencyMs = Math.max(0, now - startMs);
    const status = Number(response?.status || 0);

    if (status === 404) {
      consecutiveFailures = 0;
      setCached(cacheKey, { status: 'not_found', expiresAtMs: now + negativeTtlMs });
      logger.log?.(`[PEN/XUID] mc-api.io lookup status=404 cache=miss latencyMs=${latencyMs}`);
      return { status: 'not_found' };
    }

    if (status === 429) {
      const retryAfterSec = parseRetryAfterSeconds(response.headers?.get?.('retry-after'));
      circuitOpenUntilMs = now + retryAfterSec * 1000;
      logger.warn?.(`[PEN/XUID] mc-api.io lookup status=429 retryAfterSec=${retryAfterSec} latencyMs=${latencyMs}`);
      return { status: 'unavailable', reason: 'rate_limited' };
    }

    if (status >= 500 || status < 200 || status >= 300) {
      if (status >= 500 || status === 0) recordTransientFailure(now);
      logger.warn?.(`[PEN/XUID] mc-api.io lookup status=${status} latencyMs=${latencyMs}`);
      return { status: 'unavailable', reason: `http_${status}` };
    }

    const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase();
    if (!contentType.startsWith('application/json')) {
      recordTransientFailure(now);
      logger.warn?.(`[PEN/XUID] mc-api.io lookup rejected non-JSON content-type status=${status} latencyMs=${latencyMs}`);
      return { status: 'unavailable', reason: 'invalid_content_type' };
    }

    const bodyRead = await readBoundedText(response, MAX_RESPONSE_BYTES);
    if (!bodyRead.ok) {
      recordTransientFailure(now);
      logger.warn?.(`[PEN/XUID] mc-api.io lookup rejected body (${bodyRead.reason}) status=${status} latencyMs=${latencyMs}`);
      return { status: 'unavailable', reason: bodyRead.reason };
    }

    let parsed;
    try {
      parsed = JSON.parse(bodyRead.text);
    } catch {
      recordTransientFailure(now);
      logger.warn?.(`[PEN/XUID] mc-api.io lookup invalid JSON status=${status} latencyMs=${latencyMs}`);
      return { status: 'unavailable', reason: 'invalid_json' };
    }

    const validated = parseBedrockLookupPayload(parsed, trimmedName);
    if (!validated.ok) {
      logger.warn?.(`[PEN/XUID] mc-api.io lookup rejected payload (${validated.reason}) status=${status} latencyMs=${latencyMs}`);
      return { status: 'unavailable', reason: validated.reason };
    }

    consecutiveFailures = 0;
    const xuidHash = hashXuidFn(validated.normalizedXuid);
    setCached(cacheKey, { status: 'found', xuidHash, expiresAtMs: now + positiveTtlMs });
    logger.log?.(`[PEN/XUID] mc-api.io lookup status=200 cache=miss latencyMs=${latencyMs}`);
    return { status: 'found', xuidHash };
  }

  async function resolveXuidHash(gamertag, precomputedUsernameHash = null) {
    if (!enabled) {
      return { status: 'disabled' };
    }

    const trimmedName = sanitizeGamertagForLookup(gamertag);
    if (!trimmedName) {
      return { status: 'not_found' };
    }

    const cacheKey = precomputedUsernameHash || hashUsernameFn(trimmedName);
    const now = nowFn();
    const cached = getCached(cacheKey, now);
    if (cached) {
      logger.log?.(`[PEN/XUID] mc-api.io lookup status=${cached.status} cache=hit`);
      return cached.status === 'found'
        ? { status: 'found', xuidHash: cached.xuidHash }
        : { status: 'not_found' };
    }

    const existingFlight = inFlight.get(cacheKey);
    if (existingFlight) {
      return existingFlight;
    }

    const promise = executeUpstreamLookup(trimmedName, cacheKey).finally(() => {
      inFlight.delete(cacheKey);
    });
    inFlight.set(cacheKey, promise);
    return promise;
  }

  return {
    enabled,
    apiKeyConfigured: Boolean(apiKey),
    timeoutMs,
    resolveXuidHash,
    _inspectCacheForTest: () => cache
  };
}

module.exports = {
  MC_API_ORIGIN,
  MAX_RESPONSE_BYTES,
  clampTimeoutMs,
  sanitizeGamertagForLookup,
  parseBedrockLookupPayload,
  resolveLookupEnabledFlag,
  createMcApiClient
};
