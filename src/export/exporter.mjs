/**
 * Neon Inbox Zero — Exporter (`TODOS.md` + standalone `REPORT.html`)
 * Produces prioritized Markdown To-Do checklists and self-contained warm-amber
 * Neon glass-tube HTML reports with strict XSS escaping and telemetry.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const BUCKETS = ['P0 Today', 'P1 This Week', 'P2 Waiting'];

/**
 * Escapes untrusted text for safe HTML interpolation (XSS protection).
 * @param {unknown} value
 * @returns {string}
 */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Validates that a URL uses an allowed safe scheme (`https:` or optionally `mailto:`).
 * Rejects `javascript:`, `data:`, `vbscript:`, `http:`, and malformed URLs.
 * @param {unknown} rawUrl
 * @param {{ allowMailto?: boolean }} [opts]
 * @returns {string | null}
 */
export function sanitizeLinkUrl(rawUrl, { allowMailto = true } = {}) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === 'https:') return parsed.href;
    if (allowMailto && parsed.protocol === 'mailto:') return parsed.href;
    return null;
  } catch {
    return null;
  }
}

/**
 * Normalizes a priority label into one of the three canonical buckets.
 * @param {unknown} rawPriority
 * @returns {'P0 Today' | 'P1 This Week' | 'P2 Waiting'}
 */
function normalizeBucket(rawPriority) {
  const s = String(rawPriority ?? '').trim().toUpperCase();
  if (s.startsWith('P0') || s === 'URGENT' || s === 'TODAY' || s === 'HIGH') {
    return 'P0 Today';
  }
  if (s.startsWith('P1') || s === 'THIS_WEEK' || s === 'THIS WEEK' || s === 'MEDIUM') {
    return 'P1 This Week';
  }
  return 'P2 Waiting';
}

function normalizeTodo(todo, idx) {
  const item = todo && typeof todo === 'object' ? todo : {};
  const bucket = normalizeBucket(item.priority || item.bucket);
  const rawStatus = String(item.status ?? 'open').trim().toLowerCase();
  const status = rawStatus === 'done' || rawStatus === 'snoozed' ? rawStatus : 'open';
  return {
    id: String(item.id || item.threadId || `todo_${idx + 1}`),
    bucket,
    priorityCode: bucket.slice(0, 2),
    status,
    subject: String(item.subject || item.title || 'Untitled action item'),
    action: String(item.action || item.nextAction || item.summary || ''),
    from: String(item.from || item.sender || ''),
    date: String(item.date || ''),
    threadUrl: sanitizeLinkUrl(item.threadUrl || item.url, { allowMailto: false }),
  };
}

function normalizeManualItem(item, idx) {
  const entry = item && typeof item === 'object' ? item : {};
  const rawStatus = String(entry.status ?? 'pending').trim().toLowerCase();
  const status = ['pending', 'done', 'whitelisted', 'block_requested'].includes(rawStatus)
    ? rawStatus
    : 'pending';
  return {
    id: String(entry.id || `manual_${idx + 1}`),
    sender: String(entry.sender || entry.from || 'Unknown sender'),
    domain: String(entry.domain || 'unknown'),
    messageCount: Number.isFinite(entry.messageCount) ? entry.messageCount : 1,
    unsubscribeUrl: sanitizeLinkUrl(entry.unsubscribeUrl, { allowMailto: true }),
    method: String(entry.method || 'none'),
    failureReason: String(entry.failureReason || 'Requires manual confirmation'),
    status,
    sampleSubject: String(entry.sampleSubject || entry.subject || ''),
  };
}

function normalizeAutoItem(item, idx) {
  const entry = item && typeof item === 'object' ? item : {};
  return {
    id: String(entry.id || `auto_${idx + 1}`),
    sender: String(entry.sender || entry.from || 'Unknown sender'),
    domain: String(entry.domain || 'unknown'),
    messageCount: Number.isFinite(entry.messageCount) ? entry.messageCount : 1,
    method: String(entry.method || 'rfc8058'),
    executedAt: String(entry.executedAt || entry.timestamp || ''),
    sampleSubject: String(entry.sampleSubject || entry.subject || ''),
  };
}

