<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';

$uriPath = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
$uriPath = rtrim($uriPath, '/') ?: '/';

// Root redirect
if ($uriPath === '/') {
    redirect(admin_token() ? '/dashboard' : '/login');
}

// Logout
if ($uriPath === '/logout') {
    if ($_SERVER['REQUEST_METHOD'] === 'POST' && verify_csrf()) {
        $_SESSION = [];
        session_regenerate_id(true);
        flash('ok', 'Logged out.');
    }
    redirect('/login');
}

// Check API admin setup status (public endpoint reveals ONLY configured boolean — no secrets/username).
$statusRes = api_request('/v1/api-admin/public-status');
$apiConfigured = (bool)($statusRes['body']['configured'] ?? true);
$suggestedPw = '';
$registeredUsername = '';

// /register — First-time API admin setup (redirects to /login once configured)
if ($uriPath === '/register') {
    if ($apiConfigured) {
        flash('warn', 'API admin account is already configured. Please log in.');
        redirect('/login');
    }
    if ($_SERVER['REQUEST_METHOD'] === 'POST') {
        if (!verify_csrf()) {
            flash('err', 'Invalid security token. Please try again.');
            redirect('/register');
        }
        $username = trim((string)($_POST['username'] ?? ''));
        $password = (string)($_POST['password'] ?? '');
        $reg = api_request('/v1/api-admin/register', 'POST', [
            'username' => $username,
            'password' => $password,
        ]);
        if ($reg['status'] >= 200 && $reg['status'] < 300 && !empty($reg['body']['apiSessionToken'])) {
            session_regenerate_id(true);
            $_SESSION['api_session_token'] = $reg['body']['apiSessionToken'];
            $_SESSION['api_admin_user'] = $reg['body']['username'] ?? $username;
            $_SESSION['once_secret'] = [
                'username' => $reg['body']['username'] ?? $username,
                'apiKey' => $reg['body']['apiKey'] ?? '',
                'note' => 'Save your API Key now — it is shown only once.',
            ];
            flash('ok', 'FutureBridge API account registered successfully.');
            redirect('/dashboard?tab=account');
        }
        flash('err', (string)($reg['body']['message'] ?? $reg['body']['error'] ?? 'Registration failed.'));
        redirect('/register');
    }

    $flash = consume_flash();
    ?>
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>FB Dashboard — Register</title>
  <link rel="stylesheet" href="/assets/styles.css">
</head>
<body class="auth-page">
  <main class="auth-card">
    <div class="auth-brand">
      <img src="/assets/fb-logo.png" alt="FutureBridge">
      <span class="brand-word">FB<span class="beta">Beta</span></span>
      <span class="auth-sep">&bull;</span>
      <span class="auth-title">Register</span>
    </div>
    <?php if ($flash): ?>
      <div class="flash <?= h($flash['type']) ?>"><?= h($flash['msg']) ?></div>
    <?php endif; ?>
    <p class="muted" style="text-align:center;color:#e6fff9;margin-top:0">First-time FutureBridge API administrator setup.</p>
    <form method="post" action="/register" autocomplete="off">
      <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
      <div class="auth-row">
        <label for="username">Username</label>
        <input id="username" class="input" type="text" name="username" value="admin" required minlength="3" maxlength="64" pattern="[a-zA-Z0-9_.\-]+" placeholder="admin">
      </div>
      <div class="auth-row">
        <label for="password">Password</label>
        <input id="password" class="input" type="text" name="password" value="<?= h($suggestedPw) ?>" required minlength="8" maxlength="128" placeholder="Min 8 characters">
      </div>
      <div class="auth-actions">
        <button type="submit" class="btn btn-lg">Create API Account</button>
        <a href="/login" class="auth-link">Already configured? Go to Login</a>
      </div>
    </form>
  </main>
</body>
</html>
    <?php
    exit;
}

