import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { resolveDataDir } from '../server/store.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const SERVER_PATH = path.join(REPO_ROOT, 'server', 'mcp-server.mjs');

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

test('MCP server stdio lifecycle, tools, app-only visibility, exports, and restart persistence', async (t) => {
  const tempRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'neon-inbox-zero-test-'));
  const dataDir = path.join(tempRoot, 'data');
  const htmlPath = path.join(tempRoot, 'app.html');
  const expectedHtml = '<!doctype html><html><body><div id="app">Inbox Zero</div></body></html>\n';
  await fs.promises.writeFile(htmlPath, expectedHtml, 'utf8');

  t.after(async () => {
    await fs.promises.rm(tempRoot, { recursive: true, force: true });
  });

  const client1 = new StdioMcpClient(dataDir, htmlPath);
  try {
    // 1. initialize + notifications/initialized + ping
    const initRes = await client1.request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'test-harness', version: '1.0.0' },
    });
    assert.equal(initRes.error, undefined);
    assert.deepEqual(initRes.result.capabilities, { tools: {}, resources: {} });
    assert.equal(initRes.result.serverInfo.name, 'neon-inbox-zero');

    client1.notify('notifications/initialized', {});
    const pingRes = await client1.request('ping', {});
    assert.deepEqual(pingRes.result, {});

    // 2. resources/list & resources/read
    const resList = await client1.request('resources/list', {});
    const uiResource = resList.result.resources.find((r) => r.uri === 'ui://inbox-zero/app.html');
    assert.ok(uiResource, 'ui://inbox-zero/app.html should be listed');
    assert.equal(uiResource.mimeType, 'text/html;profile=mcp-app');
    assert.equal(uiResource._meta?.ui?.prefersBorder, false);

    const resRead = await client1.request('resources/read', { uri: 'ui://inbox-zero/app.html' });
    assert.equal(resRead.result.contents.length, 1);
    assert.equal(resRead.result.contents[0].mimeType, 'text/html;profile=mcp-app');
    assert.equal(resRead.result.contents[0].text, expectedHtml);
    assert.equal(resRead.result.contents[0]._meta?.ui?.prefersBorder, false);

    // 3. tools/list metadata verification
    const toolsRes = await client1.request('tools/list', {});
    const byName = new Map(toolsRes.result.tools.map((tool) => [tool.name, tool]));

    const openTool = byName.get('open_inbox_zero');
    assert.ok(openTool);
    assert.equal(openTool._meta?.ui?.resourceUri, 'ui://inbox-zero/app.html');
    assert.deepEqual(openTool._meta?.['com.google.antigravity/ui']?.entrypoints, [
      { type: 'aux_pane', title: 'Inbox Zero' },
      { type: 'global', title: 'Inbox Zero' },
    ]);

    assert.deepEqual(byName.get('inbox_zero_save_profile')?._meta?.ui?.visibility, ['app']);
    assert.deepEqual(byName.get('inbox_zero_update_unsubscribe')?._meta?.ui?.visibility, ['app']);
    assert.deepEqual(byName.get('inbox_zero_toggle_todo')?._meta?.ui?.visibility, ['app']);
    assert.deepEqual(byName.get('inbox_zero_get_state')?._meta?.ui?.visibility, ['app', 'model']);
    assert.deepEqual(byName.get('inbox_zero_export_todos')?._meta?.ui?.visibility, ['app', 'model']);
    assert.deepEqual(byName.get('inbox_zero_sync_run')?._meta?.ui?.visibility, ['model']);

    // 4. open_inbox_zero({}) before onboarding
    const openInitial = await client1.request('tools/call', {
      name: 'open_inbox_zero',
      arguments: {},
    });
    assert.ok(Array.isArray(openInitial.result.content) && openInitial.result.content[0].text.length > 0);
    assert.equal(openInitial.result.structuredContent.tab, 'setup');
    assert.equal(openInitial.result.structuredContent.profile.completedAt, null);

    // 5. inbox_zero_save_profile persists profile.json with completedAt
    const saveRes = await client1.request('tools/call', {
      name: 'inbox_zero_save_profile',
      arguments: {
        emailAddress: 'evangrenda@gmail.com',
        aggressiveness: 'ruthless',
        vipSenders: ['mom@grenda.ai'],
        vipDomains: ['grenda.ai'],
        keepCategories: ['receipts', 'travel', 'security', 'banking'],
        archiveBehavior: 'archive_after_confirm',
      },
    });
    assert.equal(saveRes.result.isError, undefined);
    const savedProfile = saveRes.result.structuredContent.profile;
    assert.equal(savedProfile.emailAddress, 'evangrenda@gmail.com');
    assert.ok(typeof savedProfile.completedAt === 'string' && savedProfile.completedAt.length > 0);

    // 6. inbox_zero_sync_run rejects unsafe javascript: URLs
    const unsafeSyncRes = await client1.request('tools/call', {
      name: 'inbox_zero_sync_run',
      arguments: {
        manualUnsubscribeQueue: [
          {
            id: 'bad_1',
            sender: 'Evil <evil@bad.example>',
            domain: 'bad.example',
            unsubscribeUrl: 'javascript:alert(1)',
          },
        ],
      },
    });
    assert.equal(unsafeSyncRes.result.isError, true);

    // Valid inbox_zero_sync_run
    const syncRes = await client1.request('tools/call', {
      name: 'inbox_zero_sync_run',
      arguments: {
        autoUnsubscribed: [
          {
            id: 'msg_001',
            sender: 'Deals Team <offers@megagear-shop.example>',
            domain: 'megagear-shop.example',
            method: 'rfc8058',
          },
        ],
        manualUnsubscribeQueue: [
          {
            id: 'man_001',
            sender: 'Growth Club <marketing@cloudscale-saas.example>',
            domain: 'cloudscale-saas.example',
            messageCount: 3,
            unsubscribeUrl: 'https://cloudscale-saas.example/preferences?user=42',
            method: 'web_form',
            failureReason: 'Requires web preference form',
          },
          {
            id: 'man_002',
            sender: 'Legacy Newsletter <digest@oldschool-retail.example>',
            domain: 'oldschool-retail.example',
            messageCount: 1,
            unsubscribeUrl: 'mailto:optout@oldschool-retail.example?subject=Unsubscribe',
            method: 'mailto',
            failureReason: 'Mailto-only unsubscribe',
          },
        ],
        todos: [
          {
            id: 'todo_001',
            title: 'Review Friday demo deck',
            sender: 'Jordan Lee <jordan@partner-studio.example>',
            priority: 'P0',
            bucket: 'P0 Today',
            summary: 'Confirm launch timing before 3pm PT',
          },
          {
            id: 'todo_002',
            title: 'Confirm airport pickup',
            sender: 'VIP Family <mom@grenda.ai>',
            priority: 'P1',
            bucket: 'P1 This Week',
          },
        ],
        archiveManifest: ['msg_001'],
        stats: { scannedCount: 7 },
      },
    });
    assert.equal(syncRes.result.isError, undefined);
    const syncedState = syncRes.result.structuredContent.state;
    assert.equal(syncedState.stats.scannedCount, 7);
    assert.equal(syncedState.stats.manualPendingCount, 2);
    assert.equal(syncedState.stats.todosOpenCount, 2);

    // 7. inbox_zero_update_unsubscribe (done + whitelisted -> updates profile.whitelistDomains)
    const doneUnsubRes = await client1.request('tools/call', {
      name: 'inbox_zero_update_unsubscribe',
      arguments: { id: 'man_001', status: 'done' },
    });
    assert.equal(doneUnsubRes.result.isError, undefined);
    assert.equal(doneUnsubRes.result.structuredContent.item.status, 'done');
    assert.equal(doneUnsubRes.result.structuredContent.state.stats.manualPendingCount, 1);
    assert.equal(doneUnsubRes.result.structuredContent.state.stats.manualDoneCount, 1);

    const whitelistRes = await client1.request('tools/call', {
      name: 'inbox_zero_update_unsubscribe',
      arguments: { id: 'man_002', status: 'whitelisted' },
    });
    assert.equal(whitelistRes.result.isError, undefined);
    assert.deepEqual(whitelistRes.result.structuredContent.profile.whitelistDomains, [
      'oldschool-retail.example',
    ]);
    assert.equal(whitelistRes.result.structuredContent.state.stats.manualPendingCount, 0);

    // 8. inbox_zero_toggle_todo
    const toggleRes = await client1.request('tools/call', {
      name: 'inbox_zero_toggle_todo',
      arguments: { id: 'todo_001', status: 'done' },
    });
    assert.equal(toggleRes.result.isError, undefined);
    assert.equal(toggleRes.result.structuredContent.item.status, 'done');
    assert.equal(toggleRes.result.structuredContent.state.stats.todosOpenCount, 1);
    assert.equal(toggleRes.result.structuredContent.state.stats.todosDoneCount, 1);

    // 9. inbox_zero_export_todos writes TODOS.md cleanly
    const exportRes = await client1.request('tools/call', {
      name: 'inbox_zero_export_todos',
      arguments: {},
    });
    assert.equal(exportRes.result.isError, undefined);
    const exportedTodosPath = exportRes.result.structuredContent.todosPath;
    assert.ok(exportedTodosPath.startsWith(path.join(dataDir, 'exports')));
    const todosMd = await fs.promises.readFile(exportedTodosPath, 'utf8');
    assert.match(todosMd, /P0 Today/);
    assert.match(todosMd, /- \[x\] Review Friday demo deck/);
    assert.match(todosMd, /- \[ \] Confirm airport pickup/);
  } finally {
    await client1.close();
  }

  // 10. Restart server pointing to same --data_dir and verify disk persistence
  const client2 = new StdioMcpClient(dataDir, htmlPath);
  try {
    await client2.request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'test-harness-restart', version: '1.0.0' },
    });
    client2.notify('notifications/initialized', {});

    const getStateRes = await client2.request('tools/call', {
      name: 'inbox_zero_get_state',
      arguments: {},
    });
    const { profile, state } = getStateRes.result.structuredContent;
    assert.equal(profile.emailAddress, 'evangrenda@gmail.com');
    assert.ok(profile.completedAt);
    assert.deepEqual(profile.whitelistDomains, ['oldschool-retail.example']);
    assert.equal(state.manualUnsubscribeQueue.find((i) => i.id === 'man_001').status, 'done');
    assert.equal(state.manualUnsubscribeQueue.find((i) => i.id === 'man_002').status, 'whitelisted');
    assert.equal(state.todos.find((i) => i.id === 'todo_001').status, 'done');
    assert.equal(state.todos.find((i) => i.id === 'todo_002').status, 'open');

    const openAfterRestart = await client2.request('tools/call', {
      name: 'open_inbox_zero',
      arguments: {},
    });
    assert.equal(openAfterRestart.result.structuredContent.tab, 'todos');

    const ledgerText = await fs.promises.readFile(path.join(dataDir, 'ledger.jsonl'), 'utf8');
    const ledgerEntries = ledgerText
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    const types = ledgerEntries.map((e) => e.type);
    assert.ok(types.includes('save_profile'));
    assert.ok(types.includes('sync_run'));
    assert.ok(types.includes('update_unsubscribe'));
    assert.ok(types.includes('toggle_todo'));
    assert.ok(types.includes('export_todos'));
  } finally {
    await client2.close();
  }
});

