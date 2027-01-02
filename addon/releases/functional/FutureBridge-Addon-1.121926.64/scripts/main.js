import { world, system, ItemStack, EnchantmentTypes, EquipmentSlot, EntityComponentTypes, BlockPermutation, CommandPermissionLevel, CustomCommandStatus, CustomCommandParamType, GameMode, ScriptEventSource } from "@minecraft/server";
import { ActionFormData, ModalFormData } from "@minecraft/server-ui";
import { http, HttpRequest, HttpRequestMethod, HttpHeader } from "@minecraft/server-net";
import { transferPlayer } from "@minecraft/server-admin";
import { openMyApiMenu } from "./api-admin-ui.js";
import { parseCtpArgs, resolveCoordToken, resolveLocalPlayers } from "./ctp.js";
import { createCustomPcdBridge } from "./custom-pcd-bridge.js";
import { findSafeEntityExit, isPointInPortalAabb } from "./entity-spawn.js";
import {
  ENTITY_MAX_BATCH_SIZE,
  SPAWNED_TRANSFERS_MAX_IDS,
  isEntityTransferFeatureEnabled,
  isHorseMountType,
  serializeEntityForTransfer,
  pruneSpawnedTransferJournal
} from "./entity-serialize.js";
import {
  MODE_B_DWELL_MS,
  MODE_B_MAX_QUEUE_SIZE,
  MODE_B_QUEUE_TTL_MS,
  isModeBEntityTransferEnabled,
  isCompositeVehicleType,
  evaluateOwnerPresence,
  createModeBDwellTracker,
  isChunkLoadedAt,
  createChunkLoadSpawnQueue,
  buildCompositeVehicleGroup
} from "./entity-mode-b.js";

const CONFIG_KEYS = {
  apiUrl: "futurebridge:api_url",
  serverId: "futurebridge:server_id",
  serverName: "futurebridge:server_name",
  serverToken: "futurebridge:server_token"
};
const KNOWN_PORTALS_KEY = "futurebridge:known_portals";
const JOIN_POLICY_SETTLE_MS = 5000;
let bridgeConfig;
let enrollmentVerified = false;
let enrollmentCheckAttempted = false;
let enrollmentAuthRejected = false;
let verificationInProgress = false;
const COMMAND_COOLDOWN_MS = 10000;
const MAX_CONTAINER_DEPTH = 8;
const PORTAL_COLORS = new Set(["cyan", "emerald", "amber", "rose", "violet", "azure"]);
const portalCooldowns = new Map();
const portalCountdowns = new Map();
const portalArrivalGrace = new Map();
const portalMustExit = new Set();
const portalTransferring = new Set();
let cachedPortals = [];
const knownPortals = new Map();
const pendingPortalClears = new Map();
let unreconciledPortalSync = false;
const playerInitialSpawnAt = new Map();
const pendingJoinActions = new Map();
const PORTAL_COUNTDOWN_MS = 5000;
const PORTAL_ARRIVAL_GRACE_MS = 15000;
const autoIfSyncState = new Map();
let forceAutoIfSyncCached = true;
let sharedPcdEnabledCached = true;
let homeRespawnEnabledCached = true;
let homeJoinOnlyCached = true;
let lastSessionJoinCached = false;
let forceNewcomersHomeCached = true;
const lastLeavePositions = new Map();
const lastSessionRedirected = new Set();
let syncedDifficultyCached = "normal";
let lastAppliedDifficulty = "";
let lastAppliedWorldSyncHash = "";
let portalsEnabledCached = true;
let homeServerCached = null;
let panicModeCached = false;
let lockdownModeCached = false;
const PENDING_COMMITS_KEY = "fb_pending_commits";
const SPAWNED_TRANSFERS_KEY = "fb_spawned_transfers";
const PORTAL_MUST_EXIT_KEY = "fb_portal_must_exit";
let experimentalFeaturesCached = { entityPortalSync: false, customPcdEntries: false };
let entityTransferPolicyCached = {
  enabled: false,
  mode: "companions_only",
  maxBatchSize: ENTITY_MAX_BATCH_SIZE,
  allowlist: [],
  denylist: ["minecraft:villager_v2"]
};
let entitySpawnPollInFlight = false;
const modeBDwellTracker = createModeBDwellTracker({ dwellMs: MODE_B_DWELL_MS });
const modeBSpawnQueue = createChunkLoadSpawnQueue({ maxSize: MODE_B_MAX_QUEUE_SIZE, ttlMs: MODE_B_QUEUE_TTL_MS });
let modeBScanInFlight = false;
const entityPendingCommits = new Map();
let entitySpawnedTransfers = [];
const pendingDeathTransfers = new Set();
let lastKnownPortalVersion = 0;
let lastChatActivityMs = 0;
const activeSyncCount = new Map();
const syncClearTimers = new Map();
const syncMessagesState = new Map();

function setSyncIndicator(player, state) {
  if (!isPlayerValid(player)) return;
  try {
    const mode = state === true ? "active" : (state === false ? "done" : String(state || "done"));
    const existingTimer = syncClearTimers.get(player.id);
    if (existingTimer !== undefined) {
      system.clearRun(existingTimer);
      syncClearTimers.delete(player.id);
    }
    if (mode === "error") {
      activeSyncCount.delete(player.id);
      player.onScreenDisplay.setTitle("fb_sync_error", { fadeInDuration: 0, stayDuration: 120, fadeOutDuration: 0 });
      const tid = system.runTimeout(() => {
        syncClearTimers.delete(player.id);
        if (isPlayerValid(player)) {
          try { player.onScreenDisplay.setTitle("fb_sync_done", { fadeInDuration: 0, stayDuration: 1, fadeOutDuration: 0 }); } catch {}
        }
      }, 100);
      syncClearTimers.set(player.id, tid);
      return;
    }
    const prev = activeSyncCount.get(player.id) || 0;
    const next = Math.max(0, prev + (mode === "active" ? 1 : -1));
    if (next === 0) activeSyncCount.delete(player.id);
    else activeSyncCount.set(player.id, next);

    if (next > 0) {
      if (prev === 0) {
        player.onScreenDisplay.setTitle("fb_sync_active", { fadeInDuration: 0, stayDuration: 200, fadeOutDuration: 0 });
      }
      // Safety auto-clear after 8s so the indicator can NEVER remain stuck on screen.
      const tid = system.runTimeout(() => {
        activeSyncCount.delete(player.id);
        syncClearTimers.delete(player.id);
        if (isPlayerValid(player)) {
          try { player.onScreenDisplay.setTitle("fb_sync_done", { fadeInDuration: 0, stayDuration: 1, fadeOutDuration: 0 }); } catch {}
        }
      }, 160);
      syncClearTimers.set(player.id, tid);
    } else if (prev > 0) {
      // Non-empty marker guarantees Bedrock replaces #hud_title_text_string immediately (empty "" is ignored on some BDS builds!).
      player.onScreenDisplay.setTitle("fb_sync_done", { fadeInDuration: 0, stayDuration: 1, fadeOutDuration: 0 });
    }
  } catch {}
}
const crossMessagingState = new Map();
let chatCursor = 0;
let chatCursorInitialized = false;
const onboarding = new Map();
const onboardingInFlight = new Map();
const activeConsentPrompts = new Set();
const localOperations = new Set();
const ADDON_VERSION = "1.121926.64";
let activeSpiPoll = null; // { requestId, pollToken, apiUrl, expiresAtMs, intervalId }
const MASTER_ENDER_CHEST_ENABLED = false;
const activeMecProxies = new Map(); // playerRuntimeId -> { playerId, entity, lockToken, dim, loc, visualKey, lastHash, openedAtMs, lastActiveMs, lookAwayTicks }
const activeMecVisuals = new Map(); // blockKey -> { dim, loc, visual, count, closeTimerId }
const MEC_DIR_TO_YAW = { south: 0, west: 90, north: 180, east: -90 };
const pendingEntityRollbacks = new Map(); // playerRuntimeId -> { timeoutId, ownerPlayerId, sourceServerId }
const MANIFEST_VERSION = "1.0.56";
function syncPlayerNameTag(player, summary) {
  if (!isPlayerValid(player)) return;
  try {
    const desired = (summary && typeof summary.displayHostUsername === "string" && summary.displayHostUsername.trim())
      ? summary.displayHostUsername.trim()
      : player.name;
    if (player.nameTag !== desired) player.nameTag = desired;
  } catch {}
}
const PREFIX = "§b[FutureBridge]§r ";
const CLAIM_LEASE_MS = 120000;
const quickSetupPrompted = new Set();

function isOperator(player) {
  try {
    const lvl = player.playerPermissionLevel;
    return lvl === 2 || lvl === "Operator" || Number(lvl) >= 2;
  } catch { return false; }
}
function cancelPendingJoinAction(playerId) {
  const existing = pendingJoinActions.get(playerId);
  if (existing !== undefined) {
    try { system.clearRun(existing); } catch {}
    pendingJoinActions.delete(playerId);
  }
}
// Wait for the Bedrock client's NetherNet initial spawn handshake to settle before kicking or transferring.
function schedulePostSpawnAction(player, actionFn, { minDelayTicks = 40 } = {}) {
  if (!isPlayerValid(player)) return;
  const pid = player.id;
  cancelPendingJoinAction(pid);
  const spawnedAt = playerInitialSpawnAt.get(pid) || 0;
  const remainingMs = spawnedAt ? Math.max(0, JOIN_POLICY_SETTLE_MS - (Date.now() - spawnedAt)) : 0;
  const delayTicks = Math.max(minDelayTicks, Math.ceil(remainingMs / 50));
  const tid = system.runTimeout(() => {
    pendingJoinActions.delete(pid);
    if (!isPlayerValid(player)) return;
    try { actionFn(); } catch (err) {
      console.warn(`[FutureBridge Security] Deferred join action failed: ${err}`);
    }
  }, delayTicks);
  pendingJoinActions.set(pid, tid);
}
async function enforceLastSessionJoin(player, { playerId = null, hadArrival = false, lastServerId = null, lastSessionJoin = null, playerRef = "player" } = {}) {
  const hasCreds = !!(bridgeConfig?.apiUrl && bridgeConfig?.serverId && bridgeConfig?.serverToken);
  if (!isPlayerValid(player) || !playerId || hadArrival || !hasCreds) return false;
  if (lastSessionRedirected.has(player.id)) return true;
  if (typeof lastSessionJoin === "boolean") lastSessionJoinCached = lastSessionJoin;
  if (!enrollmentVerified) {
    try { await verifyEnrollment({ wait: true }); } catch {}
  }
  if (!lastSessionJoinCached) return false;
  const here = currentServerId();
  // Critical guard: NEVER redirect or teleport if the player is already joining the server they last played on!
  if (!lastServerId || lastServerId === here) return false;
  try {
    const resp = await apiRequest('/v1/last-session/redirect', HttpRequestMethod.Post, {
      serverId: here,
      playerId
    });
    const body = parseBody(resp, "Last Session Redirect");
    if (resp.status === 200 && body.redirect && body.transferHost && body.transferPort) {
      lastSessionRedirected.add(player.id);
      portalTransferring.add(player.id);
      const targetName = body.serverName || body.serverId;
      console.warn(`[FutureBridge Security] Last-Session redirect for ${playerRef}; from=${here} -> target=${body.serverId}`);
      tell(player, `Redirecting you to your last session on ${targetName}...`);
      schedulePostSpawnAction(player, () => {
        unmountPlayerSafely(player);
        transferPlayer(player, { hostname: body.transferHost, port: Number(body.transferPort) });
      });
      return true;
    }
    if (resp.status === 409 && (body.error === "target_offline" || body.error === "missing_endpoint")) {
      if (isOperator(player)) {
        console.warn(`[FutureBridge Security] Last-Session redirect skipped for operator ${playerRef} (${body.error}: ${body.serverId})`);
        return false;
      }
      const reason = `Your last session was on ${body.serverName || body.serverId}, which is currently unavailable.`;
      tell(player, reason);
      schedulePostSpawnAction(player, () => kickPlayer(player, reason));
      return true;
    }
  } catch (err) {
    console.warn(`[FutureBridge Security] Last-Session redirect error for ${playerRef}: ${err}`);
  }
  return false;
}

async function enforceForceNewcomersHome(player, { hasPpi = false, forceNewcomersHome = null, homeServer = null, playerRef = "player" } = {}) {
  const hasCreds = !!(bridgeConfig?.apiUrl && bridgeConfig?.serverId && bridgeConfig?.serverToken);
  if (!isPlayerValid(player) || hasPpi || !hasCreds) return false;
  if (typeof forceNewcomersHome === "boolean") forceNewcomersHomeCached = forceNewcomersHome;
  if (homeServer !== null && homeServer !== undefined) homeServerCached = homeServer;
  if (!homeServerCached || !enrollmentVerified) {
    try { await verifyEnrollment({ wait: true }); } catch {}
  }
  if (!forceNewcomersHomeCached || !homeServerCached || !homeServerCached.serverId) return false;
  const here = currentServerId();
  const homeId = homeServerCached.serverId;
  if (here === homeId) return false;
  if (isOperator(player)) {
    console.warn(`[FutureBridge Security] Force-Newcomers-Home bypassed for operator ${playerRef}; server=${here}; home=${homeId}`);
    return false;
  }
  const targetName = homeServerCached.serverName || homeId;
  const reason = `New players must join through the Home Server (${targetName}) first.`;
  console.warn(`[FutureBridge Security] Force-Newcomers-Home deferred kick for ${playerRef}; server=${here}; home=${homeId}`);
  tell(player, reason);
  schedulePostSpawnAction(player, () => kickPlayer(player, reason));
  return true;
}

async function enforceHomeJoinOnly(player, { hadArrival = false, lastServerId = null, homeJoinOnly = null, homeServer = null, playerRef = "player" } = {}) {
  const hasCreds = !!(bridgeConfig?.apiUrl && bridgeConfig?.serverId && bridgeConfig?.serverToken);
  if (!isPlayerValid(player) || hadArrival || !hasCreds) return false;
  if (typeof homeJoinOnly === "boolean") homeJoinOnlyCached = homeJoinOnly;
  if (homeServer !== null && homeServer !== undefined) homeServerCached = homeServer;
  if (!homeServerCached || !enrollmentVerified) {
    try { await verifyEnrollment({ wait: true }); } catch {}
  }
  if (!homeJoinOnlyCached || !homeServerCached || !homeServerCached.serverId) return false;
  const here = currentServerId();
  const homeId = homeServerCached.serverId;
  if (here === homeId) return false;
  // Rule: If the player's last played server was the Home Server (or unset for a brand-new player),
  // direct-joining a non-home server without a portal arrival ticket is blocked.
  // Players who last logged off on this non-home server (e.g., SurvivalServer) may rejoin it directly.
  const cameFromHome = !lastServerId || lastServerId === homeId;
  if (!cameFromHome) return false;
  if (isOperator(player)) {
    console.warn(`[FutureBridge Security] Home-Only Join bypassed for operator ${playerRef}; server=${here}; lastServer=${lastServerId || "none"}; home=${homeId}`);
    return false;
  }
  const targetName = homeServerCached.serverName || homeId;
  const reason = `Please join through the Home Server (${targetName}) and travel via portal.`;
  console.warn(`[FutureBridge Security] Home-Only Join deferred kick for ${playerRef}; server=${here}; lastServer=${lastServerId || "none"}; home=${homeId}`);
  tell(player, reason);
  schedulePostSpawnAction(player, () => kickPlayer(player, reason));
  return true;
}
function kickPlayer(player, reason) {
  if (!isPlayerValid(player)) return;
  const safeReason = String(reason || "Please rejoin.").replace(/[\r\n"]+/g, " ").trim().slice(0, 180);
  const safeName = String(player.name || "").replace(/["\r\n]+/g, "");
  try {
    player.dimension.runCommand(`kick "${safeName}" ${safeReason}`);
  } catch (error) {
    try {
      world.getDimension("overworld").runCommand(`kick "${safeName}" ${safeReason}`);
    } catch (e2) {
      console.warn(`[FutureBridge Security] Could not kick player: ${error} / ${e2}`);
    }
  }
}
function kickAllOnlinePlayers(reason) {
  for (const p of world.getAllPlayers()) kickPlayer(p, reason);
}
function kickPlayerById(targetPlayerId, reason) {
  if (!targetPlayerId) return false;
  let kicked = false;
  for (const p of world.getAllPlayers()) {
    const s = onboarding.get(p.id);
    if (s?.playerId === targetPlayerId) {
      onboarding.delete(p.id);
      kickPlayer(p, reason);
      kicked = true;
    }
  }
  return kicked;
}
function processPendingKicks(pendingKicks) {
  if (!Array.isArray(pendingKicks) || !pendingKicks.length) return;
  for (const k of pendingKicks) {
    if (k?.playerId) kickPlayerById(k.playerId, k.reason || "Your FutureBridge account was updated. Please rejoin.");
  }
}
function kickIfApiDown(player) {
  if (!isPlayerValid(player)) return;
  if (!bridgeConfig?.apiUrl || !bridgeConfig?.serverId || !bridgeConfig?.serverToken) return;
  if (enrollmentVerified || !enrollmentCheckAttempted || enrollmentAuthRejected) return;
  if (isOperator(player)) {
    tellRaw(player, "fb.msg.op_api_down");
    return;
  }
  const reason = "FutureBridge API is currently unavailable. To protect your Player Cloud Data, access is temporarily paused. Please try again later.";
  try {
    player.dimension.runCommand(`kick "${player.name.replace(/"/g, "")}" ${reason}`);
  } catch (error) {
    console.warn(`[FutureBridge Security] Could not kick non-operator on API outage: ${error}`);
  }
}
const ARMOR_AND_OFFHAND_SLOTS = [
  ["Head", EquipmentSlot?.Head ?? "Head"],
  ["Chest", EquipmentSlot?.Chest ?? "Chest"],
  ["Legs", EquipmentSlot?.Legs ?? "Legs"],
  ["Feet", EquipmentSlot?.Feet ?? "Feet"],
  ["Offhand", EquipmentSlot?.Offhand ?? "Offhand"]
];

function isPlayerValid(player) {
  try { return !!player && player.isValid !== false; } catch { return false; }
}
function logPlayerRef(player, session) {
  if (session?.playerId) return `playerId=${session.playerId}`;
  return `runtime=${player?.id ?? "unknown"}`;
}
function tell(player, message) { if (!isPlayerValid(player)) return; try { player.sendMessage(PREFIX + message); } catch {} }
function rawTrans(key, withArgs = []) {
  return withArgs.length ? { translate: key, with: withArgs.map(v => String(v ?? "")) } : { translate: key };
}
function rawLines(parts) {
  const rawtext = [];
  for (let i = 0; i < parts.length; i++) {
    if (!parts[i]) continue;
    if (rawtext.length) rawtext.push({ text: "\n" });
    rawtext.push(typeof parts[i] === "string" ? { text: parts[i] } : parts[i]);
  }
  return { rawtext };
}
function tellRaw(player, key, withArgs = []) {
  if (!isPlayerValid(player)) return;
  try { player.sendMessage({ rawtext: [{ text: PREFIX }, rawTrans(key, withArgs)] }); } catch {}
}
function actionBarRaw(player, key, withArgs = []) {
  if (!isPlayerValid(player)) return;
  try { player.onScreenDisplay.setActionBar({ rawtext: [rawTrans(key, withArgs)] }); } catch {}
}
function broadcastRaw(key, withArgs = []) {
  try { world.sendMessage({ rawtext: [rawTrans(key, withArgs)] }); } catch {}
}
async function showFormWithRetry(player, form, maxRetries = 8, delayTicks = 25) {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (!isPlayerValid(player)) return { canceled: true };
    const result = await form.show(player);
    if (!result.canceled || result.cancelationReason !== "UserBusy" || attempt === maxRetries) return result;
    await new Promise(resolve => system.runTimeout(resolve, delayTicks));
  }
  return { canceled: true };
}
function unmountPlayerSafely(player) {
  if (!isPlayerValid(player)) return false;
  try {
    const riding = player.getComponent("minecraft:riding");
    if (riding?.entityRidingOn) {
      try { player.runCommand("ride @s stop_riding"); } catch {}
      tellRaw(player, "fb.portal.unmounted");
      return true;
    }
  } catch {}
  return false;
}
function logDiagnostic(message) { console.warn(`[FutureBridge Diagnostic] ${message}`); }
function invalidateConsent(player) {
  const existing = onboarding.get(player?.id);
  if (existing) onboarding.set(player.id, { ...existing, consented: false, optionalPrompted: false });
  else if (player?.id) onboarding.delete(player.id);
}

function readBookState(item, record) {
  const isBookType = item.typeId === "minecraft:written_book" || item.typeId === "minecraft:writable_book";
  let bookComponent;
  try { bookComponent = item.getComponent("minecraft:book"); } catch {}
  if (!bookComponent) {
    if (isBookType) {
      record.stateWarnings = [...(record.stateWarnings || []), "book-content-not-serialized; minecraft:book component unavailable in this runtime"];
    }
    return;
  }
  const pages = [];
  let pageCount = 0;
  try { pageCount = Number.isInteger(bookComponent.pageCount) ? Math.max(0, Math.min(bookComponent.pageCount, 50)) : 0; }
  catch (error) { record.stateWarnings = [...(record.stateWarnings || []), `book-pagecount-read:${error}`]; return; }
  for (let i = 0; i < pageCount; i++) {
    let page = undefined;
    try {
      if (typeof bookComponent.getRawPageContent === "function") page = bookComponent.getRawPageContent(i);
      if (page === undefined && typeof bookComponent.getPageContent === "function") page = bookComponent.getPageContent(i);
    } catch (error) {
      record.stateWarnings = [...(record.stateWarnings || []), `book-page-${i}-read:${error}`];
      continue;
    }
    if (page === undefined || page === null) pages.push("");
    else if (typeof page === "string") pages.push(page);
    else pages.push(JSON.parse(JSON.stringify(page)));
  }
  const book = { signed: item.typeId === "minecraft:written_book", pages };
  try { if (typeof bookComponent.title === "string" && bookComponent.title.length) book.title = bookComponent.title; } catch {}
  try { if (typeof bookComponent.author === "string" && bookComponent.author.length) book.author = bookComponent.author; } catch {}
  if (book.title || book.author) book.signed = item.typeId === "minecraft:written_book" || book.signed;
  record.state.book = book;
}

function getItemContainer(item) {
  for (const id of ["minecraft:inventory", "minecraft:container"]) {
    try {
      const comp = item.getComponent(id);
      if (comp?.container) return { componentId: id, container: comp.container };
    } catch {}
  }
  return undefined;
}

function isBundleLike(typeId) {
  return typeof typeId === "string" && (typeId === "minecraft:bundle" || typeId.endsWith("_bundle") || typeId.includes("shulker_box"));
}

function readContainerState(item, record, depth) {
  const found = getItemContainer(item);
  if (!found) {
    if (isBundleLike(item.typeId)) {
      let available = "unknown";
      try {
        if (typeof item.getComponents === "function") available = item.getComponents().map(c => c?.typeId || "unknown").join(",");
      } catch {}
      record.stateWarnings = [...(record.stateWarnings || []), `container-component-unavailable; typeId=${item.typeId}; components=${available}`];
    }
    return;
  }
  const { componentId, container } = found;
  if (depth >= MAX_CONTAINER_DEPTH) {
    record.stateWarnings = [...(record.stateWarnings || []), `container-depth-limit-exceeded:${depth}`];
    return;
  }
  const items = [];
  for (let slot = 0; slot < container.size; slot++) {
    let nested;
    try { nested = container.getItem(slot); }
    catch (error) { record.stateWarnings = [...(record.stateWarnings || []), `container-slot-${slot}-read:${error}`]; continue; }
    if (!nested) continue;
    const nestedRecord = itemRecord(nested, slot, depth + 1);
    if (nestedRecord) items.push(nestedRecord);
  }
  if (items.length || isBundleLike(item.typeId)) {
    record.state.container = { componentId, size: container.size, items };
  }
}

function itemRecord(item, slot, depth = 0) {
  if (!item) return null;
  const record = { slot, typeId: item.typeId, amount: item.amount, state: {} };
  try { if (item.nameTag) record.state.nameTag = item.nameTag; } catch {}
  try {
    const durability = item.getComponent("minecraft:durability");
    if (durability) record.state.durability = { damage: durability.damage, maxDurability: durability.maxDurability };
  } catch (error) { record.stateWarnings = [...(record.stateWarnings || []), `durability-read:${error}`]; }
  try {
    const lore = typeof item.getLore === "function" ? item.getLore() : [];
    if (Array.isArray(lore) && lore.length) record.state.lore = lore;
  } catch (error) { record.stateWarnings = [...(record.stateWarnings || []), `lore-read:${error}`]; }
  try {
    const enchantable = item.getComponent("minecraft:enchantable");
    if (enchantable && typeof enchantable.getEnchantments === "function") {
      const enchantments = enchantable.getEnchantments().map(enchantment => ({ typeId: enchantment.type?.id, level: enchantment.level }))
        .filter(enchantment => typeof enchantment.typeId === "string" && Number.isInteger(enchantment.level));
      if (enchantments.length) record.state.enchantments = enchantments;
    }
  } catch (error) { record.stateWarnings = [...(record.stateWarnings || []), `enchantment-read:${error}`]; }
  try { if (typeof item.keepOnDeath === "boolean" && item.keepOnDeath) record.state.keepOnDeath = true; } catch {}
  try { if (typeof item.lockMode === "string" && item.lockMode !== "none") record.state.lockMode = item.lockMode; } catch {}
  readBookState(item, record);
  readContainerState(item, record, depth);
  if (!Object.keys(record.state).length) delete record.state;
  return record;
}

function applyBookState(stack, book, label) {
  if (!book || typeof book !== "object") return;
  const bookComponent = stack.getComponent("minecraft:book");
  if (!bookComponent) throw new Error(`${label} has book data but minecraft:book component is unavailable`);
  const pages = Array.isArray(book.pages) ? book.pages : [];
  if (pages.length) {
    if (typeof bookComponent.setContents === "function") {
      bookComponent.setContents(pages);
    } else if (typeof bookComponent.setPageContent === "function") {
      for (let i = 0; i < pages.length; i++) bookComponent.setPageContent(i, pages[i]);
    } else {
      throw new Error(`${label} has book pages but no writable book setter is exposed`);
    }
  }
  if (book.signed) {
    if (typeof bookComponent.signBook !== "function") {
      throw new Error(`${label} is a signed book but signBook is unavailable in this runtime`);
    }
    const title = typeof book.title === "string" ? book.title.slice(0, 16) : "Untitled";
    const author = typeof book.author === "string" ? book.author : "Unknown";
    bookComponent.signBook(title, author);
  }
}

function applyContainerState(stack, containerState, label, depth) {
  if (!containerState || typeof containerState !== "object") return;
  const items = Array.isArray(containerState.items) ? containerState.items : [];
  if (!items.length) return;
  if (depth >= MAX_CONTAINER_DEPTH) throw new Error(`${label} exceeds maximum container nesting depth (${MAX_CONTAINER_DEPTH})`);
  const found = getItemContainer(stack);
  if (!found) throw new Error(`${label} has nested contents but no item inventory/container component is exposed`);
  const { container } = found;
  for (const nestedRecord of items) {
    const nestedStack = prepareItem(nestedRecord, `${label} -> ${nestedRecord?.typeId || "unknown"}`, depth + 1);
    const slot = nestedRecord?.slot;
    let placed = false;
    if (Number.isInteger(slot) && slot >= 0 && slot < container.size) {
      try {
        if (!container.getItem(slot)) {
          container.setItem(slot, nestedStack);
          placed = true;
        }
      } catch {}
    }
    if (!placed) {
      const leftover = container.addItem(nestedStack);
      if (leftover) throw new Error(`${label} container could not fit nested item ${nestedRecord?.typeId || "unknown"}`);
    }
  }
}

function applyItemState(stack, state, label, depth = 0) {
  if (!state || typeof state !== "object") return;
  if (state.book) applyBookState(stack, state.book, label);
  if (typeof state.nameTag === "string" && state.nameTag.length) stack.nameTag = state.nameTag;
  if (Array.isArray(state.lore) && typeof stack.setLore === "function") stack.setLore(state.lore);
  if (state.durability && Number.isInteger(state.durability.damage)) {
    const durability = stack.getComponent("minecraft:durability");
    if (!durability) throw new Error(`${label} has durability data but no durability component`);
    if (state.durability.damage < 0 || state.durability.damage > durability.maxDurability) throw new Error(`${label} has out-of-range durability damage`);
    durability.damage = state.durability.damage;
  }
  if (Array.isArray(state.enchantments) && state.enchantments.length) {
    const enchantable = stack.getComponent("minecraft:enchantable");
    if (!enchantable) throw new Error(`${label} has enchantments but no enchantable component`);
    for (const saved of state.enchantments) {
      if (typeof saved.typeId !== "string" || !Number.isInteger(saved.level) || saved.level < 1) throw new Error(`${label} has invalid enchantment data`);
      const type = EnchantmentTypes.get(saved.typeId);
      if (!type) throw new Error(`${label} uses unavailable enchantment type ${saved.typeId}`);
      enchantable.addEnchantment({ type, level: saved.level });
    }
  }
  if (state.container) applyContainerState(stack, state.container, label, depth);
  try { if (typeof state.keepOnDeath === "boolean") stack.keepOnDeath = state.keepOnDeath; } catch {}
  try { if (typeof state.lockMode === "string" && state.lockMode !== "none") stack.lockMode = state.lockMode; } catch {}
}

function collectExtendedPlayerState(player) {
  const globalState = { schemaVersion: 3, capturedAt: new Date().toISOString() };
  try { if (Number.isInteger(player.selectedSlotIndex)) globalState.selectedSlotIndex = player.selectedSlotIndex; } catch {}
  try {
    const health = player.getComponent("minecraft:health");
    if (health) globalState.health = { currentValue: health.currentValue, effectiveMax: health.effectiveMax };
  } catch {}
  try {
    const hunger = player.getComponent("minecraft:player.hunger");
    if (hunger) globalState.hunger = { currentValue: hunger.currentValue, effectiveMax: hunger.effectiveMax };
  } catch {}
  try {
    const saturation = player.getComponent("minecraft:player.saturation");
    if (saturation) globalState.saturation = { currentValue: saturation.currentValue, effectiveMax: saturation.effectiveMax };
  } catch {}
  try {
    const exhaustion = player.getComponent("minecraft:player.exhaustion");
    if (exhaustion) globalState.exhaustion = { currentValue: exhaustion.currentValue, effectiveMax: exhaustion.effectiveMax };
  } catch {}
  try {
    globalState.experience = {
      level: player.level,
      xpEarnedAtCurrentLevel: player.xpEarnedAtCurrentLevel,
      totalXpNeededForNextLevel: player.totalXpNeededForNextLevel
    };
  } catch {}
  try {
    const now = Date.now();
    const effects = typeof player.getEffects === "function" ? player.getEffects() : [];
    globalState.effects = effects.map(eff => ({
      typeId: eff.typeId,
      amplifier: eff.amplifier,
      durationTicks: eff.duration,
      expiresAtMs: now + Math.max(0, Number(eff.duration || 0)) * 50,
      showParticles: true
    }));
  } catch {}
  try {
    if (typeof player.getTags === "function") globalState.tags = player.getTags();
  } catch {}
  try {
    const breath = player.getComponent("minecraft:breathable");
    if (breath && Number.isFinite(breath.totalSupply)) globalState.airSupply = { totalSupply: breath.totalSupply };
  } catch {}
  try {
    const onFire = player.getComponent("minecraft:onfire");
    if (onFire && Number.isFinite(onFire.onFireTicksRemaining)) globalState.fireTicksRemaining = onFire.onFireTicksRemaining;
  } catch {}
  try {
    const absorptionEff = typeof player.getEffect === "function" ? player.getEffect("absorption") : null;
    if (absorptionEff && Number.isFinite(absorptionEff.duration)) {
      globalState.absorption = { amplifier: Number(absorptionEff.amplifier || 0), durationTicks: Number(absorptionEff.duration || 0) };
    }
  } catch {}
  try {
    if (typeof player.getDynamicPropertyIds === "function") {
      const dynProps = {};
      for (const id of player.getDynamicPropertyIds()) {
        if (typeof id !== "string" || id.startsWith("fb_internal_")) continue;
        try {
          const v = player.getDynamicProperty(id);
          if (v === undefined) continue;
          if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
            dynProps[id] = v;
          } else if (v && typeof v === "object" && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)) {
            dynProps[id] = { x: v.x, y: v.y, z: v.z };
          }
        } catch {}
      }
      if (Object.keys(dynProps).length) globalState.dynamicProperties = dynProps;
    }
  } catch {}
  try {
    if (typeof player.getGameMode === "function") {
      const gm = player.getGameMode();
      if (typeof gm === "string" && gm) globalState.gameMode = gm;
    }
  } catch {}
  // Vanilla player Ender Chest is probed defensively; documented unsupported if absent.
  try {
    const ender = player.getComponent("minecraft:ender_chest");
    globalState.enderChestSupported = !!ender?.container;
  } catch { globalState.enderChestSupported = false; }

  const serverState = { capturedAt: globalState.capturedAt };
  try { serverState.dimensionId = player.dimension?.id; } catch {}
  try { serverState.position = { x: player.location.x, y: player.location.y, z: player.location.z }; } catch {}
  try { if (typeof player.getRotation === "function") serverState.rotation = player.getRotation(); } catch {}
  try { if (typeof player.getSpawnPoint === "function") serverState.spawnPoint = player.getSpawnPoint() || null; } catch {}
  try { if (typeof player.getGameMode === "function") serverState.gameMode = player.getGameMode(); } catch {}
  try { const riding = player.getComponent("minecraft:riding"); serverState.isRiding = !!riding?.entityRidingOn; } catch {}
  return { globalState, serverState };
}

function applyExtendedPlayerState(player, globalState) {
  if (!globalState || typeof globalState !== "object") return 0;
  let applied = 0;
  try {
    if (Number.isInteger(globalState.selectedSlotIndex) && globalState.selectedSlotIndex >= 0 && globalState.selectedSlotIndex <= 8) {
      player.selectedSlotIndex = globalState.selectedSlotIndex;
      applied++;
    }
  } catch {}
  try {
    if (globalState.health && Number.isFinite(globalState.health.currentValue)) {
      const health = player.getComponent("minecraft:health");
      if (health) {
        const clamped = Math.max(1, Math.min(globalState.health.currentValue, health.effectiveMax));
        health.setCurrentValue(clamped);
        applied++;
      }
    }
  } catch {}
  try {
    if (globalState.hunger && Number.isFinite(globalState.hunger.currentValue)) {
      const hunger = player.getComponent("minecraft:player.hunger");
      if (hunger) { hunger.setCurrentValue(Math.max(0, Math.min(globalState.hunger.currentValue, hunger.effectiveMax))); applied++; }
    }
  } catch {}
  try {
    if (globalState.saturation && Number.isFinite(globalState.saturation.currentValue)) {
      const saturation = player.getComponent("minecraft:player.saturation");
      if (saturation) { saturation.setCurrentValue(Math.max(0, Math.min(globalState.saturation.currentValue, saturation.effectiveMax))); applied++; }
    }
  } catch {}
  try {
    if (globalState.experience && Number.isInteger(globalState.experience.level) && typeof player.resetLevel === "function") {
      player.resetLevel();
      if (globalState.experience.level > 0) player.addLevels(globalState.experience.level);
      if (Number.isInteger(globalState.experience.xpEarnedAtCurrentLevel) && globalState.experience.xpEarnedAtCurrentLevel > 0) {
        player.addExperience(globalState.experience.xpEarnedAtCurrentLevel);
      }
      applied++;
    }
  } catch {}
  try {
    if (Array.isArray(globalState.effects)) {
      const now = Date.now();
      for (const eff of globalState.effects) {
        if (!eff?.typeId) continue;
        const remainingMs = Number(eff.expiresAtMs || 0) - now;
        const ticks = Math.floor(remainingMs / 50);
        if (ticks < 1) continue;
        try { player.addEffect(eff.typeId, ticks, { amplifier: Number.isInteger(eff.amplifier) ? eff.amplifier : 0, showParticles: eff.showParticles !== false }); applied++; } catch {}
      }
    }
  } catch {}
  try {
    if (globalState.exhaustion && Number.isFinite(globalState.exhaustion.currentValue)) {
      const exh = player.getComponent("minecraft:player.exhaustion");
      if (exh && typeof exh.setCurrentValue === "function") {
        exh.setCurrentValue(Math.max(0, Math.min(globalState.exhaustion.currentValue, exh.effectiveMax || 20)));
        applied++;
      }
    }
  } catch {}
  try {
    if (globalState.airSupply && Number.isFinite(globalState.airSupply.totalSupply)) {
      const breath = player.getComponent("minecraft:breathable");
      if (breath && typeof breath.setAirSupply === "function") {
        breath.setAirSupply(Math.max(0, Math.floor(globalState.airSupply.totalSupply)));
        applied++;
      }
    }
  } catch {}
  try {
    if (Number.isFinite(globalState.fireTicksRemaining) && globalState.fireTicksRemaining > 0) {
      if (typeof player.setOnFire === "function") {
        player.setOnFire(Math.max(1, Math.ceil(globalState.fireTicksRemaining / 20)), false);
        applied++;
      }
    }
  } catch {}
  try {
    if (globalState.absorption && Number.isFinite(globalState.absorption.durationTicks) && globalState.absorption.durationTicks > 0) {
      player.addEffect("absorption", Math.max(1, Math.floor(globalState.absorption.durationTicks)), {
        amplifier: Number.isInteger(globalState.absorption.amplifier) ? globalState.absorption.amplifier : 0,
        showParticles: false
      });
      applied++;
    }
  } catch {}
  try {
    if (Array.isArray(globalState.tags)) {
      const targetSet = new Set(globalState.tags.filter(t => typeof t === "string" && t));
      const existing = new Set(typeof player.getTags === "function" ? player.getTags() : []);
      for (const tag of targetSet) {
        if (!existing.has(tag)) {
          try { player.addTag(tag); applied++; } catch {}
        }
      }
      // Full tag diff: remove non-internal tags that were explicitly removed on the source server.
      for (const oldTag of existing) {
        if (!oldTag.startsWith("fb_") && !targetSet.has(oldTag)) {
          try { player.removeTag(oldTag); applied++; } catch {}
        }
      }
    }
  } catch {}
  try {
    if (globalState.dynamicProperties && typeof globalState.dynamicProperties === "object" && typeof player.setDynamicProperty === "function") {
      for (const [k, v] of Object.entries(globalState.dynamicProperties)) {
        if (typeof k !== "string" || k.startsWith("fb_internal_")) continue;
        try { player.setDynamicProperty(k, v); applied++; } catch {}
      }
    }
  } catch {}
  try {
    if (typeof globalState.gameMode === "string" && typeof player.setGameMode === "function") {
      const key = globalState.gameMode.trim().toLowerCase();
      const modeMap = {
        survival: GameMode?.Survival ?? "Survival",
        creative: GameMode?.Creative ?? "Creative",
        adventure: GameMode?.Adventure ?? "Adventure",
        spectator: GameMode?.Spectator ?? "Spectator"
      };
      const targetMode = modeMap[key];
      const currentMode = typeof player.getGameMode === "function" ? String(player.getGameMode()).trim().toLowerCase() : "";
      if (targetMode && currentMode !== key) {
        player.setGameMode(targetMode);
        applied++;
      }
    }
  } catch (gmErr) {
    console.warn(`[FutureBridge State] Could not apply gameMode=${globalState.gameMode}: ${gmErr}`);
  }
  return applied;
}

const FSYNC_DIRTY_PREFIX = "fb_fsync_dirty:";
function isFsyncDirty(playerId) {
  if (!playerId) return false;
  try { return world.getDynamicProperty(FSYNC_DIRTY_PREFIX + playerId) === true; } catch { return false; }
}
function setFsyncDirty(playerId, dirty) {
  if (!playerId) return;
  try { world.setDynamicProperty(FSYNC_DIRTY_PREFIX + playerId, dirty ? true : undefined); } catch {}
}

function clearAllLocalItems(player) {
  let cleared = 0;
  try {
    const container = inventoryContainer(player);
    for (let slot = 0; slot < container.size; slot++) {
      if (container.getItem(slot)) {
        container.setItem(slot, undefined);
        cleared++;
      }
    }
  } catch (error) {
    console.warn(`[FutureBridge IF-Sync] Error clearing full inventory before Auto I-Sync: ${error}`);
  }
  const equipment = getEquippableComponent(player);
  if (equipment) {
    for (const [slotName, slotValue] of ARMOR_AND_OFFHAND_SLOTS) {
      try {
        if (equipment.getEquipment(slotValue)) {
          equipment.setEquipment(slotValue, undefined);
          cleared++;
        }
      } catch (error) {
        console.warn(`[FutureBridge IF-Sync] Error clearing equipment ${slotName} before Auto I-Sync: ${error}`);
      }
    }
  }
  return cleared;
}

function clearStoredLocalItems(player, state) {
  let cleared = 0;
  try {
    const container = inventoryContainer(player);
    for (const rec of state.inventory || []) {
      if (Number.isInteger(rec.slot) && rec.slot >= 0 && rec.slot < container.size) {
        container.setItem(rec.slot, undefined);
        cleared++;
      }
    }
  } catch (error) {
    console.warn(`[FutureBridge Chest] Error clearing inventory slot after verified store: ${error}`);
  }
  const equipment = getEquippableComponent(player);
  if (equipment) {
    for (const rec of state.equipment || []) {
      const slotVal = resolveEquipmentSlot(rec.slot);
      if (slotVal) {
        try { equipment.setEquipment(slotVal, undefined); cleared++; }
        catch (error) { console.warn(`[FutureBridge Chest] Error clearing equipment ${rec.slot} after verified store: ${error}`); }
      }
    }
  }
  return cleared;
}

function getEquippableComponent(player) {
  const candidates = [];
  if (EntityComponentTypes?.Equippable) candidates.push(EntityComponentTypes.Equippable);
  candidates.push("minecraft:equippable");
  for (const id of candidates) {
    try {
      const comp = player.getComponent(id);
      if (comp && typeof comp.getEquipment === "function") return comp;
    } catch {}
  }
  return undefined;
}

function collectPlayerState(player, session) {
  const inventory = [];
  const equipment = [];
  const slotDiagnostics = [];
  const inventoryComponent = player.getComponent(EntityComponentTypes?.Inventory ?? "minecraft:inventory");
  if (!inventoryComponent?.container) throw new Error("Inventory component/container unavailable");
  const container = inventoryComponent.container;
  for (let slot = 0; slot < container.size; slot++) {
    const record = itemRecord(container.getItem(slot), slot, 0);
    if (record) inventory.push(record);
  }
  const equipmentComponent = getEquippableComponent(player);
  if (equipmentComponent) {
    for (const [slotName, slotValue] of ARMOR_AND_OFFHAND_SLOTS) {
      try {
        const equipped = equipmentComponent.getEquipment(slotValue);
        const record = itemRecord(equipped, slotName, 0);
        if (record) {
          equipment.push(record);
          slotDiagnostics.push(`${slotName}=${record.typeId}`);
        } else {
          slotDiagnostics.push(`${slotName}=empty`);
        }
      } catch (error) {
        slotDiagnostics.push(`${slotName}=ERR:${error}`);
        console.warn(`[FutureBridge Chest] Could not read equipment slot ${slotName}: ${error}`);
      }
    }
  } else {
    slotDiagnostics.push("equippable=unavailable");
  }
  console.warn(`[FutureBridge Chest] Collected state; ${logPlayerRef(player, session)}; inventoryCount=${inventory.length}; equipmentCount=${equipment.length}; slots=[${slotDiagnostics.join(", ")}]`);
  return {
    schemaVersion: 2,
    sourceServer: session?.serverId || currentServerId(),
    capturedAt: new Date().toISOString(),
    inventory,
    equipment,
    notes: ["Player Cloud Data chest merge", "Supports names, durability, lore, enchantments, book pages/signing (via minecraft:book), and nested bundle/container items (via minecraft:inventory) where exposed by the runtime"]
  };
}

function loadBridgeConfig() {
  try {
    const apiUrl = world.getDynamicProperty(CONFIG_KEYS.apiUrl);
    const serverId = world.getDynamicProperty(CONFIG_KEYS.serverId);
    const serverName = world.getDynamicProperty(CONFIG_KEYS.serverName);
    const serverToken = world.getDynamicProperty(CONFIG_KEYS.serverToken);
    if ([apiUrl, serverId, serverName, serverToken].every(value => typeof value === "string" && value.length > 0)) {
      return { apiUrl: apiUrl.replace(/\/+$/, ""), serverId, serverName, serverToken };
    }
  } catch (error) {
    console.warn(`[FutureBridge SPI] Could not load saved configuration: ${error}`);
  }
  return undefined;
}

function normalizeApiUrl(value) {
  const url = String(value || "").trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(url) || /\s/.test(url)) throw new Error("API URL must begin with http:// or https:// and contain no spaces");
  return url;
}

