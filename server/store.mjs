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
    autoUnsubscribeQueue: [],
    manualUnsubscribeQueue: [],
    todos: [],
    emailGroups: [],
    scanProgress: null,
    archiveManifest: [],
    stats: {
      scannedCount: 0,
      autoUnsubscribedCount: 0,
      autoReadyCount: 0,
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
 * Extract a normalized lowercase email address from a sender string.
 */
export function extractEmailAddress(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  const angleMatch = trimmed.match(/<([^>]+)>/);
  const candidate = angleMatch ? angleMatch[1] : trimmed;
  const emailMatch = candidate.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  return emailMatch ? emailMatch[0].toLowerCase() : '';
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

/**
 * Resolve senderIds against state.emailGroups[].senders[] and state.autoUnsubscribeQueue[]
 * matching by id, senderEmail, or domain.
 */
export function resolveSelectedSenders(state, senderIds = []) {
  const tokens = Array.isArray(senderIds)
    ? senderIds.map((v) => String(v ?? '').trim()).filter(Boolean)
    : [];
  const exactTokens = new Set(tokens);
  const lowerTokens = new Set();
  for (const tok of tokens) {
    const low = tok.toLowerCase();
    lowerTokens.add(low);
    if (low.startsWith('@')) lowerTokens.add(low.slice(1));
  }

  const emailGroups = Array.isArray(state?.emailGroups) ? state.emailGroups : [];
  const autoQueue = Array.isArray(state?.autoUnsubscribeQueue) ? state.autoUnsubscribeQueue : [];

  const groupSenders = [];
  for (const grp of emailGroups) {
    if (!grp || !Array.isArray(grp.senders)) continue;
    const grpCat = grp.category || grp.id || 'needs_review';
    for (const s of grp.senders) {
      if (!s || typeof s !== 'object') continue;
      groupSenders.push({ ...s, category: s.category || grpCat });
    }
  }

  const getIds = (item) => {
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    const email = extractEmailAddress(item.senderEmail || item.email || item.sender || item.from || '');
    const domain = extractDomain(item.domain || item.senderDomain || email || item.sender || item.from || '');
    return { id, email, domain };
  };

  const matchesTokens = (item) => {
    const { id, email, domain } = getIds(item);
    if (id && (exactTokens.has(id) || lowerTokens.has(id.toLowerCase()))) return true;
    if (email && lowerTokens.has(email)) return true;
    if (domain && lowerTokens.has(domain)) return true;
    return false;
  };

  const autoById = new Map();
  const autoByEmail = new Map();
  const autoByDomain = new Map();
  for (const q of autoQueue) {
    if (!q || typeof q !== 'object') continue;
    const { id, email, domain } = getIds(q);
    if (id) autoById.set(id, q);
    if (email && !autoByEmail.has(email)) autoByEmail.set(email, q);
    if (domain) {
      if (!autoByDomain.has(domain)) autoByDomain.set(domain, []);
      autoByDomain.get(domain).push(q);
    }
  }

  const groupById = new Map();
  const groupByEmail = new Map();
  for (const s of groupSenders) {
    const { id, email } = getIds(s);
    if (id) groupById.set(id, s);
    if (email && !groupByEmail.has(email)) groupByEmail.set(email, s);
  }

  const mergedByKey = new Map();
  const matchedIds = new Set();
  const matchedAutoQueueIds = new Set();
  const matchedEmails = new Set();
  const matchedDomains = new Set();

  const addResolved = (primary, secondary) => {
    const base = secondary ? { ...secondary, ...primary } : { ...primary };
    if (secondary) {
      if (!base.mailtoUrl && secondary.mailtoUrl) base.mailtoUrl = secondary.mailtoUrl;
      if (!base.gmailUrl && secondary.gmailUrl) base.gmailUrl = secondary.gmailUrl;
      if (!base.gmailSearchUrl && secondary.gmailSearchUrl) base.gmailSearchUrl = secondary.gmailSearchUrl;
      if (!base.latestThreadUrl && secondary.latestThreadUrl) base.latestThreadUrl = secondary.latestThreadUrl;
      if (!base.unsubscribeUrl && secondary.unsubscribeUrl) base.unsubscribeUrl = secondary.unsubscribeUrl;
      if ((!base.unsubscribeMethod || base.unsubscribeMethod === 'none') && (secondary.unsubscribeMethod || secondary.method)) {
        base.unsubscribeMethod = secondary.unsubscribeMethod || secondary.method;
      }
      if (!base.method && (secondary.method || secondary.unsubscribeMethod)) {
        base.method = secondary.method || secondary.unsubscribeMethod;
      }
      if (!base.sampleSubject && secondary.sampleSubject) base.sampleSubject = secondary.sampleSubject;
    }

    const { id, email, domain } = getIds(base);
    if (email && !base.senderEmail) base.senderEmail = email;
    if (domain && !base.domain) base.domain = domain;
    if (!base.mailtoUrl && typeof base.unsubscribeUrl === 'string' && base.unsubscribeUrl.toLowerCase().startsWith('mailto:')) {
      base.mailtoUrl = base.unsubscribeUrl;
    }
    if (!base.gmailUrl && base.gmailSearchUrl) {
      base.gmailUrl = base.gmailSearchUrl;
    }

    const key = email ? `email:${email}` : id ? `id:${id}` : domain ? `domain:${domain}` : `idx:${mergedByKey.size}`;
    if (!mergedByKey.has(key)) {
      mergedByKey.set(key, base);
    } else {
      const prev = mergedByKey.get(key);
      mergedByKey.set(key, {
        ...base,
        ...prev,
        mailtoUrl: prev.mailtoUrl || base.mailtoUrl || null,
        gmailUrl: prev.gmailUrl || base.gmailUrl || base.gmailSearchUrl || null,
        gmailSearchUrl: prev.gmailSearchUrl || base.gmailSearchUrl || null,
        latestThreadUrl: prev.latestThreadUrl || base.latestThreadUrl || null,
        unsubscribeUrl: prev.unsubscribeUrl || base.unsubscribeUrl || null,
      });
    }

    if (id) matchedIds.add(id);
    if (email) matchedEmails.add(email);
    if (domain) matchedDomains.add(domain);
  };

  for (const s of groupSenders) {
    if (!matchesTokens(s)) continue;
    const { id, email, domain } = getIds(s);
    const domainAutoList = domain ? autoByDomain.get(domain) : null;
    const domainAutoCandidate =
      domainAutoList && domainAutoList.length === 1
        ? (() => {
            const qEmail = extractEmailAddress(
              domainAutoList[0].senderEmail || domainAutoList[0].email || domainAutoList[0].sender || domainAutoList[0].from || '',
            );
            return !email || !qEmail || email === qEmail ? domainAutoList[0] : null;
          })()
        : null;
    const linkedAuto =
      (id && autoById.get(id)) ||
      (email && autoByEmail.get(email)) ||
      domainAutoCandidate;
    if (linkedAuto?.id) matchedAutoQueueIds.add(linkedAuto.id);
    if (s.id) matchedIds.add(s.id);
    addResolved(s, linkedAuto);
  }

  for (const q of autoQueue) {
    if (!matchesTokens(q)) continue;
    const { id, email } = getIds(q);
    if (q.id) matchedAutoQueueIds.add(q.id);
    const linkedGroup = (id && groupById.get(id)) || (email && groupByEmail.get(email)) || null;
    addResolved(q, linkedGroup);
  }

  return {
    senders: Array.from(mergedByKey.values()),
    matchedIds: Array.from(matchedIds),
    matchedAutoQueueIds: Array.from(matchedAutoQueueIds),
    matchedEmails: Array.from(matchedEmails),
    matchedDomains: Array.from(matchedDomains),
  };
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

let writeSeq = 0;

/**
 * Atomically write content via a temp file in the target directory followed by rename.
 */
export async function atomicWriteFile(filePath, content, { skipMkdir = false } = {}) {
  const dir = path.dirname(filePath);
  if (!skipMkdir) {
    await fs.promises.mkdir(dir, { recursive: true });
  }
  writeSeq += 1;
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.tmp.${process.pid}.${writeSeq}`);
  try {
    await fs.promises.writeFile(tmpPath, content, 'utf8');
    await fs.promises.rename(tmpPath, filePath);
  } catch (err) {
    await fs.promises.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

export async function atomicWriteJson(filePath, data, opts) {
  await atomicWriteFile(filePath, `${JSON.stringify(data)}\n`, opts);
}

function computeStats(state, baseStats = {}) {
  const manualQueue = Array.isArray(state.manualUnsubscribeQueue) ? state.manualUnsubscribeQueue : [];
  const autoQueue = Array.isArray(state.autoUnsubscribeQueue) ? state.autoUnsubscribeQueue : [];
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
    autoReadyCount: autoQueue.length,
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
    autoUnsubscribeQueue: Array.isArray(merged.autoUnsubscribeQueue)
      ? merged.autoUnsubscribeQueue
      : defaults.autoUnsubscribeQueue,
    manualUnsubscribeQueue: Array.isArray(merged.manualUnsubscribeQueue)
      ? merged.manualUnsubscribeQueue
      : defaults.manualUnsubscribeQueue,
    todos: Array.isArray(merged.todos) ? merged.todos : defaults.todos,
    emailGroups: Array.isArray(merged.emailGroups) ? merged.emailGroups : defaults.emailGroups,
    scanProgress:
      merged.scanProgress && typeof merged.scanProgress === 'object' && !Array.isArray(merged.scanProgress)
        ? merged.scanProgress
        : defaults.scanProgress,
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
  let dirEnsured = false;
  let cachedProfile = null;
  let cachedProfileStamp = null;
  let cachedState = null;
  let cachedStateStamp = null;
  let manualIdxById = new Map();
  let todoIdxById = new Map();

  function rebuildIndexes(state) {
    manualIdxById = new Map();
    const mq = state.manualUnsubscribeQueue;
    for (let i = 0; i < mq.length; i += 1) {
      const id = mq[i]?.id;
      if (id) manualIdxById.set(id, i);
    }
    todoIdxById = new Map();
    const td = state.todos;
    for (let i = 0; i < td.length; i += 1) {
      const id = td[i]?.id;
      if (id) todoIdxById.set(id, i);
    }
  }

  function serialize(fn) {
    const next = writeChain.then(fn, fn);
    writeChain = next.catch(() => {});
    return next;
  }

  async function ensureDir() {
    if (dirEnsured) return;
    await fs.promises.mkdir(resolvedDir, { recursive: true });
    dirEnsured = true;
  }

  async function statStampOrNull(filePath) {
    try {
      const st = await fs.promises.stat(filePath);
      return `${st.mtimeMs}:${st.size}`;
    } catch (err) {
      if (err && err.code === 'ENOENT') return null;
      throw err;
    }
  }

  async function readProfile() {
    const stamp = await statStampOrNull(profilePath);
    if (stamp === null) {
      cachedProfile = normalizeProfile(null);
      cachedProfileStamp = null;
      return cachedProfile;
    }
    if (cachedProfile !== null && stamp === cachedProfileStamp) {
      return cachedProfile;
    }
    const text = await fs.promises.readFile(profilePath, 'utf8');
    cachedProfile = normalizeProfile(JSON.parse(text));
    cachedProfileStamp = stamp;
    return cachedProfile;
  }

  async function readState() {
    const stamp = await statStampOrNull(statePath);
    if (stamp === null) {
      cachedState = normalizeState(null);
      cachedStateStamp = null;
      rebuildIndexes(cachedState);
      return cachedState;
    }
    if (cachedState !== null && stamp === cachedStateStamp) {
      return cachedState;
    }
    const text = await fs.promises.readFile(statePath, 'utf8');
    cachedState = normalizeState(JSON.parse(text));
    cachedStateStamp = stamp;
    rebuildIndexes(cachedState);
    return cachedState;
  }

  async function appendLedger(entry) {
    await ensureDir();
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

      await ensureDir();
      await Promise.all([
        atomicWriteJson(profilePath, next, { skipMkdir: true }).then(async () => {
          cachedProfile = next;
          cachedProfileStamp = await statStampOrNull(profilePath);
        }),
        appendLedger({
          type: 'save_profile',
          emailAddress: next.emailAddress,
          aggressiveness: next.aggressiveness,
          completedAt: next.completedAt,
        }),
      ]);

      return { profile: next, state };
    });
  }

  async function syncRun(payload = {}) {
    return serialize(async () => {
      const [profile, existing] = await Promise.all([readProfile(), readState()]);

      const autoUnsubscribed =
        payload.autoUnsubscribed !== undefined ? payload.autoUnsubscribed : existing.autoUnsubscribed;

      const autoUnsubscribeQueue =
        payload.autoUnsubscribeQueue !== undefined
          ? payload.autoUnsubscribeQueue
          : existing.autoUnsubscribeQueue || [];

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

      const emailGroups =
        payload.emailGroups !== undefined ? payload.emailGroups : existing.emailGroups || [];

      const scanProgress =
        payload.scanProgress !== undefined ? payload.scanProgress : existing.scanProgress || null;

      const lastSyncedAt =
        typeof payload.lastSyncedAt === 'string' && payload.lastSyncedAt.trim()
          ? payload.lastSyncedAt.trim()
          : new Date().toISOString();

      const nextState = {
        version: 1,
        autoUnsubscribed,
        autoUnsubscribeQueue,
        manualUnsubscribeQueue,
        todos,
        emailGroups,
        scanProgress,
        archiveManifest,
        lastSyncedAt,
      };
      nextState.stats = computeStats(nextState, {
        ...existing.stats,
        ...(payload.stats && typeof payload.stats === 'object' ? payload.stats : {}),
      });

      await ensureDir();
      rebuildIndexes(nextState);
      await Promise.all([
        atomicWriteJson(statePath, nextState, { skipMkdir: true }).then(async () => {
          cachedState = nextState;
          cachedStateStamp = await statStampOrNull(statePath);
        }),
        appendLedger({
          type: 'sync_run',
          lastSyncedAt,
          counts: {
            autoUnsubscribed: nextState.autoUnsubscribed.length,
            manualUnsubscribeQueue: nextState.manualUnsubscribeQueue.length,
            todos: nextState.todos.length,
            archiveManifest: nextState.archiveManifest.length,
          },
        }),
      ]);

      return { profile, state: nextState };
    });
  }

  async function updateUnsubscribe({ id, status }) {
    return serialize(async () => {
      const [profile, state] = await Promise.all([readProfile(), readState()]);
      const idx = manualIdxById.has(id)
        ? manualIdxById.get(id)
        : state.manualUnsubscribeQueue.findIndex((entry) => entry && entry.id === id);
      if (idx === -1 || !state.manualUnsubscribeQueue[idx] || state.manualUnsubscribeQueue[idx].id !== id) {
        const err = new Error(`Manual unsubscribe item not found: ${id}`);
        err.code = 'NOT_FOUND';
        throw err;
      }

      const updatedAt = new Date().toISOString();
      const current = state.manualUnsubscribeQueue[idx];
      const prevStatus = current.status || 'pending';
      const updatedItem = {
        ...current,
        status,
        updatedAt,
      };
      state.manualUnsubscribeQueue[idx] = updatedItem;

      if (prevStatus !== status) {
        const wasPending = prevStatus === 'pending';
        const isPending = status === 'pending';
        if (wasPending && !isPending) {
          state.stats.manualPendingCount = Math.max(0, (state.stats.manualPendingCount || 0) - 1);
          state.stats.manualDoneCount = (state.stats.manualDoneCount || 0) + 1;
        } else if (!wasPending && isPending) {
          state.stats.manualPendingCount = (state.stats.manualPendingCount || 0) + 1;
          state.stats.manualDoneCount = Math.max(0, (state.stats.manualDoneCount || 0) - 1);
        }
      }

      await ensureDir();
      let nextProfile = profile;
      const domain = extractDomain(current.domain || current.sender || current.from || '');
      const ops = [];
      if (status === 'whitelisted' && domain && !profile.whitelistDomains.includes(domain)) {
        nextProfile = normalizeProfile({
          ...profile,
          whitelistDomains: [...profile.whitelistDomains, domain],
        });
        ops.push(
          atomicWriteJson(profilePath, nextProfile, { skipMkdir: true }).then(async () => {
            cachedProfile = nextProfile;
            cachedProfileStamp = await statStampOrNull(profilePath);
          }),
        );
      }

      ops.push(
        atomicWriteJson(statePath, state, { skipMkdir: true }).then(async () => {
          cachedState = state;
          cachedStateStamp = await statStampOrNull(statePath);
        }),
        appendLedger({
          type: 'update_unsubscribe',
          id,
          status,
          domain: domain || null,
        }),
      );
      await Promise.all(ops);

      return { item: updatedItem, profile: nextProfile, state };
    });
  }

  async function toggleTodo({ id, status, priority, bucket }) {
    return serialize(async () => {
      const [profile, state] = await Promise.all([readProfile(), readState()]);
      const idx = todoIdxById.has(id)
        ? todoIdxById.get(id)
        : state.todos.findIndex((entry) => entry && entry.id === id);
      if (idx === -1 || !state.todos[idx] || state.todos[idx].id !== id) {
        const err = new Error(`To-Do item not found: ${id}`);
        err.code = 'NOT_FOUND';
        throw err;
      }

      const updatedAt = new Date().toISOString();
      const current = state.todos[idx];
      const prevStatus = current.status || 'open';
      const nextPriority = priority || current.priority;
      const nextBucket =
        bucket || (priority && PRIORITY_TO_BUCKET[priority] ? PRIORITY_TO_BUCKET[priority] : current.bucket);
      const nextStatus = status || prevStatus;

      const updatedItem = {
        ...current,
        status: nextStatus,
        ...(nextPriority ? { priority: nextPriority } : {}),
        ...(nextBucket ? { bucket: nextBucket } : {}),
        updatedAt,
      };
      state.todos[idx] = updatedItem;

      if (prevStatus !== nextStatus) {
        if (prevStatus === 'open') state.stats.todosOpenCount = Math.max(0, (state.stats.todosOpenCount || 0) - 1);
        else if (prevStatus === 'done') state.stats.todosDoneCount = Math.max(0, (state.stats.todosDoneCount || 0) - 1);
        if (nextStatus === 'open') state.stats.todosOpenCount = (state.stats.todosOpenCount || 0) + 1;
        else if (nextStatus === 'done') state.stats.todosDoneCount = (state.stats.todosDoneCount || 0) + 1;
      }

      await ensureDir();
      await Promise.all([
        atomicWriteJson(statePath, state, { skipMkdir: true }).then(async () => {
          cachedState = state;
          cachedStateStamp = await statStampOrNull(statePath);
        }),
        appendLedger({
          type: 'toggle_todo',
          id,
          status: nextStatus,
          ...(priority ? { priority: nextPriority } : {}),
        }),
      ]);

      return { item: updatedItem, profile, state };
    });
  }

  async function setScanControl({ action, scope, batchMode }) {
    return serialize(async () => {
      const [profile, state] = await Promise.all([readProfile(), readState()]);
      const pauseFile = path.join(resolvedDir, 'scan.pause');
      await ensureDir();
      if (action === 'pause') {
        await fs.promises.writeFile(pauseFile, `${new Date().toISOString()}\n`, 'utf8');
      } else {
        await fs.promises.unlink(pauseFile).catch(() => {});
      }

      const prevProg = state.scanProgress && typeof state.scanProgress === 'object' ? state.scanProgress : {};
      state.scanProgress = {
        ...prevProg,
        status: action === 'pause' ? 'idle' : 'scanning',
        ...(scope ? { scope } : {}),
        ...(batchMode ? { batchMode } : {}),
        updatedAt: new Date().toISOString(),
      };

      await Promise.all([
        atomicWriteJson(statePath, state, { skipMkdir: true }).then(async () => {
          cachedState = state;
          cachedStateStamp = await statStampOrNull(statePath);
        }),
        appendLedger({
          type: 'scan_control',
          action,
          scope: scope || prevProg.scope || 'inbox',
          batchMode: batchMode || prevProg.batchMode || 'all',
        }),
      ]);

      return { profile, state };
    });
  }

  async function applyBulkUnsubscribe({
    processedCount = 0,
    autoUnsubscribedItems = [],
    manualQueueItems = [],
    matchedIds = [],
    matchedAutoQueueIds = [],
    matchedEmails = [],
    senderIds = [],
  }) {
    return serialize(async () => {
      const [profile, state] = await Promise.all([readProfile(), readState()]);

      const existingAuto = Array.isArray(state.autoUnsubscribed) ? [...state.autoUnsubscribed] : [];
      const autoIdxById = new Map();
      for (let i = 0; i < existingAuto.length; i += 1) {
        if (existingAuto[i]?.id) autoIdxById.set(existingAuto[i].id, i);
      }
      for (const item of autoUnsubscribedItems) {
        if (!item) continue;
        if (item.id && autoIdxById.has(item.id)) {
          existingAuto[autoIdxById.get(item.id)] = item;
        } else {
          if (item.id) autoIdxById.set(item.id, existingAuto.length);
          existingAuto.push(item);
        }
      }

      const existingManual = Array.isArray(state.manualUnsubscribeQueue) ? [...state.manualUnsubscribeQueue] : [];
      const manualMapById = new Map();
      for (let i = 0; i < existingManual.length; i += 1) {
        if (existingManual[i]?.id) manualMapById.set(existingManual[i].id, i);
      }
      for (const item of manualQueueItems) {
        if (!item?.id) continue;
        if (manualMapById.has(item.id)) {
          const prev = existingManual[manualMapById.get(item.id)];
          existingManual[manualMapById.get(item.id)] = {
            ...prev,
            ...item,
            mailtoUrl: item.mailtoUrl || prev.mailtoUrl || null,
            gmailUrl: item.gmailUrl || prev.gmailUrl || null,
          };
        } else {
          existingManual.unshift(item);
          // Rebuild index offsets after unshift
          manualMapById.clear();
          for (let i = 0; i < existingManual.length; i += 1) {
            if (existingManual[i]?.id) manualMapById.set(existingManual[i].id, i);
          }
        }
      }

      const removeIdSet = new Set([...matchedIds, ...matchedAutoQueueIds]);
      const removeEmailSet = new Set(matchedEmails.map((e) => e.toLowerCase()));
      const remainingAutoQueue = (state.autoUnsubscribeQueue || []).filter((item) => {
        if (!item) return false;
        if (item.id && removeIdSet.has(item.id)) return false;
        const email = extractEmailAddress(item.senderEmail || item.email || item.sender || item.from || '');
        if (email && removeEmailSet.has(email)) return false;
        return true;
      });

      const nextState = {
        ...state,
        autoUnsubscribed: existingAuto,
        autoUnsubscribeQueue: remainingAutoQueue,
        manualUnsubscribeQueue: existingManual,
        lastSyncedAt: new Date().toISOString(),
      };
      nextState.stats = computeStats(nextState, state.stats);

      await ensureDir();
      rebuildIndexes(nextState);
      await Promise.all([
        atomicWriteJson(statePath, nextState, { skipMkdir: true }).then(async () => {
          cachedState = nextState;
          cachedStateStamp = await statStampOrNull(statePath);
        }),
        appendLedger({
          type: 'bulk_group_action',
          action: 'unsubscribe_selected',
          processedCount,
          succeededCount: autoUnsubscribedItems.length,
          fallbackCount: manualQueueItems.length,
          senderIds,
        }),
      ]);

      return {
        action: 'unsubscribe_selected',
        processedCount,
        succeededCount: autoUnsubscribedItems.length,
        fallbackCount: manualQueueItems.length,
        profile,
        state: nextState,
      };
    });
  }

  async function bulkWhitelistSenders({ senderIds }) {
    return serialize(async () => {
      const [profile, state] = await Promise.all([readProfile(), readState()]);
      const resolved = resolveSelectedSenders(state, senderIds);
      if (resolved.senders.length === 0) {
        const err = new Error('No matching senders found for the provided senderIds.');
        err.code = 'NOT_FOUND';
        throw err;
      }

      const domainSet = new Set(resolved.matchedDomains);
      for (const s of resolved.senders) {
        const d = extractDomain(s.domain || s.senderEmail || s.sender || s.from || '');
        if (d) domainSet.add(d);
      }
      const nextProfile = normalizeProfile({
        ...profile,
        whitelistDomains: [...profile.whitelistDomains, ...domainSet],
      });

      const removeIdSet = new Set([...resolved.matchedIds, ...resolved.matchedAutoQueueIds]);
      const removeEmailSet = new Set(resolved.matchedEmails);
      const matchesResolved = (item) => {
        if (!item) return false;
        if (item.id && removeIdSet.has(item.id)) return true;
        const email = extractEmailAddress(item.senderEmail || item.email || item.sender || item.from || '');
        if (email && removeEmailSet.has(email)) return true;
        const domain = extractDomain(item.domain || item.senderDomain || email || item.sender || item.from || '');
        if (domain && domainSet.has(domain)) return true;
        return false;
      };

      const remainingAutoQueue = (state.autoUnsubscribeQueue || []).filter((item) => !matchesResolved(item));
      const updatedAt = new Date().toISOString();
      const updatedManualQueue = (state.manualUnsubscribeQueue || []).map((item) =>
        matchesResolved(item) ? { ...item, status: 'whitelisted', updatedAt } : item,
      );

      const nextState = {
        ...state,
        autoUnsubscribeQueue: remainingAutoQueue,
        manualUnsubscribeQueue: updatedManualQueue,
        lastSyncedAt: updatedAt,
      };
      nextState.stats = computeStats(nextState, state.stats);

      await ensureDir();
      rebuildIndexes(nextState);
      await Promise.all([
        atomicWriteJson(profilePath, nextProfile, { skipMkdir: true }).then(async () => {
          cachedProfile = nextProfile;
          cachedProfileStamp = await statStampOrNull(profilePath);
        }),
        atomicWriteJson(statePath, nextState, { skipMkdir: true }).then(async () => {
          cachedState = nextState;
          cachedStateStamp = await statStampOrNull(statePath);
        }),
        appendLedger({
          type: 'bulk_group_action',
          action: 'whitelist_selected',
          processedCount: resolved.senders.length,
          domains: Array.from(domainSet),
          senderIds,
        }),
      ]);

      return {
        action: 'whitelist_selected',
        processedCount: resolved.senders.length,
        succeededCount: resolved.senders.length,
        fallbackCount: 0,
        profile: nextProfile,
        state: nextState,
      };
    });
  }

  async function bulkPromoteTodos({ senderIds }) {
    return serialize(async () => {
      const [profile, state] = await Promise.all([readProfile(), readState()]);
      const resolved = resolveSelectedSenders(state, senderIds);
      if (resolved.senders.length === 0) {
        const err = new Error('No matching senders found for the provided senderIds.');
        err.code = 'NOT_FOUND';
        throw err;
      }

      const now = new Date().toISOString();
      const nextTodos = Array.isArray(state.todos) ? [...state.todos] : [];

      for (const s of resolved.senders) {
        const email = extractEmailAddress(s.senderEmail || s.email || s.sender || s.from || '');
        const domain = extractDomain(s.domain || email || s.sender || s.from || '');
        const senderLabel = s.sender || email || domain || 'Unknown sender';
        const rawKey = (email || domain || s.id || senderLabel).toLowerCase().replace(/[^a-z0-9@._-]+/g, '_');
        const todoId = `todo_sender_${rawKey}`;
        const threadUrl =
          s.latestThreadUrl ||
          s.gmailSearchUrl ||
          s.gmailUrl ||
          (domain ? `https://mail.google.com/mail/u/0/#search/${encodeURIComponent(`in:inbox from:@${domain}`)}` : undefined);

        const existingIdx = nextTodos.findIndex((t) => {
          if (!t) return false;
          if (t.id === todoId) return true;
          const tEmail = extractEmailAddress(t.from || t.sender || '');
          if (email && tEmail && tEmail === email) return true;
          if (threadUrl && t.threadUrl && t.threadUrl === threadUrl) return true;
          return false;
        });

        if (existingIdx !== -1) {
          const prev = nextTodos[existingIdx];
          nextTodos[existingIdx] = {
            ...prev,
            priority: 'P1',
            bucket: 'P1 This Week',
            status: 'open',
            ...(threadUrl ? { threadUrl } : {}),
            updatedAt: now,
          };
        } else {
          const subject = s.sampleSubject || `Follow up: ${senderLabel}`;
          const count = Number.isFinite(s.messageCount) ? s.messageCount : 1;
          nextTodos.push({
            id: todoId,
            title: subject,
            subject,
            sender: senderLabel,
            from: email || senderLabel,
            ...(domain ? { domain } : {}),
            priority: 'P1',
            bucket: 'P1 This Week',
            action: count > 1 ? `Review ${count} messages from ${senderLabel}` : `Follow up with ${senderLabel}`,
            status: 'open',
            ...(threadUrl ? { threadUrl } : {}),
            createdAt: now,
            updatedAt: now,
          });
        }
      }

      const nextState = {
        ...state,
        todos: nextTodos,
        lastSyncedAt: now,
      };
      nextState.stats = computeStats(nextState, state.stats);

      await ensureDir();
      rebuildIndexes(nextState);
      await Promise.all([
        atomicWriteJson(statePath, nextState, { skipMkdir: true }).then(async () => {
          cachedState = nextState;
          cachedStateStamp = await statStampOrNull(statePath);
        }),
        appendLedger({
          type: 'bulk_group_action',
          action: 'promote_todo',
          processedCount: resolved.senders.length,
          senderIds,
        }),
      ]);

      return {
        action: 'promote_todo',
        processedCount: resolved.senders.length,
        succeededCount: resolved.senders.length,
        fallbackCount: 0,
        profile,
        state: nextState,
      };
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
    setScanControl,
    applyBulkUnsubscribe,
    bulkWhitelistSenders,
    bulkPromoteTodos,
    appendLedger,
  };
}
