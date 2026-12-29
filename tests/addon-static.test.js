'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const BP_DIR = path.resolve(__dirname, '../addon/releases/functional/FutureBridge-Addon-1.121926.51');
const RP_DIR = path.resolve(__dirname, '../addon/releases/functional/FutureBridge-RP-1.121926.38');

test('BP and RP manifests are valid, paired, and include flat portal plane geometry', () => {
  const bp = JSON.parse(fs.readFileSync(path.join(BP_DIR, 'manifest.json'), 'utf8'));
  const rp = JSON.parse(fs.readFileSync(path.join(RP_DIR, 'manifest.json'), 'utf8'));
  const script = fs.readFileSync(path.join(BP_DIR, 'scripts/main.js'), 'utf8');
  const geo = JSON.parse(fs.readFileSync(path.join(RP_DIR, 'models/blocks/fb_portal_plane.geo.json'), 'utf8'));

  assert.equal(bp.format_version, 2);
  assert.equal('version' in bp, false);
  assert.deepEqual(bp.header.version, [1, 0, 43]);
  assert.deepEqual(rp.header.version, [1, 0, 7]);
  assert.equal(bp.dependencies.some(d => d.module_name === '@minecraft/server' && d.version === '2.13.0-beta'), true);
  assert.equal(bp.dependencies.some(d => d.module_name === '@minecraft/server-admin'), true);
  const rpDep = bp.dependencies.find(d => d.uuid === rp.header.uuid);
  assert.ok(rpDep);
  assert.deepEqual(rpDep.version, [1, 0, 7]);

  assert.match(script, /const MANIFEST_VERSION = "1\.0\.43"/);
  assert.match(script, /const ADDON_VERSION = "1\.121926\.51"/);
  assert.equal(fs.existsSync(path.join(RP_DIR, 'textures/ui/fb_sync_dot.png')), true);
  assert.equal(fs.existsSync(path.join(RP_DIR, 'textures/ui/fb_sync_dot_red.png')), true);
  const hud = JSON.parse(fs.readFileSync(path.join(RP_DIR, 'ui/hud_screen.json'), 'utf8'));
  assert.ok(hud.fb_sync_indicator);
  assert.ok(hud.fb_sync_error_indicator);
  const rpLangs = JSON.parse(fs.readFileSync(path.join(RP_DIR, 'texts/languages.json'), 'utf8'));
  assert.equal(rpLangs.length, 29);
  assert.equal(rpLangs.includes('en_US'), true);
  const enLines = fs.readFileSync(path.join(RP_DIR, 'texts/en_US.lang'), 'utf8').trim().split('\n');
  assert.ok(enLines.length >= 100);
  const esLines = fs.readFileSync(path.join(RP_DIR, 'texts/es_ES.lang'), 'utf8').trim().split('\n');
  assert.equal(esLines.length, enLines.length);
  assert.equal(fs.existsSync(path.join(RP_DIR, 'texts/es_MX.lang')), true);
  assert.equal(fs.existsSync(path.join(RP_DIR, 'texts/ja_JP.lang')), true);
  assert.equal(geo['minecraft:geometry'][0].description.identifier, 'geometry.fb_portal_plane');

  for (const color of ['cyan', 'emerald', 'amber', 'rose', 'violet', 'azure']) {
    const blockDef = JSON.parse(fs.readFileSync(path.join(BP_DIR, `blocks/portal_${color}.json`), 'utf8'));
    assert.equal(blockDef['minecraft:block'].description.identifier, `futurebridge:portal_${color}`);
    assert.deepEqual(blockDef['minecraft:block'].description.states['futurebridge:axis'], ['x', 'z']);
    assert.equal(blockDef['minecraft:block'].components['minecraft:geometry'], 'geometry.fb_portal_plane');
    assert.equal(blockDef['minecraft:block'].permutations.length, 2);
    assert.equal(fs.existsSync(path.join(RP_DIR, `textures/blocks/fb_portal_${color}.png`)), true);
  }
});

