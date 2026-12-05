#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  VALID_AGGRESSIVENESS,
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

const OpenInboxZeroSchema = z
  .object({
    tab: z.enum(['setup', 'unsubscribes', 'todos']).optional(),
  })
  .strict();

const SaveProfileSchema = z
  .object({
    version: z.number().int().optional(),
    emailAddress: z.string().optional(),
    aggressiveness: z.enum(VALID_AGGRESSIVENESS).optional(),
    vipSenders: z.array(z.string()).optional(),
    vipDomains: z.array(z.string()).optional(),
    keepCategories: z.array(z.string()).optional(),
    unsubscribeTargets: z.array(z.string()).optional(),
    archiveBehavior: z.string().optional(),
    todoBuckets: z.array(z.string()).optional(),
    whitelistDomains: z.array(z.string()).optional(),
    completedAt: z.string().nullable().optional(),
  })
  .passthrough();

const SafeUrlString = z
  .string()
  .refine((val) => !UNSAFE_URL_SCHEME_RE.test(val), {
    message: 'Unsafe URL scheme is not allowed',
  });

const ManualQueueItemSchema = z
  .object({
    id: z.string().optional(),
    threadId: z.string().optional(),
    messageId: z.string().optional(),
    sender: z.string().optional(),
    from: z.string().optional(),
    domain: z.string().optional(),
    subject: z.string().optional(),
    sampleSubject: z.string().optional(),
    messageCount: z.number().int().nonnegative().optional(),
    threadCount: z.number().int().nonnegative().optional(),
    url: SafeUrlString.nullable().optional(),
    unsubscribeUrl: SafeUrlString.nullable().optional(),
    method: z.string().optional(),
    failureReason: z.string().optional(),
    reason: z.string().optional(),
    status: z.enum(VALID_UNSUBSCRIBE_STATUSES).optional(),
  })
  .passthrough();

const TodoItemSchema = z
  .object({
    id: z.string().optional(),
    threadId: z.string().optional(),
    messageId: z.string().optional(),
    title: z.string().optional(),
    subject: z.string().optional(),
    summary: z.string().optional(),
    action: z.string().optional(),
    sender: z.string().optional(),
    from: z.string().optional(),
    priority: z.string().optional(),
    bucket: z.string().optional(),
    due: z.string().optional(),
    url: SafeUrlString.nullable().optional(),
    threadUrl: SafeUrlString.nullable().optional(),
    status: z.enum(VALID_TODO_STATUSES).optional(),
  })
  .passthrough();

const SyncRunSchema = z
  .object({
    autoUnsubscribed: z.array(z.record(z.string(), z.unknown())).optional(),
    manualUnsubscribeQueue: z.array(ManualQueueItemSchema).optional(),
    todos: z.array(TodoItemSchema).optional(),
    archiveManifest: z.array(z.union([z.record(z.string(), z.unknown()), z.string()])).optional(),
    stats: z.record(z.string(), z.unknown()).optional(),
    lastSyncedAt: z.string().optional(),
  })
  .strict();

const UpdateUnsubscribeSchema = z
  .object({
    id: z.string().min(1),
    status: z.enum(VALID_UNSUBSCRIBE_STATUSES),
  })
  .strict();

const ToggleTodoSchema = z
  .object({
    id: z.string().min(1),
    status: z.enum(VALID_TODO_STATUSES),
  })
  .strict();

const ExportTodosSchema = z
  .object({
    outDir: z.string().min(1).optional(),
  })
  .strict();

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
          enum: ['setup', 'unsubscribes', 'todos'],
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
        manualUnsubscribeQueue: { type: 'array', items: { type: 'object' } },
        todos: { type: 'array', items: { type: 'object' } },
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
    title: 'Toggle To-Do Status',
    description: 'Update a To-Do item status (open, done, or snoozed) and persist immediately.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        status: { type: 'string', enum: VALID_TODO_STATUSES },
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

function parseWithSchema(schema, args) {
  const parsed = schema.safeParse(args ?? {});
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ');
    return { ok: false, error: `Invalid arguments: ${details}` };
  }
  return { ok: true, data: parsed.data };
}

/**
 * Create the MCP JSON-RPC request handler backed by a persistent store.
 */
export function createMcpServer(store) {
  async function handleToolCall(name, rawArgs) {
    switch (name) {
      case 'open_inbox_zero': {
        const parsed = parseWithSchema(OpenInboxZeroSchema, rawArgs);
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
        const parsed = parseWithSchema(SaveProfileSchema, rawArgs);
        if (!parsed.ok) return toolError(parsed.error);
        const { profile, state } = await store.saveProfile(parsed.data);
        return toolResult(
          `Saved Inbox Zero preferences (aggressiveness: ${profile.aggressiveness}, completedAt: ${profile.completedAt}).`,
          { profile, state },
        );
      }

      case 'inbox_zero_sync_run': {
        const parsed = parseWithSchema(SyncRunSchema, rawArgs);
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
        const parsed = parseWithSchema(UpdateUnsubscribeSchema, rawArgs);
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
        const parsed = parseWithSchema(ToggleTodoSchema, rawArgs);
        if (!parsed.ok) return toolError(parsed.error);
        try {
          const { item, profile, state } = await store.toggleTodo(parsed.data);
          return toolResult(`Updated To-Do "${item.id}" to "${item.status}".`, {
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
        const parsed = parseWithSchema(ExportTodosSchema, rawArgs);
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