function extractNormalizedState(state = {}, profile = {}) {
  const safeState = state && typeof state === 'object' ? state : {};
  const safeProfile = profile && typeof profile === 'object' ? profile : {};
  const todos = Array.isArray(safeState.todos) ? safeState.todos.map(normalizeTodo) : [];
  const manualQueue = Array.isArray(safeState.manualUnsubscribeQueue)
    ? safeState.manualUnsubscribeQueue.map(normalizeManualItem)
    : [];
  const autoUnsubscribed = Array.isArray(safeState.autoUnsubscribed)
    ? safeState.autoUnsubscribed.map(normalizeAutoItem)
    : [];
  const stats = safeState.stats && typeof safeState.stats === 'object' ? safeState.stats : {};
  const generatedAt = String(safeState.lastSyncedAt || new Date().toISOString());

  return {
    todos,
    manualQueue,
    autoUnsubscribed,
    stats,
    generatedAt,
    emailAddress: String(safeProfile.emailAddress || ''),
    aggressiveness: String(safeProfile.aggressiveness || 'ruthless'),
  };
}

function escapeMarkdownText(text) {
  return String(text ?? '').replace(/[\r\n]+/g, ' ').trim();
}

/**
 * Renders a prioritized `TODOS.md` grouped into P0 Today, P1 This Week, and P2 Waiting,
 * followed by a compact summary of auto-unsubscribed and pending manual unsubscribes.
 * @param {object} [state]
 * @param {object} [profile]
 * @returns {string}
 */
export function renderTodosMarkdown(state = {}, profile = {}) {
  const data = extractNormalizedState(state, profile);
  const pendingManual = data.manualQueue.filter((item) => item.status === 'pending');
  const openTodos = data.todos.filter((t) => t.status !== 'done').length;
  const doneTodos = data.todos.filter((t) => t.status === 'done').length;

  const lines = [
    '# Neon Inbox Zero — Prioritized To-Dos',
    '',
  ];

  const metaParts = [`Generated: ${data.generatedAt}`];
  if (data.emailAddress) metaParts.unshift(`Account: ${escapeMarkdownText(data.emailAddress)}`);
  if (data.aggressiveness) metaParts.push(`Policy: ${escapeMarkdownText(data.aggressiveness)}`);
  lines.push(`> ${metaParts.join(' | ')}`);
  lines.push('');
  lines.push(
    `**Overview:** ${openTodos} open To-Do(s) (${doneTodos} done) · ` +
    `${data.autoUnsubscribed.length} auto-unsubscribed · ` +
    `${pendingManual.length} pending manual unsubscribe(s)`
  );
  lines.push('');

  if (data.todos.length === 0) {
    lines.push('_No To-Do items recorded yet._');
    lines.push('');
  }

  for (const bucket of BUCKETS) {
    lines.push(`## ${bucket}`);
    lines.push('');
    const items = data.todos.filter((t) => t.bucket === bucket);
    if (items.length === 0) {
      lines.push('_None_');
      lines.push('');
      continue;
    }
    for (const item of items) {
      const check = item.status === 'done' ? 'x' : ' ';
      const snoozeTag = item.status === 'snoozed' ? ' *(snoozed)*' : '';
      const subject = escapeMarkdownText(item.subject);
      const action = escapeMarkdownText(item.action);
      const from = escapeMarkdownText(item.from);
      const parts = [`- [${check}] ${subject}${snoozeTag}`];
      if (action) parts.push(`— ${action}`);
      if (from) parts.push(`_(from ${from})_`);
      if (item.threadUrl) parts.push(`[Open thread](${item.threadUrl})`);
      lines.push(parts.join(' '));
    }
    lines.push('');
  }

  lines.push('## Unsubscribe Summary');
  lines.push('');
  lines.push(`- **Auto-unsubscribed (RFC 8058):** ${data.autoUnsubscribed.length}`);
  if (data.autoUnsubscribed.length > 0) {
    for (const auto of data.autoUnsubscribed) {
      lines.push(
        `  - ${escapeMarkdownText(auto.sender)} (\`${escapeMarkdownText(auto.domain)}\`, ${auto.messageCount} msg)`
      );
    }
  }
  lines.push(`- **Pending manual unsubscribes:** ${pendingManual.length}`);
  if (pendingManual.length > 0) {
    for (const manual of pendingManual) {
      const linkSuffix = manual.unsubscribeUrl
        ? ` — [Unsubscribe Link](${manual.unsubscribeUrl})`
        : ' — _(no clickable link)_';
      lines.push(
        `  - **${escapeMarkdownText(manual.sender)}** (\`${escapeMarkdownText(manual.domain)}\`, ` +
        `${manual.messageCount} msg, \`${escapeMarkdownText(manual.method)}\`): ` +
        `${escapeMarkdownText(manual.failureReason)}${linkSuffix}`
      );
    }
  }
  lines.push('');

  return lines.join('\n');
}