// /login
if ($uriPath === '/login') {
    if (admin_token()) {
        $chk = api_request('/v1/api-admin/summary', 'GET', null, admin_token());
        if ($chk['status'] >= 200 && $chk['status'] < 300) {
            redirect('/dashboard');
        }
        unset($_SESSION['api_session_token']);
    }
    if ($_SERVER['REQUEST_METHOD'] === 'POST') {
        if (!verify_csrf()) {
            flash('err', 'Invalid security token. Please try again.');
            redirect('/login');
        }
        $username = trim((string)($_POST['username'] ?? ''));
        $password = (string)($_POST['password'] ?? '');
        $res = api_request('/v1/api-admin/login', 'POST', [
            'username' => $username,
            'password' => $password,
        ]);
        if ($res['status'] >= 200 && $res['status'] < 300 && !empty($res['body']['apiSessionToken'])) {
            session_regenerate_id(true);
            $_SESSION['api_session_token'] = $res['body']['apiSessionToken'];
            $_SESSION['api_admin_user'] = $res['body']['username'] ?? $username;
            flash('ok', 'Signed in to FutureBridge API Dashboard.');
            redirect('/dashboard');
        }
        flash('err', (string)($res['body']['message'] ?? $res['body']['error'] ?? 'Invalid credentials.'));
        redirect('/login');
    }

    $flash = consume_flash();
    ?>
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>FB Dashboard — Login</title>
  <link rel="stylesheet" href="/assets/styles.css">
</head>
<body class="auth-page">
  <main class="auth-card">
    <div class="auth-brand">
      <img src="/assets/fb-logo.png" alt="FutureBridge">
      <span class="brand-word">FB<span class="beta">Beta</span></span>
      <span class="auth-sep">&bull;</span>
      <span class="auth-title">Login</span>
    </div>
    <?php if ($flash): ?>
      <div class="flash <?= h($flash['type']) ?>"><?= h($flash['msg']) ?></div>
    <?php endif; ?>
    <?php if (!$apiConfigured && $statusRes['status'] === 200): ?>
      <div class="flash warn">API account is not configured yet. <a href="/register" style="text-decoration:underline">Complete setup here</a>.</div>
    <?php endif; ?>
    <form method="post" action="/login" autocomplete="on">
      <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
      <div class="auth-row">
        <label for="username">Username</label>
        <input id="username" class="input" type="text" name="username" value="<?= h($registeredUsername) ?>" required placeholder="Username or API Key">
      </div>
      <div class="auth-row">
        <label for="password">Password</label>
        <input id="password" class="input" type="password" name="password" required placeholder="Password">
      </div>
      <div class="auth-actions">
        <button type="submit" class="btn btn-lg">Submit</button>
        <?php if (!$apiConfigured && $statusRes['status'] === 200): ?>
          <a href="/register" class="auth-link">First-time setup? Register</a>
        <?php endif; ?>
      </div>
    </form>
  </main>
</body>
</html>
    <?php
    exit;
}

// Require valid admin session for /dashboard
if (!str_starts_with($uriPath, '/dashboard')) {
    http_response_code(404);
    echo 'Not Found';
    exit;
}

$token = admin_token();
if (!$token) {
    redirect('/login');
}

$tab = (string)($_GET['tab'] ?? 'summary');
if (!in_array($tab, ['summary', 'db', 'spi', 'ppi', 'pcd', 'account'], true)) {
    $tab = 'summary';
}

