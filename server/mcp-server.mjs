#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import {
  VALID_AGGRESSIVENESS,
  VALID_TODO_PRIORITIES,
  VALID_TODO_STATUSES,
  VALID_UNSUBSCRIBE_STATUSES,
  atomicWriteFile,
  createStore,
  resolveDataDir,
} from './store.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

export const UI_RESOURCE_URI = 'ui://inbox-zero/app.html';
export const UI_RESOURCE_MIME = 'text/html;profile=mcp-app';
const UNSAFE_URL_SCHEME_RE = /^\s*(javascript|data|vbscript):/i;
const VALID_TABS = new Set(['setup', 'groups', 'unsubscribes', 'todos']);
const VALID_AGGRESSIVENESS_SET = new Set(VALID_AGGRESSIVENESS);
const VALID_UNSUBSCRIBE_STATUS_SET = new Set(VALID_UNSUBSCRIBE_STATUSES);
const VALID_TODO_STATUS_SET = new Set(VALID_TODO_STATUSES);
const VALID_TODO_PRIORITY_SET = new Set(VALID_TODO_PRIORITIES);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function checkUnknownKeys(obj, allowedKeys) {
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.has(key)) {
      return `${key}: Unrecognized key`;
    }
  }
  return null;
}

function isStringArray(value) {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i += 1) {
    if (typeof value[i] !== 'string') return false;
  }
  return true;
}

function checkSafeNullableUrl(value, fieldPath) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') return `${fieldPath}: expected string`;
  if (UNSAFE_URL_SCHEME_RE.test(value)) return `${fieldPath}: Unsafe URL scheme is not allowed`;
  return null;
}

const OPEN_ALLOWED_KEYS = new Set(['tab']);
function validateOpenInboxZero(args) {
  if (!isPlainObject(args)) return { ok: false, error: 'Invalid arguments: input: expected object' };
  const unknown = checkUnknownKeys(args, OPEN_ALLOWED_KEYS);
  if (unknown) return { ok: false, error: `Invalid arguments: ${unknown}` };
  if (args.tab !== undefined && (typeof args.tab !== 'string' || !VALID_TABS.has(args.tab))) {
    return { ok: false, error: 'Invalid arguments: tab: invalid enum value' };
  }
  return { ok: true, data: args };
}

function validateSaveProfile(args) {
  if (!isPlainObject(args)) return { ok: false, error: 'Invalid arguments: input: expected object' };
  if (args.version !== undefined && !Number.isInteger(args.version)) {
    return { ok: false, error: 'Invalid arguments: version: expected integer' };
  }
  if (args.emailAddress !== undefined && typeof args.emailAddress !== 'string') {
    return { ok: false, error: 'Invalid arguments: emailAddress: expected string' };
  }
  if (args.aggressiveness !== undefined && !VALID_AGGRESSIVENESS_SET.has(args.aggressiveness)) {
    return { ok: false, error: 'Invalid arguments: aggressiveness: invalid enum value' };
  }
  for (const field of ['vipSenders', 'vipDomains', 'keepCategories', 'unsubscribeTargets', 'todoBuckets', 'whitelistDomains']) {
    if (args[field] !== undefined && !isStringArray(args[field])) {
      return { ok: false, error: `Invalid arguments: ${field}: expected string[]` };
    }
  }
  if (args.archiveBehavior !== undefined && typeof args.archiveBehavior !== 'string') {
    return { ok: false, error: 'Invalid arguments: archiveBehavior: expected string' };
  }
  if (args.completedAt !== undefined && args.completedAt !== null && typeof args.completedAt !== 'string') {
    return { ok: false, error: 'Invalid arguments: completedAt: expected string or null' };
  }
  return { ok: true, data: args };
}

function validateManualQueueItem(item, index) {
  if (!isPlainObject(item)) return `manualUnsubscribeQueue.${index}: expected object`;
  for (const field of ['id', 'threadId', 'messageId', 'sender', 'from', 'domain', 'subject', 'sampleSubject', 'method', 'failureReason', 'reason']) {
    if (item[field] !== undefined && typeof item[field] !== 'string') {
      return `manualUnsubscribeQueue.${index}.${field}: expected string`;
    }
  }
  for (const field of ['messageCount', 'threadCount']) {
    if (item[field] !== undefined && (!Number.isInteger(item[field]) || item[field] < 0)) {
      return `manualUnsubscribeQueue.${index}.${field}: expected non-negative integer`;
    }
  }
  const urlErr = checkSafeNullableUrl(item.url, `manualUnsubscribeQueue.${index}.url`);
  if (urlErr) return urlErr;
  const unsubUrlErr = checkSafeNullableUrl(item.unsubscribeUrl, `manualUnsubscribeQueue.${index}.unsubscribeUrl`);
  if (unsubUrlErr) return unsubUrlErr;
  const gmailUrlErr = checkSafeNullableUrl(item.gmailUrl, `manualUnsubscribeQueue.${index}.gmailUrl`);
  if (gmailUrlErr) return gmailUrlErr;
  if (item.status !== undefined && !VALID_UNSUBSCRIBE_STATUS_SET.has(item.status)) {
    return `manualUnsubscribeQueue.${index}.status: invalid enum value`;
  }
  return null;
}