test('add-on scripts satisfy no-XUID, privacy, 4x5 flat portal, 5s countdown, anti-loop, dedup, and op-only checks', () => {
  const script = fs.readFileSync(path.join(BP_DIR, 'scripts/main.js'), 'utf8');
  const adminUi = fs.readFileSync(path.join(BP_DIR, 'scripts/api-admin-ui.js'), 'utf8');

  assert.equal(/xuid/i.test(script), false);
  assert.equal(/xuid/i.test(adminUi), false);
  assert.equal(/console\.\w+\([^)]*player\.name/.test(script), false);
  assert.equal(/console\.\w+\([^)]*(recoveryCode|currentPin|\.pin\b|password)/i.test(script), false);
  assert.equal(/console\.\w+\([^)]*(password|apiSessionToken|apiKey)/i.test(adminUi), false);

  // Portal handler MUST use playerInteractWithBlock and MUST NOT rely on item frames.
  assert.equal(script.includes('world.beforeEvents?.itemUseOn'), false);
  assert.equal(script.includes('world.beforeEvents?.playerInteractWithBlock'), true);
  assert.equal(script.includes('findTopItemFrame'), false);
  assert.equal(script.includes('frameItemMemory'), false);
  assert.equal(script.includes('minecraft:frame'), false);

  // Contributive mode set aside; My PCD host confirmation uses FB username, not MC username.
  assert.equal(script.includes('Choose Shared PCD Type'), false);
  assert.equal(script.includes("PCD Host's Minecraft username"), false);
  assert.equal(script.includes('fb.common.host_fb_user'), true);
  assert.equal(/contributive/i.test(script), false);
  assert.equal(/contributive/i.test(adminUi), false);

  for (const token of [
    'transferPlayer', 'kickIfApiDown', 'openStenDashboard', 'futurebridge:sten', 'futurebridge:pen',
    'kickPlayerById', 'fb_visitor_shield', 'before.entityHurt', 'fb_sync_error',
    'fb.portal.teleported_to', 'fb.consent.accepted_with_name', 'tellRaw', 'actionBarRaw', 'broadcastRaw',
    'promptPcdOwnerConfirmation', '/v1/pcd/pin/verify', 'autoIfSyncState',
    'clearAllLocalItems', 'isAutoIsync', 'syncOrigin: "fsync"',
    'QUARTZ_BLOCK_IDS', 'minecraft:smooth_quartz', 'detectQuartzPortal',
    'openPortalTargetForm', 'fb.portal.link_title', '/v1/portals/targets', 'syncPortalStates',
    'PORTAL_COUNTDOWN_MS = 5000', 'PORTAL_ARRIVAL_GRACE_MS = 10000',
    'portalCountdowns', 'portalArrivalGrace', 'portalMustExit', 'portalTransferring',
    'fb.portal.op_only',
    'BlockPermutation.resolve', 'futurebridge:axis', '4x5 quartz portal frame',
    '/v1/portals/arrival', '/v1/portals/arrival/consume', 'consumePortalArrival', 'player.teleport',
    'forceAutoIfSyncCached', 'sharedPcdEnabledCached', 'panicModeCached', 'lockdownModeCached',
    'scheduleChatPoll', '/v1/presence/batch', 'lastKnownPortalVersion',
    'promptManualSpiApproval', '/v1/spi/approve', 'pending-approval',
    'FutureBridge server access was revoked', 'setSyncIndicator', 'fb_sync_active',
    'fb_sync_done', 'syncMessagesState', '/v1/ppi/sync-messages',
    '/v1/pcd/management-request/respond', 'fb.menu.profile', 'fb.menu.cloud', 'fb.menu.join_cloud',
    'fb.profile.title', 'fb.cloud.title', 'fb.cloud.role_primary', 'fb.cloud.role_secondary',
    'fb.cloud.share_enable_title', 'processPendingKicks', 'rawLines', '/v1/portals/wake',
    'fb.msg.manual_store_disabled',
    'fb.msg.manual_restore_disabled', 'fb.profile.btn_auto_forced',
    'promptSetPinAfterRecover', '/v1/pcd/pin/reset-after-recover', 'confirmHostFbUsername',
    'minecraft:nausea', 'minecraft:portal_reverse_particle', 'spawnParticle',
    'crossMessagingState', '/v1/ppi/cross-messaging', '/v1/chat/send', '/v1/chat/poll', 'futurebridge:xchat',
    '/v1/portals/activate', '/v1/portals/lookup', '/v1/portals/unregister',
    '/v1/ppi/op-management', '/v1/pcd/op-management', 'openMyApiMenu', 'options.bearerToken',
    'GameMode', 'player.setGameMode', 'restoreExtendedPlayerState',
    'syncPlayerNameTag', '/v1/pcd/join/preview', '/v1/pcd/merge-own',
    'fb.join.confirm_title', 'fb.join.btn_dormant', 'fb.join.btn_merge',
    'fb.cloud.merge_title', 'fb.recover.title',
    'showFormWithRetry', 'unmountPlayerSafely', 'minecraft:weakness',
    'entityDie', 'home-respawn/queue', 'isHomeRespawn', 'fb.pen.opening',
    'fb.profile.export_reused', 'fb.death.respawn_home', 'fb.portal.unmounted',
    'futurebridge:ctp', 'parseCtpArgs', '/v1/ctp/request', 'homeJoinOnlyCached',
    'syncedDifficultyCached', 'fb.death.slain_by', 'fb.portal.flow_blocked',
    'fb.board.global', 'fb.board.local', 'fb.board.private'
  ]) {
    assert.equal(script.includes(token), true, `Expected ${token} in main.js`);
  }
  assert.equal(script.includes('name: "futurebridge:pendashboard"'), false);
  assert.equal(script.includes('name: "futurebridge:stendashboard"'), false);

  // Contributive mode set aside; My PCD host confirmation uses FB username, not MC username.
  assert.equal(script.includes('Choose Shared PCD Type'), false);
  assert.equal(script.includes("PCD Host's Minecraft username"), false);
  assert.equal(script.includes('fb.common.host_fb_user'), true);
  assert.equal(/contributive/i.test(script), false);
  assert.equal(/contributive/i.test(adminUi), false);

  for (const token of [
    '/v1/api-admin/status', '/v1/api-admin/register',
    '/v1/api-admin/login', '/v1/api-admin/summary', '/v1/api-admin/db/freeze',
    '/v1/api-admin/db/reset', '/v1/api-admin/db/refactor',
    '/v1/api-admin/ppi/inspect', '/v1/api-admin/ppi/action',
    '/v1/api-admin/pcd/inspect', '/v1/api-admin/pcd/action',
    'My API — First-Time Register',
    'Manage PCD — Denied',
    '/v1/api-admin/settings/force-auto-if-sync', '/v1/api-admin/settings/shared-pcd',
    'Disable Force Auto IF-Sync', 'Enable Force Auto IF-Sync',
    'Disable Shared PCD', 'Enable Shared PCD', '"Reset PIN"', 'action: "reset_pin"',
    '/v1/api-admin/settings/cross-messaging', '/v1/api-admin/pcd/request-management',
    'Request Management Access',
    'kickPlayerById', 'Delete Privacy Export', 'delete_export',
    'if (pcd.sharingEnabled) form.button("Memberlist")'
  ]) {
    assert.equal(adminUi.includes(token), true, `Expected ${token} in api-admin-ui.js`);
  }
  assert.equal(/if \(ab\.requiresRejoin\) kickAllOnlinePlayers/.test(adminUi), false);
  const latestScript = fs.readFileSync(path.resolve(__dirname, '../addon/releases/functional/FutureBridge-Addon-1.121926.64/scripts/main.js'), 'utf8');
  assert.doesNotMatch(latestScript, /isServerConfigured/, 'isServerConfigured is undefined in main.js; use bridgeConfig/isEnrolled');
  assert.match(latestScript, /visitorModeApplies\(player\)[\s\S]{0,120}portalCountdowns\.delete\(player\.id\)/, 'Portal loop must block players in Visitor Mode');
  assert.match(latestScript, /isAutoIsync\s*&&\s*hadLocalFsync\s*&&\s*hasCloudFsync/, 'Auto I-Sync must only clear local items if THIS server previously verified a leave F-Sync');

  // Issue #25: Active .64 BP and .48 RP must not contain CocoaSMP or Gildma references.
  assert.equal(/cocoasmp|gildma/i.test(latestScript), false, 'Active .64 main.js must not reference CocoaSMP or Gildma');
  assert.equal(/xuid/i.test(latestScript), false, 'Active .64 main.js must not reference XUIDs');

  // Issue #2: Join-policy enforcement must defer kicks/transfers until NetherNet spawn settles.
  assert.equal(latestScript.includes('JOIN_POLICY_SETTLE_MS'), true, 'Expected JOIN_POLICY_SETTLE_MS settle window');
  assert.equal(latestScript.includes('schedulePostSpawnAction'), true, 'Expected schedulePostSpawnAction helper');
  assert.equal(latestScript.includes('playerInitialSpawnAt.set(player.id, Date.now())'), true, 'Expected initialSpawn timestamp tracking');
  assert.match(latestScript, /async function enforceForceNewcomersHome[\s\S]{0,2000}schedulePostSpawnAction\(player,\s*\(\)\s*=>\s*kickPlayer\(player,\s*reason\)\)/, 'Force-Newcomers-Home must use deferred post-spawn kick');
  assert.match(latestScript, /async function enforceLastSessionJoin[\s\S]{0,2000}schedulePostSpawnAction\(player,\s*\(\)\s*=>\s*\{[\s\S]{0,160}transferPlayer\(player/, 'Last-Session redirect must use deferred post-spawn transfer');

  // Issues #3 & #26: Portals must clear on unconfigured/deregistered/removed states and reconcile unloaded chunks.
  assert.equal(latestScript.includes('clearAllKnownPortals'), true, 'Expected clearAllKnownPortals helper');
  assert.equal(latestScript.includes('pendingPortalClears'), true, 'Expected pendingPortalClears queue for unloaded chunks');
  assert.equal(latestScript.includes('reconcilePortalsForLoadedChunks'), true, 'Expected reconcilePortalsForLoadedChunks helper');
  assert.match(latestScript, /async function syncPortalStates[\s\S]{0,200}isBridgeUnconfiguredOrRevoked\(\)[\s\S]{0,80}clearAllKnownPortals/, 'syncPortalStates must clear portals when unconfigured or revoked instead of early-returning');
  assert.match(latestScript, /onResetServerConfig:[\s\S]{0,400}clearAllKnownPortals\(\)/, 'STEN reset must clear active portals');
  assert.match(latestScript, /heartbeat\.status === 401 \|\| heartbeat\.status === 403 \|\| heartbeat\.status === 404[\s\S]{0,400}clearAllKnownPortals\(\)/, 'Deregistered/revoked heartbeat must clear active portals');

  // Issue #14: Custom Portal Dimensions (4x5 to 23x23) in active .64 BP and .48 RP.
  assert.equal(latestScript.includes('PORTAL_MIN_WIDTH = 4'), true, 'Expected PORTAL_MIN_WIDTH = 4');
  assert.equal(latestScript.includes('PORTAL_MAX_WIDTH = 23'), true, 'Expected PORTAL_MAX_WIDTH = 23');
  assert.equal(latestScript.includes('PORTAL_MIN_HEIGHT = 5'), true, 'Expected PORTAL_MIN_HEIGHT = 5');
  assert.equal(latestScript.includes('PORTAL_MAX_HEIGHT = 23'), true, 'Expected PORTAL_MAX_HEIGHT = 23');
  assert.equal(latestScript.includes('normalizePortalWidth'), true, 'Expected normalizePortalWidth helper');
  assert.equal(latestScript.includes('normalizePortalHeight'), true, 'Expected normalizePortalHeight helper');
  assert.match(latestScript, /function detectQuartzPortal\(dim, hitLoc\)[\s\S]{0,3600}return \{ originX: ox, originY, originZ: oz, axis, width, height \};/, 'detectQuartzPortal must return width and height via boundary-walk');
  assert.match(latestScript, /\/v1\/portals\/activate[\s\S]{0,350}width[\s\S]{0,60}height/, '/v1/portals/activate payload must include width and height');
  assert.match(latestScript, /function findPortalAt\(dimId, loc\)[\s\S]{0,500}p\.originY \+ height - 1[\s\S]{0,200}p\.originX \+ width - 1/, 'findPortalAt must use dynamic width/height bounds');
  assert.match(latestScript, /async function consumePortalArrival[\s\S]{0,3500}arrival\.originX \+ arrivalWidth \/ 2\.0[\s\S]{0,160}arrival\.originZ \+ arrivalWidth \/ 2\.0/, 'consumePortalArrival must center arrival dynamically using portal width');
  assert.match(latestScript, /function clearConnectedPortalBlocks\(dim, startLoc\)[\s\S]{0,400}cleared < 500[\s\S]{0,300}Math\.abs\(cur\.x - sx\) > 23/, 'clearConnectedPortalBlocks must support clearing up to 23x23 portals');
  assert.match(latestScript, /function fillPortalInterior\(dim, originX, originY, originZ, axis, blockTypeId, width = PORTAL_DEFAULT_WIDTH, height = PORTAL_DEFAULT_HEIGHT\)/, 'fillPortalInterior must accept optional width and height');

  const latestRpDir = path.resolve(__dirname, '../addon/releases/functional/FutureBridge-RP-1.121926.48');
  const latestRpLangs = JSON.parse(fs.readFileSync(path.join(latestRpDir, 'texts/languages.json'), 'utf8'));
  assert.equal(latestRpLangs.length, 29);
  const latestEnText = fs.readFileSync(path.join(latestRpDir, 'texts/en_US.lang'), 'utf8');
  const latestEnLineCount = latestEnText.trim().split('\n').length;
  assert.match(latestEnText, /^fb\.portal\.waiting_pair=.*4x5 to 23x23/m, 'en_US waiting_pair must reference 4x5 to 23x23');
  assert.match(latestEnText, /^fb\.portal\.invalid_frame=.*4x5 to 23x23/m, 'en_US invalid_frame must reference 4x5 to 23x23');
  for (const locale of latestRpLangs) {
    const localeText = fs.readFileSync(path.join(latestRpDir, `texts/${locale}.lang`), 'utf8');
    assert.equal(localeText.trim().split('\n').length, latestEnLineCount, `Locale ${locale}.lang must preserve identical line count`);
    assert.match(localeText, /^fb\.portal\.waiting_pair=.*23x23/m, `Locale ${locale}.lang waiting_pair must reference 23x23`);
    assert.match(localeText, /^fb\.portal\.invalid_frame=.*23x23/m, `Locale ${locale}.lang invalid_frame must reference 23x23`);
  }
});
