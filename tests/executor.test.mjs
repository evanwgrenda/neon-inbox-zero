import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  buildDryRunManifest,
  executeApprovedManifest,
  parseSafeUnsubscribeUrl,
} from '../src/executor/index.mjs';
import {
  renderTodosMarkdown,
  renderReportHtml,
  exportTodosAndReport,
} from '../src/export/exporter.mjs';

function makeTempDir(prefix = 'neon-inbox-zero-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function withLocalServer(handler, fn) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    return await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('buildDryRunManifest returns pure dry-run manifest without mutating inputs and enforces safety overrides', () => {
  const classifiedResult = {
    autoCandidates: [
      {
        id: 'sender_deals',
        sender: 'Deals Team <offers@megagear-shop.example>',
        domain: 'megagear-shop.example',
        messageCount: 3,
        messageIds: ['msg_001', 'msg_008'],
        method: 'rfc8058',
        preferredHttpsUrl: 'https://megagear-shop.example/u/oneclick?t=abc',
        category: 'sales_promo',
        sampleSubject: '40% OFF Flash Sale',
      },
      {
        id: 'sender_vip',
        sender: 'VIP Family <mom@grenda.ai>',
        domain: 'grenda.ai',
        messageCount: 1,
        messageIds: ['msg_006'],
        method: 'rfc8058',
        preferredHttpsUrl: 'https://grenda.ai/unsub',
        category: 'sales_promo',
        sampleSubject: 'Family note',
      },
      {
        id: 'sender_unsafe',
        sender: 'Sketchy <bad@evil.example>',
        domain: 'evil.example',
        messageCount: 1,
        method: 'rfc8058',
        preferredHttpsUrl: 'javascript:alert(1)',
        category: 'sales_promo',
        sampleSubject: 'Click me',
      },
    ],
    manualCandidates: [
      {
        id: 'sender_webform',
        sender: 'Growth Club <marketing@cloudscale-saas.example>',
        domain: 'cloudscale-saas.example',
        messageCount: 2,
        method: 'web_form',
        preferredHttpsUrl: 'https://cloudscale-saas.example/preferences?user=42',
        sampleSubject: 'Unlock 10x pipeline',
      },
      {
        id: 'sender_mailto',
        sender: 'Legacy Digest <digest@oldschool-retail.example>',
        domain: 'oldschool-retail.example',
        messageCount: 1,
        method: 'mailto',
        preferredMailtoUrl: 'mailto:optout@oldschool-retail.example?subject=Unsubscribe',
        sampleSubject: 'Weekly Deals',
      },
    ],
    todos: [
      {
        id: 'todo_1',
        threadId: 'thr_005',
        from: 'Jordan Lee <jordan@partner-studio.example>',
        subject: 'Sign off on Friday demo deck',
        priority: 'P0',
        action: 'Review slide 4 by 3pm PT',
      },
    ],
    protectedItems: [{ id: 'msg_004' }],
    stats: { totalScanned: 7 },
  };

  const profile = {
    vipDomains: ['grenda.ai'],
    whitelistDomains: ['partner-studio.example'],
    archiveBehavior: 'archive_after_confirm',
  };

  const snapshotBefore = JSON.stringify(classifiedResult);
  const profileBefore = JSON.stringify(profile);

  const manifest = buildDryRunManifest(classifiedResult, profile);

  assert.equal(JSON.stringify(classifiedResult), snapshotBefore);
  assert.equal(JSON.stringify(profile), profileBefore);

  assert.ok(manifest.manifestId.startsWith('manifest_'));
  assert.ok(Date.parse(manifest.createdAt) > 0);
  assert.equal(manifest.approved, false);

  // VIP removed, unsafe URL moved to manual with null unsubscribeUrl
  assert.equal(manifest.autoUnsubscribe.length, 1);
  assert.equal(manifest.autoUnsubscribe[0].id, 'sender_deals');

  assert.equal(manifest.manualUnsubscribeQueue.length, 3);
  const unsafeEntry = manifest.manualUnsubscribeQueue.find((x) => x.id === 'sender_unsafe');
  assert.equal(unsafeEntry.unsubscribeUrl, null);
  assert.match(unsafeEntry.failureReason, /Unsafe URL scheme/i);

  assert.deepEqual(manifest.archiveIds, ['msg_001', 'msg_008']);
  assert.equal(manifest.todos.length, 1);
  assert.equal(manifest.todos[0].status, 'open');
  assert.equal(manifest.stats.autoEligibleCount, 1);
  assert.equal(manifest.stats.manualQueueCount, 3);
  assert.equal(manifest.stats.todoCount, 1);
});

