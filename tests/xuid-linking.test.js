'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { hashUsername, hashXuid } = require('../api/api/src/identity');
const {
  resolveOnboardingIdentity,
  ensureFutureBridgeProfileTx,
  recoverFreshIdentityBranch2Tx
} = require('../api/api/src/xuid-resolution');

const KEY_USER = 'test-username-key-0123456789abcdef';
const KEY_XUID = 'test-xuid-key-fedcba9876543210';

const XUID_ALICE = hashXuid('2535412345678901', KEY_USER, KEY_XUID);
const XUID_ATTACKER = hashXuid('2535499999999999', KEY_USER, KEY_XUID);
const NAME_OLD = hashUsername('AliceOld', KEY_USER);
const NAME_NEW = hashUsername('AliceNew', KEY_USER);

/**
 * Lightweight in-memory MariaDB-compatible mock pool enforcing:
 * - PRIMARY KEY (provider, subject) on fb_identities
 * - UNIQUE KEY uq_identity_one_xuid_per_player (at most 1 minecraft-xuid-hmac per player_id)
 * - Transactional rollback snapshot semantics
 */
function createMockPenPool(seed = {}) {
  let state = {
    ppi: new Map((seed.ppi || []).map(r => [r.player_id, { status: 'active', frozen: 0, ...r }])),
    identities: (seed.identities || []).map(r => ({ ...r })),
    onboarding: (seed.onboarding || []).map(r => ({ ...r })),
    pcds: new Map((seed.pcds || []).map(r => [r.pcd_id, { ...r }]))
  };

  function cloneState(s) {
    return {
      ppi: new Map([...s.ppi.entries()].map(([k, v]) => [k, { ...v }])),
      identities: s.identities.map(r => ({ ...r })),
      onboarding: s.onboarding.map(r => ({ ...r })),
      pcds: new Map([...s.pcds.entries()].map(([k, v]) => [k, { ...v }]))
    };
  }

  function runSql(target, sql, params = []) {
    const q = sql.replace(/\s+/g, ' ').trim();

    if (/^SELECT player_id FROM fb_identities WHERE provider='minecraft-xuid-hmac' AND subject=\?/.test(q)) {
      const found = target.identities.filter(r => r.provider === 'minecraft-xuid-hmac' && r.subject === params[0]);
      return [found.map(r => ({ player_id: r.player_id }))];
    }
    if (/^SELECT player_id FROM fb_identities WHERE provider='minecraft-name-hmac' AND subject=\?/.test(q)) {
      const found = target.identities.filter(r => r.provider === 'minecraft-name-hmac' && r.subject === params[0]);
      return [found.map(r => ({ player_id: r.player_id }))];
    }
    if (/^SELECT (1|subject) FROM fb_identities WHERE player_id=\? AND provider='minecraft-xuid-hmac'/.test(q)) {
      const found = target.identities.filter(r => r.player_id === params[0] && r.provider === 'minecraft-xuid-hmac');
      return [found.map(r => ({ subject: r.subject, 1: 1 }))];
    }
    if (/^SELECT subject FROM fb_identities WHERE player_id=\? AND provider='minecraft-name-hmac'/.test(q)) {
      const found = target.identities.filter(r => r.player_id === params[0] && r.provider === 'minecraft-name-hmac');
      return [found.map(r => ({ subject: r.subject }))];
    }
    if (/^SELECT status, frozen FROM fb_ppi WHERE player_id=\?/.test(q)) {
      const row = target.ppi.get(params[0]);
      return [row ? [{ status: row.status, frozen: row.frozen }] : []];
    }
    if (/^DELETE FROM fb_identities WHERE player_id=\? AND provider='minecraft-name-hmac' AND subject<>\?/.test(q)) {
      target.identities = target.identities.filter(
        r => !(r.player_id === params[0] && r.provider === 'minecraft-name-hmac' && r.subject !== params[1])
      );
      return [{ affectedRows: 1 }];
    }
    if (/^DELETE FROM fb_identities WHERE player_id=\? AND provider IN \('minecraft-xuid-hmac', 'minecraft-name-hmac'\)/.test(q)) {
      target.identities = target.identities.filter(
        r => !(r.player_id === params[0] && (r.provider === 'minecraft-xuid-hmac' || r.provider === 'minecraft-name-hmac'))
      );
      return [{ affectedRows: 1 }];
    }
    if (/^INSERT INTO fb_identities\(provider, ?subject, ?player_id, ?display_name, ?server_id\) VALUES \('minecraft-name-hmac', ?\?, ?\?, ?NULL, ?NULL\) ON DUPLICATE KEY UPDATE/.test(q)) {
      const [subject, playerId] = params;
      const existing = target.identities.find(r => r.provider === 'minecraft-name-hmac' && r.subject === subject);
      if (existing) {
        existing.player_id = playerId;
      } else {
        target.identities.push({ provider: 'minecraft-name-hmac', subject, player_id: playerId, display_name: null, server_id: null });
      }
      return [{ affectedRows: 1 }];
    }
    if (/^INSERT INTO fb_identities\(provider, ?subject, ?player_id, ?display_name, ?server_id\) VALUES \('minecraft-name-hmac', ?\?, ?\?, ?NULL, ?NULL\)$/.test(q)) {
      const [subject, playerId] = params;
      if (target.identities.some(r => r.provider === 'minecraft-name-hmac' && r.subject === subject)) {
        const err = new Error('Duplicate entry');
        err.code = 'ER_DUP_ENTRY';
        throw err;
      }
      target.identities.push({ provider: 'minecraft-name-hmac', subject, player_id: playerId, display_name: null, server_id: null });
      return [{ affectedRows: 1 }];
    }
    if (/^INSERT INTO fb_identities\(provider, ?subject, ?player_id, ?display_name, ?server_id\) VALUES \('minecraft-xuid-hmac', ?\?, ?\?, ?NULL, ?NULL\)$/.test(q)) {
      const [subject, playerId] = params;
      if (target.identities.some(r => r.provider === 'minecraft-xuid-hmac' && r.subject === subject)) {
        const err = new Error('Duplicate entry for PRIMARY');
        err.code = 'ER_DUP_ENTRY';
        throw err;
      }
      if (target.identities.some(r => r.provider === 'minecraft-xuid-hmac' && r.player_id === playerId)) {
        const err = new Error('Duplicate entry for uq_identity_one_xuid_per_player');
        err.code = 'ER_DUP_ENTRY';
        throw err;
      }
      target.identities.push({ provider: 'minecraft-xuid-hmac', subject, player_id: playerId, display_name: null, server_id: null });
      return [{ affectedRows: 1 }];
    }
    if (/^INSERT INTO fb_ppi/.test(q)) {
      target.ppi.set(params[0], { player_id: params[0], status: 'active', frozen: 0 });
      return [{ affectedRows: 1 }];
    }
    if (/^INSERT INTO fb_pcds/.test(q)) {
      target.pcds.set(params[0], { pcd_id: params[0], player_id: params[1], pin_hash: null, status: 'active', unowned_delete_at_ms: null });
      return [{ affectedRows: 1 }];
    }
    if (/^DELETE FROM fb_onboarding WHERE player_id=\? AND session_id<>\?/.test(q)) {
      target.onboarding = target.onboarding.filter(r => !(r.player_id === params[0] && r.session_id !== params[1]));
      return [{ affectedRows: 1 }];
    }
    if (/^UPDATE fb_onboarding SET player_id=\? WHERE session_id=\?/.test(q)) {
      for (const r of target.onboarding) {
        if (r.session_id === params[1]) r.player_id = params[0];
      }
      return [{ affectedRows: 1 }];
    }
    if (/^UPDATE fb_pcds SET pin_hash=NULL, status='active', unowned_delete_at_ms=NULL WHERE pcd_id=\?/.test(q)) {
      const pcd = target.pcds.get(params[0]);
      if (pcd) {
        pcd.pin_hash = null;
        pcd.status = 'active';
        pcd.unowned_delete_at_ms = null;
      }
      return [{ affectedRows: 1 }];
    }
    throw new Error(`Unhandled mock SQL: ${q}`);
  }

  return {
    get state() { return state; },
    async execute(sql, params) {
      return runSql(state, sql, params);
    },
    async getConnection() {
      let txState = null;
      return {
        async beginTransaction() { txState = cloneState(state); },
        async execute(sql, params) { return runSql(txState || state, sql, params); },
        async commit() { if (txState) { state = txState; txState = null; } },
        async rollback() { txState = null; },
        release() {}
      };
    }
  };
}

