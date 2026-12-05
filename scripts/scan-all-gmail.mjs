#!/usr/bin/env node
/**
 * Full-Inbox Paginated Gmail Scanner & Grouper for Neon Inbox Zero.
 *
 * Captures ALL inbox emails cleanly via Gmail search date-cursor pagination
 * (`before:<epoch>`) + `gmail readonly stream get --format metadata`, handles
 * Gmail's per-minute quota automatically with checkpoint resume, groups every
 * sender by category with direct clickable Gmail links, and syncs live state
 * into the right-hand Inbox Zero side pane.
 *
 * Usage:
 *   node scripts/scan-all-gmail.mjs [--data_dir <dir>] [--max-messages <N>] [--resume] [--all-mail]
 */

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { classifyInbox, buildEmailGroups } from '../src/classifier/index.mjs';
import { buildDryRunManifest } from '../src/executor/index.mjs';
import { exportTodosAndReport } from '../src/export/exporter.mjs';
import { createStore, atomicWriteJson } from '../server/store.mjs';

function parseArgs(argv) {
  const opts = {
    dataDir: '',
    maxMessages: 0, // 0 = scan ALL emails until exhausted
    resume: false,
    allMail: false,
    scope: 'inbox', // inbox | unread | promotions | all
    chunkSize: 120,
    concurrency: 6,
    exportDir: '',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--resume') opts.resume = true;
    else if (a === '--all-mail') {
      opts.allMail = true;
      opts.scope = 'all';
    } else if (a.startsWith('--scope=')) opts.scope = a.slice('--scope='.length).toLowerCase();
    else if (a === '--scope' && argv[i + 1]) opts.scope = argv[++i].toLowerCase();
    else if (a.startsWith('--data_dir=')) opts.dataDir = a.slice('--data_dir='.length);
    else if (a === '--data_dir' && argv[i + 1]) opts.dataDir = argv[++i];
    else if (a.startsWith('--max-messages=')) opts.maxMessages = Number(a.slice('--max-messages='.length)) || 0;
    else if (a === '--max-messages' && argv[i + 1]) opts.maxMessages = Number(argv[++i]) || 0;
    else if (a.startsWith('--chunk-size=')) opts.chunkSize = Math.max(20, Number(a.slice('--chunk-size='.length)) || 120);
    else if (a.startsWith('--export-dir=')) opts.exportDir = a.slice('--export-dir='.length);
    else if (a === '--export-dir' && argv[i + 1]) opts.exportDir = argv[++i];
  }
  if (!opts.dataDir) {
    const agyPluginData = path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'neon-inbox-zero');
    opts.dataDir = fs.existsSync(agyPluginData)
      ? agyPluginData
      : path.join(os.homedir(), '.neon-inbox-zero');
  }
  return opts;
}