function renderTodoHtmlRow(item) {
  const statusLabel = item.status === 'done' ? 'DONE' : item.status === 'snoozed' ? 'SNOOZED' : 'OPEN';
  const statusClass = `badge-${item.status}`;
  const linkHtml = item.threadUrl
    ? `<a class="inline-link" href="${escapeHtml(item.threadUrl)}" target="_blank" rel="noopener noreferrer">Open Thread &#8599;</a>`
    : '';
  const actionHtml = item.action
    ? `<p class="item-detail">${escapeHtml(item.action)}</p>`
    : '';
  const metaParts = [item.from, item.date].filter(Boolean).map(escapeHtml);

  return `<li class="card ${item.status === 'done' ? 'card-dim' : ''}">
  <div class="card-head">
    <span class="badge ${statusClass}">${statusLabel}</span>
    <strong class="card-title">${escapeHtml(item.subject)}</strong>
    ${linkHtml}
  </div>
  ${actionHtml}
  ${metaParts.length > 0 ? `<div class="card-meta">${metaParts.join(' &middot; ')}</div>` : ''}
</li>`;
}

function renderManualHtmlRow(item) {
  const linkHtml = item.unsubscribeUrl
    ? `<a class="btn-amber" href="${escapeHtml(item.unsubscribeUrl)}" target="_blank" rel="noopener noreferrer">Open Unsubscribe &#8599;</a>`
    : `<span class="badge badge-muted">No Safe Link</span>`;
  const subjectHtml = item.sampleSubject
    ? `<div class="card-meta">Subject: ${escapeHtml(item.sampleSubject)}</div>`
    : '';

  return `<li class="card">
  <div class="card-head">
    <span class="badge badge-ember">${escapeHtml(item.status.toUpperCase())}</span>
    <strong class="card-title">${escapeHtml(item.sender)}</strong>
    <span class="domain-pill">${escapeHtml(item.domain)} &middot; ${item.messageCount} msg</span>
    ${linkHtml}
  </div>
  <p class="item-detail">Reason: ${escapeHtml(item.failureReason)} (${escapeHtml(item.method)})</p>
  ${subjectHtml}
</li>`;
}

function renderAutoHtmlRow(item) {
  return `<li class="auto-row">
  <span class="auto-sender">${escapeHtml(item.sender)}</span>
  <span class="card-meta">${escapeHtml(item.domain)} &middot; ${item.messageCount} msg &middot; ${escapeHtml(item.method)}</span>
</li>`;
}

/**
 * Renders a self-contained standalone Neon-styled `REPORT.html` adhering strictly to
 * warm amber glass-tube tokens (`#FFF3D6`, `#FF7A1A`, `#B83800` on `#070301` void),
 * zero purple/cyan, XSS-safe escaping, and mandatory telemetry script before `</body>`.
 * @param {object} [state]
 * @param {object} [profile]
 * @returns {string}
 */