test('Gamertag change: XUID match takes precedence and atomically refreshes minecraft-name-hmac', async () => {
  const pool = createMockPenPool({
    ppi: [{ player_id: 'ppi-alice', status: 'active', frozen: 0 }],
    identities: [
      { provider: 'minecraft-xuid-hmac', subject: XUID_ALICE, player_id: 'ppi-alice' },
      { provider: 'minecraft-name-hmac', subject: NAME_OLD, player_id: 'ppi-alice' }
    ]
  });

  const res = await resolveOnboardingIdentity({
    pool,
    usernameHash: NAME_NEW,
    xuidResult: { status: 'found', xuidHash: XUID_ALICE },
    serverId: 'HubServer'
  });

  assert.deepEqual(res, { ok: true, playerId: 'ppi-alice', xuidHash: XUID_ALICE });
  const nameRows = pool.state.identities.filter(r => r.provider === 'minecraft-name-hmac' && r.player_id === 'ppi-alice');
  assert.equal(nameRows.length, 1);
  assert.equal(nameRows[0].subject, NAME_NEW, 'Old gamertag hash must be replaced by new gamertag hash');
});

test('Anti-hijack block: attacker claiming an XUID-bound player old gamertag gets fresh unlinked session and new PPI on consent', async () => {
  const audits = [];
  const pool = createMockPenPool({
    ppi: [{ player_id: 'ppi-alice', status: 'active', frozen: 0 }],
    identities: [
      { provider: 'minecraft-xuid-hmac', subject: XUID_ALICE, player_id: 'ppi-alice' },
      { provider: 'minecraft-name-hmac', subject: NAME_OLD, player_id: 'ppi-alice' }
    ]
  });

  const obs = await resolveOnboardingIdentity({
    pool,
    usernameHash: NAME_OLD,
    xuidResult: { status: 'found', xuidHash: XUID_ATTACKER },
    serverId: 'HubServer',
    auditEvent: async (type, outcome, meta) => audits.push({ type, outcome, meta })
  });

  assert.deepEqual(obs, { ok: true, playerId: null, xuidHash: XUID_ATTACKER });
  assert.equal(audits.length, 1);
  assert.equal(audits[0].type, 'identity_xuid_mismatch_blocked');
  assert.equal(audits[0].meta.playerId, 'ppi-alice');

  // When attacker accepts consent, a brand-new PPI is created; Alice's XUID binding stays untouched!
  const attackerPpi = await ensureFutureBridgeProfileTx({
    pool,
    usernameHash: NAME_OLD,
    xuidHash: XUID_ATTACKER,
    ensurePlayerPcd: async () => {},
    ensureAssignedFbUsername: async () => {},
    randomUUID: () => 'ppi-attacker'
  });
  assert.equal(attackerPpi, 'ppi-attacker');
  assert.equal(
    pool.state.identities.find(r => r.provider === 'minecraft-xuid-hmac' && r.subject === XUID_ALICE)?.player_id,
    'ppi-alice'
  );
  assert.equal(
    pool.state.identities.find(r => r.provider === 'minecraft-xuid-hmac' && r.subject === XUID_ATTACKER)?.player_id,
    'ppi-attacker'
  );
});

