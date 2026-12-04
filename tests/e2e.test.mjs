import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { buildUi } from '../scripts/build-ui.mjs';
import { classifyInbox } from '../src/classifier/index.mjs';
import { buildDryRunManifest, executeApprovedManifest } from '../src/executor/index.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const SERVER_PATH = path.join(REPO_ROOT, 'server', 'mcp-server.mjs');
const FIXTURE_PATH = path.join(REPO_ROOT, 'fixtures', 'anonymized-inbox.json');
const DIST_APP_HTML = path.join(REPO_ROOT, 'dist', 'app.html');
const TELEMETRY_TAG = '<script src="https://neon.grenda.ai/t.js" data-site="neon-inbox-zero" defer></script>';
const FORBIDDEN_COLORS_RE = /\b(purple|violet|indigo|cyan|aqua|magenta|fuchsia)\b|#00ffff|#7c3aed|#8b5cf6|#a855f7|#06b6d4/i;

class StdioMcpClient {
  constructor(dataDir) {
    this.nextId = 1;
    this.pending = new Map();
    this.stderr = '';

    const env = { ...process.env };
    delete env.INBOX_ZERO_APP_HTML;

    this.proc = spawn(process.execPath, [SERVER_PATH, `--data_dir=${dataDir}`], {
      cwd: REPO_ROOT,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    this.proc.stderr.on('data', (chunk) => {
      this.stderr += chunk.toString('utf8');
    });

    this.rl = readline.createInterface({
      input: this.proc.stdout,
      crlfDelay: Infinity,
    });

    this.rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      const msg = JSON.parse(trimmed);
      if (msg.id !== undefined && msg.id !== null && this.pending.has(msg.id)) {
        const { resolve } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        resolve(msg);
      }
    });
  }

