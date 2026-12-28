'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MC_API_ORIGIN,
  MAX_RESPONSE_BYTES,
  clampTimeoutMs,
  sanitizeGamertagForLookup,
  parseBedrockLookupPayload,
  resolveLookupEnabledFlag,
  createMcApiClient
} = require('../api/api/src/mc-api');
const { hashXuid, hashUsername } = require('../api/api/src/identity');

const KEY_USER = 'test-username-hmac-key-0123456789abcdef';
const KEY_XUID = 'test-xuid-hmac-key-fedcba9876543210';
const SAMPLE_XUID = '2535412345678901';
// 2535412345678901 decimal = 0x000901f6626a7435 -> 00000000-0000-0000-0009-01f6626a7435
const SAMPLE_UUID = (() => {
  const hex = BigInt(SAMPLE_XUID).toString(16).padStart(16, '0');
  return `00000000-0000-0000-${hex.slice(0, 4)}-${hex.slice(4)}`;
})();

function mockJsonResponse(status, bodyObj, headersObj = {}) {
  const raw = typeof bodyObj === 'string' ? bodyObj : JSON.stringify(bodyObj);
  const headers = new Map(Object.entries({
    'content-type': 'application/json; charset=utf-8',
    ...headersObj
  }).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    status,
    headers: { get: (k) => headers.get(String(k).toLowerCase()) ?? null },
    async arrayBuffer() {
      const buf = Buffer.from(raw, 'utf8');
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    }
  };
}

test('resolveLookupEnabledFlag defaults to true when API key is set and false when unset', () => {
  assert.equal(resolveLookupEnabledFlag(undefined, ''), false);
  assert.equal(resolveLookupEnabledFlag('', ''), false);
  assert.equal(resolveLookupEnabledFlag(undefined, 'secret-key'), true);
  assert.equal(resolveLookupEnabledFlag('false', 'secret-key'), false);
  assert.equal(resolveLookupEnabledFlag('true', ''), true);
});

test('clampTimeoutMs clamps values to [500, 8000] with 3000 default', () => {
  assert.equal(clampTimeoutMs(undefined), 3000);
  assert.equal(clampTimeoutMs('abc'), 3000);
  assert.equal(clampTimeoutMs(100), 500);
  assert.equal(clampTimeoutMs(25000), 8000);
  assert.equal(clampTimeoutMs(2500), 2500);
});

test('sanitizeGamertagForLookup rejects path traversal, control chars, and oversized names', () => {
  assert.equal(sanitizeGamertagForLookup('  Cool Player  '), 'Cool Player');
  assert.equal(sanitizeGamertagForLookup('..'), null);
  assert.equal(sanitizeGamertagForLookup('.'), null);
  assert.equal(sanitizeGamertagForLookup('foo/bar'), null);
  assert.equal(sanitizeGamertagForLookup('foo\\bar'), null);
  assert.equal(sanitizeGamertagForLookup('foo?key=1'), null);
  assert.equal(sanitizeGamertagForLookup('foo#frag'), null);
  assert.equal(sanitizeGamertagForLookup('foo%2fbar'), null);
  assert.equal(sanitizeGamertagForLookup('bad\nname'), null);
  assert.equal(sanitizeGamertagForLookup('a'.repeat(33)), null);
});

test('parseBedrockLookupPayload validates XUID, Bedrock UUID cross-check, and gamertag cross-check', () => {
  const ok = parseBedrockLookupPayload({ xuid: SAMPLE_XUID, uuid: SAMPLE_UUID, name: 'TestPlayer' }, 'testplayer');
  assert.equal(ok.ok, true);
  assert.equal(ok.normalizedXuid, SAMPLE_XUID);

  // Rejects numeric XUID (precision loss)
  assert.equal(parseBedrockLookupPayload({ xuid: 2535412345678901 }, 'testplayer').ok, false);
  // Rejects Java UUID
  assert.equal(parseBedrockLookupPayload({
    xuid: SAMPLE_XUID,
    uuid: '550e8400-e29b-41d4-a716-446655440000'
  }, 'testplayer').ok, false);
  // Rejects mismatched Bedrock UUID
  assert.equal(parseBedrockLookupPayload({
    xuid: SAMPLE_XUID,
    uuid: '00000000-0000-0000-0009-01f6626a7436'
  }, 'testplayer').ok, false);
  // Rejects mismatched name
  assert.equal(parseBedrockLookupPayload({
    xuid: SAMPLE_XUID,
    uuid: SAMPLE_UUID,
    name: 'SomeoneElse'
  }, 'testplayer').ok, false);
});