// Handle POST actions
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    if (!verify_csrf()) {
        flash('err', 'CSRF verification failed. Please retry.');
        redirect('/dashboard?tab=' . urlencode($tab));
    }
    $act = (string)($_POST['action'] ?? '');

    if ($act === 'toggle_force_sync') {
        $en = ($_POST['enabled'] ?? '0') === '1';
        $r = api_request('/v1/api-admin/settings/force-auto-if-sync', 'POST', ['enabled' => $en], $token);
        flash($r['status'] < 300 ? 'ok' : 'err', $r['status'] < 300
            ? ('Force Auto IF-Sync ' . ($en ? 'ENABLED.' : 'DISABLED.'))
            : (string)($r['body']['message'] ?? $r['body']['error'] ?? 'Failed.'));
        redirect('/dashboard?tab=db');
    }

    if ($act === 'toggle_shared_pcd') {
        $en = ($_POST['enabled'] ?? '0') === '1';
        $r = api_request('/v1/api-admin/settings/shared-pcd', 'POST', ['enabled' => $en], $token);
        flash($r['status'] < 300 ? 'ok' : 'err', $r['status'] < 300
            ? ($en ? 'Shared Cloud feature ENABLED.' : ('Shared Cloud feature DISABLED. Reset ' . (int)($r['body']['resetPcdCount'] ?? 0) . ' cloud(s), kicked ' . (int)($r['body']['kickedCount'] ?? 0) . ' member(s).'))
            : (string)($r['body']['message'] ?? $r['body']['error'] ?? 'Failed.'));
        redirect('/dashboard?tab=db');
    }

    if ($act === 'toggle_freeze') {
        $scope = (string)($_POST['scope'] ?? '');
        $frozen = ($_POST['frozen'] ?? '0') === '1';
        $r = api_request('/v1/api-admin/db/freeze', 'POST', ['scope' => $scope, 'frozen' => $frozen], $token);
        flash($r['status'] < 300 ? 'ok' : 'err', $r['status'] < 300
            ? ("{$scope} " . ($frozen ? 'FROZEN.' : 'unfrozen.'))
            : (string)($r['body']['message'] ?? $r['body']['error'] ?? 'Failed.'));
        redirect('/dashboard?tab=db');
    }

    if ($act === 'db_reset') {
        $r = api_request('/v1/api-admin/db/reset', 'POST', [
            'action' => (string)($_POST['reset_action'] ?? ''),
            'confirmPassword' => (string)($_POST['confirm_password'] ?? ''),
        ], $token);
        flash($r['status'] < 300 ? 'ok' : 'err', $r['status'] < 300
            ? ('Reset completed: ' . ($_POST['reset_action'] ?? ''))
            : (string)($r['body']['message'] ?? $r['body']['error'] ?? 'Reset failed.'));
        redirect('/dashboard?tab=db');
    }

    if ($act === 'db_refactor') {
        $r = api_request('/v1/api-admin/db/refactor', 'POST', [
            'scope' => (string)($_POST['scope'] ?? ''),
        ], $token);
        flash($r['status'] < 300 ? 'ok' : 'err', $r['status'] < 300
            ? ('Refactored IDs for ' . ($_POST['scope'] ?? ''))
            : (string)($r['body']['message'] ?? $r['body']['error'] ?? 'Refactor failed.'));
        redirect('/dashboard?tab=db');
    }

    if ($act === 'spi_action') {
        $payload = [
            'serverId' => trim((string)($_POST['server_id'] ?? '')),
            'action' => (string)($_POST['spi_op'] ?? ''),
        ];
        if ($payload['action'] === 'set_endpoint') {
            $payload['transferHost'] = trim((string)($_POST['transfer_host'] ?? ''));
            $payload['transferPort'] = (int)($_POST['transfer_port'] ?? 0);
        }
        $r = api_request('/v1/api-admin/spi/action', 'POST', $payload, $token);
        flash($r['status'] < 300 ? 'ok' : 'err', $r['status'] < 300
            ? ('SPI action "' . $payload['action'] . '" applied to ' . $payload['serverId'] . '.')
            : (string)($r['body']['message'] ?? $r['body']['error'] ?? 'SPI action failed.'));
        redirect('/dashboard?tab=spi');
    }

    if ($act === 'ppi_inspect') {
        $r = api_request('/v1/api-admin/ppi/inspect', 'POST', [
            'playerId' => trim((string)($_POST['player_id'] ?? '')),
            'username' => trim((string)($_POST['username'] ?? '')),
        ], $token);
        if ($r['status'] >= 200 && $r['status'] < 300) {
            $_SESSION['inspected_ppi'] = $r['body']['ppi'] ?? null;
            flash('ok', 'Profile loaded.');
        } else {
            unset($_SESSION['inspected_ppi']);
            flash('err', (string)($r['body']['message'] ?? $r['body']['error'] ?? 'Could not inspect PPI.'));
        }
        redirect('/dashboard?tab=ppi');
    }

    if ($act === 'ppi_action') {
        $pid = trim((string)($_POST['player_id'] ?? ''));
        $op = (string)($_POST['ppi_op'] ?? '');
        $r = api_request('/v1/api-admin/ppi/action', 'POST', ['playerId' => $pid, 'action' => $op], $token);
        if ($r['status'] >= 200 && $r['status'] < 300) {
            if ($op === 'refactor_id' && !empty($r['body']['newPlayerId'])) {
                flash('ok', 'PPI ID refactored to ' . $r['body']['newPlayerId']);
                unset($_SESSION['inspected_ppi']);
            } elseif ($op === 'delete_immediate') {
                flash('ok', 'Immediate deletion completed.');
                unset($_SESSION['inspected_ppi']);
            } else {
                flash('ok', 'PPI action completed: ' . $op);
                if (isset($_SESSION['inspected_ppi']['frozen']) && $op === 'toggle_freeze') {
                    $_SESSION['inspected_ppi']['frozen'] = (bool)($r['body']['frozen'] ?? false);
                }
            }
        } else {
            flash('err', (string)($r['body']['message'] ?? $r['body']['error'] ?? 'PPI action failed.'));
        }
        redirect('/dashboard?tab=ppi');
    }

    if ($act === 'pcd_inspect') {
        $r = api_request('/v1/api-admin/pcd/inspect', 'POST', [
            'pcdId' => trim((string)($_POST['pcd_id'] ?? '')),
            'hostFbUsername' => trim((string)($_POST['host_fb_username'] ?? '')),
        ], $token);
        if ($r['status'] >= 200 && $r['status'] < 300) {
            $_SESSION['inspected_pcd'] = $r['body'];
            $_SESSION['inspected_pcd_creds'] = [
                'pcdId' => trim((string)($_POST['pcd_id'] ?? '')),
                'hostFbUsername' => trim((string)($_POST['host_fb_username'] ?? '')),
            ];
            flash('ok', 'PCD loaded.');
        } else {
            unset($_SESSION['inspected_pcd'], $_SESSION['inspected_pcd_creds']);
            flash('err', (string)($r['body']['message'] ?? $r['body']['error'] ?? 'Could not inspect PCD.'));
        }
        redirect('/dashboard?tab=pcd');
    }

    if ($act === 'pcd_action') {
        $payload = [
            'pcdId' => trim((string)($_POST['pcd_id'] ?? '')),
            'action' => (string)($_POST['pcd_op'] ?? ''),
        ];
        if (!empty($_POST['entry_id'])) $payload['entryId'] = trim((string)$_POST['entry_id']);
        if (!empty($_POST['target_player_id'])) $payload['targetPlayerId'] = trim((string)$_POST['target_player_id']);
        $r = api_request('/v1/api-admin/pcd/action', 'POST', $payload, $token);
        if ($r['status'] >= 200 && $r['status'] < 300) {
            $msg = (string)($r['body']['message'] ?? ('PCD action completed: ' . $payload['action']));
            flash('ok', $msg);
            if (!empty($_SESSION['inspected_pcd_creds'])) {
                $re = api_request('/v1/api-admin/pcd/inspect', 'POST', $_SESSION['inspected_pcd_creds'], $token);
                if ($re['status'] >= 200 && $re['status'] < 300) $_SESSION['inspected_pcd'] = $re['body'];
            }
        } else {
            flash('err', (string)($r['body']['message'] ?? $r['body']['error'] ?? 'PCD action failed.'));
        }
        redirect('/dashboard?tab=pcd');
    }

    if ($act === 'account_update') {
        $payload = [
            'currentPassword' => (string)($_POST['current_password'] ?? ''),
            'newUsername' => trim((string)($_POST['new_username'] ?? '')),
            'newPassword' => (string)($_POST['new_password'] ?? ''),
            'rotateApiKey' => ($_POST['rotate_api_key'] ?? '0') === '1',
        ];
        $r = api_request('/v1/api-admin/account/update', 'POST', $payload, $token);
        if ($r['status'] >= 200 && $r['status'] < 300) {
            session_regenerate_id(true);
            $_SESSION['api_session_token'] = $r['body']['apiSessionToken'] ?? $token;
            $_SESSION['api_admin_user'] = $r['body']['username'] ?? $payload['newUsername'];
            if (!empty($r['body']['apiKey'])) {
                $_SESSION['once_secret'] = [
                    'username' => $r['body']['username'] ?? '',
                    'apiKey' => $r['body']['apiKey'],
                    'note' => 'Your API Key was rotated. Save it now — shown only once.',
                ];
            }
            flash('ok', 'API account credentials updated.');
        } else {
            flash('err', (string)($r['body']['message'] ?? $r['body']['error'] ?? 'Account update failed.'));
        }
        redirect('/dashboard?tab=account');
    }
}

