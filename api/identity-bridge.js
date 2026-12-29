'use strict';

// DEPRECATED: FutureBridge Add-on 1.121826.313+ initiates onboarding directly via
// authenticated SPI calls (POST /v1/onboarding/observe and GET /v1/onboarding/session).
// Docker log parsing is no longer required for onboarding or identity.
//
// This utility is retained only as an opt-in diagnostic tool for legacy mock testing.
// It never captures, stores, logs, or transmits XUIDs or raw usernames.

console.warn('[FutureBridge Identity Bridge] DEPRECATED: Docker-log onboarding is no longer required.');
console.warn('[FutureBridge Identity Bridge] Update to FutureBridge Add-on 1.121826.313+ and FutureBridge API 0.6.7+.');
console.warn('[FutureBridge Identity Bridge] Exiting without reading XUIDs or usernames. Set FB_LEGACY_LOG_BRIDGE_DISABLED=false only if running a custom diagnostic.');

if (process.env.FB_LEGACY_LOG_BRIDGE_DISABLED !== 'false') {
  process.exit(0);
}

const { spawn } = require('node:child_process');

const API_BASE = (process.env.FB_API_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');
const TOKEN = process.env.IDENTITY_BRIDGE_TOKEN || '';
const CONTAINERS = (process.env.FB_BEDROCK_CONTAINERS || 'futurebridge-server-a,futurebridge-server-b')
  .split(',').map(value => value.trim()).filter(Boolean);
const SERVER_ID_MAP = Object.fromEntries((process.env.FB_BEDROCK_SERVER_MAP || 'futurebridge-server-a=HubServer,futurebridge-server-b=SurvivalServer')
  .split(',').map(pair => pair.trim()).filter(Boolean).map(pair => {
    const split = pair.indexOf('=');
    if (split < 1) throw new Error(`Invalid FB_BEDROCK_SERVER_MAP entry: ${pair}`);
    return [pair.slice(0, split).trim(), pair.slice(split + 1).trim()];
  }));

if (!TOKEN) {
  console.error('[FutureBridge Identity Bridge] IDENTITY_BRIDGE_TOKEN is required.');
  process.exit(1);
}

const seen = new Map();
const OBSERVE_DEDUPE_MS = 3000;

async function observe(name, serverId) {
  const key = `${name.normalize('NFC').trim().toLowerCase()}|${serverId}`;
  const now = Date.now();
  const lastSeen = seen.get(key);
  if (lastSeen && now - lastSeen < OBSERVE_DEDUPE_MS) return;
  seen.set(key, now);
  try {
    const response = await fetch(`${API_BASE}/v1/onboarding/observe`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${TOKEN}`,
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      },
      body: JSON.stringify({ name, serverId })
    });
    if (!response.ok) {
      seen.delete(key);
      console.error(`[FutureBridge Identity Bridge] Observe failed on serverId=${serverId}: HTTP ${response.status}`);
      return;
    }
    console.log(`[FutureBridge Identity Bridge] Onboarding observation forwarded for serverId=${serverId} (username redacted).`);
  } catch (error) {
    seen.delete(key);
    console.error(`[FutureBridge Identity Bridge] API request failed on serverId=${serverId}: ${error.message || error}`);
  }
}

function monitor(container) {
  const serverId = SERVER_ID_MAP[container];
  if (!serverId || !/^[A-Za-z0-9_-]{1,80}$/.test(serverId)) {
    console.error(`[FutureBridge Identity Bridge] No valid stable server ID mapped for container ${container}.`);
    return;
  }
  const child = spawn('docker', ['logs', '--since', '10m', '--follow', '--timestamps', container], { stdio: ['ignore', 'pipe', 'pipe'] });
  const buffers = { stdout: '', stderr: '' };
  const makeConsumer = streamName => chunk => {
    buffers[streamName] += chunk.toString('utf8');
    const lines = buffers[streamName].split(/\r?\n/);
    buffers[streamName] = lines.pop() || '';
    for (const line of lines) {
      // Only extract the player name before any comma-delimited metadata; metadata is ignored and never logged.
      const match = line.match(/Player connected:\s*([^,\r\n]+)/i);
      if (match) void observe(match[1].trim(), serverId);
    }
  };
  child.stdout.on('data', makeConsumer('stdout'));
  child.stderr.on('data', makeConsumer('stderr'));
  child.on('error', error => console.error(`[FutureBridge Identity Bridge] Could not start docker logs for ${container}: ${error.message}`));
  child.on('close', code => {
    console.warn(`[FutureBridge Identity Bridge] Log stream for ${container} ended (${code}); reconnecting in 3 seconds.`);
    setTimeout(() => monitor(container), 3000);
  });
}

console.log(`[FutureBridge Identity Bridge] Watching containers=${CONTAINERS.join(',')} for serverIds=${CONTAINERS.map(c => SERVER_ID_MAP[c] || 'UNMAPPED').join(',')}`);
for (const container of CONTAINERS) monitor(container);