test('mc-api.io client uses X-API-Key header (never ?key=), redirect:error, caches hashes only, and never logs raw secrets/XUID/gamertag', async () => {
  const calls = [];
  const logs = [];
  let now = 1_000_000;
  const fakeApiKey = 'fake-test-api-key-never-log-me';

  const client = createMcApiClient({
    apiKey: fakeApiKey,
    usernameHashKey: KEY_USER,
    xuidHashKey: KEY_XUID,
    nowFn: () => now,
    logger: {
      log: (m) => logs.push(String(m)),
      warn: (m) => logs.push(String(m))
    },
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return mockJsonResponse(200, { name: 'Cool Player', xuid: SAMPLE_XUID, uuid: SAMPLE_UUID });
    }
  });

  const r1 = await client.resolveXuidHash('Cool Player');
  assert.equal(r1.status, 'found');
  assert.equal(r1.xuidHash, hashXuid(SAMPLE_XUID, KEY_USER, KEY_XUID));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${MC_API_ORIGIN}/uuid/Cool%20Player/BEDROCK`);
  assert.equal(calls[0].url.includes('key='), false, 'Must NEVER pass API key in query string');
  assert.equal(calls[0].init.headers['X-API-Key'], fakeApiKey);
  assert.equal(calls[0].init.redirect, 'error');
  assert.ok(calls[0].init.signal, 'Must pass AbortSignal timeout');

  // Cache hit within 10-minute positive TTL
  now += 5 * 60 * 1000;
  const r2 = await client.resolveXuidHash('cool player');
  assert.equal(r2.status, 'found');
  assert.equal(r2.xuidHash, r1.xuidHash);
  assert.equal(calls.length, 1, 'Expected cache hit');

  // Verify cache contains zero raw gamertags and zero raw XUIDs
  const cache = client._inspectCacheForTest();
  assert.equal(cache.size, 1);
  const expectedCacheKey = hashUsername('Cool Player', KEY_USER);
  assert.equal(cache.has(expectedCacheKey), true);
  const serializedCache = JSON.stringify([...cache.entries()]);
  assert.equal(serializedCache.includes('Cool Player'), false);
  assert.equal(serializedCache.includes(SAMPLE_XUID), false);

  // Verify logs contain zero raw XUID, zero raw gamertag, zero API key
  const allLogs = logs.join('\n');
  assert.equal(allLogs.includes(SAMPLE_XUID), false);
  assert.equal(allLogs.includes('Cool Player'), false);
  assert.equal(allLogs.includes(fakeApiKey), false);

  // Cache expires after 10 minutes
  now += 6 * 60 * 1000;
  const r3 = await client.resolveXuidHash('Cool Player');
  assert.equal(r3.status, 'found');
  assert.equal(calls.length, 2, 'Expected upstream refresh after TTL expiry');
});

test('mc-api.io client caches 404 for 2 minutes, rejects >8KB and non-JSON responses, and coalesces concurrent requests', async () => {
  let now = 2_000_000;
  let fetchCount = 0;

  // 404 negative TTL
  const client404 = createMcApiClient({
    apiKey: 'k',
    usernameHashKey: KEY_USER,
    nowFn: () => now,
    logger: { log() {}, warn() {} },
    fetchImpl: async () => {
      fetchCount += 1;
      return mockJsonResponse(404, { error: 'not found' });
    }
  });
  assert.deepEqual(await client404.resolveXuidHash('GhostUser'), { status: 'not_found' });
  assert.deepEqual(await client404.resolveXuidHash('GhostUser'), { status: 'not_found' });
  assert.equal(fetchCount, 1);
  now += 2 * 60 * 1000 + 1;
  assert.deepEqual(await client404.resolveXuidHash('GhostUser'), { status: 'not_found' });
  assert.equal(fetchCount, 2);

  // Oversized response (>8KB) rejected
  const huge = 'x'.repeat(MAX_RESPONSE_BYTES + 100);
  const clientHuge = createMcApiClient({
    apiKey: 'k',
    usernameHashKey: KEY_USER,
    logger: { log() {}, warn() {} },
    fetchImpl: async () => mockJsonResponse(200, huge)
  });
  const hugeRes = await clientHuge.resolveXuidHash('BigResp');
  assert.equal(hugeRes.status, 'unavailable');
  assert.equal(hugeRes.reason, 'response_too_large');

  // Non-JSON Content-Type rejected
  const clientHtml = createMcApiClient({
    apiKey: 'k',
    usernameHashKey: KEY_USER,
    logger: { log() {}, warn() {} },
    fetchImpl: async () => mockJsonResponse(200, '<html>error</html>', { 'content-type': 'text/html' })
  });
  const htmlRes = await clientHtml.resolveXuidHash('HtmlResp');
  assert.equal(htmlRes.status, 'unavailable');
  assert.equal(htmlRes.reason, 'invalid_content_type');

  // Single-flight coalescing
  let inflightFetches = 0;
  let releaseFetch;
  const gate = new Promise((resolve) => { releaseFetch = resolve; });
  const clientCoalesce = createMcApiClient({
    apiKey: 'k',
    usernameHashKey: KEY_USER,
    logger: { log() {}, warn() {} },
    fetchImpl: async () => {
      inflightFetches += 1;
      await gate;
      return mockJsonResponse(200, { name: 'Coalesced', xuid: SAMPLE_XUID, uuid: SAMPLE_UUID });
    }
  });
  const p1 = clientCoalesce.resolveXuidHash('Coalesced');
  const p2 = clientCoalesce.resolveXuidHash('coalesced');
  releaseFetch();
  const [c1, c2] = await Promise.all([p1, p2]);
  assert.equal(inflightFetches, 1);
  assert.equal(c1.status, 'found');
  assert.equal(c2.xuidHash, c1.xuidHash);
});

test('mc-api.io client opens circuit breaker on 429 (honoring Retry-After) and on 3 consecutive 5xx/network errors without caching as not_found', async () => {
  let now = 5_000_000;
  let calls429 = 0;
  const client429 = createMcApiClient({
    apiKey: 'k',
    usernameHashKey: KEY_USER,
    nowFn: () => now,
    logger: { log() {}, warn() {} },
    fetchImpl: async () => {
      calls429 += 1;
      return mockJsonResponse(429, { error: 'rate limited' }, { 'retry-after': '15' });
    }
  });
  const r429a = await client429.resolveXuidHash('PlayerA');
  assert.equal(r429a.status, 'unavailable');
  assert.equal(r429a.reason, 'rate_limited');
  assert.equal(client429._inspectCacheForTest().size, 0, '429 must not be cached as not_found');

  // Circuit open during Retry-After window
  now += 5000;
  const r429b = await client429.resolveXuidHash('PlayerB');
  assert.equal(r429b.status, 'unavailable');
  assert.equal(r429b.reason, 'circuit_open');
  assert.equal(calls429, 1);

  // Circuit closes after 15s
  now += 11000;
  await client429.resolveXuidHash('PlayerB');
  assert.equal(calls429, 2);

  // 3 consecutive 5xx/network errors open 30s circuit
  let calls5xx = 0;
  const client5xx = createMcApiClient({
    apiKey: 'k',
    usernameHashKey: KEY_USER,
    nowFn: () => now,
    logger: { log() {}, warn() {} },
    fetchImpl: async () => {
      calls5xx += 1;
      if (calls5xx === 2) throw new Error('ETIMEDOUT');
      return mockJsonResponse(502, { error: 'bad gateway' });
    }
  });
  assert.equal((await client5xx.resolveXuidHash('P1')).status, 'unavailable');
  assert.equal((await client5xx.resolveXuidHash('P2')).status, 'unavailable');
  assert.equal((await client5xx.resolveXuidHash('P3')).status, 'unavailable');
  assert.equal(calls5xx, 3);
  const blocked = await client5xx.resolveXuidHash('P4');
  assert.equal(blocked.status, 'unavailable');
  assert.equal(blocked.reason, 'circuit_open');
  assert.equal(calls5xx, 3, 'Circuit must stay open without calling fetch');
});
