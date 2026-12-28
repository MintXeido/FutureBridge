'use strict';

const { randomUUID: defaultRandomUUID } = require('node:crypto');
const { unifiedUsernameSubject, unifiedXuidSubject } = require('./identity');

async function resolveOnboardingIdentity({
  pool,
  usernameHash,
  xuidResult,
  serverId,
  auditEvent = async () => {}
}) {
  const nameSubject = unifiedUsernameSubject(usernameHash);
  const status = xuidResult?.status || 'disabled';

  // Case 3 — Operator has disabled XUID lookup: preserve legacy open-beta behavior.
  if (status === 'disabled') {
    const [idRows] = await pool.execute(
      "SELECT player_id FROM fb_identities WHERE provider='minecraft-name-hmac' AND subject=? LIMIT 1",
      [nameSubject]
    );
    return { ok: true, playerId: idRows[0]?.player_id || null, xuidHash: null };
  }

  // Case 2 — Lookup enabled, but upstream returned unavailable or not_found.
  if (status === 'unavailable' || status === 'not_found') {
    const [idRows] = await pool.execute(
      "SELECT player_id FROM fb_identities WHERE provider='minecraft-name-hmac' AND subject=? LIMIT 1",
      [nameSubject]
    );
    if (idRows.length) {
      const candidateId = idRows[0].player_id;
      const [boundRows] = await pool.execute(
        "SELECT 1 FROM fb_identities WHERE player_id=? AND provider='minecraft-xuid-hmac' LIMIT 1",
        [candidateId]
      );
      if (boundRows.length) {
        await auditEvent('identity_xuid_fail_closed', status, { playerId: candidateId, serverId });
        return {
          ok: false,
          status: 503,
          body: { error: 'xuid_verification_unavailable', retryable: true }
        };
      }
      return { ok: true, playerId: candidateId, xuidHash: null };
    }
    return { ok: true, playerId: null, xuidHash: null };
  }

  // Case 1 — Valid Bedrock XUID resolved & hashed.
  const xuidSubject = unifiedXuidSubject(xuidResult.xuidHash);
  const [xuidRows] = await pool.execute(
    "SELECT player_id FROM fb_identities WHERE provider='minecraft-xuid-hmac' AND subject=? LIMIT 1",
    [xuidSubject]
  );

  // Step 2 — Strict Precedence Match on minecraft-xuid-hmac.
  if (xuidRows.length) {
    const playerId = xuidRows[0].player_id;
    const [curNames] = await pool.execute(
      "SELECT subject FROM fb_identities WHERE player_id=? AND provider='minecraft-name-hmac'",
      [playerId]
    );
    const alreadyMatches = curNames.length === 1 && curNames[0].subject === nameSubject;
    if (!alreadyMatches) {
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        await conn.execute(
          "DELETE FROM fb_identities WHERE player_id=? AND provider='minecraft-name-hmac' AND subject<>?",
          [playerId, nameSubject]
        );
        await conn.execute(
          "INSERT INTO fb_identities(provider, subject, player_id, display_name, server_id) VALUES ('minecraft-name-hmac', ?, ?, NULL, NULL) ON DUPLICATE KEY UPDATE player_id=VALUES(player_id), display_name=NULL, server_id=NULL",
          [nameSubject, playerId]
        );
        await conn.commit();
      } catch (err) {
        await conn.rollback();
        throw err;
      } finally {
        conn.release();
      }
    }
    return { ok: true, playerId, xuidHash: xuidSubject };
  }

  // Step 3 — No XUID row yet; check minecraft-name-hmac.
  const [nameRows] = await pool.execute(
    "SELECT player_id FROM fb_identities WHERE provider='minecraft-name-hmac' AND subject=? LIMIT 1",
    [nameSubject]
  );
  if (!nameRows.length) {
    return { ok: true, playerId: null, xuidHash: xuidSubject };
  }

  const candidateId = nameRows[0].player_id;
  const [existingXuid] = await pool.execute(
    "SELECT subject FROM fb_identities WHERE player_id=? AND provider='minecraft-xuid-hmac' LIMIT 1",
    [candidateId]
  );

  // Subcase 1a — Candidate PPI already bound to a DIFFERENT XUID: ANTI-HIJACK BLOCK.
  if (existingXuid.length) {
    await auditEvent('identity_xuid_mismatch_blocked', 'new_session', { playerId: candidateId, serverId });
    return { ok: true, playerId: null, xuidHash: xuidSubject };
  }

  // Subcase 1b — Legacy open-beta PPI without XUID binding.
  const [ppiRows] = await pool.execute(
    'SELECT status, frozen FROM fb_ppi WHERE player_id=? LIMIT 1',
    [candidateId]
  );
  if (!ppiRows.length || ppiRows[0].status === 'deleted') {
    return { ok: true, playerId: null, xuidHash: xuidSubject };
  }
  if (Number(ppiRows[0].frozen) === 1 || ppiRows[0].frozen === true) {
    // Resolve candidateId so freeze enforcement applies, but DO NOT auto-bind XUID.
    return { ok: true, playerId: candidateId, xuidHash: xuidSubject };
  }
  if (ppiRows[0].status !== 'active') {
    return { ok: true, playerId: null, xuidHash: xuidSubject };
  }

  // Safe Lazy Migration inside a transaction with row locks.
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [lockedByPlayer] = await conn.execute(
      "SELECT subject FROM fb_identities WHERE player_id=? AND provider='minecraft-xuid-hmac' FOR UPDATE",
      [candidateId]
    );
    const [lockedBySubject] = await conn.execute(
      "SELECT player_id FROM fb_identities WHERE provider='minecraft-xuid-hmac' AND subject=? FOR UPDATE",
      [xuidSubject]
    );

    if (lockedByPlayer.length > 0) {
      await conn.rollback();
      if (lockedByPlayer[0].subject === xuidSubject) {
        return { ok: true, playerId: candidateId, xuidHash: xuidSubject };
      }
      await auditEvent('identity_xuid_mismatch_blocked', 'new_session', { playerId: candidateId, serverId });
      return { ok: true, playerId: null, xuidHash: xuidSubject };
    }
    if (lockedBySubject.length > 0) {
      await conn.rollback();
      return { ok: true, playerId: lockedBySubject[0].player_id, xuidHash: xuidSubject };
    }

    await conn.execute(
      "INSERT INTO fb_identities(provider, subject, player_id, display_name, server_id) VALUES ('minecraft-xuid-hmac', ?, ?, NULL, NULL)",
      [xuidSubject, candidateId]
    );
    await conn.commit();
    await auditEvent('identity_xuid_lazy_bound', 'ok', { playerId: candidateId, serverId });
    return { ok: true, playerId: candidateId, xuidHash: xuidSubject };
  } catch (err) {
    await conn.rollback();
    if (err && err.code === 'ER_DUP_ENTRY') {
      const [bySub] = await pool.execute(
        "SELECT player_id FROM fb_identities WHERE provider='minecraft-xuid-hmac' AND subject=? LIMIT 1",
        [xuidSubject]
      );
      if (bySub.length) return { ok: true, playerId: bySub[0].player_id, xuidHash: xuidSubject };
      const [byPl] = await pool.execute(
        "SELECT subject FROM fb_identities WHERE player_id=? AND provider='minecraft-xuid-hmac' LIMIT 1",
        [candidateId]
      );
      if (byPl.length && byPl[0].subject !== xuidSubject) {
        await auditEvent('identity_xuid_mismatch_blocked', 'new_session', { playerId: candidateId, serverId });
        return { ok: true, playerId: null, xuidHash: xuidSubject };
      }
    }
    throw err;
  } finally {
    conn.release();
  }
}

