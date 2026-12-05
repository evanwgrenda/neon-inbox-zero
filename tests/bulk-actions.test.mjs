import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildSenderQueries, loadSendersList, parseArgs } from '../scripts/archive-gmail.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const SERVER_PATH = path.join(REPO_ROOT, 'server', 'mcp-server.mjs');
const ARCHIVE_SCRIPT_PATH = path.join(REPO_ROOT, 'scripts', 'archive-gmail.mjs');

class StdioMcpClient {
  constructor(dataDir, appHtmlPath) {
    this.nextId = 1;
    this.pending = new Map();
    this.stderr = '';

    this.proc = spawn(process.execPath, [SERVER_PATH, `--data_dir=${dataDir}`], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        INBOX_ZERO_APP_HTML: appHtmlPath,
      },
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
      }, 8000);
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
    this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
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

test('inbox_zero_query_groups & inbox_zero_bulk_group_action over stdio with local HTTP endpoints and restart persistence', async (t) => {
  const tempRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'neon-bulk-test-'));
  const dataDir = path.join(tempRoot, 'data');
  const htmlPath = path.join(tempRoot, 'app.html');
  await fs.promises.writeFile(htmlPath, '<!doctype html><html><body>ok</body></html>', 'utf8');

  const receivedRequests = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk.toString('utf8');
    });
    req.on('end', () => {
      receivedRequests.push({
        method: req.method,
        url: req.url,
        contentType: req.headers['content-type'],
        body,
      });
      if (req.url === '/unsub-ok') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.url === '/unsub-captcha') {
        res.writeHead(403, { 'Content-Type': 'text/html' });
        res.end('<html><body><div>CAPTCHA required: verify you are human</div></body></html>');
        return;
      }
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await fs.promises.rm(tempRoot, { recursive: true, force: true });
  });

  const client1 = new StdioMcpClient(dataDir, htmlPath);
  try {
    await client1.request('initialize', { protocolVersion: '2025-03-26', capabilities: {} });
    client1.notify('notifications/initialized', {});

    // Verify app-only visibility for both new tools
    const toolsList = await client1.request('tools/list', {});
    const byName = new Map(toolsList.result.tools.map((tool) => [tool.name, tool]));
    assert.deepEqual(byName.get('inbox_zero_query_groups')?._meta?.ui?.visibility, ['app']);
    assert.deepEqual(byName.get('inbox_zero_bulk_group_action')?._meta?.ui?.visibility, ['app']);

    // Validate strict zero-dependency argument validation errors
    const badQuery = await client1.request('tools/call', {
      name: 'inbox_zero_query_groups',
      arguments: { groupBy: 'invalid_mode' },
    });
    assert.equal(badQuery.result.isError, true);

    const badAction = await client1.request('tools/call', {
      name: 'inbox_zero_bulk_group_action',
      arguments: { action: 'unsubscribe_selected', senderIds: [] },
    });
    assert.equal(badAction.result.isError, true);

    // Seed emailGroups and autoUnsubscribeQueue
    const syncRes = await client1.request('tools/call', {
      name: 'inbox_zero_sync_run',
      arguments: {
        emailGroups: [
          {
            id: 'sales_promo',
            label: 'Sales & Promos',
            category: 'sales_promo',
            messageCount: 45,
            senderCount: 4,
            gmailSearchUrl: 'https://mail.google.com/mail/u/0/#search/in%3Ainbox+category%3Apromotions',
            senders: [
              {
                id: 'sales_promo:offers@ok-shop.example',
                sender: 'OK Shop <offers@ok-shop.example>',
                senderEmail: 'offers@ok-shop.example',
                domain: 'ok-shop.example',
                messageCount: 25,
                unsubscribeMethod: 'rfc8058',
                unsubscribeUrl: `${baseUrl}/unsub-ok`,
                mailtoUrl: 'mailto:optout@ok-shop.example',
                gmailSearchUrl: 'https://mail.google.com/mail/u/0/#search/in%3Ainbox+from%3Aoffers%40ok-shop.example',
                latestThreadUrl: 'https://mail.google.com/mail/u/0/#inbox/thr_ok_1',
                sampleSubject: 'Flash deal 40% off',
                decisionConfidence: 0.96,
                decisionSource: 'gemini-decision-1',
              },
              {
                id: 'sales_promo:deals@captcha-mart.example',
                sender: 'Captcha Mart <deals@captcha-mart.example>',
                senderEmail: 'deals@captcha-mart.example',
                domain: 'captcha-mart.example',
                messageCount: 12,
                unsubscribeMethod: 'rfc8058',
                unsubscribeUrl: `${baseUrl}/unsub-captcha`,
                mailtoUrl: 'mailto:support@captcha-mart.example?subject=unsub',
                gmailSearchUrl: 'https://mail.google.com/mail/u/0/#search/in%3Ainbox+from%3Adeals%40captcha-mart.example',
                sampleSubject: 'VIP member sale',
                decisionConfidence: 0.91,
                decisionSource: 'gemini-decision-1',
              },
              {
                id: 'sales_promo:digest@legacy-mail.example',
                sender: 'Legacy Digest <digest@legacy-mail.example>',
                senderEmail: 'digest@legacy-mail.example',
                domain: 'legacy-mail.example',
                messageCount: 3,
                unsubscribeMethod: 'mailto',
                unsubscribeUrl: 'mailto:unsubscribe@legacy-mail.example',
                gmailSearchUrl: 'https://mail.google.com/mail/u/0/#search/in%3Ainbox+from%3Adigest%40legacy-mail.example',
                sampleSubject: 'Weekly roundup',
              },
              {
                id: 'sales_promo:promo@keep-brand.example',
                sender: 'Keep Brand <promo@keep-brand.example>',
                senderEmail: 'promo@keep-brand.example',
                domain: 'keep-brand.example',
                messageCount: 5,
                unsubscribeMethod: 'web_form',
                unsubscribeUrl: 'https://keep-brand.example/preferences',
                gmailSearchUrl: 'https://mail.google.com/mail/u/0/#search/in%3Ainbox+from%3Apromo%40keep-brand.example',
                sampleSubject: 'New spring collection',
              },
              {
                id: 'sales_promo:lowconf@uncertain-ai.example',
                sender: 'Uncertain AI <lowconf@uncertain-ai.example>',
                senderEmail: 'lowconf@uncertain-ai.example',
                domain: 'uncertain-ai.example',
                messageCount: 4,
                unsubscribeMethod: 'rfc8058',
                unsubscribeUrl: `${baseUrl}/unsub-ok`,
                gmailSearchUrl: 'https://mail.google.com/mail/u/0/#search/in%3Ainbox+from%3Alowconf%40uncertain-ai.example',
                sampleSubject: 'Maybe promo or receipt',
                decisionConfidence: 0.7,
                decisionSource: 'gemini-decision-1',
              },
            ],
          },
          {
            id: 'cold_sales',
            label: 'Cold Sales Outreach',
            category: 'cold_sales',
            messageCount: 2,
            senderCount: 1,
            gmailSearchUrl: 'https://mail.google.com/mail/u/0/#search/in%3Ainbox+category%3Aprimary',
            senders: [
              {
                id: 'cold_sales:sdr@outbound-ai.example',
                sender: 'Casey SDR <sdr@outbound-ai.example>',
                senderEmail: 'sdr@outbound-ai.example',
                domain: 'outbound-ai.example',
                messageCount: 2,
                unsubscribeMethod: 'none',
                gmailSearchUrl: 'https://mail.google.com/mail/u/0/#search/in%3Ainbox+from%3Asdr%40outbound-ai.example',
                sampleSubject: 'Quick 15 min chat about pipeline?',
              },
            ],
          },
          {
            id: 'actionable_todo',
            label: 'Actionable To-Dos',
            category: 'actionable_todo',
            messageCount: 6,
            senderCount: 2,
            gmailSearchUrl: 'https://mail.google.com/mail/u/0/#search/in%3Ainbox+category%3Aprimary',
            senders: [
              {
                id: 'actionable_todo:alex@partner-co.example',
                sender: 'Alex Rivera <alex@partner-co.example>',
                senderEmail: 'alex@partner-co.example',
                domain: 'partner-co.example',
                messageCount: 4,
                unsubscribeMethod: 'protected_keep',
                gmailSearchUrl: 'https://mail.google.com/mail/u/0/#search/in%3Ainbox+from%3Aalex%40partner-co.example',
                latestThreadUrl: 'https://mail.google.com/mail/u/0/#inbox/thr_alex_99',
                sampleSubject: 'Need sign-off on Q2 launch plan',
                decisionConfidence: 0.94,
                decisionSource: 'gemini-decision-1',
              },
              {
                id: 'actionable_todo:ops@vendor-co.example',
                sender: 'Ops Team <ops@vendor-co.example>',
                senderEmail: 'ops@vendor-co.example',
                domain: 'vendor-co.example',
                messageCount: 2,
                unsubscribeMethod: 'none',
                gmailSearchUrl: 'https://mail.google.com/mail/u/0/#search/in%3Ainbox+from%3Aops%40vendor-co.example',
                sampleSubject: 'Contract renewal question',
              },
            ],
          },
        ],
        autoUnsubscribeQueue: [
          {
            id: 'sales_promo:offers@ok-shop.example',
            sender: 'OK Shop <offers@ok-shop.example>',
            domain: 'ok-shop.example',
            messageCount: 25,
            method: 'rfc8058',
            unsubscribeUrl: `${baseUrl}/unsub-ok`,
            mailtoUrl: 'mailto:optout@ok-shop.example',
            gmailUrl: 'https://mail.google.com/mail/u/0/#search/in%3Ainbox+from%3Aoffers%40ok-shop.example',
          },
          {
            id: 'auto_keep-brand',
            sender: 'Keep Brand <promo@keep-brand.example>',
            domain: 'keep-brand.example',
            messageCount: 5,
            method: 'rfc8058',
            unsubscribeUrl: `${baseUrl}/unsub-ok`,
          },
        ],
        manualUnsubscribeQueue: [
          {
            id: 'man_keep_1',
            sender: 'Keep Brand <promo@keep-brand.example>',
            domain: 'keep-brand.example',
            messageCount: 5,
            unsubscribeUrl: 'https://keep-brand.example/preferences',
            method: 'web_form',
            status: 'pending',
          },
        ],
      },
    });
    assert.equal(syncRes.result.isError, undefined);

    // 1. Test inbox_zero_query_groups across all 4 groupBy modes
    const qCategory = await client1.request('tools/call', {
      name: 'inbox_zero_query_groups',
      arguments: { groupBy: 'category' },
    });
    assert.equal(qCategory.result.isError, undefined);
    const catData = qCategory.result.structuredContent;
    assert.equal(catData.totalSenders, 8);
    assert.equal(catData.totalMessages, 57);
    assert.equal(catData.groups.length, 3);

    const qVolume = await client1.request('tools/call', {
      name: 'inbox_zero_query_groups',
      arguments: { groupBy: 'volume' },
    });
    const volLabels = qVolume.result.structuredContent.groups.map((g) => g.id);
    assert.deepEqual(volLabels, ['top_20plus', 'medium_5_to_19', 'low_1_to_4']);

    const qMethod = await client1.request('tools/call', {
      name: 'inbox_zero_query_groups',
      arguments: { groupBy: 'unsub_method' },
    });
    const methodIds = qMethod.result.structuredContent.groups.map((g) => g.id);
    assert.ok(methodIds.includes('rfc8058'));
    assert.ok(methodIds.includes('manual_unsub'));
    assert.ok(methodIds.includes('protected_keep'));
    assert.ok(methodIds.includes('no_unsub_header'));

    const qConf = await client1.request('tools/call', {
      name: 'inbox_zero_query_groups',
      arguments: { groupBy: 'confidence' },
    });
    const confIds = qConf.result.structuredContent.groups.map((g) => g.id);
    assert.deepEqual(confIds, ['high_confidence', 'low_confidence', 'deterministic']);

    // Test minMessages + filter + pagination
    const qMin5 = await client1.request('tools/call', {
      name: 'inbox_zero_query_groups',
      arguments: { groupBy: 'volume', minMessages: 5 },
    });
    assert.equal(qMin5.result.structuredContent.totalSenders, 3);
    assert.equal(qMin5.result.structuredContent.totalMessages, 42);

    const qFilter = await client1.request('tools/call', {
      name: 'inbox_zero_query_groups',
      arguments: { filter: 'CAPTCHA' },
    });
    assert.equal(qFilter.result.structuredContent.totalSenders, 1);
    assert.equal(qFilter.result.structuredContent.groups[0].senders[0].domain, 'captcha-mart.example');

    const qPaged = await client1.request('tools/call', {
      name: 'inbox_zero_query_groups',
      arguments: { groupBy: 'category', offset: 2, limit: 2 },
    });
    const pagedData = qPaged.result.structuredContent;
    assert.equal(pagedData.totalSenders, 8);
    assert.equal(pagedData.offset, 2);
    assert.equal(pagedData.limit, 2);
    assert.equal(pagedData.summary.returnedSenders, 2);
    assert.equal(pagedData.summary.hasMore, true);
    assert.ok(Buffer.byteLength(JSON.stringify(qPaged.result), 'utf8') < 250 * 1024);

    // 2. Test inbox_zero_bulk_group_action: unsubscribe_selected (by id, senderEmail, domain)
    const unsubRes = await client1.request('tools/call', {
      name: 'inbox_zero_bulk_group_action',
      arguments: {
        action: 'unsubscribe_selected',
        senderIds: [
          'sales_promo:offers@ok-shop.example', // by id -> 200 OK
          'deals@captcha-mart.example',        // by senderEmail -> 403/CAPTCHA fallback
          'legacy-mail.example',               // by domain -> mailto non-RFC8058 fallback
        ],
      },
    });
    assert.equal(unsubRes.result.isError, undefined);
    const unsubPayload = unsubRes.result.structuredContent;
    assert.equal(unsubPayload.action, 'unsubscribe_selected');
    assert.equal(unsubPayload.processedCount, 3);
    assert.equal(unsubPayload.succeededCount, 1);
    assert.equal(unsubPayload.fallbackCount, 2);

    // Verify HTTP POST requests hit local server with RFC 8058 body
    assert.equal(receivedRequests.length, 2);
    for (const req of receivedRequests) {
      assert.equal(req.method, 'POST');
      assert.equal(req.body, 'List-Unsubscribe=One-Click');
    }

    // Verify autoUnsubscribed, autoUnsubscribeQueue, and manualUnsubscribeQueue (preserving mailtoUrl & gmailUrl)
    assert.equal(unsubPayload.state.autoUnsubscribed.length, 1);
    assert.equal(unsubPayload.state.autoUnsubscribed[0].domain, 'ok-shop.example');
    assert.ok(
      !unsubPayload.state.autoUnsubscribeQueue.some((i) => i.domain === 'ok-shop.example'),
      'processed sender removed from autoUnsubscribeQueue',
    );

    const captchaManual = unsubPayload.state.manualUnsubscribeQueue.find(
      (i) => i.domain === 'captcha-mart.example',
    );
    assert.ok(captchaManual, '403/CAPTCHA routed to manualUnsubscribeQueue');
    assert.equal(captchaManual.status, 'pending');
    assert.equal(captchaManual.mailtoUrl, 'mailto:support@captcha-mart.example?subject=unsub');
    assert.equal(
      captchaManual.gmailUrl,
      'https://mail.google.com/mail/u/0/#search/in%3Ainbox+from%3Adeals%40captcha-mart.example',
    );

    const mailtoManual = unsubPayload.state.manualUnsubscribeQueue.find(
      (i) => i.domain === 'legacy-mail.example',
    );
    assert.ok(mailtoManual, 'mailto sender routed to manualUnsubscribeQueue');
    assert.equal(mailtoManual.mailtoUrl, 'mailto:unsubscribe@legacy-mail.example');
    assert.equal(
      mailtoManual.gmailUrl,
      'https://mail.google.com/mail/u/0/#search/in%3Ainbox+from%3Adigest%40legacy-mail.example',
    );

    // 3. Test inbox_zero_bulk_group_action: whitelist_selected
    const whitelistRes = await client1.request('tools/call', {
      name: 'inbox_zero_bulk_group_action',
      arguments: {
        action: 'whitelist_selected',
        senderIds: ['sales_promo:promo@keep-brand.example'],
      },
    });
    assert.equal(whitelistRes.result.isError, undefined);
    const wlPayload = whitelistRes.result.structuredContent;
    assert.equal(wlPayload.action, 'whitelist_selected');
    assert.equal(wlPayload.processedCount, 1);
    assert.ok(wlPayload.profile.whitelistDomains.includes('keep-brand.example'));
    assert.ok(!wlPayload.state.autoUnsubscribeQueue.some((i) => i.domain === 'keep-brand.example'));
    const updatedMan = wlPayload.state.manualUnsubscribeQueue.find((i) => i.id === 'man_keep_1');
    assert.equal(updatedMan.status, 'whitelisted');

    // 4. Test inbox_zero_bulk_group_action: promote_todo
    const todoRes = await client1.request('tools/call', {
      name: 'inbox_zero_bulk_group_action',
      arguments: {
        action: 'promote_todo',
        senderIds: ['actionable_todo:alex@partner-co.example', 'ops@vendor-co.example'],
      },
    });
    assert.equal(todoRes.result.isError, undefined);
    const todoPayload = todoRes.result.structuredContent;
    assert.equal(todoPayload.action, 'promote_todo');
    assert.equal(todoPayload.processedCount, 2);
    assert.equal(todoPayload.state.todos.length, 2);

    const alexTodo = todoPayload.state.todos.find((td) => td.domain === 'partner-co.example');
    assert.equal(alexTodo.priority, 'P1');
    assert.equal(alexTodo.status, 'open');
    assert.equal(alexTodo.threadUrl, 'https://mail.google.com/mail/u/0/#inbox/thr_alex_99');

    const vendorTodo = todoPayload.state.todos.find((td) => td.domain === 'vendor-co.example');
    assert.equal(vendorTodo.priority, 'P1');
    assert.equal(vendorTodo.status, 'open');
    assert.equal(
      vendorTodo.threadUrl,
      'https://mail.google.com/mail/u/0/#search/in%3Ainbox+from%3Aops%40vendor-co.example',
    );

    // Calling promote_todo again merges rather than duplicating
    const todoRes2 = await client1.request('tools/call', {
      name: 'inbox_zero_bulk_group_action',
      arguments: {
        action: 'promote_todo',
        senderIds: ['alex@partner-co.example'],
      },
    });
    assert.equal(todoRes2.result.structuredContent.state.todos.length, 2);

    // 5. Protected/whitelisted/low-confidence (<0.85) senders are safely skipped by unsubscribe_selected (never POSTed)
    const reqCountBefore = receivedRequests.length;
    const autoCountBefore = todoRes2.result.structuredContent.state.autoUnsubscribed.length;
    const protectedUnsub = await client1.request('tools/call', {
      name: 'inbox_zero_bulk_group_action',
      arguments: {
        action: 'unsubscribe_selected',
        senderIds: [
          'actionable_todo:alex@partner-co.example',
          'keep-brand.example',
          'sales_promo:lowconf@uncertain-ai.example',
        ],
      },
    });
    assert.equal(protectedUnsub.result.isError, undefined);
    assert.equal(protectedUnsub.result.structuredContent.processedCount, 0);
    assert.equal(protectedUnsub.result.structuredContent.succeededCount, 0);
    assert.equal(protectedUnsub.result.structuredContent.state.autoUnsubscribed.length, autoCountBefore);
    assert.ok(
      !protectedUnsub.result.structuredContent.state.autoUnsubscribed.some(
        (i) => i.domain === 'uncertain-ai.example',
      ),
    );
    assert.equal(receivedRequests.length, reqCountBefore);
  } finally {
    await client1.close();
  }

  // 5. Restart MCP server and verify disk persistence + ledger.jsonl entries
  const client2 = new StdioMcpClient(dataDir, htmlPath);
  try {
    await client2.request('initialize', { protocolVersion: '2025-03-26', capabilities: {} });
    client2.notify('notifications/initialized', {});

    const persisted = await client2.request('tools/call', {
      name: 'inbox_zero_get_state',
      arguments: {},
    });
    const { profile, state } = persisted.result.structuredContent;
    assert.deepEqual(profile.whitelistDomains, ['keep-brand.example']);
    assert.equal(state.autoUnsubscribed.length, 1);
    assert.equal(state.autoUnsubscribeQueue.length, 0);
    assert.equal(state.manualUnsubscribeQueue.find((i) => i.domain === 'captcha-mart.example').status, 'pending');
    assert.equal(state.manualUnsubscribeQueue.find((i) => i.id === 'man_keep_1').status, 'whitelisted');
    assert.equal(state.todos.length, 2);

    const ledgerText = await fs.promises.readFile(path.join(dataDir, 'ledger.jsonl'), 'utf8');
    const entries = ledgerText
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    const bulkActions = entries.filter((e) => e.type === 'bulk_group_action').map((e) => e.action);
    assert.ok(bulkActions.includes('unsubscribe_selected'));
    assert.ok(bulkActions.includes('whitelist_selected'));
    assert.ok(bulkActions.includes('promote_todo'));
  } finally {
    await client2.close();
  }
});

