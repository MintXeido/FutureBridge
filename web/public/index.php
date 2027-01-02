<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';

$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
$path = rtrim($path, '/') ?: '/';

// SVG icon helper (crisp Lucide-style icons, 100% CSP-safe).
function ico(string $name, string $cls = 'ico'): string {
    $paths = [
        'home'     => '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 10v10h14V10"/>',
        'db'       => '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v6c0 1.66 3.58 3 8 3s8-1.34 8-3V5"/><path d="M4 11v6c0 1.66 3.58 3 8 3s8-1.34 8-3v-6"/>',
        'spi'      => '<path d="m12 3 9 4.5-9 4.5-9-4.5L12 3Z"/><path d="m3 12 9 4.5 9-4.5"/><path d="m3 16.5 9 4.5 9-4.5"/>',
        'portals'  => '<path d="M10 13a5 5 0 0 0 7.07 0l2.83-2.83a5 5 0 0 0-7.07-7.07L11 4.93"/><path d="M14 11a5 5 0 0 0-7.07 0L4.1 13.83a5 5 0 0 0 7.07 7.07L13 19.07"/>',
        'messages' => '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
        'ppi'      => '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
        'pcd'      => '<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/>',
        'key'      => '<circle cx="7.5" cy="15.5" r="4.5"/><path d="m10.8 12.2 9.2-9.2"/><path d="m17 6 3 3"/><path d="m14 9 3 3"/>',
        'bell'     => '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
        'user'     => '<circle cx="12" cy="8" r="4"/><path d="M4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1"/>',
        'search'   => '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
        'eye'      => '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
        'shield'   => '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
        'lock'     => '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
        'snow'     => '<path d="M12 2v20M2 12h20m-4.9-7.1L6.9 19.1m10.2 0L6.9 4.9"/>',
        'sliders'  => '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>',
        'refresh'  => '<path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M21 21v-5h-5"/>',
        'bolt'     => '<path d="M13 2 3 14h7l-1 8 10-12h-7l1-8z"/>',
        'check'    => '<circle cx="12" cy="12" r="9"/><path d="m9 12 2 2 4-4"/>',
        'server'   => '<rect x="3" y="4" width="18" height="6" rx="1.5"/><rect x="3" y="14" width="18" height="6" rx="1.5"/><circle cx="7" cy="7" r="0.6"/><circle cx="7" cy="17" r="0.6"/>',
        'send'     => '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>',
        'upload'   => '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>',
        'download' => '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
        'code'     => '<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>',
        'trash'    => '<polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/>',
        'logout'   => '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>',
        'plus'     => '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
        'copy'     => '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
        'menu'     => '<line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/>',
        'external' => '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/>',
    ];
    $d = $paths[$name] ?? $paths['home'];
    return '<svg class="' . h($cls) . '" viewBox="0 0 24 24" aria-hidden="true">' . $d . '</svg>';
}

function fmt_uptime(int $sec): string {
    $d = intdiv($sec, 86400); $sec %= 86400;
    $h = intdiv($sec, 3600); $sec %= 3600;
    $m = intdiv($sec, 60);
    if ($d > 0) return "{$d}d {$h}h";
    if ($h > 0) return "{$h}h {$m}m";
    return "{$m}m";
}

function fmt_date(?string $iso): string {
    if (!$iso) return '—';
    $t = strtotime($iso);
    return $t ? date('M j, Y H:i', $t) : $iso;
}

function render_head(string $title): void {
    echo '<!doctype html><html lang="en" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">';
    echo '<title>' . h($title) . ' · FutureBridge</title>';
    echo '<link rel="icon" type="image/png" href="/assets/fb-logo.png">';
    echo '<link rel="apple-touch-icon" href="/assets/fb-logo.png">';
    echo '<link rel="stylesheet" href="/assets/styles.css?v=0919">';
    echo '<script src="/assets/app.js?v=0919" defer></script>';
    echo '</head><body class="mentha-body mentha-body--botanical">';
    echo '<a class="skip-link" href="#main-content">Skip to main content</a>';
}

function render_theme_controls(): void {
    echo '<button type="button" id="fb-theme-toggle" class="btn btn-sm" aria-pressed="false">Dark Mentha</button>';
    echo '<button type="button" id="fb-cursor-toggle" class="btn btn-sm" aria-pressed="false">Cursor: System</button>';
}

function render_foot(): void {
    echo '<div id="mentha-confirm-modal" class="mentha-modal-overlay" role="alertdialog" aria-modal="true" aria-labelledby="mentha-modal-title" aria-describedby="mentha-modal-desc" hidden>';
    echo '<div class="mentha-modal-frameless">';
    echo '<div class="mentha-modal-frameless__icon" aria-hidden="true">';
    echo '<svg class="ico ico-xl" viewBox="0 0 24 24"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>';
    echo '</div>';
    echo '<h2 id="mentha-modal-title" class="mentha-modal-frameless__title">Confirm Action</h2>';
    echo '<p id="mentha-modal-desc" class="mentha-modal-frameless__desc">Are you sure you want to proceed?</p>';
    echo '<hr class="mentha-modal-frameless__divider">';
    echo '<div class="mentha-modal-frameless__actions">';
    echo '<button type="button" id="mentha-modal-yes" class="mentha-ghost-btn mentha-ghost-btn--yes">Yes</button>';
    echo '<button type="button" id="mentha-modal-no" class="mentha-ghost-btn mentha-ghost-btn--no">No</button>';
    echo '</div></div></div>';
    echo '</body></html>';
}

function mc_icon_src(string $typeId, array $iconMap): ?string {
    $short = strtolower(preg_replace('/^minecraft:/i', '', trim($typeId)) ?? '');
    if ($short === '') return null;
    if (isset($iconMap[$short]) && is_file(__DIR__ . '/assets/mc-icons/' . $iconMap[$short])) {
        return '/assets/mc-icons/' . $iconMap[$short];
    }
    foreach (['items/' . $short . '.png', 'blocks/' . $short . '.png'] as $cand) {
        if (is_file(__DIR__ . '/assets/mc-icons/' . $cand)) return '/assets/mc-icons/' . $cand;
    }
    return null;
}

$iconMap = [];
$iconMapPath = __DIR__ . '/assets/mc-icons/icon-map.json';
if (is_file($iconMapPath)) {
    $decodedMap = json_decode((string)file_get_contents($iconMapPath), true);
    if (is_array($decodedMap)) $iconMap = $decodedMap;
}

// =========================================================================
// Public routes: /, /login, /register (Operator Request), /setup, /logout
// =========================================================================
if ($path === '/logout' && $_SERVER['REQUEST_METHOD'] === 'POST') {
    if (verify_csrf()) {
        $tok = admin_token();
        if ($tok) api_request('/v1/api-admin/logout', 'POST', null, $tok);
        $_SESSION = [];
        session_regenerate_id(true);
    }
    redirect('/login');
}

if ($path === '/') {
    $setupStatus = api_request('/v1/setup/status', 'GET');
    if (($setupStatus['status'] ?? 0) === 200 && empty($setupStatus['body']['configured'])) {
        redirect('/setup');
    }
    redirect(admin_token() ? '/dashboard' : '/login');
}

// --- 6-Step API Setup Wizard (/setup) ---
if ($path === '/setup') {
    $setupStatus = api_request('/v1/setup/status', 'GET');
    $st = $setupStatus['body'] ?? [];
    if (!empty($st['configured'])) {
        flash('ok', 'FutureBridge API is already initialized. Please sign in.');
        redirect('/login');
    }
    if ($_SERVER['REQUEST_METHOD'] === 'POST') {
        if (!verify_csrf()) { flash('err', 'Invalid CSRF token.'); redirect('/setup'); }
        $r = api_request('/v1/setup/save', 'POST', [
            'username' => trim((string)($_POST['username'] ?? '')),
            'password' => (string)($_POST['password'] ?? ''),
            'displayName' => trim((string)($_POST['display_name'] ?? '')),
            'email' => trim((string)($_POST['email'] ?? '')),
            'architectureMode' => (string)($_POST['architecture_mode'] ?? 'communal'),
            'penDatabase' => trim((string)($_POST['pen_database'] ?? '')),
            'stenDatabase' => trim((string)($_POST['sten_database'] ?? '')),
            'difficulty' => (string)($_POST['difficulty'] ?? 'normal'),
            'homeJoinOnly' => isset($_POST['home_join_only']),
            'crossMessagingEnabled' => isset($_POST['cross_messaging']),
            'forceAutoIfSync' => isset($_POST['force_auto_ifsync']),
            'worldSyncEnabled' => isset($_POST['world_sync']),
        ]);
        if (($r['status'] ?? 0) === 201 && !empty($r['body']['apiSessionToken'])) {
            session_regenerate_id(true);
            $_SESSION['api_session_token'] = $r['body']['apiSessionToken'];
            $_SESSION['admin_username'] = $r['body']['username'];
            $_SESSION['once_secret'] = [
                'username' => $r['body']['username'],
                'apiKey' => $r['body']['apiKey'] ?? '',
                'password' => $r['body']['password'] ?? '',
            ];
            flash('ok', 'FutureBridge API setup complete! Save your API key & password shown below.');
            redirect('/dashboard?tab=account');
        }
        flash('err', (string)($r['body']['message'] ?? $r['body']['error'] ?? 'Setup failed.'));
        redirect('/setup');
    }
    $flash = consume_flash();
    render_head('API Setup');
    ?>
    <main id="main-content" class="auth-page">
      <div class="auth-controls max-w-860">
        <?php render_theme_controls(); ?>
      </div>
      <form id="fb-setup-wizard" class="mentha-window setup-shell" method="post" action="/setup" novalidate>
        <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
        <aside class="setup-steps" aria-label="Setup steps">
          <div class="brand-box">
            <img src="/assets/fb-logo.png" alt="FutureBridge">
            <div><div class="brand-title">FutureBridge<sup>API</sup></div><div class="brand-sub">Setup Wizard</div></div>
          </div>
          <?php
          $steps = [1=>'Welcome', 2=>'Environment', 3=>'Database', 4=>'API Config', 5=>'Security', 6=>'Review & Install'];
          foreach ($steps as $n => $label): ?>
            <button type="button" class="step-item<?= $n === 1 ? ' active' : '' ?>" data-step="<?= $n ?>"<?= $n === 1 ? ' aria-current="step"' : '' ?>>
              <span class="step-num"><?= $n ?></span><span><?= h($label) ?></span>
            </button>
          <?php endforeach; ?>
          <div class="mt-auto dim small">v0.9.18 · Mentha UX</div>
        </aside>
        <div class="setup-main">
          <div class="flex justify-between items-center mb-2 wrap gap-1">
            <div>
              <h1 class="m-0">FutureBridge API Setup</h1>
              <p class="muted small m-0 mt-1">Initialize and configure a new FutureBridge API instance on this server.</p>
            </div>
            <span id="setup-step-label" class="mentha-pneumatic-pill small strong">Step 1 of 6</span>
          </div>
          <?php if ($flash): ?><div class="flash flash-<?= $flash['type'] === 'ok' ? 'ok' : 'err' ?>" role="alert"><?= h($flash['msg']) ?></div><?php endif; ?>
          <div id="setup-inline-err" class="flash flash-err" role="alert" hidden></div>

          <div class="setup-pane active" data-step="1">
            <div class="mentha-bento-card">
              <h2 class="card-title mb-1">Welcome to FutureBridge API</h2>
              <p class="muted mt-0">This setup guides you through initializing your self-hosted / VPS FutureBridge API for Minecraft Bedrock cross-server synchronization.</p>
              <div class="stack-sm mt-2">
                <div class="flex items-center gap-2"><span class="mentha-gem" aria-hidden="true"></span><span><strong>Configure Environment</strong> — core API options &amp; sync defaults</span></div>
                <div class="flex items-center gap-2"><span class="mentha-gem" aria-hidden="true"></span><span><strong>Database Verification</strong> — confirm live MariaDB connectivity</span></div>
                <div class="flex items-center gap-2"><span class="mentha-gem" aria-hidden="true"></span><span><strong>Security &amp; Operator Access</strong> — create primary Admin account &amp; API key</span></div>
                <div class="flex items-center gap-2"><span class="mentha-gem" aria-hidden="true"></span><span><strong>Review &amp; Install</strong> — start managing your connected Minecraft Bedrock servers</span></div>
              </div>
            </div>
          </div>

          <div class="setup-pane" data-step="2">
            <div class="card-recessed">
              <h2 class="card-title mb-1">Environment &amp; Architecture</h2>
              <p class="muted small mt-0 mb-2">Choose your database layout carefully. <strong>Once selected, this cannot be changed unless you perform a Factory Reset (unlocking architecture).</strong></p>
              <div class="arch-grid mb-2">
                <label class="arch-card">
                  <span class="arch-card-head"><input type="radio" name="architecture_mode" value="communal" <?= (($st['architectureMode'] ?? 'communal') === 'communal') ? 'checked' : '' ?>> Communal (Shared DB)</span>
                  <span class="small muted">Single MariaDB database holding both <strong>PEN</strong> (player data) and <strong>STEN</strong> (server/world data). Simplest setup &amp; lowest RAM.</span>
                </label>
                <label class="arch-card">
                  <span class="arch-card-head"><input type="radio" name="architecture_mode" value="individual" <?= (($st['architectureMode'] ?? '') === 'individual') ? 'checked' : '' ?>> Individual (PEN + STEN DBs)</span>
                  <span class="small muted">Two separate MariaDB databases: <strong>PEN</strong> (PDS, PCD, PPI, IF Sync, Cross-Msg, PPI Blocks) &amp; <strong>STEN</strong> (SPI, World Sync, Portals, Admin, Settings).</span>
                </label>
              </div>
              <div id="arch-individual-fields" class="arch-db-fields grid-2 mb-1" hidden>
                <div class="field"><label for="setup-pen-db">PEN Database Name</label><input id="setup-pen-db" type="text" name="pen_database" value="<?= h(($st['penDatabase'] ?? '') !== ($st['stenDatabase'] ?? '') ? ($st['penDatabase'] ?? 'futurebridge_pen') : 'futurebridge_pen') ?>" pattern="[A-Za-z0-9_]{1,64}" placeholder="futurebridge_pen"></div>
                <div class="field"><label for="setup-sten-db">STEN Database Name</label><input id="setup-sten-db" type="text" name="sten_database" value="<?= h(($st['penDatabase'] ?? '') !== ($st['stenDatabase'] ?? '') ? ($st['stenDatabase'] ?? 'futurebridge_sten') : 'futurebridge_sten') ?>" pattern="[A-Za-z0-9_]{1,64}" placeholder="futurebridge_sten"></div>
              </div>
              <div class="grid-2">
                <div class="field"><label for="setup-api-ver">API Version</label><input id="setup-api-ver" type="text" value="v0.9.18" readonly></div>
                <div class="field"><label for="setup-diff">Default Synced Difficulty</label>
                  <select id="setup-diff" name="difficulty"><option value="peaceful">Peaceful</option><option value="easy">Easy</option><option value="normal" selected>Normal</option><option value="hard">Hard</option></select>
                </div>
              </div>
            </div>
          </div>

          <div class="setup-pane" data-step="3">
            <div class="card-recessed">
              <h2 class="card-title mb-2">Database Status</h2>
              <div class="health-banner<?= empty($st['dbOk']) ? ' warn' : '' ?> mb-2">
                <span class="mentha-gem<?= empty($st['dbOk']) ? ' mentha-gem--crimson' : '' ?>" aria-hidden="true"></span>
                <span>MariaDB Connection: <?= !empty($st['dbOk']) ? 'Healthy &amp; Connected' : 'Unreachable — check DB container' ?></span>
              </div>
              <p class="muted small mt-0">Schema migrations run automatically on API startup with zero cross-database foreign keys between PEN and STEN:</p>
              <div class="pill-list mt-1">
                <span class="table-pill pen">fb_ppi</span>
                <span class="table-pill pen">fb_pcds</span>
                <span class="table-pill pen">fb_pcd_chest</span>
                <span class="table-pill pen">fb_super_ender_chest</span>
                <span class="table-pill sten">fb_sten_servers</span>
                <span class="table-pill sten">fb_portals</span>
                <span class="table-pill sten">fb_entity_transfers</span>
                <span class="table-pill sten">fb_operator_requests</span>
              </div>
            </div>
          </div>

          <div class="setup-pane" data-step="4">
            <div class="card-recessed">
              <h2 class="card-title mb-2">Default API Policies</h2>
              <label class="inline-check"><input type="checkbox" name="force_auto_ifsync" checked><span><strong>Force Auto IF-Sync</strong> — blocks manual /store &amp; /restore for players</span></label>
              <label class="inline-check"><input type="checkbox" name="home_join_only" checked><span><strong>Home-Only Direct Join Lock</strong> — non-ops must join via Home Server</span></label>
              <label class="inline-check"><input type="checkbox" name="cross_messaging" checked><span><strong>Cross-Messaging Enabled</strong> — relay portal-linked chat &amp; death events</span></label>
              <label class="inline-check"><input type="checkbox" name="world_sync"><span><strong>Enable World Sync</strong> — synchronize gamerules, weather &amp; time</span></label>
            </div>
          </div>

          <div class="setup-pane" data-step="5">
            <div class="card-recessed">
              <h2 class="card-title mb-2">Create Operator Admin Account</h2>
              <div class="grid-2">
                <div class="field"><label for="setup-username">Username</label><input id="setup-username" type="text" name="username" required minlength="3" maxlength="64" placeholder="admin"></div>
                <div class="field"><label for="setup-display">Display Name</label><input id="setup-display" type="text" name="display_name" placeholder="Mint (Operator)"></div>
              </div>
              <div class="field"><label for="setup-email">Email (optional)</label><input id="setup-email" type="email" name="email" placeholder="operator@example.com"></div>
              <div class="field"><label for="setup-pw">Password (8+ chars, leave blank to auto-generate)</label>
                <div class="input-with-eye"><input id="setup-pw" type="password" name="password" minlength="8" placeholder="Leave blank to auto-generate"><button type="button" class="eye-toggle" data-eye-target="setup-pw" aria-label="Show password"><?= ico('eye') ?></button></div>
              </div>
            </div>
          </div>

          <div class="setup-pane" data-step="6">
            <div class="mentha-bento-card">
              <h2 class="card-title mb-2">Review &amp; Install</h2>
              <div class="policy-row"><span class="muted">Architecture Mode</span><strong id="review-arch">Communal (Shared MariaDB)</strong></div>
              <div class="policy-row"><span class="muted">Synced Difficulty</span><strong id="review-diff">NORMAL</strong></div>
              <div class="policy-row"><span class="muted">Primary Admin</span><strong id="review-user">admin</strong></div>
              <p class="muted small mt-2 mb-1">When you click <strong>Initialize API</strong>, FutureBridge creates your permanent admin credentials, generates a scoped <code>fbk_...</code> API key, saves your policy defaults, and logs you into the dashboard.</p>
              <p class="small dim m-0">Remember to copy your one-time API key &amp; password shown immediately after installation.</p>
            </div>
          </div>

          <div class="setup-footer">
            <a href="/login" class="btn btn-ghost">Cancel</a>
            <div class="flex gap-1">
              <button type="button" id="setup-prev" class="btn is-invisible">← Back</button>
              <button type="button" id="setup-next" class="btn btn-primary">Next →</button>
              <button type="submit" id="setup-finish" class="btn btn-primary" hidden>✓ Initialize API</button>
            </div>
          </div>
        </div>
      </form>
    </main>
    <?php
    render_foot();
    exit;
}

// --- Operator Login (/login) ---
if ($path === '/login') {
    if (admin_token()) redirect('/dashboard');
    if ($_SERVER['REQUEST_METHOD'] === 'POST') {
        if (!verify_csrf()) { flash('err', 'Invalid CSRF token.'); redirect('/login'); }
        $r = api_request('/v1/api-admin/login', 'POST', [
            'username' => trim((string)($_POST['username'] ?? '')),
            'password' => (string)($_POST['password'] ?? ''),
        ]);
        if (($r['status'] ?? 0) === 200 && !empty($r['body']['apiSessionToken'])) {
            session_regenerate_id(true);
            $_SESSION['api_session_token'] = $r['body']['apiSessionToken'];
            $_SESSION['admin_username'] = $r['body']['username'] ?? 'admin';
            redirect('/dashboard');
        }
        flash('err', (string)($r['body']['message'] ?? $r['body']['error'] ?? 'Invalid credentials.'));
        redirect('/login');
    }
    $setupStatus = api_request('/v1/setup/status', 'GET');
    $needsSetup = ($setupStatus['status'] ?? 0) === 200 && empty($setupStatus['body']['configured']);
    $flash = consume_flash();
    render_head('Operator Login');
    ?>
    <main id="main-content" class="auth-page">
      <div class="auth-controls max-w-860">
        <?php render_theme_controls(); ?>
      </div>
      <div class="mentha-window auth-shell">
        <div class="mentha-window__header">
          <div class="mentha-welcome-pill">
            <span class="mentha-welcome-pill__orb" aria-hidden="true">
              <img src="/assets/fb-logo.png" alt="">
            </span>
            <span>Welcome to FutureBridge!</span>
          </div>
          <div class="mentha-subtitle-tab">
            Connected to <strong>FutureBridge API</strong> · v0.9.18
          </div>
        </div>
        <div class="auth-grid">
          <aside class="auth-brand">
            <div class="auth-brand__top">
              <img class="auth-brand__logo" src="/assets/fb-logo.png" alt="FutureBridge">
              <div>
                <h2>FB <sup class="auth-brand__sup">API</sup></h2>
                <p class="muted small mt-1 mb-0">Cross-Server Player Synchronization for Minecraft Bedrock</p>
              </div>
            </div>
            <div class="auth-bento-stack">
              <a class="mentha-bento-mini" href="/register">
                <span class="small muted">Need operator access?</span>
                <span class="mentha-bento-mini__label">New Operator →</span>
              </a>
              <a class="mentha-bento-mini" href="/setup">
                <span class="small muted">First-time server initialization</span>
                <span class="mentha-bento-mini__label">Setup Wizard →</span>
              </a>
            </div>
          </aside>
          <div class="auth-body">
            <h1><?= ico('lock', 'ico ico-lg') ?> <span>Operator Login</span></h1>
            <p class="subtitle">Access the FutureBridge API dashboard.</p>
            <?php if ($flash): ?><div class="flash flash-<?= $flash['type'] === 'ok' ? 'ok' : 'err' ?>" role="alert"><?= h($flash['msg']) ?></div><?php endif; ?>
            <?php if ($needsSetup): ?>
              <div class="flash flash-warn"><span>API is not set up yet.</span><a class="btn btn-sm btn-primary" href="/setup">Open Setup Wizard</a></div>
            <?php endif; ?>
            <form method="post" action="/login">
              <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
              <div class="field"><label for="login-user">Username or API Key</label><input id="login-user" type="text" name="username" required autocomplete="username" placeholder="Username"></div>
              <div class="field"><label for="login-pw">Password</label>
                <div class="input-with-eye"><input id="login-pw" type="password" name="password" required autocomplete="current-password" placeholder="Password"><button type="button" class="eye-toggle" data-eye-target="login-pw" aria-label="Show password"><?= ico('eye') ?></button></div>
              </div>
              <button type="submit" class="btn btn-primary w-full mt-1">→ Sign In</button>
            </form>
            <div class="mt-2 small muted flex justify-between wrap gap-1">
              <a href="/register">Request an Operator Account</a>
              <a href="/setup">API Setup Wizard</a>
            </div>
          </div>
        </div>
      </div>
    </main>
    <?php
    render_foot();
    exit;
}