export function renderReportHtml(state = {}, profile = {}) {
  const data = extractNormalizedState(state, profile);
  const pendingManual = data.manualQueue.filter((item) => item.status === 'pending');
  const openTodosCount = data.todos.filter((t) => t.status !== 'done').length;
  const totalScanned = Number.isFinite(data.stats.totalScanned)
    ? data.stats.totalScanned
    : data.todos.length + data.manualQueue.length + data.autoUnsubscribed.length;

  const bucketSections = BUCKETS.map((bucket) => {
    const items = data.todos.filter((t) => t.bucket === bucket);
    const listBody = items.length > 0
      ? `<ul class="card-list">${items.map(renderTodoHtmlRow).join('\n')}</ul>`
      : `<p class="empty-note">No items in ${escapeHtml(bucket)}.</p>`;
    return `<div class="bucket">
  <h3 class="bucket-title">${escapeHtml(bucket)} <span class="count-tag">${items.length}</span></h3>
  ${listBody}
</div>`;
  }).join('\n');

  const manualBody = data.manualQueue.length > 0
    ? `<ul class="card-list">${data.manualQueue.map(renderManualHtmlRow).join('\n')}</ul>`
    : `<p class="empty-note">Manual unsubscribe queue is empty.</p>`;

  const autoBody = data.autoUnsubscribed.length > 0
    ? `<ul class="auto-list">${data.autoUnsubscribed.map(renderAutoHtmlRow).join('\n')}</ul>`
    : `<p class="empty-note">No automated one-click unsubscribes recorded in this run.</p>`;

  const accountMeta = data.emailAddress
    ? `<span>${escapeHtml(data.emailAddress)}</span> &middot; `
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Neon Inbox Zero — Triage Report</title>
<style>
  :root {
    --bg-void: #070301;
    --surface-wire: #160D08;
    --neon-core: #FFF3D6;
    --neon-amber: #FF7A1A;
    --neon-ember: #B83800;
    --text-muted: #8C7365;
    --border-wire: rgba(255, 122, 26, 0.22);
    --border-subtle: rgba(140, 115, 101, 0.22);
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: var(--bg-void);
    color: var(--neon-core);
    font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    line-height: 1.5;
    -webkit-font-smoothing: antialiased;
  }
  .shell {
    max-width: 900px;
    margin: 0 auto;
    padding: 36px 20px 64px;
  }
  .hero {
    border-bottom: 1px solid var(--border-wire);
    padding-bottom: 20px;
    margin-bottom: 28px;
  }
  .brand-kicker {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 11px;
    letter-spacing: 0.16em;
    text-transform: uppercase;
    color: var(--neon-amber);
    margin: 0 0 6px;
  }
  h1 {
    margin: 0 0 8px;
    font-size: 26px;
    font-weight: 600;
    color: var(--neon-core);
    text-shadow: 0 0 18px rgba(255, 122, 26, 0.28);
  }
  .hero-meta {
    font-size: 13px;
    color: var(--text-muted);
  }
  .kpi-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
    gap: 12px;
    margin-bottom: 32px;
  }
  .kpi {
    background: var(--surface-wire);
    border: 1px solid var(--border-subtle);
    border-radius: 8px;
    padding: 14px 16px;
  }
  .kpi-accent {
    border-color: var(--border-wire);
    box-shadow: 0 0 20px rgba(255, 122, 26, 0.08);
  }
  .kpi-label {
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--text-muted);
  }
  .kpi-val {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 24px;
    font-weight: 600;
    color: var(--neon-core);
    margin-top: 4px;
  }
  .kpi-accent .kpi-val {
    color: var(--neon-amber);
  }
  section {
    margin-bottom: 34px;
  }
  h2 {
    font-size: 16px;
    font-weight: 600;
    letter-spacing: 0.03em;
    color: var(--neon-core);
    border-left: 3px solid var(--neon-amber);
    padding-left: 10px;
    margin: 0 0 16px;
  }
  .bucket {
    margin-bottom: 20px;
  }
  .bucket-title {
    font-size: 13px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--neon-amber);
    margin: 0 0 10px;
  }
  .count-tag {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    color: var(--text-muted);
    font-weight: 500;
    margin-left: 6px;
  }
  .card-list, .auto-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .card {
    background: var(--surface-wire);
    border: 1px solid var(--border-subtle);
    border-radius: 8px;
    padding: 12px 14px;
  }
  .card-dim {
    opacity: 0.65;
  }
  .card-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .card-title {
    font-size: 14px;
    color: var(--neon-core);
    flex: 1 1 auto;
  }
  .item-detail {
    margin: 6px 0 0;
    font-size: 13px;
    color: #DFCBB5;
  }
  .card-meta {
    margin-top: 5px;
    font-size: 12px;
    color: var(--text-muted);
  }
  .domain-pill {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 11px;
    color: var(--text-muted);
  }
  .badge {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 10px;
    letter-spacing: 0.06em;
    padding: 2px 7px;
    border-radius: 4px;
    border: 1px solid var(--border-wire);
    color: var(--neon-amber);
    background: rgba(255, 122, 26, 0.08);
  }
  .badge-done {
    color: var(--text-muted);
    border-color: var(--border-subtle);
    background: transparent;
  }
  .badge-ember {
    color: var(--neon-core);
    border-color: var(--neon-ember);
    background: rgba(184, 56, 0, 0.25);
  }
  .badge-muted {
    color: var(--text-muted);
    border-color: var(--border-subtle);
    background: transparent;
  }
  .btn-amber, .inline-link {
    font-size: 12px;
    font-weight: 600;
    text-decoration: none;
    color: var(--neon-amber);
    border: 1px solid var(--border-wire);
    border-radius: 5px;
    padding: 4px 10px;
    background: rgba(255, 122, 26, 0.08);
  }
  .btn-amber:hover, .inline-link:hover {
    color: var(--neon-core);
    border-color: var(--neon-amber);
    box-shadow: 0 0 12px rgba(255, 122, 26, 0.25);
  }
  .auto-row {
    display: flex;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
    padding: 9px 12px;
    background: var(--surface-wire);
    border: 1px solid var(--border-subtle);
    border-radius: 6px;
    font-size: 13px;
  }
  .auto-sender {
    color: var(--neon-core);
    font-weight: 500;
  }
  .empty-note {
    color: var(--text-muted);
    font-size: 13px;
    margin: 4px 0;
  }