test('buildDryRunManifest respects review_first and label_only policy flags', () => {
  const manifest = buildDryRunManifest(
    {
      autoCandidates: [
        {
          id: 'promo_1',
          sender: 'Promo <promo@shop.example>',
          domain: 'shop.example',
          messageIds: ['msg_10'],
          method: 'rfc8058',
          preferredHttpsUrl: 'https://shop.example/oneclick',
        },
      ],
    },
    {
      aggressiveness: 'review_first',
      archiveBehavior: 'label_only',
    }
  );

  assert.equal(manifest.autoUnsubscribe.length, 0);
  assert.equal(manifest.manualUnsubscribeQueue.length, 1);
  assert.match(manifest.manualUnsubscribeQueue[0].failureReason, /Review-first/i);
  assert.deepEqual(manifest.archiveIds, []);
});

test('executeApprovedManifest refuses to run unless options.approved === true and never runs dryRunOnly', async () => {
  const manifest = buildDryRunManifest({
    autoCandidates: [
      {
        id: 'promo_1',
        sender: 'Promo <promo@shop.example>',
        domain: 'shop.example',
        method: 'rfc8058',
        preferredHttpsUrl: 'https://shop.example/oneclick',
      },
    ],
  });

  await assert.rejects(() => executeApprovedManifest(manifest), /approved === true/i);
  await assert.rejects(() => executeApprovedManifest(manifest, { approved: false }), /approved === true/i);
  await assert.rejects(
    () => executeApprovedManifest({ ...manifest, approved: true }, { approved: false }),
    /approved === true/i
  );
  await assert.rejects(
    () => executeApprovedManifest({ ...manifest, dryRunOnly: true }, { approved: true }),
    /dryRunOnly/i
  );
});