test('Legacy open-beta PPI: safely lazy-binds XUID when active & unfrozen, skips binding when frozen, ignores deleted', async () => {
  const audits = [];
  const pool = createMockPenPool({
    ppi: [
      { player_id: 'ppi-legacy', status: 'active', frozen: 0 },
      { player_id: 'ppi-frozen', status: 'active', frozen: 1 },
      { player_id: 'ppi-deleted', status: 'deleted', frozen: 0 }
    ],
    identities: [
      { provider: 'minecraft-name-hmac', subject: NAME_OLD, player_id: 'ppi-legacy' },
      { provider: 'minecraft-name-hmac', subject: NAME_NEW, player_id: 'ppi-frozen' },
      { provider: 'minecraft-name-hmac', subject: hashUsername('DeletedGuy', KEY_USER), player_id: 'ppi-deleted' }
    ]
  });

  // 1. Active & unfrozen legacy PPI -> lazy-binds XUID
  const rLegacy = await resolveOnboardingIdentity({
    pool,
    usernameHash: NAME_OLD,
    xuidResult: { status: 'found', xuidHash: XUID_ALICE },
    serverId: 'HubServer',
    auditEvent: async (type, outcome, meta) => audits.push({ type, outcome, meta })
  });
  assert.deepEqual(rLegacy, { ok: true, playerId: 'ppi-legacy', xuidHash: XUID_ALICE });
  assert.equal(
    pool.state.identities.find(r => r.provider === 'minecraft-xuid-hmac' && r.player_id === 'ppi-legacy')?.subject,
    XUID_ALICE
  );
  assert.equal(audits[0].type, 'identity_xuid_lazy_bound');

  // 2. Frozen legacy PPI -> resolves playerId for freeze enforcement, does NOT bind XUID
  const rFrozen = await resolveOnboardingIdentity({
    pool,
    usernameHash: NAME_NEW,
    xuidResult: { status: 'found', xuidHash: XUID_ATTACKER },
    serverId: 'HubServer'
  });
  assert.deepEqual(rFrozen, { ok: true, playerId: 'ppi-frozen', xuidHash: XUID_ATTACKER });
  assert.equal(
    pool.state.identities.some(r => r.provider === 'minecraft-xuid-hmac' && r.player_id === 'ppi-frozen'),
    false,
    'Frozen PPI must not be auto-bound'
  );

  // 3. Deleted legacy PPI -> does not match
  const rDeleted = await resolveOnboardingIdentity({
    pool,
    usernameHash: hashUsername('DeletedGuy', KEY_USER),
    xuidResult: { status: 'found', xuidHash: hashXuid('2535400000000007', KEY_USER, KEY_XUID) },
    serverId: 'HubServer'
  });
  assert.equal(rDeleted.ok, true);
  assert.equal(rDeleted.playerId, null);
});