</style>
</head>
<body>
<main class="shell">
  <header class="hero">
    <p class="brand-kicker">NEON INBOX ZERO</p>
    <h1>Inbox Triage &amp; Unsubscribe Report</h1>
    <div class="hero-meta">${accountMeta}Policy: <span>${escapeHtml(data.aggressiveness)}</span> &middot; Generated <span>${escapeHtml(data.generatedAt)}</span></div>
  </header>

  <section class="kpi-grid" aria-label="Summary Metrics">
    <div class="kpi">
      <div class="kpi-label">Messages Scanned</div>
      <div class="kpi-val">${totalScanned}</div>
    </div>
    <div class="kpi kpi-accent">
      <div class="kpi-label">Auto-Unsubscribed</div>
      <div class="kpi-val">${data.autoUnsubscribed.length}</div>
    </div>
    <div class="kpi kpi-accent">
      <div class="kpi-label">Needs Your Click</div>
      <div class="kpi-val">${pendingManual.length}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Open To-Dos</div>
      <div class="kpi-val">${openTodosCount}</div>
    </div>
  </section>

  <section aria-label="Prioritized To-Dos">
    <h2>Prioritized To-Dos</h2>
    ${bucketSections}
  </section>

  <section aria-label="Manual Unsubscribe Queue">
    <h2>Manual Unsubscribe Queue</h2>
    ${manualBody}
  </section>

  <section aria-label="Auto-Unsubscribed Senders">
    <h2>Auto-Unsubscribed (RFC 8058)</h2>
    ${autoBody}
  </section>
</main>
<script src="https://neon.grenda.ai/t.js" data-site="neon-inbox-zero" defer></script>
</body>
</html>
`;
}

function writeFileAtomic(filePath, content) {
  const tmpPath = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

/**
 * Writes `TODOS.md` and `REPORT.html` atomically into `outDir` and returns summary counts.
 * @param {{ state?: object, profile?: object, outDir: string }} params
 * @returns {{ todosPath: string, reportPath: string, todoCount: number, manualCount: number }}
 */
export function exportTodosAndReport({ state = {}, profile = {}, outDir } = {}) {
  const targetDir = path.resolve(outDir || path.join(process.cwd(), 'exports'));
  fs.mkdirSync(targetDir, { recursive: true });

  const todosPath = path.join(targetDir, 'TODOS.md');
  const reportPath = path.join(targetDir, 'REPORT.html');

  const todosMd = renderTodosMarkdown(state, profile);
  const reportHtml = renderReportHtml(state, profile);

  writeFileAtomic(todosPath, todosMd);
  writeFileAtomic(reportPath, reportHtml);

  const data = extractNormalizedState(state, profile);
  const manualCount = data.manualQueue.filter((item) => item.status === 'pending').length;

  return {
    todosPath,
    reportPath,
    todoCount: data.todos.length,
    manualCount,
  };
}