function currentServerId() { return bridgeConfig?.serverId || "unconfigured"; }
function isEnrolled() { return !!(bridgeConfig?.apiUrl && bridgeConfig?.serverId && bridgeConfig?.serverToken && enrollmentVerified); }

async function apiRequest(path, method, body = undefined, options = {}) {
  const baseUrl = options.baseUrl || bridgeConfig?.apiUrl;
  if (!baseUrl) throw new Error("FutureBridge API URL is not configured; an operator must run /futurebridge:setup");
  const request = new HttpRequest(`${baseUrl.replace(/\/+$/, "")}${path}`);
  request.method = method;
  request.headers = [new HttpHeader("Accept", "application/json")];
  if (options.bearerToken) request.headers.push(new HttpHeader("Authorization", `Bearer ${options.bearerToken}`));
  else if (options.auth !== false && bridgeConfig?.serverToken) request.headers.push(new HttpHeader("Authorization", `Bearer ${bridgeConfig.serverToken}`));
  if (body !== undefined) { request.headers.push(new HttpHeader("Content-Type", "application/json")); request.body = JSON.stringify(body); }
  request.timeout = 8;
  return await http.request(request);
}

async function verifyEnrollment(options = {}) {
  if (verificationInProgress) {
    if (!options.wait) return false;
    // Wait up to ~3s for any in-flight heartbeat check to complete during /futurebridge:setup.
    for (let i = 0; i < 15 && verificationInProgress; i++) {
      await new Promise(resolve => system.runTimeout(resolve, 4));
    }
    if (verificationInProgress) return false;
  }
  if (!bridgeConfig?.apiUrl || !bridgeConfig?.serverId || !bridgeConfig?.serverToken) {
    enrollmentVerified = false;
    enrollmentCheckAttempted = false;
    enrollmentAuthRejected = false;
    experimentalFeaturesCached = { entityPortalSync: false, customPcdEntries: false };
    entityTransferPolicyCached = { ...entityTransferPolicyCached, enabled: false };
    clearAllKnownPortals();
    return false;
  }
  verificationInProgress = true;
  try {
    // Single combined heartbeat call (replaces separate GET profile + POST heartbeat to save Hetzner VPS resources!).
    const heartbeat = await apiRequest(`/v1/spi/servers/${encodeURIComponent(bridgeConfig.serverId)}/heartbeat`, HttpRequestMethod.Post, {
      serverProvider: bridgeConfig.serverProvider || null,
      mcVersion: bridgeConfig.mcVersion || null
    });
    enrollmentCheckAttempted = true;
    if (heartbeat.status === 401 || heartbeat.status === 403 || heartbeat.status === 404) {
      const wasVerified = enrollmentVerified;
      enrollmentVerified = false;
      enrollmentAuthRejected = true;
      onboarding.clear();
      clearAllKnownPortals();
      // If server access was revoked/blocked, clear saved credentials so setup must be re-run and force rejoin!
      if (wasVerified) {
        bridgeConfig = undefined;
        for (const key of Object.values(CONFIG_KEYS)) {
          try { world.setDynamicProperty(key, undefined); } catch {}
        }
        kickAllOnlinePlayers("FutureBridge server access was revoked. Please rejoin once operators complete setup.");
      }
      console.warn(`[FutureBridge SPI] Server credentials rejected (HTTP ${heartbeat.status}); re-run /futurebridge:setup to enroll.`);
      return false;
    }
    if (heartbeat.status < 200 || heartbeat.status >= 300) throw new Error(`SPI heartbeat HTTP ${heartbeat.status}: ${heartbeat.body}`);
    const profileBody = parseBody(heartbeat, "SPI heartbeat");
    if (profileBody.serverId && profileBody.serverId !== bridgeConfig.serverId) throw new Error("API returned a profile for a different server ID");
    enrollmentVerified = true;
    enrollmentAuthRejected = false;
    forceAutoIfSyncCached = profileBody.forceAutoIfSync !== false;
    sharedPcdEnabledCached = profileBody.sharedPcdEnabled !== false;
    homeRespawnEnabledCached = profileBody.homeRespawnEnabled !== false;
    homeJoinOnlyCached = profileBody.homeJoinOnly !== false;
    lastSessionJoinCached = profileBody.lastSessionJoin === true;
    forceNewcomersHomeCached = profileBody.forceNewcomersHome !== false;
    const prevPortalsEnabled = portalsEnabledCached;
    portalsEnabledCached = profileBody.portalsEnabled !== false;
    if (prevPortalsEnabled !== portalsEnabledCached) {
      unreconciledPortalSync = true;
      if (world.getAllPlayers().length > 0) void syncPortalStates();
    }
    if (typeof profileBody.difficulty === "string" && ["peaceful", "easy", "normal", "hard"].includes(profileBody.difficulty)) {
      syncedDifficultyCached = profileBody.difficulty;
      if (syncedDifficultyCached !== lastAppliedDifficulty) {
        try {
          world.getDimension("overworld").runCommand(`difficulty ${syncedDifficultyCached}`);
          lastAppliedDifficulty = syncedDifficultyCached;
          console.warn(`[FutureBridge] Synced game difficulty -> ${syncedDifficultyCached}`);
        } catch {}
      }
    }
    homeServerCached = profileBody.homeServer || null;
    if (profileBody.worldSync && typeof profileBody.worldSync === "object") {
      const ws = profileBody.worldSync;
      const wsHash = JSON.stringify(ws);
      if (wsHash !== lastAppliedWorldSyncHash) {
        try {
          const ow = world.getDimension("overworld");
          let appliedAny = false;
          if (ws.gamerulesEnabled && ws.gamerules && typeof ws.gamerules === "object") {
            for (const [rk, rv] of Object.entries(ws.gamerules)) {
              if (typeof rv === "boolean") try { ow.runCommand(`gamerule ${rk} ${rv ? "true" : "false"}`); appliedAny = true; } catch {}
            }
          }
          if (ws.weatherEnabled && typeof ws.weather === "string" && ["clear", "rain", "thunder"].includes(ws.weather)) {
            try { ow.runCommand(`weather ${ws.weather}`); appliedAny = true; } catch {}
          }
          if (ws.timeEnabled && Number.isFinite(ws.timeOfDay)) {
            try { ow.runCommand(`time set ${Math.max(0, Math.min(24000, Math.floor(ws.timeOfDay)))}`); appliedAny = true; } catch {}
          }
          lastAppliedWorldSyncHash = wsHash;
          if (appliedAny) console.warn(`[FutureBridge WorldSync] Applied enabled world sync categories.`);
        } catch (wsErr) {
          console.warn(`[FutureBridge WorldSync] Apply error: ${wsErr}`);
        }
      }
    }
    panicModeCached = profileBody.panicMode === true;
    lockdownModeCached = profileBody.lockdownMode === true;
    experimentalFeaturesCached = {
      entityPortalSync: profileBody.experimentalFeatures?.entityPortalSync === true,
      customPcdEntries: profileBody.experimentalFeatures?.customPcdEntries === true
    };
    if (typeof profileBody.entropySeed === "string" && profileBody.entropySeed.length > 0) {
      customPcdBridge.reseedEntropy(profileBody.entropySeed);
    }
    if (profileBody.entityTransferPolicy && typeof profileBody.entityTransferPolicy === "object") {
      entityTransferPolicyCached = {
        ...entityTransferPolicyCached,
        ...profileBody.entityTransferPolicy,
        enabled: profileBody.entityTransferPolicy.enabled === true
      };
    } else if (!experimentalFeaturesCached.entityPortalSync) {
      entityTransferPolicyCached = { ...entityTransferPolicyCached, enabled: false };
    }
    if (experimentalFeaturesCached.entityPortalSync && entityPendingCommits.size > 0) {
      void replayPendingEntityCommits();
    }
    if (typeof profileBody.portalVersion === "number" && profileBody.portalVersion !== lastKnownPortalVersion) {
      if (world.getAllPlayers().length > 0) {
        void syncPortalStates(profileBody.portalVersion);
      } else {
        unreconciledPortalSync = true;
      }
    }
    processPendingKicks(profileBody.pendingKicks);
    // Live freeze (Visitor Mode) sync every 5s heartbeat — takes effect immediately without rejoin!
    if (Array.isArray(profileBody.frozenPlayerIds)) {
      const frozenSet = new Set(profileBody.frozenPlayerIds);
      for (const p of world.getAllPlayers()) {
        const st = onboarding.get(p.id);
        if (!st?.playerId) continue;
        const wasFrozen = !!st.frozen;
        const nowFrozen = frozenSet.has(st.playerId);
        if (wasFrozen !== nowFrozen) {
          onboarding.set(p.id, { ...st, frozen: nowFrozen });
          if (nowFrozen) tellRaw(p, "fb.visitor.frozen_ppi");
        }
      }
    }
    // Live server-specific & global PPI blocks (bans) enforcement
    if (Array.isArray(profileBody.blockedPlayers) && profileBody.blockedPlayers.length) {
      const blockMap = new Map(profileBody.blockedPlayers.map(x => [x.playerId, x.reason || "You are blocked from this server."]));
      for (const p of world.getAllPlayers()) {
        const st = onboarding.get(p.id);
        if (st?.playerId && blockMap.has(st.playerId)) {
          kickPlayer(p, blockMap.get(st.playerId));
        }
      }
    }
    if (lockdownModeCached) {
      for (const p of world.getAllPlayers()) {
        if (!isOperator(p)) kickPlayer(p, "FutureBridge is in Lockdown Mode for security. Please rejoin later.");
      }
    } else if (panicModeCached) {
      for (const p of world.getAllPlayers()) {
        if (!isOperator(p)) kickPlayer(p, "FutureBridge is in maintenance (Panic Mode) to protect Cloud data. Please rejoin shortly.");
      }
    }
    console.warn(`[FutureBridge SPI] Enrollment verified; serverId=${bridgeConfig.serverId}; apiUrl=${bridgeConfig.apiUrl}`);
    return true;
  } catch (error) {
    enrollmentCheckAttempted = true;
    enrollmentVerified = false;
    onboarding.clear();
    console.warn(`[FutureBridge SPI] Enrollment verification failed; protected FutureBridge services remain disabled: ${error}`);
    for (const p of world.getAllPlayers()) kickIfApiDown(p);
    return false;
  } finally {
    verificationInProgress = false;
  }
}

async function promptManualSpiApproval(player, apiUrl, info, isHomeServer = false) {
  const f = await new ModalFormData()
    .title("Confirm SPI Registration")
    .textField(
      `Pre-created server "${info.displayName || info.serverId}"\nProvider: ${info.serverProvider || "unspecified"} | MC: ${info.mcVersion || "unspecified"}\nEnter one-time Approval Code to register:`,
      "FB-SPI-XXXXXXXXXXXX",
      { defaultValue: "" }
    )
    .show(player);
  if (f.canceled || !Array.isArray(f.formValues)) return false;
  const approvalCode = String(f.formValues[0] || "").trim();
  if (!approvalCode) { tell(player, "Approval cancelled — no approval code entered."); return false; }
  const appRes = await apiRequest("/v1/spi/approve", HttpRequestMethod.Post, {
    serverId: info.serverId, approve: true, approvalCode, isHomeServer: !!isHomeServer
  }, { baseUrl: apiUrl, auth: false });
  const ab = parseBody(appRes, "SPI Approval");
  if (appRes.status < 200 || appRes.status >= 300 || !ab.serverToken) {
    tell(player, `SPI approval failed: ${ab.message || ab.error || `HTTP ${appRes.status}`}`);
    return false;
  }
  const nextConfig = { apiUrl, serverId: info.serverId, serverName: info.serverName || info.serverId, serverToken: ab.serverToken, serverProvider: info.serverProvider || "", mcVersion: info.mcVersion || "" };
  world.setDynamicProperty(CONFIG_KEYS.apiUrl, nextConfig.apiUrl);
  world.setDynamicProperty(CONFIG_KEYS.serverId, nextConfig.serverId);
  world.setDynamicProperty(CONFIG_KEYS.serverName, nextConfig.serverName);
  world.setDynamicProperty(CONFIG_KEYS.serverToken, nextConfig.serverToken);
  bridgeConfig = nextConfig;
  enrollmentVerified = false;
  enrollmentAuthRejected = false;
  if (await verifyEnrollment({ wait: true })) {
    onboarding.clear();
    tell(player, `§aSPI approved and enrolled for ${info.serverId}. FutureBridge services are now enabled.`);
    for (const online of world.getAllPlayers()) system.runTimeout(() => { void refreshOnboarding(online, true); }, 2);
    return true;
  }
  tell(player, `SPI approval succeeded, but enrollment verification failed for ${info.serverId}. Check API logs and try /sten -> Verify.`);
  return false;
}

function clearActiveSpiPoll() {
  if (activeSpiPoll?.intervalId != null) {
    try { system.clearRun(activeSpiPoll.intervalId); } catch {}
  }
  activeSpiPoll = null;
}

async function applyApprovedSpiConfig(player, apiUrl, data) {
  clearActiveSpiPoll();
  const nextConfig = {
    apiUrl,
    serverId: String(data.serverId || "").trim(),
    serverName: String(data.serverName || data.serverId || "").trim(),
    serverToken: String(data.serverToken || ""),
    serverProvider: String(data.serverProvider || ""),
    mcVersion: String(data.mcVersion || "")
  };
  world.setDynamicProperty(CONFIG_KEYS.apiUrl, nextConfig.apiUrl);
  world.setDynamicProperty(CONFIG_KEYS.serverId, nextConfig.serverId);
  world.setDynamicProperty(CONFIG_KEYS.serverName, nextConfig.serverName);
  world.setDynamicProperty(CONFIG_KEYS.serverToken, nextConfig.serverToken);
  bridgeConfig = nextConfig;
  enrollmentVerified = false;
  enrollmentAuthRejected = false;
  if (!(await verifyEnrollment({ wait: true }))) {
    tell(player, "§cEnrollment saved, but verification failed. Check API logs and try /sten -> Verify.");
    return false;
  }
  onboarding.clear();
  tell(player, `§aFutureBridge enrolled as ${nextConfig.serverId} (${nextConfig.apiUrl})! Services are now enabled.`);
  for (const online of world.getAllPlayers()) system.runTimeout(() => { void refreshOnboarding(online, true); }, 2);
  console.warn(`[FutureBridge SPI] Enrolled serverId=${nextConfig.serverId}; apiUrl=${nextConfig.apiUrl}`);
  return true;
}

// Flow I: S-to-A Setup (Server-to-API — auto-approves if allowlisted; else 5-min pending request + auto-poll)
async function setupBridgeSToA(player, values) {
  try {
    const apiUrl = normalizeApiUrl(values[0]);
    const serverId = String(values[1] || "").trim();
    const serverName = String(values[2] || "").trim();
    const serverProvider = String(values[3] || "").trim().slice(0, 80);
    const mcVersion = String(values[4] || "").trim().slice(0, 40);
    const isHomeServer = values[5] === true;
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(serverId)) throw new Error("Server ID must use 1–80 letters, numbers, underscores, or hyphens");
    if (!serverName || serverName.length > 120) throw new Error("Server name must contain 1–120 characters");

    tell(player, "Sending S-to-A SPI setup request to the FutureBridge API...");
    const response = await apiRequest("/v1/spi/request", HttpRequestMethod.Post, {
      serverId, serverName, serverProvider: serverProvider || null, mcVersion: mcVersion || null, isHomeServer
    }, { baseUrl: apiUrl, auth: false });
    const result = parseBody(response, "SPI S-to-A Request");
    if (response.status >= 200 && response.status < 300 && result.status === "approved" && result.serverToken) {
      await applyApprovedSpiConfig(player, apiUrl, result);
      return;
    }
    if (response.status !== 202 || result.status !== "pending_approval" || !result.requestId || !result.pollToken) {
      throw new Error(result.message || result.error || `Request failed HTTP ${response.status}`);
    }

    clearActiveSpiPoll();
    tell(player, `§e[S-to-A] Request sent for §f${serverId}§e! Approve it in the Web Dashboard (§fSPI -> Requests§e) or terminal within §f5 minutes§e.`);
    tell(player, `§7Request ID: ${result.requestId}`);
    const expiresAtMs = Number(result.expiresAtMs || (Date.now() + 5 * 60 * 1000));
    const notifyPlayerId = player.id;
    const pollFn = async () => {
      if (!activeSpiPoll || activeSpiPoll.requestId !== result.requestId) return;
      if (Date.now() > expiresAtMs) {
        clearActiveSpiPoll();
        const op = world.getAllPlayers().find(p => p.id === notifyPlayerId);
        if (op) tell(op, `§c[S-to-A] Setup request for ${serverId} expired after 5 minutes and was discarded.`);
        return;
      }
      try {
        const pr = await apiRequest("/v1/spi/request/status", HttpRequestMethod.Post, {
          requestId: result.requestId, pollToken: result.pollToken
        }, { baseUrl: apiUrl, auth: false });
        const pb = parseBody(pr, "SPI Request Status");
        const op = world.getAllPlayers().find(p => p.id === notifyPlayerId);
        if (pb.status === "approved" && pb.serverToken) {
          await applyApprovedSpiConfig(op || player, apiUrl, pb);
        } else if (pb.status === "declined") {
          clearActiveSpiPoll();
          if (op) tell(op, `§c[S-to-A] Setup request for ${serverId} was declined and discarded.`);
        } else if (pb.status === "expired" || pr.status === 404) {
          clearActiveSpiPoll();
          if (op) tell(op, `§c[S-to-A] Setup request for ${serverId} expired and was discarded.`);
        }
      } catch {}
    };
    const intervalId = system.runInterval(() => { void pollFn(); }, 100);
    activeSpiPoll = { requestId: result.requestId, pollToken: result.pollToken, apiUrl, expiresAtMs, intervalId };
  } catch (error) {
    tell(player, `§cS-to-A setup failed: ${String(error?.message || error).slice(0, 180)}`);
    console.warn(`[FutureBridge SPI] S-to-A setup failed: ${error}`);
  }
}

// Flow II: A-to-S Setup (API-to-Server — just API URL + Enrollment Token, no expiry; token deleted once used)
async function setupBridgeAToS(player, values) {
  try {
    const apiUrl = normalizeApiUrl(values[0]);
    const enrollmentToken = String(values[1] || "").trim();
    if (!enrollmentToken) throw new Error("Enrollment token from the Web Dashboard is required");
    tell(player, "Redeeming A-to-S enrollment token with the FutureBridge API...");
    const response = await apiRequest("/v1/spi/enroll-with-token", HttpRequestMethod.Post, {
      enrollmentToken
    }, { baseUrl: apiUrl, auth: false });
    const result = parseBody(response, "SPI A-to-S Enroll");
    if (response.status < 200 || response.status >= 300 || result.status !== "registered" || !result.serverToken) {
      throw new Error(result.message || result.error || `Enrollment failed HTTP ${response.status}`);
    }
    await applyApprovedSpiConfig(player, apiUrl, result);
  } catch (error) {
    tell(player, `§cA-to-S setup failed: ${String(error?.message || error).slice(0, 180)}`);
    console.warn(`[FutureBridge SPI] A-to-S setup failed: ${error}`);
  }
}

async function setupBridge(player, values) {
  let apiUrl, serverId, serverName, enrollmentToken, serverProvider, mcVersion, isHomeServer;
  try {
    apiUrl = normalizeApiUrl(values[0]);
    serverId = String(values[1] || "").trim();
    serverName = String(values[2] || "").trim();
    enrollmentToken = String(values[3] || "").trim();
    serverProvider = String(values[4] || "").trim().slice(0, 80);
    mcVersion = String(values[5] || "").trim().slice(0, 40);
    isHomeServer = values[6] === true;
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(serverId)) throw new Error("Server ID must use 1–80 letters, numbers, underscores, or hyphens");
    if (!serverName || serverName.length > 120) throw new Error("Server name must contain 1–120 characters");
    // Check if this server was pre-created manually in the Web Dashboard (pending_approval).
    try {
      const pendRes = await apiRequest(`/v1/spi/servers/${encodeURIComponent(serverId)}/pending-approval`, HttpRequestMethod.Get, undefined, { baseUrl: apiUrl, auth: false });
      if (pendRes.status >= 200 && pendRes.status < 300) {
        const pend = parseBody(pendRes, "Pending SPI Check");
        if (pend.pending) {
          await promptManualSpiApproval(player, apiUrl, pend, isHomeServer);
          return;
        }
      }
    } catch {}
    if (!enrollmentToken) throw new Error("SPI enrollment token is required");
    tell(player, "FutureBridge is registering this server with the configured API...");
    const response = await apiRequest("/v1/spi/register", HttpRequestMethod.Post, {
      serverId, serverName, enrollmentToken, serverProvider: serverProvider || null, mcVersion: mcVersion || null, isHomeServer
    }, { baseUrl: apiUrl, auth: false });
    const result = parseBody(response, "SPI registration");
    if (response.status < 200 || response.status >= 300 || result.status !== "registered" || typeof result.serverToken !== "string" || !result.serverToken) {
      throw new Error(result.message || result.error || `SPI registration failed HTTP ${response.status}`);
    }
    const nextConfig = { apiUrl, serverId, serverName, serverToken: result.serverToken, serverProvider: serverProvider || "", mcVersion: mcVersion || "" };
    // Persist the returned server token and settings in world dynamic properties. The enrollment token is never persisted.
    world.setDynamicProperty(CONFIG_KEYS.apiUrl, nextConfig.apiUrl);
    world.setDynamicProperty(CONFIG_KEYS.serverId, nextConfig.serverId);
    world.setDynamicProperty(CONFIG_KEYS.serverName, nextConfig.serverName);
    world.setDynamicProperty(CONFIG_KEYS.serverToken, nextConfig.serverToken);
    bridgeConfig = nextConfig;
    enrollmentVerified = false;
    enrollmentAuthRejected = false;
    if (!(await verifyEnrollment({ wait: true }))) throw new Error("Registration succeeded, but authenticated profile verification failed. Check the API logs and re-run setup only if needed.");
    onboarding.clear();
    tell(player, `SPI registration succeeded. Server ${serverId} is authenticated with ${apiUrl}. FutureBridge services are enabled.`);
    for (const online of world.getAllPlayers()) system.runTimeout(() => { void refreshOnboarding(online, true); }, 2);
    console.warn(`[FutureBridge SPI] Registered serverId=${serverId}; apiName=${result.apiName || "unknown"}; tokenIssuedOnce=${result.tokenIssuedOnce === true}`);
  } catch (error) {
    tell(player, `SPI setup failed: ${String(error?.message || error).slice(0, 180)}`);
    console.warn(`[FutureBridge SPI] Setup failed: ${error}`);
  }
}
function parseBody(response, label) {
  try { return JSON.parse(response.body); }
  catch { throw new Error(`${label} returned invalid JSON: ${response.body}`); }
}
function chestPath(session) { if(!session.playerId) throw new Error("FutureBridge player identity is not registered"); return `/v1/chests/${encodeURIComponent(session.playerId)}`; }

async function getOnboardingSession(player) {
  if (!isEnrolled()) throw new Error("FutureBridge server enrollment has not been verified; an operator must run /futurebridge:setup");
  const cached=onboarding.get(player.id);
  if (cached && cached.expiresAt>Date.now()+5000 && cached.serverId===currentServerId()) return cached;
  let lastError;
  let observeSent=false;
  for (let attempt=0; attempt<6; attempt++) {
    try {
      const query=`name=${encodeURIComponent(player.name)}&serverId=${encodeURIComponent(currentServerId())}`;
      const response=await apiRequest(`/v1/onboarding/session?${query}`,HttpRequestMethod.Get);
      if(response.status>=200&&response.status<300) {
        const session=parseBody(response,'Onboarding session');
        if(typeof session.sessionId!=='string'||session.serverId!==currentServerId()) throw new Error('API returned an invalid or mismatched onboarding session');
        const next={sessionId:session.sessionId,serverId:session.serverId,expiresAt:Number(session.expiresAt),playerId:session.playerId||undefined,consented:false,optionalPrompted:false};
        onboarding.set(player.id,next);
        return next;
      }
      lastError=new Error(`Onboarding session lookup HTTP ${response.status}: ${response.body}`);
      if(response.status===401 || response.status===403) {
        enrollmentVerified=false;
        enrollmentAuthRejected=true;
        onboarding.clear();
        clearAllKnownPortals();
      }
      if(response.status!==404) throw lastError;
      if(!observeSent) {
        // The add-on observes the connected player directly; Docker log parsing is not required.
        const observed=await apiRequest('/v1/onboarding/observe',HttpRequestMethod.Post,{name:player.name,serverId:currentServerId()});
        if(observed.status<200||observed.status>=300) throw new Error(`Onboarding observe HTTP ${observed.status}: ${observed.body}`);
        observeSent=true;
      }
    } catch(error) {
      lastError=error;
      if(!String(error).includes('onboarding_session_not_found')) throw error;
    }
    if(attempt<5) await new Promise(resolve=>system.runTimeout(resolve,observeSent?10:30));
  }
  throw lastError || new Error('onboarding_session_not_found');
}

async function sendPresenceHeartbeat(playerId, state, lastPosition = null) {
  if (!isEnrolled() || !playerId) return;
  if (state !== "active" && state !== "inactive") return;
  try {
    const payload = {
      playerId,
      serverId: currentServerId(),
      state
    };
    if (state === "inactive" && lastPosition && Number.isFinite(lastPosition.x) && Number.isFinite(lastPosition.y) && Number.isFinite(lastPosition.z)) {
      payload.lastPosition = lastPosition;
    }
    const response = await apiRequest('/v1/presence/heartbeat', HttpRequestMethod.Post, payload);
    if (response.status < 200 || response.status >= 300) {
      console.warn(`[FutureBridge Presence] Heartbeat (${state}) failed for playerId=${playerId}: HTTP ${response.status}`);
    } else if (state === "active") {
      try {
        const pb = parseBody(response, "Presence heartbeat");
        if (pb.freezeStatus && typeof pb.freezeStatus === "object") {
          for (const p of world.getAllPlayers()) {
            const st = onboarding.get(p.id);
            if (st?.playerId === playerId) {
              const wasFrozen = !!st.frozen;
              const nowFrozen = !!pb.freezeStatus.frozen;
              onboarding.set(p.id, { ...st, frozen: nowFrozen, ppiFrozen: !!pb.freezeStatus.ppiFrozen, pcdFrozen: !!pb.freezeStatus.pcdFrozen });
              if (!wasFrozen && nowFrozen) {
                tellRaw(p, pb.freezeStatus.ppiFrozen ? "fb.visitor.frozen_ppi" : "fb.visitor.frozen_pcd");
              }
              break;
            }
          }
        }
      } catch {}
    }
  } catch (error) {
    console.warn(`[FutureBridge Presence] Heartbeat (${state}) error for playerId=${playerId}: ${error}`);
  }
}

async function getConsentStatus(session) {
  const response=await apiRequest(`/v1/consent/status?sessionId=${encodeURIComponent(session.sessionId)}&serverId=${encodeURIComponent(currentServerId())}`,HttpRequestMethod.Get);
  if(response.status<200||response.status>=300) throw new Error(`Consent status HTTP ${response.status}: ${response.body}`);
  return parseBody(response,'Consent status');
}