test('Fail-closed (503) for XUID-bound PPI on unavailable/not_found; fail-open for legacy/new players; disabled mode preserves legacy', async () => {
  const audits = [];
  const pool = createMockPenPool({
    ppi: [
      { player_id: 'ppi-bound', status: 'active', frozen: 0 },
      { player_id: 'ppi-legacy', status: 'active', frozen: 0 }
    ],
    identities: [
      { provider: 'minecraft-xuid-hmac', subject: XUID_ALICE, player_id: 'ppi-bound' },
      { provider: 'minecraft-name-hmac', subject: NAME_OLD, player_id: 'ppi-bound' },
      { provider: 'minecraft-name-hmac', subject: NAME_NEW, player_id: 'ppi-legacy' }
    ]
  });

  // XUID-bound + unavailable -> 503 fail-closed
  const fc1 = await resolveOnboardingIdentity({
    pool,
    usernameHash: NAME_OLD,
    xuidResult: { status: 'unavailable' },
    serverId: 'HubServer',
    auditEvent: async (type, outcome, meta) => audits.push({ type, outcome, meta })
  });
  assert.equal(fc1.ok, false);
  assert.equal(fc1.status, 503);
  assert.deepEqual(fc1.body, { error: 'xuid_verification_unavailable', retryable: true });
  assert.equal(audits[0].type, 'identity_xuid_fail_closed');

  // XUID-bound + not_found -> 503 fail-closed
  const fc2 = await resolveOnboardingIdentity({
    pool,
    usernameHash: NAME_OLD,
    xuidResult: { status: 'not_found' },
    serverId: 'HubServer'
  });
  assert.equal(fc2.ok, false);
  assert.equal(fc2.status, 503);

  // Legacy (unmigrated) + unavailable -> fail-open
  const foLegacy = await resolveOnboardingIdentity({
    pool,
    usernameHash: NAME_NEW,
    xuidResult: { status: 'unavailable' },
    serverId: 'HubServer'
  });
  assert.deepEqual(foLegacy, { ok: true, playerId: 'ppi-legacy', xuidHash: null });

  // New player + not_found -> fail-open
  const foNew = await resolveOnboardingIdentity({
    pool,
    usernameHash: hashUsername('OfflineMock', KEY_USER),
    xuidResult: { status: 'not_found' },
    serverId: 'HubServer'
  });
  assert.deepEqual(foNew, { ok: true, playerId: null, xuidHash: null });

  // Disabled mode -> matches via minecraft-name-hmac even for XUID-bound PPI
  const dis = await resolveOnboardingIdentity({
    pool,
    usernameHash: NAME_OLD,
    xuidResult: { status: 'disabled' },
    serverId: 'HubServer'
  });
  assert.deepEqual(dis, { ok: true, playerId: 'ppi-bound', xuidHash: null });

  // ensureFutureBridgeProfileTx with null xuidHash refuses linking to XUID-bound PPI (409)
  await assert.rejects(
    () => ensureFutureBridgeProfileTx({
      pool,
      usernameHash: NAME_OLD,
      xuidHash: null,
      ensurePlayerPcd: async () => {},
      ensureAssignedFbUsername: async () => {}
    }),
    (err) => err && err.statusCode === 409 && err.code === 'xuid_verification_required'
  );
});