  request(method, params = {}) {
    const id = this.nextId++;
    const payload = { jsonrpc: '2.0', id, method, params };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timeout waiting for ${method} (id=${id}). stderr: ${this.stderr}`));
      }, 5000);
      this.pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
      });
      this.proc.stdin.write(`${JSON.stringify(payload)}\n`);
    });
  }

  notify(method, params = {}) {
    const payload = { jsonrpc: '2.0', method, params };
    this.proc.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  async close() {
    this.rl.close();
    this.proc.stdin.end();
    await new Promise((resolve) => {
      if (this.proc.exitCode !== null) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        this.proc.kill('SIGTERM');
        resolve();
      }, 2000);
      this.proc.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}

async function withUnsubscribeServer(fn) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push({
        method: req.method,
        url: req.url,
        contentType: req.headers['content-type'] || '',
        body,
      });

      if (req.url === '/unsub-ok') {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Unsubscribed');
        return;
      }

      if (req.url === '/unsub-403') {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      if (req.url === '/unsub-html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><body><form method="post"><button>Confirm Unsubscribe</button></form></body></html>');
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    return await fn(baseUrl, requests);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('E2E pipeline: fixture classification -> dry-run gate -> HTTP RFC 8058 execution -> MCP stdio persistence -> export', async (t) => {
  if (!fs.existsSync(DIST_APP_HTML)) {
    await buildUi();
  }
  const builtDistHtml = await fs.promises.readFile(DIST_APP_HTML, 'utf8');

  const tempRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'neon-inbox-zero-e2e-'));
  const dataDir = path.join(tempRoot, 'data');
  const exportDir = path.join(tempRoot, 'exports');
  const ledgerPath = path.join(dataDir, 'ledger.jsonl');

  t.after(async () => {
    await fs.promises.rm(tempRoot, { recursive: true, force: true });
  });

  const profileInput = {
    emailAddress: 'evangrenda@gmail.com',
    vipDomains: ['grenda.ai'],
    keepCategories: ['receipts', 'travel', 'security', 'banking'],
    aggressiveness: 'ruthless',
  };

  // 1. Load fixtures/anonymized-inbox.json and classify
  const fixtures = JSON.parse(await fs.promises.readFile(FIXTURE_PATH, 'utf8'));
  const classified = classifyInbox(fixtures, profileInput);

  assert.equal(classified.autoCandidates.length, 1);
  assert.equal(classified.autoCandidates[0].senderEmail, 'offers@megagear-shop.example');
  assert.equal(classified.manualCandidates.length, 3);
  assert.equal(classified.todos.length, 2);
  assert.equal(classified.protectedItems.length, 2);

  // 2. Build dry-run manifest and verify hard approval gate
  const dryRunManifest = buildDryRunManifest(classified, profileInput);
  assert.equal(dryRunManifest.approved, false);

  await assert.rejects(
    () => executeApprovedManifest(dryRunManifest),
    /Safety gate: explicit approval/i,
  );
  await assert.rejects(
    () => executeApprovedManifest(dryRunManifest, { approved: false, ledgerPath }),
    /Safety gate: explicit approval/i,
  );

  // 3. Execute approved manifest against local HTTP RFC 8058 endpoints (200 OK, 403, HTML form)
  const executionResult = await withUnsubscribeServer(async (baseUrl, requests) => {
    const localManifest = structuredClone(dryRunManifest);
    localManifest.autoUnsubscribe[0].unsubscribeUrl = `${baseUrl}/unsub-ok`;
    localManifest.autoUnsubscribe.push(
      {
        id: 'auto_blocked@promo-403.example',
        sender: 'Promo 403 <blocked@promo-403.example>',
        domain: 'promo-403.example',
        messageCount: 2,
        messageIds: ['msg_403'],
        unsubscribeUrl: `${baseUrl}/unsub-403`,
        method: 'rfc8058',
        category: 'sales_promo',
        sampleSubject: '403 Test Offer',
      },
      {
        id: 'auto_form@html-wall.example',
        sender: 'Form Wall <news@html-wall.example>',
        domain: 'html-wall.example',
        messageCount: 1,
        messageIds: ['msg_html'],
        unsubscribeUrl: `${baseUrl}/unsub-html`,
        method: 'rfc8058',
        category: 'sales_promo',
        sampleSubject: 'HTML Form Wall',
      },
    );

    const execOut = await executeApprovedManifest(localManifest, {
      approved: true,
      ledgerPath,
    });

    assert.equal(requests.length, 3);
    for (const req of requests) {
      assert.equal(req.method, 'POST');
      assert.match(req.contentType, /application\/x-www-form-urlencoded/i);
      assert.equal(req.body, 'List-Unsubscribe=One-Click');
    }

    return execOut;
  });

  // Verify RFC 8058 success + failures + web_form + mailto + none routing
  assert.equal(executionResult.autoUnsubscribed.length, 1);
  assert.equal(executionResult.autoUnsubscribed[0].domain, 'megagear-shop.example');
  assert.equal(executionResult.autoUnsubscribed[0].httpStatus, 200);
  assert.equal(executionResult.autoUnsubscribed[0].status, 'unsubscribed');

  const manualById = new Map(executionResult.manualUnsubscribeQueue.map((item) => [item.id, item]));
  assert.equal(manualById.size, 5);

  const failed403 = manualById.get('auto_blocked@promo-403.example');
  assert.ok(failed403);
  assert.match(failed403.unsubscribeUrl, /^http:\/\/127\.0\.0\.1:\d+\/unsub-403$/);
  assert.match(failed403.failureReason, /HTTP 403/i);

  const failedHtml = manualById.get('auto_form@html-wall.example');
  assert.ok(failedHtml);
  assert.match(failedHtml.unsubscribeUrl, /^http:\/\/127\.0\.0\.1:\d+\/unsub-html$/);
  assert.match(failedHtml.failureReason, /HTML preference center or confirmation form/i);

  const webFormItem = manualById.get('manual_marketing@cloudscale-saas.example');
  assert.ok(webFormItem);
  assert.equal(webFormItem.method, 'web_form');
  assert.equal(webFormItem.unsubscribeUrl, 'https://cloudscale-saas.example/preferences?user=42');
  assert.ok(webFormItem.failureReason.length > 0);

  const mailtoItem = manualById.get('manual_digest@oldschool-retail.example');
  assert.ok(mailtoItem);
  assert.equal(mailtoItem.method, 'mailto');
  assert.equal(mailtoItem.unsubscribeUrl, 'mailto:optout@oldschool-retail.example?subject=Unsubscribe');
  assert.ok(mailtoItem.failureReason.length > 0);

  const coldSalesItem = manualById.get('manual_alex@outbound-ai.example');
  assert.ok(coldSalesItem);
  assert.equal(coldSalesItem.method, 'none');
  assert.equal(coldSalesItem.unsubscribeUrl, null);
  assert.match(coldSalesItem.failureReason, /cold sales/i);

  // 4. Spawn server/mcp-server.mjs over stdio using real built dist/app.html
  const client = new StdioMcpClient(dataDir);
  try {
    const initRes = await client.request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'e2e-harness', version: '1.0.0' },
    });
    assert.equal(initRes.error, undefined);
    client.notify('notifications/initialized', {});

    // Save profile
    const saveProfileRes = await client.request('tools/call', {
      name: 'inbox_zero_save_profile',
      arguments: profileInput,
    });
    assert.equal(saveProfileRes.result.isError, undefined);
    assert.equal(saveProfileRes.result.structuredContent.profile.emailAddress, 'evangrenda@gmail.com');
    assert.deepEqual(saveProfileRes.result.structuredContent.profile.vipDomains, ['grenda.ai']);

    // Sync executor payload directly into MCP server
    const syncRes = await client.request('tools/call', {
      name: 'inbox_zero_sync_run',
      arguments: executionResult,
    });
    assert.equal(syncRes.result.isError, undefined);
    assert.equal(syncRes.result.structuredContent.state.autoUnsubscribed.length, 1);
    assert.equal(syncRes.result.structuredContent.state.manualUnsubscribeQueue.length, 5);
    assert.equal(syncRes.result.structuredContent.state.todos.length, 2);

    // Call open_inbox_zero({}) and verify structuredContent + resources/read of dist/app.html
    const openRes = await client.request('tools/call', {
      name: 'open_inbox_zero',
      arguments: {},
    });
    assert.equal(openRes.result.isError, undefined);
    assert.equal(openRes.result.structuredContent.tab, 'unsubscribes');
    assert.equal(openRes.result.structuredContent.profile.emailAddress, 'evangrenda@gmail.com');
    assert.equal(openRes.result.structuredContent.state.stats.manualPendingCount, 5);
    assert.equal(openRes.result.structuredContent.state.stats.todosOpenCount, 2);

    const uiRead = await client.request('resources/read', { uri: 'ui://inbox-zero/app.html' });
    assert.equal(uiRead.error, undefined);
    assert.equal(uiRead.result.contents.length, 1);
    const uiResource = uiRead.result.contents[0];
    assert.equal(uiResource.mimeType, 'text/html;profile=mcp-app');
    const htmlBytes = Buffer.byteLength(uiResource.text, 'utf8');
    assert.ok(htmlBytes > 1024 && htmlBytes < 10 * 1024 * 1024);
    assert.equal(uiResource.text, builtDistHtml);

    // Update one manual item to "done" and another to "whitelisted"
    const doneRes = await client.request('tools/call', {
      name: 'inbox_zero_update_unsubscribe',
      arguments: { id: 'manual_marketing@cloudscale-saas.example', status: 'done' },
    });
    assert.equal(doneRes.result.isError, undefined);
    assert.equal(doneRes.result.structuredContent.item.status, 'done');

    const whitelistRes = await client.request('tools/call', {
      name: 'inbox_zero_update_unsubscribe',
      arguments: { id: 'manual_digest@oldschool-retail.example', status: 'whitelisted' },
    });
    assert.equal(whitelistRes.result.isError, undefined);
    assert.equal(whitelistRes.result.structuredContent.item.status, 'whitelisted');
    assert.deepEqual(whitelistRes.result.structuredContent.profile.whitelistDomains, [
      'oldschool-retail.example',
    ]);

    // Toggle todo status and verify disk persistence
    const todoTarget = executionResult.todos[0];
    const toggleTodoRes = await client.request('tools/call', {
      name: 'inbox_zero_toggle_todo',
      arguments: { id: todoTarget.id, status: 'done' },
    });
    assert.equal(toggleTodoRes.result.isError, undefined);
    assert.equal(toggleTodoRes.result.structuredContent.item.status, 'done');

    const diskProfile = JSON.parse(await fs.promises.readFile(path.join(dataDir, 'profile.json'), 'utf8'));
    const diskState = JSON.parse(await fs.promises.readFile(path.join(dataDir, 'state.json'), 'utf8'));
    assert.deepEqual(diskProfile.whitelistDomains, ['oldschool-retail.example']);
    assert.equal(
      diskState.manualUnsubscribeQueue.find((i) => i.id === 'manual_marketing@cloudscale-saas.example').status,
      'done',
    );
    assert.equal(
      diskState.manualUnsubscribeQueue.find((i) => i.id === 'manual_digest@oldschool-retail.example').status,
      'whitelisted',
    );
    assert.equal(diskState.todos.find((i) => i.id === todoTarget.id).status, 'done');

    // Export BOTH TODOS.md and REPORT.html
    const exportRes = await client.request('tools/call', {
      name: 'inbox_zero_export_todos',
      arguments: { outDir: exportDir },
    });
    assert.equal(exportRes.result.isError, undefined);

    const todosPath = path.join(exportDir, 'TODOS.md');
    const reportPath = path.join(exportDir, 'REPORT.html');
    assert.equal(exportRes.result.structuredContent.todosPath, todosPath);
    assert.equal(exportRes.result.structuredContent.reportPath, reportPath);
    assert.equal(fs.existsSync(todosPath), true);
    assert.equal(fs.existsSync(reportPath), true);

    const todosMd = await fs.promises.readFile(todosPath, 'utf8');
    assert.match(todosMd, /## P0 Today/);
    assert.match(todosMd, /## P1 This Week/);
    assert.match(todosMd, /- \[x\] Need your sign-off on Friday demo deck by 3pm/);
    assert.match(todosMd, /- \[ \] Holiday flights booked/);

    const reportHtml = await fs.promises.readFile(reportPath, 'utf8');
    for (const token of ['#070301', '#160D08', '#FFF3D6', '#FF7A1A', '#B83800', '#8C7365']) {
      assert.ok(reportHtml.includes(token), `REPORT.html missing Neon token ${token}`);
    }
    assert.equal(FORBIDDEN_COLORS_RE.test(reportHtml), false, 'REPORT.html must contain zero purple/cyan colors');
    assert.ok(reportHtml.includes(TELEMETRY_TAG), 'REPORT.html must include mandatory telemetry script');
  } finally {
    await client.close();
  }
});
