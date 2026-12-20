<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';

$uriPath = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
$uriPath = rtrim($uriPath, '/') ?: '/';

if ($uriPath === '/') {
    redirect(admin_token() ? '/dashboard' : '/login');
}

if ($uriPath === '/logout') {
    if ($_SERVER['REQUEST_METHOD'] === 'POST' && verify_csrf()) {
        $_SESSION = [];
        session_regenerate_id(true);
        flash('ok', 'Logged out.');
    }
    redirect('/login');
}

// Public status exposes ONLY { configured: boolean } — never username or secrets.
$statusRes = api_request('/v1/api-admin/public-status');
$apiConfigured = (bool)($statusRes['body']['configured'] ?? true);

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
    <?php if ($flash): ?><div class="flash <?= h($flash['type']) ?>"><?= h($flash['msg']) ?></div><?php endif; ?>
    <p class="muted" style="text-align:center;color:#e6fff9;margin-top:0">First-time FutureBridge API administrator setup.</p>
    <form method="post" action="/register" autocomplete="off">
      <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
      <div class="auth-row">
        <label for="username">Username</label>
        <input id="username" class="input" type="text" name="username" value="admin" required minlength="3" maxlength="64" pattern="[a-zA-Z0-9_.\-]+" placeholder="admin">
      </div>
      <div class="auth-row">
        <label for="password">Password</label>
        <input id="password" class="input" type="password" name="password" required minlength="8" maxlength="128" placeholder="Min 8 characters">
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