test('/v1/pcd/recover Branch 2 revokes old XUID binding, binds recoverer XUID, invalidates stale sessions, clears PIN, and kicks previous session', async () => {
  const kicks = [];
  const audits = [];
  const pool = createMockPenPool({
    ppi: [{ player_id: 'ppi-alice', status: 'active', frozen: 0 }],
    identities: [
      { provider: 'minecraft-xuid-hmac', subject: XUID_ATTACKER, player_id: 'ppi-alice' },
      { provider: 'minecraft-name-hmac', subject: NAME_OLD, player_id: 'ppi-alice' }
    ],
    onboarding: [
      { session_id: 'sess-old-hijacker', player_id: 'ppi-alice', username_hash: NAME_OLD, xuid_hash: XUID_ATTACKER },
      { session_id: 'sess-recoverer', player_id: null, username_hash: NAME_NEW, xuid_hash: XUID_ALICE }
    ],
    pcds: [
      { pcd_id: 'pcd-alice', player_id: 'ppi-alice', pin_hash: 'salt:hash', status: 'active', unowned_delete_at_ms: 12345 }
    ]
  });

  const relink = await recoverFreshIdentityBranch2Tx({
    pool,
    session: { session_id: 'sess-recoverer', username_hash: NAME_NEW, xuid_hash: XUID_ALICE },
    previousOwnerId: 'ppi-alice',
    matchedPcdId: 'pcd-alice',
    serverId: 'HubServer',
    enqueuePlayerKick: (pid, reason) => kicks.push({ pid, reason }),
    auditEvent: async (type, outcome, meta) => audits.push({ type, outcome, meta })
  });

  assert.deepEqual(relink, { ok: true });
  // Attacker XUID revoked; Alice XUID bound
  assert.equal(pool.state.identities.some(r => r.subject === XUID_ATTACKER), false);
  assert.equal(pool.state.identities.find(r => r.provider === 'minecraft-xuid-hmac')?.subject, XUID_ALICE);
  assert.equal(pool.state.identities.find(r => r.provider === 'minecraft-name-hmac')?.subject, NAME_NEW);
  // Stale session invalidated; recoverer session linked
  assert.equal(pool.state.onboarding.length, 1);
  assert.equal(pool.state.onboarding[0].session_id, 'sess-recoverer');
  assert.equal(pool.state.onboarding[0].player_id, 'ppi-alice');
  // PIN cleared & kick enqueued
  assert.equal(pool.state.pcds.get('pcd-alice').pin_hash, null);
  assert.equal(kicks.length, 1);
  assert.equal(kicks[0].pid, 'ppi-alice');
  assert.equal(audits[0].type, 'pcd_recover_identity_relinked');
  assert.equal(audits[0].outcome, 'xuid_relinked');
});

test('server.js preserves inbound XUID rejection, export privacy, deletion sweeper, identity resolve guard, and recover xuid rate-limit', () => {
  const serverSrc = fs.readFileSync(path.resolve(__dirname, '../api/api/src/server.js'), 'utf8');

  // Inbound xuid rejection still active on observe, session, consent, recover
  assert.match(serverSrc, /if \(hasXuidField\(b\)\) return sendJson\(res, 400, \{ error: 'xuid_not_supported' \}\);/);
  assert.match(serverSrc, /if \(url\.searchParams\.has\('xuid'\)\) return sendJson\(res, 400, \{ error: 'xuid_not_supported' \}\);/);

  // Export excludes raw XUIDs and does not query fb_identities
  assert.match(serverSrc, /raw Minecraft usernames, and raw Minecraft XUIDs are excluded\./);

  // Deletion sweeper deletes all fb_identities rows for player_id (including minecraft-xuid-hmac)
  assert.match(serverSrc, /DELETE FROM fb_identities WHERE player_id=\?/);

  // /v1/pen/identity/resolve keeps 410 for raw minecraft-xuid and validates 64-hex for minecraft-xuid-hmac
  assert.match(serverSrc, /provider === 'minecraft-xuid'\).*410.*xuid_identity_retired/);
  assert.match(serverSrc, /provider === 'minecraft-xuid-hmac'.*\^\[a-f0-9\]\{64\}\$/);

  // /v1/pcd/recover rate-limits by xuid_hash when present
  assert.match(serverSrc, /recover:xuid:\$\{loaded\.session\.xuid_hash\}/);

  // /health exposes non-sensitive booleans/version only
  assert.match(serverSrc, /xuidLookupEnabled: XUID_LOOKUP_ENABLED/);
  assert.match(serverSrc, /mcApiKeyConfigured: !!MC_API_KEY/);
  assert.match(serverSrc, /xuidHashKeyConfigured: !!XUID_HASH_KEY/);
  assert.match(serverSrc, /xuidHashKeyVersion: XUID_HASH_KEY_VERSION/);
});
