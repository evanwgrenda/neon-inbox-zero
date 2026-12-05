import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

test('UI bundle builds cleanly and satisfies MCP App CSP, contract, and Neon taste gates', () => {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-ui.mjs')], {
    cwd: ROOT,
    stdio: 'pipe',
  });

  const distPath = path.join(ROOT, 'dist', 'app.html');
  assert.equal(fs.existsSync(distPath), true, 'dist/app.html must exist after build');

  const html = fs.readFileSync(distPath, 'utf8');
  const sizeBytes = Buffer.byteLength(html, 'utf8');
  assert.ok(sizeBytes > 1024, `dist/app.html unexpectedly small (${sizeBytes} bytes)`);
  assert.ok(sizeBytes < 10 * 1024 * 1024, `dist/app.html must be < 10 MiB (got ${sizeBytes} bytes)`);

  // Strict CSP: zero external http(s):// script or stylesheet tags
  assert.equal(
    /<script\b[^>]*\bsrc\s*=\s*["']?https?:\/\//i.test(html),
    false,
    'dist/app.html must not contain external <script src="http(s)://..."> tags'
  );
  assert.equal(
    /<link\b[^>]*\bhref\s*=\s*["']?https?:\/\//i.test(html),
    false,
    'dist/app.html must not contain external <link href="http(s)://..."> tags'
  );
  assert.equal(
    /@import\s+url\(\s*["']?https?:\/\//i.test(html),
    false,
    'dist/app.html must not contain external CSS @import urls'
  );

  // Source contract checks on ui/app.ts and ui/styles.css
  const appTs = fs.readFileSync(path.join(ROOT, 'ui', 'app.ts'), 'utf8');
  const stylesCss = fs.readFileSync(path.join(ROOT, 'ui', 'styles.css'), 'utf8');

  // Never use localStorage or IndexedDB (ephemeral iframe origins)
  assert.equal(/\blocalStorage\b/i.test(appTs), false, 'ui/app.ts must never use localStorage');
  assert.equal(/\bindexedDB\b/i.test(appTs), false, 'ui/app.ts must never use indexedDB');
  assert.equal(/\blocalStorage\b/i.test(html), false, 'dist/app.html must not contain localStorage');
  assert.equal(/\bindexedDB\b/i.test(html), false, 'dist/app.html must not contain indexedDB');

  // Zero purple/cyan AI-slop colors in our styles/UI
  const forbiddenColors = /\b(purple|violet|indigo|cyan|aqua|magenta|fuchsia)\b|#00ffff|#7c3aed|#8b5cf6|#a855f7|#06b6d4/i;
  assert.equal(forbiddenColors.test(stylesCss), false, 'ui/styles.css must not use purple/cyan colors');
  assert.equal(forbiddenColors.test(appTs), false, 'ui/app.ts must not use purple/cyan colors');

  // Warm amber incandescent neon palette tokens from TASTE.md
  for (const token of ['#070301', '#160D08', '#FFF3D6', '#FF7A1A', '#B83800', '#8C7365']) {
    assert.ok(stylesCss.includes(token), `ui/styles.css should define Neon token ${token}`);
  }

  // Register handlers BEFORE await app.connect()
  const idxToolInput = appTs.indexOf('app.ontoolinput');
  const idxToolResult = appTs.indexOf('app.ontoolresult');
  const idxHostCtx = appTs.indexOf('app.onhostcontextchanged');
  const idxConnect = appTs.indexOf('app.connect()');
  assert.ok(idxToolInput !== -1 && idxToolInput < idxConnect, 'app.ontoolinput must be registered before app.connect()');
  assert.ok(idxToolResult !== -1 && idxToolResult < idxConnect, 'app.ontoolresult must be registered before app.connect()');
  assert.ok(idxHostCtx !== -1 && idxHostCtx < idxConnect, 'app.onhostcontextchanged must be registered before app.connect()');

  // Capability gating & cold boot state fetch
  assert.ok(appTs.includes('app.getHostCapabilities()'), 'ui/app.ts must check app.getHostCapabilities()');
  assert.ok(appTs.includes('inbox_zero_get_state'), 'ui/app.ts must call inbox_zero_get_state after connect');
  assert.ok(appTs.includes('inbox_zero_save_profile'), 'ui/app.ts must call inbox_zero_save_profile');
  assert.ok(appTs.includes('inbox_zero_update_unsubscribe'), 'ui/app.ts must call inbox_zero_update_unsubscribe');
  assert.ok(appTs.includes('inbox_zero_toggle_todo'), 'ui/app.ts must call inbox_zero_toggle_todo');
  assert.ok(appTs.includes('inbox_zero_export_todos'), 'ui/app.ts must call inbox_zero_export_todos');
  assert.ok(appTs.includes('inbox_zero_bulk_group_action'), 'ui/app.ts must call inbox_zero_bulk_group_action');
  assert.ok(appTs.includes('inbox_zero_query_groups'), 'ui/app.ts must support inbox_zero_query_groups');

  // Protected & low-confidence (< 0.85) safety filter for bulk presets, unsub, and archive
  assert.ok(
    appTs.includes('isEligibleForBulkUnsubOrArchive'),
    'ui/app.ts must define bulk safety filter isEligibleForBulkUnsubOrArchive'
  );
  assert.ok(
    appTs.includes('protected_keep') &&
      appTs.includes('vip_protected') &&
      appTs.includes('0.85') &&
      appTs.includes('protected/low-confidence skipped'),
    'ui/app.ts must filter protected and <0.85 gemini-decision-1 senders from bulk unsub/archive/presets'
  );

  // Responsive full-screen (global) wide-screen CSS breakpoint
  assert.ok(stylesCss.includes('@media (min-width: 760px)'), 'ui/styles.css must define @media (min-width: 760px) wide-screen layout');
  assert.ok(stylesCss.includes('.bulk-decision-bar'), 'ui/styles.css must style sticky .bulk-decision-bar');
  assert.ok(stylesCss.includes('.kpi-strip'), 'ui/styles.css must style .kpi-strip');

  // Contains all tabs, Groups Command Center controls, and required action labels in bundled HTML
  for (const expectedText of [
    'Setup',
    'Groups',
    'Manual Unsubscribes',
    'To-Dos',
    'Save Preferences &amp; Scan Inbox',
    'Open Link ↗',
    'Done ✓',
    'Keep',
    'Block',
    'P0 Today',
    'P1 This Week',
    'P2 Waiting',
    'Open in Gmail ↗',
    'Draft Reply',
    'Export TODOS.md',
    'Scanned / Inbox',
    'Unique Senders',
    'One-Click Ready',
    'Manual Needed',
    'Open To-Dos',
    'By Category',
    'Top Volume',
    'Unsub Method',
    'AI Confidence',
    'Select All Sales',
    'Select 5+ Msgs',
    'bulk-decision-bar',
    'Unsubscribe Selected (0)',
    'Archive All (0)',
    'Keep / Whitelist',
    'Make To-Do',
  ]) {
    assert.ok(html.includes(expectedText), `dist/app.html must contain "${expectedText}"`);
  }
});