async function showConsent(player, session, document) {
  if(!isPlayerValid(player)) return false;
  if(activeConsentPrompts.has(player.id)) return false;
  activeConsentPrompts.add(player.id);
  try {
    const mandatory=!!document.mandatory;
    const form=new ActionFormData()
      .title(document.title || rawTrans(mandatory ? 'fb.consent.title' : 'fb.consent.title_optional'))
      .body(rawLines([
        document.body || rawTrans('fb.consent.body_default'),
        " ",
        rawTrans('fb.consent.version_line', [document.version]),
        " ",
        rawTrans(mandatory ? 'fb.consent.note_mandatory' : 'fb.consent.note_optional')
      ]))
      .button(rawTrans(mandatory ? 'fb.consent.btn_accept' : 'fb.consent.btn_accept_opt'))
      .button(rawTrans(mandatory ? 'fb.consent.btn_decline' : 'fb.consent.btn_decline_opt'));
    const result=await showFormWithRetry(player, form, 8, 25);
    if(!isPlayerValid(player)) return false;
    if(result.canceled) {
      tellRaw(player, mandatory ? 'fb.consent.not_accepted' : 'fb.consent.declined_opt');
      return false;
    }
    if(result.selection!==0) {
      tellRaw(player, mandatory ? 'fb.consent.declined' : 'fb.consent.declined_opt');
      return false;
    }
    const response=await apiRequest('/v1/consent/accept',HttpRequestMethod.Post,{sessionId:session.sessionId,serverId:currentServerId(),documentKey:document.documentKey,version:document.version,accepted:true});
    if(response.status<200||response.status>=300) throw new Error(`Consent acceptance HTTP ${response.status}: ${response.body}`);
    const accepted=parseBody(response,'Consent acceptance');
    if(!accepted.mandatoryConsent||!accepted.identity?.registered||!accepted.identity?.playerId) throw new Error('API did not confirm mandatory consent and PPI identity registration');
    const assignedFbName = accepted.fbUsername || accepted.identity?.fbUsername || "Player";
    const previous=onboarding.get(player.id)||session;
    onboarding.set(player.id,{...previous,...session,consented:true,playerId:accepted.identity.playerId,fbUsername:assignedFbName,pcdId:accepted.identity.pcdId||previous.pcdId,optionalPrompted:previous.optionalPrompted||false});
    syncPlayerNameTag(player, { displayHostUsername: assignedFbName });
    void sendPresenceHeartbeat(accepted.identity.playerId,'active');
    if (mandatory) tellRaw(player, 'fb.consent.accepted_with_name', [assignedFbName]);
    else tellRaw(player, 'fb.consent.accepted_opt');
    if (mandatory && !quickSetupPrompted.has(player.id)) {
      quickSetupPrompted.add(player.id);
      try {
        const sum = await fetchDashboardSummary(session);
        if (sum.ownPcd && !sum.ownPcd.configured) {
          system.runTimeout(() => { void openPcdQuickSetup(player, { ...session, playerId: accepted.identity.playerId }); }, 5);
        }
      } catch {}
    }
    return true;
  } finally {
    activeConsentPrompts.delete(player.id);
  }
}

async function offerOptionalConsents(player, session, status) {
  if(!isPlayerValid(player)) return;
  const cached=onboarding.get(player.id)||session;
  if(cached.optionalPrompted) return;
  onboarding.set(player.id,{...cached,consented:true,playerId:status.playerId||cached.playerId,optionalPrompted:true});
  const optional=(status.documents||[]).filter(document=>!document.mandatory&&!document.accepted);
  for(const document of optional) {
    if(!isPlayerValid(player)||!onboarding.get(player.id)?.consented) return;
    try { await showConsent(player,session,document); }
    catch(error) { console.warn(`[FutureBridge Consent] Optional agreement failed ${logPlayerRef(player, onboarding.get(player.id)||session)} key=${document.documentKey}: ${error}`); }
  }
}

async function consumePortalArrival(player, playerId) {
  try {
    const res = await apiRequest('/v1/portals/arrival/consume', HttpRequestMethod.Post, {
      serverId: currentServerId(),
      playerId
    });
    if (res.status < 200 || res.status >= 300) return false;
    const { arrival } = parseBody(res, "Portal Arrival");
    if (!arrival) return false;
    if (arrival.arrivalMode === "coords") {
      let dim;
      try { dim = world.getDimension(arrival.dimensionId || "minecraft:overworld"); } catch { dim = world.getDimension("overworld"); }
      const tx = Number(arrival.originX) + 0.5;
      let ty = Number(arrival.originY);
      const tz = Number(arrival.originZ) + 0.5;
      // Lift out of solid blocks (slabs, dirt, walls) if either feet or head is obstructed.
      try {
        for (let step = 0; step < 5; step++) {
          const feet = dim.getBlock({ x: Math.floor(tx), y: Math.floor(ty), z: Math.floor(tz) });
          const head = dim.getBlock({ x: Math.floor(tx), y: Math.floor(ty) + 1, z: Math.floor(tz) });
          const feetFree = !feet || feet.isAir || feet.isLiquid || feet.typeId === "minecraft:air";
          const headFree = !head || head.isAir || head.isLiquid || head.typeId === "minecraft:air";
          if (feetFree && headFree) break;
          ty += 1;
        }
      } catch {}
      portalArrivalGrace.set(player.id, Date.now() + PORTAL_ARRIVAL_GRACE_MS);
      player.teleport({ x: tx, y: ty + 0.05, z: tz }, { dimension: dim });
      actionBarRaw(player, "fb.ctp.arrived_coords");
      return true;
    }
    if (arrival.arrivalMode === "player") {
      const targetName = String(arrival.targetPlayerName || "").trim();
      const found = resolveLocalPlayers(targetName, null, world.getAllPlayers())[0];
      if (found) {
        player.teleport(found.location, { dimension: found.dimension });
        actionBarRaw(player, "fb.ctp.arrived_player", [found.nameTag || found.name]);
      } else {
        const over = world.getDimension("overworld");
        const def = world.getDefaultSpawnLocation();
        player.teleport({ x: def.x + 0.5, y: def.y, z: def.z + 0.5 }, { dimension: over });
        actionBarRaw(player, "fb.ctp.player_missing", [targetName || "player"]);
      }
      return true;
    }
    if (arrival.isHomeRespawn || arrival.arrivalMode === "home") {
      let spawnLoc = null;
      let spawnDim = null;
      try {
        const sp = player.getSpawnPoint?.();
        if (sp && sp.dimension && Number.isFinite(sp.x) && Number.isFinite(sp.y) && Number.isFinite(sp.z)) {
          spawnDim = sp.dimension;
          spawnLoc = { x: sp.x + 0.5, y: sp.y, z: sp.z + 0.5 };
        }
      } catch {}
      if (!spawnLoc) {
        spawnDim = world.getDimension("overworld");
        const def = world.getDefaultSpawnLocation();
        spawnLoc = { x: def.x + 0.5, y: def.y, z: def.z + 0.5 };
      }
      player.teleport(spawnLoc, { dimension: spawnDim });
      actionBarRaw(player, "fb.death.home_arrived");
      return true;
    }
    if (!Number.isInteger(arrival.originX) || !Number.isInteger(arrival.originY) || !Number.isInteger(arrival.originZ)) return false;
    const dim = world.getDimension(arrival.dimensionId);
    const arrivalWidth = normalizePortalWidth(arrival.width);
    // Dead center inside the destination portal's hollow interior (feet on bottom quartz border).
    const dest = arrival.axis === "x"
      ? { x: arrival.originX + arrivalWidth / 2.0, y: arrival.originY + 1, z: arrival.originZ + 0.5 }
      : { x: arrival.originX + 0.5, y: arrival.originY + 1, z: arrival.originZ + arrivalWidth / 2.0 };
    portalArrivalGrace.set(player.id, Date.now() + PORTAL_ARRIVAL_GRACE_MS);
    portalMustExit.add(player.id);
    portalCountdowns.delete(player.id);
    try { player.removeEffect?.("minecraft:nausea"); } catch {}
    player.teleport(dest, { dimension: dim });
    actionBarRaw(player, "fb.portal.arrived");
    console.warn(`[FutureBridge Portal] Teleported playerId=${playerId} to destination portal (${dest.x},${dest.y},${dest.z}) in ${arrival.dimensionId}`);
    return true;
  } catch (error) {
    console.warn(`[FutureBridge Portal] Failed consuming portal arrival for playerId=${playerId}: ${error}`);
    return false;
  }
}

async function runRefreshOnboarding(player, showForm=true) {
  try {
    if(!isPlayerValid(player) || pendingJoinActions.has(player.id)) return false;
    const session=await getOnboardingSession(player);
    const status=await getConsentStatus(session);
    if(status.mandatoryConsent && status.playerId) {
      if (status.blockInfo && status.blockInfo.serverId) {
        kickPlayer(player, status.blockInfo.reason || "You are blocked from this server.");
        return false;
      }
      const existing=onboarding.get(player.id)||session;
      const isInitialJoinVerify = !existing.consented;
      const isFrozenNow = !!status.freezeStatus?.frozen;
      const lastServerId = status.lastServerId || null;
      if (isInitialJoinVerify && !localOperations.has(player.id)) {
        const hadArrival = await consumePortalArrival(player, status.playerId);
        const pRef = logPlayerRef(player, { playerId: status.playerId });
        if (await enforceLastSessionJoin(player, {
          playerId: status.playerId,
          hadArrival,
          lastServerId,
          lastSessionJoin: typeof status.lastSessionJoin === "boolean" ? status.lastSessionJoin : null,
          playerRef: pRef
        })) {
          return false;
        }
        if (await enforceHomeJoinOnly(player, {
          hadArrival,
          lastServerId,
          homeJoinOnly: typeof status.homeJoinOnly === "boolean" ? status.homeJoinOnly : null,
          homeServer: status.homeServer || null,
          playerRef: pRef
        })) {
          return false;
        }
        onboarding.set(player.id,{...existing,...session,consented:true,playerId:status.playerId,frozen:isFrozenNow,ppiFrozen:!!status.freezeStatus?.ppiFrozen,pcdFrozen:!!status.freezeStatus?.pcdFrozen,optionalPrompted:existing.optionalPrompted||false});
        if (isFrozenNow) tellRaw(player, status.freezeStatus?.ppiFrozen ? "fb.visitor.frozen_ppi" : "fb.visitor.frozen_pcd");
        void sendPresenceHeartbeat(status.playerId,'active');
        void (async () => {
          try {
            const sum = await fetchDashboardSummary({ ...session, playerId: status.playerId });
            forceAutoIfSyncCached = sum.forceAutoIfSync !== false;
            sharedPcdEnabledCached = sum.sharedPcdEnabled !== false;
            autoIfSyncState.set(player.id, sum.effectiveAutoIfSync !== false);
            crossMessagingState.set(player.id, sum.crossMessaging !== false);
            const curOnb = onboarding.get(player.id);
            if (curOnb && sum?.pcd?.pcdId) {
              onboarding.set(player.id, { ...curOnb, ownPcdId: sum.pcd.pcdId });
            }
            syncPlayerNameTag(player, sum);
            if (forceAutoIfSyncCached || sum.autoIfSync !== false) {
              const s = onboarding.get(player.id);
              if (s?.consented && s?.playerId && !localOperations.has(player.id)) {
                localOperations.add(player.id);
                try {
                  const gated = await beginPcdCommand(player, 'restore');
                  if (gated) await restoreCloudChest(player, gated, { isAutoIsync: true });
                } finally {
                  await finishPcdCommand(s);
                  localOperations.delete(player.id);
                }
              }
            }
          } catch {}
        })();
      } else {
        onboarding.set(player.id,{...existing,...session,consented:true,playerId:status.playerId,frozen:isFrozenNow,ppiFrozen:!!status.freezeStatus?.ppiFrozen,pcdFrozen:!!status.freezeStatus?.pcdFrozen,optionalPrompted:existing.optionalPrompted||false});
        if (isFrozenNow) tellRaw(player, status.freezeStatus?.ppiFrozen ? "fb.visitor.frozen_ppi" : "fb.visitor.frozen_pcd");
        void sendPresenceHeartbeat(status.playerId,'active');
      }
      if(showForm) await offerOptionalConsents(player,session,status);
      return true;
    }
    onboarding.set(player.id,{...session,playerId:status.playerId||session.playerId,consented:false,optionalPrompted:false});
    // Enforce Force Newcomers to Home first for unrecognized players (no PPI yet).
    if (!status.playerId && await enforceForceNewcomersHome(player, {
      hasPpi: false,
      forceNewcomersHome: typeof status.forceNewcomersHome === "boolean" ? status.forceNewcomersHome : null,
      homeServer: status.homeServer || null,
      playerRef: logPlayerRef(player, session)
    })) {
      return false;
    }
    // Enforce Home-Only Direct Join Lock for known-but-unconsented non-operator players.
    if (status.playerId && await enforceHomeJoinOnly(player, {
      hadArrival: false,
      lastServerId: status.lastServerId || null,
      homeJoinOnly: typeof status.homeJoinOnly === "boolean" ? status.homeJoinOnly : null,
      homeServer: status.homeServer || null,
      playerRef: logPlayerRef(player, session)
    })) {
      return false;
    }
    if(showForm && !activeConsentPrompts.has(player.id)) {
      const doc=(status.documents||[]).find(d=>d.mandatory&&!d.accepted);
      if(doc) {
        const accepted=await showConsent(player,session,doc);
        if(accepted) {
          const refreshed=await getConsentStatus(session);
          if(refreshed.mandatoryConsent && refreshed.playerId) {
            const current=onboarding.get(player.id)||session;
            onboarding.set(player.id,{...current,...session,consented:true,playerId:refreshed.playerId,optionalPrompted:false});
            await offerOptionalConsents(player,session,refreshed);
            return true;
          }
          invalidateConsent(player);
        }
      } else tellRaw(player, 'fb.consent.unavailable');
    }
    return !!onboarding.get(player.id)?.consented;
  } catch(error) {
    invalidateConsent(player);
    tellRaw(player, "fb.consent.verify_failed");
    console.warn(`[FutureBridge Consent] Onboarding check failed ${logPlayerRef(player, onboarding.get(player.id))}: ${error}`);
    return false;
  }
}
function refreshOnboarding(player, showForm=true) {
  if(!isPlayerValid(player)) return Promise.resolve(false);
  const inFlight=onboardingInFlight.get(player.id);
  if(inFlight) return inFlight;
  const promise=runRefreshOnboarding(player,showForm).finally(()=>{ onboardingInFlight.delete(player.id); });
  onboardingInFlight.set(player.id,promise);
  return promise;
}
async function requireConsentedSession(player) {
  let session=onboarding.get(player.id);
  if(!session || !session.consented || !session.playerId) {
    const ok=await refreshOnboarding(player,false);
    session=onboarding.get(player.id);
    if(!ok || !session?.consented || !session?.playerId) { tellRaw(player, "fb.consent.accept_first"); return undefined; }
  }
  return session;
}

async function beginPcdCommand(player, command) {
  const session=await requireConsentedSession(player);
  if(!session) return undefined;
  const response=await apiRequest('/v1/pcd/command/start',HttpRequestMethod.Post,{playerId:session.playerId,command});
  if(response.status===428) { invalidateConsent(player); tellRaw(player,'fb.consent.required'); return undefined; }
  if(response.status===429) { const b=parseBody(response,'PCD cooldown'); tellRaw(player,'fb.msg.cooldown',[b.retryAfterSeconds||1]); return undefined; }
  if(response.status===409) { tellRaw(player,'fb.msg.op_in_progress'); return undefined; }
  if(response.status<200||response.status>=300) throw new Error(`PCD command gate HTTP ${response.status}: ${response.body}`);
  return session;
}
async function finishPcdCommand(session) {
  try { await apiRequest('/v1/pcd/command/finish',HttpRequestMethod.Post,{playerId:session.playerId}); }
  catch(error) { console.warn(`[FutureBridge PCD] Could not release operation lock for playerId=${session.playerId}: ${error}`); }
}

async function storePlayerData(player, session, { syncOrigin = "manual" } = {}) {
  const quietAuto = syncOrigin === "fsync";
  let syncFailed = false;
  if (quietAuto) setSyncIndicator(player, "active");
  try {
    const state = collectPlayerState(player, session);
    const { globalState, serverState } = collectExtendedPlayerState(player);
    const prefix = syncOrigin === "fsync" ? "fsync" : "store";
    const operationId = `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const response = await apiRequest(`${chestPath(session)}/merge`, HttpRequestMethod.Post, {
      operationId, syncOrigin, isOperator: isOperator(player), state
    });
    if (response.status === 428) { invalidateConsent(player); tellRaw(player, "fb.consent.required"); return false; }
    if (response.status === 423) { syncFailed = true; tellRaw(player, "fb.msg.frozen_admin"); return false; }
    if (response.status === 403) { syncFailed = true; tellRaw(player, "fb.msg.manual_store_disabled"); return false; }
    if (response.status < 200 || response.status >= 300) throw new Error(`Chest merge returned HTTP ${response.status}: ${response.body}`);
    const merged = parseBody(response, "Chest merge");
    const mergedOwnPcdId = merged.ownPcdId || session.ownPcdId || merged.pcdId || null;
    if (mergedOwnPcdId) {
      session.ownPcdId = mergedOwnPcdId;
      const curOnb = onboarding.get(player.id);
      if (curOnb) onboarding.set(player.id, { ...curOnb, ownPcdId: mergedOwnPcdId });
    }
    const chestResponse = await apiRequest(chestPath(session), HttpRequestMethod.Get);
    if (chestResponse.status === 428) { invalidateConsent(player); tellRaw(player, "fb.consent.required"); return false; }
    if (chestResponse.status < 200 || chestResponse.status >= 300) throw new Error(`Chest verification returned HTTP ${chestResponse.status}: ${chestResponse.body}`);
    const chest = parseBody(chestResponse, "Chest verification");
    const availableIds = new Set((chest.entries || []).map(entry => entry.entryId));
    const verified = Array.isArray(merged.addedIds) && merged.addedIds.every(id => availableIds.has(id));
    if (!verified) throw new Error(`Chest merge was accepted but one or more added entries were not visible during verification; operationId=${operationId}`);

    // Persist extended global + per-server player state snapshot alongside the chest merge.
    try {
      await apiRequest('/v1/state/save', HttpRequestMethod.Post, {
        playerId: session.playerId,
        operationId,
        sourceServer: session?.serverId || currentServerId(),
        globalState,
        serverState
      });
    } catch (stateErr) {
      console.warn(`[FutureBridge State] Could not save extended state snapshot for ${logPlayerRef(player, session)}: ${stateErr}`);
    }

    if (experimentalFeaturesCached.customPcdEntries === true) {
      await customPcdBridge.runCustomFSync(player, session, {
        syncOrigin,
        operationId,
        pcdId: session.ownPcdId || merged.pcdId || null
      });
    }

    // Only clear local inventory & equipment AFTER merge AND read-back verification succeed.
    const cleared = clearStoredLocalItems(player, state);
    setFsyncDirty(session.playerId, false);
    console.warn(`[FutureBridge Chest] MERGE verified & cleared local; ${logPlayerRef(player, session)}; pcdId=${merged.pcdId || "unknown"}; operationId=${operationId}; added=${merged.addedCount}; cleared=${cleared}; revision=${chest.revision}; available=${chest.availableCount}`);
    if (syncMessagesState.get(player.id) === true) tellRaw(player, "fb.msg.store_ok", [merged.addedCount, cleared]);
    return true;
  } catch (error) {
    syncFailed = true;
    console.warn(`[FutureBridge Chest] STORE failed for ${logPlayerRef(player, session)}: ${error}`);
    tellRaw(player, "fb.msg.store_failed");
    return false;
  } finally {
    if (syncFailed) setSyncIndicator(player, "error");
    else if (quietAuto) setSyncIndicator(player, "done");
  }
}

function prepareItem(record, label, depth = 0) {
  if (Array.isArray(record?.stateWarnings) && record.stateWarnings.length) throw new Error(`${label} has unsupported or unreadable state: ${record.stateWarnings.join("; ")}`);
  if (!record || typeof record.typeId !== "string" || !record.typeId.includes(":")) throw new Error(`${label} has invalid typeId`);
  if (!Number.isInteger(record.amount) || record.amount < 1 || record.amount > 64) throw new Error(`${label} has invalid amount ${record.amount}`);
  // Signed written books must be constructed from writable_book when restoring page contents + signing.
  const baseTypeId = record.state?.book?.signed ? "minecraft:writable_book" : record.typeId;
  const stack = new ItemStack(baseTypeId, record.amount);
  applyItemState(stack, record.state || (typeof record.nameTag === "string" ? { nameTag: record.nameTag } : {}), label, depth);
  return stack;
}
function inventoryContainer(player) {
  const component = player.getComponent("minecraft:inventory");
  if (!component?.container) throw new Error("Inventory component/container unavailable");
  return component.container;
}
function findEmptySlot(container) {
  for (let slot = 0; slot < container.size; slot++) if (!container.getItem(slot)) return slot;
  return -1;
}
function resolveEquipmentSlot(slotName) {
  const match = ARMOR_AND_OFFHAND_SLOTS.find(([name]) => name === slotName);
  return match ? match[1] : undefined;
}
function isValidEquipmentSlot(slot) { return !!resolveEquipmentSlot(slot); }

function deliverEntry(player, entry) {
  const record = entry.record;
  const label = `${entry.kind === "equipment" ? "Equipment" : "Inventory"} item ${record?.typeId || "unknown"}`;
  const stack = prepareItem(record, label, 0);
  const container = inventoryContainer(player);
  const equipment = getEquippableComponent(player);
  const equipSlotValue = resolveEquipmentSlot(record.slot);

  if (entry.kind === "equipment" && equipSlotValue && equipment && !equipment.getEquipment(equipSlotValue)) {
    equipment.setEquipment(equipSlotValue, stack);
    return { destination: `equipment ${record.slot}`, dropped: false };
  }

  // Preserve the requested inventory slot when it is valid and empty; otherwise use any free slot.
  if (entry.kind === "inventory" && Number.isInteger(record.slot) && record.slot >= 0 && record.slot < container.size && !container.getItem(record.slot)) {
    container.setItem(record.slot, stack);
    return { destination: `inventory slot ${record.slot}`, dropped: false };
  }
  const freeSlot = findEmptySlot(container);
  if (freeSlot >= 0) {
    container.setItem(freeSlot, stack);
    return { destination: `inventory slot ${freeSlot}`, dropped: false };
  }

  // Inventory full: drop at the player's current location. If spawnItem throws or returns no entity,
  // the caller releases the cloud claim and the item remains in the chest.
  const droppedEntity = player.dimension.spawnItem(stack, player.location);
  if (!droppedEntity) throw new Error("Inventory is full and the world refused to spawn the dropped item; item remains in cloud storage");
  return { destination: "dropped at player's location", dropped: true, entity: droppedEntity };
}

async function claimEntry(player, session, entryId, { isAutoIsync = false } = {}) {
  const response = await apiRequest(`${chestPath(session)}/entries/${encodeURIComponent(entryId)}/claim`, HttpRequestMethod.Post, {
    claimant: session?.serverId || currentServerId(),
    leaseMs: CLAIM_LEASE_MS,
    syncOrigin: isAutoIsync ? "isync" : "manual",
    isOperator: isOperator(player)
  });
  if (response.status === 409) return undefined;
  if (response.status === 403) { const errB = parseBody(response, "Restore denied"); throw new Error(errB.message || "Manual /restore is disabled by server policy (Force Auto IF-Sync is enabled)."); }
  if (response.status < 200 || response.status >= 300) throw new Error(`Claim failed HTTP ${response.status}: ${response.body}`);
  return parseBody(response, "Claim response");
}
async function completeEntry(player, session, entryId, claimToken) {
  const response = await apiRequest(`${chestPath(session)}/entries/${encodeURIComponent(entryId)}/complete`, HttpRequestMethod.Post, { claimToken });
  if (response.status < 200 || response.status >= 300) throw new Error(`Cloud chest removal failed HTTP ${response.status}: ${response.body}`);
  return parseBody(response, "Complete response");
}
async function releaseEntry(player, session, entryId, claimToken) {
  const response = await apiRequest(`${chestPath(session)}/entries/${encodeURIComponent(entryId)}/release`, HttpRequestMethod.Post, { claimToken });
  if (response.status < 200 || response.status >= 300) throw new Error(`Claim release failed HTTP ${response.status}: ${response.body}`);
}

async function restoreExtendedPlayerState(player, session) {
  try {
    const stateResp = await apiRequest(`/v1/state/latest?playerId=${encodeURIComponent(session.playerId)}&serverId=${encodeURIComponent(currentServerId())}`, HttpRequestMethod.Get);
    if (stateResp.status >= 200 && stateResp.status < 300) {
      const stateBody = parseBody(stateResp, "State latest");
      if (stateBody.snapshot?.state) {
        const appliedCount = applyExtendedPlayerState(player, stateBody.snapshot.state);
        if (appliedCount > 0 && syncMessagesState.get(player.id) === true) {
          tellRaw(player, "fb.state.synced_fields", [String(appliedCount)]);
        }
      }
    }
  } catch (stateErr) {
    console.warn(`[FutureBridge State] Could not restore extended player state for ${logPlayerRef(player, session)}: ${stateErr}`);
  }
}

async function restoreCloudChest(player, session, { isAutoIsync = false } = {}) {
  let restored = 0, deferred = 0, skippedClaimed = 0, skippedFrozen = 0, dropped = 0;
  let syncFailed = false;
  const failures = [];
  if (isAutoIsync) setSyncIndicator(player, "active");
  try {
    const response = await apiRequest(chestPath(session), HttpRequestMethod.Get);
    if (response.status === 428) { invalidateConsent(player); tellRaw(player, "fb.consent.required"); return; }
    if (response.status < 200 || response.status >= 300) throw new Error(`Cloud chest GET returned HTTP ${response.status}: ${response.body}`);
    const chest = parseBody(response, "Cloud chest GET");
    const chestOwnPcdId = chest.ownPcdId || session.ownPcdId || chest.pcdId || null;
    if (chestOwnPcdId) {
      session.ownPcdId = chestOwnPcdId;
      const curOnb = onboarding.get(player.id);
      if (curOnb) onboarding.set(player.id, { ...curOnb, ownPcdId: chestOwnPcdId });
    }
    const allEntries = Array.isArray(chest.entries) ? chest.entries : [];
    const rawEntries = [];
    for (const e of allEntries) {
      if (e?.frozen) { skippedFrozen++; continue; }
      rawEntries.push(e);
    }
    // Only clear local items when THIS server itself previously verified a leave F-Sync upload for this player.
    // On a newly connected server (or if leave F-Sync failed), existing local items are unsynced and MUST be merged, never wiped!
    const hadLocalFsync = isFsyncDirty(session.playerId);
    const hasCloudFsync = rawEntries.some(e => e?.syncOrigin === "fsync");
    if (isAutoIsync && hadLocalFsync && hasCloudFsync) {
      const clearedLocal = clearAllLocalItems(player);
      setFsyncDirty(session.playerId, false);
      console.warn(`[FutureBridge IF-Sync] Cleared ${clearedLocal} stale local slot(s) before Auto I-Sync restore; ${logPlayerRef(player, session)}; fsyncEntries=${rawEntries.filter(e => e?.syncOrigin === "fsync").length}`);
    } else if (isAutoIsync && !hadLocalFsync && rawEntries.length > 0) {
      console.warn(`[FutureBridge IF-Sync] Preserving local items and merging ${rawEntries.length} cloud entry/entries; ${logPlayerRef(player, session)} (no prior local F-Sync on ${currentServerId()}).`);
    } else if (isAutoIsync && hadLocalFsync && !hasCloudFsync) {
      setFsyncDirty(session.playerId, false);
    }
    // Two-pass order: place equipment & items targeting empty original slots first so fallback
    // items never steal another item's original slot.
    const containerNow = inventoryContainer(player);
    const equipNow = getEquippableComponent(player);
    const entries = [...rawEntries].sort((a, b) => {
      const score = e => {
        const rec = e?.record;
        if (e?.kind === "equipment") {
          const sv = resolveEquipmentSlot(rec?.slot);
          return sv && equipNow && !equipNow.getEquipment(sv) ? 0 : 2;
        }
        if (Number.isInteger(rec?.slot) && rec.slot >= 0 && rec.slot < containerNow.size && !containerNow.getItem(rec.slot)) return 1;
        return 2;
      };
      return score(a) - score(b);
    });
    if (!entries.length) {
      if (skippedFrozen > 0) {
        tellRaw(player, "fb.msg.restore_frozen", [skippedFrozen]);
      } else if (syncMessagesState.get(player.id) === true) {
        tellRaw(player, "fb.msg.restore_empty");
      }
      console.warn(`[FutureBridge Chest] RESTORE found no available entries; ${logPlayerRef(player, session)}; frozen=${skippedFrozen}; revision=${chest.revision}; available=${chest.availableCount}`);
      await restoreExtendedPlayerState(player, session);
      if (experimentalFeaturesCached.customPcdEntries === true) {
        await customPcdBridge.runCustomISync(player, session, {
          isAutoIsync,
          pcdId: chest.ownPcdId || session.ownPcdId || chest.pcdId || null
        });
      }
      return;
    }
    console.warn(`[FutureBridge Chest] RESTORE started; ${logPlayerRef(player, session)}; entries=${entries.length}; frozen=${skippedFrozen}; isAutoIsync=${isAutoIsync}; revision=${chest.revision}`);

    for (const listedEntry of entries) {
      const entryId = listedEntry?.entryId;
      if (typeof entryId !== "string") { deferred++; failures.push({ record: listedEntry?.record, reason: "Cloud entry has no valid entry ID" }); continue; }
      let claim;
      try { claim = await claimEntry(player, session, entryId, { isAutoIsync }); }
      catch (error) { deferred++; failures.push({ record: listedEntry.record, reason: `Could not claim cloud entry: ${error.message || error}` }); continue; }
      if (!claim) { skippedClaimed++; continue; }
      const entry = claim.entry;
      const token = claim.claimToken;
      let delivery;
      try {
        delivery = deliverEntry(player, entry);
      } catch (error) {
        const reason = String(error?.message || error);
        try { await releaseEntry(player, session, entryId, token); }
        catch (releaseError) { console.warn(`[FutureBridge Chest] Could not release failed claim; ${logPlayerRef(player, session)}; entryId=${entryId}; error=${releaseError}`); }
        deferred++;
        failures.push({ record: entry.record, reason });
        console.warn(`[FutureBridge Chest] ITEM deferred; ${logPlayerRef(player, session)}; entryId=${entryId}; typeId=${entry.record?.typeId || "unknown"}; reason=${reason}`);
        continue;
      }

      try {
        await completeEntry(player, session, entryId, token);
        restored++;
        if (delivery.dropped) dropped++;
        console.warn(`[FutureBridge Chest] ITEM delivered and removed from cloud; ${logPlayerRef(player, session)}; entryId=${entryId}; typeId=${entry.record?.typeId}; destination=${delivery.destination}`);
      } catch (error) {
        // Do not release the claim: the item has already been delivered. Keep the lease to prevent
        // immediate re-delivery while the API is unavailable; inspect logs before retrying.
        deferred++;
        failures.push({ record: entry.record, reason: "Delivered, but cloud removal could not be confirmed; avoid retrying until checked" });
        console.warn(`[FutureBridge Chest] CRITICAL: item delivered but cloud removal unconfirmed; ${logPlayerRef(player, session)}; entryId=${entryId}; destination=${delivery.destination}; error=${error}`);
      }
    }

    for (const failure of failures.slice(0, 8)) {
      const itemName = typeof failure.record?.state?.nameTag === "string" && failure.record.state.nameTag.length ? failure.record.state.nameTag : (failure.record?.typeId || "Unknown item");
      const reason = failure.reason.length > 115 ? `${failure.reason.slice(0, 112)}...` : failure.reason;
      tellRaw(player, "fb.msg.restore_item_err", [itemName, reason]);
    }
    if (failures.length > 8) tellRaw(player, "fb.msg.restore_more_err", [failures.length - 8]);
    await restoreExtendedPlayerState(player, session);
    if (experimentalFeaturesCached.customPcdEntries === true) {
      await customPcdBridge.runCustomISync(player, session, {
        isAutoIsync,
        pcdId: chest.ownPcdId || session.ownPcdId || chest.pcdId || null
      });
    }
    if (deferred > 0 || failures.length > 0) syncFailed = true;
    if (syncMessagesState.get(player.id) === true || deferred > 0 || failures.length > 0) {
      tellRaw(player, "fb.msg.restore_summary", [restored, deferred]);
    }
    console.warn(`[FutureBridge Chest] RESTORE summary; ${logPlayerRef(player, session)}; restored=${restored}; deferred=${deferred}; dropped=${dropped}; frozen=${skippedFrozen}; skippedClaimed=${skippedClaimed}; failures=${failures.length}`);
  } catch (error) {
    syncFailed = true;
    tellRaw(player, "fb.msg.restore_failed");
    console.warn(`[FutureBridge Chest] RESTORE failed for ${logPlayerRef(player, session)}: ${error}`);
  } finally {
    if (syncFailed) setSyncIndicator(player, "error");
    else if (isAutoIsync) setSyncIndicator(player, "done");
  }
}

function getPlayerFromOrigin(origin) {
  const entity = origin?.sourceEntity;
  return entity && entity.typeId === "minecraft:player" ? entity : undefined;
}
function commandResult(message, success = true) {
  return { status: success ? CustomCommandStatus.Success : CustomCommandStatus.Failure, message };
}

function visitorModeApplies(player) {
  // Unconfigured worlds, worlds before initial SPI verification completes, and worlds whose
  // SPI credentials were rejected (401/403/404) never impose visitor mode or show the indicator.
  // Protected FutureBridge services still fail closed via isEnrolled().
  if (!bridgeConfig?.apiUrl || !bridgeConfig?.serverId || !bridgeConfig?.serverToken) return false;
  if (!enrollmentCheckAttempted || enrollmentAuthRejected) return false;
  const st = onboarding.get(player?.id);
  return !!player && (!st?.consented || !!st?.frozen);
}

function registerVisitorRestrictions() {
  // Do not apply visitor restrictions on worlds that have not completed server setup.
  // Once configuration exists, players without accepted consent remain restricted.
  const cancelIfVisitor=(event,player)=>{
    if (visitorModeApplies(player)) event.cancel=true;
  };
  const before=world.beforeEvents||{};
  if(before.playerBreakBlock) before.playerBreakBlock.subscribe(e=>cancelIfVisitor(e,e.player));
  if(before.playerPlaceBlock) before.playerPlaceBlock.subscribe(e=>cancelIfVisitor(e,e.player));
  if(before.itemUse) before.itemUse.subscribe(e=>cancelIfVisitor(e,e.source?.typeId==='minecraft:player'?e.source:undefined));
  if(before.itemUseOn) before.itemUseOn.subscribe(e=>cancelIfVisitor(e,e.source?.typeId==='minecraft:player'?e.source:undefined));
  if(before.playerInteractWithBlock) before.playerInteractWithBlock.subscribe(e=>cancelIfVisitor(e,e.player));
  if(before.playerInteractWithEntity) before.playerInteractWithEntity.subscribe(e=>cancelIfVisitor(e,e.player));
  if(before.entityHurt) before.entityHurt.subscribe(e => {
    const hurt = e.hurtEntity;
    if (hurt?.typeId === 'minecraft:player' && visitorModeApplies(hurt)) { e.cancel = true; return; }
    const attacker = e.damageSource?.damagingEntity;
    if (attacker?.typeId === 'minecraft:player' && visitorModeApplies(attacker)) { e.cancel = true; }
  });
}

world.afterEvents.playerSpawn.subscribe(event=>{
  if(!event.initialSpawn) return;
  const player=event.player;
  playerInitialSpawnAt.set(player.id, Date.now());
  // Prevent immediate teleport-loop bounce when arriving inside or next to a destination portal.
  portalArrivalGrace.set(player.id, Date.now() + PORTAL_ARRIVAL_GRACE_MS);
  portalMustExit.add(player.id);
  portalCountdowns.delete(player.id);
  system.runTimeout(()=>{ void (async()=>{
    if(!isPlayerValid(player)) return;
    if (bridgeConfig?.apiUrl && bridgeConfig?.serverId && bridgeConfig?.serverToken && !enrollmentVerified) await verifyEnrollment();
    if (!isEnrolled()) {
      if (isBridgeUnconfiguredOrRevoked()) clearAllKnownPortals();
      kickIfApiDown(player);
      return;
    }
    if (unreconciledPortalSync || pendingPortalClears.size > 0 || world.getAllPlayers().length === 1) {
      void syncPortalStates();
    }
    await refreshOnboarding(player,true);
  })(); },40);
});
if (world.beforeEvents?.playerLeave) {
  world.beforeEvents.playerLeave.subscribe(event => {
    const player = event.player;
    if (!player) return;
    const rb = pendingEntityRollbacks.get(player.id);
    if (rb) {
      try { system.clearRun(rb.timeoutId); } catch {}
      pendingEntityRollbacks.delete(player.id);
    }
    if (activeMecProxies.has(player.id)) {
      void closeMasterEnderChestProxy(player.id, true);
    }
    const session = onboarding.get(player.id);
    if (!isEnrolled() || !session?.consented || !session?.playerId) return;
    // Capture exact departure coordinates while the player entity is still valid (for Last Session Join).
    if (!portalTransferring.has(player.id) && !lastSessionRedirected.has(player.id)) {
      try {
        const loc = player.location;
        const dimId = player.dimension?.id || "minecraft:overworld";
        if (loc && Number.isFinite(loc.x) && Number.isFinite(loc.y) && Number.isFinite(loc.z)) {
          lastLeavePositions.set(player.id, { x: loc.x, y: loc.y, z: loc.z, dimensionId: dimId });
        }
      } catch {}
    }
    if (!forceAutoIfSyncCached && autoIfSyncState.get(player.id) === false) return;
    // Skip leave F-Sync if a portal transfer or manual store already owns syncing (prevents duplication!).
    if (portalTransferring.has(player.id) || localOperations.has(player.id)) return;
    try {
      // Capture synchronously while the player entity is still valid; transmit asynchronously.
      const state = collectPlayerState(player, session);
      const { globalState, serverState } = collectExtendedPlayerState(player);
      const opId = `fsync-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      const leaveCustomSync = experimentalFeaturesCached.customPcdEntries === true
        ? customPcdBridge.startLeaveCustomFSync(player, session, { operationId: opId, pcdId: session.ownPcdId || null })
        : { active: false };
      system.run(() => {
        void (async () => {
          const customLeavePromise = leaveCustomSync.active ? leaveCustomSync.waitAndFlush() : null;
          try {
            let mergeOk = false;
            if (state.inventory.length || state.equipment.length) {
              const mr = await apiRequest(`${chestPath(session)}/merge`, HttpRequestMethod.Post, { operationId: opId, syncOrigin: "fsync", state });
              mergeOk = mr && mr.status >= 200 && mr.status < 300;
              if (mergeOk) setFsyncDirty(session.playerId, true);
              else console.warn(`[FutureBridge IF-Sync] Leave F-Sync merge HTTP ${mr?.status} — local items NOT marked dirty; ${logPlayerRef(player, session)}.`);
            } else {
              setFsyncDirty(session.playerId, false);
              mergeOk = true;
            }
            await apiRequest('/v1/state/save', HttpRequestMethod.Post, {
              playerId: session.playerId, operationId: opId,
              sourceServer: currentServerId(), globalState, serverState
            });
            console.warn(`[FutureBridge IF-Sync] F-Sync completed on leave for ${logPlayerRef(player, session)}; dirty=${mergeOk && (state.inventory.length + state.equipment.length) > 0}.`);
          } catch (error) {
            console.warn(`[FutureBridge IF-Sync] F-Sync failed on leave for ${logPlayerRef(player, session)}: ${error}`);
          } finally {
            if (customLeavePromise) {
              try { await customLeavePromise; } catch {}
            }
          }
        })();
      });
    } catch (error) {
      console.warn(`[FutureBridge IF-Sync] Could not snapshot player on leave: ${error}`);
    }
  });
}
world.afterEvents.playerLeave.subscribe(event=>{
  cancelPendingJoinAction(event.playerId);
  playerInitialSpawnAt.delete(event.playerId);
  const departing = onboarding.get(event.playerId);
  customPcdBridge.handleAfterPlayerLeave(event.playerId, departing?.playerId || null);
  const leavePos = lastLeavePositions.get(event.playerId) || null;
  lastLeavePositions.delete(event.playerId);
  const wasRedirected = lastSessionRedirected.has(event.playerId);
  lastSessionRedirected.delete(event.playerId);
  if (departing?.playerId && departing?.consented && !wasRedirected) {
    void sendPresenceHeartbeat(departing.playerId, "inactive", leavePos);
  }
  onboarding.delete(event.playerId);
  autoIfSyncState.delete(event.playerId);
  crossMessagingState.delete(event.playerId);
  portalCooldowns.delete(event.playerId);
  portalCountdowns.delete(event.playerId);
  portalArrivalGrace.delete(event.playerId);
  portalMustExit.delete(event.playerId);
  portalTransferring.delete(event.playerId);
  onboardingInFlight.delete(event.playerId);
  activeConsentPrompts.delete(event.playerId);
  quickSetupPrompted.delete(event.playerId);
  localOperations.delete(event.playerId);
});