async function ensureFutureBridgeProfileTx({
  pool,
  usernameHash,
  xuidHash = null,
  ensurePlayerPcd,
  ensureAssignedFbUsername,
  randomUUID = defaultRandomUUID
}) {
  const nameSubject = unifiedUsernameSubject(usernameHash);
  const xuidSubject = xuidHash ? unifiedXuidSubject(xuidHash) : null;
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    if (xuidSubject) {
      // 1. Check existing XUID binding first.
      const [xuidRows] = await conn.execute(
        "SELECT player_id FROM fb_identities WHERE provider='minecraft-xuid-hmac' AND subject=? FOR UPDATE",
        [xuidSubject]
      );
      if (xuidRows.length) {
        await ensurePlayerPcd(xuidRows[0].player_id, conn);
        await ensureAssignedFbUsername(xuidRows[0].player_id, conn);
        await conn.commit();
        return xuidRows[0].player_id;
      }

      // 2. Check existing name binding.
      const [nameRows] = await conn.execute(
        "SELECT player_id FROM fb_identities WHERE provider='minecraft-name-hmac' AND subject=? FOR UPDATE",
        [nameSubject]
      );
      if (nameRows.length) {
        const existingId = nameRows[0].player_id;
        const [existingXuid] = await conn.execute(
          "SELECT subject FROM fb_identities WHERE player_id=? AND provider='minecraft-xuid-hmac' FOR UPDATE",
          [existingId]
        );
        const [ppiRows] = await conn.execute(
          'SELECT status, frozen FROM fb_ppi WHERE player_id=? LIMIT 1',
          [existingId]
        );
        const isActive = ppiRows.length && ppiRows[0].status === 'active';
        const isFrozen = ppiRows.length && (Number(ppiRows[0].frozen) === 1 || ppiRows[0].frozen === true);

        if (!existingXuid.length && isActive && !isFrozen) {
          await conn.execute(
            "INSERT INTO fb_identities(provider, subject, player_id, display_name, server_id) VALUES ('minecraft-xuid-hmac', ?, ?, NULL, NULL)",
            [xuidSubject, existingId]
          );
          await ensurePlayerPcd(existingId, conn);
          await ensureAssignedFbUsername(existingId, conn);
          await conn.commit();
          return existingId;
        }

        if (!existingXuid.length && isActive && isFrozen) {
          await ensurePlayerPcd(existingId, conn);
          await ensureAssignedFbUsername(existingId, conn);
          await conn.commit();
          return existingId;
        }

        // existingId already has a DIFFERENT XUID (or is deleted): create brand-new PPI and reassign name-hmac.
        const playerId = randomUUID();
        const pcdId = randomUUID();
        await conn.execute('INSERT INTO fb_ppi(player_id,display_name,auto_if_sync) VALUES (?,NULL,1)', [playerId]);
        await ensureAssignedFbUsername(playerId, conn);
        await conn.execute(
          "INSERT INTO fb_identities(provider,subject,player_id,display_name,server_id) VALUES ('minecraft-xuid-hmac',?,?,NULL,NULL)",
          [xuidSubject, playerId]
        );
        await conn.execute(
          "INSERT INTO fb_identities(provider,subject,player_id,display_name,server_id) VALUES ('minecraft-name-hmac',?,?,NULL,NULL) ON DUPLICATE KEY UPDATE player_id=VALUES(player_id), display_name=NULL, server_id=NULL",
          [nameSubject, playerId]
        );
        await conn.execute('INSERT INTO fb_pcds(pcd_id,player_id,revision) VALUES (?,?,0)', [pcdId, playerId]);
        await conn.commit();
        return playerId;
      }

      // 3. Brand-new player with both XUID and name bindings.
      const playerId = randomUUID();
      const pcdId = randomUUID();
      await conn.execute('INSERT INTO fb_ppi(player_id,display_name,auto_if_sync) VALUES (?,NULL,1)', [playerId]);
      await ensureAssignedFbUsername(playerId, conn);
      await conn.execute(
        "INSERT INTO fb_identities(provider,subject,player_id,display_name,server_id) VALUES ('minecraft-xuid-hmac',?,?,NULL,NULL)",
        [xuidSubject, playerId]
      );
      await conn.execute(
        "INSERT INTO fb_identities(provider,subject,player_id,display_name,server_id) VALUES ('minecraft-name-hmac',?,?,NULL,NULL)",
        [nameSubject, playerId]
      );
      await conn.execute('INSERT INTO fb_pcds(pcd_id,player_id,revision) VALUES (?,?,0)', [pcdId, playerId]);
      await conn.commit();
      return playerId;
    }

    // xuidSubject is NULL: preserve legacy behavior, EXCEPT refuse linking to an XUID-bound PPI.
    const [rows] = await conn.execute(
      "SELECT player_id FROM fb_identities WHERE provider='minecraft-name-hmac' AND subject=? FOR UPDATE",
      [nameSubject]
    );
    if (rows.length) {
      const existingId = rows[0].player_id;
      const [boundXuid] = await conn.execute(
        "SELECT 1 FROM fb_identities WHERE player_id=? AND provider='minecraft-xuid-hmac' LIMIT 1",
        [existingId]
      );
      if (boundXuid.length) {
        await conn.rollback();
        const err = new Error('xuid_verification_required');
        err.statusCode = 409;
        err.code = 'xuid_verification_required';
        throw err;
      }
      await ensurePlayerPcd(existingId, conn);
      await ensureAssignedFbUsername(existingId, conn);
      await conn.commit();
      return existingId;
    }

    const playerId = randomUUID();
    const pcdId = randomUUID();
    await conn.execute('INSERT INTO fb_ppi(player_id,display_name,auto_if_sync) VALUES (?,NULL,1)', [playerId]);
    await ensureAssignedFbUsername(playerId, conn);
    await conn.execute(
      "INSERT INTO fb_identities(provider,subject,player_id,display_name,server_id) VALUES ('minecraft-name-hmac',?,?,NULL,NULL)",
      [nameSubject, playerId]
    );
    await conn.execute('INSERT INTO fb_pcds(pcd_id,player_id,revision) VALUES (?,?,0)', [pcdId, playerId]);
    await conn.commit();
    return playerId;
  } catch (error) {
    try { await conn.rollback(); } catch {}
    if (error && error.code === 'ER_DUP_ENTRY') {
      if (xuidSubject) {
        const [existing] = await pool.execute(
          "SELECT player_id FROM fb_identities WHERE provider='minecraft-xuid-hmac' AND subject=? LIMIT 1",
          [xuidSubject]
        );
        if (existing.length) return existing[0].player_id;
      } else {
        const [existing] = await pool.execute(
          "SELECT player_id FROM fb_identities WHERE provider='minecraft-name-hmac' AND subject=? LIMIT 1",
          [nameSubject]
        );
        if (existing.length) {
          const [bound] = await pool.execute(
            "SELECT 1 FROM fb_identities WHERE player_id=? AND provider='minecraft-xuid-hmac' LIMIT 1",
            [existing[0].player_id]
          );
          if (bound.length) {
            const err = new Error('xuid_verification_required');
            err.statusCode = 409;
            err.code = 'xuid_verification_required';
            throw err;
          }
          return existing[0].player_id;
        }
      }
    }
    throw error;
  } finally {
    conn.release();
  }
}

