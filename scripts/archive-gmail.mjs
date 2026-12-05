#!/usr/bin/env node
/**
 * Reversible Batch-Archive Helper for Neon Inbox Zero.
 * Removes the INBOX label (never deletes!) in chunks of 200 via `gmail mutate batch-modify`,
 * logs every batch to `ledger.jsonl`, and updates `state.json`.
 *
 * Usage:
 *   node scripts/archive-gmail.mjs --query "in:inbox from:offers@shop.com" --approved
 *   node scripts/archive-gmail.mjs --sender "offers@shop.com" --approved
 *   node scripts/archive-gmail.mjs --senders "a@x.com,b@y.com" --approved
 *   node scripts/archive-gmail.mjs --senders-file ./senders.json --approved
 *   node scripts/archive-gmail.mjs --category sales_promo --approved
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from '../server/store.mjs';

const __filename = fileURLToPath(import.meta.url);

export function parseArgs(argv) {
  const opts = {
    dataDir: '',
    query: '',
    sender: '',
    senders: '',
    sendersFile: '',
    category: '',
    approved: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--approved') opts.approved = true;
    else if (a.startsWith('--data_dir=')) opts.dataDir = a.slice('--data_dir='.length);
    else if (a === '--data_dir' && argv[i + 1]) opts.dataDir = argv[++i];
    else if (a.startsWith('--query=')) opts.query = a.slice('--query='.length);
    else if (a === '--query' && argv[i + 1]) opts.query = argv[++i];
    else if (a.startsWith('--sender=')) opts.sender = a.slice('--sender='.length);
    else if (a === '--sender' && argv[i + 1]) opts.sender = argv[++i];
    else if (a.startsWith('--senders=')) opts.senders = a.slice('--senders='.length);
    else if (a === '--senders' && argv[i + 1]) opts.senders = argv[++i];
    else if (a.startsWith('--senders-file=')) opts.sendersFile = a.slice('--senders-file='.length);
    else if (a === '--senders-file' && argv[i + 1]) opts.sendersFile = argv[++i];
    else if (a.startsWith('--category=')) opts.category = a.slice('--category='.length);
    else if (a === '--category' && argv[i + 1]) opts.category = argv[++i];
  }
  if (!opts.dataDir) {
    const agyPluginData = path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'neon-inbox-zero');
    opts.dataDir = fs.existsSync(agyPluginData) ? agyPluginData : path.join(os.homedir(), '.neon-inbox-zero');
  }
  return opts;
}

function normalizeSenderTarget(raw) {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return '';
    const angleMatch = trimmed.match(/<([^>]+)>/);
    return (angleMatch ? angleMatch[1] : trimmed).trim();
  }
  if (raw && typeof raw === 'object') {
    if (typeof raw.senderEmail === 'string' && raw.senderEmail.trim()) return raw.senderEmail.trim();
    if (typeof raw.email === 'string' && raw.email.trim()) return raw.email.trim();
    if (typeof raw.domain === 'string' && raw.domain.trim()) {
      const d = raw.domain.trim().replace(/^@/, '');
      return d ? `@${d}` : '';
    }
    if (typeof raw.sender === 'string' && raw.sender.trim()) return normalizeSenderTarget(raw.sender);
  }
  return '';
}

export function loadSendersList({ sender = '', senders = '', sendersFile = '' } = {}) {
  const seen = new Set();
  const out = [];

  const pushTarget = (raw) => {
    const target = normalizeSenderTarget(raw);
    if (!target) return;
    const key = target.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(target);
  };

  if (sender) pushTarget(sender);

  if (senders) {
    for (const part of senders.split(',')) {
      pushTarget(part);
    }
  }

  if (sendersFile) {
    const rawText = fs.readFileSync(path.resolve(sendersFile), 'utf8').trim();
    if (rawText) {
      if (rawText.startsWith('[') || rawText.startsWith('{')) {
        const parsed = JSON.parse(rawText);
        const list = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed?.senders)
            ? parsed.senders
            : Array.isArray(parsed?.senderIds)
              ? parsed.senderIds
              : [];
        for (const entry of list) pushTarget(entry);
      } else {
        for (const line of rawText.split(/\r?\n/)) {
          const clean = line.trim();
          if (!clean || clean.startsWith('#')) continue;
          for (const part of clean.split(',')) pushTarget(part);
        }
      }
    }
  }

  return out;
}

export function buildSenderQueries(targets, batchSize = 20) {
  const list = Array.isArray(targets) ? targets.filter(Boolean) : [];
  const queries = [];
  for (let i = 0; i < list.length; i += batchSize) {
    const batch = list.slice(i, i + batchSize);
    if (batch.length === 1) {
      queries.push(`in:inbox from:${batch[0]}`);
    } else {
      queries.push(`in:inbox (${batch.map((t) => `from:${t}`).join(' OR ')})`);
    }
  }
  return queries;
}

function searchAllMatchingIds(query, max = 5000) {
  const all = new Set();
  const raw = execFileSync('gmail', ['readonly', 'search', query, '--max', String(max), '--json'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const parsed = JSON.parse(raw);
  for (const item of Array.isArray(parsed) ? parsed : []) {
    if (item?.id) all.add(item.id);
  }
  return Array.from(all);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.approved) {
    console.error('Refused: pass --approved to archive messages (reversible: removes INBOX label only).');
    process.exit(1);
  }

  const store = createStore(opts.dataDir);
  let ids = [];
  let label = '';
  let senderTargets = [];

  if (opts.query) {
    label = `query:${opts.query}`;
    ids = searchAllMatchingIds(opts.query);
  } else if (opts.sender || opts.senders || opts.sendersFile) {
    senderTargets = loadSendersList(opts);
    if (senderTargets.length === 0) {
      console.error('No valid senders provided via --sender, --senders, or --senders-file.');
      process.exit(1);
    }
    label =
      senderTargets.length === 1
        ? `sender:${senderTargets[0]}`
        : `senders:${senderTargets.length}`;
    const idSet = new Set();
    for (const q of buildSenderQueries(senderTargets)) {
      for (const id of searchAllMatchingIds(q)) idSet.add(id);
    }
    ids = Array.from(idSet);
  } else if (opts.category) {
    label = `category:${opts.category}`;
    const { state } = await store.getSnapshot();
    const grp = (state.emailGroups || []).find((g) => g.id === opts.category || g.category === opts.category);
    if (!grp) {
      console.error(`Category group "${opts.category}" not found in state.json.`);
      process.exit(1);
    }
    senderTargets = (grp.senders || [])
      .map((s) => s.senderEmail || (s.domain ? `@${s.domain}` : ''))
      .filter(Boolean);
    const idSet = new Set();
    for (const q of buildSenderQueries(senderTargets)) {
      for (const id of searchAllMatchingIds(q)) idSet.add(id);
    }
    ids = Array.from(idSet);
  } else {
    console.error('Provide --query, --sender, --senders, --senders-file, or --category.');
    process.exit(1);
  }

  let archived = 0;
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    execFileSync(
      'gmail',
      ['mutate', 'batch-modify', chunk.join(','), '--remove-labels', 'INBOX'],
      { encoding: 'utf8', stdio: 'pipe' },
    );
    archived += chunk.length;
  }

  await store.appendLedger({
    type: 'batch_archive',
    label,
    archivedCount: archived,
    ...(senderTargets.length > 0 ? { sendersCount: senderTargets.length, sendersSample: senderTargets.slice(0, 20) } : {}),
    messageIdsSample: ids.slice(0, 20),
  });

  console.log(
    JSON.stringify({
      ok: true,
      label,
      archivedCount: archived,
      ...(senderTargets.length > 0 ? { sendersCount: senderTargets.length } : {}),
    }),
  );
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename);
  } catch {
    return path.resolve(process.argv[1]) === __filename;
  }
}

if (isMainModule()) {
  main().catch((err) => {
    console.error('archive-gmail failed:', err);
    process.exit(1);
  });
}