// =========================================================================
// /pen UI & PCD Quick Setup
// =========================================================================
async function fetchDashboardSummary(session) {
  const response = await apiRequest(`/v1/pendashboard/summary?sessionId=${encodeURIComponent(session.sessionId)}&serverId=${encodeURIComponent(currentServerId())}`, HttpRequestMethod.Get);
  if (response.status < 200 || response.status >= 300) throw new Error(`Dashboard summary HTTP ${response.status}: ${response.body}`);
  return parseBody(response, "Dashboard summary");
}

function formatDeadline(ms) {
  if (!ms) return "none";
  const remainingMin = Math.max(0, Math.ceil((Number(ms) - Date.now()) / 60000));
  const hours = Math.floor(remainingMin / 60);
  const mins = remainingMin % 60;
  return `${hours}h ${mins}m remaining`;
}

async function openPcdQuickSetup(player, session) {
  if (!isPlayerValid(player) || activeConsentPrompts.has(player.id)) return false;
  activeConsentPrompts.add(player.id);
  try {
    const form = new ModalFormData()
      .title(rawTrans("fb.setup.title"))
      .textField(rawTrans("fb.setup.name_field"), rawTrans("fb.setup.name_ph"), { defaultValue: "" })
      .textField(rawTrans("fb.common.new_pin_4"), "0123", { defaultValue: "" });
    const res = await form.show(player);
    if (res.canceled || !Array.isArray(res.formValues)) return false;
    const pcdName = String(res.formValues[0] || "").trim();
    const pin = String(res.formValues[1] || "").trim();
    if (!pcdName || pcdName.length > 40) { tellRaw(player, "fb.setup.name_err"); return false; }
    if (!/^\d{4}$/.test(pin)) { tellRaw(player, "fb.common.pin_digits"); return false; }
    const apiRes = await apiRequest('/v1/pcd/setup', HttpRequestMethod.Post, { playerId: session.playerId, pcdName, pin });
    const body = parseBody(apiRes, "PCD Quick Setup");
    if (apiRes.status < 200 || apiRes.status >= 300) {
      tellRaw(player, "fb.setup.err");
      if (body.message || body.error) tell(player, body.message || body.error);
      return false;
    }
    tellRaw(player, "fb.setup.ok", [body.pcdName]);
    // Send recovery code privately in chat once; never log it.
    tellRaw(player, "fb.setup.recovery_once", [body.recoveryCode]);
    return true;
  } finally {
    activeConsentPrompts.delete(player.id);
  }
}

async function openMyPpiMenu(player, session) {
  while (isPlayerValid(player)) {
    const summary = await fetchDashboardSummary(session);
    syncPlayerNameTag(player, summary);
    forceAutoIfSyncCached = summary.forceAutoIfSync !== false;
    autoIfSyncState.set(player.id, summary.effectiveAutoIfSync !== false);
    crossMessagingState.set(player.id, summary.crossMessaging !== false);
    syncMessagesState.set(player.id, summary.syncMessages === true);
    const delText = summary.deletionRequest
      ? formatDeadline(summary.deletionRequest.scheduledForMs)
      : "—";
    const body = rawLines([
      { rawtext: [{ text: "§l" }, rawTrans("fb.profile.sec_identity"), { text: "§r" }] },
      rawTrans("fb.profile.id_line", [summary.playerId || "—"]),
      rawTrans("fb.profile.fbname_line", [summary.fbUsername || "—"]),
      rawTrans("fb.profile.status_line", [summary.profileStatus || "visitor", summary.mandatoryConsent ? "OK" : "..."]),
      { rawtext: [{ text: "§l" }, rawTrans("fb.profile.sec_prefs"), { text: "§r" }] },
      summary.forceAutoIfSync !== false
        ? rawTrans("fb.profile.autosync_forced_line")
        : rawTrans("fb.profile.autosync_line", [summary.autoIfSync !== false ? "ON" : "OFF"]),
      rawTrans("fb.profile.syncmsg_line", [summary.syncMessages === true ? "ON" : "OFF"]),
      rawTrans("fb.profile.xmsg_line", [summary.crossMessaging !== false ? "ON" : "OFF"]),
      rawTrans("fb.profile.op_line", [summary.allowOpManagement ? "ON" : "OFF"]),
      rawTrans("fb.profile.frozen_del_line", [summary.frozen ? "YES" : "No", delText])
    ]);
    const form = new ActionFormData()
      .title(rawTrans("fb.profile.title"))
      .body(body)
      .button(rawTrans("fb.profile.btn_username"))
      .button(rawTrans("fb.profile.btn_export"))
      .button(rawTrans(summary.deletionRequest ? "fb.profile.btn_del_cancel" : "fb.profile.btn_del_req"))
      .button(rawTrans(summary.forceAutoIfSync !== false ? "fb.profile.btn_auto_forced" : (summary.autoIfSync !== false ? "fb.profile.btn_auto_disable" : "fb.profile.btn_auto_enable")))
      .button(rawTrans(summary.syncMessages === true ? "fb.profile.btn_syncmsg_disable" : "fb.profile.btn_syncmsg_enable"))
      .button(rawTrans(summary.crossMessaging !== false ? "fb.profile.btn_xmsg_disable" : "fb.profile.btn_xmsg_enable"))
      .button(rawTrans(summary.allowOpManagement ? "fb.profile.btn_op_disable" : "fb.profile.btn_op_enable"))
      .button(rawTrans("fb.menu.back"));
    const res = await form.show(player);
    if (res.canceled || res.selection === 7) return;
    if (res.selection === 0) {
      const f = new ModalFormData()
        .title(rawTrans("fb.profile.m_user_title"))
        .textField(rawTrans("fb.profile.m_user_field"), "my_name", { defaultValue: summary.fbUsername || "" })
        .textField(rawTrans("fb.common.confirm_mc_user"), rawTrans("fb.common.confirm_mc_ph"), { defaultValue: "" });
      const r = await f.show(player);
      if (r.canceled || !Array.isArray(r.formValues)) continue;
      const apiRes = await apiRequest('/v1/ppi/username', HttpRequestMethod.Post, {
        sessionId: session.sessionId, serverId: currentServerId(),
        fbUsername: String(r.formValues[0] || "").trim(),
        confirmUsername: String(r.formValues[1] || "").trim()
      });
      const b = parseBody(apiRes, "FB Username");
      if (apiRes.status < 300) {
        tellRaw(player, "fb.msg.fb_name_updated", [b.fbUsername]);
        syncPlayerNameTag(player, { displayHostUsername: summary.sharedMembership?.hostFbUsername || b.fbUsername });
      } else {
        tellRaw(player, "fb.profile.user_err");
        if (b.message || b.error) tell(player, b.message || b.error);
      }
    } else if (res.selection === 1) {
      const f = new ModalFormData()
        .title(rawTrans("fb.profile.m_export_title"))
        .textField(rawTrans("fb.common.confirm_mc_user"), rawTrans("fb.common.confirm_mc_ph"), { defaultValue: "" });
      const r = await f.show(player);
      if (r.canceled || !Array.isArray(r.formValues)) continue;
      const apiRes = await apiRequest('/v1/privacy/export/request', HttpRequestMethod.Post, {
        sessionId: session.sessionId, serverId: currentServerId(),
        confirmUsername: String(r.formValues[0] || "").trim()
      });
      const b = parseBody(apiRes, "Data Export");
      if (apiRes.status < 300) tellRaw(player, b.reused ? "fb.profile.export_reused" : "fb.profile.export_link", b.reused ? [b.ttlHours || 12, b.exportUrl] : [b.exportUrl]);
      else {
        tellRaw(player, "fb.profile.export_err");
        if (b.message || b.error) tell(player, b.message || b.error);
      }
    } else if (res.selection === 2) {
      if (summary.deletionRequest) {
        const apiRes = await apiRequest('/v1/privacy/deletion/cancel', HttpRequestMethod.Post, { sessionId: session.sessionId, serverId: currentServerId() });
        const b = parseBody(apiRes, "Cancel Deletion");
        if (apiRes.status < 300) tellRaw(player, "fb.msg.del_cancelled");
        else { tellRaw(player, "fb.profile.del_cancel_err"); if (b.message || b.error) tell(player, b.message || b.error); }
      } else {
        const f = new ModalFormData()
          .title(rawTrans("fb.profile.m_del_title"))
          .textField(rawTrans("fb.common.confirm_mc_user"), rawTrans("fb.common.confirm_mc_ph"), { defaultValue: "" });
        const r = await f.show(player);
        if (r.canceled || !Array.isArray(r.formValues)) continue;
        const apiRes = await apiRequest('/v1/privacy/deletion/request', HttpRequestMethod.Post, {
          sessionId: session.sessionId, serverId: currentServerId(),
          confirmUsername: String(r.formValues[0] || "").trim()
        });
        const b = parseBody(apiRes, "Deletion Request");
        if (apiRes.status < 300) tellRaw(player, "fb.msg.del_scheduled");
        else { tellRaw(player, "fb.profile.del_err"); if (b.message || b.error) tell(player, b.message || b.error); }
      }
    } else if (res.selection === 3) {
      if (summary.forceAutoIfSync !== false) {
        tellRaw(player, "fb.msg.auto_sync_forced");
        continue;
      }
      const nextVal = !(summary.autoIfSync !== false);
      const apiRes = await apiRequest('/v1/ppi/auto-if-sync', HttpRequestMethod.Post, {
        sessionId: session.sessionId, serverId: currentServerId(), enabled: nextVal
      });
      const b = parseBody(apiRes, "Auto IF-Sync");
      if (apiRes.status < 300) {
        autoIfSyncState.set(player.id, b.autoIfSync);
        tellRaw(player, b.autoIfSync ? "fb.msg.auto_sync_on" : "fb.msg.auto_sync_off");
      } else tellRaw(player, "fb.profile.autosync_err");
    } else if (res.selection === 4) {
      const nextVal = !(summary.syncMessages === true);
      const apiRes = await apiRequest('/v1/ppi/sync-messages', HttpRequestMethod.Post, {
        sessionId: session.sessionId, serverId: currentServerId(), enabled: nextVal
      });
      const b = parseBody(apiRes, "Sync Messages");
      if (apiRes.status < 300) {
        syncMessagesState.set(player.id, !!b.syncMessages);
        tellRaw(player, b.syncMessages ? "fb.msg.sync_msgs_on" : "fb.msg.sync_msgs_off");
      } else tellRaw(player, "fb.profile.syncmsg_err");
    } else if (res.selection === 5) {
      const nextVal = !(summary.crossMessaging !== false);
      const apiRes = await apiRequest('/v1/ppi/cross-messaging', HttpRequestMethod.Post, {
        sessionId: session.sessionId, serverId: currentServerId(), enabled: nextVal
      });
      const b = parseBody(apiRes, "Cross-Messaging");
      if (apiRes.status < 300) {
        crossMessagingState.set(player.id, b.crossMessaging);
        tellRaw(player, b.crossMessaging ? "fb.msg.xmsg_on" : "fb.msg.xmsg_off");
      } else tellRaw(player, "fb.profile.xmsg_err");
    } else if (res.selection === 6) {
      const nextVal = !summary.allowOpManagement;
      const f = new ModalFormData()
        .title(rawTrans(nextVal ? "fb.profile.m_op_on_title" : "fb.profile.m_op_off_title"))
        .textField(rawTrans("fb.common.confirm_mc_user"), rawTrans("fb.common.confirm_mc_ph"), { defaultValue: "" });
      const r = await f.show(player);
      if (r.canceled || !Array.isArray(r.formValues)) continue;
      const apiRes = await apiRequest('/v1/ppi/op-management', HttpRequestMethod.Post, {
        sessionId: session.sessionId, serverId: currentServerId(),
        enabled: nextVal,
        confirmUsername: String(r.formValues[0] || "").trim()
      });
      const b = parseBody(apiRes, "PPI Op Management");
      if (apiRes.status < 300) tellRaw(player, "fb.profile.op_state", [b.allowOpManagement ? "ON" : "OFF"]);
      else { tellRaw(player, "fb.profile.op_err"); if (b.message || b.error) tell(player, b.message || b.error); }
    }
  }
}

async function openManageMembersMenu(player, session) {
  while (isPlayerValid(player)) {
    const form = new ActionFormData()
      .title(rawTrans("fb.cloud.mgmt_title"))
      .body(rawTrans("fb.cloud.mgmt_body"))
      .button(rawTrans("fb.cloud.btn_shared"))
      .button(rawTrans("fb.cloud.btn_blocked"))
      .button(rawTrans("fb.menu.back"));
    const res = await form.show(player);
    if (res.canceled || res.selection === 2) return;
    const isBlocked = res.selection === 1;
    while (isPlayerValid(player)) {
      const listRes = await apiRequest(`/v1/pcd/members?playerId=${encodeURIComponent(session.playerId)}`, HttpRequestMethod.Get);
      if (listRes.status < 200 || listRes.status >= 300) { tellRaw(player, "fb.cloud.list_err"); break; }
      const data = parseBody(listRes, "PCD Members");
      const list = isBlocked ? (data.blocked || []) : (data.shared || []);
      const mForm = new ActionFormData()
        .title(rawTrans(isBlocked ? "fb.cloud.list_blocked_title" : "fb.cloud.list_shared_title"))
        .body(rawTrans(list.length ? "fb.cloud.list_pick" : "fb.cloud.list_empty"));
      for (const m of list) mForm.button(`${m.fbUsername || m.memberPlayerId.slice(0, 8)}`);
      mForm.button(rawTrans("fb.menu.back"));
      const pick = await mForm.show(player);
      if (pick.canceled || pick.selection === list.length) break;
      const target = list[pick.selection];
      if (isBlocked) {
        await apiRequest('/v1/pcd/members/unblock', HttpRequestMethod.Post, { playerId: session.playerId, memberPlayerId: target.memberPlayerId });
        tellRaw(player, "fb.cloud.unblocked");
      } else {
        const act = await new ActionFormData()
          .title(rawTrans("fb.cloud.member_title"))
          .body(rawTrans("fb.cloud.member_body", [target.fbUsername || target.memberPlayerId]))
          .button(rawTrans("fb.cloud.btn_kick"))
          .button(rawTrans("fb.cloud.btn_block"))
          .button(rawTrans("fb.menu.back"))
          .show(player);
        if (act.canceled || act.selection === 2) continue;
        const ep = act.selection === 1 ? '/v1/pcd/members/block' : '/v1/pcd/members/kick';
        await apiRequest(ep, HttpRequestMethod.Post, { playerId: session.playerId, memberPlayerId: target.memberPlayerId });
        tellRaw(player, act.selection === 1 ? "fb.cloud.blocked" : "fb.cloud.kicked");
      }
    }
  }
}

async function promptPcdOwnerConfirmation(player, titleRaw) {
  const r = await new ModalFormData()
    .title(titleRaw)
    .textField(rawTrans("fb.common.pin_4"), "0123", { defaultValue: "" })
    .textField(rawTrans("fb.common.host_fb_user"), rawTrans("fb.common.host_fb_ph"), { defaultValue: "" })
    .show(player);
  if (r.canceled || !Array.isArray(r.formValues)) return null;
  const currentPin = String(r.formValues[0] || "").trim();
  const confirmHostFbUsername = String(r.formValues[1] || "").trim();
  if (!/^\d{4}$/.test(currentPin) || !confirmHostFbUsername) {
    tellRaw(player, "fb.common.pin_and_host_required");
    return null;
  }
  return { currentPin, confirmHostFbUsername };
}

async function promptSetPinAfterRecover(player, session) {
  while (isPlayerValid(player)) {
    const f = await new ModalFormData()
      .title(rawTrans("fb.recover.newpin_title"))
      .textField(rawTrans("fb.recover.newpin_field"), "0123", { defaultValue: "" })
      .show(player);
    if (f.canceled || !Array.isArray(f.formValues)) {
      tellRaw(player, "fb.recover.newpin_skip");
      return false;
    }
    const newPin = String(f.formValues[0] || "").trim();
    if (!/^\d{4}$/.test(newPin)) { tellRaw(player, "fb.common.pin_digits"); continue; }
    const apiRes = await apiRequest('/v1/pcd/pin/reset-after-recover', HttpRequestMethod.Post, {
      sessionId: session.sessionId, serverId: currentServerId(), newPin
    });
    const b = parseBody(apiRes, "Set New PIN");
    if (apiRes.status < 300) { tellRaw(player, "fb.recover.newpin_saved"); return true; }
    tellRaw(player, "fb.recover.newpin_err");
    if (b.message || b.error) tell(player, b.message || b.error);
    return false;
  }
  return false;
}

async function openMyPcdMenu(player, session) {
  while (isPlayerValid(player)) {
    const summary = await fetchDashboardSummary(session);
    syncPlayerNameTag(player, summary);
    const pcd = summary.ownPcd;
    const mem = summary.sharedMembership;
    if (!pcd) { tellRaw(player, "fb.cloud.none"); return; }

    // Secondary user view
    if (mem) {
      const ownEntries = Number(pcd.entryCount || 0);
      const body = rawLines([
        rawTrans("fb.cloud.role_secondary"),
        rawTrans("fb.cloud.sec_host_line", [mem.hostPcdName || mem.hostPcdId]),
        rawTrans("fb.cloud.sec_user_line", [mem.hostFbUsername || "—"]),
        rawTrans("fb.cloud.sec_type_line"),
        rawTrans("fb.cloud.sec_members_line", [mem.memberCount || 1]),
        rawTrans("fb.cloud.sec_own_line", [pcd.status]),
        rawTrans("fb.cloud.sec_entries_line", [ownEntries])
      ]);
      const secForm = new ActionFormData()
        .title(rawTrans("fb.cloud.title_secondary"))
        .body(body);
      if (ownEntries > 0) secForm.button(rawTrans("fb.cloud.btn_merge_dormant"));
      secForm.button(rawTrans("fb.cloud.btn_leave"));
      secForm.button(rawTrans("fb.menu.back"));
      const secRes = await secForm.show(player);
      if (secRes.canceled) return;
      const mergeIdx = ownEntries > 0 ? 0 : -1;
      const leaveIdx = ownEntries > 0 ? 1 : 0;
      const backIdx = ownEntries > 0 ? 2 : 1;
      if (secRes.selection === backIdx) return;

      if (secRes.selection === mergeIdx) {
        const warn = await new ActionFormData()
          .title(rawTrans("fb.cloud.merge_title"))
          .body(rawTrans("fb.cloud.merge_body", [ownEntries, mem.hostPcdName || mem.hostPcdId]))
          .button(rawTrans("fb.cloud.merge_yes"))
          .button(rawTrans("fb.common.cancel"))
          .show(player);
        if (warn.canceled || warn.selection !== 0) continue;
        const mergeRes = await apiRequest('/v1/pcd/merge-own', HttpRequestMethod.Post, { playerId: session.playerId });
        const mb = parseBody(mergeRes, "Merge Own PCD");
        if (mergeRes.status < 300) tellRaw(player, "fb.cloud.merge_ok", [mb.movedEntries || 0, mb.hostPcdName]);
        else { tellRaw(player, "fb.cloud.merge_err"); if (mb.message || mb.error) tell(player, mb.message || mb.error); }
        continue;
      }

      if (secRes.selection !== leaveIdx) return;
      const apiRes = await apiRequest('/v1/pcd/leave', HttpRequestMethod.Post, { playerId: session.playerId });
      const lb = parseBody(apiRes, "Leave PCD");
      if (apiRes.status < 300) {
        tellRaw(player, "fb.cloud.leave_ok");
        const fresh = await fetchDashboardSummary(session).catch(() => null);
        if (fresh) syncPlayerNameTag(player, fresh);
      } else {
        tellRaw(player, "fb.cloud.leave_err");
        if (lb.message || lb.error) tell(player, lb.message || lb.error);
      }
      continue;
    }

    if (!pcd.configured) {
      const proceed = await new ActionFormData()
        .title(rawTrans("fb.cloud.title_setup"))
        .body(rawTrans("fb.cloud.setup_body"))
        .button(rawTrans("fb.cloud.btn_start_setup"))
        .button(rawTrans("fb.menu.back"))
        .show(player);
      if (proceed.canceled || proceed.selection === 1) return;
      await openPcdQuickSetup(player, session);
      continue;
    }

    if (pcd.pinRequired) {
      await promptSetPinAfterRecover(player, session);
      continue;
    }

    if (summary.pendingMgmtRequest) {
      const req = summary.pendingMgmtRequest;
      const decision = await new ActionFormData()
        .title(rawTrans("fb.cloud.req_title"))
        .body(rawTrans("fb.cloud.req_body", [req.requestedBy, pcd.pcdName || ""]))
        .button(rawTrans("fb.cloud.btn_approve"))
        .button(rawTrans("fb.cloud.btn_decline"))
        .show(player);
      if (!decision.canceled) {
        const rr = await apiRequest('/v1/pcd/management-request/respond', HttpRequestMethod.Post, {
          playerId: session.playerId,
          requestId: req.requestId,
          approve: decision.selection === 0
        });
        tellRaw(player, rr.status < 300 ? (decision.selection === 0 ? "fb.cloud.req_approved" : "fb.cloud.req_declined") : "fb.cloud.req_err");
        continue;
      }
    }

    const body = rawLines([
      rawTrans("fb.cloud.role_primary"),
      rawTrans("fb.cloud.name_line", [pcd.pcdName || "—"]),
      rawTrans("fb.cloud.id_line", [pcd.pcdId]),
      rawTrans("fb.cloud.rev_line", [pcd.revision, pcd.status]),
      rawTrans("fb.cloud.shared_line", [!sharedPcdEnabledCached ? "OFF (Server)" : (pcd.sharingEnabled ? "ON (Pool)" : "OFF")]),
      rawTrans("fb.cloud.op_line", [pcd.allowOpManagement ? "ON" : "OFF"]),
      rawTrans("fb.cloud.frozen_line", [pcd.frozen ? "YES" : "No"]),
      rawTrans("fb.cloud.members_line", [pcd.memberCount ?? (pcd.sharedMemberCount + 1), pcd.blockedCount]),
      pcd.unownedDeleteAtMs ? rawTrans("fb.cloud.unowned_line", [formatDeadline(pcd.unownedDeleteAtMs)]) : ""
    ]);
    const form = new ActionFormData()
      .title(rawTrans("fb.cloud.title"))
      .body(body)
      .button(rawTrans("fb.cloud.btn_rename"))
      .button(rawTrans("fb.cloud.btn_pin"))
      .button(rawTrans("fb.cloud.btn_regen"))
      .button(rawTrans(!sharedPcdEnabledCached ? "fb.cloud.btn_share_disabled" : (pcd.sharingEnabled ? "fb.cloud.btn_share_off" : "fb.cloud.btn_share_on")))
      .button(rawTrans(pcd.allowOpManagement ? "fb.cloud.btn_op_off" : "fb.cloud.btn_op_on"))
      .button(rawTrans("fb.cloud.btn_manage"))
      .button(rawTrans("fb.menu.back"));
    const res = await form.show(player);
    if (res.canceled || res.selection === 6) return;

    if (res.selection === 0) {
      const r = await new ModalFormData().title(rawTrans("fb.cloud.m_rename_title"))
        .textField(rawTrans("fb.cloud.m_rename_field"), rawTrans("fb.setup.name_ph"), { defaultValue: pcd.pcdName || "" })
        .textField(rawTrans("fb.common.pin_4"), "0123", { defaultValue: "" })
        .textField(rawTrans("fb.common.host_fb_user"), rawTrans("fb.common.host_fb_ph"), { defaultValue: "" })
        .show(player);
      if (r.canceled || !Array.isArray(r.formValues)) continue;
      const apiRes = await apiRequest('/v1/pcd/name', HttpRequestMethod.Post, {
        playerId: session.playerId,
        pcdName: String(r.formValues[0] || "").trim(),
        currentPin: String(r.formValues[1] || "").trim(),
        confirmHostFbUsername: String(r.formValues[2] || "").trim()
      });
      const b = parseBody(apiRes, "PCD Name");
      if (apiRes.status < 300) tellRaw(player, "fb.cloud.renamed", [b.pcdName]);
      else { tellRaw(player, "fb.cloud.rename_err"); if (b.message || b.error) tell(player, b.message || b.error); }
    } else if (res.selection === 1) {
      const creds = await promptPcdOwnerConfirmation(player, rawTrans("fb.cloud.m_verify_pin"));
      if (!creds) continue;
      const verifyRes = await apiRequest('/v1/pcd/pin/verify', HttpRequestMethod.Post, { playerId: session.playerId, ...creds });
      const vb = parseBody(verifyRes, "Verify PIN");
      if (verifyRes.status < 200 || verifyRes.status >= 300) {
        tellRaw(player, "fb.cloud.pin_verify_err");
        if (vb.message || vb.error) tell(player, vb.message || vb.error);
        continue;
      }
      const nextForm = await new ModalFormData().title(rawTrans("fb.cloud.m_new_pin_title"))
        .textField(rawTrans("fb.common.new_pin_4"), "0456", { defaultValue: "" })
        .show(player);
      if (nextForm.canceled || !Array.isArray(nextForm.formValues)) {
        tellRaw(player, "fb.cloud.pin_cancelled");
        continue;
      }
      const newPin = String(nextForm.formValues[0] || "").trim();
      const apiRes = await apiRequest('/v1/pcd/pin', HttpRequestMethod.Post, { playerId: session.playerId, ...creds, newPin });
      const b = parseBody(apiRes, "PCD PIN");
      if (apiRes.status < 300) tellRaw(player, "fb.cloud.pin_updated");
      else { tellRaw(player, "fb.cloud.pin_err"); if (b.message || b.error) tell(player, b.message || b.error); }
    } else if (res.selection === 2) {
      const rf = await new ModalFormData().title(rawTrans("fb.cloud.m_regen_title"))
        .textField(rawTrans("fb.cloud.regen_field"), rawTrans("fb.common.host_fb_ph"), { defaultValue: "" })
        .show(player);
      if (rf.canceled || !Array.isArray(rf.formValues)) continue;
      const confirmHostFbUsername = String(rf.formValues[0] || "").trim();
      if (!confirmHostFbUsername) { tellRaw(player, "fb.cloud.host_fb_required"); continue; }
      const apiRes = await apiRequest('/v1/pcd/recovery/regenerate', HttpRequestMethod.Post, {
        playerId: session.playerId, confirmHostFbUsername
      });
      const b = parseBody(apiRes, "Recovery Regen");
      if (apiRes.status < 300) tellRaw(player, "fb.cloud.regen_once", [b.recoveryCode]);
      else { tellRaw(player, "fb.cloud.regen_err"); if (b.message || b.error) tell(player, b.message || b.error); }
    } else if (res.selection === 3) {
      if (!sharedPcdEnabledCached && !pcd.sharingEnabled) {
        tellRaw(player, "fb.cloud.shared_disabled_admin");
        continue;
      }
      if (!pcd.sharingEnabled) {
        const info = await new ActionFormData()
          .title(rawTrans("fb.cloud.share_enable_title"))
          .body(rawTrans("fb.cloud.share_enable_body"))
          .button(rawTrans("fb.common.continue"))
          .button(rawTrans("fb.menu.back"))
          .show(player);
        if (info.canceled || info.selection === 1) continue;
      }
      const creds = await promptPcdOwnerConfirmation(player, rawTrans(pcd.sharingEnabled ? "fb.cloud.btn_share_off" : "fb.cloud.btn_share_on"));
      if (!creds) continue;
      const apiRes = await apiRequest('/v1/pcd/sharing', HttpRequestMethod.Post, {
        playerId: session.playerId, enabled: !pcd.sharingEnabled, ...creds
      });
      const b = parseBody(apiRes, "PCD Sharing");
      if (apiRes.status < 300) {
        if (b.sharingEnabled) tellRaw(player, "fb.cloud.share_on_ok");
        else tellRaw(player, "fb.cloud.share_off_ok", [b.kickedCount || 0]);
      } else { tellRaw(player, "fb.cloud.share_err"); if (b.message || b.error) tell(player, b.message || b.error); }
    } else if (res.selection === 4) {
      const nextVal = !pcd.allowOpManagement;
      const creds = await promptPcdOwnerConfirmation(player, rawTrans(nextVal ? "fb.cloud.btn_op_on" : "fb.cloud.btn_op_off"));
      if (!creds) continue;
      const apiRes = await apiRequest('/v1/pcd/op-management', HttpRequestMethod.Post, {
        playerId: session.playerId, enabled: nextVal, ...creds
      });
      const b = parseBody(apiRes, "PCD Op Management");
      if (apiRes.status < 300) tellRaw(player, "fb.cloud.op_state", [b.allowOpManagement ? "ON" : "OFF"]);
      else { tellRaw(player, "fb.cloud.op_err"); if (b.message || b.error) tell(player, b.message || b.error); }
    } else if (res.selection === 5) {
      await openManageMembersMenu(player, session);
    }
  }
}

async function openJoinPcdForm(player, session, summary) {
  if (summary?.sharedPcdEnabled === false || !sharedPcdEnabledCached) {
    tellRaw(player, "fb.cloud.shared_disabled_admin");
    return;
  }
  const r = await new ModalFormData()
    .title(rawTrans("fb.join.title"))
    .textField(rawTrans("fb.join.host_field"), "host_name", { defaultValue: "" })
    .textField(rawTrans("fb.join.cloud_field"), rawTrans("fb.setup.name_ph"), { defaultValue: "" })
    .textField(rawTrans("fb.join.pin_field"), "0123", { defaultValue: "" })
    .show(player);
  if (r.canceled || !Array.isArray(r.formValues)) return;
  const hostUsername = String(r.formValues[0] || "").trim();
  const pcdName = String(r.formValues[1] || "").trim();
  const pin = String(r.formValues[2] || "").trim();
  if (!hostUsername || !pcdName || !/^\d{4}$/.test(pin)) {
    tellRaw(player, "fb.join.fields_required");
    return;
  }

  const prevRes = await apiRequest('/v1/pcd/join/preview', HttpRequestMethod.Post, {
    playerId: session.playerId, hostUsername, pcdName, pin
  });
  const preview = parseBody(prevRes, "Join PCD Preview");
  if (prevRes.status >= 300) {
    tellRaw(player, "fb.join.lookup_err");
    if (preview.message || preview.error) tell(player, preview.message || preview.error);
    return;
  }

  const ownEntries = Number(preview.ownEntryCount ?? summary?.ownPcd?.entryCount ?? 0);
  const lines = [
    rawTrans("fb.join.prev_host", [preview.hostPcdName]),
    rawTrans("fb.join.prev_user", [preview.hostFbUsername || hostUsername]),
    rawTrans("fb.join.prev_members", [preview.memberCount || 1]),
    " ",
    rawTrans("fb.join.prev_type"),
    " ",
    rawTrans("fb.join.prev_own", [preview.ownPcdStatus || "active", ownEntries])
  ];
  if (preview.alreadyInSharedPcd) {
    lines.push(" ", rawTrans("fb.join.prev_warn", [preview.currentHostPcdName, preview.hostPcdName]));
  }

  const confirmForm = await new ActionFormData()
    .title(rawTrans("fb.join.confirm_title"))
    .body(rawLines(lines))
    .button(rawTrans("fb.join.btn_dormant"))
    .button(rawTrans("fb.join.btn_merge"))
    .button(rawTrans("fb.join.btn_cancel"))
    .show(player);
  if (confirmForm.canceled || confirmForm.selection === 2) return;

  const joinMode = confirmForm.selection === 1 ? "merge" : "dormant";
  if (joinMode === "merge" && ownEntries > 0) {
    const warn = await new ActionFormData()
      .title(rawTrans("fb.join.merge_confirm_title"))
      .body(rawTrans("fb.join.merge_confirm_body", [ownEntries, preview.hostPcdName]))
      .button(rawTrans("fb.join.btn_yes_merge"))
      .button(rawTrans("fb.common.cancel"))
      .show(player);
    if (warn.canceled || warn.selection !== 0) return;
  }

  const apiRes = await apiRequest('/v1/pcd/join', HttpRequestMethod.Post, {
    playerId: session.playerId, hostUsername, pcdName, pin, joinMode
  });
  const b = parseBody(apiRes, "Join PCD");
  if (apiRes.status < 300) {
    if (b.leftPreviousHost) tellRaw(player, "fb.join.left_prev", [b.leftPreviousHost]);
    if (joinMode === "merge") tellRaw(player, "fb.join.ok_merge", [b.hostPcdName, b.movedEntries || 0]);
    else tellRaw(player, "fb.join.ok_dormant", [b.hostPcdName]);
    const fresh = await fetchDashboardSummary(session).catch(() => null);
    if (fresh) syncPlayerNameTag(player, fresh);
  } else {
    tellRaw(player, "fb.join.err");
    if (b.message || b.error) tell(player, b.message || b.error);
  }
}

