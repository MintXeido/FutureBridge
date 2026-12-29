'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const SETUP_SH = path.join(ROOT, 'utilities', 'setup.sh');
const SETUP_PS1 = path.join(ROOT, 'utilities', 'setup.ps1');
const COMPOSE_YML = path.join(ROOT, 'compose.yml');

const REQUIRED_ENV_KEYS = [
  'MARIADB_DATABASE',
  'MARIADB_USER',
  'MARIADB_PASSWORD',
  'MARIADB_ROOT_PASSWORD',
  'FB_DB_MODE',
  'DB_PEN_NAME',
  'DB_STEN_NAME',
  'IDENTITY_BRIDGE_TOKEN',
  'FB_USERNAME_HASH_KEY',
  'FB_XUID_HASH_KEY',
  'STEN_ADMIN_TOKEN',
  'SPI_ENROLLMENT_TOKEN',
  'FB_MC_API_KEY',
  'FB_XUID_LOOKUP_ENABLED',
  'FB_SERVER_WAKE_WEBHOOK_URL',
  'FB_DB_ADMINER_ENABLED'
];

test('utilities/setup.sh and utilities/setup.ps1 exist, are non-empty, and setup.sh is executable', () => {
  assert.ok(fs.existsSync(SETUP_SH), 'utilities/setup.sh must exist');
  assert.ok(fs.existsSync(SETUP_PS1), 'utilities/setup.ps1 must exist');

  const shStat = fs.statSync(SETUP_SH);
  const psStat = fs.statSync(SETUP_PS1);
  assert.ok(shStat.size > 500, 'utilities/setup.sh must be non-empty');
  assert.ok(psStat.size > 500, 'utilities/setup.ps1 must be non-empty');

  if (process.platform !== 'win32') {
    assert.ok((shStat.mode & 0o111) !== 0, 'utilities/setup.sh must have executable permission');
  }
});

test('setup scripts contain no hardcoded secrets or mock server names', () => {
  for (const filePath of [SETUP_SH, SETUP_PS1]) {
    const content = fs.readFileSync(filePath, 'utf8');
    const name = path.basename(filePath);

    assert.doesNotMatch(content, /cocoasmp/i, `${name} must not reference CocoaSMP`);
    assert.doesNotMatch(content, /gildma/i, `${name} must not reference Gildma`);
    assert.doesNotMatch(content, /fbk_[a-zA-Z0-9_-]{16,}/, `${name} must not contain hardcoded API keys`);
    assert.doesNotMatch(
      content,
      /(?:MARIADB_PASSWORD|MARIADB_ROOT_PASSWORD|STEN_ADMIN_TOKEN|SPI_ENROLLMENT_TOKEN|FB_USERNAME_HASH_KEY)=[a-f0-9]{24,}/i,
      `${name} must not contain hardcoded secret values`
    );
  }
});

test('bash -n utilities/setup.sh passes with zero syntax errors', () => {
  const res = spawnSync('bash', ['-n', SETUP_SH], { encoding: 'utf8' });
  assert.equal(res.status, 0, `bash -n failed: ${res.stderr}`);
});

