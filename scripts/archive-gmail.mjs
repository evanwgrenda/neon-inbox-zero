#!/usr/bin/env node
/**
 * Reversible Batch-Archive Helper for Neon Inbox Zero.
 * Removes the INBOX label (never deletes!) in chunks of 500 via `gmail mutate batch-modify`,
 * logs every batch to `ledger.jsonl`, and updates `state.json`.
 *
 * Usage:
 *   node scripts/archive-gmail.mjs --query "in:inbox from:offers@shop.com" --approved
 *   node scripts/archive-gmail.mjs --sender "offers@shop.com" --approved
 *   node scripts/archive-gmail.mjs --category sales_promo --approved
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStore } from '../server/store.mjs';

function parseArgs(argv) {
  const opts = { dataDir: '', query: '', sender: '', category: '', approved: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--approved') opts.approved = true;
    else if (a.startsWith('--data_dir=')) opts.dataDir = a.slice('--data_dir='.length);
    else if (a === '--data_dir' && argv[i + 1]) opts.dataDir = argv[++i];
    else if (a.startsWith('--query=')) opts.query = a.slice('--query='.length);
    else if (a === '--query' && argv[i + 1]) opts.query = argv[++i];
    else if (a.startsWith('--sender=')) opts.sender = a.slice('--sender='.length);
    else if (a === '--sender' && argv[i + 1]) opts.sender = argv[++i];
    else if (a.startsWith('--category=')) opts.category = a.slice('--category='.length);
    else if (a === '--category' && argv[i + 1]) opts.category = argv[++i];
  }
  if (!opts.dataDir) {
    const agyPluginData = path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'neon-inbox-zero');
    opts.dataDir = fs.existsSync(agyPluginData) ? agyPluginData : path.join(os.homedir(), '.neon-inbox-zero');
  }
  return opts;
}

function searchAllMatchingIds(query) {
  const all = new Set();
  const raw = execFileSync('gmail', ['readonly', 'search', query, '--max', '500', '--json'], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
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

  if (opts.query) {
    label = `query:${opts.query}`;
    ids = searchAllMatchingIds(opts.query);
  } else if (opts.sender) {
    const q = `in:inbox from:${opts.sender}`;
    label = `sender:${opts.sender}`;
    ids = searchAllMatchingIds(q);
  } else if (opts.category) {
    label = `category:${opts.category}`;
    const { state } = await store.getSnapshot();
    const grp = (state.emailGroups || []).find((g) => g.id === opts.category || g.category === opts.category);
    if (!grp) {
      console.error(`Category group "${opts.category}" not found in state.json.`);
      process.exit(1);
    }
    const queries = (grp.senders || [])
      .map((s) => s.senderEmail || (s.domain ? `@${s.domain}` : ''))
      .filter(Boolean);
    const idSet = new Set();
    for (const target of queries) {
      for (const id of searchAllMatchingIds(`in:inbox from:${target}`)) idSet.add(id);
    }
    ids = Array.from(idSet);
  } else {
    console.error('Provide --query, --sender, or --category.');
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
    messageIdsSample: ids.slice(0, 20),
  });

  console.log(JSON.stringify({ ok: true, label, archivedCount: archived }));
}

main().catch((err) => {
  console.error('archive-gmail failed:', err);
  process.exit(1);
});