async function openRecoverForm(player, session) {
  const r = await new ModalFormData()
    .title(rawTrans("fb.recover.title"))
    .textField(rawTrans("fb.recover.code_field"), "FB-XXXX-XXXX-XXXX", { defaultValue: "" })
    .textField(rawTrans("fb.recover.user_field"), "host_fb_username", { defaultValue: "" })
    .textField(rawTrans("fb.recover.cloud_field"), rawTrans("fb.setup.name_ph"), { defaultValue: "" })
    .show(player);
  if (r.canceled || !Array.isArray(r.formValues)) return;
  const recoveryCode = String(r.formValues[0] || "").trim();
  const fbUsername = String(r.formValues[1] || "").trim();
  const pcdName = String(r.formValues[2] || "").trim();
  if (!recoveryCode || !fbUsername || !pcdName) {
    tellRaw(player, "fb.recover.fields_required");
    return;
  }
  const apiRes = await apiRequest('/v1/pcd/recover', HttpRequestMethod.Post, {
    sessionId: session.sessionId, serverId: currentServerId(),
    recoveryCode, fbUsername, pcdName
  });
  const b = parseBody(apiRes, "Recover PCD");
  if (apiRes.status < 300) {
    onboarding.delete(player.id);
    tellRaw(player, b.kickedPreviousOwner ? "fb.recover.ok_kicked" : "fb.recover.ok");
    await refreshOnboarding(player, false);
    if (b.requiresNewPin) await promptSetPinAfterRecover(player, session);
  } else {
    tellRaw(player, "fb.recover.err");
    if (b.message || b.error) tell(player, b.message || b.error);
  }
}

async function openPenDashboard(player) {
  try {
    if (!isEnrolled()) { tellRaw(player, "fb.pen.not_configured"); return; }
    const session = await getOnboardingSession(player);
    while (isPlayerValid(player)) {
      const summary = await fetchDashboardSummary(session);
      syncPlayerNameTag(player, summary);
      if (summary.playerId) {
        const prev = onboarding.get(player.id) || session;
        onboarding.set(player.id, { ...prev, ...session, playerId: summary.playerId, fbUsername: summary.fbUsername || prev.fbUsername, consented: !!summary.mandatoryConsent });
        forceAutoIfSyncCached = summary.forceAutoIfSync !== false;
        sharedPcdEnabledCached = summary.sharedPcdEnabled !== false;
        autoIfSyncState.set(player.id, summary.effectiveAutoIfSync !== false);
      }
      const form = new ActionFormData()
        .title(rawTrans("fb.pen.title"))
        .body(rawLines([
          { rawtext: [{ text: "§l" }, rawTrans("fb.pen.section_account"), { text: "§r" }] },
          rawTrans("fb.pen.identity_line", [summary.playerId ? summary.playerId.slice(0, 8) + "..." : "—", summary.fbUsername || "—"]),
          rawTrans(summary.mandatoryConsent ? "fb.pen.consent_active" : "fb.pen.consent_pending"),
          { rawtext: [{ text: "§l" }, rawTrans("fb.pen.section_cloud"), { text: "§r" }] },
          rawTrans(summary.activePcdRole === "secondary" ? "fb.pen.cloud_secondary" : "fb.pen.cloud_primary", [summary.ownPcd?.configured ? summary.ownPcd.pcdName : "—"]),
          summary.pendingMgmtRequest ? { rawtext: [{ text: "§e• " }, rawTrans("fb.pen.pending_req"), { text: "§r" }] } : ""
        ]))
        .button(rawTrans("fb.menu.profile"))
        .button(rawTrans("fb.menu.cloud"))
        .button(rawTrans("fb.menu.join_cloud"))
        .button(rawTrans("fb.menu.recover"))
        .button(rawTrans("fb.menu.consent"))
        .button(rawTrans("fb.entity.companions_btn"))
        .button(rawTrans("fb.menu.close"));
      const res = await form.show(player);
      if (res.canceled || res.selection === 6) return;
      if (res.selection === 0) await openMyPpiMenu(player, session);
      else if (res.selection === 1) {
        if (!summary.mandatoryConsent || !summary.playerId) { tellRaw(player, "fb.pen.need_consent_cloud"); continue; }
        await openMyPcdMenu(player, { ...session, playerId: summary.playerId });
      } else if (res.selection === 2) {
        if (!summary.mandatoryConsent || !summary.playerId) { tellRaw(player, "fb.pen.need_consent_join"); continue; }
        await openJoinPcdForm(player, { ...session, playerId: summary.playerId }, summary);
      } else if (res.selection === 3) {
        await openRecoverForm(player, session);
      } else if (res.selection === 4) {
        onboarding.delete(player.id);
        await refreshOnboarding(player, true);
      } else if (res.selection === 5) {
        if (!summary.mandatoryConsent || !summary.playerId) { tellRaw(player, "fb.consent.required"); continue; }
        await openMyCompanionsMenu(player, { ...session, playerId: summary.playerId });
      }
    }
  } catch (error) {
    tellRaw(player, "fb.pen.open_error");
    console.warn(`[FutureBridge Dashboard] Failed for ${logPlayerRef(player, onboarding.get(player.id))}: ${error}`);
  }
}

async function openMyCompanionsMenu(player, session) {
  // Reachable even when experimentalFeatures.entityPortalSync is OFF so quarantined pets are never trapped.
  if (!isPlayerValid(player) || !session?.playerId) return;
  while (isPlayerValid(player)) {
    const resp = await apiRequest('/v1/entities/rollback', HttpRequestMethod.Post, {
      sourceServerId: currentServerId(),
      ownerPlayerId: session.playerId,
      action: "list",
      initiatedBy: "player_pen"
    });
    if (resp.status < 200 || resp.status >= 300) {
      tellRaw(player, "fb.entity.rollback_failed");
      return;
    }
    const body = parseBody(resp, "Companion Rollback List");
    const transfers = Array.isArray(body?.transfers) ? body.transfers : [];
    const bodyLines = [
      rawTrans("fb.entity.companions_body"),
      ...(transfers.length === 0
        ? [rawTrans("fb.entity.companions_empty")]
        : transfers.map(t => {
            const note = isHorseMountType(t.entityTypeId) ? " [horse stats caveat]" : "";
            return `• ${t.entityTypeId} (${t.status}) -> ${t.targetServerId}${note}`;
          }))
    ];
    const form = new ActionFormData()
      .title(rawTrans("fb.entity.companions_title"))
      .body(rawLines(bodyLines));
    for (const t of transfers) {
      const label = `${t.entityTypeId} [${t.status}]`;
      form.button(rawTrans("fb.entity.rollback_btn", [label]));
    }
    form.button(rawTrans("fb.menu.back"));
    const sel = await form.show(player);
    if (sel.canceled || sel.selection >= transfers.length) return;
    const chosen = transfers[sel.selection];
    if (!chosen?.transferId) continue;

    if (isHorseMountType(chosen.entityTypeId)) {
      tellRaw(player, "fb.entity.horse_caveat");
    }
    const claimResp = await apiRequest('/v1/entities/rollback', HttpRequestMethod.Post, {
      sourceServerId: currentServerId(),
      ownerPlayerId: session.playerId,
      transferId: chosen.transferId,
      action: "claim",
      initiatedBy: "player_pen"
    });
    if (claimResp.status < 200 || claimResp.status >= 300) {
      tellRaw(player, "fb.entity.rollback_failed");
      continue;
    }
    const claimBody = parseBody(claimResp, "Companion Rollback Claim");
    const payload = claimBody?.transfer?.payload || claimBody?.payload;
    if (!payload?.typeId) {
      tellRaw(player, "fb.entity.rollback_failed");
      continue;
    }
    try {
      const dim = player.dimension;
      const nearbyPortal = findPortalAt(dim.id, player.location) || cachedPortals.find(p => p.active && p.dimensionId === dim.id);
      const safePos = nearbyPortal
        ? findSafeEntityExit(dim, nearbyPortal, { typeId: payload.typeId })
        : { x: player.location.x + 1, y: player.location.y, z: player.location.z + 1, safe: true };
      applyEntityCompanion(player, dim, { x: safePos.x - 1, y: safePos.y, z: safePos.z - 1 }, payload, 0);
      await apiRequest('/v1/entities/rollback', HttpRequestMethod.Post, {
        sourceServerId: currentServerId(),
        ownerPlayerId: session.playerId,
        transferId: chosen.transferId,
        action: "complete",
        initiatedBy: "player_pen"
      });
      tellRaw(player, "fb.entity.rollback_ok", [payload.typeId]);
    } catch (rbErr) {
      console.warn(`[FutureBridge Entities] Self-rollback spawn error: ${rbErr}`);
      tellRaw(player, "fb.entity.rollback_failed");
    }
  }
}


// =========================================================================
// /sten (operator-only SPI summary & endpoint setup)
// =========================================================================
async function openStenExperimentalFeaturesMenu(player, summaryData) {
  const summaryEntityPortalSync = summaryData?.features?.experimentalFeatures?.entityPortalSync;
  let entityPortalSync = typeof summaryEntityPortalSync === "boolean"
    ? summaryEntityPortalSync
    : experimentalFeaturesCached.entityPortalSync === true;
  const summaryCustomPcdEntries = summaryData?.features?.experimentalFeatures?.customPcdEntries;
  let customPcdEntries = typeof summaryCustomPcdEntries === "boolean"
    ? summaryCustomPcdEntries
    : experimentalFeaturesCached.customPcdEntries === true;
  while (isPlayerValid(player)) {
    const stateLabel = entityPortalSync ? "ON" : "OFF";
    const customLabel = customPcdEntries ? "ON" : "OFF";
    const form = new ActionFormData()
      .title(rawTrans("fb.sten.exp_title"))
      .body(rawLines([
        rawTrans("fb.sten.exp_warning"),
        rawTrans("fb.sten.exp_entity_status", [stateLabel]),
        `Custom PCD Entries (Add-On Bridge): ${customLabel}`
      ]))
      .button(rawTrans(entityPortalSync ? "fb.sten.exp_entity_disable" : "fb.sten.exp_entity_enable"))
      .button(customPcdEntries ? "Disable Custom PCD Entries" : "Enable Custom PCD Entries")
      .button(rawTrans("fb.menu.back"));
    const res = await form.show(player);
    if (res.canceled || res.selection === 2) return;
    if (res.selection === 0) {
      const nextEnabled = !entityPortalSync;
      const up = await apiRequest('/v1/sten/settings/experimental', HttpRequestMethod.Post, {
        serverId: currentServerId(),
        features: { entityPortalSync: nextEnabled }
      });
      if (up.status < 300) {
        const body = parseBody(up, "Experimental Features");
        entityPortalSync = body?.experimentalFeatures?.entityPortalSync === true;
        customPcdEntries = typeof body?.experimentalFeatures?.customPcdEntries === "boolean"
          ? body.experimentalFeatures.customPcdEntries
          : customPcdEntries;
        experimentalFeaturesCached = { entityPortalSync, customPcdEntries };
        tellRaw(player, entityPortalSync ? "fb.sten.exp_entity_on" : "fb.sten.exp_entity_off");
      } else {
        tellRaw(player, "fb.sten.exp_update_failed");
      }
    } else if (res.selection === 1) {
      const nextEnabled = !customPcdEntries;
      const up = await apiRequest('/v1/sten/settings/experimental', HttpRequestMethod.Post, {
        serverId: currentServerId(),
        features: { customPcdEntries: nextEnabled }
      });
      if (up.status < 300) {
        const body = parseBody(up, "Experimental Features");
        entityPortalSync = typeof body?.experimentalFeatures?.entityPortalSync === "boolean"
          ? body.experimentalFeatures.entityPortalSync
          : entityPortalSync;
        customPcdEntries = body?.experimentalFeatures?.customPcdEntries === true;
        experimentalFeaturesCached = { entityPortalSync, customPcdEntries };
        tell(player, customPcdEntries ? "Custom PCD Entries ENABLED (experimental)." : "Custom PCD Entries DISABLED.");
      } else {
        tellRaw(player, "fb.sten.exp_update_failed");
      }
    }
  }
}
async function openStenDashboard(player) {
  try {
    if (!bridgeConfig?.apiUrl || !bridgeConfig?.serverId || !bridgeConfig?.serverToken) {
      tellRaw(player, "fb.spi.not_configured");
      return;
    }
    while (isPlayerValid(player)) {
      const resp = await apiRequest(`/v1/stendashboard/summary?serverId=${encodeURIComponent(currentServerId())}`, HttpRequestMethod.Get);
      if (resp.status < 200 || resp.status >= 300) {
        tell(player, `Could not load SPI summary (HTTP ${resp.status}).`);
        return;
      }
      const data = parseBody(resp, "STEN Summary");
      const self = data.selfServer || {};
      const lines = [
        `API: ${data.apiName} v${data.apiVersion} (${bridgeConfig.apiUrl})`,
        `Server ID: ${bridgeConfig.serverId} (${self.status || "unknown"})${self.isHomeServer ? " [HOME]" : ""}`,
        `Home Server: ${data.homeServer ? data.homeServer.serverId : "None"} | Death-to-Home: ${data.features?.homeRespawnEnabled !== false ? "ON" : "OFF"}`,
        `Home-Only Join: ${data.features?.homeJoinOnly !== false ? "ON" : "OFF"} | Last Session Join: ${data.features?.lastSessionJoin === true ? "ON" : "OFF"}`,
        `Force Newcomers Home: ${data.features?.forceNewcomersHome !== false ? "ON" : "OFF"} | Difficulty: ${String(data.features?.difficulty || "normal").toUpperCase()}`,
        `Transfer: ${self.transferHost ? `${self.transferHost}:${self.transferPort}` : "Not set"}`,
        `Active Players: ${data.activePlayerCount} | Active Portals: ${data.activePortalCount}`,
        `--- Enrolled Servers ---`,
        ...(data.servers || []).map(s => `• ${s.serverId}${s.isHomeServer ? " [HOME]" : ""}: ${s.status}${s.serverProvider ? ` [${s.serverProvider}]` : ""}${s.mcVersion ? ` v${s.mcVersion}` : ""}${s.transferHost ? ` (${s.transferHost}:${s.transferPort})` : ""}`)
      ];
      const form = new ActionFormData()
        .title("FutureBridge /sten")
        .body(lines.join("\n"))
        .button("SPI Summary / Refresh")
        .button("Set Transfer Host / Port")
        .button(self.isHomeServer ? "Unset Home Server" : "Set as Home Server")
        .button(data.features?.homeRespawnEnabled !== false ? "Disable Death-to-Home" : "Enable Death-to-Home")
        .button(data.features?.homeJoinOnly !== false ? "Disable Home-Only Join" : "Enable Home-Only Join")
        .button(data.features?.lastSessionJoin === true ? "Disable Last Session Join" : "Enable Last Session Join")
        .button(data.features?.forceNewcomersHome !== false ? "Disable Force Newcomers Home" : "Enable Force Newcomers Home")
        .button("Set Synced Difficulty")
        .button("World Sync (Rules/Weather/Time)")
        .button(rawTrans("fb.sten.exp_btn"))
        .button("Verify & Send Heartbeat")
        .button("Request PCD Management")
        .button("My API")
        .button("Close");
      const res = await form.show(player);
      if (res.canceled || res.selection === 13) return;
      if (res.selection === 0) continue;
      if (res.selection === 1) {
        const f = await new ModalFormData()
          .title("Set Server Transfer Endpoint")
          .textField("Public hostname or IP", "192.168.1.10", { defaultValue: self.transferHost || "" })
          .textField("Port (1-65535)", "19132", { defaultValue: self.transferPort ? String(self.transferPort) : "19132" })
          .show(player);
        if (f.canceled || !Array.isArray(f.formValues)) continue;
        const port = Number(String(f.formValues[1] || "").trim());
        const up = await apiRequest('/v1/sten/servers/endpoint', HttpRequestMethod.Post, {
          serverId: currentServerId(),
          transferHost: String(f.formValues[0] || "").trim(),
          transferPort: port
        });
        const ub = parseBody(up, "STEN Endpoint");
        tell(player, up.status < 300 ? `Transfer endpoint set to ${ub.transferHost}:${ub.transferPort}.` : (ub.error || "Failed to update endpoint."));
      } else if (res.selection === 2) {
        const nextHome = !self.isHomeServer;
        const hr = await apiRequest('/v1/sten/servers/home', HttpRequestMethod.Post, { serverId: currentServerId(), isHomeServer: nextHome });
        const hb = parseBody(hr, "Set Home");
        if (hr.status < 300) {
          homeServerCached = hb.homeServer || null;
          tell(player, nextHome ? "§aThis server is now the single Home Server." : "Home Server unset.");
        } else tell(player, hb.error || "Failed to update Home Server.");
      } else if (res.selection === 3) {
        const nextEn = !(data.features?.homeRespawnEnabled !== false);
        const rr = await apiRequest('/v1/sten/settings/home-respawn', HttpRequestMethod.Post, { serverId: currentServerId(), enabled: nextEn });
        if (rr.status < 300) {
          homeRespawnEnabledCached = nextEn;
          tell(player, `Death-to-Home respawn ${nextEn ? "enabled" : "disabled"}.`);
        } else tell(player, "Failed to toggle Death-to-Home respawn.");
      } else if (res.selection === 4) {
        const nextEn = !(data.features?.homeJoinOnly !== false);
        const rr = await apiRequest('/v1/sten/settings/home-join-only', HttpRequestMethod.Post, { serverId: currentServerId(), enabled: nextEn });
        if (rr.status < 300) {
          homeJoinOnlyCached = nextEn;
          if (nextEn) lastSessionJoinCached = false;
          tell(player, `Home-Only Direct Join Lock ${nextEn ? "enabled (Last Session Join disabled)" : "disabled"}.`);
        } else tell(player, "Failed to toggle Home-Only Join Lock.");
      } else if (res.selection === 5) {
        const nextEn = !(data.features?.lastSessionJoin === true);
        const rr = await apiRequest('/v1/sten/settings/last-session-join', HttpRequestMethod.Post, { serverId: currentServerId(), enabled: nextEn });
        if (rr.status < 300) {
          lastSessionJoinCached = nextEn;
          if (nextEn) homeJoinOnlyCached = false;
          tell(player, `Last Session Join ${nextEn ? "enabled (Home-Only Join disabled)" : "disabled"}.`);
        } else tell(player, "Failed to toggle Last Session Join.");
      } else if (res.selection === 6) {
        const nextEn = !(data.features?.forceNewcomersHome !== false);
        const rr = await apiRequest('/v1/sten/settings/force-newcomers-home', HttpRequestMethod.Post, { serverId: currentServerId(), enabled: nextEn });
        if (rr.status < 300) {
          forceNewcomersHomeCached = nextEn;
          tell(player, `Force Newcomers to Home ${nextEn ? "enabled" : "disabled"}.`);
        } else tell(player, "Failed to toggle Force Newcomers to Home.");
      } else if (res.selection === 7) {
        const diffs = ["peaceful", "easy", "normal", "hard"];
        const df = await new ActionFormData().title("Synced Game Difficulty").body("Choose difficulty for all connected servers:")
          .button("Peaceful").button("Easy").button("Normal").button("Hard").button("Back").show(player);
        if (!df.canceled && df.selection < 4) {
          const d = diffs[df.selection];
          const dr = await apiRequest('/v1/sten/settings/difficulty', HttpRequestMethod.Post, { serverId: currentServerId(), difficulty: d });
          if (dr.status < 300) {
            syncedDifficultyCached = d;
            lastAppliedDifficulty = d;
            try { world.getDimension("overworld").runCommand(`difficulty ${d}`); } catch {}
            tell(player, `§aSynced game difficulty set to ${d.toUpperCase()}.`);
          } else tell(player, "Failed to set difficulty.");
        }
      } else if (res.selection === 8) {
        const ws = data.features?.worldSync || { gamerulesEnabled: false, weatherEnabled: false, timeEnabled: false, weather: "clear", timeOfDay: 1000, gamerules: {} };
        const wsMenu = await new ActionFormData()
          .title("World Sync Settings")
          .body(`Gamerules: ${ws.gamerulesEnabled ? "ON" : "OFF"} | Weather: ${ws.weatherEnabled ? "ON" : "OFF"} (${ws.weather || "clear"}) | Time: ${ws.timeEnabled ? "ON" : "OFF"} (${ws.timeOfDay ?? 1000})`)
          .button("Gamerules Sync")
          .button("Weather Sync")
          .button("Time Sync")
          .button("Back")
          .show(player);
        if (!wsMenu.canceled && wsMenu.selection < 3) {
          if (wsMenu.selection === 0) {
            const gf = await new ModalFormData()
              .title("Gamerules Sync")
              .toggle("Enable Gamerules Sync", { defaultValue: !!ws.gamerulesEnabled })
              .toggle("keepInventory", { defaultValue: ws.gamerules?.keepinventory === true })
              .toggle("pvp", { defaultValue: ws.gamerules?.pvp !== false })
              .toggle("doDaylightCycle", { defaultValue: ws.gamerules?.dodaylightcycle !== false })
              .toggle("mobGriefing", { defaultValue: ws.gamerules?.mobgriefing !== false })
              .show(player);
            if (!gf.canceled && Array.isArray(gf.formValues)) {
              const wr = await apiRequest('/v1/sten/settings/world-sync', HttpRequestMethod.Post, {
                serverId: currentServerId(),
                gamerulesEnabled: !!gf.formValues[0],
                gamerules: { keepinventory: !!gf.formValues[1], pvp: !!gf.formValues[2], dodaylightcycle: !!gf.formValues[3], mobgriefing: !!gf.formValues[4] }
              });
              if (wr.status < 300) { lastAppliedWorldSyncHash = ""; tell(player, "§aGamerules Sync updated."); }
              else tell(player, "Failed to update Gamerules Sync.");
            }
          } else if (wsMenu.selection === 1) {
            const wList = ["clear", "rain", "thunder"];
            const wf = await new ModalFormData()
              .title("Weather Sync")
              .toggle("Enable Weather Sync", { defaultValue: !!ws.weatherEnabled })
              .dropdown("Weather", wList, { defaultValueIndex: Math.max(0, wList.indexOf(ws.weather || "clear")) })
              .show(player);
            if (!wf.canceled && Array.isArray(wf.formValues)) {
              const wr = await apiRequest('/v1/sten/settings/world-sync', HttpRequestMethod.Post, {
                serverId: currentServerId(),
                weatherEnabled: !!wf.formValues[0],
                weather: wList[Number(wf.formValues[1] || 0)] || "clear"
              });
              if (wr.status < 300) { lastAppliedWorldSyncHash = ""; tell(player, "§aWeather Sync updated."); }
              else tell(player, "Failed to update Weather Sync.");
            }
          } else if (wsMenu.selection === 2) {
            const tf = await new ModalFormData()
              .title("Time Sync")
              .toggle("Enable Time Sync", { defaultValue: !!ws.timeEnabled })
              .textField("Time of Day (0-24000)", "1000", { defaultValue: String(ws.timeOfDay ?? 1000) })
              .show(player);
            if (!tf.canceled && Array.isArray(tf.formValues)) {
              const wr = await apiRequest('/v1/sten/settings/world-sync', HttpRequestMethod.Post, {
                serverId: currentServerId(),
                timeEnabled: !!tf.formValues[0],
                timeOfDay: Number(tf.formValues[1] || 1000)
              });
              if (wr.status < 300) { lastAppliedWorldSyncHash = ""; tell(player, "§aTime Sync updated."); }
              else tell(player, "Failed to update Time Sync.");
            }
          }
        }
      } else if (res.selection === 9) {
        await openStenExperimentalFeaturesMenu(player, data);
      } else if (res.selection === 10) {
        const ok = await verifyEnrollment();
        tell(player, ok ? "SPI enrollment verified and heartbeat sent." : "SPI verification failed; check API logs.");
      } else if (res.selection === 11) {
        tell(player, "Open My API -> Manage PCD -> Request Management to ask a Cloud owner for access.");
        await openMyApiMenu(player, {
          apiRequest, tell, isPlayerValid, kickPlayerById,
          onForceAutoIfSyncChanged: (val) => { forceAutoIfSyncCached = val !== false; },
          onSharedPcdChanged: (val) => { sharedPcdEnabledCached = val !== false; },
          onResetServerConfig: () => {
            bridgeConfig = undefined; enrollmentVerified = false; enrollmentCheckAttempted = false; enrollmentAuthRejected = false; onboarding.clear();
            experimentalFeaturesCached = { entityPortalSync: false, customPcdEntries: false };
            entityTransferPolicyCached = { ...entityTransferPolicyCached, enabled: false };
            for (const key of Object.values(CONFIG_KEYS)) { try { world.setDynamicProperty(key, undefined); } catch {} }
            clearAllKnownPortals();
          }
        });
      } else if (res.selection === 12) {
        await openMyApiMenu(player, {
          apiRequest, tell, isPlayerValid, kickPlayerById,
          onForceAutoIfSyncChanged: (val) => { forceAutoIfSyncCached = val !== false; },
          onSharedPcdChanged: (val) => { sharedPcdEnabledCached = val !== false; },
          onResetServerConfig: () => {
            bridgeConfig = undefined; enrollmentVerified = false; enrollmentCheckAttempted = false; enrollmentAuthRejected = false; onboarding.clear();
            for (const key of Object.values(CONFIG_KEYS)) { try { world.setDynamicProperty(key, undefined); } catch {} }
            clearAllKnownPortals();
          }
        });
      }
    }
  } catch (error) {
    tell(player, "Could not open /sten. Check API availability.");
    console.warn(`[FutureBridge STEN] Dashboard failed: ${error}`);
  }
}

// =========================================================================
// FutureBridge Portals (4x5 to 23x23 quartz frame; flat plane; operator-only ignite)
// =========================================================================
const PORTAL_MIN_WIDTH = 4;
const PORTAL_MAX_WIDTH = 23;
const PORTAL_MIN_HEIGHT = 5;
const PORTAL_MAX_HEIGHT = 23;
const PORTAL_DEFAULT_WIDTH = 4;
const PORTAL_DEFAULT_HEIGHT = 5;
const QUARTZ_BLOCK_IDS = new Set([
  "minecraft:quartz_block",
  "minecraft:smooth_quartz",
  "minecraft:chiseled_quartz_block",
  "minecraft:quartz_bricks",
  "minecraft:quartz_pillar"
]);
function isQuartzTypeId(typeId) { return typeof typeId === "string" && QUARTZ_BLOCK_IDS.has(typeId); }
function isQuartz(block) { return isQuartzTypeId(block?.typeId); }
function isPortalBlock(block) { return typeof block?.typeId === "string" && block.typeId.startsWith("futurebridge:portal_"); }
function isPortalInteriorEmpty(block) { return Boolean(block && (block.isAir || isPortalBlock(block))); }
function normalizePortalWidth(raw) {
  if (raw == null || raw === "") return PORTAL_DEFAULT_WIDTH;
  const n = Number(raw);
  if (!Number.isInteger(n)) return PORTAL_DEFAULT_WIDTH;
  return Math.min(PORTAL_MAX_WIDTH, Math.max(PORTAL_MIN_WIDTH, n));
}
function normalizePortalHeight(raw) {
  if (raw == null || raw === "") return PORTAL_DEFAULT_HEIGHT;
  const n = Number(raw);
  if (!Number.isInteger(n)) return PORTAL_DEFAULT_HEIGHT;
  return Math.min(PORTAL_MAX_HEIGHT, Math.max(PORTAL_MIN_HEIGHT, n));
}
function isBlockOnOrInPortal(p, loc) {
  const width = normalizePortalWidth(p.width);
  const height = normalizePortalHeight(p.height);
  const bx = Math.floor(loc.x);
  const by = Math.floor(loc.y);
  const bz = Math.floor(loc.z);
  if (by < p.originY || by > p.originY + height - 1) return false;
  if (p.axis === "z") {
    return bx === p.originX && bz >= p.originZ && bz <= p.originZ + width - 1;
  }
  return bz === p.originZ && bx >= p.originX && bx <= p.originX + width - 1;
}

function detectQuartzPortal(dim, hitLoc) {
  // Fast boundary-walk detection for rectangular quartz frames from 4x5 up to 23x23 (2x3 to 21x21 hollow interior).
  const baseX = Math.floor(hitLoc.x);
  const baseY = Math.floor(hitLoc.y);
  const baseZ = Math.floor(hitLoc.z);
  const inPlaneOffsets = [
    [0, 1], [0, -1], [1, 0], [-1, 0],
    [1, 1], [1, -1], [-1, 1], [-1, -1],
    [0, 0]
  ];
  const maxInteriorWidth = PORTAL_MAX_WIDTH - 2;
  const maxInteriorHeight = PORTAL_MAX_HEIGHT - 2;
  const tested = new Set();

  for (const axis of ["x", "z"]) {
    const baseU = axis === "x" ? baseX : baseZ;
    const perp = axis === "x" ? baseZ : baseX;
    const getAt = (u, y) => {
      try {
        return dim.getBlock(axis === "x" ? { x: u, y, z: perp } : { x: perp, y, z: u });
      } catch {
        return null;
      }
    };

    for (const [du, dy] of inPlaneOffsets) {
      const seedU = baseU + du;
      const seedY = baseY + dy;
      if (!isPortalInteriorEmpty(getAt(seedU, seedY))) continue;

      // 1. Scan down to the bottom quartz border.
      let originY = null;
      for (let step = 1; step <= maxInteriorHeight; step++) {
        const blk = getAt(seedU, seedY - step);
        if (isPortalInteriorEmpty(blk)) continue;
        if (isQuartz(blk)) originY = seedY - step;
        break;
      }
      if (originY === null) continue;
      const interiorBottomY = originY + 1;

      // 2. Scan left (-u) along the interior bottom row to find minU (originU).
      let originU = null;
      for (let step = 1; step <= maxInteriorWidth; step++) {
        const blk = getAt(seedU - step, interiorBottomY);
        if (isPortalInteriorEmpty(blk)) continue;
        if (isQuartz(blk)) originU = seedU - step;
        break;
      }
      if (originU === null) continue;

      // 3. Scan right (+u) along the interior bottom row to find maxU.
      let maxU = null;
      for (let step = 1; step <= maxInteriorWidth; step++) {
        const blk = getAt(seedU + step, interiorBottomY);
        if (isPortalInteriorEmpty(blk)) continue;
        if (isQuartz(blk)) maxU = seedU + step;
        break;
      }
      if (maxU === null) continue;

      const width = maxU - originU + 1;
      if (width < PORTAL_MIN_WIDTH || width > PORTAL_MAX_WIDTH) continue;

      // 4. Scan up (+y) from interiorBottomY to find top quartz border.
      let maxY = null;
      for (let step = 1; step <= maxInteriorHeight; step++) {
        const blk = getAt(seedU, interiorBottomY + step);
        if (isPortalInteriorEmpty(blk)) continue;
        if (isQuartz(blk)) maxY = interiorBottomY + step;
        break;
      }
      if (maxY === null) continue;

      const height = maxY - originY + 1;
      if (height < PORTAL_MIN_HEIGHT || height > PORTAL_MAX_HEIGHT) continue;

      const ox = axis === "x" ? originU : baseX;
      const oz = axis === "z" ? originU : baseZ;
      const key = `${axis}:${ox},${originY},${oz}:${width}x${height}`;
      if (tested.has(key)) continue;
      tested.add(key);

      // 5. Validate full outer quartz perimeter and hollow interior once.
      let ok = true;
      for (let u = 0; u < width && ok; u++) {
        for (let v = 0; v < height && ok; v++) {
          const blk = getAt(originU + u, originY + v);
          const isBorder = u === 0 || u === width - 1 || v === 0 || v === height - 1;
          if (isBorder) {
            if (!isQuartz(blk)) ok = false;
          } else {
            if (!isPortalInteriorEmpty(blk)) ok = false;
          }
        }
      }
      if (!ok) continue;
      return { originX: ox, originY, originZ: oz, axis, width, height };
    }
  }
  return null;
}

function fillPortalInterior(dim, originX, originY, originZ, axis, blockTypeId, width = PORTAL_DEFAULT_WIDTH, height = PORTAL_DEFAULT_HEIGHT) {
  const w = normalizePortalWidth(width);
  const h = normalizePortalHeight(height);
  let perm = null;
  if (blockTypeId.startsWith("futurebridge:portal_")) {
    try { perm = BlockPermutation.resolve(blockTypeId, { "futurebridge:axis": axis }); } catch {}
  }
  for (let u = 1; u <= w - 2; u++) {
    for (let v = 1; v <= h - 2; v++) {
      const x = originX + (axis === "x" ? u : 0);
      const y = originY + v;
      const z = originZ + (axis === "z" ? u : 0);
      try {
        const blk = dim.getBlock({ x, y, z });
        if (!blk) continue;
        if (blockTypeId === "minecraft:air" && !isPortalBlock(blk)) continue;
        if (perm) blk.setPermutation(perm);
        else blk.setType(blockTypeId);
      } catch {}
    }
  }
}