function validateTodoItem(item, index) {
  if (!isPlainObject(item)) return `todos.${index}: expected object`;
  for (const field of ['id', 'threadId', 'messageId', 'title', 'subject', 'summary', 'action', 'sender', 'from', 'priority', 'bucket', 'due']) {
    if (item[field] !== undefined && typeof item[field] !== 'string') {
      return `todos.${index}.${field}: expected string`;
    }
  }
  const urlErr = checkSafeNullableUrl(item.url, `todos.${index}.url`);
  if (urlErr) return urlErr;
  const threadUrlErr = checkSafeNullableUrl(item.threadUrl, `todos.${index}.threadUrl`);
  if (threadUrlErr) return threadUrlErr;
  if (item.status !== undefined && !VALID_TODO_STATUS_SET.has(item.status)) {
    return `todos.${index}.status: invalid enum value`;
  }
  return null;
}

const SYNC_ALLOWED_KEYS = new Set([
  'autoUnsubscribed',
  'autoUnsubscribeQueue',
  'manualUnsubscribeQueue',
  'todos',
  'emailGroups',
  'scanProgress',
  'archiveManifest',
  'stats',
  'lastSyncedAt',
]);
function validateSyncRun(args) {
  if (!isPlainObject(args)) return { ok: false, error: 'Invalid arguments: input: expected object' };
  const unknown = checkUnknownKeys(args, SYNC_ALLOWED_KEYS);
  if (unknown) return { ok: false, error: `Invalid arguments: ${unknown}` };
  if (args.autoUnsubscribed !== undefined) {
    if (!Array.isArray(args.autoUnsubscribed)) {
      return { ok: false, error: 'Invalid arguments: autoUnsubscribed: expected array' };
    }
    for (let i = 0; i < args.autoUnsubscribed.length; i += 1) {
      if (!isPlainObject(args.autoUnsubscribed[i])) {
        return { ok: false, error: `Invalid arguments: autoUnsubscribed.${i}: expected object` };
      }
    }
  }
  if (args.autoUnsubscribeQueue !== undefined) {
    if (!Array.isArray(args.autoUnsubscribeQueue)) {
      return { ok: false, error: 'Invalid arguments: autoUnsubscribeQueue: expected array' };
    }
    for (let i = 0; i < args.autoUnsubscribeQueue.length; i += 1) {
      const err = validateManualQueueItem(args.autoUnsubscribeQueue[i], i);
      if (err) return { ok: false, error: `Invalid arguments: ${err}` };
    }
  }
  if (args.manualUnsubscribeQueue !== undefined) {
    if (!Array.isArray(args.manualUnsubscribeQueue)) {
      return { ok: false, error: 'Invalid arguments: manualUnsubscribeQueue: expected array' };
    }
    for (let i = 0; i < args.manualUnsubscribeQueue.length; i += 1) {
      const err = validateManualQueueItem(args.manualUnsubscribeQueue[i], i);
      if (err) return { ok: false, error: `Invalid arguments: ${err}` };
    }
  }
  if (args.todos !== undefined) {
    if (!Array.isArray(args.todos)) {
      return { ok: false, error: 'Invalid arguments: todos: expected array' };
    }
    for (let i = 0; i < args.todos.length; i += 1) {
      const err = validateTodoItem(args.todos[i], i);
      if (err) return { ok: false, error: `Invalid arguments: ${err}` };
    }
  }
  if (args.archiveManifest !== undefined) {
    if (!Array.isArray(args.archiveManifest)) {
      return { ok: false, error: 'Invalid arguments: archiveManifest: expected array' };
    }
    for (let i = 0; i < args.archiveManifest.length; i += 1) {
      const entry = args.archiveManifest[i];
      if (typeof entry !== 'string' && !isPlainObject(entry)) {
        return { ok: false, error: `Invalid arguments: archiveManifest.${i}: expected string or object` };
      }
    }
  }
  if (args.emailGroups !== undefined) {
    if (!Array.isArray(args.emailGroups)) {
      return { ok: false, error: 'Invalid arguments: emailGroups: expected array' };
    }
    for (let i = 0; i < args.emailGroups.length; i += 1) {
      const grp = args.emailGroups[i];
      if (!isPlainObject(grp)) {
        return { ok: false, error: `Invalid arguments: emailGroups.${i}: expected object` };
      }
      const gUrlErr = checkSafeNullableUrl(grp.gmailSearchUrl, `emailGroups.${i}.gmailSearchUrl`);
      if (gUrlErr) return { ok: false, error: `Invalid arguments: ${gUrlErr}` };
      if (grp.senders !== undefined) {
        if (!Array.isArray(grp.senders)) {
          return { ok: false, error: `Invalid arguments: emailGroups.${i}.senders: expected array` };
        }
        for (let j = 0; j < grp.senders.length; j += 1) {
          const s = grp.senders[j];
          if (!isPlainObject(s)) {
            return { ok: false, error: `Invalid arguments: emailGroups.${i}.senders.${j}: expected object` };
          }
          for (const f of ['gmailSearchUrl', 'latestThreadUrl', 'unsubscribeUrl']) {
            const err = checkSafeNullableUrl(s[f], `emailGroups.${i}.senders.${j}.${f}`);
            if (err) return { ok: false, error: `Invalid arguments: ${err}` };
          }
        }
      }
    }
  }
  if (args.scanProgress !== undefined && args.scanProgress !== null && !isPlainObject(args.scanProgress)) {
    return { ok: false, error: 'Invalid arguments: scanProgress: expected object or null' };
  }
  if (args.stats !== undefined && !isPlainObject(args.stats)) {
    return { ok: false, error: 'Invalid arguments: stats: expected object' };
  }
  if (args.lastSyncedAt !== undefined && typeof args.lastSyncedAt !== 'string') {
    return { ok: false, error: 'Invalid arguments: lastSyncedAt: expected string' };
  }
  return { ok: true, data: args };
}