async function recoverFreshIdentityBranch2Tx({
  pool,
  session,
  previousOwnerId,
  matchedPcdId,
  serverId,
  enqueuePlayerKick = () => {},
  auditEvent = async () => {}
}) {
  const nameSubject = unifiedUsernameSubject(session.username_hash);
  const xuidSubject = session.xuid_hash ? unifiedXuidSubject(session.xuid_hash) : null;
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.execute(
      "DELETE FROM fb_identities WHERE player_id=? AND provider IN ('minecraft-xuid-hmac', 'minecraft-name-hmac')",
      [previousOwnerId]
    );
    if (xuidSubject) {
      try {
        await conn.execute(
          "INSERT INTO fb_identities(provider, subject, player_id, display_name, server_id) VALUES ('minecraft-xuid-hmac', ?, ?, NULL, NULL)",
          [xuidSubject, previousOwnerId]
        );
      } catch (err) {
        if (err && err.code === 'ER_DUP_ENTRY') {
          await conn.rollback();
          return { ok: false, status: 409, body: { error: 'xuid_already_bound' } };
        }
        throw err;
      }
    }
    await conn.execute(
      "INSERT INTO fb_identities(provider, subject, player_id, display_name, server_id) VALUES ('minecraft-name-hmac', ?, ?, NULL, NULL) ON DUPLICATE KEY UPDATE player_id=VALUES(player_id), display_name=NULL, server_id=NULL",
      [nameSubject, previousOwnerId]
    );
    await conn.execute(
      'DELETE FROM fb_onboarding WHERE player_id=? AND session_id<>?',
      [previousOwnerId, session.session_id]
    );
    await conn.execute(
      'UPDATE fb_onboarding SET player_id=? WHERE session_id=?',
      [previousOwnerId, session.session_id]
    );
    await conn.execute(
      "UPDATE fb_pcds SET pin_hash=NULL, status='active', unowned_delete_at_ms=NULL WHERE pcd_id=?",
      [matchedPcdId]
    );
    await conn.commit();
  } catch (err) {
    try { await conn.rollback(); } catch {}
    throw err;
  } finally {
    conn.release();
  }

  enqueuePlayerKick(previousOwnerId, 'Account recovered on another session. Please rejoin.');
  await auditEvent('pcd_recover_identity_relinked', xuidSubject ? 'xuid_relinked' : 'name_relinked', {
    playerId: previousOwnerId,
    pcdId: matchedPcdId,
    serverId
  });
  return { ok: true };
}

module.exports = {
  resolveOnboardingIdentity,
  ensureFutureBridgeProfileTx,
  recoverFreshIdentityBranch2Tx
};