test('archive-gmail.mjs supports --senders and --senders-file with 200-ID batch-modify chunks and --approved guard', async (t) => {
  const tempRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'neon-archive-test-'));
  const binDir = path.join(tempRoot, 'bin');
  const dataDir = path.join(tempRoot, 'data');
  const logPath = path.join(tempRoot, 'gmail-calls.jsonl');
  await fs.promises.mkdir(binDir, { recursive: true });
  await fs.promises.mkdir(dataDir, { recursive: true });

  t.after(async () => {
    await fs.promises.rm(tempRoot, { recursive: true, force: true });
  });

  // Create a mock `gmail` executable on PATH
  const mockGmailPath = path.join(binDir, 'gmail');
  const mockScript = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify(args) + '\\n');
if (args[0] === 'readonly' && args[1] === 'search') {
  const ids = Array.from({ length: 250 }, (_, i) => ({ id: 'msg_' + (i + 1) }));
  process.stdout.write(JSON.stringify(ids));
} else if (args[0] === 'mutate' && args[1] === 'batch-modify') {
  process.stdout.write(JSON.stringify({ ok: true }));
}
`;
  await fs.promises.writeFile(mockGmailPath, mockScript, { mode: 0o755 });

  // Unit-check arg & file parsing helpers
  const sendersJsonPath = path.join(tempRoot, 'senders.json');
  await fs.promises.writeFile(
    sendersJsonPath,
    JSON.stringify(['a@x.com', { senderEmail: 'b@y.com' }, { domain: 'z.org' }]),
    'utf8',
  );
  const sendersTxtPath = path.join(tempRoot, 'senders.txt');
  await fs.promises.writeFile(sendersTxtPath, '# comment\nc@w.com\nd@v.com\n', 'utf8');

  assert.deepEqual(loadSendersList({ senders: 'a@x.com, b@y.com', sendersFile: sendersJsonPath }), [
    'a@x.com',
    'b@y.com',
    '@z.org',
  ]);
  assert.deepEqual(loadSendersList({ sendersFile: sendersTxtPath }), ['c@w.com', 'd@v.com']);
  assert.deepEqual(buildSenderQueries(['a@x.com', 'b@y.com']), ['in:inbox (from:a@x.com OR from:b@y.com)']);
  assert.equal(parseArgs(['--senders', 'a@x.com,b@y.com', '--approved']).senders, 'a@x.com,b@y.com');

  // Refuses without --approved
  assert.throws(() => {
    execFileSync(process.execPath, [ARCHIVE_SCRIPT_PATH, '--senders', 'a@x.com,b@y.com', '--data_dir', dataDir], {
      env: { ...process.env, PATH: `${binDir}:${process.env.PATH}` },
      stdio: 'pipe',
    });
  });

  // Executes with --senders-file + --approved, chunking 250 IDs into 200 + 50 batch-modify calls
  const out = execFileSync(
    process.execPath,
    [ARCHIVE_SCRIPT_PATH, '--senders-file', sendersJsonPath, '--data_dir', dataDir, '--approved'],
    {
      env: { ...process.env, PATH: `${binDir}:${process.env.PATH}` },
      encoding: 'utf8',
    },
  );
  const parsedOut = JSON.parse(out.trim());
  assert.equal(parsedOut.ok, true);
  assert.equal(parsedOut.archivedCount, 250);
  assert.equal(parsedOut.sendersCount, 3);

  const calls = (await fs.promises.readFile(logPath, 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const modifyCalls = calls.filter((c) => c[0] === 'mutate' && c[1] === 'batch-modify');
  assert.equal(modifyCalls.length, 2);
  assert.equal(modifyCalls[0][2].split(',').length, 200);
  assert.equal(modifyCalls[1][2].split(',').length, 50);
  assert.equal(modifyCalls[0][3], '--remove-labels');
  assert.equal(modifyCalls[0][4], 'INBOX');

  const ledger = (await fs.promises.readFile(path.join(dataDir, 'ledger.jsonl'), 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const batchEntry = ledger.find((e) => e.type === 'batch_archive');
  assert.ok(batchEntry);
  assert.equal(batchEntry.archivedCount, 250);
  assert.equal(batchEntry.sendersCount, 3);
});