test('executeApprovedManifest performs real HTTP RFC 8058 POST and routes all failures to manualUnsubscribeQueue + writes ledger', async () => {
  const tmpDir = makeTempDir();
  const ledgerPath = path.join(tmpDir, 'nested', 'ledger.jsonl');
  const receivedRequests = [];

  try {
    await withLocalServer(
      async (req, res) => {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const body = Buffer.concat(chunks).toString('utf8');
        receivedRequests.push({
          url: req.url,
          method: req.method,
          contentType: req.headers['content-type'],
          body,
        });

        if (req.url === '/unsub-ok') {
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end('Unsubscribed');
          return;
        }
        if (req.url === '/unsub-403') {
          res.writeHead(403, { 'Content-Type': 'text/plain' });
          res.end('Forbidden');
          return;
        }
        if (req.url === '/unsub-500') {
          res.writeHead(500, { 'Content-Type': 'text/plain' });
          res.end('Server Error');
          return;
        }
        if (req.url === '/unsub-redirect') {
          res.writeHead(302, {
            Location: 'https://prefs.cloudscale.example/confirm',
          });
          res.end();
          return;
        }
        if (req.url === '/unsub-html-form') {
          res.writeHead(200, { 'Content-Type': 'text/html' });
          res.end('<html><body><h1>Email Preference Center</h1><form><input type="email"><button>Confirm</button></form></body></html>');
          return;
        }
        if (req.url === '/unsub-captcha') {
          res.writeHead(200, { 'Content-Type': 'text/html' });
          res.end('<html><body><div class="g-recaptcha">Verify you are human</div></body></html>');
          return;
        }
        if (req.url === '/unsub-slow') {
          setTimeout(() => {
            if (!res.writableEnded) {
              res.writeHead(200);
              res.end('too late');
            }
          }, 500);
          return;
        }
        res.writeHead(404);
        res.end('Not found');
      },
      async (baseUrl) => {
        const manifest = {
          manifestId: 'manifest_live_http_test',
          createdAt: new Date().toISOString(),
          approved: false,
          autoUnsubscribe: [
            {
              id: 'ok_1',
              sender: 'Deals <deals@ok.example>',
              domain: 'ok.example',
              messageCount: 4,
              unsubscribeUrl: `${baseUrl}/unsub-ok`,
              method: 'rfc8058',
              sampleSubject: 'Flash Deal',
            },
            {
              id: 'err_403',
              sender: 'Blocked <b@403.example>',
              domain: '403.example',
              messageCount: 2,
              unsubscribeUrl: `${baseUrl}/unsub-403`,
              method: 'rfc8058',
              sampleSubject: 'Promo 403',
            },
            {
              id: 'err_500',
              sender: 'Broken <b@500.example>',
              domain: '500.example',
              messageCount: 1,
              unsubscribeUrl: `${baseUrl}/unsub-500`,
              method: 'rfc8058',
              sampleSubject: 'Promo 500',
            },
            {
              id: 'err_redirect',
              sender: 'Redirect <r@redir.example>',
              domain: 'redir.example',
              messageCount: 2,
              unsubscribeUrl: `${baseUrl}/unsub-redirect`,
              method: 'rfc8058',
              sampleSubject: 'Redirected Promo',
            },
            {
              id: 'err_html_form',
              sender: 'Form <f@form.example>',
              domain: 'form.example',
              messageCount: 3,
              unsubscribeUrl: `${baseUrl}/unsub-html-form`,
              method: 'rfc8058',
              sampleSubject: 'Preference Center',
            },
            {
              id: 'err_captcha',
              sender: 'Captcha <c@captcha.example>',
              domain: 'captcha.example',
              messageCount: 1,
              unsubscribeUrl: `${baseUrl}/unsub-captcha`,
              method: 'rfc8058',
              sampleSubject: 'Captcha Wall',
            },
            {
              id: 'err_timeout',
              sender: 'Slow <s@slow.example>',
              domain: 'slow.example',
              messageCount: 1,
              unsubscribeUrl: `${baseUrl}/unsub-slow`,
              method: 'rfc8058',
              sampleSubject: 'Slow Server',
            },
            {
              id: 'err_webform_direct',
              sender: 'DirectWeb <w@web.example>',
              domain: 'web.example',
              messageCount: 2,
              unsubscribeUrl: 'https://web.example/prefs',
              method: 'web_form',
              sampleSubject: 'Web form only',
            },
            {
              id: 'err_mailto_direct',
              sender: 'Mailto <m@mailto.example>',
              domain: 'mailto.example',
              messageCount: 1,
              unsubscribeUrl: 'mailto:unsub@mailto.example',
              method: 'mailto',
              sampleSubject: 'Mailto only',
            },
            {
              id: 'err_missing_hdr',
              sender: 'ColdSDR <sdr@cold.example>',
              domain: 'cold.example',
              messageCount: 1,
              unsubscribeUrl: null,
              method: 'none',
              sampleSubject: 'Quick question',
            },
          ],
          manualUnsubscribeQueue: [],
          archiveIds: ['msg_001'],
          todos: [
            {
              id: 'todo_1',
              subject: 'Reply to Jordan',
              priority: 'P0',
              status: 'open',
            },
          ],
          stats: { totalScanned: 11 },
        };

        const result = await executeApprovedManifest(manifest, {
          approved: true,
          ledgerPath,
          timeoutMs: 80,
        });

        // Verify RFC 8058 request headers & body on /unsub-ok
        const okReq = receivedRequests.find((r) => r.url === '/unsub-ok');
        assert.ok(okReq);
        assert.equal(okReq.method, 'POST');
        assert.equal(okReq.contentType, 'application/x-www-form-urlencoded');
        assert.equal(okReq.body, 'List-Unsubscribe=One-Click');

        // Verify autoUnsubscribed
        assert.equal(result.autoUnsubscribed.length, 1);
        assert.equal(result.autoUnsubscribed[0].id, 'ok_1');
        assert.equal(result.autoUnsubscribed[0].httpStatus, 200);

        // Verify all 9 failures/fallbacks landed in manualUnsubscribeQueue
        assert.equal(result.manualUnsubscribeQueue.length, 9);
        const byId = new Map(result.manualUnsubscribeQueue.map((item) => [item.id, item]));

        assert.match(byId.get('err_403').failureReason, /403/);
        assert.match(byId.get('err_500').failureReason, /500/);
        assert.match(byId.get('err_redirect').failureReason, /302 redirect/i);
        assert.equal(byId.get('err_redirect').unsubscribeUrl, 'https://prefs.cloudscale.example/confirm');
        assert.match(byId.get('err_html_form').failureReason, /preference center|form/i);
        assert.match(byId.get('err_captcha').failureReason, /captcha/i);
        assert.match(byId.get('err_timeout').failureReason, /timed out/i);
        assert.match(byId.get('err_webform_direct').failureReason, /web preference form/i);
        assert.match(byId.get('err_mailto_direct').failureReason, /mailto/i);
        assert.match(byId.get('err_missing_hdr').failureReason, /missing rfc 8058/i);

        for (const entry of result.manualUnsubscribeQueue) {
          assert.equal(entry.status, 'pending');
          assert.ok('sender' in entry);
          assert.ok('domain' in entry);
          assert.ok('messageCount' in entry);
          assert.ok('unsubscribeUrl' in entry);
          assert.ok('method' in entry);
          assert.ok('failureReason' in entry && entry.failureReason.length > 0);
          assert.ok('sampleSubject' in entry);
        }

        assert.deepEqual(result.archiveManifest, ['msg_001']);
        assert.equal(result.todos.length, 1);
        assert.equal(result.stats.autoUnsubscribedCount, 1);
        assert.equal(result.stats.autoFailedCount, 9);
        assert.equal(result.stats.manualQueueCount, 9);

        // Verify ledger.jsonl
        const ledgerRaw = fs.readFileSync(ledgerPath, 'utf8').trim();
        const lines = ledgerRaw.split('\n').map((line) => JSON.parse(line));
        assert.equal(lines.length, 11); // 1 auto + 9 manual_fallback + 1 sync_run
        assert.equal(lines.filter((l) => l.type === 'auto_unsubscribe').length, 1);
        assert.equal(lines.filter((l) => l.type === 'manual_fallback').length, 9);
        assert.equal(lines.filter((l) => l.type === 'sync_run').length, 1);
      }
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('executeApprovedManifest handles injected fetchImpl network failures cleanly', async () => {
  const manifest = {
    manifestId: 'manifest_net_err',
    approved: false,
    autoUnsubscribe: [
      {
        id: 'net_fail',
        sender: 'NetFail <nf@example.org>',
        domain: 'example.org',
        unsubscribeUrl: 'https://example.org/unsub',
        method: 'rfc8058',
        sampleSubject: 'Weekly Blast',
      },
    ],
  };

  const result = await executeApprovedManifest(manifest, {
    approved: true,
    fetchImpl: async () => {
      throw new Error('ECONNREFUSED');
    },
  });

  assert.equal(result.autoUnsubscribed.length, 0);
  assert.equal(result.manualUnsubscribeQueue.length, 1);
  assert.match(result.manualUnsubscribeQueue[0].failureReason, /ECONNREFUSED/);
});

test('parseSafeUnsubscribeUrl allows https/mailto/loopback http and rejects external http and javascript/data', () => {
  assert.equal(parseSafeUnsubscribeUrl('https://shop.example/unsub').valid, true);
  assert.equal(parseSafeUnsubscribeUrl('mailto:unsub@shop.example').valid, true);
  assert.equal(parseSafeUnsubscribeUrl('http://127.0.0.1:8080/unsub').valid, true);
  assert.equal(parseSafeUnsubscribeUrl('http://insecure.example/unsub').valid, false);
  assert.equal(parseSafeUnsubscribeUrl('javascript:alert(1)').valid, false);
  assert.equal(parseSafeUnsubscribeUrl('data:text/html,<script>').valid, false);
});

test('renderTodosMarkdown formats P0/P1/P2 buckets and unsubscribe summary cleanly', () => {
  const md = renderTodosMarkdown(
    {
      lastSyncedAt: '2026-12-04T19:00:00Z',
      todos: [
        {
          id: 't0',
          priority: 'P0',
          status: 'open',
          subject: 'Sign off on Friday deck',
          action: 'Review slide 4 by 3pm',
          from: 'Jordan <jordan@partner.example>',
          threadUrl: 'https://mail.google.com/mail/u/0/#inbox/thr_005',
        },
        {
          id: 't1',
          priority: 'P1',
          status: 'done',
          subject: 'Confirm Dec 22 pickup',
          action: 'Reply to mom',
          from: 'mom@grenda.ai',
        },
        {
          id: 't2',
          priority: 'P2',
          status: 'snoozed',
          subject: 'Check vendor quote',
          threadUrl: 'javascript:alert(1)',
        },
      ],
      autoUnsubscribed: [
        {
          id: 'a1',
          sender: 'Deals <offers@shop.example>',
          domain: 'shop.example',
          messageCount: 3,
          method: 'rfc8058',
        },
      ],
      manualUnsubscribeQueue: [
        {
          id: 'm1',
          sender: 'CloudScale <marketing@cloudscale.example>',
          domain: 'cloudscale.example',
          messageCount: 2,
          method: 'web_form',
          failureReason: 'Requires web preference form confirmation',
          unsubscribeUrl: 'https://cloudscale.example/prefs',
          status: 'pending',
        },
      ],
    },
    { emailAddress: 'evan@grenda.ai', aggressiveness: 'ruthless' }
  );

  assert.match(md, /## P0 Today[\s\S]*- \[ \] \*\*Sign off on Friday deck\*\*/);
  assert.match(md, /## P1 This Week[\s\S]*- \[x\] \*\*Confirm Dec 22 pickup\*\*/);
  assert.match(md, /## P2 Waiting[\s\S]*- \[ \] \*\*Check vendor quote\*\* \*\(snoozed\)\*/);
  assert.doesNotMatch(md, /javascript:alert/);
  assert.match(md, /Auto-unsubscribed \(RFC 8058\):\*\* 1/);
  assert.match(md, /Pending manual unsubscribes:\*\* 1/);
  assert.match(md, /https:\/\/cloudscale\.example\/prefs/);
});

test('renderReportHtml enforces Neon warm amber tokens, mandatory t.js telemetry, zero purple/cyan, and XSS escaping', () => {
  const xssSubject = '<script>alert("xss")</script><img src=x onerror=alert(1)>';
  const html = renderReportHtml(
    {
      lastSyncedAt: '2026-12-04T19:00:00Z',
      todos: [
        {
          id: 't_xss',
          priority: 'P0',
          status: 'open',
          subject: xssSubject,
          action: 'Sanitize "quotes" & <tags>',
          from: 'Attacker <evil@example.com>',
          threadUrl: 'javascript:alert(document.cookie)',
        },
      ],
      manualUnsubscribeQueue: [
        {
          id: 'm_xss',
          sender: '<b>Fake Bold</b>',
          domain: 'evil.example',
          messageCount: 5,
          method: 'web_form',
          failureReason: '<svg onload=alert(1)>',
          unsubscribeUrl: 'javascript:alert(2)',
          status: 'pending',
          sampleSubject: '"><script>alert(3)</script>',
        },
      ],
      autoUnsubscribed: [],
    },
    { emailAddress: 'user+"><script>@grenda.ai', aggressiveness: 'ruthless' }
  );

  // Neon warm amber palette tokens
  assert.match(html, /#070301/);
  assert.match(html, /#160D08/);
  assert.match(html, /#FFF3D6/);
  assert.match(html, /#FF7A1A/);
  assert.match(html, /#B83800/);
  assert.match(html, /#8C7365/);

  // Zero purple or cyan slop
  assert.doesNotMatch(html, /(purple|violet|indigo|cyan|aqua|magenta|fuchsia|#800080|#00ffff|#a855f7|#06b6d4)/i);

  // Mandatory telemetry script immediately before </body>
  assert.match(
    html,
    /<script src="https:\/\/neon\.grenda\.ai\/t\.js" data-site="neon-inbox-zero" defer><\/script>\s*<\/body>/
  );

  // XSS escaping
  assert.doesNotMatch(html, /<script>alert/);
  assert.doesNotMatch(html, /<svg onload/);
  assert.doesNotMatch(html, /href="javascript:/i);
  assert.match(html, /&lt;script&gt;alert\(&quot;xss&quot;\)&lt;\/script&gt;/);
  assert.match(html, /&lt;svg onload=alert\(1\)&gt;/);
});

test('exportTodosAndReport writes TODOS.md and REPORT.html to outDir and returns counts', () => {
  const outDir = makeTempDir('neon-export-');
  try {
    const res = exportTodosAndReport({
      outDir,
      profile: { emailAddress: 'evan@grenda.ai' },
      state: {
        todos: [
          { id: 't1', priority: 'P0', status: 'open', subject: 'Ship PR' },
          { id: 't2', priority: 'P1', status: 'done', subject: 'Archive receipts' },
        ],
        manualUnsubscribeQueue: [
          { id: 'm1', sender: 'Shop', domain: 'shop.example', status: 'pending' },
          { id: 'm2', sender: 'DoneShop', domain: 'doneshop.example', status: 'done' },
        ],
        autoUnsubscribed: [],
      },
    });

    assert.equal(res.todosPath, path.join(outDir, 'TODOS.md'));
    assert.equal(res.reportPath, path.join(outDir, 'REPORT.html'));
    assert.equal(res.todoCount, 2);
    assert.equal(res.manualCount, 1);

    assert.equal(fs.existsSync(res.todosPath), true);
    assert.equal(fs.existsSync(res.reportPath), true);
    assert.match(fs.readFileSync(res.todosPath, 'utf8'), /Ship PR/);
    assert.match(fs.readFileSync(res.reportPath, 'utf8'), /https:\/\/neon\.grenda\.ai\/t\.js/);
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});
