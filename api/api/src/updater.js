'use strict';

const DEFAULT_REPO = process.env.FB_GITHUB_REPO || 'MintXeido/FutureBridge';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours — lightweight for VPS hosting
const FORCE_COOLDOWN_MS = 60 * 1000;     // At most 1 forced check/min to protect GitHub rate limits

let cachedResult = null;
let lastCheckedMs = 0;
let lastForceMs = 0;

function parseSemver(tag) {
  const m = String(tag || '').trim().match(/^v?(\d+)\.(\d+)\.(\d+)/i);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function compareVersions(current, latest) {
  const a = parseSemver(current);
  const b = parseSemver(latest);
  if (!a || !b) return 0;
  for (let i = 0; i < 3; i++) {
    if (b[i] > a[i]) return 1;  // latest is newer
    if (b[i] < a[i]) return -1; // current is newer
  }
  return 0;
}

function extractAssets(rawAssets) {
  const list = Array.isArray(rawAssets) ? rawAssets : [];
  const apiZip = list.find(a => /FutureBridge-API-.*\.zip$/i.test(a?.name || '')) || null;
  const bpZip = list.find(a => /FutureBridge-Addon-.*\.zip$/i.test(a?.name || '')) || null;
  const rpZip = list.find(a => /FutureBridge-RP-.*\.zip$/i.test(a?.name || '')) || null;
  const checksums = list.find(a => /^(checksums\.txt|SHA256SUMS(\.txt)?)$/i.test(a?.name || '')) || null;
  return {
    apiZip: apiZip ? { name: apiZip.name, url: apiZip.browser_download_url, size: Number(apiZip.size || 0) } : null,
    bpZip: bpZip ? { name: bpZip.name, url: bpZip.browser_download_url, size: Number(bpZip.size || 0) } : null,
    rpZip: rpZip ? { name: rpZip.name, url: rpZip.browser_download_url, size: Number(rpZip.size || 0) } : null,
    checksums: checksums ? { name: checksums.name, url: checksums.browser_download_url, size: Number(checksums.size || 0) } : null
  };
}

function buildUpdateResult({ currentVersion, repo, release, nowMs = Date.now() }) {
  if (!release) {
    return {
      status: 'no_releases',
      repo,
      currentVersion,
      latestVersion: null,
      tagName: null,
      updateAvailable: false,
      releaseUrl: `https://github.com/${repo}/releases`,
      publishedAt: null,
      notes: 'No published GitHub releases found yet.',
      assets: { apiZip: null, bpZip: null, rpZip: null, checksums: null },
      updateCommand: null,
      packUpdateIncluded: false,
      checkedAt: new Date(nowMs).toISOString()
    };
  }
  const tagName = String(release.tag_name || '').trim();
  const latestVersion = tagName.replace(/^v/i, '');
  const updateAvailable = compareVersions(currentVersion, tagName) > 0;
  const assets = extractAssets(release.assets);
  const safeTag = /^v?\d+\.\d+\.\d+(-[a-zA-Z0-9._-]+)?$/.test(tagName) ? tagName : '';
  return {
    status: updateAvailable ? 'update_available' : 'up_to_date',
    repo,
    currentVersion,
    latestVersion: latestVersion || tagName,
    tagName,
    updateAvailable,
    releaseUrl: typeof release.html_url === 'string' ? release.html_url : `https://github.com/${repo}/releases`,
    publishedAt: release.published_at || null,
    notes: String(release.body || '').slice(0, 2000),
    assets,
    checksumAvailable: !!assets.checksums,
    packUpdateIncluded: !!(assets.bpZip || assets.rpZip),
    updateCommand: safeTag ? `sudo /opt/futurebridge/vps/fb-update.sh ${safeTag}` : null,
    checkedAt: new Date(nowMs).toISOString()
  };
}

function getCachedUpdateSummary() {
  if (!cachedResult) return { updateAvailable: false, latestTag: null, status: 'unchecked' };
  return {
    updateAvailable: !!cachedResult.updateAvailable,
    latestTag: cachedResult.tagName || null,
    status: cachedResult.status,
    checkedAt: cachedResult.checkedAt
  };
}

async function checkForUpdates(currentVersion, { force = false, repo = DEFAULT_REPO, fetchImpl = fetch } = {}) {
  const now = Date.now();
  const cacheFresh = cachedResult && (now - lastCheckedMs) < CACHE_TTL_MS;
  if (!force && cacheFresh) return { ...cachedResult, cached: true };
  if (force && cachedResult && (now - lastForceMs) < FORCE_COOLDOWN_MS) {
    return { ...cachedResult, cached: true, cooldownActive: true };
  }
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    return {
      status: 'error',
      repo,
      currentVersion,
      updateAvailable: false,
      error: 'Invalid GitHub repo format',
      checkedAt: new Date(now).toISOString()
    };
  }
  if (force) lastForceMs = now;
  try {
    const resp = await fetchImpl(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `FutureBridge-API/${currentVersion}`
      },
      signal: AbortSignal.timeout(8000)
    });
    if (resp.status === 404) {
      cachedResult = buildUpdateResult({ currentVersion, repo, release: null, nowMs: now });
      lastCheckedMs = now;
      return { ...cachedResult, cached: false };
    }
    if (!resp.ok) {
      return {
        status: 'error',
        repo,
        currentVersion,
        updateAvailable: false,
        error: `GitHub API returned HTTP ${resp.status}`,
        checkedAt: new Date(now).toISOString()
      };
    }
    const release = await resp.json();
    cachedResult = buildUpdateResult({ currentVersion, repo, release, nowMs: now });
    lastCheckedMs = now;
    return { ...cachedResult, cached: false };
  } catch (err) {
    return {
      status: 'error',
      repo,
      currentVersion,
      updateAvailable: false,
      error: err?.message || 'Network error while checking GitHub Releases',
      checkedAt: new Date(now).toISOString()
    };
  }
}

module.exports = {
  parseSemver,
  compareVersions,
  extractAssets,
  buildUpdateResult,
  getCachedUpdateSummary,
  checkForUpdates
};
