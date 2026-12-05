import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const VALID_AGGRESSIVENESS = ['ruthless', 'balanced', 'review_first'];
export const VALID_UNSUBSCRIBE_STATUSES = ['pending', 'done', 'whitelisted', 'block_requested'];
export const VALID_TODO_STATUSES = ['open', 'done', 'snoozed'];
export const VALID_TODO_PRIORITIES = ['P0', 'P1', 'P2'];

const PRIORITY_TO_BUCKET = {
  P0: 'P0 Today',
  P1: 'P1 This Week',
  P2: 'P2 Waiting',
};

export function createDefaultProfile() {
  return {
    version: 1,
    completedAt: null,
    emailAddress: '',
    aggressiveness: 'ruthless',
    vipSenders: [],
    vipDomains: [],
    keepCategories: ['receipts', 'travel', 'security', 'banking'],
    unsubscribeTargets: ['promos', 'newsletters_selling', 'cold_sales_outreach', 'saas_marketing'],
    archiveBehavior: 'archive_after_confirm',
    todoBuckets: ['P0 Today', 'P1 This Week', 'P2 Waiting'],
    whitelistDomains: [],
  };
}

export function createDefaultState() {
  return {
    version: 1,
    autoUnsubscribed: [],
    manualUnsubscribeQueue: [],
    todos: [],
    archiveManifest: [],
    stats: {
      scannedCount: 0,
      autoUnsubscribedCount: 0,
      manualPendingCount: 0,
      manualDoneCount: 0,
      todosOpenCount: 0,
      todosDoneCount: 0,
      archiveCount: 0,
    },
    lastSyncedAt: null,
  };
}

/**
 * Resolve the persistent data directory from CLI `--data_dir`, `PLUGIN_DATA`, or `~/.neon-inbox-zero`.
 */
export function resolveDataDir(argv = process.argv.slice(2), env = process.env) {
  let rawDir = '';

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--data_dir=')) {
      rawDir = arg.slice('--data_dir='.length);
      break;
    }
    if (arg === '--data_dir' && i + 1 < argv.length) {
      rawDir = argv[i + 1];
      break;
    }
  }

  if (!rawDir || rawDir === '${PLUGIN_DATA}') {
    rawDir = env.PLUGIN_DATA && env.PLUGIN_DATA !== '${PLUGIN_DATA}' ? env.PLUGIN_DATA : '';
  }

  if (!rawDir) {
    rawDir = path.join(os.homedir(), '.neon-inbox-zero');
  } else if (rawDir === '~') {
    rawDir = os.homedir();
  } else if (rawDir.startsWith('~/')) {
    rawDir = path.join(os.homedir(), rawDir.slice(2));
  }

  return path.resolve(rawDir);
}

/**
 * Extract a normalized lowercase domain from a sender string or domain.
 */
export function extractDomain(value) {
  if (typeof value !== 'string') return '';
  let trimmed = value.trim();
  if (!trimmed) return '';

  const angleMatch = trimmed.match(/<([^>]+)>/);
  if (angleMatch) {
    trimmed = angleMatch[1].trim();
  }

  const atIndex = trimmed.lastIndexOf('@');
  if (atIndex !== -1) {
    trimmed = trimmed.slice(atIndex + 1).trim();
  }

  return trimmed.replace(/^mailto:/i, '').replace(/[>\s]+$/g, '').toLowerCase();
}

function dedupeStrings(values, { lowercase = false } = {}) {
  if (!Array.isArray(values)) return [];
  const seen = new Set();
  const out = [];
  for (const val of values) {
    if (typeof val !== 'string') continue;
    const cleaned = lowercase ? val.trim().toLowerCase() : val.trim();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
  }
  return out;
}

/**
 * Atomically write JSON via a temp file in the target directory followed by rename.
 */