function buildQueryForScope(scope) {
  switch (scope) {
    case 'unread':
      return 'in:inbox is:unread';
    case 'promotions':
      return 'in:inbox category:promotions';
    case 'all':
      return '-in:trash -in:spam';
    case 'inbox':
    default:
      return 'in:inbox';
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeMetadataMessage(raw) {
  const headers = {};
  for (const h of raw.payload?.headers || []) {
    if (h?.name) headers[h.name] = h.value || '';
  }
  const getH = (name) => {
    const lower = name.toLowerCase();
    for (const k of Object.keys(headers)) {
      if (k.toLowerCase() === lower) return headers[k];
    }
    return '';
  };
  const internalDateMs = Number(raw.internalDate || 0);
  const isoDate = internalDateMs > 0 ? new Date(internalDateMs).toISOString() : getH('Date') || null;
  const threadId = raw.threadId || raw.id;
  return {
    id: raw.id,
    threadId,
    internalDateMs,
    from: getH('From'),
    subject: getH('Subject'),
    date: isoDate,
    labels: Array.isArray(raw.labelIds) ? raw.labelIds : [],
    headers,
    snippet: raw.snippet || '',
    url: `https://mail.google.com/mail/u/0/#inbox/${encodeURIComponent(threadId)}`,
  };
}

function getInboxTotalCount(allMail) {
  try {
    const label = allMail ? 'ALL' : 'INBOX';
    if (allMail) return 0;
    const out = execFileSync('gmail', ['readonly', 'get-label', label, '--json'], {
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
    });
    const parsed = JSON.parse(out);
    return Number(parsed.messagesTotal || 0);
  } catch {
    return 0;
  }
}

function searchIdsPage(query, max = 500) {
  const out = execFileSync('gmail', ['readonly', 'search', query, '--max', String(max), '--json'], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  const parsed = JSON.parse(out);
  return Array.isArray(parsed) ? parsed.map((item) => item?.id).filter(Boolean) : [];
}

function streamFetchMetadata(ids, concurrency = 6) {
  const input = ids.map((id) => JSON.stringify({ id })).join('\n') + '\n';
  const res = spawnSync(
    'gmail',
    ['readonly', 'stream', 'get', '--format', 'metadata', '-i', '-', '-c', String(concurrency)],
    {
      input,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    },
  );

  const succeeded = [];
  const rateLimitedIds = [];
  const failedIds = [];

  const lines = String(res.stdout || '').split(/\r?\n/).filter((l) => l.trim());
  for (const line of lines) {
    try {
      const obj = JSON.parse(line);
      if (obj._ok === true && obj.id) {
        succeeded.push(normalizeMetadataMessage(obj));
      } else {
        const errText = JSON.stringify(obj._error || obj.error || '');
        const id = obj._id || obj.id;
        if (id) {
          if (/RATE_LIMIT_EXCEEDED|rateLimitExceeded|403|429/i.test(errText)) {
            rateLimitedIds.push(id);
          } else {
            failedIds.push(id);
          }
        }
      }
    } catch {
      // ignore malformed line
    }
  }

  // If entire command failed on rate limit without stdout lines
  if (succeeded.length === 0 && /RATE_LIMIT_EXCEEDED|rateLimitExceeded|429/i.test(String(res.stderr || ''))) {
    return { succeeded, rateLimitedIds: [...ids], failedIds };
  }

  return { succeeded, rateLimitedIds, failedIds };
}

async function syncAndSaveCheckpoint({ store, checkpointPath, messagesById, oldestEpochSec, totalInboxMessages, status, scope, exportDir }) {
  const { profile, state: existingState } = await store.getSnapshot();
  const messages = Array.from(messagesById.values());
  const classified = classifyInbox(messages, profile);
  const manifest = buildDryRunManifest(classified, profile);
  const emailGroups = buildEmailGroups(classified.classified, { maxSendersPerGroup: 100 });

  // Exclude senders already successfully auto-unsubscribed from the staged one-click queue
  const alreadyAutoDone = new Set(
    (existingState.autoUnsubscribed || []).map((a) => a?.id || a?.domain).filter(Boolean),
  );
  const stagedAutoQueue = manifest.autoUnsubscribe
    .filter((item) => !alreadyAutoDone.has(item.id) && !alreadyAutoDone.has(item.domain))
    .map((item) => ({
      ...item,
      gmailUrl:
        item.gmailUrl ||
        (item.domain
          ? `https://mail.google.com/mail/u/0/#search/${encodeURIComponent(`in:inbox from:@${item.domain}`)}`
          : null),
    }));

  // Preserve user-cleared statuses (done / whitelisted / block_requested) across incremental scans
  const existingUnsubStatus = new Map();
  for (const item of existingState.manualUnsubscribeQueue || []) {
    if (item?.id && item.status && item.status !== 'pending') {
      existingUnsubStatus.set(item.id, item.status);
    }
  }
  const mergedManualQueue = manifest.manualUnsubscribeQueue.map((item) => {
    const prev = existingUnsubStatus.get(item.id);
    return prev ? { ...item, status: prev } : item;
  });

  // Preserve existing completed todos
  const existingTodoStatus = new Map();
  for (const t of existingState.todos || []) {
    if (t?.id && t.status && t.status !== 'open') {
      existingTodoStatus.set(t.id, t.status);
    }
  }
  const mergedTodos = manifest.todos.slice(0, 200).map((t) => {
    const prev = existingTodoStatus.get(t.id);
    return prev ? { ...t, status: prev } : t;
  });

  const oldestIso = oldestEpochSec ? new Date(oldestEpochSec * 1000).toISOString() : null;
  const scanProgress = {
    status,
    scope: scope || 'inbox',
    scannedMessages: messages.length,
    totalInboxMessages: Math.max(totalInboxMessages, messages.length),
    oldestEpochSec: oldestEpochSec || null,
    oldestDate: oldestIso,
    updatedAt: new Date().toISOString(),
  };

  const { state: nextState } = await store.syncRun({
    autoUnsubscribed: existingState.autoUnsubscribed || [],
    autoUnsubscribeQueue: stagedAutoQueue,
    manualUnsubscribeQueue: mergedManualQueue,
    todos: mergedTodos,
    emailGroups,
    scanProgress,
    archiveManifest: manifest.archiveIds,
    stats: {
      scannedCount: messages.length,
      totalInboxMessages: scanProgress.totalInboxMessages,
      autoUnsubscribeReady: stagedAutoQueue.length,
      groupCount: emailGroups.length,
      protectedCount: classified.protectedItems.length,
    },
  });

  await atomicWriteJson(checkpointPath, {
    version: 1,
    scope: scope || 'inbox',
    oldestEpochSec,
    totalInboxMessages: scanProgress.totalInboxMessages,
    updatedAt: scanProgress.updatedAt,
    messages,
  });

  if (exportDir) {
    fs.mkdirSync(exportDir, { recursive: true });
    exportTodosAndReport({ state: nextState, profile, outDir: exportDir });
  }

  return { classified, manifest, emailGroups, scanProgress, stagedAutoQueue };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const store = createStore(opts.dataDir);
  const checkpointPath = path.join(opts.dataDir, 'scan-checkpoint.json');
  const pauseFile = path.join(opts.dataDir, 'scan.pause');
  fs.rmSync(pauseFile, { force: true });

  const baseQuery = buildQueryForScope(opts.scope);
  const totalInboxMessages = getInboxTotalCount(opts.scope === 'all');
  const messagesById = new Map();
  let oldestEpochSec = null;

  if (opts.resume && fs.existsSync(checkpointPath)) {
    try {
      const ckpt = JSON.parse(fs.readFileSync(checkpointPath, 'utf8'));
      if (!ckpt.scope || ckpt.scope === opts.scope) {
        for (const m of ckpt.messages || []) {
          if (m?.id) messagesById.set(m.id, m);
        }
        if (Number.isFinite(ckpt.oldestEpochSec) && ckpt.oldestEpochSec > 0) {
          oldestEpochSec = ckpt.oldestEpochSec;
        }
        console.log(`Resumed checkpoint: ${messagesById.size} messages already scanned (scope=${opts.scope}, cursor before:${oldestEpochSec || 'head'}).`);
      }
    } catch {
      console.warn('Checkpoint unreadable — starting fresh scan.');
    }
  }

  const targetCount = opts.maxMessages > 0 ? opts.maxMessages : Number.POSITIVE_INFINITY;
  console.log(
    `Scanning ${baseQuery} (total reported: ${totalInboxMessages || 'unknown'}, target: ${
      Number.isFinite(targetCount) ? targetCount : 'ALL'
    })...`,
  );

  let exhausted = false;
  let pausedByUser = false;
  while (messagesById.size < targetCount) {
    if (fs.existsSync(pauseFile)) {
      pausedByUser = true;
      console.log('Pause requested from side pane — stopping cleanly.');
      break;
    }

    const query = oldestEpochSec ? `${baseQuery} before:${oldestEpochSec + 1}` : baseQuery;
    let pageIds = [];
    try {
      pageIds = searchIdsPage(query, 500);
    } catch (err) {
      if (/RATE_LIMIT_EXCEEDED|rateLimitExceeded|429/i.test(String(err?.message || err))) {
        console.log('Rate limit on search — cooling down 62s...');
        await sleep(62_000);
        continue;
      }
      throw err;
    }

    const newIds = pageIds.filter((id) => !messagesById.has(id));
    if (newIds.length === 0) {
      exhausted = true;
      break;
    }

    const remainingNeeded = Number.isFinite(targetCount)
      ? Math.max(0, targetCount - messagesById.size)
      : newIds.length;
    const toFetch = newIds.slice(0, remainingNeeded);

    for (let offset = 0; offset < toFetch.length; offset += opts.chunkSize) {
      if (fs.existsSync(pauseFile)) {
        pausedByUser = true;
        console.log('Pause requested from side pane — stopping cleanly.');
        break;
      }

      let pending = toFetch.slice(offset, offset + opts.chunkSize);
      let retries = 0;

      while (pending.length > 0 && retries < 4) {
        if (fs.existsSync(pauseFile)) {
          pausedByUser = true;
          break;
        }
        const { succeeded, rateLimitedIds } = streamFetchMetadata(pending, opts.concurrency);
        for (const msg of succeeded) {
          messagesById.set(msg.id, msg);
          if (msg.internalDateMs > 0) {
            const sec = Math.floor(msg.internalDateMs / 1000);
            if (oldestEpochSec === null || sec < oldestEpochSec) {
              oldestEpochSec = sec;
            }
          }
        }

        if (rateLimitedIds.length > 0) {
          retries += 1;
          console.log(
            `Fetched ${messagesById.size} total; ${rateLimitedIds.length} hit Gmail rate limit — saving progress & cooling down 62s (retry ${retries}/3)...`,
          );
          await syncAndSaveCheckpoint({
            store,
            checkpointPath,
            messagesById,
            oldestEpochSec,
            totalInboxMessages,
            status: 'paused_rate_limit',
            scope: opts.scope,
            exportDir: opts.exportDir,
          });
          await sleep(62_000);
          pending = rateLimitedIds;
        } else {
          pending = [];
        }
      }

      if (pausedByUser) break;

      const snap = await syncAndSaveCheckpoint({
        store,
        checkpointPath,
        messagesById,
        oldestEpochSec,
        totalInboxMessages,
        status: 'scanning',
        scope: opts.scope,
        exportDir: opts.exportDir,
      });
      console.log(
        `Synced ${snap.scanProgress.scannedMessages}/${snap.scanProgress.totalInboxMessages} msgs | ${snap.emailGroups.length} groups | ${snap.stagedAutoQueue.length} one-click unsubs | ${snap.manifest.manualUnsubscribeQueue.length} manual unsubs | ${snap.manifest.todos.length} todos`,
      );
    }

    if (pausedByUser) break;
    if (pageIds.length < 500) {
      exhausted = true;
      break;
    }
  }

  const finalStatus =
    !pausedByUser && (exhausted || (totalInboxMessages > 0 && messagesById.size >= totalInboxMessages))
      ? 'complete'
      : 'idle';
  const finalSnap = await syncAndSaveCheckpoint({
    store,
    checkpointPath,
    messagesById,
    oldestEpochSec,
    totalInboxMessages,
    status: finalStatus,
    scope: opts.scope,
    exportDir: opts.exportDir,
  });

  console.log('\n=== SCAN WAVE COMPLETE ===');
  console.log(JSON.stringify({
    status: finalSnap.scanProgress.status,
    scannedMessages: finalSnap.scanProgress.scannedMessages,
    totalInboxMessages: finalSnap.scanProgress.totalInboxMessages,
    groups: finalSnap.emailGroups.map((g) => ({
      label: g.label,
      messages: g.messageCount,
      senders: g.senderCount,
    })),
    autoUnsubscribeReady: finalSnap.manifest.autoUnsubscribe.length,
    manualUnsubscribeCount: finalSnap.manifest.manualUnsubscribeQueue.length,
    todoCount: finalSnap.manifest.todos.length,
  }, null, 2));
}

main().catch((err) => {
  console.error('scan-all-gmail failed:', err);
  process.exit(1);
});
