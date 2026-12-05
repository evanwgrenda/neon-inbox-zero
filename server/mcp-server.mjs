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
  extractDomain,
  extractEmailAddress,
  resolveDataDir,
  resolveSelectedSenders,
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

const QUERY_GROUPS_ALLOWED_KEYS = new Set(['filter', 'groupBy', 'minMessages', 'offset', 'limit']);
const VALID_GROUP_BY_MODES = new Set(['category', 'volume', 'unsub_method', 'confidence']);
function validateQueryGroups(args) {
  if (!isPlainObject(args)) return { ok: false, error: 'Invalid arguments: input: expected object' };
  const unknown = checkUnknownKeys(args, QUERY_GROUPS_ALLOWED_KEYS);
  if (unknown) return { ok: false, error: `Invalid arguments: ${unknown}` };
  if (args.filter !== undefined && typeof args.filter !== 'string') {
    return { ok: false, error: 'Invalid arguments: filter: expected string' };
  }
  if (args.groupBy !== undefined && !VALID_GROUP_BY_MODES.has(args.groupBy)) {
    return { ok: false, error: 'Invalid arguments: groupBy: invalid enum value' };
  }
  if (args.minMessages !== undefined && (!Number.isInteger(args.minMessages) || args.minMessages < 0)) {
    return { ok: false, error: 'Invalid arguments: minMessages: expected non-negative integer' };
  }
  if (args.offset !== undefined && (!Number.isInteger(args.offset) || args.offset < 0)) {
    return { ok: false, error: 'Invalid arguments: offset: expected non-negative integer' };
  }
  if (args.limit !== undefined && (!Number.isInteger(args.limit) || args.limit < 1)) {
    return { ok: false, error: 'Invalid arguments: limit: expected positive integer' };
  }
  return { ok: true, data: args };
}