const UPDATE_UNSUB_ALLOWED_KEYS = new Set(['id', 'status']);
function validateUpdateUnsubscribe(args) {
  if (!isPlainObject(args)) return { ok: false, error: 'Invalid arguments: input: expected object' };
  const unknown = checkUnknownKeys(args, UPDATE_UNSUB_ALLOWED_KEYS);
  if (unknown) return { ok: false, error: `Invalid arguments: ${unknown}` };
  if (typeof args.id !== 'string' || args.id.length === 0) {
    return { ok: false, error: 'Invalid arguments: id: expected non-empty string' };
  }
  if (!VALID_UNSUBSCRIBE_STATUS_SET.has(args.status)) {
    return { ok: false, error: 'Invalid arguments: status: invalid enum value' };
  }
  return { ok: true, data: args };
}

const TOGGLE_TODO_ALLOWED_KEYS = new Set(['id', 'status', 'priority', 'bucket']);
function validateToggleTodo(args) {
  if (!isPlainObject(args)) return { ok: false, error: 'Invalid arguments: input: expected object' };
  const unknown = checkUnknownKeys(args, TOGGLE_TODO_ALLOWED_KEYS);
  if (unknown) return { ok: false, error: `Invalid arguments: ${unknown}` };
  if (typeof args.id !== 'string' || args.id.length === 0) {
    return { ok: false, error: 'Invalid arguments: id: expected non-empty string' };
  }
  if (args.status !== undefined && !VALID_TODO_STATUS_SET.has(args.status)) {
    return { ok: false, error: 'Invalid arguments: status: invalid enum value' };
  }
  if (args.priority !== undefined && !VALID_TODO_PRIORITY_SET.has(args.priority)) {
    return { ok: false, error: 'Invalid arguments: priority: invalid enum value' };
  }
  if (args.bucket !== undefined && (typeof args.bucket !== 'string' || args.bucket.length === 0)) {
    return { ok: false, error: 'Invalid arguments: bucket: expected non-empty string' };
  }
  if (args.status === undefined && args.priority === undefined && args.bucket === undefined) {
    return { ok: false, error: 'Invalid arguments: At least one of status, priority, or bucket is required' };
  }
  return { ok: true, data: args };
}

const EXPORT_ALLOWED_KEYS = new Set(['outDir']);
function validateExportTodos(args) {
  if (!isPlainObject(args)) return { ok: false, error: 'Invalid arguments: input: expected object' };
  const unknown = checkUnknownKeys(args, EXPORT_ALLOWED_KEYS);
  if (unknown) return { ok: false, error: `Invalid arguments: ${unknown}` };
  if (args.outDir !== undefined && (typeof args.outDir !== 'string' || args.outDir.length === 0)) {
    return { ok: false, error: 'Invalid arguments: outDir: expected non-empty string' };
  }
  return { ok: true, data: args };
}