// --- Request an Operator Account (/register) ---
if ($path === '/register') {
    $setupStatus = api_request('/v1/setup/status', 'GET');
    if (($setupStatus['status'] ?? 0) === 200 && empty($setupStatus['body']['configured'])) {
        redirect('/setup');
    }
    if ($_SERVER['REQUEST_METHOD'] === 'POST') {
        if (!verify_csrf()) { flash('err', 'Invalid CSRF token.'); redirect('/register'); }
        $r = api_request('/v1/auth/request-operator', 'POST', [
            'desiredUsername' => trim((string)($_POST['username'] ?? '')),
            'email' => trim((string)($_POST['email'] ?? '')),
            'reason' => trim((string)($_POST['reason'] ?? '')),
        ]);
        if (($r['status'] ?? 0) === 201) {
            flash('ok', (string)($r['body']['message'] ?? 'Request submitted!'));
            redirect('/login');
        }
        flash('err', (string)($r['body']['message'] ?? $r['body']['error'] ?? 'Could not submit request.'));
        redirect('/register');
    }
    $flash = consume_flash();
    render_head('Request Operator Account');
    ?>
    <main id="main-content" class="auth-page">
      <div class="auth-controls max-w-860">
        <?php render_theme_controls(); ?>
      </div>
      <div class="mentha-window auth-shell">
        <div class="mentha-window__header">
          <div class="mentha-welcome-pill">
            <span class="mentha-welcome-pill__orb" aria-hidden="true">
              <img src="/assets/fb-logo.png" alt="">
            </span>
            <span>Request Operator Access</span>
          </div>
          <div class="mentha-subtitle-tab">
            Requires approval by <strong>FutureBridge API Admin</strong>
          </div>
        </div>
        <div class="auth-grid">
          <aside class="auth-brand">
            <div class="auth-brand__top">
              <img class="auth-brand__logo" src="/assets/fb-logo.png" alt="FutureBridge">
              <div>
                <h2>FB <sup class="auth-brand__sup">API</sup></h2>
                <p class="muted small mt-1 mb-0">Cross-Server Player Synchronization for Minecraft Bedrock</p>
              </div>
            </div>
            <div class="auth-bento-stack">
              <a class="mentha-bento-mini" href="/login">
                <span class="small muted">Already approved?</span>
                <span class="mentha-bento-mini__label">← Operator Login</span>
              </a>
            </div>
          </aside>
          <div class="auth-body">
            <h1><?= ico('user', 'ico ico-lg') ?> <span>Request an Operator Account</span></h1>
            <p class="subtitle">Submit a request to create an operator account. Accounts require approval by the FutureBridge API administrator.</p>
            <?php if ($flash): ?><div class="flash flash-<?= $flash['type'] === 'ok' ? 'ok' : 'err' ?>" role="alert"><?= h($flash['msg']) ?></div><?php endif; ?>
            <form method="post" action="/register">
              <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
              <div class="field"><label for="reg-user">Desired Username</label><input id="reg-user" type="text" name="username" required minlength="3" maxlength="64" placeholder="Desired Username"></div>
              <div class="field"><label for="reg-email">Email</label><input id="reg-email" type="email" name="email" required placeholder="you@example.com"></div>
              <div class="field"><label for="reg-reason">Reason for access</label><textarea id="reg-reason" name="reason" required minlength="5" maxlength="500" placeholder="e.g., server operation, maintenance, etc."></textarea></div>
              <button type="submit" class="btn btn-primary w-full mt-1"><?= ico('send') ?> Submit Request</button>
            </form>
            <div class="mt-2 small muted"><a href="/login">← Back to Operator Login</a></div>
          </div>
        </div>
      </div>
    </main>
    <?php
    render_foot();
    exit;
}

// =========================================================================
// Authenticated Dashboard (/dashboard)
// =========================================================================
$token = admin_token();
if (!$token) redirect('/login');

$tab = (string)($_GET['tab'] ?? 'overview');
$validTabs = ['overview', 'database', 'spi', 'portals', 'messages', 'ppi', 'pcd', 'account'];
if (!in_array($tab, $validTabs, true)) $tab = 'overview';
$sub = (string)($_GET['sub'] ?? '');
$q = trim((string)($_GET['q'] ?? ''));

// Handle .json file downloads for PCD / Chest Entries Export BEFORE sending HTML.
if (isset($_GET['download']) && preg_match('/^[a-f0-9-]{36}$/i', (string)($_GET['pcd_id'] ?? ''))) {
    $dl = (string)$_GET['download'];
    $dlPcd = (string)$_GET['pcd_id'];
    if ($dl === 'pcd' || $dl === 'entries') {
        $ep = $dl === 'pcd' ? "/v1/api-admin/pcds/{$dlPcd}/export" : "/v1/api-admin/pcds/{$dlPcd}/entries/export";
        $er = api_request($ep, 'GET', null, $token);
        if (($er['status'] ?? 0) === 200) {
            $fname = ($dl === 'pcd' ? 'futurebridge-pcd-' : 'futurebridge-entries-') . substr($dlPcd, 0, 8) . '.json';
            header('Content-Type: application/json; charset=utf-8');
            header('Content-Disposition: attachment; filename="' . $fname . '"');
            echo json_encode($er['body'], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES);
            exit;
        }
        flash('err', (string)($er['body']['message'] ?? $er['body']['error'] ?? 'Export failed.'));
        redirect('/dashboard?tab=pcd');
    }
}

// Handle POST actions
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    if (!verify_csrf()) { flash('err', 'Invalid CSRF token.'); redirect('/dashboard?tab=' . urlencode($tab)); }
    $act = (string)($_POST['action'] ?? '');
    $returnTab = (string)($_POST['return_tab'] ?? $tab);
    if (!in_array($returnTab, $validTabs, true)) $returnTab = 'overview';
    $returnSub = preg_replace('/[^a-z0-9_-]/i', '', (string)($_POST['return_sub'] ?? $sub)) ?? '';
    $extraQueryRaw = (string)($_POST['return_query'] ?? '');
    $extraQuery = preg_match('/^(&[a-z_]+=[a-zA-Z0-9._-]+)*$/', $extraQueryRaw) ? $extraQueryRaw : '';
    $backUrl = '/dashboard?tab=' . urlencode($returnTab) . ($returnSub !== '' ? '&sub=' . urlencode($returnSub) : '') . $extraQuery;

    $r = ['status' => 400, 'body' => ['error' => 'unknown_action']];
    switch ($act) {
        // Settings & Policies
        case 'toggle_force_auto':
            $r = api_request('/v1/api-admin/settings/force-auto-if-sync', 'POST', ['enabled' => ($_POST['enabled'] ?? '0') === '1'], $token);
            break;
        case 'toggle_shared_pcd':
            $r = api_request('/v1/api-admin/settings/shared-pcd', 'POST', ['enabled' => ($_POST['enabled'] ?? '0') === '1'], $token);
            break;
        case 'toggle_cross_msg':
            $r = api_request('/v1/api-admin/settings/cross-messaging', 'POST', ['enabled' => ($_POST['enabled'] ?? '0') === '1'], $token);
            break;
        case 'toggle_home_respawn':
            $r = api_request('/v1/api-admin/settings/home-respawn', 'POST', ['enabled' => ($_POST['enabled'] ?? '0') === '1'], $token);
            break;
        case 'toggle_home_join_only':
            $r = api_request('/v1/api-admin/settings/home-join-only', 'POST', ['enabled' => ($_POST['enabled'] ?? '0') === '1'], $token);
            break;
        case 'toggle_last_session_join':
            $r = api_request('/v1/api-admin/settings/last-session-join', 'POST', ['enabled' => ($_POST['enabled'] ?? '0') === '1'], $token);
            break;
        case 'toggle_force_newcomers_home':
            $r = api_request('/v1/api-admin/settings/force-newcomers-home', 'POST', ['enabled' => ($_POST['enabled'] ?? '0') === '1'], $token);
            break;
        case 'set_difficulty':
            $r = api_request('/v1/api-admin/settings/difficulty', 'POST', ['difficulty' => (string)($_POST['difficulty'] ?? 'normal')], $token);
            break;
        case 'update_world_sync_gamerules':
            $r = api_request('/v1/api-admin/settings/world-sync', 'POST', [
                'gamerulesEnabled' => ($_POST['gamerules_enabled'] ?? '0') === '1',
                'gamerules' => [
                    'keepinventory' => isset($_POST['gr_keepinventory']),
                    'pvp' => isset($_POST['gr_pvp']),
                    'dodaylightcycle' => isset($_POST['gr_dodaylightcycle']),
                    'mobgriefing' => isset($_POST['gr_mobgriefing']),
                ],
            ], $token);
            break;
        case 'toggle_world_sync_gamerules':
            $r = api_request('/v1/api-admin/settings/world-sync', 'POST', ['gamerulesEnabled' => ($_POST['enabled'] ?? '0') === '1'], $token);
            break;
        case 'update_world_sync_weather':
            $r = api_request('/v1/api-admin/settings/world-sync', 'POST', [
                'weatherEnabled' => ($_POST['weather_enabled'] ?? '0') === '1',
                'weather' => (string)($_POST['weather'] ?? 'clear'),
            ], $token);
            break;
        case 'toggle_world_sync_weather':
            $r = api_request('/v1/api-admin/settings/world-sync', 'POST', ['weatherEnabled' => ($_POST['enabled'] ?? '0') === '1'], $token);
            break;
        case 'update_world_sync_time':
            $r = api_request('/v1/api-admin/settings/world-sync', 'POST', [
                'timeEnabled' => ($_POST['time_enabled'] ?? '0') === '1',
                'timeOfDay' => (int)($_POST['time_of_day'] ?? 1000),
            ], $token);
            break;
        case 'toggle_world_sync_time':
            $r = api_request('/v1/api-admin/settings/world-sync', 'POST', ['timeEnabled' => ($_POST['enabled'] ?? '0') === '1'], $token);
            break;
        case 'toggle_panic':
            $r = api_request('/v1/api-admin/settings/panic', 'POST', ['enabled' => ($_POST['enabled'] ?? '0') === '1'], $token);
            break;
        case 'toggle_lockdown':
            $r = api_request('/v1/api-admin/settings/lockdown', 'POST', ['enabled' => ($_POST['enabled'] ?? '0') === '1', 'confirmPassword' => (string)($_POST['confirm_password'] ?? '')], $token);
            break;
        case 'toggle_freeze':
            $r = api_request('/v1/api-admin/db/freeze', 'POST', ['scope' => (string)($_POST['scope'] ?? ''), 'frozen' => ($_POST['frozen'] ?? '0') === '1'], $token);
            break;
        case 'refactor_scope':
            $r = api_request('/v1/api-admin/db/refactor', 'POST', ['scope' => (string)($_POST['scope'] ?? '')], $token);
            break;
        case 'reset_db':
            $r = api_request('/v1/api-admin/db/reset', 'POST', [
                'action' => (string)($_POST['target'] ?? ''),
                'confirmPassword' => (string)($_POST['confirm_password'] ?? ''),
                'resetArchitecture' => isset($_POST['reset_architecture']),
            ], $token);
            if (($r['status'] ?? 0) === 200 && !empty($r['body']['architectureUnlocked'])) {
                $_SESSION = [];
                session_regenerate_id(true);
                flash('ok', 'Factory reset completed and architecture unlocked. Choose Communal or Individual in Setup.');
                redirect('/setup');
            }
            break;
        // SPI
        case 'spi_create':
            $r = api_request('/v1/api-admin/spi/create', 'POST', [
                'serverId' => trim((string)($_POST['server_id'] ?? '')),
                'displayName' => trim((string)($_POST['display_name'] ?? '')),
                'serverProvider' => trim((string)($_POST['server_provider'] ?? '')),
                'mcVersion' => trim((string)($_POST['mc_version'] ?? '')),
                'transferHost' => trim((string)($_POST['transfer_host'] ?? '')),
                'transferPort' => (int)($_POST['transfer_port'] ?? 19132),
            ], $token);
            if (($r['status'] ?? 0) < 300 && !empty($r['body']['approvalCode'])) {
                $_SESSION['once_secret'] = ['title' => 'One-Time A-to-S Enrollment Token (deleted after use)', 'serverId' => $r['body']['serverId'] ?? '', 'enrollmentToken' => $r['body']['approvalCode']];
            }
            break;
        case 'spi_request_decide':
            $r = api_request('/v1/api-admin/spi/requests/decide', 'POST', [
                'requestId' => trim((string)($_POST['request_id'] ?? '')),
                'decision' => (string)($_POST['decision'] ?? ''),
            ], $token);
            break;
        case 'spi_set_home':
            $r = api_request('/v1/api-admin/spi/action', 'POST', ['action' => 'set_home', 'serverId' => (string)($_POST['server_id'] ?? '')], $token);
            break;
        case 'spi_revoke':
            $r = api_request('/v1/api-admin/spi/action', 'POST', ['action' => 'revoke', 'serverId' => (string)($_POST['server_id'] ?? '')], $token);
            break;
        case 'toggle_allowlist':
            $r = api_request('/v1/api-admin/settings/allowlist', 'POST', ['enabled' => ($_POST['enabled'] ?? '0') === '1'], $token);
            break;
        case 'list_mutate':
            $listName = (string)($_POST['list'] ?? '');
            $opName = (string)($_POST['op'] ?? '');
            $mappedAction = ($listName === 'blocklist' ? 'block_' : 'allow_') . ($opName === 'remove' ? 'remove' : 'add');
            $r = api_request('/v1/api-admin/spi/lists', 'POST', [
                'action' => $mappedAction,
                'serverId' => trim((string)($_POST['server_id'] ?? '')),
            ], $token);
            break;
        // Portals
        case 'portal_action':
            $r = api_request('/v1/api-admin/portals/action', 'POST', [
                'action' => (string)($_POST['portal_op'] ?? ''),
                'portalId' => (string)($_POST['portal_id'] ?? ''),
                'pairKey' => (string)($_POST['pattern_key'] ?? ''),
                'enabled' => ($_POST['enabled'] ?? '0') === '1',
            ], $token);
            break;
        // Experimental Features (FB122926-0431)
        case 'toggle_experimental_feature':
            $featKey = trim((string)($_POST['feature'] ?? ''));
            $featVal = ($_POST['enabled'] ?? '0') === '1';
            $r = api_request('/v1/api-admin/settings/experimental', 'POST', [
                'features' => [$featKey => $featVal],
            ], $token);
            break;
        // Entity Portal Transfers Policy & Quarantine Recovery (FB122526-1226)
        case 'entity_policy_update':
            $payload = [];
            if (isset($_POST['enabled'])) {
                $payload['enabled'] = ($_POST['enabled'] ?? '0') === '1';
            }
            if (isset($_POST['allow_unattended_to_sleeping']) && in_array((string)$_POST['allow_unattended_to_sleeping'], ['0', '1'], true)) {
                $payload['allowUnattendedToSleeping'] = (string)$_POST['allow_unattended_to_sleeping'] === '1';
            }
            if (isset($_POST['mode']) && in_array((string)$_POST['mode'], ['companions_only', 'all_allowed'], true)) {
                $payload['mode'] = (string)$_POST['mode'];
            }
            if (isset($_POST['allowlist_text'])) {
                $lines = preg_split('/[\r\n,]+/', (string)$_POST['allowlist_text']) ?: [];
                $payload['allowlist'] = array_values(array_filter(array_map('trim', $lines), fn($v) => $v !== ''));
            }
            if (isset($_POST['denylist_text'])) {
                $lines = preg_split('/[\r\n,]+/', (string)$_POST['denylist_text']) ?: [];
                $payload['denylist'] = array_values(array_filter(array_map('trim', $lines), fn($v) => $v !== ''));
            }
            if (isset($_POST['pair_key']) && trim((string)$_POST['pair_key']) !== '' && isset($_POST['pair_override'])) {
                $pk = trim((string)$_POST['pair_key']);
                $ov = (string)$_POST['pair_override'];
                $payload['pairOverrides'] = [$pk => $ov];
            }
            $r = api_request('/v1/api-admin/settings/entity-transfers', 'POST', $payload, $token);
            break;
        case 'entity_transfer_action':
            $r = api_request('/v1/api-admin/entities/action', 'POST', [
                'transferId' => trim((string)($_POST['transfer_id'] ?? '')),
                'action' => trim((string)($_POST['entity_op'] ?? '')),
            ], $token);
            break;
        // Messages
        case 'send_message':
            $r = api_request('/v1/api-admin/messages/send', 'POST', [
                'scope' => (string)($_POST['scope'] ?? 'global'),
                'targetServerId' => trim((string)($_POST['target_server_id'] ?? '')),
                'targetPlayer' => trim((string)($_POST['target_player'] ?? '')),
                'title' => trim((string)($_POST['title'] ?? '')),
                'message' => trim((string)($_POST['message'] ?? '')),
            ], $token);
            break;
        // PPI
        case 'ppi_action':
            $r = api_request('/v1/api-admin/ppi/action', 'POST', [
                'playerId' => (string)($_POST['player_id'] ?? ''),
                'action' => (string)($_POST['ppi_op'] ?? ''),
                'serverId' => trim((string)($_POST['server_id'] ?? '')),
                'reason' => trim((string)($_POST['reason'] ?? '')),
            ], $token);
            break;
        // PCD
        case 'pcd_action':
            $r = api_request('/v1/api-admin/pcd/action', 'POST', [
                'pcdId' => (string)($_POST['pcd_id'] ?? ''),
                'action' => (string)($_POST['pcd_op'] ?? ''),
                'entryId' => (string)($_POST['entry_id'] ?? ''),
                'targetPlayerId' => (string)($_POST['target_player_id'] ?? ''),
            ], $token);
            break;
        case 'pcd_create_empty':
            $r = api_request('/v1/api-admin/pcds/create-empty', 'POST', [
                'pcdName' => trim((string)($_POST['pcd_name'] ?? '')),
                'sharingEnabled' => isset($_POST['sharing_enabled']),
            ], $token);
            break;
        case 'pcd_import':
            $raw = trim((string)($_POST['json_payload'] ?? ''));
            $decoded = json_decode($raw, true);
            if (!is_array($decoded)) {
                flash('err', 'Corrupted JSON: syntax error in uploaded PCD file.');
                redirect($backUrl);
            }
            $r = api_request('/v1/api-admin/pcds/import', 'POST', [
                'payload' => $decoded,
                'targetPcdId' => trim((string)($_POST['target_pcd_id'] ?? '')),
                'replaceEntries' => isset($_POST['replace_entries']),
            ], $token);
            break;
        case 'pcd_entries_import':
            $raw = trim((string)($_POST['json_payload'] ?? ''));
            $decoded = json_decode($raw, true);
            if (!is_array($decoded)) {
                flash('err', 'Corrupted JSON: syntax error in entries file.');
                redirect($backUrl);
            }
            $pid = trim((string)($_POST['pcd_id'] ?? ''));
            $r = api_request('/v1/api-admin/pcds/' . urlencode($pid) . '/entries/import', 'POST', [
                'payload' => $decoded,
                'replaceExisting' => isset($_POST['replace_existing']),
            ], $token);
            break;
        case 'pcd_raw_save':
            $pid = trim((string)($_POST['pcd_id'] ?? ''));
            $r = api_request('/v1/api-admin/pcds/' . urlencode($pid) . '/raw', 'PUT', [
                'raw' => (string)($_POST['raw_json'] ?? ''),
            ], $token);
            break;
        // Account & Operator Requests
        case 'account_profile_save':
            $r = api_request('/v1/api-admin/account/profile', 'PUT', [
                'displayName' => trim((string)($_POST['display_name'] ?? '')),
                'email' => trim((string)($_POST['email'] ?? '')),
                'prefs' => [
                    'sessionNotifications' => isset($_POST['pref_session_notifs']),
                    'showAdvancedTools' => isset($_POST['pref_adv_tools']),
                ],
            ], $token);
            break;
        case 'op_request_decide':
            $r = api_request('/v1/api-admin/operator-requests/decide', 'POST', [
                'requestId' => (string)($_POST['request_id'] ?? ''),
                'decision' => (string)($_POST['decision'] ?? ''),
            ], $token);
            break;
        case 'op_requests_clear_denied':
            $r = api_request('/v1/api-admin/operator-requests/clear-denied', 'POST', [], $token);
            break;
        case 'change_credentials':
            $r = api_request('/v1/api-admin/account/update', 'POST', [
                'currentPassword' => (string)($_POST['current_password'] ?? ''),
                'newUsername' => trim((string)($_POST['new_username'] ?? '')),
                'newPassword' => (string)($_POST['new_password'] ?? ''),
            ], $token);
            break;
    }
    if (($r['status'] ?? 0) === 401 && ($r['body']['error'] ?? '') === 'api_admin_session_invalid') {
        $_SESSION = [];
        flash('err', 'Session expired. Please log in again.');
        redirect('/login');
    }
    if (($r['status'] ?? 0) >= 200 && ($r['status'] ?? 0) < 300) {
        flash('ok', (string)($r['body']['message'] ?? 'Updated successfully.'));
    } else {
        flash('err', (string)($r['body']['message'] ?? $r['body']['error'] ?? 'Action failed.'));
    }
    redirect($backUrl);
}

// Fetch core summary for sidebar + topbar + active tab
$sumRes = api_request('/v1/api-admin/summary', 'GET', null, $token);
if (($sumRes['status'] ?? 0) === 401) {
    $_SESSION = [];
    flash('err', 'Session expired. Please sign in again.');
    redirect('/login');
}
$sum = $sumRes['body'] ?? [];
$stats = $sum['stats'] ?? ['ppi'=>0,'pcd'=>0,'entries'=>0,'pds'=>0,'spi'=>0,'portals'=>0];
$freezes = $sum['freezes'] ?? ['PDS'=>false,'PCD'=>false,'PPI'=>false,'SPI'=>false];
$settings = $sum['settings'] ?? [];
$lists = $sum['lists'] ?? ['allowlist'=>[],'blocklist'=>[]];
$servers = $sum['servers'] ?? [];
$adminProfile = $sum['adminProfile'] ?? [];
$worldSync = $settings['worldSync'] ?? ['enabled'=>false,'weather'=>'clear','timeOfDay'=>1000,'gamerules'=>[]];
$experimentalFeatures = $settings['experimentalFeatures'] ?? ['entityPortalSync'=>false,'customPcdEntries'=>false];
$entityPortalSyncEnabled = !empty($experimentalFeatures['entityPortalSync']);
$customPcdEntriesEnabled = !empty($experimentalFeatures['customPcdEntries']);
$pendingOpCount = (int)($sum['pendingOperatorRequests'] ?? 0);
$updateSummary = $sum['updateSummary'] ?? ['updateAvailable'=>false,'latestTag'=>null,'status'=>'unchecked'];
$updateAvailable = !empty($updateSummary['updateAvailable']);
$recentActivity = $sum['recentActivity'] ?? [];
$freezeCount = count(array_filter($freezes));
$apiOnline = ($sumRes['status'] ?? 0) === 200;