function portalCoordKey(p) {
  return `${p.dimensionId}:${p.originX},${p.originY},${p.originZ}:${p.axis || "x"}`;
}
function isBridgeUnconfiguredOrRevoked() {
  return !bridgeConfig?.apiUrl || !bridgeConfig?.serverId || !bridgeConfig?.serverToken || enrollmentAuthRejected;
}
function loadKnownPortals() {
  try {
    const raw = world.getDynamicProperty(KNOWN_PORTALS_KEY);
    if (typeof raw !== "string" || !raw) return;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    for (const p of parsed) {
      if (p && typeof p.dimensionId === "string" && Number.isInteger(p.originX) && Number.isInteger(p.originY) && Number.isInteger(p.originZ) && (p.axis === "x" || p.axis === "z")) {
        knownPortals.set(portalCoordKey(p), {
          dimensionId: p.dimensionId,
          originX: p.originX,
          originY: p.originY,
          originZ: p.originZ,
          axis: p.axis,
          width: normalizePortalWidth(p.width),
          height: normalizePortalHeight(p.height)
        });
      }
    }
  } catch {}
}
function saveKnownPortals() {
  try {
    const list = Array.from(knownPortals.values()).slice(0, 200);
    world.setDynamicProperty(KNOWN_PORTALS_KEY, list.length ? JSON.stringify(list) : undefined);
  } catch {}
}
function rememberKnownPortal(p) {
  if (!p || typeof p.dimensionId !== "string" || !Number.isInteger(p.originX) || !Number.isInteger(p.originY) || !Number.isInteger(p.originZ)) return;
  const entry = {
    dimensionId: p.dimensionId,
    originX: p.originX,
    originY: p.originY,
    originZ: p.originZ,
    axis: p.axis === "z" ? "z" : "x",
    width: normalizePortalWidth(p.width),
    height: normalizePortalHeight(p.height)
  };
  const key = portalCoordKey(entry);
  const prev = knownPortals.get(key);
  if (!prev || prev.width !== entry.width || prev.height !== entry.height) {
    knownPortals.set(key, entry);
    saveKnownPortals();
  }
}
function clearConnectedPortalBlocks(dim, startLoc) {
  if (!dim || !startLoc) return;
  const sx = Math.floor(startLoc.x), sy = Math.floor(startLoc.y), sz = Math.floor(startLoc.z);
  const visited = new Set();
  const queue = [{ x: sx, y: sy, z: sz }];
  let head = 0;
  let cleared = 0;
  while (head < queue.length && cleared < 500) {
    const cur = queue[head++];
    const k = `${cur.x},${cur.y},${cur.z}`;
    if (visited.has(k)) continue;
    visited.add(k);
    if (Math.abs(cur.x - sx) > 23 || Math.abs(cur.y - sy) > 23 || Math.abs(cur.z - sz) > 23) continue;
    let blk;
    try { blk = dim.getBlock(cur); } catch { continue; }
    if (!blk || !isPortalBlock(blk)) continue;
    try { blk.setType("minecraft:air"); cleared++; } catch {}
    queue.push(
      { x: cur.x + 1, y: cur.y, z: cur.z }, { x: cur.x - 1, y: cur.y, z: cur.z },
      { x: cur.x, y: cur.y + 1, z: cur.z }, { x: cur.x, y: cur.y - 1, z: cur.z },
      { x: cur.x, y: cur.y, z: cur.z + 1 }, { x: cur.x, y: cur.y, z: cur.z - 1 }
    );
  }
}
function applyPortalBlockState(p, desired) {
  let dim;
  try { dim = world.getDimension(p.dimensionId); } catch { return true; }
  const axis = p.axis === "z" ? "z" : "x";
  const width = normalizePortalWidth(p.width);
  const height = normalizePortalHeight(p.height);
  let needsRefresh = false;
  let canMutate = false;
  for (let u = 1; u <= width - 2; u++) {
    for (let v = 1; v <= height - 2; v++) {
      const loc = {
        x: p.originX + (axis === "x" ? u : 0),
        y: p.originY + v,
        z: p.originZ + (axis === "z" ? u : 0)
      };
      let blk;
      try { blk = dim.getBlock(loc); } catch { return false; }
      if (!blk) return false; // Chunk unloaded; retry reconciliation once loaded.
      const currentAxis = (() => {
        try { return blk.permutation?.getState?.("futurebridge:axis"); } catch { return undefined; }
      })();
      if (desired === "minecraft:air") {
        if (isPortalBlock(blk)) { needsRefresh = true; canMutate = true; }
      } else {
        if (blk.isAir || isPortalBlock(blk)) {
          canMutate = true;
          if (blk.typeId !== desired || currentAxis !== axis) needsRefresh = true;
        }
      }
    }
  }
  if (needsRefresh && canMutate) {
    fillPortalInterior(dim, p.originX, p.originY, p.originZ, axis, desired, width, height);
  }
  return true;
}
function flushPendingPortalClears() {
  let changedKnown = false;
  for (const [key, p] of Array.from(pendingPortalClears.entries())) {
    if (applyPortalBlockState(p, "minecraft:air")) {
      pendingPortalClears.delete(key);
      if (knownPortals.delete(key)) changedKnown = true;
    }
  }
  if (changedKnown) saveKnownPortals();
  return pendingPortalClears.size === 0;
}
function clearAllKnownPortals({ clearCache = true } = {}) {
  for (const p of cachedPortals) {
    const entry = {
      dimensionId: p.dimensionId,
      originX: p.originX,
      originY: p.originY,
      originZ: p.originZ,
      axis: p.axis === "z" ? "z" : "x",
      width: normalizePortalWidth(p.width),
      height: normalizePortalHeight(p.height)
    };
    pendingPortalClears.set(portalCoordKey(entry), entry);
  }
  for (const [key, p] of knownPortals.entries()) {
    pendingPortalClears.set(key, p);
  }
  if (clearCache) cachedPortals = [];
  const allCleared = flushPendingPortalClears();
  unreconciledPortalSync = !allCleared;
}
function reconcilePortalsForLoadedChunks() {
  if (isBridgeUnconfiguredOrRevoked()) {
    clearAllKnownPortals({ clearCache: true });
    return;
  }
  const allCleared = flushPendingPortalClears();
  if (!isEnrolled()) {
    unreconciledPortalSync = !allCleared;
    return;
  }
  let hadUnloaded = false;
  for (const p of cachedPortals) {
    const desired = portalsEnabledCached && p.active && PORTAL_COLORS.has(p.colorKey)
      ? `futurebridge:portal_${p.colorKey}`
      : "minecraft:air";
    if (!applyPortalBlockState(p, desired)) hadUnloaded = true;
  }
  unreconciledPortalSync = hadUnloaded || !allCleared;
}

async function openPortalTargetForm(player, dim, portal) {
  if (!isOperator(player)) {
    tellRaw(player, "fb.portal.op_only");
    return;
  }
  const res = await apiRequest(`/v1/portals/targets?serverId=${encodeURIComponent(currentServerId())}`, HttpRequestMethod.Get);
  if (res.status < 200 || res.status >= 300) {
    tellRaw(player, "fb.portal.load_targets_fail");
    return;
  }
  const { targets = [] } = parseBody(res, "Portal Targets");
  if (!targets.length) {
    tellRaw(player, "fb.portal.no_targets");
    return;
  }
  const form = new ActionFormData()
    .title(rawTrans("fb.portal.link_title"))
    .body("Select the destination server for this portal. Once the partner server also builds a quartz portal (4x5 to 23x23) targeting this server, the link activates automatically.");
  for (const srv of targets) {
    form.button(`${srv.serverName || srv.serverId} (${srv.status || "unknown"})`);
  }
  form.button("Cancel");
  const pick = await form.show(player);
  if (pick.canceled || pick.selection === targets.length) return;
  const chosen = targets[pick.selection];
  if (!chosen?.serverId) return;

  const width = normalizePortalWidth(portal.width);
  const height = normalizePortalHeight(portal.height);
  const actRes = await apiRequest('/v1/portals/activate', HttpRequestMethod.Post, {
    serverId: currentServerId(),
    targetServerId: chosen.serverId,
    dimensionId: dim.id,
    originX: portal.originX,
    originY: portal.originY,
    originZ: portal.originZ,
    axis: portal.axis,
    width,
    height
  });
  console.warn(`[FutureBridge Portal] API /v1/portals/activate HTTP ${actRes.status}: ${actRes.body}`);
  const body = parseBody(actRes, "Portal Activate");
  if (actRes.status < 200 || actRes.status >= 300) {
    tell(player, body.message || body.error || "Could not activate FutureBridge Portal.");
    return;
  }
  const label = chosen.serverName || chosen.serverId;
  const effectiveWidth = normalizePortalWidth(body.width ?? width);
  const effectiveHeight = normalizePortalHeight(body.height ?? height);
  rememberKnownPortal({ dimensionId: dim.id, originX: portal.originX, originY: portal.originY, originZ: portal.originZ, axis: portal.axis, width: effectiveWidth, height: effectiveHeight });
  if (body.active && PORTAL_COLORS.has(body.colorKey)) {
    fillPortalInterior(dim, portal.originX, portal.originY, portal.originZ, portal.axis, `futurebridge:portal_${body.colorKey}`, effectiveWidth, effectiveHeight);
    tellRaw(player, "fb.portal.linked", [label, String(body.colorKey || "")]);
  } else {
    fillPortalInterior(dim, portal.originX, portal.originY, portal.originZ, portal.axis, "minecraft:air", effectiveWidth, effectiveHeight);
    tellRaw(player, "fb.portal.waiting_pair", [label, label, String(bridgeConfig?.serverName || currentServerId())]);
  }
  void syncPortalStates();
}

async function syncPortalStates(targetVersion = null) {
  if (isBridgeUnconfiguredOrRevoked()) {
    clearAllKnownPortals({ clearCache: true });
    return;
  }
  if (!isEnrolled()) {
    flushPendingPortalClears();
    return;
  }
  try {
    const res = await apiRequest(`/v1/portals?serverId=${encodeURIComponent(currentServerId())}`, HttpRequestMethod.Get);
    if (res.status === 401 || res.status === 403 || res.status === 404) {
      enrollmentVerified = false;
      enrollmentAuthRejected = true;
      clearAllKnownPortals({ clearCache: true });
      return;
    }
    if (res.status < 200 || res.status >= 300) {
      unreconciledPortalSync = true;
      flushPendingPortalClears();
      return;
    }
    const { portals = [] } = parseBody(res, "Portal Sync");
    const nextKeys = new Set(portals.map(portalCoordKey));
    for (const prev of cachedPortals) {
      const key = portalCoordKey(prev);
      if (!nextKeys.has(key)) {
        pendingPortalClears.set(key, {
          dimensionId: prev.dimensionId,
          originX: prev.originX,
          originY: prev.originY,
          originZ: prev.originZ,
          axis: prev.axis === "z" ? "z" : "x",
          width: normalizePortalWidth(prev.width),
          height: normalizePortalHeight(prev.height)
        });
      }
    }
    for (const [key, prev] of knownPortals.entries()) {
      if (!nextKeys.has(key)) pendingPortalClears.set(key, prev);
    }
    cachedPortals = portals.map(p => ({
      ...p,
      width: normalizePortalWidth(p.width),
      height: normalizePortalHeight(p.height)
    }));
    let hadUnloaded = false;
    for (const p of cachedPortals) {
      const entry = {
        dimensionId: p.dimensionId,
        originX: p.originX,
        originY: p.originY,
        originZ: p.originZ,
        axis: p.axis === "z" ? "z" : "x",
        width: p.width,
        height: p.height
      };
      const key = portalCoordKey(entry);
      pendingPortalClears.delete(key);
      knownPortals.set(key, entry);
      const desired = portalsEnabledCached && p.active && PORTAL_COLORS.has(p.colorKey)
        ? `futurebridge:portal_${p.colorKey}`
        : "minecraft:air";
      if (!applyPortalBlockState(p, desired)) hadUnloaded = true;
    }
    const allCleared = flushPendingPortalClears();
    saveKnownPortals();
    if (typeof targetVersion === "number") lastKnownPortalVersion = targetVersion;
    unreconciledPortalSync = hadUnloaded || !allCleared;
  } catch {
    unreconciledPortalSync = true;
  }
}

// =========================================================================
// Master Ender Chest — Option 3: Locked Invisible Proxy Entity (Real 27-slot Drag & Drop!)
// =========================================================================
function readProxyItems(entity) {
  const out = [];
  try {
    const inv = entity.getComponent("minecraft:inventory")?.container;
    if (!inv) return out;
    for (let slot = 0; slot < Math.min(inv.size, 27); slot++) {
      const item = inv.getItem(slot);
      if (!item) continue;
      const rec = itemRecord(item, slot, 0);
      if (rec) out.push(rec);
    }
  } catch (err) {
    console.warn(`[FutureBridge MEC] readProxyItems error: ${err}`);
  }
  return out;
}

function populateProxyItems(entity, items) {
  try {
    const inv = entity.getComponent("minecraft:inventory")?.container;
    if (!inv) return false;
    for (let s = 0; s < inv.size; s++) { try { inv.setItem(s, undefined); } catch {} }
    const overflow = [];
    for (const rec of (Array.isArray(items) ? items : [])) {
      try {
        const stack = prepareItem(rec, `MasterEnderChest#${rec?.slot ?? "?"}`, 0);
        if (Number.isInteger(rec?.slot) && rec.slot >= 0 && rec.slot < inv.size && !inv.getItem(rec.slot)) {
          inv.setItem(rec.slot, stack);
        } else {
          overflow.push(stack);
        }
      } catch (e) {
        console.warn(`[FutureBridge MEC] Could not populate item ${rec?.typeId}: ${e}`);
      }
    }
    for (const stack of overflow) {
      try { inv.addItem(stack); } catch {}
    }
    return true;
  } catch (err) {
    console.warn(`[FutureBridge MEC] populateProxyItems error: ${err}`);
    return false;
  }
}

function mecBlockKey(dim, loc) {
  return `${dim?.id || "minecraft:overworld"}:${Math.floor(loc.x)},${Math.floor(loc.y)},${Math.floor(loc.z)}`;
}

function setMecBlockOpenState(dim, loc, isOpen) {
  try {
    const blk = dim.getBlock({ x: Math.floor(loc.x), y: Math.floor(loc.y), z: Math.floor(loc.z) });
    if (!blk || blk.typeId !== "futurebridge:master_ender_chest") return null;
    blk.setPermutation(blk.permutation.withState("futurebridge:open", !!isOpen));
    return blk;
  } catch (err) {
    console.warn(`[FutureBridge MEC] setMecBlockOpenState error: ${err}`);
    return null;
  }
}

function playChestFx(dim, loc, open) {
  const soundId = open ? "block.ender_chest.open" : "block.ender_chest.close";
  let played = false;
  try {
    if (typeof dim.playSound === "function") {
      dim.playSound(soundId, { x: loc.x, y: loc.y + 0.5, z: loc.z }, { volume: 0.9, pitch: 1.0 });
      played = true;
    }
  } catch {}
  if (!played) {
    try {
      dim.runCommand(`playsound ${soundId} @a[x=${Math.floor(loc.x)},y=${Math.floor(loc.y)},z=${Math.floor(loc.z)},r=12] ${loc.x.toFixed(1)} ${loc.y.toFixed(1)} ${loc.z.toFixed(1)} 0.9 1.0`);
    } catch {}
  }
  try {
    dim.spawnParticle(open ? "minecraft:portal_reverse_particle" : "minecraft:endrod", { x: loc.x, y: loc.y + 0.85, z: loc.z });
  } catch {}
}

function acquireMecVisual(dim, blockOrigin) {
  const bx = Math.floor(blockOrigin.x);
  const by = Math.floor(blockOrigin.y);
  const bz = Math.floor(blockOrigin.z);
  const key = mecBlockKey(dim, { x: bx, y: by, z: bz });
  const existing = activeMecVisuals.get(key);
  if (existing) {
    if (existing.closeTimerId != null) {
      try { system.clearRun(existing.closeTimerId); } catch {}
      existing.closeTimerId = null;
    }
    if (existing.visual && existing.visual.isValid !== false) {
      const wasClosing = existing.count === 0;
      existing.count += 1;
      try { existing.visual.setProperty("futurebridge:is_open", true); } catch {}
      setMecBlockOpenState(dim, { x: bx, y: by, z: bz }, true);
      if (wasClosing) playChestFx(dim, { x: bx + 0.5, y: by, z: bz + 0.5 }, true);
      return key;
    }
  }
  let yaw = 180;
  let blk = null;
  try {
    blk = dim.getBlock({ x: bx, y: by, z: bz });
    if (blk && blk.typeId === "futurebridge:master_ender_chest") {
      const dir = String(blk.permutation.getState("minecraft:cardinal_direction") || "north").toLowerCase();
      yaw = MEC_DIR_TO_YAW[dir] ?? 180;
      blk.setPermutation(blk.permutation.withState("futurebridge:open", true));
    }
  } catch {}
  if (!blk || blk.typeId !== "futurebridge:master_ender_chest") return null;
  let visual = null;
  try {
    visual = dim.spawnEntity("futurebridge:master_ender_chest_visual", { x: bx + 0.5, y: by, z: bz + 0.5 });
    visual.setRotation({ x: 0, y: yaw });
    visual.addTag(`fb_mec_visual:${bx},${by},${bz}`);
    // Flip is_open one tick after spawn so clients cleanly animate closed -> open (0.5s).
    system.runTimeout(() => {
      try {
        if (visual && visual.isValid !== false) visual.setProperty("futurebridge:is_open", true);
      } catch {}
    }, 1);
  } catch (err) {
    console.warn(`[FutureBridge MEC] Visual spawn error: ${err}`);
    setMecBlockOpenState(dim, { x: bx, y: by, z: bz }, false);
    return null;
  }
  activeMecVisuals.set(key, {
    dim,
    loc: { x: bx, y: by, z: bz },
    visual,
    count: (existing?.count || 0) + 1,
    closeTimerId: null
  });
  playChestFx(dim, { x: bx + 0.5, y: by, z: bz + 0.5 }, true);
  return key;
}

function releaseMecVisual(key, immediate = false) {
  if (!key) return;
  const vEntry = activeMecVisuals.get(key);
  if (!vEntry) return;
  if (immediate) {
    if (vEntry.closeTimerId != null) {
      try { system.clearRun(vEntry.closeTimerId); } catch {}
      vEntry.closeTimerId = null;
    }
    activeMecVisuals.delete(key);
    try { if (vEntry.visual && vEntry.visual.isValid !== false) vEntry.visual.remove(); } catch {}
    setMecBlockOpenState(vEntry.dim, vEntry.loc, false);
    return;
  }
  vEntry.count = Math.max(0, vEntry.count - 1);
  if (vEntry.count > 0) return;
  try {
    if (vEntry.visual && vEntry.visual.isValid !== false) vEntry.visual.setProperty("futurebridge:is_open", false);
  } catch {}
  try {
    playChestFx(vEntry.dim, { x: vEntry.loc.x + 0.5, y: vEntry.loc.y, z: vEntry.loc.z + 0.5 }, false);
  } catch {}
  if (vEntry.closeTimerId != null) {
    try { system.clearRun(vEntry.closeTimerId); } catch {}
  }
  // Remove visual entity & restore solid block right after the 0.5s close animation completes.
  vEntry.closeTimerId = system.runTimeout(() => {
    const cur = activeMecVisuals.get(key);
    if (!cur || cur.count > 0) return;
    activeMecVisuals.delete(key);
    try { if (cur.visual && cur.visual.isValid !== false) cur.visual.remove(); } catch {}
    setMecBlockOpenState(cur.dim, cur.loc, false);
  }, 12);
}

async function closeMasterEnderChestProxy(playerRuntimeId, saveFinal = true) {
  const entry = activeMecProxies.get(playerRuntimeId);
  if (!entry) return;
  activeMecProxies.delete(playerRuntimeId);
  let items = null;
  if (saveFinal && entry.entity) {
    try { items = readProxyItems(entry.entity); } catch {}
  }
  if (entry.visualKey) {
    releaseMecVisual(entry.visualKey, false);
  } else {
    try { if (entry.dim && entry.loc) playChestFx(entry.dim, { x: entry.loc.x + 0.5, y: entry.loc.y, z: entry.loc.z + 0.5 }, false); } catch {}
  }
  try { if (entry.entity && entry.entity.isValid !== false) entry.entity.remove(); } catch {}
  try {
    await apiRequest(`/v1/master-ender-chest/${encodeURIComponent(entry.playerId)}/close`, HttpRequestMethod.Post, {
      lockToken: entry.lockToken,
      ...(Array.isArray(items) ? { items } : {})
    });
  } catch (err) {
    console.warn(`[FutureBridge MEC] Close lease release error: ${err}`);
  }
}

if (MASTER_ENDER_CHEST_ENABLED) system.runInterval(() => {
  const now = Date.now();
  for (const [runtimeId, entry] of [...activeMecProxies.entries()]) {
    const player = world.getAllPlayers().find(p => p.id === runtimeId);
    if (!player || !isPlayerValid(player) || !entry.entity || entry.entity.isValid === false) {
      void closeMasterEnderChestProxy(runtimeId, true);
      continue;
    }
    const cx = entry.loc.x + 0.5;
    const cy = entry.loc.y + 0.5;
    const cz = entry.loc.z + 0.5;
    const dx = player.location.x - cx;
    const dy = player.location.y - cy;
    const dz = player.location.z - cz;
    const distSq = dx * dx + dy * dy + dz * dz;
    if (distSq > 12.25 || (now - entry.lastActiveMs) > 10000) {
      void closeMasterEnderChestProxy(runtimeId, true);
      continue;
    }
    const items = readProxyItems(entry.entity);
    const hash = JSON.stringify(items);
    if (hash !== entry.lastHash) {
      entry.lastHash = hash;
      entry.lastActiveMs = now;
      entry.lookAwayTicks = 0;
      void apiRequest(`/v1/master-ender-chest/${encodeURIComponent(entry.playerId)}`, HttpRequestMethod.Put, {
        lockToken: entry.lockToken,
        items
      }).catch(err => console.warn(`[FutureBridge MEC] Live sync error: ${err}`));
    } else if (now - entry.openedAtMs > 1500) {
      try {
        const head = player.getHeadLocation();
        const view = player.getViewDirection();
        const vx = cx - head.x, vy = cy - head.y, vz = cz - head.z;
        const len = Math.hypot(vx, vy, vz) || 1;
        const dot = (view.x * vx + view.y * vy + view.z * vz) / len;
        if (dot < 0.35) {
          void closeMasterEnderChestProxy(runtimeId, true);
          continue;
        }
      } catch {}
    }
  }
}, 20);

async function openMasterEnderChest(player, blockLoc = null, dim = null) {
  if (!MASTER_ENDER_CHEST_ENABLED) {
    tellRaw(player, "fb.ender.disabled");
    return;
  }
  if (!isEnrolled()) { tellRaw(player, "fb.ender.offline"); return; }
  let st = onboarding.get(player.id);
  if (!st?.consented || !st?.playerId) {
    try {
      const ses = await getOnboardingSession(player);
      const cst = await getConsentStatus(ses);
      st = { ...ses, playerId: cst.playerId, consented: !!cst.mandatoryConsent, frozen: !!cst.freezeStatus?.frozen };
      onboarding.set(player.id, st);
    } catch {
      tellRaw(player, "fb.ender.offline");
      return;
    }
  }
  if (!st?.consented || !st?.playerId) { tellRaw(player, "fb.ender.ppi_required"); return; }
  if (st.frozen) { tellRaw(player, "fb.ender.frozen"); return; }

  const existing = activeMecProxies.get(player.id);
  if (existing && existing.entity && existing.entity.isValid !== false) {
    existing.lastActiveMs = Date.now();
    actionBarRaw(player, "fb.ender.proxy_ready");
    return;
  }

  const targetDim = dim || player.dimension;
  // Spawn each player's private proxy right along their own view line so multiple players can use
  // the exact same Master Ender Chest block simultaneously without overlapping hitboxes!
  let center;
  try {
    const head = player.getHeadLocation();
    const view = player.getViewDirection();
    center = { x: head.x + view.x * 1.15, y: head.y + view.y * 1.15 - 0.45, z: head.z + view.z * 1.15 };
  } catch {
    center = blockLoc
      ? { x: Math.floor(blockLoc.x) + 0.5, y: Math.floor(blockLoc.y) + 0.05, z: Math.floor(blockLoc.z) + 0.5 }
      : { x: player.location.x, y: player.location.y, z: player.location.z };
  }
  const blockOrigin = blockLoc
    ? { x: Math.floor(blockLoc.x), y: Math.floor(blockLoc.y), z: Math.floor(blockLoc.z) }
    : { x: Math.floor(center.x), y: Math.floor(center.y), z: Math.floor(center.z) };

  try {
    const res = await apiRequest(`/v1/master-ender-chest/${encodeURIComponent(st.playerId)}/open`, HttpRequestMethod.Post, {});
    if (res.status === 428) { tellRaw(player, "fb.ender.ppi_required"); return; }
    if (res.status === 423) { tellRaw(player, "fb.ender.frozen"); return; }
    if (res.status === 409) { tellRaw(player, "fb.ender.locked_elsewhere"); return; }
    if (res.status < 200 || res.status >= 300) { tellRaw(player, "fb.ender.offline"); return; }
    const data = parseBody(res, "Master Ender Chest Open");
    const items = Array.isArray(data.items) ? data.items : [];
    const proxy = targetDim.spawnEntity("futurebridge:master_ender_chest_proxy", center);
    proxy.addTag(`fb_mec_owner:${st.playerId}`);
    proxy.addTag(`fb_mec_block:${blockOrigin.x},${blockOrigin.y},${blockOrigin.z}`);
    populateProxyItems(proxy, items);
    const visualKey = acquireMecVisual(targetDim, blockOrigin);
    activeMecProxies.set(player.id, {
      playerId: st.playerId,
      entity: proxy,
      lockToken: data.lockToken,
      dim: targetDim,
      loc: blockOrigin,
      visualKey,
      lastHash: JSON.stringify(readProxyItems(proxy)),
      openedAtMs: Date.now(),
      lastActiveMs: Date.now()
    });
    if (!visualKey) {
      playChestFx(targetDim, { x: blockOrigin.x + 0.5, y: blockOrigin.y, z: blockOrigin.z + 0.5 }, true);
    }
    actionBarRaw(player, "fb.ender.proxy_ready");
  } catch (err) {
    console.warn(`[FutureBridge MEC] Open error: ${err}`);
    tellRaw(player, "fb.ender.offline");
  }
}

system.runTimeout(() => {
  for (const dimId of ["overworld", "nether", "the_end"]) {
    try {
      const dim = world.getDimension(dimId);
      for (const ent of dim.getEntities({ type: "futurebridge:master_ender_chest_proxy" })) {
        try { ent.remove(); } catch {}
      }
      for (const ent of dim.getEntities({ type: "futurebridge:master_ender_chest_visual" })) {
        try {
          const bTag = ent.getTags().find(t => t.startsWith("fb_mec_visual:")) || "";
          if (bTag) {
            const [bx, by, bz] = bTag.slice("fb_mec_visual:".length).split(",").map(Number);
            if ([bx, by, bz].every(Number.isInteger)) {
              setMecBlockOpenState(dim, { x: bx, y: by, z: bz }, false);
            }
          }
          ent.remove();
        } catch {}
      }
    } catch {}
  }
}, 40);

// =========================================================================
// Cross-Entity Transportation — Full Horse/Pet Equipment, Variant, Owner & Rollback!
// =========================================================================
const NON_TRANSFERABLE_ENTITIES = new Set([
  "minecraft:player", "minecraft:item", "minecraft:xp_orb", "minecraft:arrow",
  "minecraft:snowball", "minecraft:ender_pearl", "minecraft:egg", "minecraft:armor_stand",
  "minecraft:wither", "minecraft:ender_dragon", "minecraft:falling_block", "minecraft:tnt",
  "minecraft:area_effect_cloud", "minecraft:lightning_bolt", "minecraft:fishing_hook",
  "futurebridge:master_ender_chest_proxy", "futurebridge:master_ender_chest_visual"
]);
const ENTITY_EQUIP_SLOTS = ["Saddle", "Body", "Head", "Chest", "Legs", "Feet"];

function serializeEntityCompanion(ent, isTamed) {
  const health = (() => { try { return ent.getComponent("minecraft:health")?.currentValue ?? null; } catch { return null; } })();
  const isSitting = (() => { try { return !!ent.getComponent("minecraft:is_sitting"); } catch { return false; } })();
  const isBaby = (() => { try { return !!ent.getComponent("minecraft:is_baby"); } catch { return false; } })();
  const isSaddled = (() => { try { return !!ent.getComponent("minecraft:is_saddled"); } catch { return false; } })();
  const isChested = (() => { try { return !!ent.getComponent("minecraft:is_chested"); } catch { return false; } })();
  const variant = (() => { try { const v = ent.getComponent("minecraft:variant")?.value; return Number.isInteger(v) ? v : null; } catch { return null; } })();
  const markVariant = (() => { try { const v = ent.getComponent("minecraft:mark_variant")?.value; return Number.isInteger(v) ? v : null; } catch { return null; } })();
  const color = (() => { try { const c = ent.getComponent("minecraft:color")?.value; return Number.isInteger(c) ? c : null; } catch { return null; } })();

  const equipment = [];
  try {
    const eq = ent.getComponent("minecraft:equippable");
    if (eq && typeof eq.getEquipment === "function") {
      for (const sName of ENTITY_EQUIP_SLOTS) {
        try {
          const sVal = EquipmentSlot?.[sName] ?? sName;
          const it = eq.getEquipment(sVal);
          if (it) {
            const rec = itemRecord(it, sName, 0);
            if (rec) equipment.push(rec);
          }
        } catch {}
      }
    }
  } catch {}

  const inventoryItems = [];
  try {
    const inv = ent.getComponent("minecraft:inventory")?.container;
    if (inv) {
      for (let slot = 0; slot < inv.size; slot++) {
        try {
          const it = inv.getItem(slot);
          if (!it) continue;
          const rec = itemRecord(it, slot, 0);
          if (rec) inventoryItems.push(rec);
        } catch {}
      }
    }
  } catch {}

  return {
    typeId: ent.typeId,
    nameTag: ent.nameTag || null,
    health,
    isSitting,
    isBaby,
    isSaddled,
    isChested,
    variant,
    markVariant,
    color,
    tamed: !!isTamed,
    equipment,
    inventoryItems
  };
}

function applyEntityCompanion(player, dim, loc, meta, offsetIdx = 0) {
  const spawnAt = { x: loc.x + 1, y: loc.y, z: loc.z + (offsetIdx % 2 === 0 ? 1 : -1) };
  const ent = dim.spawnEntity(meta.typeId, spawnAt);
  if (meta.nameTag) try { ent.nameTag = meta.nameTag; } catch {}

  if (Number.isInteger(meta.variant)) {
    try { const v = ent.getComponent("minecraft:variant"); if (v && "value" in v) v.value = meta.variant; } catch {}
  }
  if (Number.isInteger(meta.markVariant)) {
    try { const mv = ent.getComponent("minecraft:mark_variant"); if (mv && "value" in mv) mv.value = meta.markVariant; } catch {}
  }
  if (Number.isInteger(meta.color)) {
    try { const c = ent.getComponent("minecraft:color"); if (c && "value" in c) c.value = meta.color; } catch {}
  }
  if (meta.isBaby) {
    try { ent.triggerEvent("minecraft:entity_born"); } catch {}
  }
  if (meta.isChested) {
    try { ent.triggerEvent("minecraft:on_chest"); } catch {}
  }

  system.runTimeout(() => {
    try {
      if (!ent || ent.isValid === false) return;
      if (meta.tamed) {
        let tamedOk = false;
        try {
          const t = ent.getComponent("minecraft:tameable");
          if (t && typeof t.tame === "function") tamedOk = !!t.tame(player);
        } catch {}
        if (!tamedOk) {
          try { ent.triggerEvent("minecraft:on_tame"); } catch {}
        }
      }
      if (meta.isSaddled) {
        try { ent.triggerEvent("minecraft:on_saddled"); } catch {}
      }
      if (Array.isArray(meta.equipment) && meta.equipment.length) {
        try {
          const eq = ent.getComponent("minecraft:equippable");
          if (eq && typeof eq.setEquipment === "function") {
            for (const rec of meta.equipment) {
              try {
                const stack = prepareItem(rec, `CompanionEquip:${rec.slot}`, 0);
                const sVal = EquipmentSlot?.[rec.slot] ?? rec.slot;
                eq.setEquipment(sVal, stack);
              } catch (eqErr) {
                console.warn(`[FutureBridge Entities] Equip restore error (${rec.slot}): ${eqErr}`);
              }
            }
          }
        } catch {}
      }
      if (Array.isArray(meta.inventoryItems) && meta.inventoryItems.length) {
        try {
          const inv = ent.getComponent("minecraft:inventory")?.container;
          if (inv) {
            for (const rec of meta.inventoryItems) {
              try {
                const stack = prepareItem(rec, `CompanionInv:${rec.slot}`, 0);
                if (Number.isInteger(rec.slot) && rec.slot >= 0 && rec.slot < inv.size) inv.setItem(rec.slot, stack);
                else inv.addItem(stack);
              } catch (invErr) {
                console.warn(`[FutureBridge Entities] Inv restore error (${rec.slot}): ${invErr}`);
              }
            }
          }
        } catch {}
      }
      if (Number.isFinite(meta.health)) {
        try { const h = ent.getComponent("minecraft:health"); if (h) h.setCurrentValue(Math.max(1, Math.min(meta.health, h.effectiveMax))); } catch {}
      }
    } catch (lateErr) {
      console.warn(`[FutureBridge Entities] Late apply error: ${lateErr}`);
    }
  }, 3);
  return ent;
}

async function queueNearbyCompanions(player, ownerPlayerId, targetServerId, riddenMount = null) {
  if (!ownerPlayerId || !targetServerId) return 0;
  try {
    const seenIds = new Set();
    const candidates = [];
    const consider = (ent, forceInclude = false) => {
      if (!ent || ent.id === player.id || seenIds.has(ent.id) || NON_TRANSFERABLE_ENTITIES.has(ent.typeId)) return;
      seenIds.add(ent.id);
      let isTamed = false;
      try {
        const tame = ent.getComponent("minecraft:tameable");
        if (tame?.isTamed && (!tame.tamedToPlayerId || tame.tamedToPlayerId === player.id)) isTamed = true;
      } catch {}
      if (!forceInclude) {
        let dist = 99;
        try {
          const dx = ent.location.x - player.location.x;
          const dy = ent.location.y - player.location.y;
          const dz = ent.location.z - player.location.z;
          dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
        } catch {}
        if (!isTamed && dist > 4.0) return;
        const hp = (() => { try { return ent.getComponent("minecraft:health")?.currentValue ?? null; } catch { return null; } })();
        if (!isTamed && hp === null) return;
      }
      candidates.push({ entity: ent, meta: serializeEntityCompanion(ent, isTamed || forceInclude) });
    };

    if (riddenMount) consider(riddenMount, true);
    const near = player.dimension.getEntities({ location: player.location, maxDistance: 10 });
    for (const ent of near) {
      if (candidates.length >= 8) break;
      consider(ent, false);
    }
    if (!candidates.length) {
      console.warn(`[FutureBridge Entities] No transferable entities near playerId=${ownerPlayerId}.`);
      return 0;
    }
    const res = await apiRequest('/v1/entities/queue', HttpRequestMethod.Post, {
      ownerPlayerId, targetServerId, entities: candidates.map(c => c.meta)
    });
    if (res.status >= 200 && res.status < 300) {
      for (const c of candidates) {
        try { c.entity.remove(); } catch {}
      }
      console.warn(`[FutureBridge Entities] Queued ${candidates.length} entity(ies) with equipment/variant for playerId=${ownerPlayerId} -> ${targetServerId}.`);
      tellRaw(player, "fb.entity.queued", [String(candidates.length)]);
      return candidates.length;
    }
    console.warn(`[FutureBridge Entities] Queue API rejected HTTP ${res.status}: ${res.body}`);
  } catch (err) {
    console.warn(`[FutureBridge Entities] Queue error: ${err}`);
  }
  return 0;
}

async function rollbackPendingCompanions(player, ownerPlayerId) {
  try {
    const res = await apiRequest('/v1/entities/rollback', HttpRequestMethod.Post, {
      ownerPlayerId,
      sourceServerId: currentServerId()
    });
    if (res.status < 200 || res.status >= 300) return 0;
    const data = parseBody(res, "Entity Rollback");
    const list = Array.isArray(data.entities) ? data.entities : [];
    if (!list.length) return 0;
    let restored = 0;
    for (const row of list) {
      try {
        applyEntityCompanion(player, player.dimension, player.location, row.entity || {}, restored);
        restored++;
      } catch (err) {
        console.warn(`[FutureBridge Entities] Rollback spawn failed: ${err}`);
      }
    }
    if (restored > 0) {
      tellRaw(player, "fb.entity.rolled_back", [String(restored)]);
      console.warn(`[FutureBridge Entities] Rolled back ${restored} entity(ies) on failed transfer for playerId=${ownerPlayerId}.`);
    }
    return restored;
  } catch (err) {
    console.warn(`[FutureBridge Entities] Rollback API error: ${err}`);
    return 0;
  }
}

async function spawnPendingCompanions(player, ownerPlayerId, dim, loc) {
  if (!ownerPlayerId || !dim || !loc || !isPlayerValid(player)) return 0;
  try {
    const res = await apiRequest(`/v1/entities/pending?ownerPlayerId=${encodeURIComponent(ownerPlayerId)}&serverId=${encodeURIComponent(currentServerId())}`, HttpRequestMethod.Get);
    if (res.status < 200 || res.status >= 300) return 0;
    const data = parseBody(res, "Pending Entities");
    const list = Array.isArray(data.entities) ? data.entities : [];
    if (!list.length) return 0;
    let spawned = 0;
    for (const row of list) {
      // Offline-owner hold policy: verify owner is still present before claiming to avoid claim -> release churn.
      if (!isPlayerValid(player)) break;
      const claim = await apiRequest('/v1/entities/claim', HttpRequestMethod.Post, { transferId: row.transferId });
      if (claim.status < 200 || claim.status >= 300) continue;
      const meta = row.entity || {};
      try {
        applyEntityCompanion(player, dim, loc, meta, spawned);
        spawned++;
      } catch (spawnErr) {
        console.warn(`[FutureBridge Entities] Spawn error for ${meta.typeId}: ${spawnErr}`);
      } finally {
        await apiRequest('/v1/entities/complete', HttpRequestMethod.Post, { transferId: row.transferId }).catch(() => {});
      }
    }
    console.warn(`[FutureBridge Entities] Spawned ${spawned}/${list.length} arriving entity(ies) for playerId=${ownerPlayerId}.`);
    if (spawned > 0) tellRaw(player, "fb.entity.arrived", [String(spawned)]);
    return spawned;
  } catch (err) {
    console.warn(`[FutureBridge Entities] Restore error: ${err}`);
    return 0;
  }
}