// Fetch live dashboard summary
$sumRes = api_request('/v1/api-admin/summary', 'GET', null, $token);
if ($sumRes['status'] === 401) {
    unset($_SESSION['api_session_token']);
    flash('warn', 'Your session expired. Please sign in again.');
    redirect('/login');
}
$sum = $sumRes['body'];
$stats = $sum['stats'] ?? [];
$freezes = $sum['freezes'] ?? [];
$settings = $sum['settings'] ?? [];
$servers = $sum['servers'] ?? [];
$forceAuto = ($settings['forceAutoIfSync'] ?? true) !== false;
$sharedPcdOn = ($settings['sharedPcdEnabled'] ?? true) !== false;
$flash = consume_flash();
$onceSecret = $_SESSION['once_secret'] ?? null;
unset($_SESSION['once_secret']);
?>
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>FB Dashboard — <?= h(ucfirst($tab)) ?></title>
  <link rel="stylesheet" href="/assets/styles.css">
</head>
<body>
  <div class="dash-wrap">
    <header class="topbar">
      <nav class="nav-pill" aria-label="Primary">
        <a href="/dashboard" class="nav-brand">
          <img src="/assets/fb-logo.png" alt="FutureBridge">
          <span class="brand-word" style="font-size:19px">FB<span class="beta">Beta</span></span>
        </a>
        <a href="/dashboard?tab=db" class="nav-link <?= $tab === 'db' ? 'active' : '' ?>">Database</a>
        <a href="/dashboard?tab=spi" class="nav-link <?= $tab === 'spi' ? 'active' : '' ?>">SPI</a>
        <a href="/dashboard?tab=ppi" class="nav-link <?= $tab === 'ppi' ? 'active' : '' ?>">PPI</a>
        <a href="/dashboard?tab=pcd" class="nav-link <?= $tab === 'pcd' ? 'active' : '' ?>">PCD</a>
      </nav>
      <a href="/dashboard?tab=account" class="account-pill <?= $tab === 'account' ? 'active' : '' ?>">API Account</a>
    </header>

    <?php if ($flash): ?>
      <div class="flash <?= h($flash['type']) ?>"><?= h($flash['msg']) ?></div>
    <?php endif; ?>

    <?php if ($onceSecret): ?>
      <div class="secret-box">
        <strong><?= h($onceSecret['note']) ?></strong><br>
        Username: <code><?= h($onceSecret['username']) ?></code> &nbsp;|&nbsp;
        API Key: <code><?= h($onceSecret['apiKey']) ?></code>
      </div>
    <?php endif; ?>

    <section class="summary-box">
      <h1>Summary</h1>
      <div class="summary-groups">
        <div class="pill-group">
          <span class="pill-group-label">Servers</span>
          <?php if (!$servers): ?>
            <span class="stat-chip">None enrolled</span>
          <?php else: foreach ($servers as $srv):
            $st = (string)($srv['status'] ?? 'offline');
          ?>
            <span class="stat-chip">
              <?= h($srv['serverName'] ?? $srv['serverId']) ?> &bull;
              <span class="dot <?= h($st) ?>"></span>
              <?= h(ucfirst($st)) ?>
            </span>
          <?php endforeach; endif; ?>
        </div>
        <div class="pill-group">
          <span class="pill-group-label">DB</span>
          <span class="stat-chip">SPIs &bull; <?= (int)($stats['spi'] ?? 0) ?></span>
          <span class="stat-chip">PPIs &bull; <?= (int)($stats['ppi'] ?? 0) ?></span>
          <span class="stat-chip">PCDs &bull; <?= (int)($stats['pcd'] ?? 0) ?></span>
          <span class="stat-chip">PDS Stored &bull; <?= (int)($stats['pds'] ?? 0) ?></span>
          <span class="stat-chip">Entries &bull; <?= (int)($stats['entries'] ?? 0) ?></span>
          <span class="stat-chip">Portals &bull; <?= (int)($stats['portals'] ?? 0) ?></span>
        </div>
      </div>
    </section>

    <?php if ($tab === 'summary'): ?>
      <div class="hero-card db">
        <h2>Database</h2>
        <p>Make quick database actions, global freezes, and server sync policies through here</p>
        <a href="/dashboard?tab=db" class="btn btn-lg">Open DB Dashboard</a>
      </div>
      <div class="hero-card ppi">
        <h2>PPI</h2>
        <p>Make quick PPI actions (inspect, freeze, deletion, refactor ID) through here</p>
        <a href="/dashboard?tab=ppi" class="btn btn-lg">Open PPI Dashboard</a>
      </div>
      <div class="hero-card pcd">
        <h2>PCD</h2>
        <p>Make quick PCD actions (entries, PIN reset, freeze, blocklist, members) through here</p>
        <a href="/dashboard?tab=pcd" class="btn btn-lg">Open PCD Dashboard</a>
      </div>
      <div class="hero-card spi">
        <h2>SPI &amp; Servers</h2>
        <p>Manage Exaroton-style auto-wake states and transfer endpoints for connected servers</p>
        <a href="/dashboard?tab=spi" class="btn btn-lg">Open SPI Dashboard</a>
      </div>

    <?php elseif ($tab === 'db'): ?>
      <div class="grid-2">
        <div class="panel">
          <h3>Global Policies</h3>
          <div class="form-stack">
            <div class="inline-actions" style="justify-content:space-between">
              <span><strong>Force Auto IF-Sync</strong><br><span class="muted">When ON, manual /store &amp; /restore are ops-only.</span></span>
              <form method="post" action="/dashboard?tab=db">
                <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                <input type="hidden" name="action" value="toggle_force_sync">
                <input type="hidden" name="enabled" value="<?= $forceAuto ? '0' : '1' ?>">
                <button type="submit" class="btn <?= $forceAuto ? 'btn-ok' : '' ?>"><?= $forceAuto ? 'ON — Turn Off' : 'OFF — Turn On' ?></button>
              </form>
            </div>
            <div class="divider"></div>
            <div class="inline-actions" style="justify-content:space-between">
              <span><strong>Shared PCD Feature</strong><br><span class="muted">Turning OFF kicks all secondary members &amp; resets shared clouds.</span></span>
              <form method="post" action="/dashboard?tab=db">
                <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                <input type="hidden" name="action" value="toggle_shared_pcd">
                <input type="hidden" name="enabled" value="<?= $sharedPcdOn ? '0' : '1' ?>">
                <button type="submit" class="btn <?= $sharedPcdOn ? 'btn-ok' : 'btn-danger' ?>"><?= $sharedPcdOn ? 'ON — Turn Off' : 'OFF — Turn On' ?></button>
              </form>
            </div>
          </div>
        </div>

        <div class="panel">
          <h3>Global Freezes</h3>
          <div class="form-stack">
            <?php foreach (['PDS', 'PCD', 'PPI', 'SPI'] as $sc): $isFrz = !empty($freezes[$sc]); ?>
              <div class="inline-actions" style="justify-content:space-between">
                <span><strong><?= h($sc) ?></strong> &bull; <?= $isFrz ? '<span style="color:#ffcf66">FROZEN</span>' : 'Active' ?></span>
                <form method="post" action="/dashboard?tab=db">
                  <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                  <input type="hidden" name="action" value="toggle_freeze">
                  <input type="hidden" name="scope" value="<?= h($sc) ?>">
                  <input type="hidden" name="frozen" value="<?= $isFrz ? '0' : '1' ?>">
                  <button type="submit" class="btn <?= $isFrz ? 'btn-ok' : 'btn-danger' ?>"><?= $isFrz ? 'Unfreeze' : 'Freeze' ?></button>
                </form>
              </div>
            <?php endforeach; ?>
          </div>
        </div>
      </div>

      <div class="grid-2">
        <div class="panel">
          <h3>Refactor IDs (Security Rotation)</h3>
          <p class="muted">Regenerates opaque UUIDs for a category. All categories must be unfrozen.</p>
          <div class="inline-actions">
            <?php foreach (['PDS', 'PCD', 'PPI', 'SPI'] as $sc): ?>
              <form method="post" action="/dashboard?tab=db">
                <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                <input type="hidden" name="action" value="db_refactor">
                <input type="hidden" name="scope" value="<?= h($sc) ?>">
                <button type="submit" class="btn">Refactor <?= h($sc) ?> IDs</button>
              </form>
            <?php endforeach; ?>
          </div>
        </div>

        <div class="panel">
          <h3>Reset / Wipe Data (Requires API Password)</h3>
          <form method="post" action="/dashboard?tab=db" class="form-stack">
            <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
            <input type="hidden" name="action" value="db_reset">
            <select name="reset_action" required>
              <option value="pds">Wipe PDS Snapshots</option>
              <option value="pcd">Wipe PCDs &amp; Entries</option>
              <option value="ppi">Wipe PPIs (and linked data)</option>
              <option value="spi">Wipe SPI Servers</option>
              <option value="factory">Factory Reset DB (IRREVERSIBLE)</option>
            </select>
            <input type="password" class="input" name="confirm_password" required placeholder="Re-enter API Password to confirm">
            <button type="submit" class="btn btn-danger">Execute Reset</button>
          </form>
        </div>
      </div>

    <?php elseif ($tab === 'spi'): ?>
      <div class="panel">
        <h2>Connected Servers (Exaroton-Style Auto-Wake)</h2>
        <p class="muted">When a player uses a portal to an <code>offline</code> server, FutureBridge sets it to <code>starting</code>, optionally fires <code>FB_SERVER_WAKE_WEBHOOK_URL</code>, and waits until it comes online.</p>
        <table>
          <thead>
            <tr><th>Server</th><th>Status</th><th>Transfer Endpoint</th><th>Wake / Sleep</th><th>Update Endpoint</th></tr>
          </thead>
          <tbody>
            <?php foreach ($servers as $srv):
              $sid = (string)$srv['serverId'];
              $st = (string)($srv['status'] ?? 'offline');
            ?>
            <tr>
              <td><strong><?= h($srv['serverName'] ?? $sid) ?></strong><br><code><?= h($sid) ?></code></td>
              <td><span class="dot <?= h($st) ?>"></span> <?= h(ucfirst($st)) ?></td>
              <td><?= h(($srv['transferHost'] ?? 'unset') . ':' . ($srv['transferPort'] ?? '')) ?></td>
              <td>
                <div class="inline-actions">
                  <form method="post" action="/dashboard?tab=spi">
                    <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                    <input type="hidden" name="action" value="spi_action">
                    <input type="hidden" name="server_id" value="<?= h($sid) ?>">
                    <input type="hidden" name="spi_op" value="wake">
                    <button type="submit" class="btn btn-ok">Start / Wake</button>
                  </form>
                  <form method="post" action="/dashboard?tab=spi">
                    <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                    <input type="hidden" name="action" value="spi_action">
                    <input type="hidden" name="server_id" value="<?= h($sid) ?>">
                    <input type="hidden" name="spi_op" value="sleep">
                    <button type="submit" class="btn">Sleep</button>
                  </form>
                </div>
              </td>
              <td>
                <form method="post" action="/dashboard?tab=spi" class="inline-actions">
                  <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                  <input type="hidden" name="action" value="spi_action">
                  <input type="hidden" name="server_id" value="<?= h($sid) ?>">
                  <input type="hidden" name="spi_op" value="set_endpoint">
                  <input class="input" style="width:140px;padding:6px 8px" name="transfer_host" value="<?= h($srv['transferHost'] ?? '') ?>" placeholder="host">
                  <input class="input" style="width:76px;padding:6px 8px" type="number" name="transfer_port" value="<?= h($srv['transferPort'] ?? 19132) ?>">
                  <button type="submit" class="btn">Save</button>
                </form>
              </td>
            </tr>
            <?php endforeach; ?>
          </tbody>
        </table>
      </div>

    <?php elseif ($tab === 'ppi'): $ppi = $_SESSION['inspected_ppi'] ?? null; ?>
      <div class="grid-2">
        <div class="panel">
          <h3>Inspect PPI</h3>
          <p class="muted">Requires the player to enable <strong>Allow Operator Management</strong> in <code>/pendashboard</code> &rarr; My Profile.</p>
          <form method="post" action="/dashboard?tab=ppi" class="form-stack">
            <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
            <input type="hidden" name="action" value="ppi_inspect">
            <input class="input" name="player_id" placeholder="PPI Player ID (UUID)" required>
            <input class="input" name="username" placeholder="Player's Minecraft username" required>
            <button type="submit" class="btn">Inspect Profile</button>
          </form>
        </div>
        <?php if ($ppi): ?>
        <div class="panel">
          <h3>Loaded Profile</h3>
          <p>ID: <code><?= h($ppi['playerId'] ?? '') ?></code><br>
             FB Username: <strong><?= h($ppi['fbUsername'] ?? 'Not set') ?></strong><br>
             Status: <?= h($ppi['status'] ?? '') ?> | Frozen: <strong><?= !empty($ppi['frozen']) ? 'YES' : 'No' ?></strong></p>
          <div class="inline-actions">
            <?php foreach ([
              ['toggle_freeze', !empty($ppi['frozen']) ? 'Unfreeze PPI' : 'Freeze PPI', 'btn'],
              ['refactor_id', 'Refactor ID', 'btn'],
              ['delete_grace', 'Delete (24h Grace)', 'btn btn-danger'],
              ['delete_immediate', 'Immediate Delete', 'btn btn-danger'],
            ] as [$op, $lbl, $cls]): ?>
              <form method="post" action="/dashboard?tab=ppi">
                <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
                <input type="hidden" name="action" value="ppi_action">
                <input type="hidden" name="player_id" value="<?= h($ppi['playerId'] ?? '') ?>">
                <input type="hidden" name="ppi_op" value="<?= h($op) ?>">
                <button type="submit" class="<?= h($cls) ?>"><?= h($lbl) ?></button>
              </form>
            <?php endforeach; ?>
          </div>
        </div>
        <?php endif; ?>
      </div>

    <?php elseif ($tab === 'pcd'): $pcdPack = $_SESSION['inspected_pcd'] ?? null; ?>
      <div class="grid-2">
        <div class="panel">
          <h3>Inspect PCD</h3>
          <p class="muted">Requires the owner to enable <strong>Operator Management</strong> in <code>/pendashboard</code> &rarr; My Cloud.</p>
          <form method="post" action="/dashboard?tab=pcd" class="form-stack">
            <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
            <input type="hidden" name="action" value="pcd_inspect">
            <input class="input" name="pcd_id" placeholder="PCD ID (UUID)" required>
            <input class="input" name="host_fb_username" placeholder="Host FutureBridge username" required>
            <button type="submit" class="btn">Inspect Cloud</button>
          </form>
        </div>
        <?php if ($pcdPack):
          $p = $pcdPack['pcd'] ?? [];
          $entries = $pcdPack['entries'] ?? [];
          $blocked = $pcdPack['blocked'] ?? [];
          $members = $pcdPack['members'] ?? [];
        ?>
        <div class="panel">
          <h3>Loaded Cloud: <?= h($p['pcdName'] ?? 'Unnamed') ?></h3>
          <p>ID: <code><?= h($p['pcdId'] ?? '') ?></code><br>
             Owner: <strong><?= h($p['ownerFbUsername'] ?? '') ?></strong> | Frozen: <strong><?= !empty($p['frozen']) ? 'YES' : 'No' ?></strong> | Entries: <?= count($entries) ?></p>
          <div class="inline-actions">
            <form method="post" action="/dashboard?tab=pcd">
              <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
              <input type="hidden" name="action" value="pcd_action">
              <input type="hidden" name="pcd_id" value="<?= h($p['pcdId'] ?? '') ?>">
              <input type="hidden" name="pcd_op" value="toggle_freeze">
              <button type="submit" class="btn"><?= !empty($p['frozen']) ? 'Unfreeze PCD' : 'Freeze PCD' ?></button>
            </form>
            <form method="post" action="/dashboard?tab=pcd">
              <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
              <input type="hidden" name="action" value="pcd_action">
              <input type="hidden" name="pcd_id" value="<?= h($p['pcdId'] ?? '') ?>">
              <input type="hidden" name="pcd_op" value="reset_pin">
              <button type="submit" class="btn btn-danger">Reset PIN</button>
            </form>
          </div>
          <div class="divider"></div>
          <form method="post" action="/dashboard?tab=pcd" class="inline-actions">
            <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
            <input type="hidden" name="action" value="pcd_action">
            <input type="hidden" name="pcd_id" value="<?= h($p['pcdId'] ?? '') ?>">
            <input class="input" style="max-width:250px" name="entry_id" placeholder="Entry UUID" required>
            <button type="submit" name="pcd_op" value="toggle_entry_freeze" class="btn">Freeze/Unfreeze Entry</button>
            <button type="submit" name="pcd_op" value="remove_entry" class="btn btn-danger">Remove Entry</button>
          </form>
          <div class="divider"></div>
          <form method="post" action="/dashboard?tab=pcd" class="inline-actions">
            <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
            <input type="hidden" name="action" value="pcd_action">
            <input type="hidden" name="pcd_id" value="<?= h($p['pcdId'] ?? '') ?>">
            <input class="input" style="max-width:250px" name="target_player_id" placeholder="Target Player UUID" required>
            <button type="submit" name="pcd_op" value="block_player" class="btn">Block</button>
            <button type="submit" name="pcd_op" value="unblock_player" class="btn">Unblock</button>
            <button type="submit" name="pcd_op" value="add_member" class="btn">Add Member</button>
            <button type="submit" name="pcd_op" value="kick_member" class="btn btn-danger">Kick</button>
          </form>
          <?php if ($members || $blocked): ?>
            <p class="muted" style="margin-top:10px">
              Members: <?= count($members) ?> | Blocked: <?= count($blocked) ?>
            </p>
          <?php endif; ?>
        </div>
        <?php endif; ?>
      </div>

    <?php elseif ($tab === 'account'): ?>
      <div class="grid-2">
        <div class="panel">
          <h3>API Account Credentials</h3>
          <p class="muted">Current Operator: <strong><?= h($sum['username'] ?? '') ?></strong> <?= !empty($sum['apiKeyPrefix']) ? '(' . h($sum['apiKeyPrefix']) . ')' : '' ?></p>
          <form method="post" action="/dashboard?tab=account" class="form-stack" autocomplete="off">
            <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
            <input type="hidden" name="action" value="account_update">
            <label>Current API Password (required)</label>
            <input type="password" class="input" name="current_password" required>
            <label>New API Username</label>
            <input type="text" class="input" name="new_username" value="<?= h($sum['username'] ?? '') ?>" minlength="3" maxlength="64" pattern="[a-zA-Z0-9_.\-]+">
            <label>New API Password (leave blank to keep current)</label>
            <input type="password" class="input" name="new_password" minlength="8" maxlength="128" placeholder="Min 8 characters">
            <label style="display:flex;align-items:center;gap:8px;font-size:13px">
              <input type="checkbox" name="rotate_api_key" value="1"> Also rotate API Key (shown once)
            </label>
            <button type="submit" class="btn btn-ok">Save Credentials</button>
          </form>
        </div>
        <div class="panel">
          <h3>Session &amp; Legal</h3>
          <p class="muted">Sessions expire after 30 minutes of inactivity. All cookies are <code>HttpOnly</code> &amp; <code>SameSite=Lax</code>, and all actions require CSRF validation.</p>
          <form method="post" action="/logout">
            <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
            <button type="submit" class="btn btn-danger">Log Out</button>
          </form>
        </div>
      </div>
    <?php endif; ?>
  </div>
</body>
</html>