test('resolveDataDir handles CLI flags, PLUGIN_DATA fallback, and home fallback', () => {
  assert.equal(resolveDataDir(['--data_dir=/tmp/custom-dir'], {}), path.resolve('/tmp/custom-dir'));
  assert.equal(resolveDataDir(['--data_dir', '/tmp/split-dir'], {}), path.resolve('/tmp/split-dir'));
  assert.equal(
    resolveDataDir(['--data_dir=${PLUGIN_DATA}'], { PLUGIN_DATA: '/tmp/plugin-data' }),
    path.resolve('/tmp/plugin-data'),
  );
  assert.equal(resolveDataDir([], {}), path.join(os.homedir(), '.neon-inbox-zero'));
});

test('MCP server handles empty export without faking data, explicit tab selection, and error cases', async (t) => {
  const tempRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'neon-inbox-zero-edge-'));
  const dataDir = path.join(tempRoot, 'data');
  const htmlPath = path.join(tempRoot, 'app.html');
  await fs.promises.writeFile(htmlPath, '<html><body>test</body></html>', 'utf8');

  t.after(async () => {
    await fs.promises.rm(tempRoot, { recursive: true, force: true });
  });

  const client = new StdioMcpClient(dataDir, htmlPath);
  try {
    await client.request('initialize', { protocolVersion: '2025-03-26', capabilities: {} });
    client.notify('notifications/initialized', {});

    // Empty export writes clean placeholder with zero faked todos
    const emptyExport = await client.request('tools/call', {
      name: 'inbox_zero_export_todos',
      arguments: {},
    });
    assert.equal(emptyExport.result.isError, undefined);
    const md = await fs.promises.readFile(emptyExport.result.structuredContent.todosPath, 'utf8');
    assert.match(md, /No To-Do items recorded yet/);

    // Missing unsubscribe/todo ID returns isError: true
    const missingUnsub = await client.request('tools/call', {
      name: 'inbox_zero_update_unsubscribe',
      arguments: { id: 'nonexistent', status: 'done' },
    });
    assert.equal(missingUnsub.result.isError, true);

    const missingTodo = await client.request('tools/call', {
      name: 'inbox_zero_toggle_todo',
      arguments: { id: 'nonexistent', status: 'snoozed' },
    });
    assert.equal(missingTodo.result.isError, true);

    // Save profile tolerates spread profile fields (version, completedAt: null)
    const saveRes = await client.request('tools/call', {
      name: 'inbox_zero_save_profile',
      arguments: {
        version: 1,
        completedAt: null,
        emailAddress: 'user@example.com',
        aggressiveness: 'balanced',
      },
    });
    assert.equal(saveRes.result.isError, undefined);
    assert.ok(saveRes.result.structuredContent.profile.completedAt);

    // Sync with pending manual unsubscribes -> open_inbox_zero({}) focuses 'unsubscribes'
    await client.request('tools/call', {
      name: 'inbox_zero_sync_run',
      arguments: {
        manualUnsubscribeQueue: [
          { id: 'm1', sender: 'Promo <p@promo.example>', domain: 'promo.example' },
        ],
      },
    });
    const openAuto = await client.request('tools/call', {
      name: 'open_inbox_zero',
      arguments: {},
    });
    assert.equal(openAuto.result.structuredContent.tab, 'unsubscribes');

    const openExplicit = await client.request('tools/call', {
      name: 'open_inbox_zero',
      arguments: { tab: 'setup' },
    });
    assert.equal(openExplicit.result.structuredContent.tab, 'setup');

    const blockRes = await client.request('tools/call', {
      name: 'inbox_zero_update_unsubscribe',
      arguments: { id: 'm1', status: 'block_requested' },
    });
    assert.equal(blockRes.result.structuredContent.item.status, 'block_requested');
  } finally {
    await client.close();
  }
});
