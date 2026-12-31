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
  assert.match(combined, /--mentha-bg:\s*#ffffff;/i);
  assert.match(combined, /--mentha-bg-leaf:\s*#d9f6e6;/i);
  assert.match(combined, /\[data-theme="dark"\]/);
  assert.match(combined, /--mentha-bg:\s*#383838;/i);
  assert.match(combined, /--mentha-bg-gradient:\s*none;/i);

  // Opt-in cursor & reduced motion
  assert.match(combined, /\.mentha-cursor\s*\{/);
  assert.match(combined, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(combined, /\.mentha-modal-overlay\s*\{/);
  assert.match(combined, /\.state-panel--error\s*\{/);
});

test('Mentha CSS avoids Safari dark-gray botanical gradient fade and nested .search-pill input box', () => {
  const tokens = read(path.join(ASSETS_DIR, 'mentha-tokens.css'));
  const surfaces = read(path.join(ASSETS_DIR, 'mentha-surfaces.css'));
  const components = read(path.join(ASSETS_DIR, 'mentha-components.css'));

  // Light botanical gradient token must fade to rgba(255, 255, 255, 0), never `transparent`
  const tokenGradientMatch = tokens.match(/--mentha-bg-gradient:[\s\S]*?;/);
  assert.ok(tokenGradientMatch, 'Expected --mentha-bg-gradient token in mentha-tokens.css');
  assert.doesNotMatch(tokenGradientMatch[0], /\btransparent\b/i, '--mentha-bg-gradient must not use transparent');
  assert.match(tokenGradientMatch[0], /rgba\(\s*255\s*,\s*255\s*,\s*255\s*,\s*0\s*\)/);

  // Light botanical surface gradients must fade to rgba(255, 255, 255, 0), never `transparent`
  assert.match(surfaces, /html\s*\{\s*background-color:\s*var\(--mentha-bg\);\s*\}/);
  const botanicalMatch = surfaces.match(/\[data-theme="light"\]\s*\.mentha-body--botanical\s*\{[\s\S]*?\}/);
  assert.ok(botanicalMatch, 'Expected [data-theme="light"] .mentha-body--botanical rule');
  assert.match(botanicalMatch[0], /background-color:\s*#ffffff;/i);
  assert.match(botanicalMatch[0], /var\(\s*--mentha-bg-gradient,/);
  assert.doesNotMatch(botanicalMatch[0], /\btransparent\b/i, 'Light botanical gradients must not use transparent');
  assert.match(botanicalMatch[0], /rgba\(\s*255\s*,\s*255\s*,\s*255\s*,\s*0\s*\)/);

  // .search-pill input override must appear AFTER base input[type="search"] rule with higher specificity
  const baseInputIdx = components.indexOf('input[type="search"]');
  const searchPillOverrideIdx = components.indexOf('.search-pill input[type="search"]');
  assert.ok(baseInputIdx !== -1 && searchPillOverrideIdx > baseInputIdx, 'Expected .search-pill input[type="search"] override after base input[type="search"]');
  const overrideSlice = components.slice(searchPillOverrideIdx, searchPillOverrideIdx + 350);
  assert.match(overrideSlice, /background:\s*transparent;/);
  assert.match(overrideSlice, /border:\s*none;/);
  assert.match(overrideSlice, /border-radius:\s*0;/);
  assert.match(overrideSlice, /box-shadow:\s*none;/);
  assert.match(overrideSlice, /padding:\s*0;/);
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

test('web/public/index.php renders Experimental Features card and ?tab=portals entity controls safely', () => {
  const indexPhp = read(path.join(WEB_DIR, 'index.php'));
  // Experimental Features card (FB122926-0431)
  assert.match(indexPhp, /id="experimental-features"/);
  assert.match(indexPhp, /Experimental Features \(WIP\)/);
  assert.match(indexPhp, /value="toggle_experimental_feature"/);
  assert.match(indexPhp, /value="entityPortalSync"/);
  // Portals tab banner, policy card, collapsible allowlist/denylist, and quarantine table (DYN-113)
  assert.match(indexPhp, /tab=spi#experimental-features/);
  assert.match(indexPhp, /Entity Portal Transfers Policy/);
  assert.match(indexPhp, /value="companions_only"/);
  assert.match(indexPhp, /value="all_allowed"/);
  assert.match(indexPhp, /<details class="mt-2">/);
  assert.match(indexPhp, /minecraft:villager_v2/);
  assert.match(indexPhp, /Tier-0 hard-blocked entities/);
  assert.match(indexPhp, /Quarantined &amp; In-Transit Entities/);
  assert.match(indexPhp, /value="force_rollback"/);
  assert.match(indexPhp, /value="purge"/);
  assert.match(indexPhp, /data-confirm-title="Purge Entity Transfer Record\?"/);
});