const EXECUTE_AUTO_ALLOWED_KEYS = new Set(['ids']);
function validateExecuteAutoUnsubscribes(args) {
  if (!isPlainObject(args)) return { ok: false, error: 'Invalid arguments: input: expected object' };
  const unknown = checkUnknownKeys(args, EXECUTE_AUTO_ALLOWED_KEYS);
  if (unknown) return { ok: false, error: `Invalid arguments: ${unknown}` };
  if (!Array.isArray(args.ids) || args.ids.length === 0 || !isStringArray(args.ids)) {
    return { ok: false, error: 'Invalid arguments: ids: expected non-empty string[]' };
  }
  return { ok: true, data: args };
}

const SCAN_CONTROL_ALLOWED_KEYS = new Set(['action', 'scope', 'batchMode']);
const VALID_SCAN_SCOPES = new Set(['inbox', 'unread', 'promotions', 'all']);
const VALID_BATCH_MODES = new Set(['wave_500', 'all']);
function validateScanControl(args) {
  if (!isPlainObject(args)) return { ok: false, error: 'Invalid arguments: input: expected object' };
  const unknown = checkUnknownKeys(args, SCAN_CONTROL_ALLOWED_KEYS);
  if (unknown) return { ok: false, error: `Invalid arguments: ${unknown}` };
  if (args.action !== 'start' && args.action !== 'pause') {
    return { ok: false, error: 'Invalid arguments: action: expected "start" or "pause"' };
  }
  if (args.scope !== undefined && !VALID_SCAN_SCOPES.has(args.scope)) {
    return { ok: false, error: 'Invalid arguments: scope: invalid enum value' };
  }
  if (args.batchMode !== undefined && !VALID_BATCH_MODES.has(args.batchMode)) {
    return { ok: false, error: 'Invalid arguments: batchMode: invalid enum value' };
  }
  return { ok: true, data: args };
}

