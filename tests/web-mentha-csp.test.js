'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const WEB_DIR = path.join(ROOT, 'web', 'public');
const ASSETS_DIR = path.join(WEB_DIR, 'assets');

const read = (p) => fs.readFileSync(p, 'utf8');

test('web/public/bootstrap.php preserves strict CSP and zero direct DB access', () => {
  const bootstrap = read(path.join(WEB_DIR, 'bootstrap.php'));
  assert.match(
    bootstrap,
    /Content-Security-Policy:\s*default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'self'/
  );
  assert.doesNotMatch(bootstrap, /unsafe-inline|unsafe-eval/i);
  assert.doesNotMatch(bootstrap, /\b(new\s+PDO|mysqli|mysql_connect)\b/i);
});

test('web/public/index.php has zero inline styles, zero inline scripts, and zero inline event handlers', () => {
  const indexPhp = read(path.join(WEB_DIR, 'index.php'));

  // Zero inline style="..." or style='...' attributes
  assert.doesNotMatch(indexPhp, /\bstyle\s*=\s*["']/i, 'Found inline style attribute in web/public/index.php');

  // Zero <style> blocks
  assert.doesNotMatch(indexPhp, /<style\b/i, 'Found inline <style> tag in web/public/index.php');

  // Every <script> tag must have a local src="/assets/..." attribute and empty body
  const scriptTags = indexPhp.match(/<script\b[^>]*>[\s\S]*?<\/script\b[^>]*>/gi) || [];
  assert.ok(scriptTags.length >= 1, 'Expected external app.js script tag');
  for (const tag of scriptTags) {
    assert.match(tag, /^<script\s+src="\/assets\/app\.js\?v=\d+"\s+defer><\/script>$/);
  }

  // Zero inline on* event handlers (onclick=, onchange=, onsubmit=, etc.)
  assert.doesNotMatch(indexPhp, /\son[a-z]+\s*=\s*["']/i, 'Found inline on* event handler in web/public/index.php');

  // Zero direct DB access from PHP
  assert.doesNotMatch(indexPhp, /\b(new\s+PDO|mysqli|mysql_connect)\b/i);
});

test('web/public/index.php includes Mentha UX shell, accessibility landmarks, and frameless confirm modal', () => {
  const indexPhp = read(path.join(WEB_DIR, 'index.php'));
  assert.match(indexPhp, /<html lang="en" data-theme="light">/);
  assert.match(indexPhp, /<body class="mentha-body mentha-body--botanical">/);
  assert.match(indexPhp, /<a class="skip-link" href="#main-content">Skip to main content<\/a>/);
  assert.match(indexPhp, /id="main-content"/);
  assert.match(indexPhp, /id="fb-theme-toggle"/);
  assert.match(indexPhp, /id="fb-cursor-toggle"/);
  assert.match(indexPhp, /id="mentha-confirm-modal"/);
  assert.match(indexPhp, /class="state-panel state-panel--error/);
  assert.match(indexPhp, /\/assets\/styles\.css\?v=0919/);
  assert.match(indexPhp, /\/assets\/app\.js\?v=0919/);
});

test('web/public/assets CSS layers provide dual Mentha themes, reduced motion, and zero external CDNs', () => {
  const cssFiles = [
    'styles.css',
    'mentha-tokens.css',
    'mentha-surfaces.css',
    'mentha-components.css',
  ];

  const combined = cssFiles.map((f) => read(path.join(ASSETS_DIR, f))).join('\n');

  // Zero external CDN / remote URLs in CSS @import or url() (SVG xmlns in data:image/svg+xml is local)
  assert.doesNotMatch(combined, /url\(\s*["']?https?:\/\//i, 'Found external url() in Mentha CSS');
  assert.doesNotMatch(combined, /@import\s+(?:url\(\s*)?["']?https?:\/\//i, 'Found external @import in Mentha CSS');
  assert.doesNotMatch(combined, /fonts\.googleapis\.com|fonts\.gstatic\.com|cdn\.jsdelivr|unpkg\.com|cdnjs/i);

  // Dual-theme tokens
  assert.match(combined, /\[data-theme="light"\]/);
  assert.match(combined, /--mentha-bg:\s*#f4faf7;/i);
  assert.match(combined, /\[data-theme="dark"\]/);
  assert.match(combined, /--mentha-bg:\s*#383838;/i);

  // Opt-in cursor & reduced motion
  assert.match(combined, /\.mentha-cursor\s*\{/);
  assert.match(combined, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(combined, /\.mentha-modal-overlay\s*\{/);
  assert.match(combined, /\.state-panel--error\s*\{/);
});

test('web/public/assets/app.js implements CSP-safe theme persistence, cursor toggle, modal focus trap, and drawer ARIA', () => {
  const appJs = read(path.join(ASSETS_DIR, 'app.js'));
  assert.match(appJs, /fb_mentha_theme/);
  assert.match(appJs, /fb_mentha_cursor/);
  assert.match(appJs, /mentha-confirm-modal/);
  assert.match(appJs, /HTMLFormElement\.prototype\.submit\.call/);
  assert.match(appJs, /aria-expanded/);
  assert.match(appJs, /aria-pressed/);
  assert.doesNotMatch(appJs, /\beval\s*\(|new\s+Function\s*\(/);
});