// Tab-specific fetches
$dbInfo = null;
if ($tab === 'database' && $sub === 'connections') {
    $dir = api_request('/v1/api-admin/db/info', 'GET', null, $token);
    if (($dir['status'] ?? 0) === 200 && is_array($dir['body'])) $dbInfo = $dir['body'];
}
$portalsData = ['portals'=>[],'pairs'=>[],'portalsEnabled'=>true];
$entityPolicyData = ['policy'=>['enabled'=>false,'mode'=>'companions_only','allowUnattendedToSleeping'=>false,'allowlist'=>[],'denylist'=>['minecraft:villager_v2'],'pairOverrides'=>[]],'tier0HardBlocked'=>[]];
$entityTransfers = [];
$entityTransfersError = null;
if ($tab === 'portals') {
    $pr = api_request('/v1/api-admin/portals/list', 'GET', null, $token);
    $portalsData = $pr['body'] ?? $portalsData;
    $epr = api_request('/v1/api-admin/settings/entity-transfers', 'GET', null, $token);
    if (($epr['status'] ?? 0) === 200 && is_array($epr['body'])) $entityPolicyData = $epr['body'];
    $etr = api_request('/v1/api-admin/entities/transfers?limit=100', 'GET', null, $token);
    if (($etr['status'] ?? 0) === 200 && is_array($etr['body'])) {
        $entityTransfers = $etr['body']['transfers'] ?? [];
    } else {
        $entityTransfersError = (string)($etr['body']['error'] ?? 'Could not load entity transfers.');
    }
}
$messagesHistory = [];
if ($tab === 'messages') {
    $mr = api_request('/v1/api-admin/messages/history', 'GET', null, $token);
    $messagesHistory = $mr['body']['messages'] ?? [];
}
$spiBlocks = [];
if ($tab === 'spi' && $sub === 'blocks') {
    $sbr = api_request('/v1/api-admin/spi/blocks', 'GET', null, $token);
    $spiBlocks = $sbr['body']['blocks'] ?? [];
}
$spiRequestsData = ['sToARequests' => [], 'aToSPending' => []];
if ($tab === 'spi' && $sub === 'requests') {
    $srr = api_request('/v1/api-admin/spi/requests', 'GET', null, $token);
    if (($srr['status'] ?? 0) === 200 && is_array($srr['body'])) $spiRequestsData = $srr['body'];
}
$ppiList = [];
$selectedPpi = null;
if ($tab === 'ppi') {
    $pr = api_request('/v1/api-admin/ppi/list' . ($q !== '' ? '?q=' . urlencode($q) : ''), 'GET', null, $token);
    $ppiList = $pr['body']['ppis'] ?? [];
    $selPpiId = (string)($_GET['player_id'] ?? '');
    if ($selPpiId !== '') {
        foreach ($ppiList as $row) if (($row['playerId'] ?? '') === $selPpiId) { $selectedPpi = $row; break; }
    } elseif (!empty($ppiList)) {
        $selectedPpi = $ppiList[0];
    }
}
$pcdList = [];
$selectedPcd = null;
$selectedPcdDetail = null;
$selectedPcdRaw = null;
if ($tab === 'pcd') {
    $pr = api_request('/v1/api-admin/pcd/list' . ($q !== '' ? '?q=' . urlencode($q) : ''), 'GET', null, $token);
    $pcdList = $pr['body']['pcds'] ?? [];
    $selPcdId = (string)($_GET['pcd_id'] ?? '');
    if ($selPcdId !== '') {
        foreach ($pcdList as $row) if (($row['pcdId'] ?? '') === $selPcdId) { $selectedPcd = $row; break; }
    } elseif (!empty($pcdList)) {
        $selectedPcd = $pcdList[0];
    }
    if ($selectedPcd && !empty($selectedPcd['pcdId'])) {
        if (!empty($selectedPcd['ownerFbUsername'])) {
            $dr = api_request('/v1/api-admin/pcd/inspect', 'POST', ['pcdId' => $selectedPcd['pcdId'], 'hostFbUsername' => $selectedPcd['ownerFbUsername']], $token);
            if (($dr['status'] ?? 0) === 200) $selectedPcdDetail = $dr['body'];
        }
        $rr = api_request('/v1/api-admin/pcds/' . urlencode($selectedPcd['pcdId']) . '/raw', 'GET', null, $token);
        if (($rr['status'] ?? 0) === 200) $selectedPcdRaw = $rr['body'];
    }
}
$opRequests = [];
$updateReport = null;
if ($tab === 'account') {
    $orr = api_request('/v1/api-admin/operator-requests', 'GET', null, $token);
    $opRequests = $orr['body']['requests'] ?? [];
    if ($sub === 'updates') {
        $forceUpd = (isset($_GET['check']) && $_GET['check'] === '1') ? '?force=1' : '';
        $ur = api_request('/v1/api-admin/updates/check' . $forceUpd, 'GET', null, $token);
        if (($ur['status'] ?? 0) === 200) $updateReport = $ur['body'];
    }
}

$pageMeta = [
    'overview' => ['home', 'Overview', 'FutureBridge API — System status and management.', 'Search...'],
    'database' => ['db', 'Database', 'Global policies, locks, freezes, reset operations and data tools.', 'Search database...'],
    'spi'      => ['spi', 'SPI', 'Manage servers, providers, world sync and operator access.', 'Search servers, SPIs...'],
    'portals'  => ['portals', 'Portals', 'Manage portal links, network flow, and inter-server transfers.', 'Search portals, pairs...'],
    'messages' => ['messages', 'Messages', 'Send announcements and targeted messages to servers or players.', 'Search messages...'],
    'ppi'      => ['ppi', 'PPI', 'Opted-in player profiles (Operator Management).', 'Search PPI (username or UUID)...'],
    'pcd'      => ['pcd', 'PCD', 'Player Cloud Data (persistent player state, import/export & maintenance).', 'Search clouds (name, owner, UUID)...'],
    'account'  => ['key', 'API Account', 'Manage your API credentials, access requests, and preferences.', 'Search account settings...'],
][$tab];

$flash = consume_flash();
$onceSecret = $_SESSION['once_secret'] ?? null;
unset($_SESSION['once_secret']);

render_head($pageMeta[1]);
?>
<div class="app-shell">
  <div id="fb-sidebar-backdrop" class="sidebar-backdrop" aria-hidden="true"></div>
  <aside class="sidebar" aria-label="Dashboard navigation">
    <div class="brand-box">
      <img src="/assets/fb-logo.png" alt="FutureBridge">
      <div>
        <div class="brand-title">FB<sup>Beta</sup></div>
        <div class="brand-sub">FutureBridge · API Dashboard</div>
      </div>
    </div>
    <nav class="nav-list" aria-label="Primary sections">
      <?php
      $navItems = [
          'overview' => ['home', 'Overview', 0],
          'database' => ['db', 'Database', 0],
          'spi'      => ['spi', 'SPI', 0],
          'portals'  => ['portals', 'Portals', 0],
          'messages' => ['messages', 'Messages', 0],
          'ppi'      => ['ppi', 'PPI', 0],
          'pcd'      => ['pcd', 'PCD', 0],
          'account'  => ['key', 'API Account', $pendingOpCount + ($updateAvailable ? 1 : 0)],
      ];
      foreach ($navItems as $key => [$iconName, $label, $badge]): ?>
        <a class="nav-item<?= $tab === $key ? ' active' : '' ?>" href="/dashboard?tab=<?= h($key) ?>"<?= $tab === $key ? ' aria-current="page"' : '' ?>>
          <?= ico($iconName) ?>
          <span><?= h($label) ?></span>
          <?php if ($badge > 0): ?><span class="nav-badge"><?= $badge ?></span><?php endif; ?>
        </a>
      <?php endforeach; ?>
    </nav>
    <div class="sidebar-status">
      <div class="flex items-center gap-1 strong small">
        <span class="mentha-gem<?= $apiOnline ? '' : ' mentha-gem--crimson' ?>" aria-hidden="true"></span>
        <span><?= $apiOnline ? 'API Online' : 'API Offline' ?></span>
      </div>
      <div class="dim small mt-1">v0.9.18<?php if ($updateAvailable): ?> · <a href="/dashboard?tab=account&sub=updates">Update ↑</a><?php endif; ?></div>
      <form method="post" action="/logout" class="mt-2">
        <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
        <button type="submit" class="btn btn-ghost btn-sm w-full"><?= ico('logout') ?> Sign Out</button>
      </form>
    </div>
  </aside>

  <main id="main-content" class="main-area">
    <header class="topbar">
      <div class="page-head">
        <button type="button" id="fb-mobile-menu" class="mobile-menu-btn" aria-label="Open navigation menu" aria-expanded="false"><?= ico('menu') ?></button>
        <div class="page-head-icon" aria-hidden="true"><?= ico($pageMeta[0], 'ico ico-lg') ?></div>
        <div>
          <h1><?= h($pageMeta[1]) ?></h1>
          <p><?= h($pageMeta[2]) ?></p>
        </div>
      </div>
      <div class="topbar-right">
        <form class="search-pill" role="search" method="get" action="/dashboard">
          <input type="hidden" name="tab" value="<?= h($tab) ?>">
          <?= ico('search') ?>
          <label class="sr-only" for="fb-dash-search">Search dashboard</label>
          <input id="fb-dash-search" type="search" name="q" value="<?= h($q) ?>" placeholder="<?= h($pageMeta[3]) ?>">
        </form>
        <?php render_theme_controls(); ?>
        <a class="icon-btn" href="/dashboard?tab=account&sub=access" title="Operator account requests" aria-label="Operator account requests">
          <?= ico('bell') ?>
          <?php if ($pendingOpCount > 0): ?><span class="notif-dot" aria-hidden="true"></span><?php endif; ?>
        </a>
        <a class="icon-btn" href="/dashboard?tab=account" title="API Account" aria-label="API Account">
          <?= ico('user') ?>
        </a>
      </div>
    </header>

    <?php if (!$apiOnline): ?>
      <div class="state-panel state-panel--error mb-2" role="alert">
        <span class="mentha-gem mentha-gem--crimson mentha-gem--lg" aria-hidden="true"></span>
        <h2 class="state-panel__title">FutureBridge API Unreachable</h2>
        <p class="state-panel__desc">The web dashboard could not reach <code><?= h(api_base_url()) ?>/v1/api-admin/summary</code> over the internal network. Verify the API container is healthy and retry.</p>
        <div class="flex gap-1 wrap">
          <a class="btn btn-primary" href="/dashboard?tab=<?= h($tab) ?><?= $sub !== '' ? '&sub=' . h($sub) : '' ?>">Retry Connection</a>
        </div>
      </div>
    <?php endif; ?>

    <?php if ($flash): ?>
      <div class="flash flash-<?= $flash['type'] === 'ok' ? 'ok' : ($flash['type'] === 'warn' ? 'warn' : 'err') ?>" role="status" aria-live="polite">
        <span><?= h($flash['msg']) ?></span>
      </div>
    <?php endif; ?>

    <?php if ($onceSecret): ?>
      <div class="flash flash-warn flash-stack" role="status" aria-live="polite">
        <strong><?= h($onceSecret['title'] ?? 'Save these one-time credentials now (not shown again):') ?></strong>
        <?php foreach ($onceSecret as $sk => $sv): if ($sk === 'title' || $sv === '' || $sv === null) continue; ?>
          <div class="flex items-center gap-2 small">
            <span class="dim min-w-90"><?= h(ucfirst((string)$sk)) ?>:</span>
            <code class="mono"><?= h((string)$sv) ?></code>
            <button type="button" class="btn btn-sm btn-ghost" data-copy="<?= h((string)$sv) ?>">Copy</button>
          </div>
        <?php endforeach; ?>
      </div>
    <?php endif; ?>

    <?php
    // ==================== TAB 1: OVERVIEW ====================
    if ($tab === 'overview'):
    ?>
      <div class="card mb-2">
        <div class="card-header mb-1"><h2 class="card-title">System Summary</h2></div>
        <div class="kpi-strip mb-0">
          <div class="kpi-card"><div class="kpi-icon"><?= ico('db','ico ico-lg') ?></div><div><div class="kpi-label">DB Scopes</div><div class="kpi-value">8</div></div></div>
          <div class="kpi-card"><div class="kpi-icon"><?= ico('spi','ico ico-lg') ?></div><div><div class="kpi-label">SPIs</div><div class="kpi-value"><?= (int)$stats['spi'] ?></div></div></div>
          <div class="kpi-card"><div class="kpi-icon"><?= ico('ppi','ico ico-lg') ?></div><div><div class="kpi-label">PPIs</div><div class="kpi-value"><?= (int)$stats['ppi'] ?></div></div></div>
          <div class="kpi-card"><div class="kpi-icon"><?= ico('pcd','ico ico-lg') ?></div><div><div class="kpi-label">PCDs</div><div class="kpi-value"><?= (int)$stats['pcd'] ?></div></div></div>
          <div class="kpi-card"><div class="kpi-icon"><?= ico('server','ico ico-lg') ?></div><div><div class="kpi-label">PDS Stored</div><div class="kpi-value"><?= (int)$stats['pds'] ?></div></div></div>
          <div class="kpi-card"><div class="kpi-icon"><?= ico('code','ico ico-lg') ?></div><div><div class="kpi-label">PCDC Entries</div><div class="kpi-value"><?= (int)$stats['entries'] ?></div></div></div>
          <div class="kpi-card"><div class="kpi-icon"><?= ico('portals','ico ico-lg') ?></div><div><div class="kpi-label">Portals</div><div class="kpi-value"><?= (int)$stats['portals'] ?></div></div></div>
        </div>
      </div>

      <div class="grid-main-side mb-2">
        <div class="card">
          <div class="card-header">
            <h2 class="card-title">Servers</h2>
            <a class="btn btn-sm btn-ghost" href="/dashboard?tab=spi">Manage Servers →</a>
          </div>
          <div class="stack-sm">
            <?php if (empty($servers)): ?>
              <div class="state-panel state-panel--compact">
                <span class="mentha-gem mentha-gem--silver" aria-hidden="true"></span>
                <div class="state-panel__title">No Servers Registered Yet</div>
                <p class="state-panel__desc">Enroll your first Bedrock Dedicated Server via A-to-S token or approve an incoming S-to-A request.</p>
                <a class="btn btn-sm btn-primary" href="/dashboard?tab=spi&sub=requests">Open SPI Requests</a>
              </div>
            <?php else: foreach ($servers as $srv):
              $online = ($srv['status'] ?? '') === 'online';
            ?>
              <div class="server-row">
                <div class="flex items-center gap-2">
                  <?= ico('server') ?>
                  <div>
                    <div class="strong"><?= h($srv['serverName'] ?: $srv['serverId']) ?></div>
                    <div class="flex items-center gap-1 mt-1">
                      <?php if (!empty($srv['isHomeServer'])): ?><span class="badge badge-home">HOME</span><?php endif; ?>
                      <span class="badge mono"><?= h($srv['serverId']) ?></span>
                    </div>
                  </div>
                </div>
                <div class="flex items-center gap-2">
                  <span class="flex items-center gap-1 small"><span class="status-dot <?= $online ? 'dot-green' : 'dot-gray' ?>"></span><?= h(ucfirst((string)$srv['status'])) ?></span>
                  <form method="post" action="/dashboard"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="spi_wake"><input type="hidden" name="return_tab" value="overview"><input type="hidden" name="server_id" value="<?= h($srv['serverId']) ?>"><button class="btn btn-sm" title="Send wake trigger" aria-label="Send wake trigger">▷</button></form>
                </div>
              </div>
            <?php endforeach; endif; ?>
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <h2 class="card-title">System Controls</h2>
            <a class="btn btn-sm btn-ghost" href="/dashboard?tab=database">View All →</a>
          </div>
          <div class="grid-2 gap-2">
            <a class="tile-btn" href="/dashboard?tab=database&sub=policies"><?= ico('bolt','ico ico-lg') ?><span>Policies</span></a>
            <a class="tile-btn" href="/dashboard?tab=database&sub=freezes"><?= ico('snow','ico ico-lg') ?><span>Freezes</span></a>
            <a class="tile-btn" href="/dashboard?tab=database&sub=resets"><?= ico('sliders','ico ico-lg') ?><span>Refactors</span></a>
            <a class="tile-btn" href="/dashboard?tab=database&sub=resets"><?= ico('refresh','ico ico-lg') ?><span>Reset</span></a>
          </div>
        </div>
      </div>

      <div class="card mb-2">
        <div class="card-header mb-1"><h2 class="card-title">Quick Access</h2></div>
        <div class="grid-4">
          <a class="quick-link-card" href="/dashboard?tab=database"><div class="flex items-center gap-2"><?= ico('db') ?><div><div class="strong">Database</div><div class="dim small">Policies, locks, data</div></div></div><span>→</span></a>
          <a class="quick-link-card" href="/dashboard?tab=spi"><div class="flex items-center gap-2"><?= ico('spi') ?><div><div class="strong">SPI &amp; Servers</div><div class="dim small">Providers, allowlists</div></div></div><span>→</span></a>
          <a class="quick-link-card" href="/dashboard?tab=portals"><div class="flex items-center gap-2"><?= ico('portals') ?><div><div class="strong">Portals</div><div class="dim small">Links, flow, pairs</div></div></div><span>→</span></a>
          <a class="quick-link-card" href="/dashboard?tab=pcd"><div class="flex items-center gap-2"><?= ico('ppi') ?><div><div class="strong">Player Data</div><div class="dim small">PPI &amp; PCD tools</div></div></div><span>→</span></a>
        </div>
      </div>

      <div class="grid-main-side">
        <div class="card">
          <div class="card-header"><h2 class="card-title">Recent Activity</h2><span class="badge">Audit</span></div>
          <?php if (empty($recentActivity)): ?>
            <div class="state-panel state-panel--compact">
              <span class="mentha-gem mentha-gem--silver" aria-hidden="true"></span>
              <div class="state-panel__title">No Audit Events Yet</div>
              <p class="state-panel__desc">Recent administrative actions and security events will appear here automatically.</p>
            </div>
          <?php else: foreach ($recentActivity as $ev): ?>
            <div class="activity-row">
              <div class="flex items-center gap-2">
                <span class="status-dot <?= in_array(($ev['outcome'] ?? ''), ['denied','error'], true) ? 'dot-red' : 'dot-green' ?>"></span>
                <span><strong><?= h($ev['eventType']) ?></strong> <span class="muted"><?= h($ev['outcome'] ?? '') ?></span><?php if (!empty($ev['serverId'])): ?> <span class="badge"><?= h($ev['serverId']) ?></span><?php endif; ?></span>
              </div>
              <span class="dim small"><?= h(fmt_date($ev['createdAt'] ?? null)) ?></span>
            </div>
          <?php endforeach; endif; ?>
        </div>
        <div class="card">
          <div class="card-header"><h2 class="card-title">System Health</h2></div>
          <div class="health-banner<?= (!empty($settings['panicMode']) || !empty($settings['lockdownMode'])) ? ' warn' : '' ?>">
            <?= ico('check') ?>
            <span><?php
              if (!empty($settings['lockdownMode'])) echo 'LOCKDOWN MODE ACTIVE';
              elseif (!empty($settings['panicMode'])) echo 'PANIC MODE ACTIVE';
              else echo 'All systems operational';
            ?></span>
          </div>
          <div class="grid-2 gap-2 mt-2">
            <div><div class="dim small">API Uptime</div><div class="strong"><?= h(fmt_uptime((int)($sum['uptimeSeconds'] ?? 0))) ?></div></div>
            <div><div class="dim small">Database</div><div class="flex items-center gap-1 strong"><span class="status-dot dot-green"></span>Online</div></div>
            <div><div class="dim small">Last PDS Save</div><div class="strong small"><?= h(fmt_date($sum['lastPdsSaveAt'] ?? null)) ?></div></div>
            <div><div class="dim small">Difficulty</div><div class="strong"><?= h(strtoupper((string)($settings['difficulty'] ?? 'normal'))) ?></div></div>
          </div>
        </div>
      </div>

    <?php
    // ==================== TAB 2: DATABASE ====================
    elseif ($tab === 'database'):
      $sub = $sub ?: 'policies';
      $totalRecords = (int)$stats['spi'] + (int)$stats['ppi'] + (int)$stats['pcd'] + (int)$stats['pds'] + (int)$stats['entries'] + (int)$stats['portals'];
    ?>
      <div class="kpi-strip">
        <div class="kpi-card"><div class="kpi-icon"><?= ico('db','ico ico-lg') ?></div><div><div class="kpi-label">Architecture</div><div class="kpi-value sm"><?= ($sum['architectureMode'] ?? 'communal') === 'individual' ? 'Individual' : 'Communal' ?></div></div></div>
        <div class="kpi-card"><div class="kpi-icon"><?= ico('spi','ico ico-lg') ?></div><div><div class="kpi-label">Records</div><div class="kpi-value"><?= $totalRecords ?></div></div></div>
        <div class="kpi-card"><div class="kpi-icon"><?= ico('lock','ico ico-lg') ?></div><div><div class="kpi-label">Tables (PEN/STEN)</div><div class="kpi-value sm">19 / 13</div></div></div>
        <div class="kpi-card"><div class="kpi-icon"><?= ico('snow','ico ico-lg') ?></div><div><div class="kpi-label">Freezes</div><div class="kpi-value"><?= $freezeCount ?></div></div></div>
        <div class="kpi-card"><div class="kpi-icon"><?= ico('refresh','ico ico-lg') ?></div><div><div class="kpi-label">World Sync</div><div class="kpi-value sm <?= !empty($worldSync['enabled']) ? 'ok' : '' ?>"><?= !empty($worldSync['enabled']) ? 'ON' : 'OFF' ?></div></div></div>
        <div class="kpi-card"><div class="kpi-icon"><?= ico('shield','ico ico-lg') ?></div><div><div class="kpi-label">Health</div><div class="kpi-value sm ok">● Healthy</div></div></div>
      </div>

      <div class="subtabs">
        <?php foreach (['policies'=>'Policies & Modes','freezes'=>'Freezes','resets'=>'Resets & Refactor','connections'=>'Architecture & /db'] as $sk => $sl): ?>
          <a class="subtab<?= $sub === $sk ? ' active' : '' ?>" href="/dashboard?tab=database&sub=<?= $sk ?>"><?= h($sl) ?></a>
        <?php endforeach; ?>
      </div>

      <?php if ($sub === 'connections'):
        $archMode = (string)($dbInfo['architectureMode'] ?? ($sum['architectureMode'] ?? 'communal'));
        $penDb = (string)($dbInfo['penDatabase'] ?? ($sum['penDatabase'] ?? 'futurebridge'));
        $stenDb = (string)($dbInfo['stenDatabase'] ?? ($sum['stenDatabase'] ?? 'futurebridge'));
        $adminerOn = !empty($dbInfo['adminerEnabled']) || !empty($sum['dbAdminerEnabled']);
        $sshCmd = 'ssh -L 3307:127.0.0.1:3306 agent@fb.dynamintworks.com';
      ?>
        <div class="grid-main-side">
          <div class="card">
            <div class="card-header">
              <div class="card-title-wrap"><?= ico('db') ?><h2 class="card-title">PEN / STEN Architecture</h2></div>
              <span class="badge <?= $archMode === 'individual' ? 'badge-green' : '' ?>"><?= $archMode === 'individual' ? 'Individual (Locked)' : 'Communal (Locked)' ?></span>
            </div>
            <p class="muted small mt-0">
              <?= $archMode === 'individual'
                ? 'PEN (Player Environment) and STEN (Stance Environment) are isolated into two separate MariaDB databases with zero cross-database foreign keys.'
                : 'Both PEN (Player Environment) and STEN (Stance Environment) share a single MariaDB database. Changing modes requires a Factory Reset with architecture unlock.' ?>
            </p>
            <div class="grid-2 mt-2">
              <div class="card-recessed">
                <div class="flex justify-between items-center mb-1"><strong>PEN Database</strong><span class="mono small"><?= h($penDb) ?></span></div>
                <div class="pill-list">
                  <?php foreach (($dbInfo['penTables'] ?? ['fb_ppi','fb_pcds','fb_pcd_chest','fb_state_snapshots','fb_ppi_blocks']) as $t): ?>
                    <span class="table-pill pen"><?= h($t) ?></span>
                  <?php endforeach; ?>
                </div>
              </div>
              <div class="card-recessed">
                <div class="flex justify-between items-center mb-1"><strong>STEN Database</strong><span class="mono small"><?= h($stenDb) ?></span></div>
                <div class="pill-list">
                  <?php foreach (($dbInfo['stenTables'] ?? ['fb_sten_servers','fb_spi_requests','fb_portals','fb_settings','fb_api_admin']) as $t): ?>
                    <span class="table-pill sten"><?= h($t) ?></span>
                  <?php endforeach; ?>
                </div>
              </div>
            </div>
          </div>

          <div class="stack">
            <div class="card">
              <div class="card-header"><div class="card-title-wrap"><?= ico('external') ?><h2 class="card-title">Web DB Console (/db)</h2></div><span class="badge <?= $adminerOn ? 'badge-green' : 'badge-yellow' ?>"><?= $adminerOn ? 'Enabled' : 'Disabled' ?></span></div>
              <p class="muted small mt-0">Optional Adminer interface mounted at <span class="mono">&lt;api_url&gt;/db</span>. Keep this disabled in production unless protected behind HTTPS + Caddy basic auth.</p>
              <?php if ($adminerOn): ?>
                <a class="btn btn-primary w-full" href="/db" target="_blank" rel="noopener"><?= ico('external') ?> Open /db Console</a>
              <?php else: ?>
                <div class="code-box">FB_DB_ADMINER_ENABLED=true
