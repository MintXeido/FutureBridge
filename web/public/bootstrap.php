<?php
declare(strict_types=1);

// Strict security headers on every response (no inline JS/CSS, no external CDNs).
header('X-Frame-Options: DENY');
header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: no-referrer');
header('Permissions-Policy: camera=(), microphone=(), geolocation=()');
header("Content-Security-Policy: default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'self'");

$isHttps = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
    || (($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https');

session_name('fb_admin_sess');
session_set_cookie_params([
    'lifetime' => 0,
    'path' => '/',
    'secure' => $isHttps,
    'httponly' => true,
    'samesite' => 'Lax',
]);
if (session_status() !== PHP_SESSION_ACTIVE) {
    session_start();
}

const FB_IDLE_TIMEOUT = 1800; // 30 minutes
if (isset($_SESSION['last_activity']) && (time() - (int)$_SESSION['last_activity']) > FB_IDLE_TIMEOUT) {
    $_SESSION = [];
    session_regenerate_id(true);
}
$_SESSION['last_activity'] = time();

function h(mixed $value): string {
    return htmlspecialchars((string)$value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
}

function csrf_token(): string {
    if (empty($_SESSION['csrf']) || !is_string($_SESSION['csrf'])) {
        $_SESSION['csrf'] = bin2hex(random_bytes(32));
    }
    return $_SESSION['csrf'];
}

function verify_csrf(): bool {
    $sent = (string)($_POST['csrf_token'] ?? '');
    $expected = (string)($_SESSION['csrf'] ?? '');
    return $expected !== '' && $sent !== '' && hash_equals($expected, $sent);
}

function api_base_url(): string {
    $url = getenv('FB_API_INTERNAL_URL') ?: 'http://futurebridge-api:3000';
    return rtrim($url, '/');
}

function api_request(string $path, string $method = 'GET', ?array $body = null, ?string $bearer = null): array {
    $headers = ["Accept: application/json"];
    if ($bearer) {
        $headers[] = "Authorization: Bearer {$bearer}";
    }
    $content = null;
    if ($body !== null) {
        $headers[] = "Content-Type: application/json";
        $content = json_encode($body, JSON_UNESCAPED_SLASHES);
    }
    $opts = [
        'http' => [
            'method' => $method,
            'header' => implode("\r\n", $headers) . "\r\n",
            'timeout' => 8,
            'ignore_errors' => true,
        ],
    ];
    if ($content !== null) {
        $opts['http']['content'] = $content;
    }
    $ctx = stream_context_create($opts);
    $raw = @file_get_contents(api_base_url() . $path, false, $ctx);
    $status = 0;
    $respHeaders = function_exists('http_get_last_response_headers')
        ? http_get_last_response_headers()
        : ($http_response_header ?? null);
    if (is_array($respHeaders)) {
        foreach ($respHeaders as $line) {
            if (preg_match('/^HTTP\/\S+\s+(\d{3})/', $line, $m)) {
                $status = (int)$m[1];
                break;
            }
        }
    }
    $json = is_string($raw) ? json_decode($raw, true) : null;
    if (!is_array($json)) {
        $json = ['error' => $raw === false ? 'api_unreachable' : 'invalid_json'];
    }
    return ['status' => $status, 'body' => $json];
}

function admin_token(): ?string {
    $t = $_SESSION['api_session_token'] ?? null;
    return is_string($t) && $t !== '' ? $t : null;
}

function flash(string $type, string $msg): void {
    $_SESSION['flash'] = ['type' => $type, 'msg' => $msg];
}

function consume_flash(): ?array {
    if (empty($_SESSION['flash'])) return null;
    $f = $_SESSION['flash'];
    unset($_SESSION['flash']);
    return $f;
}

function redirect(string $path): never {
    header("Location: {$path}", true, 303);
    exit;
}