if ($uriPath === '/login') {
    if (admin_token()) {
        $chk = api_request('/v1/api-admin/summary', 'GET', null, admin_token());
        if ($chk['status'] >= 200 && $chk['status'] < 300) redirect('/dashboard');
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
    <?php if ($flash): ?><div class="flash <?= h($flash['type']) ?>"><?= h($flash['msg']) ?></div><?php endif; ?>
    <?php if (!$apiConfigured && $statusRes['status'] === 200): ?>
      <div class="flash warn">API account is not configured yet. <a href="/register" style="text-decoration:underline">Complete setup here</a>.</div>
    <?php endif; ?>
    <form method="post" action="/login" autocomplete="on">
      <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>">
      <div class="auth-row">
        <label for="username">Username</label>
        <input id="username" class="input" type="text" name="username" required placeholder="Username or API Key">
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

if (!str_starts_with($uriPath, '/dashboard')) {
    http_response_code(404);
    echo 'Not Found';
    exit;
}

$token = admin_token();
if (!$token) redirect('/login');

$tab = (string)($_GET['tab'] ?? 'summary');
if (!in_array($tab, ['summary', 'db', 'spi', 'portals', 'messages', 'ppi', 'pcd', 'account'], true)) $tab = 'summary';
$q = trim((string)($_GET['q'] ?? ''));

if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    if (!verify_csrf()) {
        flash('err', 'CSRF verification failed. Please retry.');
        redirect('/dashboard?tab=' . urlencode($tab));
    }
    $act = (string)($_POST['action'] ?? '');

    if ($act === 'toggle_force_sync') {
        $en = ($_POST['enabled'] ?? '0') === '1';
        $r = api_request('/v1/api-admin/settings/force-auto-if-sync', 'POST', ['enabled' => $en], $token);
        flash($r['status'] < 300 ? 'ok' : 'err', $r['status'] < 300 ? ('Force Auto IF-Sync ' . ($en ? 'ENABLED.' : 'DISABLED.')) : (string)($r['body']['message'] ?? $r['body']['error'] ?? 'Failed.'));
        redirect('/dashboard?tab=db');
    }

    if ($act === 'toggle_shared_pcd') {
        $en = ($_POST['enabled'] ?? '0') === '1';
        $r = api_request('/v1/api-admin/settings/shared-pcd', 'POST', ['enabled' => $en], $token);
        flash($r['status'] < 300 ? 'ok' : 'err', $r['status'] < 300
            ? ($en ? 'Shared Cloud feature ENABLED.' : ('Shared Cloud DISABLED. Reset ' . (int)($r['body']['resetPcdCount'] ?? 0) . ' cloud(s), kicked ' . (int)($r['body']['kickedCount'] ?? 0) . ' member(s).'))
            : (string)($r['body']['message'] ?? $r['body']['error'] ?? 'Failed.'));
        redirect('/dashboard?tab=db');
    }

    if ($act === 'toggle_cross_msg') {
        $en = ($_POST['enabled'] ?? '0') === '1';
        $r = api_request('/v1/api-admin/settings/cross-messaging', 'POST', ['enabled' => $en], $token);
        flash($r['status'] < 300 ? 'ok' : 'err', $r['status'] < 300 ? ('Cross-Messaging ' . ($en ? 'ENABLED.' : 'DISABLED.')) : (string)($r['body']['error'] ?? 'Failed.'));
        redirect('/dashboard?tab=db');
    }

    if ($act === 'set_difficulty') {
        $diff = strtolower(trim((string)($_POST['difficulty'] ?? 'normal')));
        $r = api_request('/v1/api-admin/settings/difficulty', 'POST', ['difficulty' => $diff], $token);
        flash($r['status'] < 300 ? 'ok' : 'err', $r['status'] < 300 ? ('Game difficulty synced to ' . strtoupper($diff) . '.') : (string)($r['body']['error'] ?? 'Failed.'));
        redirect('/dashboard?tab=db');
    }

    if ($act === 'toggle_home_join_only') {
        $en = ($_POST['enabled'] ?? '0') === '1';
        $r = api_request('/v1/api-admin/settings/home-join-only', 'POST', ['enabled' => $en], $token);
        flash($r['status'] < 300 ? 'ok' : 'err', $r['status'] < 300 ? ('Home-Only Direct Join Lock ' . ($en ? 'ENABLED.' : 'DISABLED.')) : (string)($r['body']['error'] ?? 'Failed.'));
        redirect('/dashboard?tab=spi');
    }

    if ($act === 'portal_action') {
        $payload = ['action' => (string)($_POST['portal_op'] ?? '')];
        if (isset($_POST['enabled'])) $payload['enabled'] = ($_POST['enabled'] === '1');
        if (!empty($_POST['pair_key'])) $payload['pairKey'] = (string)$_POST['pair_key'];
        if (!empty($_POST['portal_id'])) $payload['portalId'] = (string)$_POST['portal_id'];
        $r = api_request('/v1/api-admin/portals/action', 'POST', $payload, $token);
        flash($r['status'] < 300 ? 'ok' : 'err', $r['status'] < 300 ? ('Portal action completed: ' . $payload['action']) : (string)($r['body']['message'] ?? $r['body']['error'] ?? 'Portal action failed.'));
        redirect('/dashboard?tab=portals');
    }

    if ($act === 'send_board_message') {
        $payload = [
            'scope' => (string)($_POST['scope'] ?? 'global'),
            'title' => trim((string)($_POST['title'] ?? '')),
            'message' => trim((string)($_POST['message'] ?? '')),
            'targetServerId' => trim((string)($_POST['target_server_id'] ?? '')),
            'targetPlayer' => trim((string)($_POST['target_player'] ?? '')),
        ];
        $r = api_request('/v1/api-admin/messages/send', 'POST', $payload, $token);
        flash($r['status'] < 300 ? 'ok' : 'err', $r['status'] < 300 ? ('Message queued (' . $payload['scope'] . ').') : (string)($r['body']['message'] ?? $r['body']['error'] ?? 'Could not send message.'));
        redirect('/dashboard?tab=messages');
    }

    if ($act === 'toggle_home_respawn') {
        $en = ($_POST['enabled'] ?? '0') === '1';
        $r = api_request('/v1/api-admin/settings/home-respawn', 'POST', ['enabled' => $en], $token);
        flash($r['status'] < 300 ? 'ok' : 'err', $r['status'] < 300 ? ('Death-to-Home Respawn ' . ($en ? 'ENABLED.' : 'DISABLED.')) : (string)($r['body']['error'] ?? 'Failed.'));
        redirect('/dashboard?tab=db');
    }

    if ($act === 'pcd_request_mgmt') {
        $r = api_request('/v1/api-admin/pcd/request-management', 'POST', [
            'ownerFbUsername' => trim((string)($_POST['owner_fb_username'] ?? '')),
            'pcdName' => trim((string)($_POST['pcd_name'] ?? '')),
        ], $token);
        flash($r['status'] < 300 ? 'ok' : 'err', (string)($r['body']['message'] ?? $r['body']['error'] ?? 'Request failed.'));
        redirect('/dashboard?tab=pcd');
    }

    if ($act === 'toggle_panic') {
        $en = ($_POST['enabled'] ?? '0') === '1';
        $r = api_request('/v1/api-admin/settings/panic', 'POST', ['enabled' => $en], $token);
        flash($r['status'] < 300 ? 'warn' : 'err', $r['status'] < 300 ? ('Panic Mode ' . ($en ? 'ACTIVATED.' : 'cleared.')) : (string)($r['body']['error'] ?? 'Failed.'));
        redirect('/dashboard?tab=db');
    }

    if ($act === 'toggle_lockdown') {
        $en = ($_POST['enabled'] ?? '0') === '1';
        $body = ['enabled' => $en];
        if (!$en) $body['confirmPassword'] = (string)($_POST['confirm_password'] ?? '');
        $r = api_request('/v1/api-admin/settings/lockdown', 'POST', $body, $token);
        flash($r['status'] < 300 ? ($en ? 'err' : 'ok') : 'err', $r['status'] < 300
            ? ($en ? 'LOCKDOWN MODE ACTIVATED — all scopes frozen.' : 'Lockdown Mode lifted.')
            : (string)($r['body']['message'] ?? $r['body']['error'] ?? 'Failed.'));
        redirect('/dashboard?tab=db');
    }

    if ($act === 'toggle_allowlist_mode') {
        $en = ($_POST['enabled'] ?? '0') === '1';
        $r = api_request('/v1/api-admin/settings/allowlist', 'POST', ['enabled' => $en], $token);
        flash($r['status'] < 300 ? 'ok' : 'err', $r['status'] < 300 ? ('Server Allowlist mode ' . ($en ? 'ENABLED.' : 'DISABLED.')) : (string)($r['body']['error'] ?? 'Failed.'));
        redirect('/dashboard?tab=spi');
    }

    if ($act === 'spi_list') {
        $r = api_request('/v1/api-admin/spi/lists', 'POST', [
            'action' => (string)($_POST['list_op'] ?? ''),
            'serverId' => trim((string)($_POST['server_id'] ?? '')),
        ], $token);
        $extra = !empty($r['body']['revoked']) ? ' (Existing server access automatically revoked!)' : '';
        flash($r['status'] < 300 ? 'ok' : 'err', $r['status'] < 300 ? ('Updated SPI list' . $extra) : (string)($r['body']['error'] ?? 'List update failed.'));
        redirect('/dashboard?tab=spi');
    }

    if ($act === 'spi_create') {
        $r = api_request('/v1/api-admin/spi/create', 'POST', [
            'serverId' => trim((string)($_POST['server_id'] ?? '')),
            'displayName' => trim((string)($_POST['display_name'] ?? '')),
            'serverProvider' => trim((string)($_POST['server_provider'] ?? '')),
            'mcVersion' => trim((string)($_POST['mc_version'] ?? '')),
            'transferHost' => trim((string)($_POST['transfer_host'] ?? '')),
            'transferPort' => (int)($_POST['transfer_port'] ?? 0),
        ], $token);
        if ($r['status'] >= 200 && $r['status'] < 300) {
            $_SESSION['once_secret'] = [
                'note' => 'Manual SPI pre-created! Enter this one-time Approval Code when the operator approves it in-game:',
                'username' => (string)($r['body']['serverId'] ?? ''),
                'apiKey' => (string)($r['body']['approvalCode'] ?? ''),
            ];
            flash('ok', 'SPI created in pending_approval state.');
        } else {
            flash('err', (string)($r['body']['message'] ?? $r['body']['error'] ?? 'Could not create SPI.'));
        }
        redirect('/dashboard?tab=spi');
    }

    if ($act === 'toggle_freeze') {
        $scope = (string)($_POST['scope'] ?? '');
        $frozen = ($_POST['frozen'] ?? '0') === '1';
        $r = api_request('/v1/api-admin/db/freeze', 'POST', ['scope' => $scope, 'frozen' => $frozen], $token);
        flash($r['status'] < 300 ? 'ok' : 'err', $r['status'] < 300 ? ("{$scope} " . ($frozen ? 'FROZEN.' : 'unfrozen.')) : (string)($r['body']['message'] ?? $r['body']['error'] ?? 'Failed.'));
        redirect('/dashboard?tab=db');
    }

    if ($act === 'db_reset') {
        $r = api_request('/v1/api-admin/db/reset', 'POST', [
            'action' => (string)($_POST['reset_action'] ?? ''),
            'confirmPassword' => (string)($_POST['confirm_password'] ?? ''),
        ], $token);
        flash($r['status'] < 300 ? 'ok' : 'err', $r['status'] < 300 ? ('Reset completed: ' . ($_POST['reset_action'] ?? '')) : (string)($r['body']['message'] ?? $r['body']['error'] ?? 'Reset failed.'));
        redirect('/dashboard?tab=db');
    }

    if ($act === 'db_refactor') {
        $r = api_request('/v1/api-admin/db/refactor', 'POST', ['scope' => (string)($_POST['scope'] ?? '')], $token);
        flash($r['status'] < 300 ? 'ok' : 'err', $r['status'] < 300 ? ('Refactored IDs for ' . ($_POST['scope'] ?? '')) : (string)($r['body']['message'] ?? $r['body']['error'] ?? 'Refactor failed.'));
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
        } elseif ($payload['action'] === 'set_meta') {
            $payload['serverProvider'] = trim((string)($_POST['server_provider'] ?? ''));
            $payload['mcVersion'] = trim((string)($_POST['mc_version'] ?? ''));
        }
        $r = api_request('/v1/api-admin/spi/action', 'POST', $payload, $token);
        flash($r['status'] < 300 ? 'ok' : 'err', $r['status'] < 300
            ? ($payload['action'] === 'revoke'
                ? ('Access revoked for ' . $payload['serverId'] . '. Server must re-run /futurebridge:setup and players must rejoin.')
                : ('SPI action "' . $payload['action'] . '" applied to ' . $payload['serverId'] . '.'))
            : (string)($r['body']['message'] ?? $r['body']['error'] ?? 'SPI action failed.'));
        redirect('/dashboard?tab=spi');
    }

    if ($act === 'ppi_action') {
        $pid = trim((string)($_POST['player_id'] ?? ''));
        $op = (string)($_POST['ppi_op'] ?? '');
        $r = api_request('/v1/api-admin/ppi/action', 'POST', ['playerId' => $pid, 'action' => $op], $token);
        flash($r['status'] < 300 ? 'ok' : 'err', $r['status'] < 300
            ? ($op === 'refactor_id' && !empty($r['body']['newPlayerId']) ? ('PPI ID refactored to ' . $r['body']['newPlayerId']) : ('PPI action completed: ' . $op))
            : (string)($r['body']['message'] ?? $r['body']['error'] ?? 'PPI action failed.'));
        redirect('/dashboard?tab=ppi');
    }

    if ($act === 'pcd_inspect_direct') {
        $r = api_request('/v1/api-admin/pcd/inspect', 'POST', [
            'pcdId' => trim((string)($_POST['pcd_id'] ?? '')),
            'hostFbUsername' => trim((string)($_POST['host_fb_username'] ?? '')),
        ], $token);
        if ($r['status'] >= 200 && $r['status'] < 300) {
            $_SESSION['inspected_pcd'] = $r['body'];
            $_SESSION['inspected_pcd_creds'] = ['pcdId' => trim((string)($_POST['pcd_id'] ?? '')), 'hostFbUsername' => trim((string)($_POST['host_fb_username'] ?? ''))];
            flash('ok', 'PCD loaded.');
        } else {
            unset($_SESSION['inspected_pcd'], $_SESSION['inspected_pcd_creds']);
            flash('err', (string)($r['body']['message'] ?? $r['body']['error'] ?? 'Could not inspect PCD.'));
        }
        redirect('/dashboard?tab=pcd');
    }

    if ($act === 'pcd_action') {
        $payload = ['pcdId' => trim((string)($_POST['pcd_id'] ?? '')), 'action' => (string)($_POST['pcd_op'] ?? '')];
        if (!empty($_POST['entry_id'])) $payload['entryId'] = trim((string)$_POST['entry_id']);
        if (!empty($_POST['target_player_id'])) $payload['targetPlayerId'] = trim((string)$_POST['target_player_id']);
        $r = api_request('/v1/api-admin/pcd/action', 'POST', $payload, $token);
        flash($r['status'] < 300 ? 'ok' : 'err', $r['status'] < 300
            ? (string)($r['body']['message'] ?? ('PCD action completed: ' . $payload['action']))
            : (string)($r['body']['message'] ?? $r['body']['error'] ?? 'PCD action failed.'));
        if ($r['status'] < 300 && $payload['action'] === 'delete_now') {
            unset($_SESSION['inspected_pcd'], $_SESSION['inspected_pcd_creds']);
        } elseif ($r['status'] < 300 && !empty($_SESSION['inspected_pcd_creds']) && $_SESSION['inspected_pcd_creds']['pcdId'] === $payload['pcdId']) {
            $re = api_request('/v1/api-admin/pcd/inspect', 'POST', $_SESSION['inspected_pcd_creds'], $token);
            if ($re['status'] >= 200 && $re['status'] < 300) $_SESSION['inspected_pcd'] = $re['body'];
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
                $_SESSION['once_secret'] = ['username' => $r['body']['username'] ?? '', 'apiKey' => $r['body']['apiKey'], 'note' => 'Your API Key was rotated. Save it now — shown only once.'];
            }
            flash('ok', 'API account credentials updated.');
        } else {
            flash('err', (string)($r['body']['message'] ?? $r['body']['error'] ?? 'Account update failed.'));
        }
        redirect('/dashboard?tab=account');
    }
}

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
$lists = $sum['lists'] ?? ['allowlist' => [], 'blocklist' => []];
$servers = $sum['servers'] ?? [];
$forceAuto = ($settings['forceAutoIfSync'] ?? true) !== false;
$sharedPcdOn = ($settings['sharedPcdEnabled'] ?? true) !== false;
$crossMsgOn = ($settings['crossMessagingEnabled'] ?? true) !== false;
$homeRespawnOn = ($settings['homeRespawnEnabled'] ?? true) !== false;
$homeJoinOnlyOn = ($settings['homeJoinOnly'] ?? true) !== false;
$syncDifficulty = (string)($settings['difficulty'] ?? 'normal');
$allowlistOn = !empty($settings['allowlistEnabled']);
$panicOn = !empty($settings['panicMode']);
$lockdownOn = !empty($settings['lockdownMode']);
$iconMap = [];
$iconMapPath = __DIR__ . '/assets/mc-icons/icon-map.json';
if (is_file($iconMapPath)) {
    $decodedMap = json_decode((string)file_get_contents($iconMapPath), true);
    if (is_array($decodedMap)) $iconMap = $decodedMap;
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
$flash = consume_flash();
$onceSecret = $_SESSION['once_secret'] ?? null;
unset($_SESSION['once_secret']);

$ppiList = [];
if ($tab === 'ppi') {
    $pr = api_request('/v1/api-admin/ppi/list' . ($q !== '' ? '?q=' . urlencode($q) : ''), 'GET', null, $token);
    $ppiList = $pr['body']['ppis'] ?? [];
}
$pcdList = [];
if ($tab === 'pcd') {
    $cr = api_request('/v1/api-admin/pcd/list' . ($q !== '' ? '?q=' . urlencode($q) : ''), 'GET', null, $token);
    $pcdList = $cr['body']['pcds'] ?? [];
}
$portalData = ['portalsEnabled' => true, 'pairs' => [], 'portals' => []];
if ($tab === 'portals') {
    $po = api_request('/v1/api-admin/portals/list', 'GET', null, $token);
    if ($po['status'] < 300 && is_array($po['body'])) $portalData = $po['body'];
}
$msgHistory = [];
if ($tab === 'messages') {
    $mh = api_request('/v1/api-admin/messages/history', 'GET', null, $token);
    $msgHistory = $mh['body']['messages'] ?? [];
}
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
        <a href="/dashboard?tab=portals" class="nav-link <?= $tab === 'portals' ? 'active' : '' ?>">Portals</a>
        <a href="/dashboard?tab=messages" class="nav-link <?= $tab === 'messages' ? 'active' : '' ?>">Messages</a>
        <a href="/dashboard?tab=ppi" class="nav-link <?= $tab === 'ppi' ? 'active' : '' ?>">PPI</a>
        <a href="/dashboard?tab=pcd" class="nav-link <?= $tab === 'pcd' ? 'active' : '' ?>">PCD</a>
      </nav>
      <a href="/dashboard?tab=account" class="account-pill <?= $tab === 'account' ? 'active' : '' ?>">API Account</a>
    </header>

    <?php if ($lockdownOn): ?><div class="flash err">LOCKDOWN MODE IS ACTIVE — all scopes frozen, onboarding cleared, player sync halted.</div><?php endif; ?>
    <?php if ($panicOn): ?><div class="flash warn">PANIC MODE IS ACTIVE — non-operator connections are paused to protect Cloud integrity.</div><?php endif; ?>
    <?php if ($flash): ?><div class="flash <?= h($flash['type']) ?>"><?= h($flash['msg']) ?></div><?php endif; ?>
    <?php if ($onceSecret): ?>
      <div class="secret-box">
        <strong><?= h($onceSecret['note']) ?></strong><br>
        Target: <code><?= h($onceSecret['username']) ?></code> &nbsp;|&nbsp;
        Secret / Code: <code><?= h($onceSecret['apiKey']) ?></code>
      </div>
    <?php endif; ?>

    <section class="summary-box">
      <h1>Summary</h1>
      <div class="summary-groups">
        <div class="pill-group">
          <span class="pill-group-label">Servers</span>
          <?php if (!$servers): ?><span class="stat-chip">None enrolled</span>
          <?php else: foreach ($servers as $srv): $st = (string)($srv['status'] ?? 'offline'); ?>
            <span class="stat-chip"><?= h($srv['serverName'] ?? $srv['serverId']) ?> &bull; <span class="dot <?= h($st) ?>"></span> <?= h(ucfirst(str_replace('_', ' ', $st))) ?></span>
          <?php endforeach; endif; ?>
        </div>
        <div class="pill-group">
          <span class="pill-group-label">DB</span>
          <span class="stat-chip">SPIs &bull; <?= (int)($stats['spi'] ?? 0) ?></span>
          <span class="stat-chip">PPIs &bull; <?= (int)($stats['ppi'] ?? 0) ?></span>
          <span class="stat-chip">PCDs &bull; <?= (int)($stats['pcd'] ?? 0) ?></span>
          <span class="stat-chip">PDS Stored &bull; <?= (int)($stats['pds'] ?? 0) ?></span>
          <span class="stat-chip" title="Total stored Player Cloud Data chest entries">PCDC Entries &bull; <?= (int)($stats['entries'] ?? 0) ?></span>
          <span class="stat-chip">Portals &bull; <?= (int)($stats['portals'] ?? 0) ?></span>
        </div>
      </div>
    </section>

    <?php if ($tab === 'summary'): ?>
      <div class="hero-card db"><h2>Database</h2><p>Global policies, Panic &amp; Lockdown modes, freezes, ID rotation, and resets</p><a href="/dashboard?tab=db" class="btn btn-lg">Open DB Dashboard</a></div>
      <div class="hero-card ppi"><h2>PPI</h2><p>Browse and search all opted-in player profiles with quick management actions</p><a href="/dashboard?tab=ppi" class="btn btn-lg">Open PPI Dashboard</a></div>
      <div class="hero-card pcd"><h2>PCD</h2><p>Browse and search opted-in clouds, reset PINs, manage entries, blocks, and members</p><a href="/dashboard?tab=pcd" class="btn btn-lg">Open PCD Dashboard</a></div>
      <div class="hero-card spi"><h2>SPI &amp; Servers</h2><p>Server providers, MC versions, allow/block lists, manual approval, revoke, and auto-wake</p><a href="/dashboard?tab=spi" class="btn btn-lg">Open SPI Dashboard</a></div>

    <?php elseif ($tab === 'db'): ?>
      <div class="grid-2">
        <div class="panel">
          <h3>Global Policies &amp; Emergency Modes</h3>
          <div class="form-stack">
            <div class="inline-actions" style="justify-content:space-between">
              <span><strong>Force Auto IF-Sync</strong><br><span class="muted">Manual /store &amp; /restore ops-only when ON.</span></span>
              <form method="post" action="/dashboard?tab=db"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="toggle_force_sync"><input type="hidden" name="enabled" value="<?= $forceAuto ? '0' : '1' ?>"><button type="submit" title="Toggle whether non-operators can run manual /store and /restore" class="btn <?= $forceAuto ? 'btn-ok' : '' ?>"><?= $forceAuto ? 'ON — Turn Off' : 'OFF — Turn On' ?></button></form>
            </div>
            <div class="divider"></div>
            <div class="inline-actions" style="justify-content:space-between">
              <span><strong>Shared PCD Feature</strong><br><span class="muted">OFF kicks secondary members &amp; resets shared clouds.</span></span>
              <form method="post" action="/dashboard?tab=db"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="toggle_shared_pcd"><input type="hidden" name="enabled" value="<?= $sharedPcdOn ? '0' : '1' ?>"><button type="submit" title="Enable/disable Shared Pool Clouds globally (OFF kicks all secondary members)" class="btn <?= $sharedPcdOn ? 'btn-ok' : 'btn-danger' ?>"><?= $sharedPcdOn ? 'ON — Turn Off' : 'OFF — Turn On' ?></button></form>
            </div>
            <div class="divider"></div>
            <div class="inline-actions" style="justify-content:space-between">
              <span><strong>Cross-Messaging</strong><br><span class="muted">Server-wide toggle for portal-linked chat &amp; death relay (default ON).</span></span>
              <form method="post" action="/dashboard?tab=db"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="toggle_cross_msg"><input type="hidden" name="enabled" value="<?= $crossMsgOn ? '0' : '1' ?>"><button type="submit" title="Enable or disable cross-server chat across all linked servers" class="btn <?= $crossMsgOn ? 'btn-ok' : 'btn-danger' ?>"><?= $crossMsgOn ? 'ON — Turn Off' : 'OFF — Turn On' ?></button></form>
            </div>
            <div class="divider"></div>
            <div class="inline-actions" style="justify-content:space-between">
              <span><strong>Death-to-Home Respawn</strong><br><span class="muted">Send players who die on other servers to the single Home Server.</span></span>
              <form method="post" action="/dashboard?tab=db"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="toggle_home_respawn"><input type="hidden" name="enabled" value="<?= $homeRespawnOn ? '0' : '1' ?>"><button type="submit" title="Enable or disable respawning dead players at the Home Server" class="btn <?= $homeRespawnOn ? 'btn-ok' : 'btn-danger' ?>"><?= $homeRespawnOn ? 'ON — Turn Off' : 'OFF — Turn On' ?></button></form>
            </div>
            <div class="divider"></div>
            <div class="inline-actions" style="justify-content:space-between">
              <span><strong>Game Difficulty (Synced)</strong><br><span class="muted">Enforced across all connected Bedrock servers.</span></span>
              <form method="post" action="/dashboard?tab=db" class="inline-actions">
                <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="set_difficulty">
                <select name="difficulty" style="width:130px;padding:5px 7px">
                  <?php foreach (['peaceful', 'easy', 'normal', 'hard'] as $df): ?>
                    <option value="<?= h($df) ?>" <?= $syncDifficulty === $df ? 'selected' : '' ?>><?= h(ucfirst($df)) ?></option>
                  <?php endforeach; ?>
                </select>
                <button type="submit" class="btn" title="Sync game difficulty to all registered servers">Apply</button>
              </form>
            </div>
            <div class="divider"></div>
            <div class="inline-actions" style="justify-content:space-between">
              <span><strong>Panic Mode</strong><br><span class="muted">API instability safety pause (ops stay connected).</span></span>
              <form method="post" action="/dashboard?tab=db"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="toggle_panic"><input type="hidden" name="enabled" value="<?= $panicOn ? '0' : '1' ?>"><button type="submit" title="Pause non-operator connections during API instability" class="btn <?= $panicOn ? 'btn-ok' : 'btn-danger' ?>"><?= $panicOn ? 'Clear Panic' : 'Activate Panic' ?></button></form>
            </div>
            <div class="divider"></div>
            <div>
              <strong>Lockdown Mode</strong> <span class="muted">(Breach response: freezes ALL scopes &amp; halts sync.)</span>
              <?php if ($lockdownOn): ?>
                <form method="post" action="/dashboard?tab=db" class="inline-actions" style="margin-top:8px"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="toggle_lockdown"><input type="hidden" name="enabled" value="0"><input type="password" class="input" style="max-width:220px" name="confirm_password" required placeholder="API Password to lift"><button type="submit" class="btn btn-ok">Lift Lockdown</button></form>
              <?php else: ?>
                <form method="post" action="/dashboard?tab=db" style="margin-top:8px"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="toggle_lockdown"><input type="hidden" name="enabled" value="1"><button type="submit" class="btn btn-danger">Activate Lockdown Mode</button></form>
              <?php endif; ?>
            </div>
          </div>
        </div>
        <div class="panel">
          <h3>Global Freezes</h3>
          <div class="form-stack">
            <?php foreach (['PDS', 'PCD', 'PPI', 'SPI'] as $sc): $isFrz = !empty($freezes[$sc]); ?>
              <div class="inline-actions" style="justify-content:space-between">
                <span><strong><?= h($sc) ?></strong> &bull; <?= $isFrz ? '<span style="color:#ffcf66">FROZEN</span>' : 'Active' ?></span>
                <form method="post" action="/dashboard?tab=db"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="toggle_freeze"><input type="hidden" name="scope" value="<?= h($sc) ?>"><input type="hidden" name="frozen" value="<?= $isFrz ? '0' : '1' ?>"><button type="submit" title="Freeze or unfreeze all <?= h($sc) ?> writes and resets" class="btn <?= $isFrz ? 'btn-ok' : 'btn-danger' ?>"><?= $isFrz ? 'Unfreeze' : 'Freeze' ?></button></form>
              </div>
            <?php endforeach; ?>
          </div>
          <div class="divider"></div>
          <h3>Refactor IDs</h3>
          <div class="inline-actions">
            <?php foreach (['PDS', 'PCD', 'PPI', 'SPI'] as $sc): ?>
              <form method="post" action="/dashboard?tab=db"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="db_refactor"><input type="hidden" name="scope" value="<?= h($sc) ?>"><button type="submit" title="Regenerate opaque UUIDs for all <?= h($sc) ?> records (unfreeze first)" class="btn">Refactor <?= h($sc) ?></button></form>
            <?php endforeach; ?>
          </div>
        </div>
      </div>
      <div class="panel">
        <h3>Reset / Wipe Data (Requires API Password)</h3>
        <form method="post" action="/dashboard?tab=db" class="inline-actions">
          <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="db_reset">
          <select name="reset_action" style="max-width:280px" required><option value="pds">Wipe PDS Snapshots</option><option value="pcd">Wipe PCDs &amp; Entries</option><option value="ppi">Wipe PPIs</option><option value="spi">Wipe SPI Servers</option><option value="factory">Factory Reset DB (IRREVERSIBLE)</option></select>
          <input type="password" class="input" style="max-width:240px" name="confirm_password" required placeholder="Re-enter API Password">
          <button type="submit" class="btn btn-danger">Execute Reset</button>
        </form>
      </div>

    <?php elseif ($tab === 'spi'): ?>
      <div class="panel">
        <div class="inline-actions" style="justify-content:space-between">
          <div>
            <strong>Home-Only Direct Join Lock</strong><br>
            <span class="muted">When ON (default), non-operators trying to manually join a non-home server without a portal/CTP transfer are kicked back to the Home Server.</span>
          </div>
          <form method="post" action="/dashboard?tab=spi"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="toggle_home_join_only"><input type="hidden" name="enabled" value="<?= $homeJoinOnlyOn ? '0' : '1' ?>"><button type="submit" title="Require players to enter through the Home Server (prevents positional cheating)" class="btn <?= $homeJoinOnlyOn ? 'btn-ok' : 'btn-danger' ?>"><?= $homeJoinOnlyOn ? 'ON — Turn Off' : 'OFF — Turn On' ?></button></form>
        </div>
      </div>
      <div class="panel">
        <h2>Enrolled &amp; Pending Servers</h2>
        <table>
          <thead><tr><th>Server</th><th>Status</th><th>Provider / MC</th><th>Endpoint</th><th>Actions</th></tr></thead>
          <tbody>
            <?php foreach ($servers as $srv): $sid = (string)$srv['serverId']; $st = (string)($srv['status'] ?? 'offline'); ?>
            <tr>
              <td><strong><?= h($srv['serverName'] ?? $sid) ?></strong><?= !empty($srv['isHomeServer']) ? ' <span class="stat-chip" style="color:#b8ffe0;padding:2px 6px">HOME</span>' : '' ?><br><code><?= h($sid) ?></code></td>
              <td><span class="dot <?= h($st) ?>"></span> <?= h(ucfirst(str_replace('_', ' ', $st))) ?></td>
              <td>
                <form method="post" action="/dashboard?tab=spi" class="inline-actions">
                  <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="spi_action"><input type="hidden" name="server_id" value="<?= h($sid) ?>"><input type="hidden" name="spi_op" value="set_meta">
                  <input class="input" style="width:110px;padding:5px 7px" name="server_provider" value="<?= h($srv['serverProvider'] ?? '') ?>" placeholder="Provider">
                  <input class="input" style="width:85px;padding:5px 7px" name="mc_version" value="<?= h($srv['mcVersion'] ?? '') ?>" placeholder="MC ver">
                  <button type="submit" class="btn" style="padding:5px 9px">Save</button>
                </form>
              </td>
              <td>
                <form method="post" action="/dashboard?tab=spi" class="inline-actions">
                  <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="spi_action"><input type="hidden" name="server_id" value="<?= h($sid) ?>"><input type="hidden" name="spi_op" value="set_endpoint">
                  <input class="input" style="width:120px;padding:5px 7px" name="transfer_host" value="<?= h($srv['transferHost'] ?? '') ?>" placeholder="host">
                  <input class="input" style="width:68px;padding:5px 7px" type="number" name="transfer_port" value="<?= h($srv['transferPort'] ?? 19132) ?>">
                  <button type="submit" class="btn" style="padding:5px 9px">Save</button>
                </form>
              </td>
              <td>
                <div class="inline-actions">
                  <form method="post" action="/dashboard?tab=spi"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="spi_action"><input type="hidden" name="server_id" value="<?= h($sid) ?>"><input type="hidden" name="spi_op" value="wake"><button type="submit" title="Mark server starting and trigger wake webhook if configured" class="btn btn-ok" style="padding:5px 9px">Wake</button></form>
                  <form method="post" action="/dashboard?tab=spi"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="spi_action"><input type="hidden" name="server_id" value="<?= h($sid) ?>"><input type="hidden" name="spi_op" value="sleep"><button type="submit" title="Set server offline (simulated sleep or power hook)" class="btn" style="padding:5px 9px">Sleep</button></form>
                  <form method="post" action="/dashboard?tab=spi"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="spi_action"><input type="hidden" name="server_id" value="<?= h($sid) ?>"><input type="hidden" name="spi_op" value="<?= !empty($srv['isHomeServer']) ? 'unset_home' : 'set_home' ?>"><button type="submit" title="<?= !empty($srv['isHomeServer']) ? 'Unset as the Home Server' : 'Set as the single Home Server (death respawn target)' ?>" class="btn <?= !empty($srv['isHomeServer']) ? 'btn-ok' : '' ?>" style="padding:5px 9px"><?= !empty($srv['isHomeServer']) ? 'Unset Home' : 'Set Home' ?></button></form>
                  <form method="post" action="/dashboard?tab=spi"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="spi_action"><input type="hidden" name="server_id" value="<?= h($sid) ?>"><input type="hidden" name="spi_op" value="revoke"><button type="submit" title="Revoke API token — forces re-setup and rejoins all online players" class="btn btn-danger" style="padding:5px 9px">Revoke</button></form>
                </div>
              </td>
            </tr>
            <?php endforeach; ?>
          </tbody>
        </table>
      </div>

      <div class="grid-2">
        <div class="panel">
          <h3>Manually Create SPI (Operator Approval Required)</h3>
          <p class="muted">Creates a <code>pending_approval</code> entry and outputs a one-time code the operator confirms in-game via <code>/futurebridge:setup</code>.</p>
          <form method="post" action="/dashboard?tab=spi" class="form-stack">
            <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="spi_create">
            <input class="input" name="server_id" required placeholder="Server ID (e.g. SkySMP)">
            <input class="input" name="display_name" required placeholder="Display Name">
            <div class="inline-actions">
              <input class="input" name="server_provider" placeholder="Provider (exaroton, pterodactyl, self-hosted)">
              <input class="input" name="mc_version" placeholder="MC Version (e.g. 1.26.71.1)">
            </div>
            <div class="inline-actions">
              <input class="input" name="transfer_host" placeholder="Transfer Host (optional)">
              <input class="input" type="number" name="transfer_port" placeholder="Port (19132)">
            </div>
            <button type="submit" class="btn btn-ok">Create Pending SPI</button>
          </form>
        </div>

        <div class="panel">
          <h3>Allowlist &amp; Blocklist</h3>
          <div class="inline-actions" style="justify-content:space-between;margin-bottom:10px">
            <span><strong>Allowlist Mode:</strong> <?= $allowlistOn ? 'ENABLED' : 'Disabled' ?></span>
            <form method="post" action="/dashboard?tab=spi"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="toggle_allowlist_mode"><input type="hidden" name="enabled" value="<?= $allowlistOn ? '0' : '1' ?>"><button type="submit" class="btn"><?= $allowlistOn ? 'Disable Allowlist' : 'Enable Allowlist' ?></button></form>
          </div>
          <p class="muted">Mutually exclusive: blocking a server removes it from the allowlist and revokes any active access; allowing removes it from the blocklist.</p>
          <form method="post" action="/dashboard?tab=spi" class="inline-actions" style="margin-bottom:10px">
            <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="spi_list">
            <input class="input" style="max-width:200px" name="server_id" required placeholder="Server ID">
            <button type="submit" name="list_op" value="allow_add" class="btn btn-ok">+ Allow</button>
            <button type="submit" name="list_op" value="block_add" class="btn btn-danger">+ Block</button>
          </form>
          <p class="muted"><strong>Allowed:</strong> <?php if (!$lists['allowlist']): ?>none<?php else: foreach ($lists['allowlist'] as $s): ?>
            <form method="post" action="/dashboard?tab=spi" style="display:inline"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="spi_list"><input type="hidden" name="list_op" value="allow_remove"><input type="hidden" name="server_id" value="<?= h($s) ?>"><button class="stat-chip" style="cursor:pointer;color:#b8ffe0"><?= h($s) ?> &times;</button></form>
          <?php endforeach; endif; ?></p>
          <p class="muted"><strong>Blocked:</strong> <?php if (!$lists['blocklist']): ?>none<?php else: foreach ($lists['blocklist'] as $s): ?>
            <form method="post" action="/dashboard?tab=spi" style="display:inline"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="spi_list"><input type="hidden" name="list_op" value="block_remove"><input type="hidden" name="server_id" value="<?= h($s) ?>"><button class="stat-chip" style="cursor:pointer;color:#ffb4b4"><?= h($s) ?> &times;</button></form>
          <?php endforeach; endif; ?></p>
        </div>
      </div>

    <?php elseif ($tab === 'portals'):
      $pOn = ($portalData['portalsEnabled'] ?? true) !== false;
      $pairs = $portalData['pairs'] ?? [];
      $portals = $portalData['portals'] ?? [];
    ?>
      <div class="panel">
        <div class="inline-actions" style="justify-content:space-between">
          <div>
            <h2 style="margin:0">Portals Network &amp; Flow Control</h2>
            <span class="muted">Manage portal links, pause server-to-server traffic, or revoke connections (Web dashboard exclusive).</span>
          </div>
          <form method="post" action="/dashboard?tab=portals">
            <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="portal_action">
            <input type="hidden" name="portal_op" value="toggle_global"><input type="hidden" name="enabled" value="<?= $pOn ? '0' : '1' ?>">
            <button type="submit" class="btn <?= $pOn ? 'btn-ok' : 'btn-danger' ?>" title="Global kill-switch for all portal travel"><?= $pOn ? 'Network ON — Pause All' : 'Network PAUSED — Resume' ?></button>
          </form>
        </div>
      </div>
      <div class="panel">
        <h3>Connection Pairs (Network Flow)</h3>
        <table>
          <thead><tr><th>Pair</th><th>Portals</th><th>Color</th><th>Flow Status</th><th>Actions</th></tr></thead>
          <tbody>
            <?php if (!$pairs): ?><tr><td colspan="5" class="muted">No portal pairs registered yet.</td></tr>
            <?php else: foreach ($pairs as $pr): ?>
              <tr>
                <td><code><?= h($pr['pairKey']) ?></code></td>
                <td><?= (int)$pr['activeCount'] ?> / <?= (int)$pr['count'] ?> active</td>
                <td><?= h($pr['colorKey']) ?></td>
                <td><?= !empty($pr['blocked']) ? '<strong style="color:#ff9b9b">BLOCKED</strong>' : '<strong style="color:#b8ffe0">Allowing</strong>' ?></td>
                <td>
                  <div class="inline-actions">
                    <form method="post" action="/dashboard?tab=portals"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="portal_action"><input type="hidden" name="portal_op" value="toggle_pair_block"><input type="hidden" name="pair_key" value="<?= h($pr['pairKey']) ?>"><button class="btn" style="padding:4px 9px" title="Block or allow player travel between these two servers"><?= !empty($pr['blocked']) ? 'Allow Flow' : 'Block Flow' ?></button></form>
                    <form method="post" action="/dashboard?tab=portals" onsubmit="return confirm('Revoke and delete all portals in pair <?= h(addslashes($pr['pairKey'])) ?>?');"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="portal_action"><input type="hidden" name="portal_op" value="revoke_pair"><input type="hidden" name="pair_key" value="<?= h($pr['pairKey']) ?>"><button class="btn btn-danger" style="padding:4px 9px" title="Revoke and remove both sides of this portal link">Revoke Pair</button></form>
                  </div>
                </td>
              </tr>
            <?php endforeach; endif; ?>
          </tbody>
        </table>
      </div>
      <div class="panel">
        <h3>Registered Portals (<?= count($portals) ?>)</h3>
        <table>
          <thead><tr><th>Server &rarr; Target</th><th>Coords / Axis</th><th>State</th><th>Actions</th></tr></thead>
          <tbody>
            <?php if (!$portals): ?><tr><td colspan="4" class="muted">No portals created yet.</td></tr>
            <?php else: foreach ($portals as $po): ?>
              <tr>
                <td><strong><?= h($po['serverId']) ?></strong> &rarr; <strong><?= h($po['targetServerId'] ?? '—') ?></strong><br><span class="muted"><?= h($po['dimensionId']) ?></span></td>
                <td><code><?= (int)$po['originX'] ?>, <?= (int)$po['originY'] ?>, <?= (int)$po['originZ'] ?></code> (<?= h($po['axis']) ?>)</td>
                <td><?= !empty($po['active']) ? (!empty($po['flowBlocked']) ? '<span style="color:#ffcf66">Paused by Flow</span>' : '<strong style="color:#b8ffe0">Active</strong>') : '<span class="muted">Inactive</span>' ?></td>
                <td>
                  <div class="inline-actions">
                    <form method="post" action="/dashboard?tab=portals"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="portal_action"><input type="hidden" name="portal_op" value="toggle_active"><input type="hidden" name="portal_id" value="<?= h($po['portalId']) ?>"><button class="btn" style="padding:4px 9px"><?= !empty($po['active']) ? 'Disable' : 'Enable' ?></button></form>
                    <form method="post" action="/dashboard?tab=portals" onsubmit="return confirm('Delete this portal record?');"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="portal_action"><input type="hidden" name="portal_op" value="delete"><input type="hidden" name="portal_id" value="<?= h($po['portalId']) ?>"><button class="btn btn-danger" style="padding:4px 9px">Delete</button></form>
                  </div>
                </td>
              </tr>
            <?php endforeach; endif; ?>
          </tbody>
        </table>
      </div>

    <?php elseif ($tab === 'messages'): ?>
      <div class="grid-2">
        <div class="panel">
          <h3>Message Board (Web Exclusive)</h3>
          <p class="muted">Send a <strong>Global</strong> broadcast to all servers, a <strong>Local</strong> announcement to one server, or a <strong>Private</strong> message to one player.</p>
          <form method="post" action="/dashboard?tab=messages" class="form-stack">
            <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="send_board_message">
            <label>Scope
              <select name="scope" id="msgScope" onchange="document.getElementById('srvRow').style.display=this.value==='local'?'block':'none';document.getElementById('plrRow').style.display=this.value==='private'?'block':'none';">
                <option value="global">Global (All Registered Servers)</option>
                <option value="local">Local (Single Server)</option>
                <option value="private">Private (Specific Player)</option>
              </select>
            </label>
            <div id="srvRow" style="display:none">
              <label>Target Server
                <select name="target_server_id">
                  <?php foreach ($servers as $srv): ?>
                    <option value="<?= h($srv['serverId']) ?>"><?= h($srv['serverName'] ?? $srv['serverId']) ?> (<?= h($srv['serverId']) ?>)</option>
                  <?php endforeach; ?>
                </select>
              </label>
            </div>
            <div id="plrRow" style="display:none">
              <label>Target Player (FB Username or Player ID UUID)
                <input class="input" name="target_player" placeholder="SlimeDonut or UUID">
              </label>
            </div>
            <input class="input" name="title" placeholder="Optional prefix/title (e.g. Maintenance)">
            <textarea class="input" name="message" rows="3" required maxlength="280" placeholder="Type your message (max 280 chars)..."></textarea>
            <button type="submit" class="btn btn-ok" title="Send message via FutureBridge chat relay">Send Message</button>
          </form>
        </div>
        <div class="panel">
          <h3>Recent Messages Sent</h3>
          <?php if (!$msgHistory): ?><p class="muted">No messages sent from this session yet.</p>
          <?php else: foreach ($msgHistory as $mh): ?>
            <div style="padding:8px 0;border-bottom:1px solid rgba(255,255,255,0.08)">
              <strong>[<?= h(strtoupper((string)($mh['scope'] ?? 'global'))) ?>]</strong>
              <?php if (!empty($mh['title'])): ?><span><?= h($mh['title']) ?> &mdash; </span><?php endif; ?>
              <span class="muted"><?= h($mh['targetServerId'] === '*' ? 'All servers' : (string)$mh['targetServerId']) ?></span><br>
              <?= h($mh['message'] ?? '') ?>
            </div>
          <?php endforeach; endif; ?>
        </div>
      </div>

    <?php elseif ($tab === 'ppi'): ?>
      <div class="panel">
        <div class="inline-actions" style="justify-content:space-between;margin-bottom:12px">
          <div>
            <h2 style="margin:0">Opted-In Player Profiles (PPI)</h2>
            <span class="muted">Shows only players who enabled <strong>Allow Operator Management</strong> in <code>My Profile</code>.</span>
          </div>
          <form method="get" action="/dashboard" class="inline-actions">
            <input type="hidden" name="tab" value="ppi">
            <input class="input" style="width:240px" name="q" value="<?= h($q) ?>" placeholder="Search FB username or UUID">
            <button type="submit" class="btn">Search</button>
          </form>
        </div>
        <table>
          <thead><tr><th>FB Username</th><th>Player ID</th><th>Status</th><th>Auto Sync</th><th>Export</th><th>Actions</th></tr></thead>
          <tbody>
            <?php if (!$ppiList): ?><tr><td colspan="6" class="muted">No opted-in profiles match your search.</td></tr>
            <?php else: foreach ($ppiList as $u): $pid = (string)$u['playerId']; ?>
              <tr>
                <td><strong><?= h($u['fbUsername'] ?? 'Unset') ?></strong></td>
                <td><code><?= h($pid) ?></code></td>
                <td><?= h($u['status'] ?? '') ?> <?= !empty($u['frozen']) ? '&bull; <strong style="color:#ffcf66">FROZEN</strong>' : '' ?></td>
                <td><?= !empty($u['autoIfSync']) ? 'On' : 'Off' ?></td>
                <td><?= !empty($u['hasActiveExport']) ? '<strong style="color:#b8ffe0">Active</strong>' : '<span class="muted">None</span>' ?></td>
                <td>
                  <div class="inline-actions">
                    <form method="post" action="/dashboard?tab=ppi"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="ppi_action"><input type="hidden" name="player_id" value="<?= h($pid) ?>"><input type="hidden" name="ppi_op" value="toggle_freeze"><button class="btn" style="padding:4px 9px" title="Freeze or unfreeze this player profile"><?= !empty($u['frozen']) ? 'Unfreeze' : 'Freeze' ?></button></form>
                    <form method="post" action="/dashboard?tab=ppi"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="ppi_action"><input type="hidden" name="player_id" value="<?= h($pid) ?>"><input type="hidden" name="ppi_op" value="refactor_id"><button class="btn" style="padding:4px 9px" title="Regenerate this player's opaque UUID (forces single-player rejoin)">Refactor ID</button></form>
                    <form method="post" action="/dashboard?tab=ppi" onsubmit="return confirm('Delete all privacy exports for <?= h(addslashes((string)($u['fbUsername'] ?? $pid))) ?>? Active export links will stop working immediately.');"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="ppi_action"><input type="hidden" name="player_id" value="<?= h($pid) ?>"><input type="hidden" name="ppi_op" value="delete_export"><button class="btn" style="padding:4px 9px" title="Delete active privacy export link(s) for this player">Delete Export</button></form>
                    <form method="post" action="/dashboard?tab=ppi"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="ppi_action"><input type="hidden" name="player_id" value="<?= h($pid) ?>"><input type="hidden" name="ppi_op" value="delete_grace"><button class="btn" style="padding:4px 9px" title="Schedule account deletion with a 24-hour cancellation window">Delete (24h)</button></form>
                    <form method="post" action="/dashboard?tab=ppi" onsubmit="return confirm('WARNING: Immediately and permanently delete this PPI profile (<?= h(addslashes((string)($u['fbUsername'] ?? $pid))) ?>)? This bypasses the 24h grace period and cannot be undone.');"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="ppi_action"><input type="hidden" name="player_id" value="<?= h($pid) ?>"><input type="hidden" name="ppi_op" value="delete_now"><button class="btn btn-danger" style="padding:4px 9px" title="PERMANENTLY delete this player profile immediately (no 24h grace period)">Immediate Deletion</button></form>
                  </div>
                </td>
              </tr>
            <?php endforeach; endif; ?>
          </tbody>
        </table>
      </div>

    <?php elseif ($tab === 'pcd'): $pcdPack = $_SESSION['inspected_pcd'] ?? null; ?>
      <div class="panel">
        <div class="inline-actions" style="justify-content:space-between;margin-bottom:12px">
          <div>
            <h2 style="margin:0">Opted-In Player Clouds (PCD)</h2>
            <span class="muted">Shows only clouds whose owners enabled <strong>Operator Management</strong> in <code>My Cloud</code>.</span>
          </div>
          <form method="get" action="/dashboard" class="inline-actions">
            <input type="hidden" name="tab" value="pcd">
            <input class="input" style="width:240px" name="q" value="<?= h($q) ?>" placeholder="Search Cloud name, owner, or UUID">
            <button type="submit" class="btn">Search</button>
          </form>
        </div>
        <table>
          <thead><tr><th>Cloud Name</th><th>Owner (FB)</th><th>PCD ID</th><th>Entries / Members</th><th>Actions</th></tr></thead>
          <tbody>
            <?php if (!$pcdList): ?><tr><td colspan="5" class="muted">No opted-in clouds match your search.</td></tr>
            <?php else: foreach ($pcdList as $c): $cid = (string)$c['pcdId']; ?>
              <tr>
                <td><strong><?= h($c['pcdName'] ?? 'Unnamed') ?></strong> <?= !empty($c['frozen']) ? '<span style="color:#ffcf66">(FROZEN)</span>' : '' ?></td>
                <td><?= h($c['ownerFbUsername'] ?? 'Unset') ?></td>
                <td><code><?= h($cid) ?></code></td>
                <td><?= (int)($c['entryCount'] ?? 0) ?> entries / <?= (int)($c['memberCount'] ?? 1) ?> member(s)</td>
                <td>
                  <div class="inline-actions">
                    <form method="post" action="/dashboard?tab=pcd"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="pcd_inspect_direct"><input type="hidden" name="pcd_id" value="<?= h($cid) ?>"><input type="hidden" name="host_fb_username" value="<?= h($c['ownerFbUsername'] ?? '') ?>"><button class="btn" style="padding:4px 9px" title="Open this Cloud to inspect PCDC entries, members, and blocklist">Manage</button></form>
                    <form method="post" action="/dashboard?tab=pcd"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="pcd_action"><input type="hidden" name="pcd_id" value="<?= h($cid) ?>"><input type="hidden" name="pcd_op" value="reset_pin"><button class="btn" style="padding:4px 9px" title="Immediately clear this Cloud's 4-digit PIN (notify owner afterwards)">Reset PIN</button></form>
                    <form method="post" action="/dashboard?tab=pcd" onsubmit="return confirm('WARNING: Immediately and permanently delete Cloud &quot;<?= h(addslashes((string)($c['pcdName'] ?? $cid))) ?>&quot; and ALL stored PCDC entries? Secondary members will return to their own Clouds. This cannot be undone.');"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="pcd_action"><input type="hidden" name="pcd_id" value="<?= h($cid) ?>"><input type="hidden" name="pcd_op" value="delete_now"><button class="btn btn-danger" style="padding:4px 9px" title="PERMANENTLY delete this Cloud and all its PCDC entries immediately">Immediate Deletion</button></form>
                  </div>
                </td>
              </tr>
            <?php endforeach; endif; ?>
          </tbody>
        </table>
      </div>

      <div class="panel">
        <h3>Request PCD Management Access</h3>
        <p class="muted">Ask a Cloud owner to enable Operator Management on their Cloud (they receive an Approve/Decline prompt inside <code>My Cloud</code>).</p>
        <form method="post" action="/dashboard?tab=pcd" class="inline-actions">
          <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="pcd_request_mgmt">
          <input class="input" style="max-width:220px" name="owner_fb_username" required placeholder="Owner FB Username">
          <input class="input" style="max-width:220px" name="pcd_name" required placeholder="Cloud Name">
          <button type="submit" class="btn btn-ok" title="Send a management access request to this Cloud's primary owner">Send Request</button>
        </form>
      </div>

      <?php if ($pcdPack): $p = $pcdPack['pcd'] ?? []; $entries = $pcdPack['entries'] ?? []; $blocked = $pcdPack['blocked'] ?? []; $members = $pcdPack['members'] ?? []; ?>
        <div class="panel">
          <h3>Managing Cloud: <?= h($p['pcdName'] ?? 'Unnamed') ?> (<code><?= h($p['pcdId'] ?? '') ?></code>)</h3>
          <div class="inline-actions" style="margin-bottom:12px">
            <form method="post" action="/dashboard?tab=pcd"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="pcd_action"><input type="hidden" name="pcd_id" value="<?= h($p['pcdId'] ?? '') ?>"><input type="hidden" name="pcd_op" value="toggle_freeze"><button class="btn" title="Freeze or unfreeze all item actions on this Cloud"><?= !empty($p['frozen']) ? 'Unfreeze PCD' : 'Freeze PCD' ?></button></form>
            <form method="post" action="/dashboard?tab=pcd"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="pcd_action"><input type="hidden" name="pcd_id" value="<?= h($p['pcdId'] ?? '') ?>"><input type="hidden" name="pcd_op" value="reset_pin"><button class="btn" title="Clear this Cloud's PIN immediately; owner sets a new PIN on next access">Reset PIN</button></form>
            <form method="post" action="/dashboard?tab=pcd" onsubmit="return confirm('WARNING: Immediately and permanently delete Cloud &quot;<?= h(addslashes((string)($p['pcdName'] ?? ($p['pcdId'] ?? '')))) ?>&quot; and ALL stored PCDC entries? Secondary members will return to their own Clouds. This cannot be undone.');"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="pcd_action"><input type="hidden" name="pcd_id" value="<?= h($p['pcdId'] ?? '') ?>"><input type="hidden" name="pcd_op" value="delete_now"><button class="btn btn-danger" title="PERMANENTLY delete this Cloud and all its PCDC entries immediately">Immediate Deletion</button></form>
          </div>
          <h4>PCDC Entries (<?= count($entries) ?>)</h4>
          <table>
            <thead><tr><th>Item</th><th>Qty</th><th>Kind / Slot</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>
              <?php if (!$entries): ?><tr><td colspan="5" class="muted">No stored entries in this Cloud.</td></tr>
              <?php else: foreach ($entries as $en):
                $typeId = (string)($en['typeId'] ?? 'unknown');
                $iconSrc = mc_icon_src($typeId, $iconMap);
                $label = !empty($en['nameTag']) ? (string)$en['nameTag'] : preg_replace('/^minecraft:/i', '', $typeId);
                $shortInit = strtoupper(substr(preg_replace('/[^a-zA-Z0-9]/', '', (string)$label) ?: '?', 0, 2));
              ?>
                <tr>
                  <td>
                    <div class="item-cell">
                      <?php if ($iconSrc): ?>
                        <img class="mc-icon" src="<?= h($iconSrc) ?>" alt="<?= h($typeId) ?>" title="<?= h($typeId) ?>">
                      <?php else: ?>
                        <span class="mc-icon-fallback" title="<?= h($typeId) ?>"><?= h($shortInit) ?></span>
                      <?php endif; ?>
                      <div><strong><?= h($label) ?></strong><br><span class="muted"><?= h($typeId) ?></span></div>
                    </div>
                  </td>
                  <td><strong>&times;<?= (int)($en['amount'] ?? 1) ?></strong></td>
                  <td><?= h($en['kind'] ?? '') ?><?= isset($en['slot']) && $en['slot'] !== null ? ' &bull; slot ' . (int)$en['slot'] : '' ?></td>
                  <td><?= !empty($en['frozen']) ? '<strong style="color:#ffcf66">FROZEN</strong>' : 'Active' ?></td>
                  <td>
                    <div class="inline-actions">
                      <form method="post" action="/dashboard?tab=pcd"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="pcd_action"><input type="hidden" name="pcd_id" value="<?= h($p['pcdId'] ?? '') ?>"><input type="hidden" name="entry_id" value="<?= h($en['entryId'] ?? '') ?>"><button type="submit" name="pcd_op" value="toggle_entry_freeze" class="btn" style="padding:4px 9px" title="Prevent or allow this item stack from being restored"><?= !empty($en['frozen']) ? 'Unfreeze' : 'Freeze' ?></button></form>
                      <form method="post" action="/dashboard?tab=pcd"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="pcd_action"><input type="hidden" name="pcd_id" value="<?= h($p['pcdId'] ?? '') ?>"><input type="hidden" name="entry_id" value="<?= h($en['entryId'] ?? '') ?>"><button type="submit" name="pcd_op" value="remove_entry" class="btn btn-danger" style="padding:4px 9px" title="Permanently delete this entry from the Cloud">Remove</button></form>
                    </div>
                  </td>
                </tr>
              <?php endforeach; endif; ?>
            </tbody>
          </table>
          <div class="divider"></div>
          <form method="post" action="/dashboard?tab=pcd" class="inline-actions">
            <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="pcd_action"><input type="hidden" name="pcd_id" value="<?= h($p['pcdId'] ?? '') ?>">
            <input class="input" style="max-width:260px" name="target_player_id" placeholder="Target Player UUID" required>
            <button type="submit" name="pcd_op" value="block_player" class="btn" title="Block this player UUID from joining this Cloud">Block</button>
            <button type="submit" name="pcd_op" value="unblock_player" class="btn" title="Remove this player UUID from the blocklist">Unblock</button>
            <button type="submit" name="pcd_op" value="add_member" class="btn" title="Add this player UUID as a secondary member (puts their own Cloud dormant)">Add Member</button>
            <button type="submit" name="pcd_op" value="kick_member" class="btn btn-danger" title="Remove this secondary member from the Cloud">Kick</button>
          </form>
          <p class="muted" style="margin-top:10px">Members: <?= count($members) ?> | Blocked: <?= count($blocked) ?></p>
        </div>
      <?php endif; ?>

    <?php elseif ($tab === 'account'): ?>
      <div class="grid-2">
        <div class="panel">
          <h3>API Account Credentials</h3>
          <p class="muted">Current Operator: <strong><?= h($sum['username'] ?? '') ?></strong> <?= !empty($sum['apiKeyPrefix']) ? '(' . h($sum['apiKeyPrefix']) . ')' : '' ?></p>
          <form method="post" action="/dashboard?tab=account" class="form-stack" autocomplete="off">
            <input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="account_update">
            <label>Current API Password (required)</label>
            <input type="password" class="input" name="current_password" required>
            <label>New API Username</label>
            <input type="text" class="input" name="new_username" value="<?= h($sum['username'] ?? '') ?>" minlength="3" maxlength="64" pattern="[a-zA-Z0-9_.\-]+">
            <label>New API Password (leave blank to keep current)</label>
            <input type="password" class="input" name="new_password" minlength="8" maxlength="128" placeholder="Min 8 characters">
            <label style="display:flex;align-items:center;gap:8px;font-size:13px"><input type="checkbox" name="rotate_api_key" value="1"> Also rotate API Key (shown once)</label>
            <button type="submit" class="btn btn-ok">Save Credentials</button>
          </form>
        </div>
        <div class="panel">
          <h3>Session</h3>
          <p class="muted">Sessions expire after 30 minutes of inactivity. Cookies use <code>HttpOnly</code> &amp; <code>SameSite=Lax</code>, and all actions require CSRF validation.</p>
          <form method="post" action="/logout"><input type="hidden" name="csrf_token" value="<?= h(csrf_token()) ?>"><button type="submit" class="btn btn-danger">Log Out</button></form>
        </div>
      </div>
    <?php endif; ?>
  </div>
</body>
</html>