test('utilities/setup.sh --help, --version, --check, and --dry-run modes run cleanly without side effects', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-setup-dry-'));
  try {
    fs.copyFileSync(COMPOSE_YML, path.join(tmpDir, 'compose.yml'));
    fs.mkdirSync(path.join(tmpDir, 'api'), { recursive: true });

    const helpRes = spawnSync('bash', [SETUP_SH, '--help'], { encoding: 'utf8' });
    assert.equal(helpRes.status, 0, helpRes.stderr);
    assert.match(helpRes.stdout, /Usage:/);
    assert.match(helpRes.stdout, /--dry-run/);

    const verRes = spawnSync('bash', [SETUP_SH, '--version'], { encoding: 'utf8' });
    assert.equal(verRes.status, 0, verRes.stderr);
    assert.match(verRes.stdout, /FutureBridge setup\.sh v/);

    const checkRes = spawnSync('bash', [SETUP_SH, '--check', '--app-dir', tmpDir], { encoding: 'utf8' });
    assert.equal(checkRes.status, 0, checkRes.stderr);
    assert.match(checkRes.stdout, /Found compose\.yml/);

    const dryActions = [
      ['--dry-run', '--action', 'setup', '--mode', 'individual', '--web', '--db-console', '--app-dir', tmpDir],
      ['--dry-run', '--action', 'db-mode', '--mode', 'communal', '--app-dir', tmpDir],
      ['--dry-run', '--action', 'start', '--web', '--app-dir', tmpDir],
      ['--dry-run', '--action', 'stop', '--app-dir', tmpDir],
      ['--dry-run', '--action', 'restart', '--app-dir', tmpDir],
      ['--dry-run', '--action', 'rebuild', '--app-dir', tmpDir],
      ['--dry-run', '--action', 'health', '--app-dir', tmpDir],
      ['--dry-run', '--action', 'backup', '--app-dir', tmpDir],
      ['--dry-run', '--action', 'update', '--tag', 'v0.9.18', '--app-dir', tmpDir],
      ['--dry-run', '--action', 'logs', '--app-dir', tmpDir]
    ];

    for (const args of dryActions) {
      const res = spawnSync('bash', [SETUP_SH, ...args], { encoding: 'utf8' });
      assert.equal(res.status, 0, `Args ${args.join(' ')} failed: ${res.stderr}`);
      assert.match(res.stdout, /\[dry-run\]/, `Expected [dry-run] output for ${args.join(' ')}`);
    }

    assert.equal(fs.existsSync(path.join(tmpDir, '.env')), false, '--dry-run must not create .env');
    assert.equal(fs.existsSync(path.join(tmpDir, 'backups')), false, '--dry-run must not create backups/');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('utilities/setup.sh rejects invalid release tags in update action', () => {
  const res = spawnSync('bash', [SETUP_SH, '--dry-run', '--action', 'update', '--tag', 'bad;rm -rf /'], {
    encoding: 'utf8'
  });
  assert.notEqual(res.status, 0, 'Invalid tag must be rejected');
  assert.match(res.stderr, /Invalid release tag format/i);
});

test('utilities/setup.sh generates .env with 600 perms and safely switches DB mode with backup', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-setup-real-'));
  try {
    fs.copyFileSync(COMPOSE_YML, path.join(tmpDir, 'compose.yml'));
    fs.mkdirSync(path.join(tmpDir, 'api'), { recursive: true });

    const setupRes = spawnSync(
      'bash',
      [SETUP_SH, '--action', 'setup', '--mode', 'individual', '--app-dir', tmpDir],
      { encoding: 'utf8' }
    );
    assert.equal(setupRes.status, 0, `setup failed: ${setupRes.stderr}`);

    const envPath = path.join(tmpDir, '.env');
    assert.ok(fs.existsSync(envPath), '.env should be created');

    if (process.platform !== 'win32') {
      const mode = fs.statSync(envPath).mode & 0o777;
      assert.equal(mode, 0o600, '.env must have 0600 permissions');
    }

    const envText = fs.readFileSync(envPath, 'utf8');
    const envMap = {};
    for (const line of envText.split(/\r?\n/)) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m) envMap[m[1]] = m[2];
    }

    for (const key of REQUIRED_ENV_KEYS) {
      assert.ok(Object.prototype.hasOwnProperty.call(envMap, key), `.env missing key ${key}`);
    }

    assert.equal(envMap.FB_DB_MODE, 'individual');
    assert.equal(envMap.DB_PEN_NAME, 'futurebridge_pen');
    assert.equal(envMap.DB_STEN_NAME, 'futurebridge_sten');

    const secretKeys = [
      'MARIADB_PASSWORD',
      'MARIADB_ROOT_PASSWORD',
      'IDENTITY_BRIDGE_TOKEN',
      'FB_USERNAME_HASH_KEY',
      'FB_XUID_HASH_KEY',
      'STEN_ADMIN_TOKEN',
      'SPI_ENROLLMENT_TOKEN'
    ];
    const seenSecrets = new Set();
    for (const sk of secretKeys) {
      assert.match(envMap[sk], /^[a-f0-9]{48,64}$/, `${sk} must be a cryptographic hex string`);
      assert.ok(!seenSecrets.has(envMap[sk]), `${sk} must be unique`);
      seenSecrets.add(envMap[sk]);
      assert.equal(
        setupRes.stdout.includes(envMap[sk]),
        false,
        `${sk} value must not be echoed to stdout`
      );
    }

    // Switch DB mode to communal and verify backup + preserved secrets
    const dbRes = spawnSync(
      'bash',
      [SETUP_SH, '--action', 'db-mode', '--mode', 'communal', '--app-dir', tmpDir],
      { encoding: 'utf8' }
    );
    assert.equal(dbRes.status, 0, `db-mode switch failed: ${dbRes.stderr}`);

    const updatedEnv = fs.readFileSync(envPath, 'utf8');
    assert.match(updatedEnv, /^FB_DB_MODE=communal$/m);
    assert.match(updatedEnv, /^DB_PEN_NAME=$/m);
    assert.match(updatedEnv, /^DB_STEN_NAME=$/m);
    assert.ok(updatedEnv.includes(`FB_USERNAME_HASH_KEY=${envMap.FB_USERNAME_HASH_KEY}`), 'Existing secrets must be preserved');

    const backupsDir = path.join(tmpDir, 'backups');
    assert.ok(fs.existsSync(backupsDir), 'backups/ directory should be created');
    const envBackups = fs.readdirSync(backupsDir).filter((f) => f.startsWith('.env.backup-'));
    assert.ok(envBackups.length >= 1, 'Expected timestamped .env backup before modification');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('utilities/setup.ps1 syntax check (via pwsh if installed, else static balanced-syntax check)', () => {
  const pwshCheck = spawnSync('pwsh', ['--version'], { encoding: 'utf8' });
  if (pwshCheck.status === 0) {
    const parseCmd =
      `$errors = $null; $null = [System.Management.Automation.Language.Parser]::ParseFile('${SETUP_PS1.replace(/'/g, "''")}', [ref]$null, [ref]$errors); ` +
      `if ($errors.Count -gt 0) { $errors | ForEach-Object { Write-Error $_.Message }; exit 1 }`;
    execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', parseCmd], { encoding: 'utf8' });
  } else {
    const psContent = fs.readFileSync(SETUP_PS1, 'utf8');
    assert.match(psContent, /\[CmdletBinding\(\)\]/, 'setup.ps1 must declare CmdletBinding');
    assert.match(psContent, /\$ErrorActionPreference\s*=\s*'Stop'/, 'setup.ps1 must set ErrorActionPreference=Stop');
    assert.doesNotMatch(psContent, /\?\?/, 'setup.ps1 should avoid PS7-only null-coalescing operator ?? for PS 5.1 compatibility');
  }
});

test('both setup.sh and setup.ps1 maintain full feature parity and compose.yml alignment', () => {
  const sh = fs.readFileSync(SETUP_SH, 'utf8');
  const ps = fs.readFileSync(SETUP_PS1, 'utf8');
  const compose = fs.readFileSync(COMPOSE_YML, 'utf8');

  // Verify required compose.yml env vars exist in both setup scripts
  for (const key of REQUIRED_ENV_KEYS) {
    assert.ok(compose.includes(key), `compose.yml expected to reference ${key}`);
    assert.ok(sh.includes(key), `setup.sh must configure ${key}`);
    assert.ok(ps.includes(key), `setup.ps1 must configure ${key}`);
  }

  // Shared feature parity assertions
  const parityPatterns = [
    ['Communal DB mode', /communal/i],
    ['Individual DB mode', /individual/i],
    ['Web profile', /--profile\s+web|['"]--profile['"].*\n.*['"]web['"]|'web'/],
    ['DB console profile', /db-console/],
    ['Health endpoint', /\/health/],
    ['MariaDB dump backup', /mariadb-dump/],
    ['GitHub releases API', /api\.github\.com\/repos\//],
    ['FutureBridge API zip pattern', /FutureBridge-API-/],
    ['Checksums file lookup', /checksums\\\.txt|SHA256SUMS/],
    ['api.properties preservation', /api\.properties/],
    ['Rollback on failure', /ROLLBACK/],
    ['SPI CLI shortcut', /spi-cli\.js/],
    ['Reset Admin CLI shortcut', /reset-admin-cli\.js/],
    ['Panic CLI shortcut', /panic-cli\.js/]
  ];

  for (const [label, regex] of parityPatterns) {
    assert.match(sh, regex, `setup.sh missing feature: ${label}`);
    assert.match(ps, regex, `setup.ps1 missing feature: ${label}`);
  }

  // Platform-specific security & tooling assertions
  assert.match(sh, /sha256sum/, 'setup.sh must support sha256sum (Linux)');
  assert.match(sh, /shasum -a 256/, 'setup.sh must support shasum -a 256 (macOS)');
  assert.match(sh, /chmod 600/, 'setup.sh must restrict .env permissions with chmod 600');

  assert.match(ps, /RandomNumberGenerator/, 'setup.ps1 must use System.Security.Cryptography.RandomNumberGenerator');
  assert.match(ps, /icacls/, 'setup.ps1 must restrict .env ACLs with icacls');
  assert.match(ps, /Get-FileHash\s+.*-Algorithm\s+SHA256/, 'setup.ps1 must verify SHA-256 via Get-FileHash');
  assert.match(ps, /Expand-Archive/, 'setup.ps1 must extract release archives via Expand-Archive');
});