docker compose --profile web --profile db-console up -d</div>
              <?php endif; ?>
            </div>
            <div class="card">
              <div class="card-header"><div class="card-title-wrap"><?= ico('lock') ?><h2 class="card-title">DBeaver Connection (Recommended)</h2></div></div>
              <p class="muted small mt-0">DBeaver speaks native MariaDB TCP (port 3306). On a VPS, keep MariaDB bound to <span class="mono">127.0.0.1:3306</span> and connect via SSH tunnel:</p>
              <div class="code-box mb-1"><?= h($sshCmd) ?></div>
              <button type="button" class="btn btn-sm" data-copy="<?= h($sshCmd) ?>"><?= ico('copy') ?> Copy SSH Tunnel</button>
              <div class="dim small mt-2">
                Host: <span class="mono">127.0.0.1</span> · Port: <span class="mono">3307</span> (or <span class="mono">3306</span> locally)<br>
                Databases: <span class="mono"><?= h($penDb) ?></span><?= $penDb !== $stenDb ? ', <span class="mono">' . h($stenDb) . '</span>' : '' ?><br>
                User: <span class="mono"><?= h((string)($dbInfo['dbUser'] ?? 'futurebridge')) ?></span>
              </div>
            </div>
          </div>
        </div>
      <?php elseif ($sub === 'freezes'): ?>
        <div class="card max-w-680">
          <div class="card-header"><div class="card-title-wrap"><?= ico('snow') ?><h2 class="card-title">Global Freezes</h2></div></div>
          <p class="muted small mt-0">Freeze individual FutureBridge data scopes globally. Refactoring and factory resets remain blocked until all scopes are unfrozen.</p>
          <?php foreach (['PDS','PCD','PPI','SPI'] as $sc): $fr = !empty($freezes[$sc]); ?>
            <div class="policy-row">
              <div class="flex items-center gap-2"><strong><?= $sc ?></strong><span class="small muted"><span class="status-dot <?= $fr ? 'dot-red' : 'dot-green' ?>"></span> <?= $fr ? 'Frozen' : 'Active' ?></span></div>
              <form method="post" action="/dashboard">
                <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                <input type="hidden" name="return_tab" value="database">
                <input type="hidden" name="return_sub" value="freezes">
                <input type="hidden" name="action" value="toggle_freeze">
                <input type="hidden" name="scope" value="<?= $sc ?>">
                <input type="hidden" name="frozen" value="<?= $fr ? '0' : '1' ?>">
                <button class="btn btn-sm btn-danger" type="submit"><?= ico('snow') ?> <?= $fr ? 'Unfreeze' : 'Freeze' ?></button>
              </form>
            </div>
          <?php endforeach; ?>
        </div>
      <?php elseif ($sub === 'resets'): ?>
        <div class="grid-2">
          <div class="card">
            <div class="card-header"><div class="card-title-wrap"><?= ico('code') ?><h2 class="card-title">Refactor IDs</h2></div></div>
            <p class="muted small mt-0">Regenerates UUIDs/keys across the selected scope (useful after a suspected breach). Connected players may need to rejoin.</p>
            <div class="flex wrap gap-1 mt-2">
              <?php foreach (['PDS','PCD','PPI','SPI'] as $sc): ?>
                <form method="post" action="/dashboard" data-confirm-title="Refactor <?= $sc ?> IDs?" data-confirm="Refactor all <?= $sc ?> IDs? Connected players may need to rejoin.">
                  <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                  <input type="hidden" name="return_tab" value="database">
                  <input type="hidden" name="return_sub" value="resets">
                  <input type="hidden" name="action" value="refactor_scope">
                  <input type="hidden" name="scope" value="<?= $sc ?>">
                  <button class="btn btn-sm" type="submit"><?= ico('refresh') ?> Refactor <?= $sc ?></button>
                </form>
              <?php endforeach; ?>
            </div>
          </div>

          <div class="card">
            <div class="card-header"><div class="card-title-wrap"><?= ico('db') ?><h2 class="card-title">Reset / Wipe Data</h2></div><span class="badge"><?= ico('lock') ?> Requires API Password</span></div>
            <p class="muted small mt-0">Irreversibly wipes selected records or resets the entire database to initial state.</p>
            <form method="post" action="/dashboard" data-confirm-title="Execute Database Reset?" data-confirm="This reset operation is irreversible. Continue?">
              <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
              <input type="hidden" name="return_tab" value="database">
              <input type="hidden" name="return_sub" value="resets">
              <input type="hidden" name="action" value="reset_db">
              <div class="field"><select name="target" aria-label="Reset target">
                <option value="pds">Wipe PDS Snapshots</option>
                <option value="pcd">Wipe PCDs &amp; Entries</option>
                <option value="ppi">Wipe PPIs</option>
                <option value="spi">Wipe SPIs</option>
                <option value="factory">Factory Reset Entire DB</option>
              </select></div>
              <label class="inline-check">
                <input type="checkbox" name="reset_architecture" value="1">
                <span>Also reset API Admin &amp; unlock Architecture Mode (only applies to Factory Reset; re-runs <code>/setup</code>)</span>
              </label>
              <div class="flex gap-1 wrap">
                <input type="password" name="confirm_password" placeholder="Re-enter API Password" required>
                <button class="btn btn-danger" type="submit"><?= ico('trash') ?> Execute Reset</button>
              </div>
            </form>
          </div>
        </div>
      <?php else: ?>
        <div class="card max-w-860">
          <div class="card-header"><div class="card-title-wrap"><?= ico('sliders') ?><h2 class="card-title">Global Policies &amp; Emergency Modes</h2></div></div>
          <?php
          $policyRows = [
              ['toggle_force_auto', 'forceAutoIfSync', 'Force Auto IF-Sync', 'Manual /store & /restore ops-only when ON.'],
              ['toggle_shared_pcd', 'sharedPcdEnabled', 'Shared PCD Feature', 'OFF kicks secondary members & resets shared clouds.'],
              ['toggle_cross_msg', 'crossMessagingEnabled', 'Cross-Messaging', 'Server-wide toggle for portal-linked chat & death relay.'],
              ['toggle_home_respawn', 'homeRespawnEnabled', 'Death-to-Home Respawn', 'Send players who die on other servers to the single Home Server.'],
          ];
          foreach ($policyRows as [$actionName, $key, $title, $desc]):
            $on = ($settings[$key] ?? true) !== false;
          ?>
            <div class="policy-row">
              <div><div class="policy-title"><?= h($title) ?></div><div class="policy-sub"><?= h($desc) ?></div></div>
              <form method="post" action="/dashboard">
                <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                <input type="hidden" name="return_tab" value="database">
                <input type="hidden" name="return_sub" value="policies">
                <input type="hidden" name="action" value="<?= h($actionName) ?>">
                <input type="hidden" name="enabled" value="<?= $on ? '0' : '1' ?>">
                <button type="submit" class="toggle-btn<?= $on ? ' on' : '' ?>" title="Toggle <?= h($title) ?>" aria-label="Toggle <?= h($title) ?>" aria-pressed="<?= $on ? 'true' : 'false' ?>"></button>
              </form>
            </div>
          <?php endforeach; ?>

          <div class="policy-row">
            <div><div class="policy-title">Game Difficulty (Synced)</div><div class="policy-sub">Enforced across all connected Bedrock servers.</div></div>
            <form method="post" action="/dashboard" class="flex items-center gap-1">
              <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
              <input type="hidden" name="return_tab" value="database">
              <input type="hidden" name="return_sub" value="policies">
              <input type="hidden" name="action" value="set_difficulty">
              <select name="difficulty" class="w-136" aria-label="Synced difficulty">
                <?php foreach (['peaceful','easy','normal','hard'] as $d): ?>
                  <option value="<?= $d ?>"<?= ($settings['difficulty'] ?? 'normal') === $d ? ' selected' : '' ?>><?= ucfirst($d) ?></option>
                <?php endforeach; ?>
              </select>
              <button class="btn btn-sm" type="submit">Apply</button>
            </form>
          </div>

          <div class="policy-row">
            <div><div class="policy-title">Panic Mode</div><div class="policy-sub">API instability safety pause (operators stay connected).</div></div>
            <form method="post" action="/dashboard" data-confirm-title="<?= !empty($settings['panicMode']) ? 'Disable Panic Mode?' : 'Activate Panic Mode?' ?>" data-confirm="<?= !empty($settings['panicMode']) ? 'Resume normal player sync across connected servers?' : 'Pause non-operator player sync due to API instability?' ?>">
              <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
              <input type="hidden" name="return_tab" value="database">
              <input type="hidden" name="return_sub" value="policies">
              <input type="hidden" name="action" value="toggle_panic">
              <input type="hidden" name="enabled" value="<?= !empty($settings['panicMode']) ? '0' : '1' ?>">
              <button class="btn btn-sm btn-danger" type="submit"><?= !empty($settings['panicMode']) ? 'Disable Panic' : 'Activate Panic' ?></button>
            </form>
          </div>

          <div class="policy-row">
            <div><div class="policy-title">Lockdown Mode</div><div class="policy-sub">Breach response: freezes ALL scopes &amp; halts sync.</div></div>
            <form method="post" action="/dashboard" class="flex items-center gap-1" data-confirm-title="<?= !empty($settings['lockdownMode']) ? 'Lift Lockdown Mode?' : 'Activate Lockdown Mode?' ?>" data-confirm="<?= !empty($settings['lockdownMode']) ? 'Lift Lockdown Mode and unlock frozen scopes?' : 'Breach response freezes ALL scopes (PDS, PCD, PPI, SPI) and halts cross-server sync immediately.' ?>">
              <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
              <input type="hidden" name="return_tab" value="database">
              <input type="hidden" name="return_sub" value="policies">
              <input type="hidden" name="action" value="toggle_lockdown">
              <input type="hidden" name="enabled" value="<?= !empty($settings['lockdownMode']) ? '0' : '1' ?>">
              <?php if (!empty($settings['lockdownMode'])): ?><input type="password" name="confirm_password" placeholder="API Password" required class="w-136"><?php endif; ?>
              <button class="btn btn-sm btn-danger" type="submit"><?= !empty($settings['lockdownMode']) ? 'Lift Lockdown' : 'Activate Lockdown' ?></button>
            </form>
          </div>
        </div>
      <?php endif; ?>

    <?php
    // ==================== TAB 3: SPI ====================
    elseif ($tab === 'spi'):
      $sub = $sub ?: 'servers';
      $enrolledServers = array_values(array_filter($servers, fn($s) => ($s['status'] ?? '') !== 'pending_approval'));
      $pendingReqBadge = (int)($sum['pendingSpiRequests'] ?? 0) + (int)($sum['pendingAToSServers'] ?? 0);
    ?>
      <div class="kpi-strip">
        <div class="kpi-card"><div class="kpi-icon"><?= ico('server','ico ico-lg') ?></div><div><div class="kpi-label">Enrolled SPI</div><div class="kpi-value"><?= count($enrolledServers) ?></div></div></div>
        <div class="kpi-card"><div class="kpi-icon"><?= ico('code','ico ico-lg') ?></div><div><div class="kpi-label">Pending Requests</div><div class="kpi-value"><?= $pendingReqBadge ?></div></div></div>
        <div class="kpi-card"><div class="kpi-icon"><?= ico('shield','ico ico-lg') ?></div><div><div class="kpi-label">Allowlist</div><div class="kpi-value"><?= count($lists['allowlist'] ?? []) ?></div></div></div>
        <div class="kpi-card"><div class="kpi-icon"><?= ico('lock','ico ico-lg') ?></div><div><div class="kpi-label">Blocklist</div><div class="kpi-value"><?= count($lists['blocklist'] ?? []) ?></div></div></div>
      </div>

      <div class="subtabs">
        <a class="subtab<?= $sub === 'servers' ? ' active' : '' ?>" href="/dashboard?tab=spi&sub=servers">Servers</a>
        <a class="subtab<?= $sub === 'requests' ? ' active' : '' ?>" href="/dashboard?tab=spi&sub=requests">Requests<?php if ($pendingReqBadge > 0): ?> <span class="badge badge-yellow"><?= $pendingReqBadge ?></span><?php endif; ?></a>
        <a class="subtab<?= $sub === 'lists' ? ' active' : '' ?>" href="/dashboard?tab=spi&sub=lists">Allowlist &amp; Blocklist</a>
        <a class="subtab<?= $sub === 'blocks' ? ' active' : '' ?>" href="/dashboard?tab=spi&sub=blocks">Player Blocks</a>
        <a class="subtab<?= $sub === 'worldsync' ? ' active' : '' ?>" href="/dashboard?tab=spi&sub=worldsync">World Sync</a>
      </div>

      <div class="grid-main-side">
        <div class="stack">
          <?php if ($sub === 'requests'):
            $sToAList = $spiRequestsData['sToARequests'] ?? [];
            $aToSList = $spiRequestsData['aToSPending'] ?? [];
          ?>
            <div class="card">
              <div class="card-header"><div><h2 class="card-title">Pending S-to-A Setup Requests (<?= count($sToAList) ?>)</h2><p class="card-desc">Servers requesting enrollment via <code>/futurebridge:setup</code> → <strong>S-to-A Setup</strong>. Requests expire and auto-discard after <strong>5 minutes</strong>. Allowlisted servers skip approval when Allowlist is ON.</p></div></div>
              <?php if (empty($sToAList)): ?>
                <div class="state-panel state-panel--compact">
                  <span class="mentha-gem mentha-gem--silver" aria-hidden="true"></span>
                  <div class="state-panel__title">No Pending S-to-A Requests</div>
                  <p class="state-panel__desc">Incoming server enrollment requests from <code>/futurebridge:setup</code> will appear here for approval.</p>
                </div>
              <?php else: ?>
              <div class="table-wrap"><table class="fb-table">
                <thead><tr><th>Server</th><th>Provider / MC</th><th>Home?</th><th>Expires In</th><th>Actions</th></tr></thead>
                <tbody>
                <?php foreach ($sToAList as $rq):
                  $rem = (int)($rq['remainingSeconds'] ?? 0);
                  $mm = intdiv($rem, 60); $ss = $rem % 60;
                ?>
                  <tr>
                    <td><div class="strong"><?= h($rq['displayName'] ?: $rq['serverId']) ?></div><div class="dim small mono"><?= h($rq['serverId']) ?></div></td>
                    <td><div><?= h($rq['serverProvider'] ?: 'Self-hosted') ?></div><div class="dim small">MC <?= h($rq['mcVersion'] ?: '—') ?></div></td>
                    <td><?= !empty($rq['isHomeServer']) ? '<span class="badge badge-home">HOME</span>' : '<span class="dim small">No</span>' ?></td>
                    <td><span class="badge <?= $rem < 60 ? 'badge-red' : 'badge-yellow' ?>"><?= sprintf('%d:%02d', $mm, $ss) ?></span></td>
                    <td>
                      <div class="flex gap-1">
                        <form method="post" action="/dashboard"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="return_tab" value="spi"><input type="hidden" name="return_sub" value="requests"><input type="hidden" name="action" value="spi_request_decide"><input type="hidden" name="request_id" value="<?= h($rq['requestId']) ?>"><input type="hidden" name="decision" value="approve"><button class="btn btn-sm btn-primary" type="submit">Approve</button></form>
                        <form method="post" action="/dashboard" data-confirm-title="Decline Enrollment Request?" data-confirm="Decline and discard request for <?= h($rq['serverId']) ?>?"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="return_tab" value="spi"><input type="hidden" name="return_sub" value="requests"><input type="hidden" name="action" value="spi_request_decide"><input type="hidden" name="request_id" value="<?= h($rq['requestId']) ?>"><input type="hidden" name="decision" value="decline"><button class="btn btn-sm btn-danger" type="submit">Decline</button></form>
                      </div>
                    </td>
                  </tr>
                <?php endforeach; ?>
                </tbody>
              </table></div>
              <?php endif; ?>
            </div>

            <div class="card">
              <div class="card-header"><div><h2 class="card-title">Pending A-to-S Pre-Created Servers (<?= count($aToSList) ?>)</h2><p class="card-desc">No time limit. Enter the one-time Enrollment Token in-game via <code>/futurebridge:setup</code> → <strong>A-to-S Setup</strong>. Token is deleted permanently once redeemed.</p></div></div>
              <?php if (empty($aToSList)): ?>
                <div class="state-panel state-panel--compact">
                  <span class="mentha-gem mentha-gem--silver" aria-hidden="true"></span>
                  <div class="state-panel__title">No Pre-Created Servers Awaiting Enrollment</div>
                  <p class="state-panel__desc">Use the Create SPI (A-to-S Setup) panel on the right to generate a one-time enrollment token.</p>
                </div>
              <?php else: ?>
              <div class="table-wrap"><table class="fb-table">
                <thead><tr><th>Server</th><th>Provider / MC</th><th>Endpoint</th><th>Status</th><th>Action</th></tr></thead>
                <tbody>
                <?php foreach ($aToSList as $ps): ?>
                  <tr>
                    <td><div class="strong"><?= h($ps['displayName'] ?: $ps['serverId']) ?></div><div class="dim small mono"><?= h($ps['serverId']) ?></div></td>
                    <td><div><?= h($ps['serverProvider'] ?: 'Self-hosted') ?></div><div class="dim small">MC <?= h($ps['mcVersion'] ?: '—') ?></div></td>
                    <td class="mono small"><?= h($ps['transferHost'] ?: '—') ?>:<?= h((string)($ps['transferPort'] ?: '—')) ?></td>
                    <td><span class="badge badge-gray">Awaiting Token · No Expiry</span></td>
                    <td>
                      <form method="post" action="/dashboard" data-confirm-title="Cancel Pending SPI?" data-confirm="Cancel &amp; remove pending SPI <?= h($ps['serverId']) ?>?"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="return_tab" value="spi"><input type="hidden" name="return_sub" value="requests"><input type="hidden" name="action" value="spi_revoke"><input type="hidden" name="server_id" value="<?= h($ps['serverId']) ?>"><button class="btn btn-sm btn-danger" type="submit">Cancel</button></form>
                    </td>
                  </tr>
                <?php endforeach; ?>
                </tbody>
              </table></div>
              <?php endif; ?>
            </div>
          <?php elseif ($sub === 'blocks'): ?>
            <div class="card">
              <div class="card-header"><div><h2 class="card-title">PPI Player Blocks (Server &amp; Global Bans)</h2><p class="card-desc">Players blocked from connecting to specific registered servers or all servers (<code>*</code>).</p></div></div>
              <?php if (empty($spiBlocks)): ?>
                <div class="state-panel state-panel--compact">
                  <span class="mentha-gem mentha-gem--silver" aria-hidden="true"></span>
                  <div class="state-panel__title">No Players Currently Blocked</div>
                  <p class="state-panel__desc">Server-specific and global player blocks applied from the PPI tab will be listed here.</p>
                </div>
              <?php else: ?>
              <div class="table-wrap"><table class="fb-table">
                <thead><tr><th>Player</th><th>Scope</th><th>Reason</th><th>By</th><th>Action</th></tr></thead>
                <tbody>
                <?php foreach ($spiBlocks as $blk): ?>
                  <tr>
                    <td><strong><?= h($blk['fbUsername'] ?: 'Player') ?></strong><div class="dim mono small"><?= h(substr((string)$blk['playerId'],0,12)) ?>…</div></td>
                    <td><span class="badge <?= ($blk['serverId']??'')==='*' ? 'badge-red' : 'badge-yellow' ?>"><?= ($blk['serverId']??'')==='*' ? 'ALL SERVERS' : h($blk['serverId']) ?></span></td>
                    <td class="small muted"><?= h($blk['reason'] ?: '—') ?></td>
                    <td class="small dim"><?= h($blk['blockedBy'] ?: '—') ?></td>
                    <td>
                      <form method="post" action="/dashboard">
                        <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                        <input type="hidden" name="return_tab" value="spi">
                        <input type="hidden" name="return_sub" value="blocks">
                        <input type="hidden" name="action" value="ppi_action">
                        <input type="hidden" name="player_id" value="<?= h($blk['playerId']) ?>">
                        <input type="hidden" name="server_id" value="<?= h($blk['serverId']) ?>">
                        <input type="hidden" name="ppi_op" value="unblock">
                        <button class="btn btn-sm" type="submit">Unblock</button>
                      </form>
                    </td>
                  </tr>
                <?php endforeach; ?>
                </tbody>
              </table></div>
              <?php endif; ?>
            </div>
          <?php elseif ($sub === 'lists'): ?>
            <div class="card">
              <div class="card-header">
                <h2 class="card-title">Allowlist &amp; Blocklist</h2>
                <form method="post" action="/dashboard"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="return_tab" value="spi"><input type="hidden" name="return_sub" value="lists"><input type="hidden" name="action" value="toggle_allowlist"><input type="hidden" name="enabled" value="<?= !empty($settings['allowlistEnabled']) ? '0' : '1' ?>"><button class="toggle-btn<?= !empty($settings['allowlistEnabled']) ? ' on' : '' ?>" type="submit" aria-label="Toggle Allowlist" aria-pressed="<?= !empty($settings['allowlistEnabled']) ? 'true' : 'false' ?>"></button></form>
              </div>
              <div class="grid-2">
                <div>
                  <h3 class="small muted mt-0">ALLOWLIST</h3>
                  <?php if (empty($lists['allowlist'])): ?><p class="muted small">No servers allowlisted.</p><?php endif; ?>
                  <?php foreach (($lists['allowlist'] ?? []) as $sid): ?>
                    <div class="policy-row"><span class="mono"><?= h($sid) ?></span><form method="post" action="/dashboard"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="return_tab" value="spi"><input type="hidden" name="return_sub" value="lists"><input type="hidden" name="action" value="list_mutate"><input type="hidden" name="list" value="allowlist"><input type="hidden" name="op" value="remove"><input type="hidden" name="server_id" value="<?= h($sid) ?>"><button class="btn btn-sm btn-danger">Remove</button></form></div>
                  <?php endforeach; ?>
                  <form method="post" action="/dashboard" class="flex gap-1 mt-2"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="return_tab" value="spi"><input type="hidden" name="return_sub" value="lists"><input type="hidden" name="action" value="list_mutate"><input type="hidden" name="list" value="allowlist"><input type="hidden" name="op" value="add"><input type="text" name="server_id" placeholder="server_id" required><button class="btn btn-sm btn-primary">Add</button></form>
                </div>
                <div>
                  <h3 class="small muted mt-0">BLOCKLIST</h3>
                  <?php if (empty($lists['blocklist'])): ?><p class="muted small">No servers blocklisted.</p><?php endif; ?>
                  <?php foreach (($lists['blocklist'] ?? []) as $sid): ?>
                    <div class="policy-row"><span class="mono"><?= h($sid) ?></span><form method="post" action="/dashboard"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="return_tab" value="spi"><input type="hidden" name="return_sub" value="lists"><input type="hidden" name="action" value="list_mutate"><input type="hidden" name="list" value="blocklist"><input type="hidden" name="op" value="remove"><input type="hidden" name="server_id" value="<?= h($sid) ?>"><button class="btn btn-sm">Unblock</button></form></div>
                  <?php endforeach; ?>
                  <form method="post" action="/dashboard" class="flex gap-1 mt-2"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="return_tab" value="spi"><input type="hidden" name="return_sub" value="lists"><input type="hidden" name="action" value="list_mutate"><input type="hidden" name="list" value="blocklist"><input type="hidden" name="op" value="add"><input type="text" name="server_id" placeholder="server_id" required><button class="btn btn-sm btn-danger">Block</button></form>
                </div>
              </div>
            </div>
          <?php elseif ($sub === 'worldsync'):
            $gr = $worldSync['gamerules'] ?? [];
            $grEn = !empty($worldSync['gamerulesEnabled']);
            $wxEn = !empty($worldSync['weatherEnabled']);
            $tmEn = !empty($worldSync['timeEnabled']);
          ?>
            <div class="stack">
              <!-- Card 0: World Difficulty (Synced across all enrolled servers) -->
              <div class="card">
                <div class="card-header wrap">
                  <div><h2 class="card-title">World Difficulty (Synced)</h2><p class="card-desc">Enforced across all connected Bedrock servers on heartbeat.</p></div>
                  <form method="post" action="/dashboard" class="flex items-center gap-2">
                    <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                    <input type="hidden" name="return_tab" value="spi">
                    <input type="hidden" name="return_sub" value="worldsync">
                    <input type="hidden" name="action" value="set_difficulty">
                    <select name="difficulty" class="min-w-140" aria-label="World difficulty">
                      <?php foreach (['peaceful','easy','normal','hard'] as $d): ?>
                        <option value="<?= $d ?>"<?= ($settings['difficulty'] ?? 'normal') === $d ? ' selected' : '' ?>><?= ucfirst($d) ?></option>
                      <?php endforeach; ?>
                    </select>
                    <button class="btn btn-primary btn-sm" type="submit">Save Difficulty</button>
                  </form>
                </div>
              </div>

              <!-- Card 1: Gamerules Sync (independent!) -->
              <div class="card">
                <div class="card-header">
                  <div><h2 class="card-title">Gamerules Sync</h2><p class="card-desc">Synchronize selected Minecraft gamerules across all enrolled servers.</p></div>
                  <form method="post" action="/dashboard">
                    <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                    <input type="hidden" name="return_tab" value="spi">
                    <input type="hidden" name="return_sub" value="worldsync">
                    <input type="hidden" name="action" value="toggle_world_sync_gamerules">
                    <input type="hidden" name="enabled" value="<?= $grEn ? '0' : '1' ?>">
                    <button class="toggle-btn<?= $grEn ? ' on' : '' ?>" type="submit" title="Toggle Gamerules Sync" aria-label="Toggle Gamerules Sync" aria-pressed="<?= $grEn ? 'true' : 'false' ?>"></button>
                  </form>
                </div>
                <form method="post" action="/dashboard">
                  <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                  <input type="hidden" name="return_tab" value="spi">
                  <input type="hidden" name="return_sub" value="worldsync">
                  <input type="hidden" name="action" value="update_world_sync_gamerules">
                  <input type="hidden" name="gamerules_enabled" value="<?= $grEn ? '1' : '0' ?>">
                  <div class="grid-2 mt-1">
                    <label class="inline-check"><input type="checkbox" name="gr_keepinventory"<?= !empty($gr['keepinventory']) ? ' checked' : '' ?>><span>keepInventory</span></label>
                    <label class="inline-check"><input type="checkbox" name="gr_pvp"<?= ($gr['pvp'] ?? true) ? ' checked' : '' ?>><span>pvp</span></label>
                    <label class="inline-check"><input type="checkbox" name="gr_dodaylightcycle"<?= ($gr['dodaylightcycle'] ?? true) ? ' checked' : '' ?>><span>doDaylightCycle</span></label>
                    <label class="inline-check"><input type="checkbox" name="gr_mobgriefing"<?= ($gr['mobgriefing'] ?? true) ? ' checked' : '' ?>><span>mobGriefing</span></label>
                  </div>
                  <button class="btn btn-primary btn-sm mt-2" type="submit">Save Gamerules</button>
                </form>
              </div>

              <!-- Card 2: Weather Sync (independent!) -->
              <div class="card">
                <div class="card-header">
                  <div><h2 class="card-title">Weather Sync</h2><p class="card-desc">Enforce consistent weather across connected Bedrock servers.</p></div>
                  <form method="post" action="/dashboard">
                    <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                    <input type="hidden" name="return_tab" value="spi">
                    <input type="hidden" name="return_sub" value="worldsync">
                    <input type="hidden" name="action" value="toggle_world_sync_weather">
                    <input type="hidden" name="enabled" value="<?= $wxEn ? '0' : '1' ?>">
                    <button class="toggle-btn<?= $wxEn ? ' on' : '' ?>" type="submit" title="Toggle Weather Sync" aria-label="Toggle Weather Sync" aria-pressed="<?= $wxEn ? 'true' : 'false' ?>"></button>
                  </form>
                </div>
                <form method="post" action="/dashboard" class="flex items-center gap-2">
                  <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                  <input type="hidden" name="return_tab" value="spi">
                  <input type="hidden" name="return_sub" value="worldsync">
                  <input type="hidden" name="action" value="update_world_sync_weather">
                  <input type="hidden" name="weather_enabled" value="<?= $wxEn ? '1' : '0' ?>">
                  <select name="weather" class="max-w-200" aria-label="Synced weather"><?php foreach (['clear','rain','thunder'] as $w): ?><option value="<?= $w ?>"<?= ($worldSync['weather'] ?? 'clear') === $w ? ' selected' : '' ?>><?= ucfirst($w) ?></option><?php endforeach; ?></select>
                  <button class="btn btn-primary btn-sm" type="submit">Save Weather</button>
                </form>
              </div>

              <!-- Card 3: Time Sync (independent!) -->
              <div class="card">
                <div class="card-header">
                  <div><h2 class="card-title">Time Sync</h2><p class="card-desc">Synchronize time-of-day ticks (0–24000) across enrolled servers.</p></div>
                  <form method="post" action="/dashboard">
                    <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                    <input type="hidden" name="return_tab" value="spi">
                    <input type="hidden" name="return_sub" value="worldsync">
                    <input type="hidden" name="action" value="toggle_world_sync_time">
                    <input type="hidden" name="enabled" value="<?= $tmEn ? '0' : '1' ?>">
                    <button class="toggle-btn<?= $tmEn ? ' on' : '' ?>" type="submit" title="Toggle Time Sync" aria-label="Toggle Time Sync" aria-pressed="<?= $tmEn ? 'true' : 'false' ?>"></button>
                  </form>
                </div>
                <form method="post" action="/dashboard" class="flex items-center gap-2">
                  <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                  <input type="hidden" name="return_tab" value="spi">
                  <input type="hidden" name="return_sub" value="worldsync">
                  <input type="hidden" name="action" value="update_world_sync_time">
                  <input type="hidden" name="time_enabled" value="<?= $tmEn ? '1' : '0' ?>">
                  <input type="number" name="time_of_day" min="0" max="24000" value="<?= (int)($worldSync['timeOfDay'] ?? 1000) ?>" class="max-w-200" aria-label="Time of day ticks">
                  <button class="btn btn-primary btn-sm" type="submit">Save Time</button>
                </form>
                <div class="flex gap-1 wrap mt-2">
                  <?php foreach ([['Day',1000],['Noon',6000],['Sunset',12000],['Night',18000]] as [$lbl,$ticks]): ?>
                    <form method="post" action="/dashboard">
                      <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                      <input type="hidden" name="return_tab" value="spi">
                      <input type="hidden" name="return_sub" value="worldsync">
                      <input type="hidden" name="action" value="update_world_sync_time">
                      <input type="hidden" name="time_enabled" value="1">
                      <input type="hidden" name="time_of_day" value="<?= $ticks ?>">
                      <button class="btn btn-sm btn-ghost" type="submit"><?= $lbl ?> (<?= $ticks ?>)</button>
                    </form>
                  <?php endforeach; ?>
                </div>
              </div>
            </div>
          <?php else: ?>
            <div class="card">
              <div class="card-header"><div class="card-title-wrap"><?= ico('server') ?><h2 class="card-title">Enrolled Servers (<?= count($enrolledServers) ?>)</h2></div></div>
              <?php if (empty($enrolledServers)): ?>
                <div class="state-panel state-panel--compact">
                  <span class="mentha-gem mentha-gem--silver" aria-hidden="true"></span>
                  <div class="state-panel__title">No Enrolled Servers Yet</div>
                  <p class="state-panel__desc">Use <strong>Requests</strong> to create an A-to-S enrollment token or approve an incoming S-to-A request.</p>
                  <a class="btn btn-sm btn-primary" href="/dashboard?tab=spi&sub=requests">Open Requests</a>
                </div>
              <?php else: ?>
              <div class="table-wrap">
                <table class="fb-table">
                  <thead><tr><th>Server</th><th>Status</th><th>Provider / MC</th><th>Endpoint</th><th>Actions</th></tr></thead>
                  <tbody>
                  <?php foreach ($enrolledServers as $srv): $online = ($srv['status'] ?? '') === 'online'; ?>
                    <tr>
                      <td>
                        <div class="strong"><?= h($srv['serverName'] ?: $srv['serverId']) ?></div>
                        <div class="flex items-center gap-1 mt-1">
                          <?php if (!empty($srv['isHomeServer'])): ?><span class="badge badge-home">HOME</span><?php endif; ?>
                          <span class="dim small mono"><?= h($srv['serverId']) ?></span>
                        </div>
                      </td>
                      <td><span class="flex items-center gap-1 small"><span class="status-dot <?= $online ? 'dot-green' : 'dot-gray' ?>"></span><?= h(ucfirst((string)$srv['status'])) ?></span></td>
                      <td><div><?= h($srv['serverProvider'] ?: 'Self-hosted') ?></div><div class="dim small">MC <?= h($srv['mcVersion'] ?: '—') ?></div></td>
                      <td class="mono small"><?= h($srv['transferHost'] ?: '—') ?>:<?= h((string)($srv['transferPort'] ?: '—')) ?></td>
                      <td>
                        <div class="flex gap-1 wrap">
                          <?php if (empty($srv['isHomeServer'])): ?>
                            <form method="post" action="/dashboard"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="return_tab" value="spi"><input type="hidden" name="action" value="spi_set_home"><input type="hidden" name="server_id" value="<?= h($srv['serverId']) ?>"><button class="btn btn-sm" title="Set as single Home Server">Home</button></form>
                          <?php endif; ?>
                          <form method="post" action="/dashboard" data-confirm-title="Revoke <?= h($srv['serverId']) ?>?" data-confirm="Completely remove &amp; revoke <?= h($srv['serverId']) ?> from FutureBridge? This deletes the SPI, its portals, its server blocks, and triggers players on it to rejoin."><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="return_tab" value="spi"><input type="hidden" name="action" value="spi_revoke"><input type="hidden" name="server_id" value="<?= h($srv['serverId']) ?>"><button class="btn btn-sm btn-danger" title="Remove &amp; revoke SPI completely">Revoke</button></form>
                        </div>
                      </td>
                    </tr>
                  <?php endforeach; ?>
                  </tbody>
                </table>
              </div>
              <?php endif; ?>
            </div>
          <?php endif; ?>
        </div>

        <div class="stack">
          <div class="card">
            <div class="card-header">
              <div class="card-title-wrap"><?= ico('lock') ?><h2 class="card-title">Home-Only Direct Join Lock</h2></div>
              <form method="post" action="/dashboard">
                <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                <input type="hidden" name="return_tab" value="spi">
                <input type="hidden" name="action" value="toggle_home_join_only">
                <input type="hidden" name="enabled" value="<?= ($settings['homeJoinOnly'] ?? true) !== false ? '0' : '1' ?>">
                <button class="toggle-btn<?= ($settings['homeJoinOnly'] ?? true) !== false ? ' on' : '' ?>" type="submit" aria-label="Toggle Home-Only Direct Join Lock" aria-pressed="<?= ($settings['homeJoinOnly'] ?? true) !== false ? 'true' : 'false' ?>"></button>
              </form>
            </div>
            <p class="muted small mt-0">When ON, players whose last played server was the Home Server cannot manually join a non-home server (portals exempt). Enabling this automatically disables <strong>Last Session Join</strong>.</p>
          </div>

          <div class="card">
            <div class="card-header">
              <div class="card-title-wrap"><?= ico('refresh') ?><h2 class="card-title">Last Session Join</h2></div>
              <form method="post" action="/dashboard">
                <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                <input type="hidden" name="return_tab" value="spi">
                <input type="hidden" name="action" value="toggle_last_session_join">
                <input type="hidden" name="enabled" value="<?= !empty($settings['lastSessionJoin']) ? '0' : '1' ?>">
                <button class="toggle-btn<?= !empty($settings['lastSessionJoin']) ? ' on' : '' ?>" type="submit" aria-label="Toggle Last Session Join" aria-pressed="<?= !empty($settings['lastSessionJoin']) ? 'true' : 'false' ?>"></button>
              </form>
            </div>
            <p class="muted small mt-0">When ON, joining any server automatically sends the player back to the last server &amp; position they played on (skipped if already joining that same server or arriving via portal). Enabling this automatically disables <strong>Home-Only Direct Join Lock</strong>.</p>
          </div>

          <div class="card">
            <div class="card-header">
              <div class="card-title-wrap"><?= ico('user') ?><h2 class="card-title">Force Newcomers to Home</h2></div>
              <form method="post" action="/dashboard">
                <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                <input type="hidden" name="return_tab" value="spi">
                <input type="hidden" name="action" value="toggle_force_newcomers_home">
                <input type="hidden" name="enabled" value="<?= ($settings['forceNewcomersHome'] ?? true) !== false ? '0' : '1' ?>">
                <button class="toggle-btn<?= ($settings['forceNewcomersHome'] ?? true) !== false ? ' on' : '' ?>" type="submit" aria-label="Toggle Force Newcomers to Home" aria-pressed="<?= ($settings['forceNewcomersHome'] ?? true) !== false ? 'true' : 'false' ?>"></button>
              </form>
            </div>
            <p class="muted small mt-0">Default <strong>ON</strong>. Unrecognized players (those without a PPI yet) are forced to join the Home Server when trying to enter any other registered server.</p>
          </div>

          <?php if ($sub === 'requests'): ?>
          <div class="card">
            <div class="card-header"><div class="card-title-wrap"><?= ico('plus') ?><h2 class="card-title">Create SPI (A-to-S Setup)</h2></div></div>
            <p class="muted small mt-0">Generates a one-time Enrollment Token with <strong>no time limit</strong>. Once the server redeems it via <code>/futurebridge:setup</code> → <strong>A-to-S Setup</strong>, the token is permanently deleted.</p>
            <form method="post" action="/dashboard">
              <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
              <input type="hidden" name="return_tab" value="spi">
              <input type="hidden" name="return_sub" value="requests">
              <input type="hidden" name="action" value="spi_create">
              <div class="field"><input type="text" name="server_id" required placeholder="Server ID (e.g. SkySMP)"></div>
              <div class="field"><input type="text" name="display_name" required placeholder="Display Name"></div>
              <div class="field"><input type="text" name="server_provider" placeholder="Provider (exaroton, pterodactyl, self-hosted)"></div>
              <div class="field"><input type="text" name="mc_version" placeholder="MC Version (e.g. 1.26.71.1)"></div>
              <div class="field"><input type="text" name="transfer_host" placeholder="Transfer Host (optional)"></div>
              <div class="field"><input type="number" name="transfer_port" value="19132" placeholder="Port (19132)"></div>
              <button class="btn btn-primary w-full" type="submit">Create SPI &amp; Generate Token</button>
            </form>
          </div>
          <?php else: ?>
          <div class="card">
            <div class="card-header"><div class="card-title-wrap"><?= ico('code') ?><h2 class="card-title">Pending SPI Setup</h2></div></div>
            <p class="muted small mt-0">Manage incoming 5-minute <strong>S-to-A</strong> setup requests and create <strong>A-to-S</strong> enrollment tokens in the Requests tab.</p>
            <a class="btn btn-primary w-full" href="/dashboard?tab=spi&sub=requests">Open Requests<?php if ($pendingReqBadge > 0): ?> (<?= $pendingReqBadge ?>)<?php endif; ?></a>
          </div>
          <?php endif; ?>

          <div class="card" id="experimental-features">
            <div class="card-header">
              <div class="card-title-wrap"><?= ico('bolt') ?><h2 class="card-title">Experimental Features (WIP)</h2></div>
              <span class="badge <?= ($entityPortalSyncEnabled || $customPcdEntriesEnabled) ? 'badge-yellow' : 'badge-gray' ?>"><?= ($entityPortalSyncEnabled || $customPcdEntriesEnabled) ? 'ACTIVE WIP' : 'OFF' ?></span>
            </div>
            <div class="flash flash-warn" role="status">Work-in-progress toggles protect API and in-game stability. Disable immediately if any server exhibits instability; quarantined entities and claimed entries remain recoverable.</div>
            <div class="policy-row">
              <div>
                <div class="strong">Entity Portal Sync <span class="mono dim small">(FB122526-1226)</span></div>
                <div class="dim small">Mode A cross-server mob &amp; companion transfers. Fail-closed OFF by default.</div>
              </div>
              <form method="post" action="/dashboard" data-confirm-title="<?= $entityPortalSyncEnabled ? 'Disable Entity Portal Sync?' : 'Enable Experimental Entity Portal Sync?' ?>" data-confirm="<?= $entityPortalSyncEnabled ? 'Stop entity scanning and transfers across connected servers immediately? Existing quarantined entities remain recoverable.' : 'Enable WIP Entity Portal Sync across enrolled servers? Ensure your Entity Transfer Policy on the Portals tab is configured first.' ?>">
                <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                <input type="hidden" name="return_tab" value="spi">
                <input type="hidden" name="action" value="toggle_experimental_feature">
                <input type="hidden" name="feature" value="entityPortalSync">
                <input type="hidden" name="enabled" value="<?= $entityPortalSyncEnabled ? '0' : '1' ?>">
                <button class="btn btn-sm <?= $entityPortalSyncEnabled ? 'btn-danger' : 'btn-primary' ?>" type="submit"><?= $entityPortalSyncEnabled ? 'ON — Disable' : 'OFF — Enable' ?></button>
              </form>
            </div>
            <div class="policy-row">
              <div>
                <div class="strong">Custom PCD Chest Entries <span class="mono dim small">(FB122426-1131)</span></div>
                <div class="dim small">Namespaced custom add-on PCD entries with dual-gate policy control. Fail-closed OFF by default.</div>
              </div>
              <form method="post" action="/dashboard" data-confirm-title="<?= $customPcdEntriesEnabled ? 'Disable Custom PCD Entries?' : 'Enable Experimental Custom PCD Entries?' ?>" data-confirm="<?= $customPcdEntriesEnabled ? 'Block custom PCD reads, writes, claims, and completes immediately? In-flight consume_once releases remain allowed.' : 'Enable WIP Custom PCD Chest Entries? Both this flag and the Custom PCD Policy must be enabled for traffic to flow.' ?>">
                <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                <input type="hidden" name="return_tab" value="spi">
                <input type="hidden" name="action" value="toggle_experimental_feature">
                <input type="hidden" name="feature" value="customPcdEntries">
                <input type="hidden" name="enabled" value="<?= $customPcdEntriesEnabled ? '0' : '1' ?>">
                <button class="btn btn-sm <?= $customPcdEntriesEnabled ? 'btn-danger' : 'btn-primary' ?>" type="submit"><?= $customPcdEntriesEnabled ? 'ON — Disable' : 'OFF — Enable' ?></button>
              </form>
            </div>
            <p class="dim small mt-1 mb-0">Configure entity transfer policy, allowlists, and quarantine recovery in <a href="/dashboard?tab=portals">Portals</a>.</p>
          </div>
        </div>
      </div>

    <?php
    // ==================== TAB 4: PORTALS ====================
    elseif ($tab === 'portals'):
      $allPortals = $portalsData['portals'] ?? [];
      $pairs = $portalsData['pairs'] ?? [];
      $pEnabled = ($portalsData['portalsEnabled'] ?? true) !== false;
      $activePortalCnt = count(array_filter($allPortals, fn($p)=>!empty($p['active'])));
      $ep = $entityPolicyData['policy'] ?? [];
      $epEnabled = !empty($ep['enabled']);
      $epMode = (string)($ep['mode'] ?? 'companions_only');
      $epAllowUnattendedSleeping = ($ep['allowUnattendedToSleeping'] ?? false) === true;
      $epAllowlist = is_array($ep['allowlist'] ?? null) ? $ep['allowlist'] : [];
      $epDenylist = is_array($ep['denylist'] ?? null) ? $ep['denylist'] : ['minecraft:villager_v2'];
      $epPairOverrides = is_array($ep['pairOverrides'] ?? null) ? $ep['pairOverrides'] : [];
      $tier0Count = is_array($entityPolicyData['tier0HardBlocked'] ?? null) ? count($entityPolicyData['tier0HardBlocked']) : 0;
    ?>
      <?php if (!$entityPortalSyncEnabled): ?>
        <div class="flash flash-warn" role="status">
          <strong>Experimental Feature Disabled:</strong> Entity Portal Sync is currently <strong>OFF</strong> under <a href="/dashboard?tab=spi#experimental-features">Experimental Features</a>. New transfers are blocked (fail-closed <code>403</code>), while policy editing and quarantine recovery remain available below.
        </div>
      <?php endif; ?>

      <div class="kpi-strip">
        <div class="kpi-card"><div class="kpi-icon"><?= ico('portals','ico ico-lg') ?></div><div><div class="kpi-label">Registered Portals</div><div class="kpi-value"><?= count($allPortals) ?></div></div></div>
        <div class="kpi-card"><div class="kpi-icon"><?= ico('spi','ico ico-lg') ?></div><div><div class="kpi-label">Connection Pairs</div><div class="kpi-value"><?= count($pairs) ?></div></div></div>
        <div class="kpi-card"><div class="kpi-icon"><?= ico('refresh','ico ico-lg') ?></div><div><div class="kpi-label">Active Portals</div><div class="kpi-value"><?= $activePortalCnt ?></div></div></div>
        <div class="kpi-card"><div class="kpi-icon"><?= ico('bolt','ico ico-lg') ?></div><div><div class="kpi-label">Network Flow</div><div class="kpi-value sm <?= $pEnabled ? 'ok' : '' ?>">● <?= $pEnabled ? 'Enabled' : 'Paused' ?></div></div></div>
      </div>

      <div class="grid-main-side">
        <div class="stack">
          <div class="card">
            <div class="card-header">
              <div><h2 class="card-title">Portals Network &amp; Flow Control</h2><p class="card-desc">Manage portal links, pause server-to-server traffic, or revoke connections.</p></div>
              <form method="post" action="/dashboard"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="return_tab" value="portals"><input type="hidden" name="action" value="portal_action"><input type="hidden" name="portal_op" value="toggle_global"><input type="hidden" name="enabled" value="<?= $pEnabled ? '0' : '1' ?>"><button class="btn <?= $pEnabled ? 'btn-primary' : 'btn-danger' ?>" type="submit"><?= $pEnabled ? '▷ Network ON — Pause All' : '⏸ Network PAUSED — Resume' ?></button></form>
            </div>
          </div>

          <div class="card">
            <div class="card-header"><h2 class="card-title">Connection Pairs (Network Flow)</h2></div>
            <?php if (empty($pairs)): ?>
              <div class="state-panel state-panel--compact">
                <span class="mentha-gem mentha-gem--silver" aria-hidden="true"></span>
                <div class="state-panel__title">No Portal Pairs Yet</div>
                <p class="state-panel__desc">Ignite linked quartz portals in-game to establish server-to-server connection pairs.</p>
              </div>
            <?php else: ?>
            <div class="table-wrap"><table class="fb-table">
              <thead><tr><th>Pair</th><th>Portals</th><th>Color</th><th>Flow Status</th><th>Actions</th></tr></thead>
              <tbody>
              <?php foreach ($pairs as $pair): $blocked = !empty($pair['flowBlocked']); ?>
                <tr>
                  <td class="mono small"><?= h($pair['patternKey']) ?></td>
                  <td><?= (int)$pair['activeCount'] ?> / <?= (int)$pair['count'] ?> active</td>
                  <td><span class="color-swatch sw-<?= h($pair['colorKey'] ?? 'cyan') ?>"></span><?= h($pair['colorKey'] ?? 'cyan') ?></td>
                  <td><span class="small"><span class="status-dot <?= $blocked ? 'dot-red' : 'dot-green' ?>"></span> <?= $blocked ? 'Blocked' : 'Allowing' ?></span></td>
                  <td>
                    <div class="flex gap-1">
                      <form method="post" action="/dashboard"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="return_tab" value="portals"><input type="hidden" name="action" value="portal_action"><input type="hidden" name="portal_op" value="toggle_pair_block"><input type="hidden" name="pattern_key" value="<?= h($pair['patternKey']) ?>"><input type="hidden" name="enabled" value="<?= $blocked ? '0' : '1' ?>"><button class="btn btn-sm" type="submit"><?= $blocked ? 'Allow Flow' : 'Block Flow' ?></button></form>
                      <form method="post" action="/dashboard" data-confirm-title="Revoke Portal Pair?" data-confirm="Revoke this portal pair?"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="return_tab" value="portals"><input type="hidden" name="action" value="portal_action"><input type="hidden" name="portal_op" value="revoke_pair"><input type="hidden" name="pattern_key" value="<?= h($pair['patternKey']) ?>"><button class="btn btn-sm btn-danger" type="submit">Revoke Pair</button></form>
                    </div>
                  </td>
                </tr>
              <?php endforeach; ?>
              </tbody>
            </table></div>
            <?php endif; ?>
          </div>

          <div class="card">
            <div class="card-header"><h2 class="card-title">Registered Portals (<?= count($allPortals) ?>)</h2></div>
            <?php if (empty($allPortals)): ?>
              <div class="state-panel state-panel--compact">
                <span class="mentha-gem mentha-gem--silver" aria-hidden="true"></span>
                <div class="state-panel__title">No Registered Portals</div>
                <p class="state-panel__desc">Portals ignited by operators in-game will be tracked and manageable here.</p>
              </div>
            <?php else: ?>
            <div class="table-wrap"><table class="fb-table">
              <thead><tr><th>Server → Target</th><th>Coords / Axis</th><th>State</th><th>Actions</th></tr></thead>
              <tbody>
              <?php foreach ($allPortals as $pt): ?>
                <tr>
                  <td><strong><?= h($pt['serverId']) ?> → <?= h($pt['targetServerId']) ?></strong><div class="dim small mono"><?= h($pt['dimensionId']) ?></div></td>
                  <td class="mono small"><?= (int)$pt['originX'] ?>, <?= (int)$pt['originY'] ?>, <?= (int)$pt['originZ'] ?> (<?= h($pt['axis']) ?>)</td>
                  <td><span class="small"><span class="status-dot <?= !empty($pt['active']) ? 'dot-green' : 'dot-gray' ?>"></span> <?= !empty($pt['active']) ? 'Active' : 'Disabled' ?></span></td>
                  <td>
                    <div class="flex gap-1">
                      <form method="post" action="/dashboard"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="return_tab" value="portals"><input type="hidden" name="action" value="portal_action"><input type="hidden" name="portal_op" value="toggle_active"><input type="hidden" name="portal_id" value="<?= h($pt['portalId']) ?>"><button class="btn btn-sm" type="submit"><?= !empty($pt['active']) ? 'Disable' : 'Enable' ?></button></form>
                      <form method="post" action="/dashboard" data-confirm-title="Delete Portal?" data-confirm="Delete this portal entry?"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="return_tab" value="portals"><input type="hidden" name="action" value="portal_action"><input type="hidden" name="portal_op" value="delete"><input type="hidden" name="portal_id" value="<?= h($pt['portalId']) ?>"><button class="btn btn-sm btn-danger" type="submit">Delete</button></form>
                    </div>
                  </td>
                </tr>
              <?php endforeach; ?>
              </tbody>
            </table></div>
            <?php endif; ?>
          </div>
          <div class="card">
            <div class="card-header">
              <div><h2 class="card-title">Entity Portal Transfers Policy</h2><p class="card-desc">Control cross-server mob &amp; companion transfers (<code>FB122526-1226</code>). Also gated by <a href="/dashboard?tab=spi#experimental-features">Experimental Features</a>.</p></div>
              <span class="badge <?= $epEnabled ? 'badge-green' : 'badge-gray' ?>"><?= $epEnabled ? 'POLICY ON' : 'POLICY OFF' ?></span>
            </div>
            <div class="policy-row">
              <div><div class="strong">Entity Transfers Enabled</div><div class="dim small">Master policy gate for entity staging, commit, and claim.</div></div>
              <form method="post" action="/dashboard">
                <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                <input type="hidden" name="return_tab" value="portals">
                <input type="hidden" name="action" value="entity_policy_update">
                <input type="hidden" name="enabled" value="<?= $epEnabled ? '0' : '1' ?>">
                <button class="btn btn-sm <?= $epEnabled ? 'btn-danger' : 'btn-primary' ?>" type="submit"><?= $epEnabled ? 'ON — Disable' : 'OFF — Enable' ?></button>
              </form>
            </div>
            <div class="policy-row">
              <div><div class="strong">Transfer Mode</div><div class="dim small"><code>companions_only</code> is recommended for Mode A Open Beta.</div></div>
              <form method="post" action="/dashboard" class="flex gap-1 items-center">
                <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                <input type="hidden" name="return_tab" value="portals">
                <input type="hidden" name="action" value="entity_policy_update">
                <select name="mode" aria-label="Entity transfer mode">
                  <option value="companions_only"<?= $epMode === 'companions_only' ? ' selected' : '' ?>>companions_only (Recommended)</option>
                  <option value="all_allowed"<?= $epMode === 'all_allowed' ? ' selected' : '' ?>>all_allowed (Phase 2 — Unattended)</option>
                </select>
                <button class="btn btn-sm" type="submit">Save Mode</button>
              </form>
            </div>
            <div class="policy-row">
              <div><div class="strong">Allow Unattended Wake of Sleeping Servers</div><div class="dim small">Default <strong>OFF</strong>. When enabled, unattended entity transfers (e.g. Exaroton/sleeping targets) may wake an offline or registered server. Accompanied player transfers wake regardless.</div></div>
              <form method="post" action="/dashboard">
                <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                <input type="hidden" name="return_tab" value="portals">
                <input type="hidden" name="action" value="entity_policy_update">
                <input type="hidden" name="allow_unattended_to_sleeping" value="<?= $epAllowUnattendedSleeping ? '0' : '1' ?>">
                <button class="btn btn-sm <?= $epAllowUnattendedSleeping ? 'btn-danger' : 'btn-primary' ?>" type="submit" aria-pressed="<?= $epAllowUnattendedSleeping ? 'true' : 'false' ?>"><?= $epAllowUnattendedSleeping ? 'ON — Disable Wake' : 'OFF — Enable Wake' ?></button>
              </form>
            </div>
            <?php if (!empty($pairs)): ?>
            <div class="policy-row">
              <div><div class="strong">Per-Pair Override</div><div class="dim small">Override entity transfer policy for a specific portal pair.</div></div>
              <form method="post" action="/dashboard" class="flex gap-1 items-center">
                <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                <input type="hidden" name="return_tab" value="portals">
                <input type="hidden" name="action" value="entity_policy_update">
                <select name="pair_key" aria-label="Portal pair">
                  <?php foreach ($pairs as $pair):
                    $pk = (string)($pair['pairKey'] ?? $pair['patternKey'] ?? '');
                    if ($pk === '') continue;
                  ?>
                    <option value="<?= h($pk) ?>"><?= h($pk) ?></option>
                  <?php endforeach; ?>
                </select>
                <select name="pair_override" aria-label="Pair override policy">
                  <option value="inherit">Inherit global</option>
                  <option value="disabled">Disabled</option>
                  <option value="companions_only">companions_only</option>
                  <option value="all_allowed">all_allowed (Phase 2)</option>
                </select>
                <button class="btn btn-sm" type="submit">Apply</button>
              </form>
            </div>
            <?php endif; ?>
            <?php if (!empty($epPairOverrides)): ?>
              <div class="card-recessed mt-1">
                <div class="dim small strong mb-1">Active Pair Overrides</div>
                <?php foreach ($epPairOverrides as $pk => $ov):
                  $ovLabel = is_array($ov) ? ((empty($ov['enabled']) && array_key_exists('enabled', $ov)) ? 'disabled' : (string)($ov['mode'] ?? 'enabled')) : (string)$ov;
                ?>
                  <div class="flex justify-between items-center small"><span class="mono"><?= h($pk) ?></span><span class="badge badge-gray"><?= h($ovLabel) ?></span></div>
                <?php endforeach; ?>
              </div>
            <?php endif; ?>
            <details class="mt-2">
              <summary class="strong small">Entity Allowlist &amp; Denylist Editor (Tier-0 hard-block protected)</summary>
              <p class="dim small mt-1">Tier-0 hard-blocked entities (<?= (int)$tier0Count ?> boss/explosive/internal/projectile types) are permanently blocked and cannot be allowlisted. <code>minecraft:villager_v2</code> is blocked by default to protect trading economies.</p>
              <form method="post" action="/dashboard" class="stack">
                <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                <input type="hidden" name="return_tab" value="portals">
                <input type="hidden" name="action" value="entity_policy_update">
                <div class="field">
                  <label class="small strong" for="fb-entity-allowlist">Allowlist (one <code>namespace:entity_id</code> per line)</label>
                  <textarea id="fb-entity-allowlist" name="allowlist_text" rows="3" placeholder="minecraft:wolf&#10;minecraft:cat"><?= h(implode("\n", $epAllowlist)) ?></textarea>
                </div>
                <div class="field">
                  <label class="small strong" for="fb-entity-denylist">Denylist (one <code>namespace:entity_id</code> per line)</label>
                  <textarea id="fb-entity-denylist" name="denylist_text" rows="3" placeholder="minecraft:villager_v2"><?= h(implode("\n", $epDenylist)) ?></textarea>
                </div>
                <button class="btn btn-sm btn-primary" type="submit">Save Entity Lists</button>
              </form>
            </details>
          </div>

          <div class="card">
            <div class="card-header"><div><h2 class="card-title">Quarantined &amp; In-Transit Entities (<?= count($entityTransfers) ?>)</h2><p class="card-desc">Recover stuck or quarantined transfers safely. Players can also self-rollback pets via <code>/pen</code>. Zero raw XUIDs or usernames shown.</p></div></div>
            <?php if ($entityTransfersError !== null): ?>
              <div class="state-panel state-panel--error" role="alert">
                <span class="mentha-gem mentha-gem--crimson" aria-hidden="true"></span>
                <div class="state-panel__title">Could Not Load Entity Transfers</div>
                <p class="state-panel__desc"><?= h($entityTransfersError) ?></p>
              </div>
            <?php elseif (empty($entityTransfers)): ?>
              <div class="state-panel state-panel--compact">
                <span class="mentha-gem mentha-gem--silver" aria-hidden="true"></span>
                <div class="state-panel__title">No Quarantined or In-Transit Entities</div>
                <p class="state-panel__desc">Active entity portal transfers and any quarantined records requiring operator recovery will appear here.</p>
              </div>
            <?php else: ?>
              <div class="table-wrap"><table class="fb-table">
                <thead><tr><th>Entity Type</th><th>Route</th><th>Status</th><th>Owner / Reason</th><th>Actions</th></tr></thead>
                <tbody>
                <?php foreach ($entityTransfers as $tr):
                  $tStatus = (string)($tr['status'] ?? '');
                  $tBadge = $tStatus === 'quarantined' ? 'badge-yellow' : ($tStatus === 'pending' ? 'badge-green' : 'badge-gray');
                ?>
                  <tr>
                    <td><div class="mono small strong"><?= h($tr['entityTypeId'] ?? 'unknown') ?></div><div class="dim small mono"><?= h(substr((string)($tr['transferId'] ?? ''), 0, 8)) ?></div></td>
                    <td class="small"><strong><?= h($tr['sourceServerId'] ?? '?') ?></strong> → <strong><?= h($tr['targetServerId'] ?? '?') ?></strong><div class="dim small"><?= h($tr['transferMode'] ?? 'accompanied') ?> · retries: <?= (int)($tr['retryCount'] ?? 0) ?></div></td>
                    <td><span class="badge <?= $tBadge ?>"><?= h($tStatus) ?></span></td>
                    <td class="small">
                      <?php if (!empty($tr['ownerPlayerId'])): ?><div class="mono dim">PPI: <?= h(substr((string)$tr['ownerPlayerId'], 0, 8)) ?>…</div><?php else: ?><div class="dim">Unowned</div><?php endif; ?>
                      <?php if (!empty($tr['quarantineReason'])): ?><div class="muted"><?= h($tr['quarantineReason']) ?></div><?php endif; ?>
                    </td>
                    <td>
                      <div class="flex gap-1">
                        <?php if ($tStatus === 'quarantined'): ?>
                          <form method="post" action="/dashboard"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="return_tab" value="portals"><input type="hidden" name="action" value="entity_transfer_action"><input type="hidden" name="transfer_id" value="<?= h($tr['transferId']) ?>"><input type="hidden" name="entity_op" value="retry"><button class="btn btn-sm" type="submit">Retry</button></form>
                        <?php endif; ?>
                        <?php if (in_array($tStatus, ['pending', 'quarantined', 'rollback_claimed'], true)): ?>
                          <form method="post" action="/dashboard" data-confirm-title="Force Rollback Transfer?" data-confirm="Quarantine this transfer for safe return to its source server?"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="return_tab" value="portals"><input type="hidden" name="action" value="entity_transfer_action"><input type="hidden" name="transfer_id" value="<?= h($tr['transferId']) ?>"><input type="hidden" name="entity_op" value="force_rollback"><button class="btn btn-sm" type="submit">Force Rollback</button></form>
                        <?php endif; ?>
                        <?php if (in_array($tStatus, ['quarantined', 'expired', 'cancelled'], true)): ?>
                          <form method="post" action="/dashboard" data-confirm-title="Purge Entity Transfer Record?" data-confirm="Permanently delete this transfer record and release ownership lock? This cannot be undone."><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="return_tab" value="portals"><input type="hidden" name="action" value="entity_transfer_action"><input type="hidden" name="transfer_id" value="<?= h($tr['transferId']) ?>"><input type="hidden" name="entity_op" value="purge"><button class="btn btn-sm btn-danger" type="submit">Purge</button></form>
                        <?php endif; ?>
                      </div>
                    </td>
                  </tr>
                <?php endforeach; ?>
                </tbody>
              </table></div>
            <?php endif; ?>
          </div>
        </div>

        <div class="card">
          <div class="card-header"><h2 class="card-title">Portal Summary</h2></div>
          <div class="policy-row"><span class="muted">Total Portals</span><strong><?= count($allPortals) ?></strong></div>
          <div class="policy-row"><span class="muted">Active</span><strong class="text-ok">● <?= $activePortalCnt ?></strong></div>
          <div class="policy-row"><span class="muted">Disabled</span><strong><?= count($allPortals) - $activePortalCnt ?></strong></div>
          <div class="policy-row"><span class="muted">Connection Pairs</span><strong><?= count($pairs) ?></strong></div>
          <div class="policy-row"><span class="muted">Network Status</span><strong class="<?= $pEnabled ? 'text-ok' : 'text-danger' ?>">● <?= $pEnabled ? 'Enabled' : 'Paused' ?></strong></div>
          <div class="policy-row"><span class="muted">Entity Sync (WIP)</span><strong class="<?= $entityPortalSyncEnabled ? 'text-ok' : 'muted' ?>">● <?= $entityPortalSyncEnabled ? 'Enabled' : 'Disabled' ?></strong></div>
          <p class="dim small mt-2 mb-0">Portals are ignited in-game by operators using Flint &amp; Steel on a 4×5 quartz frame.</p>
        </div>
      </div>

    <?php
    // ==================== TAB 5: MESSAGES ====================
    elseif ($tab === 'messages'):
    ?>
      <div class="kpi-strip">
        <div class="kpi-card"><div class="kpi-icon"><?= ico('send','ico ico-lg') ?></div><div><div class="kpi-label">Messages Sent</div><div class="kpi-value"><?= count($messagesHistory) ?></div></div></div>
        <div class="kpi-card"><div class="kpi-icon"><?= ico('server','ico ico-lg') ?></div><div><div class="kpi-label">Targeted Servers</div><div class="kpi-value"><?= count($servers) ?></div></div></div>
        <div class="kpi-card"><div class="kpi-icon"><?= ico('ppi','ico ico-lg') ?></div><div><div class="kpi-label">Registered Players</div><div class="kpi-value"><?= (int)$stats['ppi'] ?></div></div></div>
        <div class="kpi-card"><div class="kpi-icon"><?= ico('messages','ico ico-lg') ?></div><div><div class="kpi-label">Last Broadcast</div><div class="kpi-value sm"><?= !empty($messagesHistory[0]['createdAtMs']) ? h(date('H:i', (int)($messagesHistory[0]['createdAtMs']/1000))) : '—' ?></div></div></div>
      </div>

      <div class="grid-main-side-eq">
        <div class="card">
          <div class="card-header"><div class="card-title-wrap"><?= ico('send') ?><div><h2 class="card-title">Send Message</h2><p class="card-desc">Send a global broadcast, a server announcement, or a private message.</p></div></div></div>
          <form method="post" action="/dashboard">
            <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
            <input type="hidden" name="return_tab" value="messages">
            <input type="hidden" name="action" value="send_message">
            <div class="field"><label>Scope</label><select name="scope"><option value="global">Global (All Registered Servers)</option><option value="local">Local (Single Server)</option><option value="private">Private (Specific Player)</option></select></div>
            <div class="field"><label>Target Server (for Local)</label><select name="target_server_id"><option value="">Select a server...</option><?php foreach ($servers as $srv): ?><option value="<?= h($srv['serverId']) ?>"><?= h($srv['serverName'] ?: $srv['serverId']) ?></option><?php endforeach; ?></select></div>
            <div class="field"><label>Target Player (for Private)</label><input type="text" name="target_player" placeholder="FB Username or UUID..."></div>
            <div class="field"><label>Prefix (optional)</label><input id="fb-msg-title" type="text" name="title" placeholder="Maintenance"></div>
            <div class="field"><label for="fb-msg-body">Message</label><textarea id="fb-msg-body" name="message" required maxlength="280" placeholder="Type your message..."></textarea><div class="dim small text-right" id="fb-msg-count">0 / 280</div></div>
            <button class="btn btn-primary w-full" type="submit"><?= ico('send') ?> Send Message</button>
          </form>
        </div>

        <div class="stack">
          <div class="card">
            <div class="card-header"><h2 class="card-title">Recent Messages</h2></div>
            <?php if (empty($messagesHistory)): ?>
              <div class="state-panel state-panel--compact">
                <span class="mentha-gem mentha-gem--silver" aria-hidden="true"></span>
                <div class="state-panel__title">No Messages Sent Yet</div>
                <p class="state-panel__desc">Broadcasts and targeted server or player messages sent from the dashboard will appear here.</p>
              </div>
            <?php else: foreach (array_slice($messagesHistory, 0, 8) as $m): ?>
              <div class="activity-row">
                <div><strong><?= h($m['title'] ?: ucfirst((string)($m['scope'] ?? 'global'))) ?></strong><div class="muted small"><?= h($m['message']) ?></div></div>
                <span class="badge"><?= h(strtoupper((string)($m['scope'] ?? 'global'))) ?></span>
              </div>
            <?php endforeach; endif; ?>
          </div>

          <div class="card">
            <div class="card-header"><h2 class="card-title">Message Templates</h2></div>
            <div class="stack-sm">
              <div class="template-item"><div><strong>Maintenance</strong><div class="dim small">Notify about scheduled maintenance or updates.</div></div><button type="button" class="btn btn-sm" data-template-title="Maintenance" data-template-body="Scheduled maintenance will begin shortly. Your items are safely synced." aria-label="Use Maintenance template">▷</button></div>
              <div class="template-item"><div><strong>Announcement</strong><div class="dim small">General community information.</div></div><button type="button" class="btn btn-sm" data-template-title="Announcement" data-template-body="Hello everyone! We have deployed a new FutureBridge update." aria-label="Use Announcement template">▷</button></div>
              <div class="template-item"><div><strong>Welcome</strong><div class="dim small">Welcome message for players.</div></div><button type="button" class="btn btn-sm" data-template-title="Welcome" data-template-body="Welcome to the FutureBridge network! Use /pen to manage your Profile &amp; Cloud." aria-label="Use Welcome template">▷</button></div>
            </div>
          </div>
        </div>
      </div>

    <?php
    // ==================== TAB 6: PPI ====================
    elseif ($tab === 'ppi'):
    ?>
      <div class="kpi-strip">
        <div class="kpi-card"><div class="kpi-icon"><?= ico('ppi','ico ico-lg') ?></div><div><div class="kpi-label">Opted-In Players</div><div class="kpi-value"><?= count($ppiList) ?></div></div></div>
        <div class="kpi-card"><div class="kpi-icon"><?= ico('refresh','ico ico-lg') ?></div><div><div class="kpi-label">Auto Sync</div><div class="kpi-value sm ok">● <?= ($settings['forceAutoIfSync'] ?? true) ? 'Enabled' : 'Optional' ?></div></div></div>
        <div class="kpi-card"><div class="kpi-icon"><?= ico('pcd','ico ico-lg') ?></div><div><div class="kpi-label">Exported Profiles</div><div class="kpi-value"><?= count(array_filter($ppiList, fn($p)=>!empty($p['hasActiveExport']))) ?></div></div></div>
        <div class="kpi-card"><div class="kpi-icon"><?= ico('trash','ico ico-lg') ?></div><div><div class="kpi-label">Pending Deletions</div><div class="kpi-value"><?= count(array_filter($ppiList, fn($p)=>($p['status']??'')==='pending_delete')) ?></div></div></div>
      </div>

      <div class="grid-main-side">
        <div class="card">
          <div class="card-header"><div><h2 class="card-title">Opted-In Player Profiles</h2><p class="card-desc">Players who have accepted Operator Management in My Profile.</p></div></div>
          <?php if (empty($ppiList)): ?>
            <div class="state-panel state-panel--compact">
              <span class="mentha-gem mentha-gem--silver" aria-hidden="true"></span>
              <div class="state-panel__title">No Opted-In Player Profiles</div>
              <p class="state-panel__desc">Players who opt into Operator Management in My Profile will appear here with opaque PPI IDs.</p>
            </div>
          <?php else: ?>
          <div class="table-wrap"><table class="fb-table">
            <thead><tr><th>Player</th><th>Status</th><th>Frozen</th><th>Actions</th></tr></thead>
            <tbody>
            <?php foreach ($ppiList as $p): $sel = $selectedPpi && $selectedPpi['playerId'] === $p['playerId']; ?>
              <tr class="<?= $sel ? 'selected' : '' ?>">
                <td><a href="/dashboard?tab=ppi&player_id=<?= h($p['playerId']) ?>"><strong><?= h($p['fbUsername'] ?: 'Unassigned') ?></strong></a><div class="dim mono small"><?= h(substr($p['playerId'],0,13)) ?>…</div></td>
                <td><span class="badge <?= ($p['status']??'')==='active' ? 'badge-green' : 'badge-yellow' ?>"><?= h($p['status'] ?? 'active') ?></span></td>
                <td><?= !empty($p['frozen']) ? '<span class="badge badge-red">Frozen</span>' : '<span class="dim small">No</span>' ?></td>
                <td><a class="btn btn-sm" href="/dashboard?tab=ppi&player_id=<?= h($p['playerId']) ?>">Inspect</a></td>
              </tr>
            <?php endforeach; ?>
            </tbody>
          </table></div>
          <?php endif; ?>
        </div>

        <div class="card">
          <div class="card-header"><h2 class="card-title">Player Profile</h2></div>
          <?php if (!$selectedPpi): ?>
            <div class="state-panel state-panel--compact">
              <span class="mentha-gem mentha-gem--silver" aria-hidden="true"></span>
              <div class="state-panel__title">No Player Selected</div>
              <p class="state-panel__desc">Select a player from the list to view details and manage their profile.</p>
            </div>
          <?php else: $pid = $selectedPpi['playerId']; ?>
            <div class="policy-row"><span class="muted">FB Username</span><strong><?= h($selectedPpi['fbUsername'] ?: '—') ?></strong></div>
            <div class="policy-row"><span class="muted">PPI ID</span><span class="mono small"><?= h(substr($pid,0,18)) ?>…</span></div>
            <div class="policy-row"><span class="muted">Status</span><span class="badge badge-green"><?= h($selectedPpi['status'] ?? 'active') ?></span></div>
            <div class="policy-row"><span class="muted">Frozen</span><strong><?= !empty($selectedPpi['frozen']) ? 'Yes (Visitor Mode)' : 'No' ?></strong></div>
            <div class="stack-sm mt-2">
              <form method="post" action="/dashboard"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="return_tab" value="ppi"><input type="hidden" name="return_query" value="&player_id=<?= h($pid) ?>"><input type="hidden" name="action" value="ppi_action"><input type="hidden" name="player_id" value="<?= h($pid) ?>"><input type="hidden" name="ppi_op" value="toggle_freeze"><button class="btn w-full" type="submit"><?= ico('snow') ?> <?= !empty($selectedPpi['frozen']) ? 'Unfreeze Profile' : 'Freeze Profile (Visitor Mode)' ?></button></form>
              <form method="post" action="/dashboard" class="flex gap-1">
                <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                <input type="hidden" name="return_tab" value="ppi">
                <input type="hidden" name="return_query" value="&player_id=<?= h($pid) ?>">
                <input type="hidden" name="action" value="ppi_action">
                <input type="hidden" name="player_id" value="<?= h($pid) ?>">
                <input type="hidden" name="ppi_op" value="kick">
                <input type="text" name="reason" placeholder="Kick reason (optional)" aria-label="Kick reason">
                <button class="btn btn-sm" type="submit">Kick</button>
              </form>
              <form method="post" action="/dashboard" class="card-recessed stack-xs">
                <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                <input type="hidden" name="return_tab" value="ppi">
                <input type="hidden" name="return_query" value="&player_id=<?= h($pid) ?>">
                <input type="hidden" name="action" value="ppi_action">
                <input type="hidden" name="player_id" value="<?= h($pid) ?>">
                <input type="hidden" name="ppi_op" value="block_server">
                <div class="small muted strong">Block from Server (Ban)</div>
                <select name="server_id" required aria-label="Target server to block">
                  <?php foreach ($servers as $srv): ?><option value="<?= h($srv['serverId']) ?>"><?= h($srv['serverName'] ?: $srv['serverId']) ?></option><?php endforeach; ?>
                </select>
                <input type="text" name="reason" placeholder="Reason (optional)" aria-label="Block reason">
                <button class="btn btn-danger btn-sm" type="submit">Block on Selected Server</button>
              </form>
              <form method="post" action="/dashboard" data-confirm-title="Full Block Player?" data-confirm="FULL BLOCK this player from ALL registered servers?">
                <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                <input type="hidden" name="return_tab" value="ppi">
                <input type="hidden" name="return_query" value="&player_id=<?= h($pid) ?>">
                <input type="hidden" name="action" value="ppi_action">
                <input type="hidden" name="player_id" value="<?= h($pid) ?>">
                <input type="hidden" name="ppi_op" value="block_full">
                <button class="btn btn-danger w-full" type="submit">Full Block (All Servers)</button>
              </form>
              <?php if (!empty($selectedPpi['blocks'])): ?>
                <div class="card-danger stack-xs">
                  <div class="small strong text-danger">Active Blocks</div>
                  <?php foreach ($selectedPpi['blocks'] as $blk): ?>
                    <div class="flex justify-between items-center gap-1">
                      <span class="small"><?= ($blk['serverId']??'')==='*' ? 'ALL SERVERS' : h($blk['serverId']) ?></span>
                      <form method="post" action="/dashboard"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="return_tab" value="ppi"><input type="hidden" name="return_query" value="&player_id=<?= h($pid) ?>"><input type="hidden" name="action" value="ppi_action"><input type="hidden" name="player_id" value="<?= h($pid) ?>"><input type="hidden" name="server_id" value="<?= h($blk['serverId']) ?>"><input type="hidden" name="ppi_op" value="unblock"><button class="btn btn-sm" type="submit">Unblock</button></form>
                    </div>
                  <?php endforeach; ?>
                </div>
              <?php endif; ?>
              <form method="post" action="/dashboard"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="return_tab" value="ppi"><input type="hidden" name="return_query" value="&player_id=<?= h($pid) ?>"><input type="hidden" name="action" value="ppi_action"><input type="hidden" name="player_id" value="<?= h($pid) ?>"><input type="hidden" name="ppi_op" value="delete_export"><button class="btn w-full" type="submit">Delete Privacy Export</button></form>
              <form method="post" action="/dashboard" data-confirm-title="Refactor PPI ID?" data-confirm="Refactor this player's PPI ID? They will need to rejoin."><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="return_tab" value="ppi"><input type="hidden" name="return_query" value="&player_id=<?= h($pid) ?>"><input type="hidden" name="action" value="ppi_action"><input type="hidden" name="player_id" value="<?= h($pid) ?>"><input type="hidden" name="ppi_op" value="refactor_id"><button class="btn w-full" type="submit"><?= ico('refresh') ?> Refactor ID</button></form>
              <form method="post" action="/dashboard" data-confirm-title="Request 24h Deletion?" data-confirm="Queue 24h deletion grace period for this profile?"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="return_tab" value="ppi"><input type="hidden" name="return_query" value="&player_id=<?= h($pid) ?>"><input type="hidden" name="action" value="ppi_action"><input type="hidden" name="player_id" value="<?= h($pid) ?>"><input type="hidden" name="ppi_op" value="delete_grace"><button class="btn btn-danger w-full" type="submit">Request 24h Deletion</button></form>
              <form method="post" action="/dashboard" data-confirm-title="Immediate Deletion?" data-confirm="IMMEDIATELY DELETE this player's PPI, PCD, and data? This cannot be undone!"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="return_tab" value="ppi"><input type="hidden" name="return_query" value="&player_id=<?= h($pid) ?>"><input type="hidden" name="action" value="ppi_action"><input type="hidden" name="player_id" value="<?= h($pid) ?>"><input type="hidden" name="ppi_op" value="delete_now"><button class="btn btn-danger w-full" type="submit"><?= ico('trash') ?> Immediate Deletion</button></form>
            </div>
          <?php endif; ?>
        </div>
      </div>

    <?php
    // ==================== TAB 7: PCD (EXTENDED!) ====================
    elseif ($tab === 'pcd'):
      $sub = $sub ?: 'clouds';
      $totalEntriesPcd = array_sum(array_map(fn($c)=>(int)($c['entryCount']??0), $pcdList));
      $totalMembersPcd = array_sum(array_map(fn($c)=>(int)($c['memberCount']??0), $pcdList));
      $corruptCount = ($selectedPcdRaw && empty($selectedPcdRaw['integrity']['healthy'])) ? 1 : 0;
    ?>
      <div class="kpi-strip">
        <div class="kpi-card"><div class="kpi-icon"><?= ico('pcd','ico ico-lg') ?></div><div><div class="kpi-label">Clouds</div><div class="kpi-value"><?= count($pcdList) ?></div></div></div>
        <div class="kpi-card"><div class="kpi-icon"><?= ico('ppi','ico ico-lg') ?></div><div><div class="kpi-label">Total Members</div><div class="kpi-value"><?= $totalMembersPcd ?></div></div></div>
        <div class="kpi-card"><div class="kpi-icon"><?= ico('db','ico ico-lg') ?></div><div><div class="kpi-label">Stored Entries</div><div class="kpi-value"><?= $totalEntriesPcd ?></div></div></div>
        <div class="kpi-card"><div class="kpi-icon"><?= ico('shield','ico ico-lg') ?></div><div><div class="kpi-label">Corrupted PCDs</div><div class="kpi-value <?= $corruptCount === 0 ? 'ok' : '' ?>"><?= $corruptCount ?></div></div></div>
        <div class="kpi-card"><div class="kpi-icon"><?= ico('server','ico ico-lg') ?></div><div><div class="kpi-label">Active Clouds</div><div class="kpi-value ok">● <?= count(array_filter($pcdList, fn($c)=>($c['status']??'')==='active')) ?></div></div></div>
      </div>

      <div class="subtabs">
        <?php $pcdQ = $selectedPcd ? '&pcd_id=' . h($selectedPcd['pcdId']) : ''; ?>
        <a class="subtab<?= $sub === 'clouds' ? ' active' : '' ?>" href="/dashboard?tab=pcd&sub=clouds<?= $pcdQ ?>">Clouds</a>
        <a class="subtab<?= $sub === 'import' ? ' active' : '' ?>" href="/dashboard?tab=pcd&sub=import<?= $pcdQ ?>">Import / Export</a>
        <a class="subtab<?= $sub === 'raw' ? ' active' : '' ?>" href="/dashboard?tab=pcd&sub=raw<?= $pcdQ ?>">Raw Editor</a>
      </div>

      <div class="grid-main-side">
        <div class="stack">
          <?php if ($sub === 'import'): ?>
            <div class="card">
              <div class="card-header wrap">
                <h2 class="card-title">Select Cloud for Entries Import / Export</h2>
                <form method="get" action="/dashboard" class="flex gap-1 items-center">
                  <input type="hidden" name="tab" value="pcd">
                  <input type="hidden" name="sub" value="import">
                  <select name="pcd_id" class="min-w-200" aria-label="Select PCD">
                    <?php foreach ($pcdList as $opt): ?>
                      <option value="<?= h($opt['pcdId']) ?>"<?= $selectedPcd && $selectedPcd['pcdId'] === $opt['pcdId'] ? ' selected' : '' ?>><?= h($opt['pcdName']) ?> (<?= h($opt['ownerFbUsername'] ?: 'Unowned') ?>)</option>
                    <?php endforeach; ?>
                  </select>
                  <button class="btn btn-sm" type="submit">Switch</button>
                </form>
              </div>
            </div>
            <div class="card">
              <div class="card-header"><h2 class="card-title">Import PCD (.json) — Corruption Checked</h2></div>
              <form method="post" action="/dashboard">
                <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                <input type="hidden" name="return_tab" value="pcd">
                <input type="hidden" name="return_sub" value="import">
                <input type="hidden" name="return_query" value="<?= $pcdQ ?>">
                <input type="hidden" name="action" value="pcd_import">
                <div class="field"><label for="pcd-import-file">Load .json file</label><input id="pcd-import-file" type="file" accept=".json,application/json" data-json-file-target="pcd-import-json"></div>
                <div class="field"><label for="pcd-import-json">Or paste PCD JSON payload</label><textarea id="pcd-import-json" name="json_payload" class="code-editor" required placeholder='{"format":"futurebridge-pcd-v1","pcd":{"pcdName":"ImportedVault"},"entries":[]}'></textarea></div>
                <div class="field"><label for="pcd-import-target">Target PCD ID (optional — blank creates new unowned PCD)</label><input id="pcd-import-target" type="text" name="target_pcd_id" placeholder="Leave blank for new unowned PCD"></div>
                <label class="inline-check"><input type="checkbox" name="replace_entries"><span>Replace existing entries if importing into an existing PCD</span></label>
                <button class="btn btn-primary" type="submit"><?= ico('upload') ?> Validate &amp; Import PCD</button>
              </form>
            </div>
            <?php if ($selectedPcd): ?>
            <div class="card">
              <div class="card-header"><h2 class="card-title">Import Chest Entries into <?= h($selectedPcd['pcdName']) ?></h2></div>
              <form method="post" action="/dashboard">
                <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                <input type="hidden" name="return_tab" value="pcd">
                <input type="hidden" name="return_sub" value="import">
                <input type="hidden" name="return_query" value="<?= $pcdQ ?>">
                <input type="hidden" name="action" value="pcd_entries_import">
                <input type="hidden" name="pcd_id" value="<?= h($selectedPcd['pcdId']) ?>">
                <div class="field"><label for="entries-import-file">Load entries .json file</label><input id="entries-import-file" type="file" accept=".json,application/json" data-json-file-target="entries-import-json"></div>
                <div class="field"><label for="entries-import-json">Entries JSON payload</label><textarea id="entries-import-json" name="json_payload" class="code-editor code-editor--sm" required placeholder='{"entries":[{"kind":"inventory","record":{"typeId":"minecraft:diamond","amount":4,"slot":0}}]}'></textarea></div>
                <label class="inline-check"><input type="checkbox" name="replace_existing"><span>Replace existing entries</span></label>
                <button class="btn btn-primary" type="submit"><?= ico('upload') ?> Validate &amp; Import Entries</button>
              </form>
            </div>
            <?php endif; ?>
          <?php elseif ($sub === 'raw' && $selectedPcd): ?>
            <div class="card">
              <div class="card-header wrap gap-1">
                <div><h2 class="card-title">Raw JSON Maintenance Editor — <?= h($selectedPcd['pcdName']) ?></h2><p class="card-desc">Directly inspect &amp; repair corrupted entries. Strict schema validation runs on save.</p></div>
                <form method="get" action="/dashboard" class="flex gap-1 items-center">
                  <input type="hidden" name="tab" value="pcd">
                  <input type="hidden" name="sub" value="raw">
                  <select name="pcd_id" class="min-w-200" aria-label="Select PCD to edit">
                    <?php foreach ($pcdList as $opt): ?>
                      <option value="<?= h($opt['pcdId']) ?>"<?= $selectedPcd['pcdId'] === $opt['pcdId'] ? ' selected' : '' ?>><?= h($opt['pcdName']) ?></option>
                    <?php endforeach; ?>
                  </select>
                  <button class="btn btn-sm" type="submit">Switch</button>
                </form>
              </div>
              <?php if ($selectedPcdRaw && empty($selectedPcdRaw['integrity']['healthy'])): ?>
                <div class="flash flash-err">Issues: <?= h(implode(' | ', $selectedPcdRaw['integrity']['issues'] ?? [])) ?></div>
              <?php endif; ?>
              <form method="post" action="/dashboard" data-confirm-title="Overwrite Raw PCD JSON?" data-confirm="Overwrite this PCD with edited JSON?">
                <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                <input type="hidden" name="return_tab" value="pcd">
                <input type="hidden" name="return_sub" value="raw">
                <input type="hidden" name="return_query" value="<?= $pcdQ ?>">
                <input type="hidden" name="action" value="pcd_raw_save">
                <input type="hidden" name="pcd_id" value="<?= h($selectedPcd['pcdId']) ?>">
                <textarea name="raw_json" class="code-editor code-editor--lg" aria-label="Raw PCD JSON"><?= h(json_encode(['pcd'=>$selectedPcdRaw['pcd']??[],'entries'=>$selectedPcdRaw['entries']??[]], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES)) ?></textarea>
                <div class="flex gap-1 mt-2">
                  <button class="btn btn-primary" type="submit">Validate &amp; Save Raw JSON</button>
                  <a class="btn" href="/dashboard?tab=pcd&sub=clouds<?= $pcdQ ?>">Back to Clouds</a>
                </div>
              </form>
            </div>
          <?php else: ?>
            <div class="card">
              <div class="card-header wrap">
                <div><h2 class="card-title">Opted-In Player Clouds (PCD)</h2><p class="card-desc">Clouds whose owners enabled Operator Management (plus unowned empty PCDs).</p></div>
                <form method="post" action="/dashboard" class="flex gap-1">
                  <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                  <input type="hidden" name="return_tab" value="pcd">
                  <input type="hidden" name="action" value="pcd_create_empty">
                  <input type="text" name="pcd_name" placeholder="Name (optional)" class="w-140" aria-label="New PCD name">
                  <button class="btn btn-primary btn-sm" type="submit"><?= ico('plus') ?> Create PCD</button>
                </form>
              </div>
              <?php if (empty($pcdList)): ?>
                <div class="state-panel state-panel--compact">
                  <span class="mentha-gem mentha-gem--silver" aria-hidden="true"></span>
                  <div class="state-panel__title">No Player Clouds Found</div>
                  <p class="state-panel__desc">Create an empty PCD above or wait for players to opt into Operator Management.</p>
                </div>
              <?php else: ?>
              <div class="table-wrap"><table class="fb-table">
                <thead><tr><th>Cloud Name</th><th>Owner (PPI)</th><th>Entries</th><th>Status</th><th>Integrity</th><th>Action</th></tr></thead>
                <tbody>
                <?php foreach ($pcdList as $c): $sel = $selectedPcd && $selectedPcd['pcdId'] === $c['pcdId']; ?>
                  <tr class="<?= $sel ? 'selected' : '' ?>">
                    <td><strong><?= h($c['pcdName']) ?></strong></td>
                    <td><?= !empty($c['ownerFbUsername']) ? h($c['ownerFbUsername']) : '<span class="badge badge-yellow">Unowned</span>' ?></td>
                    <td><?= (int)$c['entryCount'] ?></td>
                    <td><span class="badge <?= !empty($c['frozen']) ? 'badge-red' : (($c['status']??'')==='unowned_pending_delete' ? 'badge-yellow' : 'badge-green') ?>"><?= !empty($c['frozen']) ? 'Frozen' : h($c['status']) ?></span></td>
                    <td><span class="badge badge-green">✓ Healthy</span></td>
                    <td><a class="btn btn-sm" href="/dashboard?tab=pcd&sub=<?= h($sub) ?>&pcd_id=<?= h($c['pcdId']) ?>">Open</a></td>
                  </tr>
                <?php endforeach; ?>
                </tbody>
              </table></div>
              <?php endif; ?>
            </div>
            <?php if ($selectedPcdDetail && !empty($selectedPcdDetail['entries'])): ?>
              <div class="card">
                <div class="card-header"><h2 class="card-title">Chest Entries — <?= h($selectedPcd['pcdName'] ?? '') ?> (<?= count($selectedPcdDetail['entries']) ?>)</h2></div>
                <div class="grid-2 gap-1">
                  <?php foreach (array_slice($selectedPcdDetail['entries'], 0, 24) as $ent):
                    $src = mc_icon_src((string)($ent['typeId'] ?? ''), $iconMap);
                  ?>
                    <div class="entry-chip">
                      <div class="flex items-center gap-2">
                        <?php if ($src): ?><img class="mc-icon" src="<?= h($src) ?>" alt=""><?php endif; ?>
                        <div><div class="strong small"><?= h($ent['nameTag'] ?: preg_replace('/^minecraft:/', '', (string)$ent['typeId'])) ?> ×<?= (int)$ent['amount'] ?></div><div class="dim small"><?= h($ent['kind']) ?> · <?= h($ent['sourceServer']) ?></div></div>
                      </div>
                      <form method="post" action="/dashboard"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="return_tab" value="pcd"><input type="hidden" name="return_query" value="<?= $pcdQ ?>"><input type="hidden" name="action" value="pcd_action"><input type="hidden" name="pcd_id" value="<?= h($selectedPcd['pcdId']) ?>"><input type="hidden" name="pcd_op" value="remove_entry"><input type="hidden" name="entry_id" value="<?= h($ent['entryId']) ?>"><button class="btn btn-sm btn-danger" type="submit" aria-label="Remove entry">×</button></form>
                    </div>
                  <?php endforeach; ?>
                </div>
              </div>
            <?php endif; ?>
          <?php endif; ?>
        </div>

        <div class="stack">
          <?php if ($selectedPcd): $healthy = !$selectedPcdRaw || !empty($selectedPcdRaw['integrity']['healthy']); ?>
            <div class="card">
              <div class="card-header">
                <div><h2 class="card-title"><?= h($selectedPcd['pcdName']) ?></h2><div class="dim small">Owner: <?= h($selectedPcd['ownerFbUsername'] ?: 'Unowned (48h policy)') ?> · <span class="mono"><?= h(substr($selectedPcd['pcdId'],0,12)) ?>…</span></div></div>
                <span class="badge <?= !empty($selectedPcd['frozen']) ? 'badge-red' : 'badge-green' ?>"><?= !empty($selectedPcd['frozen']) ? 'Frozen' : 'Active' ?></span>
              </div>
              <div class="integrity-grid mb-2">
                <div class="integrity-item<?= $healthy ? '' : ' bad' ?>">Structure<strong><?= $healthy ? 'Valid' : 'Issue' ?></strong></div>
                <div class="integrity-item<?= $healthy ? '' : ' bad' ?>">Entries<strong><?= (int)$selectedPcd['entryCount'] ?></strong></div>
                <div class="integrity-item">Checksums<strong>SHA-256</strong></div>
                <div class="integrity-item">Refs<strong><?= h($selectedPcd['ownerFbUsername'] ? 'Linked' : 'None') ?></strong></div>
              </div>
              <div class="flex wrap gap-1">
                <a class="btn btn-sm" href="/dashboard?tab=pcd&download=pcd&pcd_id=<?= h($selectedPcd['pcdId']) ?>"><?= ico('download') ?> Export PCD (.json)</a>
                <a class="btn btn-sm" href="/dashboard?tab=pcd&download=entries&pcd_id=<?= h($selectedPcd['pcdId']) ?>"><?= ico('download') ?> Export Entries (.json)</a>
                <a class="btn btn-sm" href="/dashboard?tab=pcd&sub=import&pcd_id=<?= h($selectedPcd['pcdId']) ?>"><?= ico('upload') ?> Import</a>
                <a class="btn btn-sm" href="/dashboard?tab=pcd&sub=raw&pcd_id=<?= h($selectedPcd['pcdId']) ?>"><?= ico('code') ?> Raw Editor</a>
              </div>
            </div>

            <div class="card">
              <div class="card-header"><h2 class="card-title">Cloud Maintenance</h2></div>
              <div class="stack-sm">
                <form method="post" action="/dashboard"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="return_tab" value="pcd"><input type="hidden" name="return_query" value="<?= $pcdQ ?>"><input type="hidden" name="action" value="pcd_action"><input type="hidden" name="pcd_id" value="<?= h($selectedPcd['pcdId']) ?>"><input type="hidden" name="pcd_op" value="toggle_freeze"><button class="btn w-full" type="submit"><?= ico('snow') ?> <?= !empty($selectedPcd['frozen']) ? 'Unfreeze PCD' : 'Freeze PCD (Visitor Mode)' ?></button></form>
                <form method="post" action="/dashboard" data-confirm-title="Reset PCD PIN?" data-confirm="Clear the 4-digit PIN on this PCD? The player will need to set a new PIN in My Cloud."><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="return_tab" value="pcd"><input type="hidden" name="return_query" value="<?= $pcdQ ?>"><input type="hidden" name="action" value="pcd_action"><input type="hidden" name="pcd_id" value="<?= h($selectedPcd['pcdId']) ?>"><input type="hidden" name="pcd_op" value="reset_pin"><button class="btn w-full" type="submit"><?= ico('key') ?> Reset PIN</button></form>
                <?php if (($selectedPcd['status'] ?? '') === 'unowned_pending_delete'): ?>
                  <form method="post" action="/dashboard"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="return_tab" value="pcd"><input type="hidden" name="return_query" value="<?= $pcdQ ?>"><input type="hidden" name="action" value="pcd_action"><input type="hidden" name="pcd_id" value="<?= h($selectedPcd['pcdId']) ?>"><input type="hidden" name="pcd_op" value="cancel_delete"><button class="btn btn-primary w-full" type="submit">Cancel Scheduled Deletion</button></form>
                <?php else: ?>
                  <form method="post" action="/dashboard" data-confirm-title="Schedule 24h Deletion?" data-confirm="Schedule this PCD for deletion in 24 hours (grace period)?"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="return_tab" value="pcd"><input type="hidden" name="return_query" value="<?= $pcdQ ?>"><input type="hidden" name="action" value="pcd_action"><input type="hidden" name="pcd_id" value="<?= h($selectedPcd['pcdId']) ?>"><input type="hidden" name="pcd_op" value="delete_grace"><button class="btn btn-danger w-full" type="submit">Request 24h Grace Deletion</button></form>
                <?php endif; ?>
                <form method="post" action="/dashboard" data-confirm-title="Immediate PCD Deletion?" data-confirm="IMMEDIATELY DELETE this PCD and all its entries?"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="return_tab" value="pcd"><input type="hidden" name="return_query" value="<?= $pcdQ ?>"><input type="hidden" name="action" value="pcd_action"><input type="hidden" name="pcd_id" value="<?= h($selectedPcd['pcdId']) ?>"><input type="hidden" name="pcd_op" value="delete_now"><button class="btn btn-danger w-full" type="submit"><?= ico('trash') ?> Immediate Deletion</button></form>
              </div>
            </div>

            <?php $pcdMembers = $selectedPcdDetail['members'] ?? []; $pcdBlocked = $selectedPcdDetail['blocked'] ?? []; ?>
            <div class="card">
              <div class="card-header">
                <h2 class="card-title">PCD Members (<?= count($pcdMembers) ?>)</h2>
                <span class="badge <?= !empty($selectedPcd['sharingEnabled']) ? 'badge-green' : 'badge-gray' ?>"><?= !empty($selectedPcd['sharingEnabled']) ? 'Sharing ON' : 'Sharing OFF' ?></span>
              </div>
              <div class="stack-xs">
                <?php if (empty($pcdMembers)): ?>
                  <p class="muted small m-0">No owner or active members assigned.</p>
                <?php else: foreach ($pcdMembers as $mem): $isOwner = ($mem['role'] ?? '') === 'owner'; ?>
                  <div class="entry-chip">
                    <div>
                      <div class="strong small"><?= h($mem['fbUsername'] ?: 'Unnamed') ?> <span class="badge <?= $isOwner ? 'badge-home' : 'badge-gray' ?>"><?= $isOwner ? 'Owner' : 'Member' ?></span></div>
                      <div class="dim small mono"><?= h(substr((string)($mem['playerId'] ?? ''), 0, 12)) ?>…</div>
                    </div>
                    <?php if (!$isOwner && !empty($mem['playerId'])): ?>
                      <div class="flex gap-1">
                        <form method="post" action="/dashboard" data-confirm-title="Transfer PCD Ownership?" data-confirm="Transfer ownership to <?= h($mem['fbUsername'] ?: 'this member') ?>? The current owner will get a new empty PCD."><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="return_tab" value="pcd"><input type="hidden" name="return_query" value="<?= $pcdQ ?>"><input type="hidden" name="action" value="pcd_action"><input type="hidden" name="pcd_id" value="<?= h($selectedPcd['pcdId']) ?>"><input type="hidden" name="target_player_id" value="<?= h($mem['playerId']) ?>"><input type="hidden" name="pcd_op" value="transfer_ownership"><button class="btn btn-sm" type="submit" title="Transfer ownership">Make Owner</button></form>
                        <form method="post" action="/dashboard" data-confirm-title="Kick PCD Member?" data-confirm="Kick <?= h($mem['fbUsername'] ?: 'this member') ?> from this PCD?"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="return_tab" value="pcd"><input type="hidden" name="return_query" value="<?= $pcdQ ?>"><input type="hidden" name="action" value="pcd_action"><input type="hidden" name="pcd_id" value="<?= h($selectedPcd['pcdId']) ?>"><input type="hidden" name="target_player_id" value="<?= h($mem['playerId']) ?>"><input type="hidden" name="pcd_op" value="kick_member"><button class="btn btn-sm btn-danger" type="submit" title="Kick member">Kick</button></form>
                      </div>
                    <?php endif; ?>
                  </div>
                <?php endforeach; endif; ?>
                <form method="post" action="/dashboard" class="flex gap-1 mt-1" data-confirm-title="Add PCD Member?" data-confirm="Add this player to the PCD? Their own Cloud will become dormant.">
                  <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                  <input type="hidden" name="return_tab" value="pcd">
                  <input type="hidden" name="return_query" value="<?= $pcdQ ?>">
                  <input type="hidden" name="action" value="pcd_action">
                  <input type="hidden" name="pcd_id" value="<?= h($selectedPcd['pcdId']) ?>">
                  <input type="hidden" name="pcd_op" value="add_member">
                  <input type="text" name="target_player_id" placeholder="Player ID (UUID) to add" required aria-label="Player ID to add">
                  <button class="btn btn-primary btn-sm" type="submit">Add</button>
                </form>
              </div>
            </div>

            <div class="card">
              <div class="card-header"><h2 class="card-title">PCD Blocklist (<?= count($pcdBlocked) ?>)</h2></div>
              <div class="stack-xs">
                <?php if (empty($pcdBlocked)): ?>
                  <p class="muted small m-0">No blocked players on this PCD.</p>
                <?php else: foreach ($pcdBlocked as $blk): ?>
                  <div class="entry-chip">
                    <div>
                      <div class="strong small"><?= h($blk['fbUsername'] ?: 'Unnamed') ?></div>
                      <div class="dim small mono"><?= h(substr((string)($blk['playerId'] ?? ''), 0, 12)) ?>…</div>
                    </div>
                    <form method="post" action="/dashboard"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="return_tab" value="pcd"><input type="hidden" name="return_query" value="<?= $pcdQ ?>"><input type="hidden" name="action" value="pcd_action"><input type="hidden" name="pcd_id" value="<?= h($selectedPcd['pcdId']) ?>"><input type="hidden" name="target_player_id" value="<?= h($blk['playerId']) ?>"><input type="hidden" name="pcd_op" value="unblock_player"><button class="btn btn-sm" type="submit">Unblock</button></form>
                  </div>
                <?php endforeach; endif; ?>
                <form method="post" action="/dashboard" class="flex gap-1 mt-1" data-confirm-title="Block Player from PCD?" data-confirm="Block this player from joining this PCD?">
                  <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                  <input type="hidden" name="return_tab" value="pcd">
                  <input type="hidden" name="return_query" value="<?= $pcdQ ?>">
                  <input type="hidden" name="action" value="pcd_action">
                  <input type="hidden" name="pcd_id" value="<?= h($selectedPcd['pcdId']) ?>">
                  <input type="hidden" name="pcd_op" value="block_player">
                  <input type="text" name="target_player_id" placeholder="Player ID (UUID) to block" required aria-label="Player ID to block">
                  <button class="btn btn-danger btn-sm" type="submit">Block</button>
                </form>
              </div>
            </div>
          <?php else: ?>
            <div class="state-panel state-panel--compact">
              <span class="mentha-gem mentha-gem--silver" aria-hidden="true"></span>
              <div class="state-panel__title">No Cloud Selected</div>
              <p class="state-panel__desc">Create or select a PCD to inspect, export, import, or repair it.</p>
            </div>
          <?php endif; ?>
        </div>
      </div>

    <?php
    // ==================== TAB 8: API ACCOUNT ====================
    elseif ($tab === 'account'):
      $sub = $sub ?: 'profile';
      $prefs = $adminProfile['prefs'] ?? ['sessionNotifications'=>true,'showAdvancedTools'=>false];
    ?>
      <div class="kpi-strip">
        <div class="kpi-card"><div class="kpi-icon"><?= ico('ppi','ico ico-lg') ?></div><div><div class="kpi-label">Account Type</div><div class="kpi-value sm"><?= h($adminProfile['role'] ?? 'Operator') ?></div></div></div>
        <div class="kpi-card"><div class="kpi-icon"><?= ico('shield','ico ico-lg') ?></div><div><div class="kpi-label">Access Level</div><div class="kpi-value sm">Admin</div></div></div>
        <div class="kpi-card"><div class="kpi-icon"><?= ico('key','ico ico-lg') ?></div><div><div class="kpi-label">Active Sessions</div><div class="kpi-value"><?= (int)($sum['activeSessions'] ?? 1) ?></div></div></div>
        <div class="kpi-card"><div class="kpi-icon"><?= ico('user','ico ico-lg') ?></div><div><div class="kpi-label">Last Access</div><div class="kpi-value sm"><?= h(fmt_date($adminProfile['lastLoginAt'] ?? null)) ?></div></div></div>
      </div>

      <div class="subtabs">
        <a class="subtab<?= $sub === 'profile' ? ' active' : '' ?>" href="/dashboard?tab=account&sub=profile">Profile</a>
        <a class="subtab<?= $sub === 'access' ? ' active' : '' ?>" href="/dashboard?tab=account&sub=access">Access &amp; Requests<?= $pendingOpCount > 0 ? " ({$pendingOpCount})" : '' ?></a>
        <a class="subtab<?= $sub === 'creds' ? ' active' : '' ?>" href="/dashboard?tab=account&sub=creds">Credentials</a>
        <a class="subtab<?= $sub === 'updates' ? ' active' : '' ?>" href="/dashboard?tab=account&sub=updates">Updates<?= $updateAvailable ? ' •' : '' ?></a>
      </div>

      <?php if ($sub === 'updates'):
        $rep = $updateReport ?? [];
        $updStatus = (string)($rep['status'] ?? 'error');
        $updAssets = $rep['assets'] ?? [];
      ?>
        <div class="grid-main-side">
          <div class="card">
            <div class="card-header">
              <div><h2 class="card-title">FutureBridge Updater (GitHub Releases)</h2><p class="card-desc">Lightweight 6-hour cached check against <code>MintXeido/FutureBridge</code> releases (no background polling).</p></div>
              <a class="btn btn-primary btn-sm" href="/dashboard?tab=account&sub=updates&check=1"><?= ico('refresh') ?> Check Now</a>
            </div>
            <div class="grid-2 mb-2">
              <div class="kpi-card"><div><div class="kpi-label">Installed API</div><div class="kpi-value sm">v<?= h($rep['currentVersion'] ?? ($sum['apiVersion'] ?? '0.9.9')) ?></div></div></div>
              <div class="kpi-card"><div><div class="kpi-label">Latest Release</div><div class="kpi-value sm <?= !empty($rep['updateAvailable']) ? 'ok' : '' ?>"><?= h($rep['tagName'] ?? 'None published') ?></div></div></div>
            </div>
            <?php if ($updStatus === 'update_available'): ?>
              <div class="flash flash-ok"><span>New release <strong><?= h($rep['tagName']) ?></strong> is available! Review notes &amp; run the host script below.</span></div>
            <?php elseif ($updStatus === 'up_to_date'): ?>
              <div class="health-banner mb-2"><?= ico('check') ?><span>You are running the latest published release.</span></div>
            <?php elseif ($updStatus === 'no_releases'): ?>
              <div class="flash flash-warn"><span>No GitHub Releases have been published yet at <code>MintXeido/FutureBridge</code>.</span></div>
            <?php elseif ($updStatus === 'error'): ?>
              <div class="flash flash-err"><span>Update check failed: <?= h($rep['error'] ?? 'Could not reach GitHub API.') ?></span></div>
            <?php endif; ?>

            <?php if (!empty($rep['packUpdateIncluded'])): ?>
              <div class="flash flash-warn"><span>This release includes Bedrock BP/RP zip archives — remember to update your connected servers&apos; packs together with the API to avoid version drift.</span></div>
            <?php endif; ?>

            <?php if (!empty($rep['updateCommand'])): ?>
              <div class="field mt-2">
                <label>Safe Host Update Command (backs up MariaDB, verifies SHA-256, auto-rolls back on failure)</label>
                <div class="flex gap-1">
                  <input type="text" class="mono" value="<?= h($rep['updateCommand']) ?>" readonly>
                  <button type="button" class="btn btn-sm" data-copy="<?= h($rep['updateCommand']) ?>"><?= ico('copy') ?> Copy</button>
                </div>
              </div>
            <?php endif; ?>

            <?php if (!empty($rep['notes'])): ?>
              <div class="field mt-2">
                <label for="upd-release-notes">Release Notes</label>
                <textarea id="upd-release-notes" class="code-editor code-editor--sm" readonly><?= h($rep['notes']) ?></textarea>
              </div>
            <?php endif; ?>
            <div class="small dim mt-2">
              Last checked: <?= h(fmt_date($rep['checkedAt'] ?? null)) ?><?= !empty($rep['cached']) ? ' (cached)' : '' ?>
              <?php if (!empty($rep['releaseUrl'])): ?> · <a href="<?= h($rep['releaseUrl']) ?>" target="_blank" rel="noopener noreferrer">View on GitHub →</a><?php endif; ?>
            </div>
          </div>

          <div class="card">
            <div class="card-header"><h2 class="card-title">Release Assets &amp; Integrity</h2></div>
            <?php foreach (['apiZip'=>'API Archive','bpZip'=>'Behavior Pack','rpZip'=>'Resource Pack','checksums'=>'SHA-256 Checksums'] as $ak => $al):
              $asset = $updAssets[$ak] ?? null;
            ?>
              <div class="policy-row">
                <div><div class="policy-title"><?= h($al) ?></div><div class="dim small mono"><?= $asset ? h($asset['name']) : 'Not attached' ?></div></div>
                <?php if ($asset): ?><a class="btn btn-sm" href="<?= h($asset['url']) ?>" target="_blank" rel="noopener noreferrer" aria-label="Download <?= h($al) ?>"><?= ico('download') ?></a><?php else: ?><span class="badge">—</span><?php endif; ?>
              </div>
            <?php endforeach; ?>
            <p class="dim small mt-2">For security, the Node API container never modifies itself or mounts <code>docker.sock</code>. Updates are always applied on the host via <code>vps/fb-update.sh</code>.</p>
          </div>
        </div>
      <?php elseif ($sub === 'access'):
        $deniedCount = count(array_filter($opRequests, fn($x)=>($x['status']??'')==='denied'));
      ?>
        <div class="card">
          <div class="card-header">
            <div class="flex items-center gap-2"><h2 class="card-title">Operator Account Requests</h2><span class="badge"><?= count($opRequests) ?> total</span></div>
            <?php if ($deniedCount > 0): ?>
              <form method="post" action="/dashboard" data-confirm-title="Clear Denied Requests?" data-confirm="Clear all <?= $deniedCount ?> denied operator request(s)?">
                <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                <input type="hidden" name="return_tab" value="account">
                <input type="hidden" name="return_sub" value="access">
                <input type="hidden" name="action" value="op_requests_clear_denied">
                <button class="btn btn-sm btn-danger" type="submit"><?= ico('trash') ?> Clear Denied (<?= $deniedCount ?>)</button>
              </form>
            <?php endif; ?>
          </div>
          <?php if (empty($opRequests)): ?>
            <div class="state-panel state-panel--compact">
              <span class="mentha-gem mentha-gem--silver" aria-hidden="true"></span>
              <div class="state-panel__title">No Operator Requests Yet</div>
              <p class="state-panel__desc">Requests submitted via <code>/register</code> will appear here for administrator review.</p>
            </div>
          <?php else: ?>
          <div class="table-wrap"><table class="fb-table">
            <thead><tr><th>Desired Username</th><th>Email</th><th>Reason</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>
            <?php foreach ($opRequests as $reqRow): ?>
              <tr>
                <td><strong><?= h($reqRow['desiredUsername']) ?></strong></td>
                <td class="small"><?= h($reqRow['email']) ?></td>
                <td class="small muted"><?= h($reqRow['reason']) ?></td>
                <td><span class="badge <?= $reqRow['status']==='approved' ? 'badge-green' : ($reqRow['status']==='denied' ? 'badge-red' : 'badge-yellow') ?>"><?= h($reqRow['status']) ?></span></td>
                <td>
                  <?php if ($reqRow['status'] === 'pending'): ?>
                    <div class="flex gap-1">
                      <form method="post" action="/dashboard"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="return_tab" value="account"><input type="hidden" name="return_sub" value="access"><input type="hidden" name="action" value="op_request_decide"><input type="hidden" name="request_id" value="<?= h($reqRow['requestId']) ?>"><input type="hidden" name="decision" value="approve"><button class="btn btn-sm btn-primary" type="submit">Approve</button></form>
                      <form method="post" action="/dashboard" data-confirm-title="Deny Operator Request?" data-confirm="Deny operator account request for <?= h($reqRow['desiredUsername']) ?>?"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="return_tab" value="account"><input type="hidden" name="return_sub" value="access"><input type="hidden" name="action" value="op_request_decide"><input type="hidden" name="request_id" value="<?= h($reqRow['requestId']) ?>"><input type="hidden" name="decision" value="deny"><button class="btn btn-sm btn-danger" type="submit">Deny</button></form>
                    </div>
                  <?php else: ?><span class="dim small">By <?= h($reqRow['reviewedBy'] ?? 'admin') ?></span><?php endif; ?>
                </td>
              </tr>
            <?php endforeach; ?>
            </tbody>
          </table></div>
          <?php endif; ?>
        </div>
      <?php elseif ($sub === 'creds'): ?>
        <div class="card max-w-620">
          <div class="card-header"><div class="card-title-wrap"><?= ico('lock') ?><h2 class="card-title">Main API Account — Terminal Only</h2></div><span class="badge badge-green">Protected</span></div>
          <p class="muted mt-0">For security, operator accounts <strong>cannot</strong> reset, change, or delete the main FutureBridge API account from the web dashboard (enforced by API <code>403 terminal_only</code>).</p>
          <div class="field mt-2">
            <label for="reset-admin-cmd">To rotate credentials or reset the main API account on your VPS / host terminal:</label>
            <div class="flex gap-1">
              <input id="reset-admin-cmd" type="text" class="mono" value="docker exec -it futurebridge-api node api/src/reset-admin-cli.js" readonly>
              <button type="button" class="btn btn-sm" data-copy="docker exec -it futurebridge-api node api/src/reset-admin-cli.js"><?= ico('copy') ?> Copy</button>
            </div>
          </div>
          <p class="dim small mt-2">You can still update display name, notification email, and preferences under the <strong>Profile</strong> tab.</p>
        </div>
      <?php else: ?>
        <div class="grid-main-side-eq">
          <div class="stack">
            <div class="card">
              <div class="card-header"><div class="card-title-wrap"><?= ico('user') ?><div><h2 class="card-title">Account Profile</h2><p class="card-desc">Your operator account for the FutureBridge API.</p></div></div></div>
              <form method="post" action="/dashboard">
                <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                <input type="hidden" name="return_tab" value="account">
                <input type="hidden" name="action" value="account_profile_save">
                <div class="field"><label for="acc-username">Username</label><input id="acc-username" type="text" value="<?= h($adminProfile['username'] ?? ($sum['username'] ?? '')) ?>" readonly></div>
                <div class="field"><label for="acc-display">Display Name</label><input id="acc-display" type="text" name="display_name" value="<?= h($adminProfile['displayName'] ?? '') ?>"></div>
                <div class="field"><label for="acc-email">Email</label><input id="acc-email" type="email" name="email" value="<?= h($adminProfile['email'] ?? '') ?>"></div>
                <div class="field"><label>Role</label><div><span class="badge"><?= h($adminProfile['role'] ?? 'Operator') ?></span></div></div>
                <div class="field"><label for="acc-id">Account ID</label><div class="flex gap-1"><input id="acc-id" type="text" class="mono" value="<?= h($adminProfile['accountId'] ?? '—') ?>" readonly><button type="button" class="btn btn-sm" data-copy="<?= h($adminProfile['accountId'] ?? '') ?>" aria-label="Copy Account ID"><?= ico('copy') ?></button></div></div>
                <div class="policy-row"><div><div class="policy-title">Enable session notifications</div><div class="policy-sub">Notify when a new session accesses your account.</div></div><input type="checkbox" name="pref_session_notifs"<?= !empty($prefs['sessionNotifications']) ? ' checked' : '' ?> class="w-auto" aria-label="Enable session notifications"></div>
                <div class="policy-row"><div><div class="policy-title">Show advanced tools</div><div class="policy-sub">Display experimental or developer options.</div></div><input type="checkbox" name="pref_adv_tools"<?= !empty($prefs['showAdvancedTools']) ? ' checked' : '' ?> class="w-auto" aria-label="Show advanced tools"></div>
                <div class="flex gap-1 mt-2 justify-end">
                  <button class="btn btn-primary" type="submit">✓ Save Changes</button>
                </div>
              </form>
            </div>
            <div class="card">
              <div class="card-header"><h2 class="card-title">Account Information</h2></div>
              <div class="grid-4">
                <div><div class="dim small">Created</div><div class="small strong"><?= h(fmt_date($adminProfile['createdAt'] ?? null)) ?></div></div>
                <div><div class="dim small">Updated</div><div class="small strong"><?= h(fmt_date($adminProfile['updatedAt'] ?? null)) ?></div></div>
                <div><div class="dim small">Login IP (Last)</div><div class="mono small"><?= h($adminProfile['lastLoginIp'] ?? '—') ?></div></div>
                <div><div class="dim small">Sessions</div><div class="small strong"><?= (int)($sum['activeSessions'] ?? 1) ?> active</div></div>
              </div>
            </div>
          </div>

          <div class="stack">
            <div class="card">
              <div class="card-header"><div class="card-title-wrap"><?= ico('shield') ?><div><h2 class="card-title">API Access</h2><p class="card-desc">Connection details and identifiers for this account.</p></div></div></div>
              <div class="field"><label for="acc-api-ep">API Endpoint</label><div class="flex gap-1"><input id="acc-api-ep" type="text" class="mono" value="<?= h(api_base_url()) ?>" readonly><button type="button" class="btn btn-sm" data-copy="<?= h(api_base_url()) ?>" aria-label="Copy API Endpoint"><?= ico('copy') ?></button></div></div>
              <div class="field"><label for="acc-api-key">API Key Prefix</label><input id="acc-api-key" type="text" class="mono" value="<?= h($sum['apiKeyPrefix'] ?? 'fbk_...') ?>" readonly></div>
              <div class="policy-row"><span class="muted">Account Status</span><span class="small text-ok"><span class="status-dot dot-green"></span> Active</span></div>
              <div class="policy-row"><span class="muted">Email Notifications</span><span class="small <?= !empty($sum['smtpConfigured']) ? 'text-ok' : 'text-warn' ?>"><span class="status-dot <?= !empty($sum['smtpConfigured']) ? 'dot-green' : 'dot-yellow' ?>"></span> <?= !empty($sum['smtpConfigured']) ? 'SMTP Ready' : 'Not configured (set FB_SMTP_*)' ?></span></div>
            </div>
            <div class="card">
              <div class="card-header"><h2 class="card-title">Security</h2></div>
              <p class="muted small mt-0">Resetting, changing, or deleting the main API account is locked to the server terminal only.</p>
              <a class="btn" href="/dashboard?tab=account&sub=creds"><?= ico('lock') ?> View Terminal Instructions</a>
            </div>
          </div>
        </div>
      <?php endif; ?>
    <?php endif; ?>
  </main>
</div>
<?php render_foot(); ?>