// Per-player isolation for Master Ender Chest proxies + pickaxe tier check on breaking Master Ender Chest
if (MASTER_ENDER_CHEST_ENABLED && world.beforeEvents?.playerInteractWithEntity) {
  world.beforeEvents.playerInteractWithEntity.subscribe(event => {
    const target = event.target;
    const player = event.player;
    if (!target || !player || target.typeId !== "futurebridge:master_ender_chest_proxy") return;
    const st = onboarding.get(player.id);
    if (!st?.consented || !st?.playerId) {
      event.cancel = true;
      system.run(() => tellRaw(player, "fb.ender.ppi_required"));
      return;
    }
    const tags = (() => { try { return target.getTags(); } catch { return []; } })();
    const ownerTag = tags.find(t => t.startsWith("fb_mec_owner:")) || "";
    const ownerId = ownerTag.slice("fb_mec_owner:".length);
    if (!ownerId || ownerId !== st.playerId) {
      // STRICT isolation: never let another player see or loot someone else's Master Ender Chest!
      event.cancel = true;
      const bTag = tags.find(t => t.startsWith("fb_mec_block:")) || "";
      let bLoc = { x: target.location.x, y: target.location.y, z: target.location.z };
      if (bTag) {
        const [bx, by, bz] = bTag.slice("fb_mec_block:".length).split(",").map(Number);
        if ([bx, by, bz].every(Number.isInteger)) bLoc = { x: bx, y: by, z: bz };
      }
      const bDim = target.dimension;
      system.run(() => {
        tellRaw(player, "fb.ender.not_owner");
        void openMasterEnderChest(player, bLoc, bDim);
      });
    }
  });
}

if (world.afterEvents?.entityHitEntity) {
  world.afterEvents.entityHitEntity.subscribe(event => {
    const target = event.hitEntity;
    const player = event.damagingEntity;
    if (!target || !player || player.typeId !== "minecraft:player" || target.typeId !== "futurebridge:master_ender_chest_proxy") return;
    let isCreative = false;
    try { isCreative = String(player.getGameMode?.() || "").toLowerCase() === "creative"; } catch {}
    if (!isCreative) return;
    const tags = (() => { try { return target.getTags(); } catch { return []; } })();
    const bTag = tags.find(t => t.startsWith("fb_mec_block:")) || "";
    const dim = target.dimension;
    // Close any open proxy referencing this entity and break the underlying block cleanly in Creative!
    for (const [rid, entry] of [...activeMecProxies.entries()]) {
      if (entry.entity?.id === target.id) {
        void closeMasterEnderChestProxy(rid, true);
      }
    }
    try { target.remove(); } catch {}
    if (bTag) {
      const [bx, by, bz] = bTag.slice("fb_mec_block:".length).split(",").map(Number);
      if ([bx, by, bz].every(Number.isInteger)) {
        releaseMecVisual(mecBlockKey(dim, { x: bx, y: by, z: bz }), true);
        try {
          const blk = dim.getBlock({ x: bx, y: by, z: bz });
          if (blk && blk.typeId === "futurebridge:master_ender_chest") blk.setType("minecraft:air");
        } catch {}
      }
    }
  });
}

const VALID_MEC_PICKAXES = new Set([
  "minecraft:stone_pickaxe",
  "minecraft:iron_pickaxe",
  "minecraft:diamond_pickaxe",
  "minecraft:netherite_pickaxe"
]);
if (world.beforeEvents?.playerBreakBlock) {
  world.beforeEvents.playerBreakBlock.subscribe(event => {
    if (String(event.block?.typeId || "") !== "futurebridge:master_ender_chest") return;
    const player = event.player;
    if (!player) return;
    const bLoc = { x: event.block.location.x, y: event.block.location.y, z: event.block.location.z };
    const bDim = event.block.dimension;
    try {
      const gm = String(player.getGameMode?.() || "").toLowerCase();
      if (gm === "creative") {
        system.run(() => releaseMecVisual(mecBlockKey(bDim, bLoc), true));
        return;
      }
    } catch {}
    const heldId = String(event.itemStack?.typeId || "");
    if (!VALID_MEC_PICKAXES.has(heldId)) {
      event.cancel = true;
      system.run(() => tellRaw(player, "fb.ender.pickaxe_required"));
      return;
    }
    system.run(() => releaseMecVisual(mecBlockKey(bDim, bLoc), true));
  });
}

// @minecraft/server 2.0+ replaced beforeEvents.itemUseOn with beforeEvents.playerInteractWithBlock.
if (world.beforeEvents?.playerInteractWithBlock) {
  world.beforeEvents.playerInteractWithBlock.subscribe(event => {
    if (event.isFirstEvent === false) return;
    const player = event.player;
    if (!player || visitorModeApplies(player) || !isEnrolled()) return;
    if (String(event.block?.typeId || "") === "futurebridge:master_ender_chest") {
      event.cancel = true;
      if (!MASTER_ENDER_CHEST_ENABLED) {
        system.run(() => tellRaw(player, "fb.ender.disabled"));
        return;
      }
      const bLoc = { x: event.block.location.x, y: event.block.location.y, z: event.block.location.z };
      const bDim = event.block.dimension;
      if (player.isSneaking && activeMecProxies.has(player.id)) {
        system.run(() => { void closeMasterEnderChestProxy(player.id, true); });
        return;
      }
      system.run(() => { void openMasterEnderChest(player, bLoc, bDim); });
      return;
    }
    if (event.itemStack?.typeId !== "minecraft:flint_and_steel") return;
    let blockType = "";
    let hitLoc;
    let dimId;
    try {
      blockType = String(event.block?.typeId || "");
      hitLoc = { x: event.block.location.x, y: event.block.location.y, z: event.block.location.z };
      dimId = event.block.dimension.id;
    } catch (error) {
      console.warn(`[FutureBridge Portal] Failed reading playerInteractWithBlock target: ${error}`);
      return;
    }
    if (!isQuartzTypeId(blockType)) return;
    event.cancel = true;
    if (!isOperator(player)) {
      system.run(() => tellRaw(player, "fb.portal.op_only"));
      return;
    }
    system.run(() => {
      void (async () => {
        let dim;
        try { dim = world.getDimension(dimId); } catch (error) {
          console.warn(`[FutureBridge Portal] Could not resolve dimension ${dimId}: ${error}`);
          return;
        }
        let portal = null;
        try {
          portal = detectQuartzPortal(dim, hitLoc);
        } catch (error) {
          console.warn(`[FutureBridge Portal] Frame detection error at (${hitLoc.x},${hitLoc.y},${hitLoc.z}) block=${blockType}: ${error}`);
          tellRaw(player, "fb.portal.scan_error");
          return;
        }
        if (!portal) {
          console.warn(`[FutureBridge Portal] No valid quartz frame (4x5 to 23x23) found near (${hitLoc.x},${hitLoc.y},${hitLoc.z}) block=${blockType} dim=${dimId}`);
          tellRaw(player, "fb.portal.invalid_frame");
          return;
        }
        console.warn(`[FutureBridge Portal] Detected ${portal.width}x${portal.height} frame origin=(${portal.originX},${portal.originY},${portal.originZ}) axis=${portal.axis}; opening target server picker.`);
        try {
          await openPortalTargetForm(player, dim, portal);
        } catch (error) {
          tellRaw(player, "fb.portal.api_error");
          console.warn(`[FutureBridge Portal] Activation failed: ${error}`);
        }
      })();
    });
  });
}

if (world.afterEvents?.playerBreakBlock) {
  world.afterEvents.playerBreakBlock.subscribe(event => {
    const brokenId = event.brokenBlockPermutation?.type?.id;
    if (!isQuartzTypeId(brokenId) && !String(brokenId).startsWith("futurebridge:portal_")) return;
    const dim = event.dimension;
    const loc = event.block.location;
    if (!isEnrolled()) {
      for (const p of Array.from(knownPortals.values())) {
        if (p.dimensionId !== dim.id) continue;
        if (isBlockOnOrInPortal(p, loc)) {
          fillPortalInterior(dim, p.originX, p.originY, p.originZ, p.axis, "minecraft:air", p.width, p.height);
        }
      }
      if (String(brokenId).startsWith("futurebridge:portal_")) clearConnectedPortalBlocks(dim, loc);
      return;
    }
    void (async () => {
      try {
        const res = await apiRequest(`/v1/portals?serverId=${encodeURIComponent(currentServerId())}`, HttpRequestMethod.Get);
        if (res.status < 200 || res.status >= 300) return;
        const { portals = [] } = parseBody(res, "Portal List");
        for (const p of portals) {
          if (p.dimensionId !== dim.id) continue;
          if (isBlockOnOrInPortal(p, loc)) {
            fillPortalInterior(dim, p.originX, p.originY, p.originZ, p.axis, "minecraft:air", p.width, p.height);
            await apiRequest('/v1/portals/unregister', HttpRequestMethod.Post, {
              serverId: currentServerId(), dimensionId: p.dimensionId,
              originX: p.originX, originY: p.originY, originZ: p.originZ
            });
          }
        }
        void syncPortalStates();
      } catch {}
    })();
  });
}

function loadEntityJournals() {
  try {
    const rawPending = world.getDynamicProperty(PENDING_COMMITS_KEY);
    if (typeof rawPending === "string" && rawPending.length > 0) {
      const parsed = JSON.parse(rawPending);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        entityPendingCommits.clear();
        for (const [k, v] of Object.entries(parsed)) {
          if (Array.isArray(v) && v.length > 0) entityPendingCommits.set(k, v);
        }
      }
    }
  } catch {}
  try {
    const rawSpawned = world.getDynamicProperty(SPAWNED_TRANSFERS_KEY);
    if (typeof rawSpawned === "string" && rawSpawned.length > 0) {
      const parsed = JSON.parse(rawSpawned);
      entitySpawnedTransfers = pruneSpawnedTransferJournal(parsed, SPAWNED_TRANSFERS_MAX_IDS);
    }
  } catch {}
}

function savePendingCommits() {
  try {
    if (entityPendingCommits.size === 0) {
      world.setDynamicProperty(PENDING_COMMITS_KEY, undefined);
      return;
    }
    const obj = {};
    for (const [k, v] of entityPendingCommits.entries()) obj[k] = v;
    world.setDynamicProperty(PENDING_COMMITS_KEY, JSON.stringify(obj));
  } catch {}
}

function hasSpawnedTransfer(transferId) {
  return typeof transferId === "string" && entitySpawnedTransfers.includes(transferId);
}

function recordSpawnedTransfer(transferId) {
  if (typeof transferId !== "string" || !transferId) return;
  entitySpawnedTransfers = pruneSpawnedTransferJournal([...entitySpawnedTransfers, transferId], SPAWNED_TRANSFERS_MAX_IDS);
  try {
    world.setDynamicProperty(SPAWNED_TRANSFERS_KEY, JSON.stringify(entitySpawnedTransfers));
  } catch {}
}

function entityDistanceSq(a, b) {
  const dx = (a.x || 0) - (b.x || 0);
  const dy = (a.y || 0) - (b.y || 0);
  const dz = (a.z || 0) - (b.z || 0);
  return dx * dx + dy * dy + dz * dz;
}

function collectAccompaniedEntities(player, portal) {
  // Default-off fail-closed short-circuit (FB122926-0431)
  if (!isEntityTransferFeatureEnabled(experimentalFeaturesCached, entityTransferPolicyCached)) return [];
  const maxBatch = Math.min(ENTITY_MAX_BATCH_SIZE, Number(entityTransferPolicyCached.maxBatchSize) || ENTITY_MAX_BATCH_SIZE);
  const picked = [];
  const seen = new Set();
  const tryAdd = (ent, role) => {
    if (!ent || ent.isValid === false || picked.length >= maxBatch) return;
    if (seen.has(ent.id)) return;
    if (ent.typeId === "minecraft:player") return;
    // Never yank sitting pets!
    const isSitting = (() => { try { return !!ent.getComponent("minecraft:is_sitting"); } catch { return false; } })();
    if (role === "pet" && isSitting) return;
    seen.add(ent.id);
    picked.push({ entity: ent, role });
  };

  // 1. Ridden mount
  try {
    const riding = player.getComponent("minecraft:riding")?.entityRidingOn;
    if (riding) tryAdd(riding, "mount");
  } catch {}

  // 2. Nearby leashed mobs (<= 10 blocks) & non-sitting owned pets (<= 4 blocks or inside portal AABB)
  try {
    const dim = player.dimension;
    const pl = player.location;
    const candidates = dim.getEntities({ location: pl, maxDistance: 10.5 });
    for (const ent of candidates) {
      if (picked.length >= maxBatch) break;
      if (!ent || ent.isValid === false || ent.id === player.id || seen.has(ent.id)) continue;
      const distSq = entityDistanceSq(pl, ent.location);
      let isLeashedToPlayer = false;
      try {
        const leash = ent.getComponent("minecraft:leashable");
        if (leash && leash.isLeashed && leash.leashHolderEntityId === player.id && distSq <= 100) {
          isLeashedToPlayer = true;
        }
      } catch {}
      if (isLeashedToPlayer) {
        tryAdd(ent, "leashed");
        continue;
      }
      let isOwnedPet = false;
      try {
        const tameable = ent.getComponent("minecraft:tameable");
        if (tameable && tameable.isTamed && tameable.tamedToPlayerId === player.id) {
          isOwnedPet = true;
        }
      } catch {}
      if (isOwnedPet && (distSq <= 16 || isPointInPortalAabb(ent.location, portal, 0.5))) {
        tryAdd(ent, "pet");
      }
    }
  } catch (scanErr) {
    console.warn(`[FutureBridge Entities] Mode A scan error: ${scanErr}`);
  }
  return picked;
}

async function replayPendingEntityCommits() {
  if (experimentalFeaturesCached.entityPortalSync !== true || !isEnrolled()) return;
  for (const [opKey, transferIds] of Array.from(entityPendingCommits.entries())) {
    if (!Array.isArray(transferIds) || !transferIds.length) {
      entityPendingCommits.delete(opKey);
      continue;
    }
    try {
      const resp = await apiRequest('/v1/entities/commit', HttpRequestMethod.Post, {
        sourceServerId: currentServerId(),
        transferIds
      });
      if (resp.status >= 200 && resp.status < 300) {
        entityPendingCommits.delete(opKey);
        savePendingCommits();
      }
    } catch {}
  }
}

async function stageAndCommitAccompaniedEntities(player, session, portal, targetServerId) {
  // Default-off fail-closed short-circuit (FB122926-0431)
  if (!isEntityTransferFeatureEnabled(experimentalFeaturesCached, entityTransferPolicyCached)) {
    return { count: 0, skipped: true };
  }
  if (!session?.playerId || !targetServerId) return { count: 0, skipped: true };
  const collected = collectAccompaniedEntities(player, portal);
  if (!collected.length) return { count: 0, skipped: false };

  const stagedItems = [];
  const validEntities = [];
  const opId = `modeA:${session.playerId.slice(0, 8)}:${Date.now()}`;
  let hasHorseCaveat = false;
  for (let i = 0; i < collected.length; i++) {
    const { entity, role } = collected[i];
    const isTamed = role === "pet" || (() => { try { return !!entity.getComponent("minecraft:tameable")?.isTamed; } catch { return false; } })();
    const rawMeta = serializeEntityCompanion(entity, isTamed);
    const ser = serializeEntityForTransfer(rawMeta, { policy: entityTransferPolicyCached });
    if (!ser.ok) {
      tellRaw(player, "fb.entity.type_blocked", [rawMeta.typeId]);
      continue;
    }
    if (ser.caveats?.horseSpeedJumpCaveat) hasHorseCaveat = true;
    stagedItems.push({ operationId: `${opId}:${i}`, entity: ser.entity });
    validEntities.push(entity);
  }
  if (!stagedItems.length) return { count: 0, skipped: false };

  // Phase 1: Stage with API before touching world entities
  const stageResp = await apiRequest('/v1/entities/stage', HttpRequestMethod.Post, {
    sourceServerId: currentServerId(),
    targetServerId,
    sourcePortalId: portal?.portalId || null,
    transferMode: "accompanied",
    ownerPlayerId: session.playerId,
    operationId: opId,
    entities: stagedItems
  });
  if (stageResp.status < 200 || stageResp.status >= 300) {
    tellRaw(player, "fb.entity.stage_failed");
    return { count: 0, error: "stage_failed" };
  }
  const stageBody = parseBody(stageResp, "Entity Stage");
  const transferIds = Array.isArray(stageBody?.transfers)
    ? stageBody.transfers.map(t => t.transferId).filter(Boolean)
    : (Array.isArray(stageBody?.transferIds) ? stageBody.transferIds.filter(Boolean) : []);
  if (!transferIds.length) {
    tellRaw(player, "fb.entity.stage_failed");
    return { count: 0, error: "stage_empty" };
  }

  // Record pending commit journal BEFORE removing entities so crashes can replay commit safely
  entityPendingCommits.set(opId, transferIds);
  savePendingCommits();

  // Phase 2: Remove entities via entity.remove() (NEVER .kill())
  const removed = [];
  try {
    for (const ent of validEntities) {
      if (ent && ent.isValid !== false) {
        ent.remove();
        removed.push(ent);
      }
    }
  } catch (rmErr) {
    console.warn(`[FutureBridge Entities] Pre-commit remove error: ${rmErr}`);
    if (removed.length === 0) {
      entityPendingCommits.delete(opId);
      savePendingCommits();
      await apiRequest('/v1/entities/cancel', HttpRequestMethod.Post, {
        sourceServerId: currentServerId(),
        transferIds,
        reason: "remove_failed_before_commit"
      }).catch(() => {});
      tellRaw(player, "fb.entity.stage_cancelled");
      return { count: 0, error: "remove_failed" };
    }
  }

  // Phase 3: Commit transfer
  const commitResp = await apiRequest('/v1/entities/commit', HttpRequestMethod.Post, {
    sourceServerId: currentServerId(),
    transferIds
  });
  if (commitResp.status >= 200 && commitResp.status < 300) {
    entityPendingCommits.delete(opId);
    savePendingCommits();
    tellRaw(player, "fb.entity.staged_ok", [String(removed.length)]);
    if (hasHorseCaveat) tellRaw(player, "fb.entity.horse_caveat");
    return { count: removed.length, transferIds };
  }
  tellRaw(player, "fb.entity.commit_pending");
  return { count: removed.length, transferIds, pendingCommit: true };
}

async function drainModeBSpawnQueue() {
  if (modeBSpawnQueue.size() === 0) return;
  const result = await modeBSpawnQueue.drainLoaded({
    nowMs: Date.now(),
    resolveDimension: (entry) => {
      try {
        const dimId = entry?.portal?.dimensionId || entry?.dimensionId || "minecraft:overworld";
        return world.getDimension(dimId);
      } catch {
        return null;
      }
    },
    resolveLocation: (entry, dim) => {
      if (!dim) return null;
      const portal = entry?.portal;
      if (portal) {
        return {
          x: Math.floor(Number(portal.originX || 0)),
          y: Math.floor(Number(portal.originY || 0)) + 1,
          z: Math.floor(Number(portal.originZ || 0))
        };
      }
      return entry?.fallbackLocation || null;
    },
    onSpawn: async (entry, dim, loc) => {
      const tid = entry.transferId;
      const payload = entry.payload;
      if (hasSpawnedTransfer(tid)) {
        await apiRequest('/v1/entities/complete', HttpRequestMethod.Post, {
          targetServerId: currentServerId(),
          transferId: tid,
          deduplicated: true
        }).catch(() => {});
        return { ok: true, deduplicated: true };
      }
      const owner = entry.ownerPlayerId
        ? world.getAllPlayers().find(p => onboarding.get(p.id)?.playerId === entry.ownerPlayerId)
        : null;
      if (entry.ownerPlayerId && !owner) {
        // Owner went offline while queued — hold until owner returns (zero orphan/drop).
        return { ok: false, hold: true };
      }
      if (!entry.ownerPlayerId && !isModeBEntityTransferEnabled(experimentalFeaturesCached, entityTransferPolicyCached)) {
        // Re-check Mode B gate/policy before spawning unattended entries; release if downgraded.
        await apiRequest('/v1/entities/release', HttpRequestMethod.Post, {
          targetServerId: currentServerId(),
          transferId: tid,
          reason: "mode_b_gate_disabled"
        }).catch(() => {});
        return { ok: false, error: "mode_b_gate_disabled" };
      }
      const exitPos = entry.portal
        ? findSafeEntityExit(dim, entry.portal, { typeId: payload.typeId })
        : { x: loc.x + 1, y: loc.y, z: loc.z + 1, safe: true };
      if (!exitPos.safe) {
        await apiRequest('/v1/entities/quarantine', HttpRequestMethod.Post, {
          targetServerId: currentServerId(),
          transferId: tid,
          reason: "no_safe_exit"
        }).catch(() => {});
        if (owner) tellRaw(owner, "fb.entity.quarantined", [payload.typeId]);
        return { ok: false, error: "no_safe_exit" };
      }
      applyEntityCompanion(owner || null, dim, { x: exitPos.x - 1, y: exitPos.y, z: exitPos.z - 1 }, payload, 0);
      recordSpawnedTransfer(tid);
      await apiRequest('/v1/entities/complete', HttpRequestMethod.Post, {
        targetServerId: currentServerId(),
        transferId: tid
      }).catch(() => {});
      if (owner) {
        tellRaw(owner, "fb.entity.spawned_ok", [payload.typeId]);
        if (isHorseMountType(payload.typeId)) tellRaw(owner, "fb.entity.horse_caveat");
      }
      return { ok: true };
    }
  });
  for (const expiredEntry of result.expired) {
    await apiRequest('/v1/entities/release', HttpRequestMethod.Post, {
      targetServerId: currentServerId(),
      transferId: expiredEntry.transferId,
      reason: "chunk_queue_ttl_expired"
    }).catch(() => {});
  }
  for (const failedItem of result.failed) {
    if (failedItem.error !== "no_safe_exit" && failedItem.error !== "mode_b_gate_disabled") {
      await apiRequest('/v1/entities/quarantine', HttpRequestMethod.Post, {
        targetServerId: currentServerId(),
        transferId: failedItem.entry.transferId,
        reason: "spawn_error"
      }).catch(() => {});
    }
  }
}

async function scanAndStageModeBEntities() {
  // Strictly fail-closed behind experimentalFeatures.entityPortalSync === true AND policy.mode === "all_allowed".
  if (!isModeBEntityTransferEnabled(experimentalFeaturesCached, entityTransferPolicyCached)) {
    modeBDwellTracker.clearAll();
    return;
  }
  if (!isEnrolled() || modeBScanInFlight) return;
  const activePortals = cachedPortals.filter(p => p && p.active && p.targetServerId);
  if (!activePortals.length) return;

  modeBScanInFlight = true;
  try {
    const nowMs = Date.now();
    const allPlayers = world.getAllPlayers();
    const onlinePlayerIds = new Set();
    const playerById = new Map();
    for (const p of allPlayers) {
      const sess = onboarding.get(p.id);
      if (sess?.playerId) {
        onlinePlayerIds.add(sess.playerId);
        playerById.set(p.id, sess.playerId);
      }
    }

    for (const portal of activePortals) {
      let dim;
      try { dim = world.getDimension(portal.dimensionId || "minecraft:overworld"); } catch { continue; }
      const originLoc = {
        x: Math.floor(Number(portal.originX || 0)),
        y: Math.floor(Number(portal.originY || 0)) + 1,
        z: Math.floor(Number(portal.originZ || 0))
      };
      if (!isChunkLoadedAt(dim, originLoc)) continue;

      const scanRadius = Math.max(Number(portal.width || 4), Number(portal.height || 5)) + 2;
      let nearby = [];
      try { nearby = dim.getEntities({ location: originLoc, maxDistance: scanRadius }); } catch { continue; }

      const descriptors = [];
      const entById = new Map();
      for (const ent of nearby) {
        if (!ent || ent.isValid === false || !ent.id) continue;
        entById.set(ent.id, ent);
        let isTamed = false;
        let ownerPlayerId = null;
        try {
          const tameable = ent.getComponent("minecraft:tameable");
          if (tameable?.isTamed) {
            isTamed = true;
            if (tameable.tamedToPlayerId) {
              ownerPlayerId = playerById.get(tameable.tamedToPlayerId) || "__offline_owner__";
            }
          }
        } catch {}
        descriptors.push({
          id: ent.id,
          typeId: ent.typeId,
          location: ent.location,
          dimensionId: portal.dimensionId || "minecraft:overworld",
          isTamed,
          isOwned: isTamed,
          ownerPlayerId
        });
      }

      const ready = modeBDwellTracker.updateAndGetReady(descriptors, portal, {
        nowMs,
        experimentalFeatures: experimentalFeaturesCached,
        policy: entityTransferPolicyCached,
        onlinePlayerIds
      });
      if (!ready.length) continue;

      const portalKey = portal.portalId || `${portal.dimensionId || "dim"}:${portal.originX},${portal.originY},${portal.originZ}`;
      const maxBatch = Math.min(ENTITY_MAX_BATCH_SIZE, Number(entityTransferPolicyCached.maxBatchSize) || ENTITY_MAX_BATCH_SIZE);
      const stagedItems = [];
      const validEntities = [];
      const seenEntityIds = new Set();
      const opId = `modeB:${portalKey.slice(0, 12)}:${nowMs}`;

      for (const desc of ready) {
        if (stagedItems.length >= maxBatch) break;
        if (seenEntityIds.has(desc.id)) continue;
        const ent = entById.get(desc.id);
        if (!ent || ent.isValid === false) continue;

        let passengers = [];
        try {
          const rideable = ent.getComponent("minecraft:rideable");
          if (rideable && typeof rideable.getRiders === "function") {
            const riders = rideable.getRiders();
            if (Array.isArray(riders)) passengers = riders.filter(r => r && r.isValid !== false);
          }
        } catch {}

        if (isCompositeVehicleType(ent.typeId) || passengers.length > 0) {
          const vehicleRaw = {
            id: ent.id,
            ...serializeEntityCompanion(ent, desc.isTamed),
            isTamed: desc.isTamed,
            isOwned: desc.isOwned,
            ownerPlayerId: desc.ownerPlayerId
          };
          const passengersRaw = passengers.map(r => {
            let rIsTamed = false;
            let rOwnerPlayerId = null;
            try {
              const rTameable = r.getComponent("minecraft:tameable");
              if (rTameable?.isTamed || rTameable?.tamedToPlayerId) {
                rIsTamed = rTameable?.isTamed === true;
                rOwnerPlayerId = rTameable?.tamedToPlayerId
                  ? (playerById.get(rTameable.tamedToPlayerId) || "__offline_owner__")
                  : null;
              }
            } catch {}
            return {
              id: r.id,
              ...serializeEntityCompanion(r, rIsTamed),
              isTamed: rIsTamed,
              isOwned: rIsTamed || rOwnerPlayerId != null,
              ownerPlayerId: rOwnerPlayerId
            };
          });
          const group = buildCompositeVehicleGroup(vehicleRaw, passengersRaw, {
            policy: entityTransferPolicyCached,
            maxBatch: maxBatch - stagedItems.length,
            groupId: `${opId}:${stagedItems.length}`
          });
          if (!group.ok) {
            modeBDwellTracker.forgetEntity(portalKey, desc.id);
            continue;
          }
          for (const member of group.members) {
            const mEnt = member.role === "vehicle" ? ent : entById.get(member.sourceId) || passengers.find(r => r.id === member.sourceId);
            if (mEnt && mEnt.id) seenEntityIds.add(mEnt.id);
            stagedItems.push({ operationId: `${opId}:${stagedItems.length}`, entity: member.entity });
            if (mEnt) validEntities.push(mEnt);
          }
          continue;
        }

        if (desc.isTamed || desc.isOwned || desc.ownerPlayerId != null) {
          modeBDwellTracker.forgetEntity(portalKey, desc.id);
          continue;
        }
        const rawMeta = serializeEntityCompanion(ent, false);
        const ser = serializeEntityForTransfer(rawMeta, { policy: entityTransferPolicyCached });
        if (!ser.ok) {
          modeBDwellTracker.forgetEntity(portalKey, desc.id);
          continue;
        }
        seenEntityIds.add(desc.id);
        stagedItems.push({ operationId: `${opId}:${stagedItems.length}`, entity: ser.entity });
        validEntities.push(ent);
      }

      if (!stagedItems.length) continue;

      const stageResp = await apiRequest('/v1/entities/stage', HttpRequestMethod.Post, {
        sourceServerId: currentServerId(),
        targetServerId: portal.targetServerId,
        sourcePortalId: portal.portalId || null,
        transferMode: "unattended",
        ownerPlayerId: null,
        operationId: opId,
        entities: stagedItems
      });
      if (stageResp.status < 200 || stageResp.status >= 300) continue;
      const stageBody = parseBody(stageResp, "Mode B Entity Stage");
      const transferIds = Array.isArray(stageBody?.transfers)
        ? stageBody.transfers.map(t => t.transferId).filter(Boolean)
        : (Array.isArray(stageBody?.transferIds) ? stageBody.transferIds.filter(Boolean) : []);
      if (!transferIds.length) continue;

      entityPendingCommits.set(opId, transferIds);
      savePendingCommits();

      const removed = [];
      const removedTransferIds = [];
      const failedTransferIds = [];
      for (let i = 0; i < validEntities.length; i++) {
        const ent = validEntities[i];
        const tid = transferIds[i];
        try {
          if (ent && ent.isValid !== false) {
            ent.remove();
            removed.push(ent);
            if (tid) removedTransferIds.push(tid);
            modeBDwellTracker.forgetEntity(portalKey, ent.id);
          } else if (tid) {
            failedTransferIds.push(tid);
          }
        } catch (rmErr) {
          console.warn(`[FutureBridge Entities] Mode B pre-commit remove error: ${rmErr}`);
          if (tid) failedTransferIds.push(tid);
        }
      }

      if (failedTransferIds.length > 0) {
        await apiRequest('/v1/entities/cancel', HttpRequestMethod.Post, {
          sourceServerId: currentServerId(),
          transferIds: failedTransferIds,
          reason: "remove_failed_before_commit"
        }).catch(() => {});
      }

      if (removedTransferIds.length === 0) {
        entityPendingCommits.delete(opId);
        savePendingCommits();
        continue;
      }

      entityPendingCommits.set(opId, removedTransferIds);
      savePendingCommits();

      const commitResp = await apiRequest('/v1/entities/commit', HttpRequestMethod.Post, {
        sourceServerId: currentServerId(),
        transferIds: removedTransferIds
      });
      if (commitResp.status >= 200 && commitResp.status < 300) {
        entityPendingCommits.delete(opId);
        savePendingCommits();
      }
    }
  } catch (err) {
    console.warn(`[FutureBridge Entities] Mode B scan error: ${err}`);
  } finally {
    modeBScanInFlight = false;
  }
}

async function pollAndSpawnIncomingEntities() {
  // Strictly short-circuit when experimental feature or policy is OFF (zero API calls, zero tick overhead)
  if (experimentalFeaturesCached.entityPortalSync !== true) return;
  if (entityTransferPolicyCached.enabled !== true) return;
  if (!isEnrolled() || entitySpawnPollInFlight) return;

  entitySpawnPollInFlight = true;
  try {
    await drainModeBSpawnQueue();
    const allPlayers = world.getAllPlayers();
    const modeBEnabled = isModeBEntityTransferEnabled(experimentalFeaturesCached, entityTransferPolicyCached);
    if (allPlayers.length === 0 && !modeBEnabled) return;

    const onlinePlayerIds = new Set();
    for (const p of allPlayers) {
      const pid = onboarding.get(p.id)?.playerId;
      if (pid) onlinePlayerIds.add(pid);
    }

    const resp = await apiRequest(`/v1/entities/pending?serverId=${encodeURIComponent(currentServerId())}`, HttpRequestMethod.Get);
    if (resp.status < 200 || resp.status >= 300) return;
    const body = parseBody(resp, "Entities Pending");
    const pending = Array.isArray(body?.transfers) ? body.transfers : [];
    for (const item of pending) {
      const tid = item?.transferId;
      if (!tid) continue;
      if (modeBSpawnQueue.has(tid)) continue;
      if (hasSpawnedTransfer(tid)) {
        await apiRequest('/v1/entities/complete', HttpRequestMethod.Post, {
          targetServerId: currentServerId(),
          transferId: tid,
          deduplicated: true
        }).catch(() => {});
        continue;
      }

      // Stage 3 polish & Stage 5 offline-owner pet hold policy:
      // Check owner presence AHEAD of POST /v1/entities/claim to prevent unnecessary claim -> release churn.
      const presence = evaluateOwnerPresence(item, onlinePlayerIds);
      if (presence.action === "hold_offline_owner") {
        continue;
      }
      if (presence.action === "allow_unattended" && !modeBEnabled) {
        continue;
      }

      const claimResp = await apiRequest('/v1/entities/claim', HttpRequestMethod.Post, {
        targetServerId: currentServerId(),
        transferId: tid
      });
      if (claimResp.status < 200 || claimResp.status >= 300) continue;
      const claimBody = parseBody(claimResp, "Entity Claim");
      const payload = claimBody?.transfer?.payload || claimBody?.payload || item?.payload;
      if (!payload?.typeId) {
        await apiRequest('/v1/entities/quarantine', HttpRequestMethod.Post, {
          targetServerId: currentServerId(),
          transferId: tid,
          reason: "invalid_payload"
        }).catch(() => {});
        continue;
      }

      const owner = presence.hasOwner
        ? world.getAllPlayers().find(p => onboarding.get(p.id)?.playerId === item.ownerPlayerId)
        : null;
      if (presence.hasOwner && !owner) {
        await apiRequest('/v1/entities/release', HttpRequestMethod.Post, {
          targetServerId: currentServerId(),
          transferId: tid
        }).catch(() => {});
        continue;
      }

      const dim = owner ? owner.dimension : (() => {
        const p = cachedPortals.find(cp => cp.active);
        try { return world.getDimension(p?.dimensionId || "minecraft:overworld"); } catch { return null; }
      })();
      if (!dim) {
        await apiRequest('/v1/entities/release', HttpRequestMethod.Post, {
          targetServerId: currentServerId(),
          transferId: tid
        }).catch(() => {});
        continue;
      }
      const portal = cachedPortals.find(p => p.active && p.dimensionId === dim.id);
      const checkLoc = portal
        ? { x: Math.floor(Number(portal.originX || 0)), y: Math.floor(Number(portal.originY || 0)) + 1, z: Math.floor(Number(portal.originZ || 0)) }
        : (owner ? owner.location : null);

      // Stage 5 Hybrid Queue-Until-Loaded (zero permanent tickingareas):
      // Hold claimed entities in the bounded local queue until destination chunk is loaded.
      if (!checkLoc || !isChunkLoadedAt(dim, checkLoc)) {
        const queued = modeBSpawnQueue.enqueue({
          transferId: tid,
          payload,
          ownerPlayerId: item.ownerPlayerId || null,
          portal: portal || null,
          dimensionId: dim.id,
          fallbackLocation: owner ? { x: owner.location.x, y: owner.location.y, z: owner.location.z } : null
        }, Date.now());
        if (queued.evicted?.transferId) {
          await apiRequest('/v1/entities/release', HttpRequestMethod.Post, {
            targetServerId: currentServerId(),
            transferId: queued.evicted.transferId,
            reason: "chunk_queue_full_evicted"
          }).catch(() => {});
        }
        continue;
      }

      const exitPos = portal
        ? findSafeEntityExit(dim, portal, { typeId: payload.typeId })
        : { x: owner.location.x + 1, y: owner.location.y, z: owner.location.z + 1, safe: true };
      if (!exitPos.safe) {
        await apiRequest('/v1/entities/quarantine', HttpRequestMethod.Post, {
          targetServerId: currentServerId(),
          transferId: tid,
          reason: "no_safe_exit"
        }).catch(() => {});
        if (owner) tellRaw(owner, "fb.entity.quarantined", [payload.typeId]);
        continue;
      }
      try {
        applyEntityCompanion(owner || null, dim, { x: exitPos.x - 1, y: exitPos.y, z: exitPos.z - 1 }, payload, 0);
        recordSpawnedTransfer(tid);
        await apiRequest('/v1/entities/complete', HttpRequestMethod.Post, {
          targetServerId: currentServerId(),
          transferId: tid
        }).catch(() => {});
        if (owner) {
          tellRaw(owner, "fb.entity.spawned_ok", [payload.typeId]);
          if (isHorseMountType(payload.typeId)) tellRaw(owner, "fb.entity.horse_caveat");
        }
      } catch (spawnErr) {
        console.warn(`[FutureBridge Entities] Spawn failed (${tid}): ${spawnErr}`);
        await apiRequest('/v1/entities/quarantine', HttpRequestMethod.Post, {
          targetServerId: currentServerId(),
          transferId: tid,
          reason: "spawn_error"
        }).catch(() => {});
        if (owner) tellRaw(owner, "fb.entity.quarantined", [payload.typeId]);
      }
    }
  } catch (err) {
    console.warn(`[FutureBridge Entities] Pending poll error: ${err}`);
  } finally {
    entitySpawnPollInFlight = false;
  }
}