export async function atomicWriteFile(filePath, content) {
  const dir = path.dirname(filePath);
  await fs.promises.mkdir(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}`,
  );
  try {
    await fs.promises.writeFile(tmpPath, content, 'utf8');
    await fs.promises.rename(tmpPath, filePath);
  } catch (err) {
    await fs.promises.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

export async function atomicWriteJson(filePath, data) {
  await atomicWriteFile(filePath, `${JSON.stringify(data, null, 2)}\n`);
}

function computeStats(state, baseStats = {}) {
  const manualQueue = Array.isArray(state.manualUnsubscribeQueue) ? state.manualUnsubscribeQueue : [];
  const todos = Array.isArray(state.todos) ? state.todos : [];
  const autoUnsubscribed = Array.isArray(state.autoUnsubscribed) ? state.autoUnsubscribed : [];
  const archiveManifest = Array.isArray(state.archiveManifest) ? state.archiveManifest : [];

  const manualPendingCount = manualQueue.filter((item) => (item?.status || 'pending') === 'pending').length;
  const manualDoneCount = manualQueue.length - manualPendingCount;
  const todosOpenCount = todos.filter((item) => (item?.status || 'open') === 'open').length;
  const todosDoneCount = todos.filter((item) => item?.status === 'done').length;

  return {
    ...(baseStats && typeof baseStats === 'object' && !Array.isArray(baseStats) ? baseStats : {}),
    autoUnsubscribedCount: autoUnsubscribed.length,
    manualPendingCount,
    manualDoneCount,
    todosOpenCount,
    todosDoneCount,
    archiveCount: archiveManifest.length,
  };
}

function normalizeProfile(raw) {
  const defaults = createDefaultProfile();
  const merged = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    version: 1,
    completedAt: typeof merged.completedAt === 'string' && merged.completedAt.trim() ? merged.completedAt.trim() : null,
    emailAddress: typeof merged.emailAddress === 'string' ? merged.emailAddress.trim() : defaults.emailAddress,
    aggressiveness: VALID_AGGRESSIVENESS.includes(merged.aggressiveness)
      ? merged.aggressiveness
      : defaults.aggressiveness,
    vipSenders: dedupeStrings(merged.vipSenders, { lowercase: true }),
    vipDomains: dedupeStrings(merged.vipDomains, { lowercase: true }),
    keepCategories: Array.isArray(merged.keepCategories)
      ? dedupeStrings(merged.keepCategories)
      : defaults.keepCategories,
    unsubscribeTargets: Array.isArray(merged.unsubscribeTargets)
      ? dedupeStrings(merged.unsubscribeTargets)
      : defaults.unsubscribeTargets,
    archiveBehavior:
      typeof merged.archiveBehavior === 'string' && merged.archiveBehavior.trim()
        ? merged.archiveBehavior.trim()
        : defaults.archiveBehavior,
    todoBuckets:
      Array.isArray(merged.todoBuckets) && merged.todoBuckets.length > 0
        ? dedupeStrings(merged.todoBuckets)
        : defaults.todoBuckets,
    whitelistDomains: dedupeStrings(merged.whitelistDomains, { lowercase: true }),
  };
}

function normalizeState(raw) {
  const defaults = createDefaultState();
  const merged = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const state = {
    version: 1,
    autoUnsubscribed: Array.isArray(merged.autoUnsubscribed) ? merged.autoUnsubscribed : defaults.autoUnsubscribed,
    manualUnsubscribeQueue: Array.isArray(merged.manualUnsubscribeQueue)
      ? merged.manualUnsubscribeQueue
      : defaults.manualUnsubscribeQueue,
    todos: Array.isArray(merged.todos) ? merged.todos : defaults.todos,
    archiveManifest: Array.isArray(merged.archiveManifest) ? merged.archiveManifest : defaults.archiveManifest,
    lastSyncedAt:
      typeof merged.lastSyncedAt === 'string' && merged.lastSyncedAt.trim() ? merged.lastSyncedAt.trim() : null,
  };
  state.stats = computeStats(state, merged.stats || defaults.stats);
  return state;
}

/**
 * Create a persistent atomic store for profile, triage state, and audit ledger.
 */
export function createStore(dataDir) {
  const resolvedDir = path.resolve(dataDir);
  const profilePath = path.join(resolvedDir, 'profile.json');
  const statePath = path.join(resolvedDir, 'state.json');
  const ledgerPath = path.join(resolvedDir, 'ledger.jsonl');
  const exportsDir = path.join(resolvedDir, 'exports');

  let writeChain = Promise.resolve();
  function serialize(fn) {
    const next = writeChain.then(fn, fn);
    writeChain = next.catch(() => {});
    return next;
  }

  async function readJsonOrNull(filePath) {
    try {
      const text = await fs.promises.readFile(filePath, 'utf8');
      return JSON.parse(text);
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        return null;
      }
      throw err;
    }
  }

  async function readProfile() {
    const raw = await readJsonOrNull(profilePath);
    return normalizeProfile(raw);
  }

  async function readState() {
    const raw = await readJsonOrNull(statePath);
    return normalizeState(raw);
  }

  async function appendLedger(entry) {
    await fs.promises.mkdir(resolvedDir, { recursive: true });
    const record = {
      timestamp: new Date().toISOString(),
      ...entry,
    };
    await fs.promises.appendFile(ledgerPath, `${JSON.stringify(record)}\n`, 'utf8');
    return record;
  }

  async function getSnapshot() {
    return serialize(async () => {
      const [profile, state] = await Promise.all([readProfile(), readState()]);
      return { profile, state };
    });
  }

  async function saveProfile(input = {}) {
    return serialize(async () => {
      const [existing, state] = await Promise.all([readProfile(), readState()]);
      const next = normalizeProfile({
        ...existing,
        ...input,
        completedAt:
          typeof input.completedAt === 'string' && input.completedAt.trim()
            ? input.completedAt.trim()
            : existing.completedAt || new Date().toISOString(),
      });

      await atomicWriteJson(profilePath, next);
      await appendLedger({
        type: 'save_profile',
        emailAddress: next.emailAddress,
        aggressiveness: next.aggressiveness,
        completedAt: next.completedAt,
      });

      return { profile: next, state };
    });
  }

  async function syncRun(payload = {}) {
    return serialize(async () => {
      const [profile, existing] = await Promise.all([readProfile(), readState()]);

      const autoUnsubscribed =
        payload.autoUnsubscribed !== undefined ? payload.autoUnsubscribed : existing.autoUnsubscribed;

      const rawManual =
        payload.manualUnsubscribeQueue !== undefined
          ? payload.manualUnsubscribeQueue
          : existing.manualUnsubscribeQueue;
      const manualUnsubscribeQueue = rawManual.map((item, idx) => ({
        ...item,
        id: item.id || item.threadId || item.messageId || `manual_${idx + 1}`,
        status: item.status || 'pending',
      }));

      const rawTodos = payload.todos !== undefined ? payload.todos : existing.todos;
      const todos = rawTodos.map((item, idx) => ({
        ...item,
        id: item.id || item.threadId || item.messageId || `todo_${idx + 1}`,
        status: item.status || 'open',
      }));

      const archiveManifest =
        payload.archiveManifest !== undefined ? payload.archiveManifest : existing.archiveManifest;

      const lastSyncedAt =
        typeof payload.lastSyncedAt === 'string' && payload.lastSyncedAt.trim()
          ? payload.lastSyncedAt.trim()
          : new Date().toISOString();

      const nextState = {
        version: 1,
        autoUnsubscribed,
        manualUnsubscribeQueue,
        todos,
        archiveManifest,
        lastSyncedAt,
      };
      nextState.stats = computeStats(nextState, {
        ...existing.stats,
        ...(payload.stats && typeof payload.stats === 'object' ? payload.stats : {}),
      });

      await atomicWriteJson(statePath, nextState);
      await appendLedger({
        type: 'sync_run',
        lastSyncedAt,
        counts: {
          autoUnsubscribed: nextState.autoUnsubscribed.length,
          manualUnsubscribeQueue: nextState.manualUnsubscribeQueue.length,
          todos: nextState.todos.length,
          archiveManifest: nextState.archiveManifest.length,
        },
      });

      return { profile, state: nextState };
    });
  }

  async function updateUnsubscribe({ id, status }) {
    return serialize(async () => {
      const [profile, state] = await Promise.all([readProfile(), readState()]);
      const idx = state.manualUnsubscribeQueue.findIndex((entry) => entry && entry.id === id);
      if (idx === -1) {
        const err = new Error(`Manual unsubscribe item not found: ${id}`);
        err.code = 'NOT_FOUND';
        throw err;
      }

      const updatedAt = new Date().toISOString();
      const current = state.manualUnsubscribeQueue[idx];
      const updatedItem = {
        ...current,
        status,
        updatedAt,
      };
      state.manualUnsubscribeQueue[idx] = updatedItem;
      state.stats = computeStats(state, state.stats);

      let nextProfile = profile;
      const domain = extractDomain(current.domain || current.sender || current.from || '');
      if (status === 'whitelisted' && domain) {
        if (!profile.whitelistDomains.includes(domain)) {
          nextProfile = normalizeProfile({
            ...profile,
            whitelistDomains: [...profile.whitelistDomains, domain],
          });
          await atomicWriteJson(profilePath, nextProfile);
        }
      }

      await atomicWriteJson(statePath, state);
      await appendLedger({
        type: 'update_unsubscribe',
        id,
        status,
        domain: domain || null,
      });

      return { item: updatedItem, profile: nextProfile, state };
    });
  }

  async function toggleTodo({ id, status, priority, bucket }) {
    return serialize(async () => {
      const [profile, state] = await Promise.all([readProfile(), readState()]);
      const idx = state.todos.findIndex((entry) => entry && entry.id === id);
      if (idx === -1) {
        const err = new Error(`To-Do item not found: ${id}`);
        err.code = 'NOT_FOUND';
        throw err;
      }

      const updatedAt = new Date().toISOString();
      const current = state.todos[idx];
      const nextPriority = priority || current.priority;
      const nextBucket =
        bucket || (priority && PRIORITY_TO_BUCKET[priority] ? PRIORITY_TO_BUCKET[priority] : current.bucket);
      const nextStatus = status || current.status || 'open';

      const updatedItem = {
        ...current,
        status: nextStatus,
        ...(nextPriority ? { priority: nextPriority } : {}),
        ...(nextBucket ? { bucket: nextBucket } : {}),
        updatedAt,
      };
      state.todos[idx] = updatedItem;
      state.stats = computeStats(state, state.stats);

      await atomicWriteJson(statePath, state);
      await appendLedger({
        type: 'toggle_todo',
        id,
        status: nextStatus,
        ...(priority ? { priority: nextPriority } : {}),
      });

      return { item: updatedItem, profile, state };
    });
  }

  return {
    dataDir: resolvedDir,
    profilePath,
    statePath,
    ledgerPath,
    exportsDir,
    getSnapshot,
    saveProfile,
    syncRun,
    updateUnsubscribe,
    toggleTodo,
    appendLedger,
  };
}
