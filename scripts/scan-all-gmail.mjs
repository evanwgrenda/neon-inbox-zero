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
 *   node scripts/scan-all-gmail.mjs [--data_dir <dir>] [--max-messages <N>] [--resume] [--all-mail] [--use-decisions|--no-decisions]
 */

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  classifyInbox,
  buildEmailGroups,
  buildGmailSenderSearchUrl,
  buildGmailThreadUrl,
} from '../src/classifier/index.mjs';
import { buildDryRunManifest } from '../src/executor/index.mjs';
import { exportTodosAndReport } from '../src/export/exporter.mjs';
import { createStore, atomicWriteJson } from '../server/store.mjs';

const PRIORITY_RANK = { P0: 0, P1: 1, P2: 2 };

export function parseArgs(argv) {
  const opts = {
    dataDir: '',
    maxMessages: 0, // 0 = scan ALL emails until exhausted
    resume: false,
    allMail: false,
    scope: 'inbox', // inbox | unread | promotions | all
    chunkSize: 120,
    concurrency: 6,
    exportDir: '',
    useDecisions: true,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--resume') opts.resume = true;
    else if (a === '--use-decisions') opts.useDecisions = true;
    else if (a === '--no-decisions') opts.useDecisions = false;
    else if (a.startsWith('--use-decisions=')) {
      const val = a.slice('--use-decisions='.length).toLowerCase();
      opts.useDecisions = val !== 'false' && val !== '0' && val !== 'no';
    } else if (a === '--all-mail') {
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

let cachedDecisionsMod;

async function loadDecisionsModule() {
  if (cachedDecisionsMod !== undefined) return cachedDecisionsMod;
  try {
    const mod = await import('../src/classifier/decisions.mjs');
    cachedDecisionsMod = typeof mod?.classifyWithDecisions === 'function' ? mod : null;
  } catch {
    cachedDecisionsMod = null;
  }
  return cachedDecisionsMod;
}

function buildManualReasonForItem(item, aggressiveness = 'ruthless') {
  if (item.reason && item.unsubscribeMethod === 'none' && item.category === 'cold_sales') {
    return 'No List-Unsubscribe header (1:1 cold sales outreach — block or reply stop)';
  }
  if (aggressiveness === 'review_first' && item.unsubscribeMethod === 'rfc8058') {
    return 'Review First policy requires manual approval before one-click unsubscribe';
  }
  switch (item.unsubscribeMethod) {
    case 'web_form':
      return 'Web preference center / confirmation form requires manual click';
    case 'mailto':
      return 'Mailto-only List-Unsubscribe (no RFC 8058 one-click POST endpoint)';
    case 'none':
      return 'Missing or unsafe List-Unsubscribe header';
    default:
      return 'Manual verification required';
  }
}

function normalizeProfileAggressiveness(profile = {}) {
  const rawAgg = String(profile?.aggressiveness || 'ruthless').trim().toLowerCase();
  if (rawAgg === 'balanced' || rawAgg === 'review_first' || rawAgg === 'review') {
    return rawAgg === 'review' ? 'review_first' : rawAgg;
  }
  return 'ruthless';
}

function gateDecisionItem(item) {
  if (!item || typeof item !== 'object') return item;
  const hasConfidence =
    typeof item.decisionConfidence === 'number' && Number.isFinite(item.decisionConfidence);
  const isAiDecision = item.decisionSource === 'gemini-decision-1' || hasConfidence;
  const hasHighConfidence = hasConfidence && item.decisionConfidence >= 0.85;

  if (
    isAiDecision &&
    !hasHighConfidence &&
    (item.category === 'sales_promo' || item.category === 'cold_sales')
  ) {
    return {
      ...item,
      category: 'needs_review',
      unsubscribeMethod: 'never',
      canAutoUnsubscribe: false,
      reason: item.reason || 'Calibrated confidence < 0.85 — held in needs_review',
    };
  }
  return item;
}

function rebuildClassifiedFromEnriched(classified, enrichedItems, profile = {}) {
  const gatedItems = enrichedItems.map(gateDecisionItem);
  const safeSenderBlocklist = new Set();
  for (let i = 0; i < gatedItems.length; i += 1) {
    const item = gatedItems[i];
    if (item?.senderEmail && (item.protected || item.category === 'actionable_todo')) {
      safeSenderBlocklist.add(item.senderEmail);
    }
  }

  const autoMap = new Map();
  const manualMap = new Map();
  const autoThreadSets = new Map();
  const manualThreadSets = new Map();
  const todos = [];
  const protectedItems = [];
  const uniqueSenders = new Set();
  const byCategory = {
    sales_promo: 0,
    cold_sales: 0,
    fyi_automated: 0,
    actionable_todo: 0,
    needs_review: 0,
  };
  const aggressiveness = normalizeProfileAggressiveness(profile);

  for (let i = 0; i < gatedItems.length; i += 1) {
    const item = gatedItems[i];
    if (!item || typeof item !== 'object') continue;
    if (item.senderEmail) uniqueSenders.add(item.senderEmail);
    if (Object.hasOwn(byCategory, item.category)) {
      byCategory[item.category] += 1;
    }
    if (item.protected) protectedItems.push(item);

    if (item.todo || item.category === 'actionable_todo') {
      const priority = item.priority || 'P2';
      todos.push({
        id: `todo_${item.id || todos.length + 1}`,
        messageId: item.id,
        threadId: item.threadId,
        sender: item.senderDisplay,
        senderEmail: item.senderEmail,
        domain: item.senderDomain,
        subject: item.subject,
        date: item.date,
        priority,
        bucket: priority === 'P0' ? 'P0 Today' : priority === 'P1' ? 'P1 This Week' : 'P2 Waiting',
        nextAction: item.nextAction || item.subject,
        threadUrl: buildGmailThreadUrl(item.threadId, item.id) || undefined,
        status: 'open',
        protected: Boolean(item.protected),
        decisionConfidence: item.decisionConfidence ?? null,
        decisionSource: item.decisionSource || 'deterministic',
      });
    }

    const isUnsubCategory = item.category === 'sales_promo' || item.category === 'cold_sales';
    if (!isUnsubCategory || item.protected) continue;
    if (item.senderEmail && safeSenderBlocklist.has(item.senderEmail)) continue;

    const senderKey = item.senderEmail || `msg_${item.id || i}`;
    const preferredHttps = item.headersParsed?.preferredHttpsUrl || null;
    const preferredMailto = item.headersParsed?.preferredMailtoUrl || null;
    const hasConfidence =
      typeof item.decisionConfidence === 'number' && Number.isFinite(item.decisionConfidence);
    const isAiDecision = item.decisionSource === 'gemini-decision-1' || hasConfidence;
    const hasHighConfidence = hasConfidence && item.decisionConfidence >= 0.85;

    const canAuto =
      Boolean(item.canAutoUnsubscribe) &&
      !item.protected &&
      item.unsubscribeMethod === 'rfc8058' &&
      aggressiveness !== 'review_first' &&
      Boolean(preferredHttps) &&
      (!isAiDecision || hasHighConfidence);

    if (canAuto) {
      const prev = manualMap.get(senderKey);
      if (prev) {
        const tSet = manualThreadSets.get(senderKey) || new Set(prev.threadIds);
        if (item.threadId && !tSet.has(item.threadId)) {
          tSet.add(item.threadId);
          prev.threadIds.push(item.threadId);
        }
        if (item.id) prev.messageIds.push(item.id);
        autoMap.set(senderKey, {
          id: `auto_${senderKey}`,
          sender: item.senderDisplay,
          senderEmail: item.senderEmail,
          domain: item.senderDomain,
          messageIds: prev.messageIds,
          threadIds: prev.threadIds,
          messageCount: prev.messageCount + 1,
          category: item.category,
          method: 'rfc8058',
          unsubscribeUrl: preferredHttps,
          mailtoUrl: preferredMailto,
          gmailUrl: buildGmailSenderSearchUrl(item.senderEmail, item.senderDomain),
          sampleSubject: item.subject,
          latestDate: item.date,
        });
        autoThreadSets.set(senderKey, tSet);
        manualMap.delete(senderKey);
        manualThreadSets.delete(senderKey);
      } else {
        const existing = autoMap.get(senderKey);
        if (existing) {
          if (item.id) existing.messageIds.push(item.id);
          if (item.threadId) {
            const tSet = autoThreadSets.get(senderKey);
            if (!tSet.has(item.threadId)) {
              tSet.add(item.threadId);
              existing.threadIds.push(item.threadId);
            }
          }
          existing.messageCount += 1;
          if (item.date && (!existing.latestDate || item.date > existing.latestDate)) {
            existing.latestDate = item.date;
            existing.sampleSubject = item.subject;
          }
        } else {
          const tSet = new Set();
          const threadIds = [];
          if (item.threadId) {
            tSet.add(item.threadId);
            threadIds.push(item.threadId);
          }
          autoThreadSets.set(senderKey, tSet);
          autoMap.set(senderKey, {
            id: `auto_${senderKey}`,
            sender: item.senderDisplay,
            senderEmail: item.senderEmail,
            domain: item.senderDomain,
            messageIds: item.id ? [item.id] : [],
            threadIds,
            messageCount: 1,
            category: item.category,
            method: 'rfc8058',
            unsubscribeUrl: preferredHttps,
            mailtoUrl: preferredMailto,
            gmailUrl: buildGmailSenderSearchUrl(item.senderEmail, item.senderDomain),
            sampleSubject: item.subject,
            latestDate: item.date,
          });
        }
      }
    } else {
      const existingAuto = autoMap.get(senderKey);
      if (existingAuto) {
        if (item.id) existingAuto.messageIds.push(item.id);
        if (item.threadId) {
          const tSet = autoThreadSets.get(senderKey);
          if (!tSet.has(item.threadId)) {
            tSet.add(item.threadId);
            existingAuto.threadIds.push(item.threadId);
          }
        }
        existingAuto.messageCount += 1;
      } else {
        const existingManual = manualMap.get(senderKey);
        if (existingManual) {
          if (item.id) existingManual.messageIds.push(item.id);
          if (item.threadId) {
            const tSet = manualThreadSets.get(senderKey);
            if (!tSet.has(item.threadId)) {
              tSet.add(item.threadId);
              existingManual.threadIds.push(item.threadId);
            }
          }
          existingManual.messageCount += 1;
          if (!existingManual.unsubscribeUrl && (preferredHttps || preferredMailto)) {
            existingManual.unsubscribeUrl = preferredHttps || preferredMailto;
          }
          if (item.date && (!existingManual.latestDate || item.date > existingManual.latestDate)) {
            existingManual.latestDate = item.date;
            existingManual.sampleSubject = item.subject;
          }
        } else {
          const method = item.unsubscribeMethod || 'none';
          const tSet = new Set();
          const threadIds = [];
          if (item.threadId) {
            tSet.add(item.threadId);
            threadIds.push(item.threadId);
          }
          manualThreadSets.set(senderKey, tSet);
          manualMap.set(senderKey, {
            id: `manual_${senderKey}`,
            sender: item.senderDisplay,
            senderEmail: item.senderEmail,
            domain: item.senderDomain,
            messageIds: item.id ? [item.id] : [],
            threadIds,
            messageCount: 1,
            category: item.category,
            method,
            unsubscribeUrl: preferredHttps || preferredMailto || null,
            mailtoUrl: preferredMailto,
            gmailUrl: buildGmailSenderSearchUrl(item.senderEmail, item.senderDomain),
            failureReason: buildManualReasonForItem(item, aggressiveness),
            status: 'pending',
            sampleSubject: item.subject,
            latestDate: item.date,
          });
        }
      }
    }
  }

  todos.sort((a, b) => {
    const rankDiff = (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9);
    if (rankDiff !== 0) return rankDiff;
    const da = a.date ? String(a.date) : '';
    const db = b.date ? String(b.date) : '';
    return db < da ? -1 : db > da ? 1 : 0;
  });

  const autoCandidates = [...autoMap.values()];
  const manualCandidates = [...manualMap.values()];

  return {
    ...classified,
    classified: gatedItems,
    autoCandidates,
    manualCandidates,
    todos,
    protectedItems,
    stats: {
      totalMessages: gatedItems.length,
      uniqueSenders: uniqueSenders.size,
      byCategory,
      autoCandidateSenders: autoCandidates.length,
      manualCandidateSenders: manualCandidates.length,
      todoCount: todos.length,
      protectedCount: protectedItems.length,
      needsReviewCount: byCategory.needs_review,
    },
  };
}

export async function enrichClassifiedWithDecisions(
  classified,
  profile = {},
  { useDecisions = true, decisionState = null, decisionsLoader = loadDecisionsModule } = {},
) {
  if (!useDecisions || decisionState?.disabled) {
    return { classified, decisionSummary: { enabled: false, evaluatedCount: 0 } };
  }

  const decisionsMod = await decisionsLoader();
  if (!decisionsMod || typeof decisionsMod.classifyWithDecisions !== 'function') {
    return { classified, decisionSummary: { enabled: false, evaluatedCount: 0 } };
  }

  const cache = decisionState?.cache instanceof Map ? decisionState.cache : null;
  const baseItems = Array.isArray(classified?.classified) ? classified.classified : [];
  const mergedItems = baseItems.map((item) => {
    if (cache && item?.id && cache.has(item.id)) {
      return cache.get(item.id);
    }
    return item;
  });

  const uncachedItems = cache
    ? mergedItems.filter((item) => !item?.id || !cache.has(item.id))
    : mergedItems;

  let evaluatedCount = 0;
  if (uncachedItems.length > 0) {
    try {
      const result = await decisionsMod.classifyWithDecisions(uncachedItems, profile);
      if (!result || result.enabled === false) {
        if (decisionState) decisionState.disabled = true;
        return { classified, decisionSummary: { enabled: false, evaluatedCount: 0 } };
      }

      evaluatedCount = Number(result.evaluatedCount || 0);
      const enrichedBatch = Array.isArray(result.enrichedItems) ? result.enrichedItems : uncachedItems;
      const byId = new Map();
      for (let i = 0; i < enrichedBatch.length; i += 1) {
        const enriched = enrichedBatch[i];
        if (enriched?.id) byId.set(enriched.id, enriched);
        if (cache && enriched?.id) cache.set(enriched.id, enriched);
      }

      if (cache) {
        for (let i = 0; i < uncachedItems.length; i += 1) {
          const item = uncachedItems[i];
          if (item?.id && !cache.has(item.id)) cache.set(item.id, item);
        }
      }

      for (let i = 0; i < mergedItems.length; i += 1) {
        const item = mergedItems[i];
        if (item?.id && byId.has(item.id)) {
          mergedItems[i] = byId.get(item.id);
        } else if (!cache && enrichedBatch[i]) {
          mergedItems[i] = enrichedBatch[i];
        }
      }
    } catch (err) {
      console.warn(`Decisions API enrichment failed (${err?.message || err}) — falling back to deterministic-only.`);
      if (decisionState) decisionState.disabled = true;
      return { classified, decisionSummary: { enabled: false, evaluatedCount: 0 } };
    }
  }

  const rebuilt = rebuildClassifiedFromEnriched(classified, mergedItems, profile);
  return {
    classified: rebuilt,
    decisionSummary: { enabled: true, evaluatedCount },
  };
}

async function syncAndSaveCheckpoint({
  store,
  checkpointPath,
  messagesById,
  oldestEpochSec,
  totalInboxMessages,
  status,
  scope,
  exportDir,
  useDecisions = true,
  decisionState = null,
}) {
  const { profile, state: existingState } = await store.getSnapshot();
  const messages = Array.from(messagesById.values());
  const rawClassified = classifyInbox(messages, profile);
  const { classified, decisionSummary } = await enrichClassifiedWithDecisions(rawClassified, profile, {
    useDecisions,
    decisionState,
  });
  const manifest = buildDryRunManifest(classified, profile);
  const emailGroups = buildEmailGroups(classified.classified, { maxSendersPerGroup: 500 });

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

  return { classified, manifest, emailGroups, scanProgress, stagedAutoQueue, decisionSummary };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const store = createStore(opts.dataDir);
  const checkpointPath = path.join(opts.dataDir, 'scan-checkpoint.json');
  const pauseFile = path.join(opts.dataDir, 'scan.pause');
  fs.rmSync(pauseFile, { force: true });
  const decisionState = { disabled: !opts.useDecisions, cache: new Map() };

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
            useDecisions: opts.useDecisions,
            decisionState,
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
        useDecisions: opts.useDecisions,
        decisionState,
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
    useDecisions: opts.useDecisions,
    decisionState,
  });

  console.log('\n=== SCAN WAVE COMPLETE ===');
  console.log(JSON.stringify({
    status: finalSnap.scanProgress.status,
    scannedMessages: finalSnap.scanProgress.scannedMessages,
    totalInboxMessages: finalSnap.scanProgress.totalInboxMessages,
    decisionsEnabled: finalSnap.decisionSummary.enabled,
    decisionsEvaluated: finalSnap.decisionSummary.evaluatedCount,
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

const isEntrypoint = Boolean(
  process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href,
);
if (isEntrypoint) {
  main().catch((err) => {
    console.error('scan-all-gmail failed:', err);
    process.exit(1);
  });
}