const BULK_GROUP_ACTION_ALLOWED_KEYS = new Set(['action', 'senderIds']);
const VALID_BULK_ACTIONS = new Set(['unsubscribe_selected', 'whitelist_selected', 'promote_todo']);
function validateBulkGroupAction(args) {
  if (!isPlainObject(args)) return { ok: false, error: 'Invalid arguments: input: expected object' };
  const unknown = checkUnknownKeys(args, BULK_GROUP_ACTION_ALLOWED_KEYS);
  if (unknown) return { ok: false, error: `Invalid arguments: ${unknown}` };
  if (typeof args.action !== 'string' || !VALID_BULK_ACTIONS.has(args.action)) {
    return { ok: false, error: 'Invalid arguments: action: invalid enum value' };
  }
  if (!Array.isArray(args.senderIds) || args.senderIds.length === 0) {
    return { ok: false, error: 'Invalid arguments: senderIds: expected non-empty string[]' };
  }
  for (let i = 0; i < args.senderIds.length; i += 1) {
    if (typeof args.senderIds[i] !== 'string' || args.senderIds[i].trim().length === 0) {
      return { ok: false, error: `Invalid arguments: senderIds.${i}: expected non-empty string` };
    }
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
  {
    name: 'inbox_zero_query_groups',
    title: 'Query & Filter Email Sender Groups',
    description:
      'Group, filter, and paginate scanned email senders by category, volume, unsubscribe method, or AI confidence.',
    inputSchema: {
      type: 'object',
      properties: {
        filter: { type: 'string' },
        groupBy: { type: 'string', enum: ['category', 'volume', 'unsub_method', 'confidence'] },
        minMessages: { type: 'integer', minimum: 0 },
        offset: { type: 'integer', minimum: 0 },
        limit: { type: 'integer', minimum: 1 },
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
    name: 'inbox_zero_bulk_group_action',
    title: 'Execute Bulk Action on Selected Senders',
    description:
      'Execute bulk unsubscribe (RFC 8058 one-click with manual fallback), whitelist domains, or promote P1 To-Dos for selected senders.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['unsubscribe_selected', 'whitelist_selected', 'promote_todo'] },
        senderIds: { type: 'array', items: { type: 'string' } },
      },
      required: ['action', 'senderIds'],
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

const PROTECTED_GROUP_CATEGORIES = new Set([
  'actionable_todo',
  'receipts_finance',
  'travel_events',
  'security_accounts',
  'protected_keep',
]);

function sortSendersDescending(senders) {
  senders.sort((a, b) => {
    const ca = Number(a?.messageCount) || 0;
    const cb = Number(b?.messageCount) || 0;
    if (cb !== ca) return cb - ca;
    const da = a?.latestDate ? String(a.latestDate) : '';
    const db = b?.latestDate ? String(b.latestDate) : '';
    return db < da ? -1 : db > da ? 1 : 0;
  });
  return senders;
}

function groupSendersByModeLocal(emailGroups = [], mode = 'category') {
  const groups = Array.isArray(emailGroups) ? emailGroups : [];
  if (mode === 'category') {
    return groups
      .filter((g) => g && typeof g === 'object')
      .map((g) => {
        const senders = Array.isArray(g.senders) ? g.senders.map((s) => ({ ...s, category: s.category || g.category || g.id })) : [];
        const msgCount = Number.isFinite(g.messageCount)
          ? g.messageCount
          : senders.reduce((sum, s) => sum + (Number(s.messageCount) || 0), 0);
        return {
          id: g.id || g.category || 'needs_review',
          label: g.label || g.id || 'Needs Review',
          category: g.category || g.id || 'needs_review',
          messageCount: msgCount,
          senderCount: Number.isFinite(g.senderCount) ? g.senderCount : senders.length,
          gmailSearchUrl: g.gmailSearchUrl || 'https://mail.google.com/mail/u/0/#inbox',
          senders: sortSendersDescending(senders),
        };
      });
  }

  const allSenders = [];
  for (const grp of groups) {
    if (!grp || !Array.isArray(grp.senders)) continue;
    const grpCat = grp.category || grp.id || 'needs_review';
    for (const s of grp.senders) {
      if (!s || typeof s !== 'object') continue;
      allSenders.push({ ...s, category: s.category || grpCat });
    }
  }

  let bucketDefs;
  let classifyBucket;

  if (mode === 'volume') {
    bucketDefs = [
      { id: 'top_20plus', label: 'Top Offenders (20+ msgs)', category: 'top_20plus', gmailSearchUrl: 'https://mail.google.com/mail/u/0/#inbox' },
      { id: 'medium_5_to_19', label: 'High Volume (5–19 msgs)', category: 'medium_5_to_19', gmailSearchUrl: 'https://mail.google.com/mail/u/0/#inbox' },
      { id: 'low_1_to_4', label: 'Low Volume (1–4 msgs)', category: 'low_1_to_4', gmailSearchUrl: 'https://mail.google.com/mail/u/0/#inbox' },
    ];
    classifyBucket = (s) => {
      const count = Number(s.messageCount) || 0;
      if (count >= 20) return 'top_20plus';
      if (count >= 5) return 'medium_5_to_19';
      return 'low_1_to_4';
    };
  } else if (mode === 'unsub_method') {
    bucketDefs = [
      { id: 'rfc8058', label: 'One-Click Auto-Unsub (RFC 8058)', category: 'rfc8058', gmailSearchUrl: 'https://mail.google.com/mail/u/0/#search/in%3Ainbox+category%3Apromotions' },
      { id: 'manual_unsub', label: 'Manual Click / Mailto Needed', category: 'manual_unsub', gmailSearchUrl: 'https://mail.google.com/mail/u/0/#inbox' },
      { id: 'protected_keep', label: 'Protected / Keep', category: 'protected_keep', gmailSearchUrl: 'https://mail.google.com/mail/u/0/#search/in%3Ainbox+category%3Aprimary' },
      { id: 'no_unsub_header', label: 'No Unsub Header', category: 'no_unsub_header', gmailSearchUrl: 'https://mail.google.com/mail/u/0/#inbox' },
    ];
    classifyBucket = (s) => {
      const method = String(s.unsubscribeMethod || s.method || 'none').toLowerCase();
      if (
        method === 'protected_keep' ||
        method === 'vip_protected' ||
        s.protected === true ||
        PROTECTED_GROUP_CATEGORIES.has(String(s.category || '').toLowerCase())
      ) {
        return 'protected_keep';
      }
      if (method === 'rfc8058') return 'rfc8058';
      if (method === 'mailto' || method === 'web_form' || method === 'manual' || (s.unsubscribeUrl && method !== 'none')) {
        return 'manual_unsub';
      }
      if (s.unsubscribeUrl) return 'manual_unsub';
      return 'no_unsub_header';
    };
  } else {
    bucketDefs = [
      { id: 'high_confidence', label: 'High Confidence (>=85%)', category: 'high_confidence', gmailSearchUrl: 'https://mail.google.com/mail/u/0/#inbox' },
      { id: 'low_confidence', label: 'Needs Review (<85%)', category: 'low_confidence', gmailSearchUrl: 'https://mail.google.com/mail/u/0/#inbox' },
      { id: 'deterministic', label: 'Deterministic Rules', category: 'deterministic', gmailSearchUrl: 'https://mail.google.com/mail/u/0/#inbox' },
    ];
    classifyBucket = (s) => {
      if (typeof s.decisionConfidence === 'number' && Number.isFinite(s.decisionConfidence)) {
        return s.decisionConfidence >= 0.85 ? 'high_confidence' : 'low_confidence';
      }
      return 'deterministic';
    };
  }

  const bucketMap = new Map(bucketDefs.map((def) => [def.id, { ...def, messageCount: 0, senderCount: 0, senders: [] }]));
  for (const s of allSenders) {
    const key = classifyBucket(s);
    const bucket = bucketMap.get(key) || bucketMap.values().next().value;
    bucket.senders.push(s);
    bucket.messageCount += Number(s.messageCount) || 0;
  }

  const out = [];
  for (const bucket of bucketMap.values()) {
    if (bucket.senders.length === 0) continue;
    sortSendersDescending(bucket.senders);
    bucket.senderCount = bucket.senders.length;
    out.push(bucket);
  }
  return out;
}

async function runWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const workerCount = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < items.length) {
        const idx = cursor;
        cursor += 1;
        results[idx] = await worker(items[idx], idx);
      }
    }),
  );
  return results;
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

      case 'inbox_zero_query_groups': {
        const parsed = parseWithSchema(validateQueryGroups, rawArgs);
        if (!parsed.ok) return toolError(parsed.error);

        const groupBy = parsed.data.groupBy || 'category';
        const filter = (parsed.data.filter || '').trim();
        const needle = filter.toLowerCase();
        const minMessages = parsed.data.minMessages ?? 0;
        const offset = parsed.data.offset ?? 0;
        const limit = parsed.data.limit ?? 250;

        const { state } = await store.getSnapshot();
        const rawGroups = Array.isArray(state.emailGroups) ? state.emailGroups : [];

        let grouped;
        try {
          const groupsUrl = new URL('../src/classifier/groups.mjs', import.meta.url);
          const mod = await import(groupsUrl.href);
          grouped =
            typeof mod.groupSendersByMode === 'function'
              ? mod.groupSendersByMode(rawGroups, groupBy)
              : groupSendersByModeLocal(rawGroups, groupBy);
        } catch {
          grouped = groupSendersByModeLocal(rawGroups, groupBy);
        }

        const filteredGroups = [];
        let totalSenders = 0;
        let totalMessages = 0;

        for (const grp of Array.isArray(grouped) ? grouped : []) {
          if (!grp || !Array.isArray(grp.senders)) continue;
          const labelMatches = needle ? String(grp.label || '').toLowerCase().includes(needle) : true;
          const matchedSenders = [];
          let grpMsgSum = 0;

          for (const s of grp.senders) {
            if (!s || typeof s !== 'object') continue;
            const count = Number(s.messageCount) || 0;
            if (count < minMessages) continue;
            if (needle && !labelMatches) {
              const hay = [s.sender, s.senderEmail, s.domain, s.sampleSubject];
              const hit = hay.some((v) => typeof v === 'string' && v.toLowerCase().includes(needle));
              if (!hit) continue;
            }
            matchedSenders.push(s);
            grpMsgSum += count;
          }

          if (matchedSenders.length === 0) continue;
          totalSenders += matchedSenders.length;
          totalMessages += grpMsgSum;
          filteredGroups.push({
            ...grp,
            senderCount: matchedSenders.length,
            messageCount: grpMsgSum,
            senders: matchedSenders,
          });
        }

        const pagedGroups = [];
        let seen = 0;
        let taken = 0;

        for (const grp of filteredGroups) {
          if (taken >= limit) break;
          const groupLen = grp.senders.length;
          if (seen + groupLen <= offset) {
            seen += groupLen;
            continue;
          }
          const startIdx = Math.max(0, offset - seen);
          const remaining = limit - taken;
          const pageSenders = grp.senders.slice(startIdx, startIdx + remaining);
          seen += groupLen;
          if (pageSenders.length > 0) {
            taken += pageSenders.length;
            pagedGroups.push({
              ...grp,
              senders: pageSenders,
            });
          }
        }

        const summary = {
          totalGroups: filteredGroups.length,
          totalSenders,
          totalMessages,
          returnedGroups: pagedGroups.length,
          returnedSenders: taken,
          hasMore: offset + taken < totalSenders,
          groupBy,
          filter,
          minMessages,
        };

        const payload = {
          groups: pagedGroups,
          totalSenders,
          totalMessages,
          groupBy,
          offset,
          limit,
          summary,
        };

        return toolResult(
          `Queried ${taken} of ${totalSenders} senders (${totalMessages} messages) grouped by ${groupBy}.`,
          payload,
        );
      }

      case 'inbox_zero_bulk_group_action': {
        const parsed = parseWithSchema(validateBulkGroupAction, rawArgs);
        if (!parsed.ok) return toolError(parsed.error);

        const { action, senderIds } = parsed.data;

        if (action === 'whitelist_selected') {
          try {
            const res = await store.bulkWhitelistSenders({ senderIds });
            return toolResult(
              `Whitelisted ${res.processedCount} selected sender(s) and added domains to profile.whitelistDomains.`,
              res,
            );
          } catch (err) {
            if (err && err.code === 'NOT_FOUND') return toolError(err.message);
            throw err;
          }
        }

        if (action === 'promote_todo') {
          try {
            const res = await store.bulkPromoteTodos({ senderIds });
            return toolResult(
              `Created/merged ${res.processedCount} P1 To-Do item(s) for selected senders.`,
              res,
            );
          } catch (err) {
            if (err && err.code === 'NOT_FOUND') return toolError(err.message);
            throw err;
          }
        }

        // action === 'unsubscribe_selected'
        const { profile, state } = await store.getSnapshot();
        const resolved = resolveSelectedSenders(state, senderIds);
        if (resolved.senders.length === 0) {
          return toolError('No matching senders found for the provided senderIds.');
        }

        const vipSenders = new Set((profile.vipSenders || []).map((v) => String(v).toLowerCase()));
        const vipDomains = (profile.vipDomains || []).map((v) => String(v).toLowerCase().replace(/^@/, ''));
        const whitelistDomains = (profile.whitelistDomains || []).map((v) => String(v).toLowerCase().replace(/^@/, ''));
        const matchesDomainList = (d, list) =>
          Boolean(d) && list.some((target) => d === target || d.endsWith(`.${target}`));
        const isProtectedBulkTarget = (s, email, domain, method, category) => {
          if (s.protected === true) return true;
          if (method === 'protected_keep' || method === 'vip_protected') return true;
          if (category === 'needs_review' || PROTECTED_GROUP_CATEGORIES.has(category)) return true;
          if (
            s.decisionSource === 'gemini-decision-1' &&
            !(typeof s.decisionConfidence === 'number' && s.decisionConfidence >= 0.85)
          ) {
            return true;
          }
          if (email && vipSenders.has(email)) return true;
          if (matchesDomainList(domain, vipDomains) || matchesDomainList(domain, whitelistDomains)) return true;
          return false;
        };

        const rfc8058Candidates = [];
        const nonRfc8058Candidates = [];
        const candidateById = new Map();
        const processedIds = [];
        const processedEmails = [];
        let protectedSkippedCount = 0;

        for (let i = 0; i < resolved.senders.length; i += 1) {
          const s = resolved.senders[i];
          const email = extractEmailAddress(s.senderEmail || s.email || s.sender || s.from || '');
          const domain = extractDomain(s.domain || s.senderEmail || s.sender || s.from || '');
          const method = String(s.method || s.unsubscribeMethod || 'none').toLowerCase();
          const category = String(s.category || '').toLowerCase();
          if (isProtectedBulkTarget(s, email, domain, method, category)) {
            protectedSkippedCount += 1;
            continue;
          }
          if (s.id) processedIds.push(s.id);
          if (email) processedEmails.push(email);
          const mailtoUrl =
            s.mailtoUrl ||
            s.preferredMailtoUrl ||
            (typeof s.unsubscribeUrl === 'string' && s.unsubscribeUrl.toLowerCase().startsWith('mailto:')
              ? s.unsubscribeUrl
              : null);
          const gmailUrl =
            s.gmailUrl ||
            s.gmailSearchUrl ||
            (domain
              ? `https://mail.google.com/mail/u/0/#search/${encodeURIComponent(`in:inbox from:@${domain}`)}`
              : null);
          const id = String(s.id || s.senderEmail || domain || `bulk_sender_${i + 1}`);
          const candidate = {
            ...s,
            id,
            sender: s.sender || s.senderEmail || domain || 'Unknown sender',
            domain,
            method,
            unsubscribeMethod: method,
            unsubscribeUrl: s.unsubscribeUrl || null,
            mailtoUrl,
            gmailUrl,
          };
          candidateById.set(id, candidate);
          if (method === 'rfc8058') {
            rfc8058Candidates.push(candidate);
          } else {
            nonRfc8058Candidates.push(candidate);
          }
        }

        const processedCount = resolved.senders.length - protectedSkippedCount;
        if (processedCount === 0) {
          return toolResult('All selected senders are protected/whitelisted and were skipped.', {
            action: 'unsubscribe_selected',
            processedCount: 0,
            succeededCount: 0,
            fallbackCount: 0,
            profile,
            state,
          });
        }

        const executorUrl = new URL('../src/executor/index.mjs', import.meta.url);
        const { executeApprovedManifest } = await import(executorUrl.href);

        const autoUnsubscribedItems = [];
        const manualQueueItems = [];

        if (rfc8058Candidates.length > 0) {
          const batchId = Date.now();
          const execResults = await runWithConcurrency(rfc8058Candidates, 6, (candidate, idx) =>
            executeApprovedManifest(
              {
                manifestId: `bulk_${batchId}_${idx}`,
                approved: true,
                autoUnsubscribe: [candidate],
                manualUnsubscribeQueue: [],
                archiveIds: [],
                todos: [],
              },
              {
                approved: true,
                timeoutMs: 10_000,
                ledgerPath: store.ledgerPath,
              },
            ),
          );
          for (const er of execResults) {
            for (const okItem of er.autoUnsubscribed || []) autoUnsubscribedItems.push(okItem);
            for (const manItem of er.manualUnsubscribeQueue || []) {
              const orig = candidateById.get(manItem.id);
              manualQueueItems.push({
                ...manItem,
                mailtoUrl: manItem.mailtoUrl || orig?.mailtoUrl || null,
                gmailUrl: manItem.gmailUrl || orig?.gmailUrl || null,
              });
            }
          }
        }

        if (nonRfc8058Candidates.length > 0) {
          const nonRfcResult = await executeApprovedManifest(
            {
              manifestId: `bulk_manual_${Date.now()}`,
              approved: true,
              autoUnsubscribe: nonRfc8058Candidates,
              manualUnsubscribeQueue: [],
              archiveIds: [],
              todos: [],
            },
            {
              approved: true,
              timeoutMs: 10_000,
              ledgerPath: store.ledgerPath,
            },
          );
          for (const manItem of nonRfcResult.manualUnsubscribeQueue || []) {
            const orig = candidateById.get(manItem.id);
            manualQueueItems.push({
              ...manItem,
              mailtoUrl: manItem.mailtoUrl || orig?.mailtoUrl || null,
              gmailUrl: manItem.gmailUrl || orig?.gmailUrl || null,
            });
          }
        }

        const result = await store.applyBulkUnsubscribe({
          processedCount,
          autoUnsubscribedItems,
          manualQueueItems,
          matchedIds: processedIds,
          matchedAutoQueueIds: resolved.matchedAutoQueueIds.filter(
            (qid) => processedIds.includes(qid) || !resolved.senders.some((s) => s.id === qid),
          ),
          matchedEmails: processedEmails,
          senderIds,
        });

        return toolResult(
          `Processed ${result.processedCount} selected sender(s): ${result.succeededCount} unsubscribed via RFC 8058, ${result.fallbackCount} routed to Manual Unsubscribes.`,
          result,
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
