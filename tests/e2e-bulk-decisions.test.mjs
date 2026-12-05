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
import { enrichClassifiedWithDecisions } from '../scripts/scan-all-gmail.mjs';
import { buildEmailGroups, classifyInbox } from '../src/classifier/index.mjs';
import { groupSendersByMode } from '../src/classifier/groups.mjs';
import { classifyWithDecisions } from '../src/classifier/decisions.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const SERVER_PATH = path.join(REPO_ROOT, 'server', 'mcp-server.mjs');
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

/**
 * Generates 524 synthetic messages across exactly 50 unique senders covering
 * high-volume RFC 8058 promos, 403/CAPTCHA fallback, AI-promoted sales,
 * low-confidence (<0.85) needs_review holds, noreply@ Luma inquiries,
 * VIP/receipt/banking protected senders, web_form/mailto, cold_sales, and human todos.
 */
function buildSynthetic500Inbox() {
  const messages = [];
  let seq = 0;

  const pushBatch = (count, makeMsg) => {
    for (let i = 0; i < count; i += 1) {
      seq += 1;
      const ts = new Date(Date.UTC(2026, 11, 1, 12, 0, 0) - seq * 60_000).toISOString();
      messages.push(makeMsg(i, seq, ts));
    }
  };

  // 1-8: 8 high-volume RFC 8058 promo senders (25 msgs each = 200) -> /unsub-ok
  for (let s = 1; s <= 8; s += 1) {
    const email = `offers${s}@promo-ok-${s}.example`;
    pushBatch(25, (i, idNum, date) => ({
      id: `msg_ok_${s}_${i}`,
      threadId: `thr_ok_${s}_${i}`,
      from: `Promo Brand ${s} <${email}>`,
      subject: `Flash Sale ${s} #${i + 1} — 40% off Pro plans`,
      date,
      labels: ['INBOX', 'CATEGORY_PROMOTIONS'],
      headers: {
        'List-Unsubscribe': `<https://promo-ok-${s}.example/unsub-ok?s=${s}>, <mailto:unsub-${s}@promo-ok-${s}.example>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
      snippet: `Save 40% off with code SAVE40 before midnight. Special offer #${idNum}.`,
    }));
  }

  // 9: 1 high-volume RFC 8058 promo sender (22 msgs) -> /unsub-captcha (403 + mailto fallback)
  pushBatch(22, (i, _idNum, date) => ({
    id: `msg_captcha_${i}`,
    threadId: `thr_captcha_${i}`,
    from: 'Captcha Deals <blocked@promo-captcha.example>',
    subject: `Exclusive Member Deal #${i + 1} — 35% off`,
    date,
    labels: ['INBOX', 'CATEGORY_PROMOTIONS'],
    headers: {
      'List-Unsubscribe': `<https://promo-captcha.example/unsub-captcha>, <mailto:unsub-help@promo-captcha.example>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
    snippet: 'Claim your discount today with promo code CAPTCHA35.',
  }));

  // 10-13: 4 ambiguous needs_review senders in Stage-1 (15 msgs each = 60) -> promoted by Decisions (>=0.92 & >=0.85)
  for (let s = 1; s <= 4; s += 1) {
    const email = `partner${s}@ambig-promo-${s}.example`;
    pushBatch(15, (i, _idNum, date) => ({
      id: `msg_ai_promo_${s}_${i}`,
      threadId: `thr_ai_promo_${s}_${i}`,
      from: `Growth Studio ${s} <${email}>`,
      subject: `Spring workspace update #${i + 1}`,
      date,
      labels: ['INBOX'],
      headers: {
        'List-Unsubscribe': `<https://ambig-promo-${s}.example/unsub-ok?ai=${s}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
      // Conflicting signal (List-Unsubscribe + direct request without promo keywords) -> Stage-1 needs_review
      snippet: `Please review our Q4 platform rollout and partner benefits package #${i + 1}.`,
    }));
  }

  // 14-16: 3 ambiguous needs_review senders (10 msgs each = 30) -> Decisions <0.85 confidence -> held in needs_review
  for (let s = 1; s <= 3; s += 1) {
    const email = `uncertain${s}@lowconf-hold-${s}.example`;
    pushBatch(10, (i, _idNum, date) => ({
      id: `msg_lowconf_${s}_${i}`,
      threadId: `thr_lowconf_${s}_${i}`,
      from: `Uncertain Digest ${s} <${email}>`,
      subject: `Community briefing & product note #${i + 1}`,
      date,
      labels: ['INBOX'],
      headers: {
        'List-Unsubscribe': `<https://lowconf-hold-${s}.example/unsub-protected?low=${s}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
      snippet: `Please check the community roundup and let me know your thoughts on note #${i + 1}.`,
    }));
  }

  // 17: 1 noreply@ Luma attendee inquiry (6 msgs) -> Stage-1 fyi_automated -> Decisions promotes to actionable_todo
  pushBatch(6, (i, _idNum, date) => ({
    id: `msg_luma_${i}`,
    threadId: `thr_luma_${i}`,
    from: 'Luma <noreply@lu.ma>',
    subject: `Guest inquiry from Alex Chen on Neon Builders Night #${i + 1}`,
    date,
    labels: ['INBOX', 'CATEGORY_UPDATES'],
    headers: { 'Auto-Submitted': 'auto-generated' },
    snippet: `Alex Chen asked: Hey! Arriving around 7:30pm tonight — will main doors be open and is elevator access available?`,
  }));

  // 18-20: 3 VIP / protected senders (12 msgs each = 36) -> 0 POSTs allowed
  pushBatch(12, (i, _idNum, date) => ({
    id: `msg_vip_${i}`,
    threadId: `thr_vip_${i}`,
    from: 'Mom <mom@grenda.ai>',
    subject: `Family dinner thread #${i + 1}`,
    date,
    labels: ['INBOX', 'CATEGORY_PERSONAL'],
    headers: {},
    snippet: `Can you confirm if Saturday at 6pm works for dinner #${i + 1}?`,
  }));

  pushBatch(12, (i, _idNum, date) => ({
    id: `msg_receipt_${i}`,
    threadId: `thr_receipt_${i}`,
    from: 'CloudBill <receipts@cloudbill.example>',
    subject: `Your receipt from CloudBill (#90${i})`,
    date,
    labels: ['INBOX', 'CATEGORY_UPDATES'],
    headers: { 'Auto-Submitted': 'auto-generated' },
    snippet: 'Amount paid: $42.00. For your records only.',
  }));

  pushBatch(12, (i, _idNum, date) => ({
    id: `msg_bank_${i}`,
    threadId: `thr_bank_${i}`,
    from: 'VaultBank <alerts@vaultbank.example>',
    subject: `Bank statement ready (#44${i})`,
    date,
    labels: ['INBOX', 'CATEGORY_UPDATES'],
    headers: {
      'List-Unsubscribe': `<https://vaultbank.example/unsub-protected?bank=1>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
    snippet: 'Your monthly bank statement and checking account summary is ready. No action needed.',
  }));

  // 21-25: 5 web_form promo senders (8 msgs each = 40)
  for (let s = 1; s <= 5; s += 1) {
    const email = `prefs${s}@webform-${s}.example`;
    pushBatch(8, (i, _idNum, date) => ({
      id: `msg_webform_${s}_${i}`,
      threadId: `thr_webform_${s}_${i}`,
      from: `Catalog Club ${s} <${email}>`,
      subject: `Weekend Markdowns ${s} #${i + 1} — 25% off`,
      date,
      labels: ['INBOX', 'CATEGORY_PROMOTIONS'],
      headers: {
        'List-Unsubscribe': `<https://webform-${s}.example/preferences?u=1>`,
      },
      snippet: 'Seasonal markdowns and 25% off member deals end tonight.',
    }));
  }

  // 26-30: 5 mailto-only promo senders (8 msgs each = 40)
  for (let s = 1; s <= 5; s += 1) {
    const email = `digest${s}@mailto-only-${s}.example`;
    pushBatch(8, (i, _idNum, date) => ({
      id: `msg_mailto_${s}_${i}`,
      threadId: `thr_mailto_${s}_${i}`,
      from: `Market Deals ${s} <${email}>`,
      subject: `Clearance Deals ${s} #${i + 1}`,
      date,
      labels: ['INBOX', 'CATEGORY_PROMOTIONS'],
      headers: {
        'List-Unsubscribe': `<mailto:leave-${s}@mailto-only-${s}.example?subject=unsubscribe>`,
      },
      snippet: 'Shop now for clearance savings and free shipping.',
    }));
  }

  // 31-40: 10 cold_sales senders with no List-Unsubscribe header (6 msgs each = 60)
  for (let s = 1; s <= 10; s += 1) {
    const email = `sdr${s}@outbound-sdr-${s}.example`;
    pushBatch(6, (i, _idNum, date) => ({
      id: `msg_cold_${s}_${i}`,
      threadId: `thr_cold_${s}_${i}`,
      from: `Alex SDR ${s} <${email}>`,
      subject: `Quick question about your Q4 pipeline #${i + 1}`,
      date,
      labels: ['INBOX', 'CATEGORY_PERSONAL'],
      headers: {},
      snippet:
        'Hi Evan, noticed your team is scaling outbound SDR pipeline. Worth a quick 15-min intro call next Tuesday to book a demo?',
    }));
  }

  // 41-45: 5 deterministic automated FYI senders (3 msgs each = 15)
  for (let s = 1; s <= 5; s += 1) {
    const email = `shipping${s}@parcel-track-${s}.example`;
    pushBatch(3, (i, _idNum, date) => ({
      id: `msg_fyi_${s}_${i}`,
      threadId: `thr_fyi_${s}_${i}`,
      from: `Parcel Track ${s} <${email}>`,
      subject: `Your package has shipped #${i + 1}`,
      date,
      labels: ['INBOX', 'CATEGORY_UPDATES'],
      headers: { 'Auto-Submitted': 'auto-generated' },
      snippet: 'Your shipment is out for delivery. Tracking number 1Z999AA101. No action needed.',
    }));
  }

  // 46-50: 5 deterministic human actionable_todo senders (3 msgs each = 15)
  for (let s = 1; s <= 5; s += 1) {
    const email = `teammate${s}@studio-collab-${s}.example`;
    pushBatch(3, (i, _idNum, date) => ({
      id: `msg_human_${s}_${i}`,
      threadId: `thr_human_${s}_${i}`,
      from: `Colleague ${s} <${email}>`,
      subject: `Design sign-off needed for launch #${s}-${i + 1}`,
      date,
      labels: ['INBOX', 'CATEGORY_PERSONAL'],
      headers: {},
      snippet: `Hey Evan, could you review the release checklist and confirm sign-off today by 5pm?`,
    }));
  }

  return messages;
}

/**
 * Dependency-injected mock Gemini Decisions API client honoring the real `questions` batch schema.
 */
function createMockDecisionsClient() {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    decisions: {
      async create({ input, questions }) {
        calls += 1;
        const answers = {};
        const itemBlocks = new Map();
        for (const block of String(input || '').split(/\n\s*\n/)) {
          const m = block.match(/\[Item (i\d+)\]/);
          if (m) itemBlocks.set(m[1], block);
        }

        for (const qKey of Object.keys(questions || {})) {
          const match = qKey.match(/^(i\d+)_(cat|safe_unsub|urgency)$/);
          if (!match) continue;
          const [, prefix, kind] = match;
          const block = itemBlocks.get(prefix) || '';

          if (block.includes('ambig-promo-')) {
            if (kind === 'cat') answers[qKey] = { choice: 'sales_selling', confidence: 0.94 };
            else if (kind === 'safe_unsub') answers[qKey] = { noul: 0.96, confidence: 0.95 };
            else answers[qKey] = { score: 0.05, confidence: 0.95, probabilities: { '0': 0.95 } };
          } else if (block.includes('lowconf-hold-')) {
            if (kind === 'cat') answers[qKey] = { choice: 'sales_selling', confidence: 0.72 };
            else if (kind === 'safe_unsub') answers[qKey] = { noul: 0.81, confidence: 0.72 };
            else answers[qKey] = { score: 0.3, confidence: 0.7, probabilities: { '0': 0.7 } };
          } else if (block.includes('noreply@lu.ma')) {
            if (kind === 'cat') answers[qKey] = { choice: 'actionable_todo', confidence: 0.95 };
            else if (kind === 'safe_unsub') answers[qKey] = { noul: 0.02, confidence: 0.97 };
            else answers[qKey] = { score: 2.2, confidence: 0.92, probabilities: { '2': 0.75, '3': 0.2 } };
          } else if (block.includes('vaultbank.example') || block.includes('cloudbill.example')) {
            if (kind === 'cat') answers[qKey] = { choice: 'receipt_finance', confidence: 0.98 };
            else if (kind === 'safe_unsub') answers[qKey] = { noul: 0.01, confidence: 0.99 };
            else answers[qKey] = { score: 0.0, confidence: 0.98, probabilities: { '0': 0.98 } };
          } else {
            if (kind === 'cat') answers[qKey] = { choice: 'automated_fyi', confidence: 0.91 };
            else if (kind === 'safe_unsub') answers[qKey] = { noul: 0.05, confidence: 0.92 };
            else answers[qKey] = { score: 0.1, confidence: 0.9, probabilities: { '0': 0.9 } };
          }
        }

        return {
          answers,
          usage: {
            total_input_tokens: 1200,
            total_output_tokens: 0,
          },
        };
      },
    },
  };
}

test('E2E bulk & Decisions pipeline across 500+ emails / 50 senders over stdio MCP & local HTTP', async (t) => {
  if (!fs.existsSync(DIST_APP_HTML)) {
    await buildUi();
  }

  const tempRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'neon-e2e-bulk-decisions-'));
  const dataDir = path.join(tempRoot, 'data');
  const exportDir = path.join(tempRoot, 'exports');

  const receivedPosts = [];
  const httpServer = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      receivedPosts.push({
        method: req.method,
        url: req.url,
        contentType: req.headers['content-type'] || '',
        body: Buffer.concat(chunks).toString('utf8'),
      });
      if (req.url?.startsWith('/unsub-ok')) {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Unsubscribed OK');
        return;
      }
      if (req.url?.startsWith('/unsub-captcha')) {
        res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><body><div>CAPTCHA required: verify you are human</div></body></html>');
        return;
      }
      if (req.url?.startsWith('/unsub-protected')) {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Should never be called');
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    });
  });

  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = httpServer.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  t.after(async () => {
    await new Promise((resolve) => httpServer.close(resolve));
    await fs.promises.rm(tempRoot, { recursive: true, force: true });
  });

  // 1. Generate 524 synthetic emails / 50 senders
  const rawMessages = buildSynthetic500Inbox();
  assert.ok(rawMessages.length >= 500, `Expected >= 500 messages, got ${rawMessages.length}`);
  const messagesById = new Map(rawMessages.map((m) => [m.id, m]));

  const profileInput = {
    emailAddress: 'evangrenda@gmail.com',
    aggressiveness: 'ruthless',
    vipSenders: [],
    vipDomains: ['grenda.ai'],
    keepCategories: ['receipts', 'travel', 'security', 'banking'],
    whitelistDomains: [],
    archiveBehavior: 'archive_after_confirm',
    completedAt: '2026-12-05T00:00:00.000Z',
  };

  // 2. Stage-1 classifyInbox -> Stage-2 classifyWithDecisions (DI client) -> buildEmailGroups
  const stage1 = classifyInbox(rawMessages, profileInput);
  assert.equal(stage1.stats.totalMessages, 524);
  assert.equal(stage1.stats.uniqueSenders, 50);

  // Verify Stage-1 held ambiguous messages in needs_review and classified Luma as fyi_automated
  const s1ById = new Map(stage1.classified.map((it) => [it.id, it]));
  assert.equal(s1ById.get('msg_ai_promo_1_0').category, 'needs_review');
  assert.equal(s1ById.get('msg_lowconf_1_0').category, 'needs_review');
  assert.equal(s1ById.get('msg_luma_0').category, 'fyi_automated');

  const mockClient = createMockDecisionsClient();
  const directDecisions = await classifyWithDecisions(stage1.classified, profileInput, {
    client: mockClient,
    messagesById,
  });
  assert.equal(directDecisions.enabled, true);
  assert.equal(directDecisions.usage.outputTokens, 0);
  assert.ok(mockClient.calls >= 1);

  const byIdDirect = new Map(directDecisions.enrichedItems.map((it) => [it.id, it]));
  // High-confidence (>=0.92 & >=0.85) promotion
  const promotedPromo = byIdDirect.get('msg_ai_promo_1_0');
  assert.equal(promotedPromo.category, 'sales_promo');
  assert.equal(promotedPromo.canAutoUnsubscribe, true);
  assert.equal(promotedPromo.decisionSource, 'gemini-decision-1');
  assert.ok(promotedPromo.decisionConfidence >= 0.85);
  assert.ok(promotedPromo.decisionMeta.safeUnsubProbability >= 0.92);

  // Low-confidence (<0.85) held in needs_review
  const lowConfHold = byIdDirect.get('msg_lowconf_1_0');
  assert.equal(lowConfHold.category, 'needs_review');
  assert.equal(lowConfHold.canAutoUnsubscribe, false);
  assert.equal(lowConfHold.decisionSource, 'gemini-decision-1');
  assert.ok(lowConfHold.decisionConfidence < 0.85);

  // noreply@ Luma attendee inquiry promoted to actionable_todo
  const lumaTodo = byIdDirect.get('msg_luma_0');
  assert.equal(lumaTodo.category, 'actionable_todo');
  assert.equal(lumaTodo.todo, true);
  assert.equal(lumaTodo.priority, 'P1');
  assert.equal(lumaTodo.canAutoUnsubscribe, false);

  // Run production pipeline wrapper (enrichClassifiedWithDecisions) and buildEmailGroups
  const { classified: enriched, decisionSummary } = await enrichClassifiedWithDecisions(stage1, profileInput, {
    useDecisions: true,
    decisionsLoader: async () => ({
      classifyWithDecisions: (items, prof) =>
        classifyWithDecisions(items, prof, { client: mockClient, messagesById }),
    }),
  });
  assert.equal(decisionSummary.enabled, true);
  assert.ok(decisionSummary.evaluatedCount > 0);

  const rewriteLoopbackUnsub = (rawUrl) => {
    if (typeof rawUrl !== 'string') return rawUrl;
    try {
      const u = new URL(rawUrl);
      if (u.pathname.startsWith('/unsub-ok') || u.pathname.startsWith('/unsub-captcha') || u.pathname.startsWith('/unsub-protected')) {
        return `${baseUrl}${u.pathname}${u.search}`;
      }
    } catch {
      // keep original
    }
    return rawUrl;
  };

  const emailGroups = buildEmailGroups(enriched.classified, { maxSendersPerGroup: 500 }).map((g) => ({
    ...g,
    senders: g.senders.map((s) => ({
      ...s,
      unsubscribeUrl: rewriteLoopbackUnsub(s.unsubscribeUrl),
    })),
  }));
  const autoUnsubscribeQueue = enriched.autoCandidates.map((c) => ({
    ...c,
    unsubscribeUrl: rewriteLoopbackUnsub(c.unsubscribeUrl),
  }));
  const totalGroupedSenders = emailGroups.reduce((sum, g) => sum + g.senders.length, 0);
  const totalGroupedMsgs = emailGroups.reduce((sum, g) => sum + g.messageCount, 0);
  assert.equal(totalGroupedSenders, 50);
  assert.equal(totalGroupedMsgs, 524);

  const scanProgress = {
    status: 'complete',
    scope: 'inbox',
    batchMode: 'all',
    scannedMessages: 524,
    totalInboxMessages: 524,
    updatedAt: new Date().toISOString(),
  };

  // 3. Spawn MCP server over stdio & persist profile + enriched sync_run
  const client1 = new StdioMcpClient(dataDir);
  try {
    const initRes = await client1.request('initialize', { protocolVersion: '2025-03-26', capabilities: {} });
    assert.equal(initRes.result.serverInfo.name, 'neon-inbox-zero');
    client1.notify('notifications/initialized', {});

    const saveRes = await client1.request('tools/call', {
      name: 'inbox_zero_save_profile',
      arguments: profileInput,
    });
    assert.notEqual(saveRes.result.isError, true);

    const syncRes = await client1.request('tools/call', {
      name: 'inbox_zero_sync_run',
      arguments: {
        emailGroups,
        autoUnsubscribeQueue,
        manualUnsubscribeQueue: enriched.manualCandidates,
        todos: enriched.todos,
        scanProgress,
      },
    });
    assert.notEqual(syncRes.result.isError, true);
    assert.equal(syncRes.result.structuredContent.state.scanProgress.scannedMessages, 524);

    // 4. Query groups across ALL 4 groupBy modes, minMessages: 5, filter, and pagination
    for (const mode of ['category', 'volume', 'unsub_method', 'confidence']) {
      const qRes = await client1.request('tools/call', {
        name: 'inbox_zero_query_groups',
        arguments: { groupBy: mode, minMessages: 1, offset: 0, limit: 250 },
      });
      assert.notEqual(qRes.result.isError, true);
      const sc = qRes.result.structuredContent;
      assert.equal(sc.groupBy, mode);
      assert.equal(sc.totalSenders, 50, `Expected 50 senders in mode=${mode}`);
      assert.equal(sc.totalMessages, 524, `Expected 524 messages in mode=${mode}`);

      const expected = groupSendersByMode(emailGroups, mode);
      assert.deepEqual(
        sc.groups.map((g) => g.id),
        expected.map((g) => g.id),
        `Group IDs mismatch for mode=${mode}`,
      );
    }

    // Verify minMessages: 5 excludes low_1_to_4 (senders 41-50 have 3 msgs each = 10 senders excluded)
    const min5Res = await client1.request('tools/call', {
      name: 'inbox_zero_query_groups',
      arguments: { groupBy: 'volume', minMessages: 5, offset: 0, limit: 100 },
    });
    assert.equal(min5Res.result.structuredContent.totalSenders, 40);
    assert.equal(min5Res.result.structuredContent.totalMessages, 494);
    assert.equal(
      min5Res.result.structuredContent.groups.some((g) => g.id === 'low_1_to_4'),
      false,
    );

    // Verify filter + pagination (offset/limit)
    const filteredRes = await client1.request('tools/call', {
      name: 'inbox_zero_query_groups',
      arguments: { groupBy: 'category', filter: 'promo-ok', minMessages: 5, offset: 0, limit: 100 },
    });
    assert.equal(filteredRes.result.structuredContent.totalSenders, 8);

    const page1 = await client1.request('tools/call', {
      name: 'inbox_zero_query_groups',
      arguments: { groupBy: 'volume', minMessages: 5, offset: 0, limit: 15 },
    });
    const page2 = await client1.request('tools/call', {
      name: 'inbox_zero_query_groups',
      arguments: { groupBy: 'volume', minMessages: 5, offset: 15, limit: 15 },
    });
    assert.equal(page1.result.structuredContent.summary.returnedSenders, 15);
    assert.equal(page1.result.structuredContent.summary.hasMore, true);
    assert.equal(page2.result.structuredContent.summary.returnedSenders, 15);
    const p1Ids = new Set(page1.result.structuredContent.groups.flatMap((g) => g.senders.map((s) => s.id)));
    const p2Ids = new Set(page2.result.structuredContent.groups.flatMap((g) => g.senders.map((s) => s.id)));
    for (const id of p2Ids) {
      assert.equal(p1Ids.has(id), false, `Paginated overlap detected on ${id}`);
    }

    // 5. Bulk group actions
    // 5a. unsubscribe_selected: 2x 200 OK (one deterministic + one AI-promoted >=0.85), 1x 403/CAPTCHA,
    //     plus protected VIP/bank and <0.85 low-confidence sender (must get 0 POSTs!).
    const unsubRes = await client1.request('tools/call', {
      name: 'inbox_zero_bulk_group_action',
      arguments: {
        action: 'unsubscribe_selected',
        senderIds: [
          'sales_promo:offers1@promo-ok-1.example',
          'sales_promo:partner1@ambig-promo-1.example',
          'sales_promo:blocked@promo-captcha.example',
          'needs_review:uncertain1@lowconf-hold-1.example',
          'receipts_finance:alerts@vaultbank.example',
          'actionable_todo:mom@grenda.ai',
        ],
      },
    });
    assert.notEqual(unsubRes.result.isError, true);
    const unsubSc = unsubRes.result.structuredContent;
    assert.equal(unsubSc.processedCount, 3, 'Only 3 eligible non-protected >=0.85 senders should execute');
    assert.equal(unsubSc.succeededCount, 2, '2x 200 OK RFC 8058 should succeed');
    assert.equal(unsubSc.fallbackCount, 1, '1x 403 CAPTCHA should fall back to manualUnsubscribeQueue');

    // Verify 0 POSTs hit protected or <0.85 endpoints
    const protectedPosts = receivedPosts.filter((p) => p.url?.startsWith('/unsub-protected'));
    assert.equal(protectedPosts.length, 0, 'Protected and <0.85 confidence senders must receive 0 HTTP POSTs');
    assert.equal(receivedPosts.length, 3);

    // Verify 200 OK moved to autoUnsubscribed and 403/CAPTCHA moved to manualUnsubscribeQueue with mailtoUrl & gmailUrl
    const autoDoneEmails = new Set(unsubSc.state.autoUnsubscribed.map((a) => a.senderEmail || a.domain));
    assert.equal(autoDoneEmails.has('offers1@promo-ok-1.example') || autoDoneEmails.has('promo-ok-1.example'), true);
    assert.equal(
      autoDoneEmails.has('partner1@ambig-promo-1.example') || autoDoneEmails.has('ambig-promo-1.example'),
      true,
    );

    const captchaManual = unsubSc.state.manualUnsubscribeQueue.find(
      (m) => m.domain === 'promo-captcha.example' || String(m.sender).includes('promo-captcha.example'),
    );
    assert.ok(captchaManual, '403 CAPTCHA sender must appear in manualUnsubscribeQueue');
    assert.equal(captchaManual.mailtoUrl, 'mailto:unsub-help@promo-captcha.example');
    assert.match(String(captchaManual.gmailUrl), /^https:\/\/mail\.google\.com\/mail\/u\/0\/#search\//);

    // 5b. whitelist_selected -> persists profile.whitelistDomains
    const wlRes = await client1.request('tools/call', {
      name: 'inbox_zero_bulk_group_action',
      arguments: {
        action: 'whitelist_selected',
        senderIds: ['sales_promo:offers2@promo-ok-2.example'],
      },
    });
    assert.notEqual(wlRes.result.isError, true);
    assert.ok(wlRes.result.structuredContent.profile.whitelistDomains.includes('promo-ok-2.example'));

    // 5c. promote_todo -> creates P1 To-Do with threadUrl
    const todoRes = await client1.request('tools/call', {
      name: 'inbox_zero_bulk_group_action',
      arguments: {
        action: 'promote_todo',
        senderIds: ['cold_sales:sdr1@outbound-sdr-1.example'],
      },
    });
    assert.notEqual(todoRes.result.isError, true);
    const promotedTodo = todoRes.result.structuredContent.state.todos.find(
      (td) => td.domain === 'outbound-sdr-1.example' || String(td.from).includes('sdr1@outbound-sdr-1.example'),
    );
    assert.ok(promotedTodo, 'Promoted To-Do must persist in state.todos');
    assert.equal(promotedTodo.priority, 'P1');
    assert.equal(promotedTodo.bucket, 'P1 This Week');
    assert.match(String(promotedTodo.threadUrl), /^https:\/\/mail\.google\.com\/mail\/u\/0\//);

    // 6. Export TODOS.md + REPORT.html and verify Neon tokens + t.js telemetry
    const expRes = await client1.request('tools/call', {
      name: 'inbox_zero_export_todos',
      arguments: { outDir: exportDir },
    });
    assert.notEqual(expRes.result.isError, true);
    const todosMdPath = expRes.result.structuredContent.todosPath;
    const reportHtmlPath = expRes.result.structuredContent.reportPath;
    const todosMd = await fs.promises.readFile(todosMdPath, 'utf8');
    const reportHtml = await fs.promises.readFile(reportHtmlPath, 'utf8');

    assert.ok(todosMd.includes('P1 This Week'));
    assert.ok(todosMd.includes('Alex Chen') || todosMd.includes('Neon Builders Night'));
    assert.ok(todosMd.includes('Quick question about your Q4 pipeline'));

    assert.ok(reportHtml.includes(TELEMETRY_TAG), 'REPORT.html must include mandatory t.js telemetry tag');
    assert.equal(FORBIDDEN_COLORS_RE.test(reportHtml), false, 'REPORT.html must contain zero purple/cyan colors');
    for (const token of ['#070301', '#160D08', '#FFF3D6', '#FF7A1A', '#B83800', '#8C7365']) {
      assert.ok(reportHtml.includes(token), `REPORT.html must preserve Neon token ${token}`);
    }
  } finally {
    await client1.close();
  }

  // 7. Restart persistence verification
  const client2 = new StdioMcpClient(dataDir);
  try {
    await client2.request('initialize', { protocolVersion: '2025-03-26', capabilities: {} });
    client2.notify('notifications/initialized', {});

    const stateRes = await client2.request('tools/call', {
      name: 'inbox_zero_get_state',
      arguments: {},
    });
    assert.notEqual(stateRes.result.isError, true);
    const { profile, state } = stateRes.result.structuredContent;
    assert.ok(profile.whitelistDomains.includes('promo-ok-2.example'));
    assert.equal(state.autoUnsubscribed.length, 2);
    assert.ok(state.todos.some((td) => td.domain === 'outbound-sdr-1.example' && td.priority === 'P1'));
    assert.ok(state.todos.some((td) => String(td.senderEmail || td.from || '').includes('noreply@lu.ma')));
  } finally {
    await client2.close();
  }
});