const TOOL_DEFINITIONS = [
  {
    name: 'open_inbox_zero',
    title: 'Inbox Zero',
    description:
      'Open the Neon Inbox Zero side pane showing onboarding setup, the manual click-through unsubscribe queue, and prioritized To-Dos.',
    inputSchema: {
      type: 'object',
      properties: {
        tab: {
          type: 'string',
          enum: ['setup', 'groups', 'unsubscribes', 'todos'],
          description: 'Optional initial tab to focus.',
        },
      },
      additionalProperties: false,
    },
    _meta: {
      ui: {
        resourceUri: UI_RESOURCE_URI,
      },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'Inbox Zero' },
          { type: 'global', title: 'Inbox Zero' },
        ],
      },
    },
  },
  {
    name: 'inbox_zero_sync_run',
    title: 'Sync Inbox Zero Run',
    description:
      'Validate and persist an Inbox Zero triage run payload (autoUnsubscribed, manualUnsubscribeQueue, todos, archiveManifest, stats) to disk.',
    inputSchema: {
      type: 'object',
      properties: {
        autoUnsubscribed: { type: 'array', items: { type: 'object' } },
        autoUnsubscribeQueue: { type: 'array', items: { type: 'object' } },
        manualUnsubscribeQueue: { type: 'array', items: { type: 'object' } },
        todos: { type: 'array', items: { type: 'object' } },
        emailGroups: { type: 'array', items: { type: 'object' } },
        scanProgress: { type: 'object' },
        archiveManifest: { type: 'array' },
        stats: { type: 'object' },
        lastSyncedAt: { type: 'string' },
      },
      additionalProperties: false,
    },
    _meta: {
      ui: {
        visibility: ['model'],
      },
    },
  },
  {
    name: 'inbox_zero_get_state',
    title: 'Get Inbox Zero State',
    description: 'Read current persisted onboarding profile and Inbox Zero triage state from disk.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    _meta: {
      ui: {
        visibility: ['app', 'model'],
      },
    },
  },
  {
    name: 'inbox_zero_save_profile',
    title: 'Save Inbox Zero Profile',
    description: 'Persist the one-time onboarding profile preferences to profile.json and record to the audit ledger.',
    inputSchema: {
      type: 'object',
      properties: {
        emailAddress: { type: 'string' },
        aggressiveness: { type: 'string', enum: VALID_AGGRESSIVENESS },
        vipSenders: { type: 'array', items: { type: 'string' } },
        vipDomains: { type: 'array', items: { type: 'string' } },
        keepCategories: { type: 'array', items: { type: 'string' } },
        unsubscribeTargets: { type: 'array', items: { type: 'string' } },
        archiveBehavior: { type: 'string' },
        todoBuckets: { type: 'array', items: { type: 'string' } },
        whitelistDomains: { type: 'array', items: { type: 'string' } },
        completedAt: { type: 'string' },
      },
      additionalProperties: false,
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  {
    name: 'inbox_zero_update_unsubscribe',
    title: 'Update Manual Unsubscribe Item',
    description:
      'Update a manual unsubscribe queue item status (done, whitelisted, block_requested, or pending). Whitelisting adds the sender domain to profile.whitelistDomains.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        status: { type: 'string', enum: VALID_UNSUBSCRIBE_STATUSES },
      },
      required: ['id', 'status'],
      additionalProperties: false,
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  {
    name: 'inbox_zero_toggle_todo',
    title: 'Update To-Do Item',
    description: 'Update a To-Do item status (open, done, or snoozed) and/or priority (P0, P1, P2) and persist immediately.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        status: { type: 'string', enum: VALID_TODO_STATUSES },
        priority: { type: 'string', enum: VALID_TODO_PRIORITIES },
        bucket: { type: 'string' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  {
    name: 'inbox_zero_export_todos',
    title: 'Export Prioritized To-Dos',
    description: 'Write clean TODOS.md (and REPORT.html when exporter is available) to the exports directory.',
    inputSchema: {
      type: 'object',
      properties: {
        outDir: { type: 'string' },
      },
      additionalProperties: false,
    },
    _meta: {
      ui: {
        visibility: ['app', 'model'],
      },
    },
  },
  {
    name: 'inbox_zero_execute_auto_unsubscribes',
    title: 'Execute Selected RFC 8058 One-Click Unsubscribes',
    description:
      'Execute approved RFC 8058 one-click HTTP POST unsubscribes for user-selected sender IDs directly from the side pane, routing any failures into manualUnsubscribeQueue.',
    inputSchema: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' } },
      },
      required: ['ids'],
      additionalProperties: false,
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  {
    name: 'inbox_zero_scan_control',
    title: 'Control Full-Inbox Scanner',
    description: 'Signal start or pause for the full-inbox paginated scanner and persist scan scope/mode.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['start', 'pause'] },
        scope: { type: 'string', enum: ['inbox', 'unread', 'promotions', 'all'] },
        batchMode: { type: 'string', enum: ['wave_500', 'all'] },
      },
      required: ['action'],
      additionalProperties: false,
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
];

function resolveUiHtmlPath() {
  const envPath = process.env.INBOX_ZERO_APP_HTML;
  if (envPath && envPath.trim()) {
    return path.resolve(envPath.trim());
  }
  return path.join(REPO_ROOT, 'dist', 'app.html');
}

function chooseDefaultTab(requestedTab, profile, state) {
  if (requestedTab) return requestedTab;
  if (!profile.completedAt) return 'setup';
  const pendingManual = state.manualUnsubscribeQueue.filter((item) => (item.status || 'pending') === 'pending').length;
  if (pendingManual > 0) return 'unsubscribes';
  return 'todos';
}

function formatFallbackTodosMarkdown(state) {
  const todos = Array.isArray(state.todos) ? state.todos : [];
  const lines = ['# Neon Inbox Zero — Prioritized To-Dos', ''];

  if (todos.length === 0) {
    lines.push('_No To-Do items recorded yet._');
    return `${lines.join('\n')}\n`;
  }

  const buckets = new Map([
    ['P0 Today', []],
    ['P1 This Week', []],
    ['P2 Waiting', []],
    ['Other', []],
  ]);

  for (const todo of todos) {
    const rawBucket = String(todo.bucket || todo.priority || '').trim();
    if (rawBucket === 'P0' || rawBucket === 'P0 Today') {
      buckets.get('P0 Today').push(todo);
    } else if (rawBucket === 'P1' || rawBucket === 'P1 This Week') {
      buckets.get('P1 This Week').push(todo);
    } else if (rawBucket === 'P2' || rawBucket === 'P2 Waiting') {
      buckets.get('P2 Waiting').push(todo);
    } else {
      buckets.get('Other').push(todo);
    }
  }

  for (const [label, items] of buckets.entries()) {
    if (items.length === 0) continue;
    lines.push(`## ${label}`, '');
    for (const item of items) {
      const check = item.status === 'done' ? 'x' : ' ';
      const title = item.title || item.subject || item.id || 'Untitled';
      const sender = item.sender || item.from;
      const suffixParts = [];
      if (sender) suffixParts.push(`from ${sender}`);
      if (item.status === 'snoozed') suffixParts.push('snoozed');
      if (item.due) suffixParts.push(`due ${item.due}`);
      const suffix = suffixParts.length > 0 ? ` _(${suffixParts.join(', ')})_` : '';
      lines.push(`- [${check}] ${title}${suffix}`);
      if (item.summary || item.action) {
        lines.push(`  - ${item.summary || item.action}`);
      }
    }
    lines.push('');
  }

  return `${lines.join('\n')}\n`;
}

function toolResult(text, structuredContent) {
  return {
    content: [{ type: 'text', text }],
    structuredContent,
  };
}

function toolError(message) {
  return {
    content: [{ type: 'text', text: message }],
    isError: true,
  };
}

function parseWithSchema(validator, args) {
  return validator(args ?? {});
}

/**
 * Create the MCP JSON-RPC request handler backed by a persistent store.
 */
export function createMcpServer(store) {
  async function handleToolCall(name, rawArgs) {
    switch (name) {
      case 'open_inbox_zero': {
        const parsed = parseWithSchema(validateOpenInboxZero, rawArgs);
        if (!parsed.ok) return toolError(parsed.error);
        const { profile, state } = await store.getSnapshot();
        const tab = chooseDefaultTab(parsed.data.tab, profile, state);
        const summary = [
          `Inbox Zero pane ready (tab: ${tab}).`,
          profile.completedAt ? `Profile configured for ${profile.emailAddress || 'inbox'}.` : 'Onboarding pending.',
          `Manual unsubscribes pending: ${state.stats.manualPendingCount}.`,
          `Open To-Dos: ${state.stats.todosOpenCount}.`,
        ].join(' ');
        return toolResult(summary, { tab, profile, state });
      }

      case 'inbox_zero_get_state': {
        if (rawArgs !== undefined && (typeof rawArgs !== 'object' || rawArgs === null || Array.isArray(rawArgs))) {
          return toolError('Invalid arguments: expected object');
        }
        const { profile, state } = await store.getSnapshot();
        return toolResult(
          `Loaded Inbox Zero state (${state.stats.manualPendingCount} manual unsubscribes pending, ${state.stats.todosOpenCount} open To-Dos).`,
          { profile, state },
        );
      }

      case 'inbox_zero_save_profile': {
        const parsed = parseWithSchema(validateSaveProfile, rawArgs);
        if (!parsed.ok) return toolError(parsed.error);
        const { profile, state } = await store.saveProfile(parsed.data);
        return toolResult(
          `Saved Inbox Zero preferences (aggressiveness: ${profile.aggressiveness}, completedAt: ${profile.completedAt}).`,
          { profile, state },
        );
      }

      case 'inbox_zero_sync_run': {
        const parsed = parseWithSchema(validateSyncRun, rawArgs);
        if (!parsed.ok) return toolError(parsed.error);
        const { profile, state } = await store.syncRun(parsed.data);
        const summary = [
          `Synced Inbox Zero run at ${state.lastSyncedAt}.`,
          `Auto-unsubscribed: ${state.stats.autoUnsubscribedCount},`,
          `Manual pending: ${state.stats.manualPendingCount},`,
          `Open To-Dos: ${state.stats.todosOpenCount}.`,
        ].join(' ');
        return toolResult(summary, { profile, state });
      }

      case 'inbox_zero_update_unsubscribe': {
        const parsed = parseWithSchema(validateUpdateUnsubscribe, rawArgs);
        if (!parsed.ok) return toolError(parsed.error);
        try {
          const { item, profile, state } = await store.updateUnsubscribe(parsed.data);
          return toolResult(`Updated unsubscribe item "${item.id}" to "${item.status}".`, {
            item,
            profile,
            state,
          });
        } catch (err) {
          if (err && err.code === 'NOT_FOUND') return toolError(err.message);
          throw err;
        }
      }

      case 'inbox_zero_toggle_todo': {
        const parsed = parseWithSchema(validateToggleTodo, rawArgs);
        if (!parsed.ok) return toolError(parsed.error);
        try {
          const { item, profile, state } = await store.toggleTodo(parsed.data);
          const changes = [];
          if (parsed.data.status) changes.push(`status="${item.status}"`);
          if (parsed.data.priority) changes.push(`priority="${item.priority}"`);
          return toolResult(`Updated To-Do "${item.id}" (${changes.join(', ') || item.status}).`, {
            item,
            profile,
            state,
          });
        } catch (err) {
          if (err && err.code === 'NOT_FOUND') return toolError(err.message);
          throw err;
        }
      }

      case 'inbox_zero_export_todos': {
        const parsed = parseWithSchema(validateExportTodos, rawArgs);
        if (!parsed.ok) return toolError(parsed.error);
        const { profile, state } = await store.getSnapshot();
        const outDir = parsed.data.outDir ? path.resolve(parsed.data.outDir) : store.exportsDir;
        await fs.promises.mkdir(outDir, { recursive: true });

        const exporterUrl = new URL('../src/export/exporter.mjs', import.meta.url);
        const exporterPath = fileURLToPath(exporterUrl);
        let exportResult;

        if (fs.existsSync(exporterPath)) {
          const mod = await import(exporterUrl.href);
          if (typeof mod.exportTodosAndReport !== 'function') {
            return toolError('src/export/exporter.mjs does not export exportTodosAndReport');
          }
          exportResult = await mod.exportTodosAndReport({ state, profile, outDir });
        } else {
          const todosPath = path.join(outDir, 'TODOS.md');
          await atomicWriteFile(todosPath, formatFallbackTodosMarkdown(state));
          exportResult = {
            todosPath,
            outDir,
            todoCount: state.todos.length,
            manualCount: state.stats.manualPendingCount,
          };
        }

        await store.appendLedger({
          type: 'export_todos',
          outDir,
          ...exportResult,
        });

        return toolResult(`Exported To-Dos to ${exportResult.todosPath || outDir}.`, {
          outDir,
          ...exportResult,
        });
      }

      case 'inbox_zero_execute_auto_unsubscribes': {
        const parsed = parseWithSchema(validateExecuteAutoUnsubscribes, rawArgs);
        if (!parsed.ok) return toolError(parsed.error);

        const { profile, state } = await store.getSnapshot();
        const selectedSet = new Set(parsed.data.ids);
        const queue = Array.isArray(state.autoUnsubscribeQueue) ? state.autoUnsubscribeQueue : [];
        const selectedItems = queue.filter((item) => item && selectedSet.has(item.id));
        if (selectedItems.length === 0) {
          return toolError('No matching one-click unsubscribe items found in queue.');
        }

        const executorUrl = new URL('../src/executor/index.mjs', import.meta.url);
        const { executeApprovedManifest } = await import(executorUrl.href);
        const execResult = await executeApprovedManifest(
          {
            manifestId: `ui_${Date.now()}`,
            approved: true,
            autoUnsubscribe: selectedItems,
            manualUnsubscribeQueue: [],
            archiveIds: [],
            todos: [],
          },
          {
            approved: true,
            ledgerPath: store.ledgerPath,
          },
        );

        const remainingAutoQueue = queue.filter((item) => !item || !selectedSet.has(item.id));
        const mergedAutoUnsubscribed = [
          ...(Array.isArray(state.autoUnsubscribed) ? state.autoUnsubscribed : []),
          ...(execResult.autoUnsubscribed || []),
        ];

        const existingManual = Array.isArray(state.manualUnsubscribeQueue) ? [...state.manualUnsubscribeQueue] : [];
        const existingManualIds = new Set(existingManual.map((m) => m?.id).filter(Boolean));
        for (const failed of execResult.manualUnsubscribeQueue || []) {
          if (failed?.id && !existingManualIds.has(failed.id)) {
            existingManual.unshift(failed);
            existingManualIds.add(failed.id);
          }
        }

        const synced = await store.syncRun({
          autoUnsubscribed: mergedAutoUnsubscribed,
          autoUnsubscribeQueue: remainingAutoQueue,
          manualUnsubscribeQueue: existingManual,
        });

        const okCount = (execResult.autoUnsubscribed || []).length;
        const fallbackCount = (execResult.manualUnsubscribeQueue || []).length;
        return toolResult(
          `Executed ${selectedItems.length} one-click unsubscribes: ${okCount} succeeded, ${fallbackCount} moved to Manual Unsubscribes.`,
          {
            succeededCount: okCount,
            fallbackCount,
            profile: synced.profile,
            state: synced.state,
          },
        );
      }

      case 'inbox_zero_scan_control': {
        const parsed = parseWithSchema(validateScanControl, rawArgs);
        if (!parsed.ok) return toolError(parsed.error);
        const { profile, state } = await store.setScanControl(parsed.data);
        return toolResult(
          parsed.data.action === 'pause'
            ? 'Paused full-inbox scan cleanly (checkpoint saved).'
            : `Scan ready (${parsed.data.scope || 'inbox'} / ${parsed.data.batchMode || 'all'}).`,
          { profile, state },
        );
      }

      default: {
        const err = new Error(`Unknown tool: ${name}`);
        err.code = -32602;
        throw err;
      }
    }
  }

  async function handleRequest(message) {
    if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0') {
      return {
        jsonrpc: '2.0',
        id: message?.id ?? null,
        error: { code: -32600, message: 'Invalid Request' },
      };
    }

    const { id, method, params } = message;
    const isNotification = id === undefined || id === null;

    if (typeof method !== 'string') {
      if (isNotification) return null;
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32600, message: 'Invalid Request: missing method' },
      };
    }

    if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
      return null;
    }

    try {
      let result;
      switch (method) {
        case 'initialize': {
          const requestedVersion =
            typeof params?.protocolVersion === 'string' && params.protocolVersion.trim()
              ? params.protocolVersion.trim()
              : '2025-03-26';
          result = {
            protocolVersion: requestedVersion,
            capabilities: {
              tools: {},
              resources: {},
            },
            serverInfo: {
              name: 'neon-inbox-zero',
              version: '0.1.0',
            },
          };
          break;
        }

        case 'ping': {
          result = {};
          break;
        }

        case 'resources/list': {
          result = {
            resources: [
              {
                uri: UI_RESOURCE_URI,
                name: 'Neon Inbox Zero UI',
                description:
                  'Interactive side-pane UI for onboarding, click-through manual unsubscribes, and prioritized To-Dos.',
                mimeType: UI_RESOURCE_MIME,
                _meta: {
                  ui: {
                    prefersBorder: false,
                  },
                },
              },
            ],
          };
          break;
        }

        case 'resources/read': {
          const uri = params?.uri;
          if (uri !== UI_RESOURCE_URI) {
            return isNotification
              ? null
              : {
                  jsonrpc: '2.0',
                  id,
                  error: { code: -32002, message: `Resource not found: ${String(uri)}` },
                };
          }
          const htmlPath = resolveUiHtmlPath();
          let html;
          try {
            html = await fs.promises.readFile(htmlPath, 'utf8');
          } catch (err) {
            return isNotification
              ? null
              : {
                  jsonrpc: '2.0',
                  id,
                  error: {
                    code: -32002,
                    message: `UI bundle not found at ${htmlPath}: ${err.message}`,
                  },
                };
          }
          result = {
            contents: [
              {
                uri: UI_RESOURCE_URI,
                mimeType: UI_RESOURCE_MIME,
                text: html,
                _meta: {
                  ui: {
                    prefersBorder: false,
                  },
                },
              },
            ],
          };
          break;
        }

        case 'tools/list': {
          result = {
            tools: TOOL_DEFINITIONS,
          };
          break;
        }

        case 'tools/call': {
          const toolName = params?.name;
          if (typeof toolName !== 'string' || !toolName) {
            return isNotification
              ? null
              : {
                  jsonrpc: '2.0',
                  id,
                  error: { code: -32602, message: 'Invalid params: missing tool name' },
                };
          }
          result = await handleToolCall(toolName, params?.arguments);
          break;
        }

        default: {
          if (isNotification) return null;
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Method not found: ${method}` },
          };
        }
      }

      if (isNotification) return null;
      return { jsonrpc: '2.0', id, result };
    } catch (err) {
      if (isNotification) return null;
      const code = typeof err?.code === 'number' ? err.code : -32603;
      return {
        jsonrpc: '2.0',
        id,
        error: { code, message: err?.message || 'Internal error' },
      };
    }
  }

  return {
    handleRequest,
  };
}

function startStdioServer() {
  const dataDir = resolveDataDir(process.argv.slice(2), process.env);
  const store = createStore(dataDir);
  const server = createMcpServer(store);

  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  const inFlight = new Set();
  let stdinClosed = false;

  function maybeExit() {
    if (stdinClosed && inFlight.size === 0) {
      process.exit(0);
    }
  }

  function send(payload) {
    if (!payload) return;
    process.stdout.write(`${JSON.stringify(payload)}\n`);
  }

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    const task = (async () => {
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch (err) {
        send({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: `Parse error: ${err.message}` },
        });
        return;
      }

      const response = await server.handleRequest(msg);
      if (response) {
        send(response);
      }
    })();

    inFlight.add(task);
    task.finally(() => {
      inFlight.delete(task);
      maybeExit();
    });
  });

  rl.on('close', () => {
    stdinClosed = true;
    maybeExit();
  });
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
  startStdioServer();
}