function findPortalAt(dimId, loc) {
  return cachedPortals.find(p => {
    if (!p.active || p.dimensionId !== dimId) return false;
    const width = normalizePortalWidth(p.width);
    const height = normalizePortalHeight(p.height);
    const inY = loc.y >= p.originY && loc.y <= p.originY + height - 1;
    if (p.axis === "x") return inY && Math.abs(loc.z - p.originZ) <= 1.2 && loc.x >= p.originX && loc.x <= p.originX + width - 1;
    return inY && Math.abs(loc.x - p.originX) <= 1.2 && loc.z >= p.originZ && loc.z <= p.originZ + width - 1;
  });
}

// 5-second hotbar countdown while standing inside an active FutureBridge Portal, with anti-loop arrival grace.
system.runInterval(() => {
  if (isBridgeUnconfiguredOrRevoked()) {
    for (const player of world.getAllPlayers()) {
      let block;
      try { block = player.dimension.getBlock(player.location); } catch { continue; }
      if (isPortalBlock(block)) clearConnectedPortalBlocks(player.dimension, player.location);
    }
    return;
  }
  if (!isEnrolled()) return;
  const now = Date.now();
  for (const player of world.getAllPlayers()) {
    if (portalTransferring.has(player.id)) continue;
    // Block players in Visitor Mode (unconsented, frozen PPI, or frozen PCD) from using portals.
    if (visitorModeApplies(player)) {
      if (portalCountdowns.has(player.id)) {
        portalCountdowns.delete(player.id);
        try { player.removeEffect?.("minecraft:nausea"); } catch {}
      }
      continue;
    }
    let block;
    try { block = player.dimension.getBlock(player.location); } catch { continue; }
    if (!isPortalBlock(block)) {
      if (portalCountdowns.has(player.id)) {
        portalCountdowns.delete(player.id);
        try { player.onScreenDisplay.setActionBar(""); } catch {}
        try { player.removeEffect?.("minecraft:nausea"); } catch {}
      }
      portalMustExit.delete(player.id);
      try { if (player.getDynamicProperty(PORTAL_MUST_EXIT_KEY) === true) player.setDynamicProperty(PORTAL_MUST_EXIT_KEY, false); } catch {}
      continue;
    }
    // Never bounce a player immediately upon arrival or until they exit the portal once.
    const persistedMustExit = (() => { try { return player.getDynamicProperty(PORTAL_MUST_EXIT_KEY) === true; } catch { return false; } })();
    if (portalMustExit.has(player.id) || persistedMustExit || now < (portalArrivalGrace.get(player.id) || 0)) continue;
    if (now < (portalCooldowns.get(player.id) || 0)) continue;

    const matched = findPortalAt(player.dimension.id, player.location);
    if (!matched) {
      if (!portalsEnabledCached) clearConnectedPortalBlocks(player.dimension, player.location);
      else reconcilePortalsForLoadedChunks();
      continue;
    }
    const portalKey = `${matched.dimensionId}:${matched.originX},${matched.originY},${matched.originZ}`;
    let entry = portalCountdowns.get(player.id);
    if (!entry || entry.portalKey !== portalKey) {
      entry = { startedAt: now, portalKey, targetServerId: matched.targetServerId, lastSec: 6 };
      portalCountdowns.set(player.id, entry);
      try { player.addEffect("minecraft:nausea", 160, { amplifier: 0, showParticles: false }); } catch {}
    }
    try {
      const pl = player.location;
      player.dimension.spawnParticle("minecraft:portal_reverse_particle", {
        x: pl.x + (Math.random() - 0.5) * 1.2,
        y: pl.y + Math.random() * 1.8,
        z: pl.z + (Math.random() - 0.5) * 1.2
      });
    } catch {}
    const elapsed = now - entry.startedAt;
    const remainingSec = Math.max(0, Math.ceil((PORTAL_COUNTDOWN_MS - elapsed) / 1000));
    if (remainingSec > 0) {
      if (remainingSec !== entry.lastSec) {
        entry.lastSec = remainingSec;
        actionBarRaw(player, "fb.portal.countdown", [entry.targetServerId || "server", remainingSec]);
      }
      continue;
    }

    // Countdown reached 0 — execute atomic, deduplicated F-Sync BEFORE transferring!
    portalCountdowns.delete(player.id);
    portalCooldowns.set(player.id, now + 15000);
    portalTransferring.add(player.id);
    localOperations.add(player.id);
    void (async () => {
      try {
        const lookRes = await apiRequest('/v1/portals/lookup', HttpRequestMethod.Post, {
          serverId: currentServerId(), dimensionId: matched.dimensionId,
          originX: matched.originX, originY: matched.originY, originZ: matched.originZ
        });
        if (lookRes.status < 200 || lookRes.status >= 300) {
          tellRaw(player, "fb.portal.inactive");
          return;
        }
        const info = parseBody(lookRes, "Portal Lookup");
        if (info.flowBlocked) {
          tellRaw(player, "fb.portal.flow_blocked");
          return;
        }
        let target = info.targetServer;
        if (!info.active || !target?.transferHost || !target?.transferPort) {
          tellRaw(player, "fb.portal.partner_unavailable", [target?.serverName || target?.serverId || "unknown"]);
          return;
        }
        // Send players straight to the target server immediately — providers like Exaroton
        // auto-start on connect and place the player in their built-in waiting lobby.
        // Fire /v1/portals/wake non-blocking in case an optional wake webhook is configured.
        if (target.status === "offline" || target.status === "starting" || target.status === "registered") {
          tellRaw(player, "fb.portal.starting", [target.serverName || target.serverId]);
          void apiRequest('/v1/portals/wake', HttpRequestMethod.Post, {
            serverId: currentServerId(),
            targetServerId: target.serverId
          }).catch(() => {});
        }
        const session = onboarding.get(player.id);
        if (session?.consented && session?.playerId && (forceAutoIfSyncCached || autoIfSyncState.get(player.id) !== false)) {
          // Sync with silent top-right blinking indicator (no chat clutter).
          const synced = await storePlayerData(player, session, { syncOrigin: "fsync" });
          if (!synced) {
            tellRaw(player, "fb.portal.transfer_cancelled_sync");
            return;
          }
        }
        // Queue destination portal coordinates regardless of Auto IF-Sync setting so players always arrive inside the portal.
        if (session?.playerId) {
          try {
            await apiRequest('/v1/portals/arrival', HttpRequestMethod.Post, {
              serverId: currentServerId(),
              playerId: session.playerId,
              targetServerId: target.serverId
            });
          } catch (arrErr) {
            console.warn(`[FutureBridge Portal] Could not queue arrival portal coords: ${arrErr}`);
          }
        }
        if (visitorModeApplies(player)) {
          tellRaw(player, "fb.ui.visitor_mode");
          return;
        }
        // Mode A accompanied entity portal transfer (strictly gated by experimentalFeatures.entityPortalSync + policy.enabled)
        if (isEntityTransferFeatureEnabled(experimentalFeaturesCached, entityTransferPolicyCached) && session?.consented && session?.playerId) {
          try {
            await stageAndCommitAccompaniedEntities(player, session, matched, target.serverId);
          } catch (entErr) {
            console.warn(`[FutureBridge Entities] Mode A transfer error: ${entErr}`);
          }
        }
        portalMustExit.add(player.id);
        try { player.setDynamicProperty(PORTAL_MUST_EXIT_KEY, true); } catch {}
        unmountPlayerSafely(player);
        broadcastRaw("fb.portal.teleported_to", [player.nameTag || player.name, target.serverName || target.serverId]);
        transferPlayer(player, { hostname: target.transferHost, port: Number(target.transferPort) });
      } catch (error) {
        tellRaw(player, "fb.portal.transfer_failed");
        console.warn(`[FutureBridge Portal] Transfer failed: ${error}`);
      } finally {
        portalTransferring.delete(player.id);
        localOperations.delete(player.id);
      }
    })();
  }
}, 10);
// Ambient portal particles around active loaded portals (only when a player is nearby).
system.runInterval(() => {
  if (!isEnrolled() || !cachedPortals.length) return;
  const players = world.getAllPlayers();
  if (!players.length) return;
  for (const p of cachedPortals) {
    if (!p.active) continue;
    let dim;
    try { dim = world.getDimension(p.dimensionId); } catch { continue; }
    const width = normalizePortalWidth(p.width);
    const height = normalizePortalHeight(p.height);
    const cx = p.originX + (p.axis === "x" ? width / 2.0 : 0.5);
    const cz = p.originZ + (p.axis === "z" ? width / 2.0 : 0.5);
    const cy = p.originY + height / 2.0;
    const near = players.some(pl => pl.dimension.id === p.dimensionId && Math.abs(pl.location.x - cx) < 20 + width / 2 && Math.abs(pl.location.z - cz) < 20 + width / 2 && Math.abs(pl.location.y - cy) < 16 + height / 2);
    if (!near) continue;
    for (let i = 0; i < 4; i++) {
      const px = p.axis === "x" ? p.originX + 1 + Math.random() * (width - 2) : p.originX + Math.random();
      const pz = p.axis === "z" ? p.originZ + 1 + Math.random() * (width - 2) : p.originZ + Math.random();
      const py = p.originY + 1 + Math.random() * (height - 2);
      try { dim.spawnParticle("minecraft:portal_reverse_particle", { x: px, y: py, z: pz }); } catch {}
    }
  }
}, 12);

// Cross-Server Messaging relay (uses beforeEvents.chatSend OR afterEvents.chatSend, plus /futurebridge:xchat fallback).
async function sendCrossChat(player, message, { kind = "chat", deathKey = null, deathArgs = [] } = {}) {
  const session = onboarding.get(player.id);
  if (!isEnrolled() || !session?.consented || !session?.playerId) {
    if (kind === "chat") tellRaw(player, "fb.consent.required");
    return;
  }
  if (kind === "chat" && crossMessagingState.get(player.id) === false) {
    tellRaw(player, "fb.msg.xmsg_disabled");
    return;
  }
  const clean = String(message || "").trim();
  if (!clean) return;
  try {
    lastChatActivityMs = Date.now();
    const res = await apiRequest('/v1/chat/send', HttpRequestMethod.Post, {
      serverId: currentServerId(),
      playerId: session.playerId,
      senderDisplay: (player.nameTag && player.nameTag !== player.name) ? player.nameTag : "Player",
      message: clean,
      kind,
      ...(deathKey ? { deathKey, deathArgs } : {})
    });
    if (res.status < 200 || res.status >= 300) {
      console.warn(`[FutureBridge Chat] /v1/chat/send HTTP ${res.status}: ${res.body}`);
    }
  } catch (err) {
    console.warn(`[FutureBridge Chat] /v1/chat/send failed: ${err}`);
  }
}

if (world.beforeEvents?.chatSend) {
  world.beforeEvents.chatSend.subscribe(event => {
    const player = event.sender;
    const message = String(event.message || "").trim();
    if (!player || !message || message.startsWith("/")) return;
    if (crossMessagingState.get(player.id) === false) return;
    system.run(() => { void sendCrossChat(player, message); });
  });
  console.warn("[FutureBridge Chat] Hooked world.beforeEvents.chatSend for automatic cross-server chat.");
} else if (world.afterEvents?.chatSend) {
  world.afterEvents.chatSend.subscribe(event => {
    const player = event.sender;
    const message = String(event.message || "").trim();
    if (!player || !message || message.startsWith("/")) return;
    if (crossMessagingState.get(player.id) === false) return;
    void sendCrossChat(player, message);
  });
  console.warn("[FutureBridge Chat] Hooked world.afterEvents.chatSend for automatic cross-server chat.");
} else {
  console.warn("[FutureBridge Chat] Neither beforeEvents.chatSend nor afterEvents.chatSend is exposed by this Bedrock runtime; automatic cross-server chat is inactive.");
}

// Broadcast death messages across linked servers + trigger Home Server death respawn when configured.
if (world.afterEvents?.entityDie) {
  world.afterEvents.entityDie.subscribe(event => {
    const dead = event.deadEntity;
    if (!dead || dead.typeId !== "minecraft:player") return;
    const session = onboarding.get(dead.id);
    if (!isEnrolled() || !session?.consented || !session?.playerId) return;
    const killer = event.damageSource?.damagingEntity;
    const killerName = killer ? (killer.nameTag || killer.typeId.replace(/^minecraft:/, "")) : "";
    const rawCause = String(event.damageSource?.cause || "").toLowerCase();
    const display = dead.nameTag || "Player";
    const CAUSE_KEYS = {
      fall: "fb.death.died_fall",
      fire: "fb.death.died_fire",
      firetick: "fb.death.died_fire",
      lava: "fb.death.died_lava",
      drowning: "fb.death.died_drowning",
      suffocation: "fb.death.died_suffocation",
      void: "fb.death.died_void",
      starve: "fb.death.died_starve",
      blockexplosion: "fb.death.died_explosion",
      entityexplosion: "fb.death.died_explosion",
      projectile: "fb.death.died_projectile",
      magic: "fb.death.died_magic",
      wither: "fb.death.died_wither",
      lightning: "fb.death.died_lightning",
      anvil: "fb.death.died_anvil"
    };
    let deathKey, deathArgs, deathMsg;
    if (killerName) {
      deathKey = "fb.death.slain_by";
      deathArgs = [display, killerName];
      deathMsg = `${display} was slain by ${killerName}`;
    } else if (CAUSE_KEYS[rawCause]) {
      deathKey = CAUSE_KEYS[rawCause];
      deathArgs = [display];
      deathMsg = `${display} died (${rawCause})`;
    } else {
      deathKey = "fb.death.died_generic";
      deathArgs = [display];
      deathMsg = `${display} died`;
    }
    void sendCrossChat(dead, deathMsg, { kind: "death", deathKey, deathArgs });

    if (homeRespawnEnabledCached && homeServerCached && homeServerCached.serverId !== currentServerId() && homeServerCached.transferHost && homeServerCached.transferPort) {
      pendingDeathTransfers.add(dead.id);
      void (async () => {
        try {
          const qr = await apiRequest('/v1/player/home-respawn/queue', HttpRequestMethod.Post, {
            serverId: currentServerId(), playerId: session.playerId
          });
          if (qr.status >= 200 && qr.status < 300) {
            const qb = parseBody(qr, "Home Respawn Queue");
            if (qb.queued && qb.homeServer) {
              tellRaw(dead, "fb.death.respawn_home", [qb.homeServer.serverName || qb.homeServer.serverId]);
            } else {
              pendingDeathTransfers.delete(dead.id);
            }
          } else {
            pendingDeathTransfers.delete(dead.id);
          }
        } catch { pendingDeathTransfers.delete(dead.id); }
      })();
    }
  });
}

// Complete Home Server transfer when the dead player clicks Respawn (initialSpawn === false).
world.afterEvents.playerSpawn.subscribe(event => {
  if (event.initialSpawn) return;
  const player = event.player;
  if (!pendingDeathTransfers.has(player.id)) return;
  pendingDeathTransfers.delete(player.id);
  const home = homeServerCached;
  if (!homeRespawnEnabledCached || !home || home.serverId === currentServerId() || !home.transferHost || !home.transferPort) return;
  system.runTimeout(() => {
    void (async () => {
      if (!isPlayerValid(player)) return;
      const session = onboarding.get(player.id);
      portalTransferring.add(player.id);
      localOperations.add(player.id);
      try {
        unmountPlayerSafely(player);
        if (session?.consented && session?.playerId && (forceAutoIfSyncCached || autoIfSyncState.get(player.id) !== false)) {
          await storePlayerData(player, session, { syncOrigin: "fsync" });
        }
        broadcastRaw("fb.portal.teleported_to", [player.nameTag || player.name, home.serverName || home.serverId]);
        transferPlayer(player, { hostname: home.transferHost, port: Number(home.transferPort) });
      } finally {
        portalTransferring.delete(player.id);
        localOperations.delete(player.id);
      }
    })();
  }, 15);
});

// Zero-idle adaptive cross-chat poll (outbound is event-based; Bedrock script-net has no inbound push/WebSocket).
// Skips completely when 0 players online; 2s active -> 5s quiet (>30s) -> 10s idle (>2m).
function scheduleChatPoll() {
  const quietMs = Date.now() - lastChatActivityMs;
  const delayTicks = quietMs < 30000 ? 40 : (quietMs < 120000 ? 100 : 200);
  system.runTimeout(() => {
    void (async () => {
      try {
        if (isEnrolled() && world.getAllPlayers().length > 0) {
          const res = await apiRequest(`/v1/chat/poll?serverId=${encodeURIComponent(currentServerId())}&afterId=${chatCursor}`, HttpRequestMethod.Get);
          if (res.status >= 200 && res.status < 300) {
            const body = parseBody(res, "Cross-Chat Poll");
            if (!chatCursorInitialized) {
              chatCursorInitialized = true;
              chatCursor = Number(body.lastId || 0);
            } else {
              const msgs = Array.isArray(body.messages) ? body.messages : [];
              if (msgs.length) lastChatActivityMs = Date.now();
              for (const m of msgs) {
                if (m.kind === "death") {
                  if (m.deathKey) {
                    world.sendMessage({ rawtext: [{ text: `§8[§b${m.sourceServerId}§8] §c☠ ` }, rawTrans(m.deathKey, Array.isArray(m.deathArgs) ? m.deathArgs : [])] });
                  } else {
                    world.sendMessage(`§8[§b${m.sourceServerId}§8] §c☠ ${m.message}`);
                  }
                } else if (m.kind === "broadcast") {
                  const tagKey = m.targetServerId === "*" ? "fb.board.global" : "fb.board.local";
                  const titlePart = m.title ? `§l${m.title}:§r ` : "";
                  world.sendMessage({ rawtext: [rawTrans(tagKey), { text: `${titlePart}§f${m.message}` }] });
                } else if (m.kind === "private") {
                  const titlePart = m.title ? `§l${m.title}:§r ` : "";
                  for (const pl of world.getAllPlayers()) {
                    if (onboarding.get(pl.id)?.playerId === m.targetPlayerId) {
                      pl.sendMessage({ rawtext: [rawTrans("fb.board.private"), { text: `${titlePart}§f${m.message}` }] });
                    }
                  }
                } else {
                  world.sendMessage(`§8[§b${m.sourceServerId}§8] §f${m.senderDisplay}§7: ${m.message}`);
                }
              }
              if (Number(body.lastId || 0) > chatCursor) chatCursor = Number(body.lastId);
            }
          }
        }
      } catch {}
      scheduleChatPoll();
    })();
  }, delayTicks);
}
scheduleChatPoll();

registerVisitorRestrictions();

// Keep a subtle localized action-bar indicator + entity-damage & outgoing-attack shield active while visitor restrictions apply.
system.runInterval(() => {
  for (const player of world.getAllPlayers()) {
    if (visitorModeApplies(player)) {
      actionBarRaw(player, "fb.ui.visitor_mode");
      try {
        player.addEffect("minecraft:resistance", 60, { amplifier: 4, showParticles: false });
        player.addEffect("minecraft:weakness", 60, { amplifier: 255, showParticles: false });
        if (!player.hasTag("fb_visitor_shield")) player.addTag("fb_visitor_shield");
      } catch {}
    } else {
      try {
        if (player.hasTag("fb_visitor_shield")) {
          player.removeTag("fb_visitor_shield");
          player.removeEffect?.("minecraft:resistance");
          player.removeEffect?.("minecraft:weakness");
        }
      } catch {}
    }
  }
}, 20);

system.beforeEvents.startup.subscribe(event => {
  const registry = event.customCommandRegistry;
  registry.registerCommand({ name: "futurebridge:version", description: "Show the installed FutureBridge add-on version", permissionLevel: CommandPermissionLevel.Any }, origin => {
    const player = getPlayerFromOrigin(origin);
    const message = `FutureBridge ${ADDON_VERSION} (manifest ${MANIFEST_VERSION}).`;
    console.warn(`[FutureBridge] Version command invoked; add-on=${ADDON_VERSION}; source=${origin.sourceType}`);
    if (player) { system.run(() => tell(player, message)); return { status: CustomCommandStatus.Success }; }
    return commandResult(message);
  });
  registry.registerCommand({ name: "futurebridge:help", description: "Show FutureBridge commands", permissionLevel: CommandPermissionLevel.Any }, origin => {
    const player = getPlayerFromOrigin(origin);
    const message = `FutureBridge ${ADDON_VERSION}. Commands: /futurebridge:version, /futurebridge:help, /pen, /sten (operator), /ctp (operator), /futurebridge:setup (operator), /futurebridge:consent, /futurebridge:store, /futurebridge:restore.`;
    if (player) { system.run(() => tell(player, message)); return { status: CustomCommandStatus.Success }; }
    return commandResult(message);
  });
  registry.registerCommand({
    name: "futurebridge:ctp",
    description: "Cross-server teleport (/ctp <victim> <dest|x y z> [server|@h|@d])",
    permissionLevel: CommandPermissionLevel.GameDirectors,
    ...(CustomCommandParamType?.String ? {
      optionalParameters: [
        { name: "arg1", type: CustomCommandParamType.String },
        { name: "arg2", type: CustomCommandParamType.String },
        { name: "arg3", type: CustomCommandParamType.String },
        { name: "arg4", type: CustomCommandParamType.String },
        { name: "arg5", type: CustomCommandParamType.String }
      ]
    } : {})
  }, (origin, arg1, arg2, arg3, arg4, arg5) => {
    const player = getPlayerFromOrigin(origin);
    if (!player) return commandResult("This command must be invoked by an operator in-world.", false);
    const rawArgs = [arg1, arg2, arg3, arg4, arg5].filter(v => v !== undefined && v !== null && String(v).trim() !== "");
    system.run(async () => {
      try {
        let tokens = rawArgs.map(v => String(v).trim());
        if (!tokens.length) {
          const mf = await new ModalFormData()
            .title("Cross-Server Teleport (/ctp)")
            .textField("Arguments (victim dest [server|@h|@d])", "@s 0 80 0 SurvivalServer", { defaultValue: "" })
            .show(player);
          if (mf.canceled || !Array.isArray(mf.formValues)) return;
          tokens = String(mf.formValues[0] || "").trim().split(/\s+/).filter(Boolean);
        }
        const parsed = parseCtpArgs(tokens);
        if (!parsed) { tellRaw(player, "fb.ctp.usage"); return; }
        const victims = resolveLocalPlayers(parsed.victimToken, player, world.getAllPlayers());
        if (!victims.length) { tellRaw(player, "fb.ctp.err", ["No matching online victim"]); return; }

        const isCross = !!(parsed.serverToken || parsed.connectionFlag);
        if (!isCross) {
          if (parsed.destType === "coords") {
            for (const v of victims) {
              const loc = {
                x: resolveCoordToken(parsed.coordTokens[0], v.location.x),
                y: resolveCoordToken(parsed.coordTokens[1], v.location.y),
                z: resolveCoordToken(parsed.coordTokens[2], v.location.z)
              };
              v.teleport(loc, { dimension: v.dimension });
            }
          } else {
            const destP = resolveLocalPlayers(parsed.destTargetToken, player, world.getAllPlayers())[0];
            if (!destP) { tellRaw(player, "fb.ctp.err", ["Destination player not found locally"]); return; }
            for (const v of victims) v.teleport(destP.location, { dimension: destP.dimension });
          }
          tellRaw(player, "fb.ctp.local", [victims.length]);
          return;
        }

        const targetServer = parsed.connectionFlag === "@h" ? "@h" : (parsed.serverToken || "");
        const arrivalMode = parsed.destType === "coords" ? "coords" : (parsed.connectionFlag === "@h" ? "home" : (parsed.connectionFlag === "@d" ? "portal" : "player"));
        for (const v of victims) {
          const vs = onboarding.get(v.id);
          if (!vs?.playerId) continue;
          const payload = {
            serverId: currentServerId(),
            playerId: vs.playerId,
            targetServer,
            arrivalMode,
            dimensionId: v.dimension.id,
            ...(parsed.destType === "coords" ? {
              x: resolveCoordToken(parsed.coordTokens[0], v.location.x),
              y: resolveCoordToken(parsed.coordTokens[1], v.location.y),
              z: resolveCoordToken(parsed.coordTokens[2], v.location.z)
            } : {}),
            ...(arrivalMode === "player" ? { targetPlayerName: parsed.destTargetToken } : {})
          };
          const cr = await apiRequest('/v1/ctp/request', HttpRequestMethod.Post, payload);
          const cb = parseBody(cr, "CTP Request");
          if (cr.status < 200 || cr.status >= 300 || !cb.targetServer) {
            tellRaw(player, "fb.ctp.err", [cb.message || cb.error || `HTTP ${cr.status}`]);
            continue;
          }
          const destSrv = cb.targetServer;
          if (destSrv.serverId === currentServerId()) {
            await consumePortalArrival(v, vs.playerId);
            continue;
          }
          portalTransferring.add(v.id);
          localOperations.add(v.id);
          try {
            unmountPlayerSafely(v);
            if (vs.consented && (forceAutoIfSyncCached || autoIfSyncState.get(v.id) !== false)) {
              await storePlayerData(v, vs, { syncOrigin: "fsync" });
            }
            tellRaw(player, "fb.ctp.sent", [v.nameTag || v.name, destSrv.serverName || destSrv.serverId]);
            broadcastRaw("fb.portal.teleported_to", [v.nameTag || v.name, destSrv.serverName || destSrv.serverId]);
            transferPlayer(v, { hostname: destSrv.transferHost, port: Number(destSrv.transferPort) });
          } finally {
            portalTransferring.delete(v.id);
            localOperations.delete(v.id);
          }
        }
      } catch (err) {
        tellRaw(player, "fb.ctp.err", [String(err?.message || err).slice(0, 80)]);
      }
    });
    return { status: CustomCommandStatus.Success };
  });
  registry.registerCommand({ name: "futurebridge:sten", description: "Open the operator SPI/STEN dashboard", permissionLevel: CommandPermissionLevel.GameDirectors }, origin => {
    const player = getPlayerFromOrigin(origin);
    if (!player) return commandResult("This command must be invoked by an operator in-world.", false);
    system.run(() => { tellRaw(player, "fb.sten.opening"); void openStenDashboard(player); });
    return { status: CustomCommandStatus.Success };
  });
  registry.registerCommand({ name: "futurebridge:pen", description: "Open your FutureBridge identity, privacy, and Cloud dashboard", permissionLevel: CommandPermissionLevel.Any }, origin => {
    const player = getPlayerFromOrigin(origin);
    if (!player) return commandResult("This command must be invoked by a player in-world.", false);
    system.run(() => { tellRaw(player, "fb.pen.opening"); void openPenDashboard(player); });
    return { status: CustomCommandStatus.Success };
  });
  registry.registerCommand({ name: "futurebridge:setup", description: "Configure and enroll this server with the FutureBridge API", permissionLevel: CommandPermissionLevel.GameDirectors }, origin => {
    const player = getPlayerFromOrigin(origin);
    if (!player) return commandResult("FutureBridge setup must be invoked by an operator in-world.", false);
    system.run(async () => {
      try {
        const modeForm = new ActionFormData()
          .title("FutureBridge SPI Setup")
          .body("Choose how to connect this Minecraft server to your FutureBridge API:\n\n• S-to-A Setup: Send a request from this server (auto-approves if allowlisted, otherwise 5-min approval in Web Dashboard -> SPI -> Requests).\n\n• A-to-S Setup: Paste an Enrollment Token pre-created in the Web Dashboard (no expiry; token is deleted after use).")
          .button("S-to-A Setup\n(Server to API)")
          .button("A-to-S Setup\n(API to Server)")
          .button("Cancel");
        const modeRes = await modeForm.show(player);
        if (modeRes.canceled || modeRes.selection === 2) {
          tell(player, "SPI setup cancelled; existing saved configuration was left unchanged.");
          return;
        }
        if (modeRes.selection === 0) {
          const form = new ModalFormData()
            .title("S-to-A SPI Setup")
            .textField("API base URL (example: https://fb.dynamintworks.com)", "https://fb.dynamintworks.com", { defaultValue: bridgeConfig?.apiUrl || "" })
            .textField("Stable server ID (example: HubServer)", "HubServer", { defaultValue: bridgeConfig?.serverId || "" })
            .textField("Server display name", "HubServer", { defaultValue: bridgeConfig?.serverName || "" })
            .textField("Server provider (optional)", "exaroton / pterodactyl / self-hosted", { defaultValue: bridgeConfig?.serverProvider || "" })
            .textField("Minecraft version (optional)", "1.26.71.1", { defaultValue: bridgeConfig?.mcVersion || "" })
            .toggle("Set as Home Server? (only 1 allowed)", { defaultValue: false });
          const result = await form.show(player);
          if (result.canceled || !Array.isArray(result.formValues)) { tell(player, "SPI setup cancelled."); return; }
          await setupBridgeSToA(player, result.formValues);
          return;
        }
        if (modeRes.selection === 1) {
          const form = new ModalFormData()
            .title("A-to-S SPI Setup")
            .textField("API base URL (example: https://fb.dynamintworks.com)", "https://fb.dynamintworks.com", { defaultValue: bridgeConfig?.apiUrl || "" })
            .textField("Enrollment Token (from SPI -> Requests)", "FB-SPI-XXXXXXXXXXXX", { defaultValue: "" });
          const result = await form.show(player);
          if (result.canceled || !Array.isArray(result.formValues)) { tell(player, "SPI setup cancelled."); return; }
          await setupBridgeAToS(player, result.formValues);
          return;
        }
      } catch (error) {
        tell(player, "Could not open SPI setup. Check server logs.");
        console.warn(`[FutureBridge SPI] Setup form failed: ${error}`);
      }
    });
    return { status: CustomCommandStatus.Success };
  });
  registry.registerCommand({ name: "futurebridge:consent", description: "Review or accept FutureBridge mandatory consent", permissionLevel: CommandPermissionLevel.Any }, origin => {
    const player=getPlayerFromOrigin(origin);
    if(!player) return commandResult('This command must be invoked by a player in-world.',false);
    system.run(()=>{ tellRaw(player, "fb.consent.checking"); onboarding.delete(player.id); void refreshOnboarding(player,true); });
    return { status: CustomCommandStatus.Success };
  });
  registry.registerCommand({ name: "futurebridge:store", description: "Store inventory and equipment in Player Cloud Data", permissionLevel: CommandPermissionLevel.Any }, origin => {
    const player = getPlayerFromOrigin(origin);
    if (!player) return commandResult("FutureBridge store must be invoked by a player in-world.", false);
    if (forceAutoIfSyncCached && !isOperator(player)) { system.run(() => tellRaw(player, "fb.msg.manual_store_disabled")); return { status: CustomCommandStatus.Failure }; }
    if(localOperations.has(player.id)) return commandResult('A FutureBridge operation is already running.',false);
    localOperations.add(player.id);
    system.run(()=>{ tellRaw(player, "fb.store.checking"); void (async()=>{ let session; try { session=await beginPcdCommand(player,'store'); if(!session)return; await storePlayerData(player,session); } catch(error) { tellRaw(player,'fb.msg.store_failed'); console.warn(`[FutureBridge] Store gate failed ${logPlayerRef(player, session)}: ${error}`); } finally { if(session) await finishPcdCommand(session); localOperations.delete(player.id); } })(); });
    return { status: CustomCommandStatus.Success };
  });
  registry.registerCommand({ name: "futurebridge:restore", description: "Restore available entries from Player Cloud Data", permissionLevel: CommandPermissionLevel.Any }, origin => {
    const player = getPlayerFromOrigin(origin);
    if (!player) return commandResult("FutureBridge restore must be invoked by a player in-world.", false);
    if (forceAutoIfSyncCached && !isOperator(player)) { system.run(() => tellRaw(player, "fb.msg.manual_restore_disabled")); return { status: CustomCommandStatus.Failure }; }
    if(localOperations.has(player.id)) return commandResult('A FutureBridge operation is already running.',false);
    localOperations.add(player.id);
    system.run(()=>{ tellRaw(player, "fb.restore.checking"); void (async()=>{ let session; try { session=await beginPcdCommand(player,'restore'); if(!session)return; await restoreCloudChest(player,session); } catch(error) { tellRaw(player,'fb.msg.restore_failed'); console.warn(`[FutureBridge] Restore gate failed ${logPlayerRef(player, session)}: ${error}`); } finally { if(session) await finishPcdCommand(session); localOperations.delete(player.id); } })(); });
    return { status: CustomCommandStatus.Success };
  });
  console.warn(`[FutureBridge] Commands registered for add-on ${ADDON_VERSION}.`);
});

// Dynamic properties are unavailable during early script execution. Load them on a later tick.
system.runTimeout(() => {
  bridgeConfig = loadBridgeConfig();
  loadKnownPortals();
  loadEntityJournals();
  if (!bridgeConfig) clearAllKnownPortals({ clearCache: true });
  console.warn(`[FutureBridge SPI] Startup config loaded: ${bridgeConfig ? `serverId=${bridgeConfig.serverId}` : "unconfigured"}.`);
}, 1);
const customPcdBridge = createCustomPcdBridge({
  system,
  world,
  ScriptEventSource,
  apiRequest,
  HttpRequestMethod,
  isEnrolled,
  currentServerId,
  logPlayerRef,
  isFeatureEnabled: () => experimentalFeaturesCached.customPcdEntries === true,
  isPlayerValid,
  visitorModeApplies,
  invalidateConsent
});
system.runTimeout(() => { void verifyEnrollment(); }, 40);
// Fast local chunk-load portal reconciliation (5s interval, zero API calls; turns off deregistered/stale portals as chunks load).
system.runInterval(() => {
  if (world.getAllPlayers().length === 0) return;
  if (isBridgeUnconfiguredOrRevoked()) {
    if (pendingPortalClears.size > 0 || knownPortals.size > 0 || cachedPortals.length > 0) {
      clearAllKnownPortals({ clearCache: true });
    }
    return;
  }
  if (isEnrolled() && (unreconciledPortalSync || pendingPortalClears.size > 0)) {
    reconcilePortalsForLoadedChunks();
  }
}, 100);
// Zero-idle portal sync (60s safety interval; also triggers immediately when heartbeat reports a new portalVersion).
system.runInterval(() => {
  if (world.getAllPlayers().length === 0) return;
  if (isBridgeUnconfiguredOrRevoked() || isEnrolled()) void syncPortalStates();
}, 1200);
system.runInterval(() => { if (bridgeConfig?.apiUrl && bridgeConfig?.serverId && bridgeConfig?.serverToken) { void verifyEnrollment(); } }, 100);
// Experimental Mode A/B incoming entity spawn polling — strictly short-circuited when feature flag is OFF (FB122926-0431).
system.runInterval(() => {
  if (experimentalFeaturesCached.entityPortalSync !== true) return;
  if (entityTransferPolicyCached.enabled !== true) return;
  void pollAndSpawnIncomingEntities();
}, 100);
// Experimental Stage 5 Mode B unattended/wild mob 3.0s dwell scanner — strictly short-circuited unless entityPortalSync && mode === "all_allowed".
system.runInterval(() => {
  if (!isModeBEntityTransferEnabled(experimentalFeaturesCached, entityTransferPolicyCached)) return;
  void scanAndStageModeBEntities();
}, 20);
// Single batched presence heartbeat per server (replaces per-player presence + summary polling!).
system.runInterval(() => {
  if (!isEnrolled()) return;
  const ids = [];
  for (const player of world.getAllPlayers()) {
    const session = onboarding.get(player.id);
    if (session?.consented && session?.playerId) ids.push(session.playerId);
  }
  if (!ids.length) return;
  void apiRequest('/v1/presence/batch', HttpRequestMethod.Post, { serverId: currentServerId(), playerIds: ids })
    .then(r => { if (r.status >= 200 && r.status < 300) { const b = parseBody(r, "Presence batch"); processPendingKicks(b?.pendingKicks); } })
    .catch(() => {});
}, 600);

console.warn(`[FutureBridge] Add-on ${ADDON_VERSION} (manifest ${MANIFEST_VERSION}) loaded. SPI enrollment gates consent and PCD; server credentials persist in world dynamic properties; enrollment token is not persisted.`);
