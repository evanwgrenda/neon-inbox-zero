import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

type TabId = 'setup' | 'unsubscribes' | 'todos';
type Aggressiveness = 'ruthless' | 'balanced' | 'review_first';
type ArchiveBehavior = 'archive_after_confirm' | 'label_only';
type UnsubStatus = 'pending' | 'done' | 'whitelisted' | 'block_requested';
type TodoStatus = 'open' | 'done' | 'snoozed';

interface InboxProfile {
  version?: number;
  completedAt?: string | null;
  emailAddress?: string;
  aggressiveness?: Aggressiveness;
  vipSenders?: string[];
  vipDomains?: string[];
  keepCategories?: string[];
  unsubscribeTargets?: string[];
  archiveBehavior?: ArchiveBehavior;
  todoBuckets?: string[];
  whitelistDomains?: string[];
}

interface ManualUnsubscribeItem {
  id: string;
  sender?: string;
  from?: string;
  domain?: string;
  messageCount?: number;
  threadCount?: number;
  unsubscribeUrl?: string;
  url?: string;
  method?: string;
  failureReason?: string;
  reason?: string;
  status?: UnsubStatus;
  sampleSubject?: string;
}

interface TodoItem {
  id: string;
  priority?: string;
  bucket?: string;
  title?: string;
  subject?: string;
  sender?: string;
  from?: string;
  nextAction?: string;
  action?: string;
  summary?: string;
  due?: string;
  status?: TodoStatus;
  threadId?: string;
  threadUrl?: string;
  gmailUrl?: string;
  url?: string;
}

interface InboxState {
  autoUnsubscribed?: unknown[];
  manualUnsubscribeQueue?: ManualUnsubscribeItem[];
  todos?: TodoItem[];
  archiveManifest?: unknown[];
  stats?: Record<string, unknown>;
  lastSyncedAt?: string | null;
}

interface AppModel {
  activeTab: TabId;
  userPinnedTab: boolean;
  connected: boolean;
  canOpenLinks: boolean;
  canSendMessage: boolean;
  canCallServerTools: boolean;
  profile: InboxProfile;
  state: InboxState;
  openedIds: Set<string>;
  busyActionIds: Set<string>;
  savingProfile: boolean;
}

const DEFAULT_KEEP_CATEGORIES = ['receipts', 'travel', 'banking', 'security'];
const DEFAULT_UNSUB_TARGETS = [
  'promos',
  'newsletters_selling',
  'cold_sales_outreach',
  'saas_marketing',
];

const model: AppModel = {
  activeTab: 'setup',
  userPinnedTab: false,
  connected: false,
  canOpenLinks: false,
  canSendMessage: false,
  canCallServerTools: true,
  profile: {
    version: 1,
    completedAt: null,
    emailAddress: '',
    aggressiveness: 'balanced',
    vipSenders: [],
    vipDomains: [],
    keepCategories: [...DEFAULT_KEEP_CATEGORIES],
    unsubscribeTargets: [...DEFAULT_UNSUB_TARGETS],
    archiveBehavior: 'archive_after_confirm',
    todoBuckets: ['P0 Today', 'P1 This Week', 'P2 Waiting'],
    whitelistDomains: [],
  },
  state: {
    autoUnsubscribed: [],
    manualUnsubscribeQueue: [],
    todos: [],
    archiveManifest: [],
    stats: {},
    lastSyncedAt: null,
  },
  openedIds: new Set<string>(),
  busyActionIds: new Set<string>(),
  savingProfile: false,
};

// DOM References
const elStatusPill = document.getElementById('status-pill') as HTMLElement;
const btnRefresh = document.getElementById('btn-refresh') as HTMLButtonElement;
const elSetupCheck = document.getElementById('setup-check') as HTMLElement;
const elUnsubCount = document.getElementById('unsub-count') as HTMLElement;
const elTodoCount = document.getElementById('todo-count') as HTMLElement;
const elBanner = document.getElementById('banner') as HTMLElement;
const elBannerText = document.getElementById('banner-text') as HTMLElement;
const btnBannerClose = document.getElementById('btn-banner-close') as HTMLButtonElement;
const elToast = document.getElementById('toast') as HTMLElement;

const elSetupForm = document.getElementById('setup-form') as HTMLFormElement;
const elSetupSaveBadge = document.getElementById('setup-save-badge') as HTMLElement;
const elInputEmail = document.getElementById('input-email') as HTMLInputElement;
const elInputVips = document.getElementById('input-vips') as HTMLInputElement;
const elWhitelistChips = document.getElementById('whitelist-chips') as HTMLElement;
const btnSaveScan = document.getElementById('btn-save-scan') as HTMLButtonElement;

const elUnsubProgressLabel = document.getElementById('unsub-progress-label') as HTMLElement;
const elUnsubProgressBar = document.getElementById('unsub-progressbar') as HTMLElement;
const elUnsubProgressFill = document.getElementById('unsub-progress-fill') as HTMLElement;
const elUnsubAutoSummary = document.getElementById('unsub-auto-summary') as HTMLElement;
const elUnsubList = document.getElementById('unsub-list') as HTMLElement;
const elUnsubEmpty = document.getElementById('unsub-empty') as HTMLElement;
const elUnsubEmptyTitle = document.getElementById('unsub-empty-title') as HTMLElement;
const elUnsubEmptyDesc = document.getElementById('unsub-empty-desc') as HTMLElement;
const elUnsubClearedSection = document.getElementById('unsub-cleared-section') as HTMLDetailsElement;
const elUnsubClearedSummary = document.getElementById('unsub-cleared-summary') as HTMLElement;
const elUnsubClearedList = document.getElementById('unsub-cleared-list') as HTMLElement;

const elTodosSubtitle = document.getElementById('todos-subtitle') as HTMLElement;
const btnExportTodos = document.getElementById('btn-export-todos') as HTMLButtonElement;
const elTodosGroups = document.getElementById('todos-groups') as HTMLElement;
const elTodosEmpty = document.getElementById('todos-empty') as HTMLElement;

const app = new App({ name: 'neon-inbox-zero', version: '0.1.0' }, {});

let toastTimer: number | null = null;
let autoSaveTimer: number | null = null;
let hydratingForm = false;

function showToast(message: string): void {
  elToast.textContent = message;
  elToast.classList.add('visible');
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    elToast.classList.remove('visible');
  }, 2400);
}

function showBanner(message: string, isError = false): void {
  elBannerText.textContent = message;
  elBanner.classList.toggle('is-error', isError);
  elBanner.hidden = false;
}

function hideBanner(): void {
  elBanner.hidden = true;
}

function sanitizeSafeUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'mailto:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

function getSafeWebUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

function parseVipList(raw: string): { vipSenders: string[]; vipDomains: string[] } {
  const vipSenders: string[] = [];
  const vipDomains: string[] = [];
  const seen = new Set<string>();

  for (const part of raw.split(',')) {
    const token = part.trim().toLowerCase();
    if (!token || seen.has(token)) continue;
    seen.add(token);
    if (token.includes('@')) {
      vipSenders.push(token);
    } else {
      vipDomains.push(token.replace(/^@/, ''));
    }
  }
  return { vipSenders, vipDomains };
}

function extractTextFromToolResult(res: { content?: Array<{ type?: string; text?: string }> } | undefined): string {
  const textBlock = res?.content?.find((item) => item?.type === 'text' && typeof item.text === 'string');
  return textBlock?.text ?? '';
}

function normalizeIncomingState(payload: Record<string, unknown> | undefined): {
  tab?: TabId;
  profile?: InboxProfile;
  state?: InboxState;
} {
  if (!payload || typeof payload !== 'object') return {};

  const out: { tab?: TabId; profile?: InboxProfile; state?: InboxState } = {};
  if (payload.tab === 'setup' || payload.tab === 'unsubscribes' || payload.tab === 'todos') {
    out.tab = payload.tab;
  }
  if (payload.profile && typeof payload.profile === 'object') {
    out.profile = payload.profile as InboxProfile;
  }

  const stateSource =
    payload.state && typeof payload.state === 'object'
      ? (payload.state as Record<string, unknown>)
      : payload;

  const hasStateArrays =
    Array.isArray(stateSource.manualUnsubscribeQueue) ||
    Array.isArray(stateSource.todos) ||
    Array.isArray(stateSource.autoUnsubscribed) ||
    typeof stateSource.lastSyncedAt === 'string' ||
    (stateSource.stats && typeof stateSource.stats === 'object');

  if (hasStateArrays) {
    out.state = {
      autoUnsubscribed: Array.isArray(stateSource.autoUnsubscribed) ? stateSource.autoUnsubscribed : [],
      manualUnsubscribeQueue: Array.isArray(stateSource.manualUnsubscribeQueue)
        ? (stateSource.manualUnsubscribeQueue as ManualUnsubscribeItem[])
        : [],
      todos: Array.isArray(stateSource.todos) ? (stateSource.todos as TodoItem[]) : [],
      archiveManifest: Array.isArray(stateSource.archiveManifest) ? stateSource.archiveManifest : [],
      stats:
        stateSource.stats && typeof stateSource.stats === 'object'
          ? (stateSource.stats as Record<string, unknown>)
          : {},
      lastSyncedAt: typeof stateSource.lastSyncedAt === 'string' ? stateSource.lastSyncedAt : null,
    };
  }

  return out;
}

function mergePayload(payload: Record<string, unknown> | undefined): void {
  const parsed = normalizeIncomingState(payload);
  if (parsed.profile) {
    model.profile = { ...model.profile, ...parsed.profile };
    hydrateSetupForm();
  }
  if (parsed.state) {
    model.state = { ...model.state, ...parsed.state };
  }
  if (parsed.tab) {
    setActiveTab(parsed.tab, false);
  } else if (!model.userPinnedTab) {
    chooseDefaultTab();
  }
  renderAll();
}

function chooseDefaultTab(): void {
  if (!model.profile.completedAt) {
    setActiveTab('setup', false);
    return;
  }
  const pendingManual = getPendingUnsubscribes().length;
  if (pendingManual > 0) {
    setActiveTab('unsubscribes', false);
    return;
  }
  const openTodos = getOpenTodosCount();
  if (openTodos > 0) {
    setActiveTab('todos', false);
    return;
  }
  setActiveTab('setup', false);
}

function setActiveTab(tab: TabId, userInitiated = true): void {
  model.activeTab = tab;
  if (userInitiated) {
    model.userPinnedTab = true;
  }

  const tabs: TabId[] = ['setup', 'unsubscribes', 'todos'];
  for (const id of tabs) {
    const btn = document.getElementById(`tab-${id}`) as HTMLButtonElement | null;
    const panel = document.getElementById(`panel-${id}`) as HTMLElement | null;
    const selected = id === tab;
    if (btn) btn.setAttribute('aria-selected', selected ? 'true' : 'false');
    if (panel) panel.hidden = !selected;
  }
}

function getManualQueue(): ManualUnsubscribeItem[] {
  return Array.isArray(model.state.manualUnsubscribeQueue) ? model.state.manualUnsubscribeQueue : [];
}

function getPendingUnsubscribes(): ManualUnsubscribeItem[] {
  return getManualQueue().filter((item) => !item.status || item.status === 'pending');
}

function getClearedUnsubscribes(): ManualUnsubscribeItem[] {
  return getManualQueue().filter((item) => item.status && item.status !== 'pending');
}

function getTodos(): TodoItem[] {
  return Array.isArray(model.state.todos) ? model.state.todos : [];
}

function getOpenTodosCount(): number {
  return getTodos().filter((t) => t.status !== 'done').length;
}

function hydrateSetupForm(): void {
  hydratingForm = true;
  try {
    elInputEmail.value = model.profile.emailAddress ?? '';

    const combinedVips = [
      ...(model.profile.vipSenders ?? []),
      ...(model.profile.vipDomains ?? []),
    ];
    elInputVips.value = combinedVips.join(', ');

    const policy = model.profile.aggressiveness ?? 'balanced';
    elSetupForm
      .querySelectorAll<HTMLInputElement>('input[name="aggressiveness"]')
      .forEach((radio) => {
        radio.checked = radio.value === policy;
      });

    const keepSet = new Set(model.profile.keepCategories ?? DEFAULT_KEEP_CATEGORIES);
    elSetupForm
      .querySelectorAll<HTMLInputElement>('input[name="keepCategories"]')
      .forEach((box) => {
        box.checked = keepSet.has(box.value);
      });

    const archive = model.profile.archiveBehavior ?? 'archive_after_confirm';
    elSetupForm
      .querySelectorAll<HTMLInputElement>('input[name="archiveBehavior"]')
      .forEach((radio) => {
        radio.checked = radio.value === archive;
      });
  } finally {
    hydratingForm = false;
  }
}

function readSetupFormIntoProfile(markComplete: boolean): InboxProfile {
  const checkedPolicy = elSetupForm.querySelector<HTMLInputElement>(
    'input[name="aggressiveness"]:checked'
  )?.value as Aggressiveness | undefined;

  const checkedArchive = elSetupForm.querySelector<HTMLInputElement>(
    'input[name="archiveBehavior"]:checked'
  )?.value as ArchiveBehavior | undefined;

  const keepCategories: string[] = [];
  elSetupForm
    .querySelectorAll<HTMLInputElement>('input[name="keepCategories"]:checked')
    .forEach((box) => keepCategories.push(box.value));

  const { vipSenders, vipDomains } = parseVipList(elInputVips.value);

  const completedAt = markComplete
    ? model.profile.completedAt || new Date().toISOString()
    : model.profile.completedAt ?? null;

  return {
    ...model.profile,
    version: 1,
    completedAt,
    emailAddress: elInputEmail.value.trim(),
    aggressiveness: checkedPolicy ?? 'balanced',
    vipSenders,
    vipDomains,
    keepCategories,
    archiveBehavior: checkedArchive ?? 'archive_after_confirm',
  };
}

function renderChromeAndBadges(): void {
  const completed = Boolean(model.profile.completedAt);
  elSetupCheck.hidden = !completed;
  elSetupSaveBadge.hidden = !completed;
  elSetupSaveBadge.textContent = model.savingProfile ? 'Saving…' : 'Saved ✓';

  const pendingCount = getPendingUnsubscribes().length;
  elUnsubCount.textContent = String(pendingCount);
  elUnsubCount.classList.toggle('amber', pendingCount > 0);

  const openTodoCount = getOpenTodosCount();
  elTodoCount.textContent = String(openTodoCount);

  if (model.profile.emailAddress) {
    elStatusPill.textContent = model.profile.emailAddress;
    elStatusPill.title = model.profile.emailAddress;
  } else if (completed) {
    elStatusPill.textContent = 'Configured';
  } else {
    elStatusPill.textContent = 'Answer once';
  }

  const whitelist = model.profile.whitelistDomains ?? [];
  elWhitelistChips.innerHTML = '';
  if (whitelist.length > 0) {
    elWhitelistChips.hidden = false;
    for (const domain of whitelist) {
      const chip = document.createElement('span');
      chip.className = 'chip';
      chip.textContent = `Keep: ${domain}`;
      elWhitelistChips.appendChild(chip);
    }
  } else {
    elWhitelistChips.hidden = true;
  }
}

function renderManualUnsubscribes(): void {
  const allItems = getManualQueue();
  const pending = getPendingUnsubscribes();
  const cleared = getClearedUnsubscribes();
  const total = allItems.length;
  const clearedCount = cleared.length;
  const pct = total > 0 ? Math.round((clearedCount / total) * 100) : 0;

  elUnsubProgressLabel.textContent = `${clearedCount} of ${total} cleared`;
  elUnsubProgressBar.setAttribute('aria-valuenow', String(pct));
  elUnsubProgressFill.style.width = `${pct}%`;

  const autoCount = Array.isArray(model.state.autoUnsubscribed)
    ? model.state.autoUnsubscribed.length
    : Number(model.state.stats?.autoUnsubscribedCount ?? 0);

  if (autoCount > 0) {
    elUnsubAutoSummary.hidden = false;
    elUnsubAutoSummary.textContent = `${autoCount} sender${autoCount === 1 ? '' : 's'} auto-unsubscribed via RFC 8058`;
  } else {
    elUnsubAutoSummary.hidden = true;
  }

  elUnsubList.innerHTML = '';

  if (pending.length === 0) {
    elUnsubEmpty.hidden = false;
    if (total > 0) {
      elUnsubEmptyTitle.textContent = `All ${total} sender${total === 1 ? '' : 's'} cleared`;
      elUnsubEmptyDesc.textContent = 'Every manual unsubscribe in this batch has been handled.';
    } else {
      elUnsubEmptyTitle.textContent = 'Queue is clear';
      elUnsubEmptyDesc.textContent =
        'Senders that cannot be auto-unsubscribed will appear here for one-click removal.';
    }
  } else {
    elUnsubEmpty.hidden = true;
    for (const item of pending) {
      elUnsubList.appendChild(buildUnsubCard(item));
    }
  }

  elUnsubClearedList.innerHTML = '';
  if (cleared.length > 0) {
    elUnsubClearedSection.hidden = false;
    elUnsubClearedSummary.textContent = `Cleared senders (${cleared.length})`;
    for (const item of cleared) {
      const row = document.createElement('div');
      row.className = 'cleared-row';

      const meta = document.createElement('span');
      meta.className = 'cleared-meta';
      const label = item.sender || item.from || item.domain || item.id;
      const statusLabel =
        item.status === 'whitelisted'
          ? 'Kept'
          : item.status === 'block_requested'
            ? 'Block queued'
            : 'Done';
      meta.textContent = `${label} · ${statusLabel}`;

      const undoBtn = document.createElement('button');
      undoBtn.type = 'button';
      undoBtn.className = 'btn-action keep';
      undoBtn.textContent = 'Undo';
      undoBtn.disabled = model.busyActionIds.has(item.id);
      undoBtn.addEventListener('click', () => {
        void updateUnsubscribeStatus(item, 'pending');
      });

      row.appendChild(meta);
      row.appendChild(undoBtn);
      elUnsubClearedList.appendChild(row);
    }
  } else {
    elUnsubClearedSection.hidden = true;
  }
}

function buildUnsubCard(item: ManualUnsubscribeItem): HTMLElement {
  const card = document.createElement('article');
  card.className = 'unsub-card';
  const isOpened = model.openedIds.has(item.id);
  if (isOpened) card.classList.add('is-opened');

  const top = document.createElement('div');
  top.className = 'unsub-top';

  const identity = document.createElement('div');
  identity.className = 'unsub-identity';

  const senderEl = document.createElement('div');
  senderEl.className = 'unsub-sender';
  senderEl.textContent = item.sender || item.from || item.domain || 'Unknown sender';

  const domainEl = document.createElement('div');
  domainEl.className = 'unsub-domain';
  domainEl.textContent = item.domain ? `${item.domain}${item.method ? ` · ${item.method}` : ''}` : item.method || '';

  identity.appendChild(senderEl);
  if (domainEl.textContent) identity.appendChild(domainEl);

  const count = item.messageCount ?? item.threadCount ?? 1;
  const countPill = document.createElement('span');
  countPill.className = 'count-pill';
  countPill.textContent = `${count} msg${count === 1 ? '' : 's'}`;

  top.appendChild(identity);
  top.appendChild(countPill);
  card.appendChild(top);

  if (item.sampleSubject) {
    const subj = document.createElement('div');
    subj.className = 'unsub-subject';
    subj.textContent = item.sampleSubject;
    subj.title = item.sampleSubject;
    card.appendChild(subj);
  }

  const reasonText = item.failureReason || item.reason;
  if (reasonText) {
    const reasonEl = document.createElement('div');
    reasonEl.className = 'unsub-reason';
    reasonEl.textContent = reasonText;
    card.appendChild(reasonEl);
  }

  if (isOpened) {
    const cue = document.createElement('div');
    cue.className = 'opened-cue';
    cue.textContent = 'Opened — click Done ✓ when finished';
    card.appendChild(cue);
  }

  const safeUrl = sanitizeSafeUrl(item.unsubscribeUrl ?? item.url);
  const busy = model.busyActionIds.has(item.id);

  const actions = document.createElement('div');
  actions.className = 'card-actions';

  const btnOpen = document.createElement('button');
  btnOpen.type = 'button';
  btnOpen.className = 'btn-action open-link';
  btnOpen.textContent = 'Open Link ↗';
  btnOpen.disabled = busy || !safeUrl;
  if (!safeUrl) {
    btnOpen.title = 'No valid unsubscribe URL available';
  } else if (!model.canOpenLinks) {
    btnOpen.title = 'Host cannot open external links directly — click to reveal URL';
  }
  btnOpen.addEventListener('click', () => {
    void handleOpenUnsubLink(item, safeUrl);
  });

  const btnDone = document.createElement('button');
  btnDone.type = 'button';
  btnDone.className = 'btn-action mark-done';
  btnDone.textContent = 'Done ✓';
  btnDone.disabled = busy;
  btnDone.addEventListener('click', () => {
    void updateUnsubscribeStatus(item, 'done');
  });

  const btnKeep = document.createElement('button');
  btnKeep.type = 'button';
  btnKeep.className = 'btn-action keep';
  btnKeep.textContent = 'Keep';
  btnKeep.disabled = busy;
  btnKeep.title = 'Whitelist this sender/domain';
  btnKeep.addEventListener('click', () => {
    void updateUnsubscribeStatus(item, 'whitelisted');
  });

  const btnBlock = document.createElement('button');
  btnBlock.type = 'button';
  btnBlock.className = 'btn-action block';
  btnBlock.textContent = 'Block';
  btnBlock.disabled = busy;
  btnBlock.title = 'Flag sender for Gmail block filter';
  btnBlock.addEventListener('click', () => {
    void updateUnsubscribeStatus(item, 'block_requested');
  });

  actions.appendChild(btnOpen);
  actions.appendChild(btnDone);
  actions.appendChild(btnKeep);
  actions.appendChild(btnBlock);
  card.appendChild(actions);

  if (safeUrl && !model.canOpenLinks && isOpened) {
    const fallback = document.createElement('div');
    fallback.className = 'url-fallback';
    fallback.textContent = safeUrl;
    card.appendChild(fallback);
  }

  return card;
}

function resolveTodoGroupLabel(priority: string | undefined): 'P0 Today' | 'P1 This Week' | 'P2 Waiting' {
  const norm = (priority || '').toUpperCase().trim();
  if (norm.startsWith('P0')) return 'P0 Today';
  if (norm.startsWith('P1')) return 'P1 This Week';
  return 'P2 Waiting';
}

function renderTodos(): void {
  const todos = getTodos();
  const openCount = getOpenTodosCount();
  elTodosSubtitle.textContent =
    todos.length > 0
      ? `${openCount} open · ${todos.length - openCount} completed`
      : 'Actionable threads from your scan';

  elTodosGroups.innerHTML = '';

  if (todos.length === 0) {
    elTodosEmpty.hidden = false;
    return;
  }
  elTodosEmpty.hidden = true;

  const bucketOrder: Array<'P0 Today' | 'P1 This Week' | 'P2 Waiting'> = [
    'P0 Today',
    'P1 This Week',
    'P2 Waiting',
  ];

  const grouped = new Map<string, TodoItem[]>();
  for (const label of bucketOrder) grouped.set(label, []);
  for (const todo of todos) {
    const label = resolveTodoGroupLabel(todo.priority || todo.bucket);
    grouped.get(label)!.push(todo);
  }

  for (const label of bucketOrder) {
    const list = grouped.get(label)!;
    if (list.length === 0) continue;

    const section = document.createElement('section');
    section.className = 'todo-group';

    const header = document.createElement('div');
    header.className = 'todo-group-header';
    const titleSpan = document.createElement('span');
    titleSpan.textContent = label;
    const countSpan = document.createElement('span');
    countSpan.textContent = String(list.length);
    header.appendChild(titleSpan);
    header.appendChild(countSpan);
    section.appendChild(header);

    for (const todo of list) {
      section.appendChild(buildTodoCard(todo));
    }

    elTodosGroups.appendChild(section);
  }
}

function buildTodoCard(todo: TodoItem): HTMLElement {
  const isDone = todo.status === 'done';
  const card = document.createElement('article');
  card.className = `todo-card${isDone ? ' is-done' : ''}`;

  const checkBtn = document.createElement('button');
  checkBtn.type = 'button';
  checkBtn.className = 'todo-check';
  checkBtn.setAttribute('aria-pressed', isDone ? 'true' : 'false');
  checkBtn.setAttribute('aria-label', isDone ? 'Mark To-Do open' : 'Mark To-Do done');
  checkBtn.textContent = isDone ? '✓' : '';
  checkBtn.disabled = model.busyActionIds.has(todo.id);
  checkBtn.addEventListener('click', () => {
    void toggleTodo(todo);
  });

  const content = document.createElement('div');
  content.className = 'todo-content';

  const titleEl = document.createElement('div');
  titleEl.className = 'todo-title';
  titleEl.textContent = todo.title || todo.subject || 'Action item';
  content.appendChild(titleEl);

  const metaParts: string[] = [];
  const todoSender = todo.sender || todo.from;
  if (todoSender) metaParts.push(todoSender);
  if (todo.due) metaParts.push(`Due ${todo.due}`);
  if (metaParts.length > 0) {
    const metaEl = document.createElement('div');
    metaEl.className = 'todo-meta';
    metaEl.textContent = metaParts.join(' · ');
    content.appendChild(metaEl);
  }

  const note = todo.nextAction || todo.action || todo.summary;
  if (note) {
    const noteEl = document.createElement('div');
    noteEl.className = 'todo-action-note';
    noteEl.textContent = note;
    content.appendChild(noteEl);
  }

  const threadWebUrl = getSafeWebUrl(todo.threadUrl ?? todo.gmailUrl ?? todo.url);
  if (threadWebUrl || model.canSendMessage) {
    const actions = document.createElement('div');
    actions.className = 'todo-actions';

    if (threadWebUrl) {
      const btnGmail = document.createElement('button');
      btnGmail.type = 'button';
      btnGmail.className = 'btn-action open-link';
      btnGmail.textContent = 'Open in Gmail ↗';
      btnGmail.disabled = !model.canOpenLinks;
      if (!model.canOpenLinks) {
        btnGmail.title = 'Host does not support opening external links';
      }
      btnGmail.addEventListener('click', () => {
        void handleOpenGmailThread(threadWebUrl);
      });
      actions.appendChild(btnGmail);
    }

    if (model.canSendMessage) {
      const btnDraft = document.createElement('button');
      btnDraft.type = 'button';
      btnDraft.className = 'btn-action';
      btnDraft.textContent = 'Draft Reply';
      btnDraft.addEventListener('click', () => {
        void handleDraftReply(todo);
      });
      actions.appendChild(btnDraft);
    }

    content.appendChild(actions);
  }

  card.appendChild(checkBtn);
  card.appendChild(content);
  return card;
}

function renderAll(): void {
  renderChromeAndBadges();
  renderManualUnsubscribes();
  renderTodos();
}

// Server & Host Actions
async function fetchLiveState(silent = false): Promise<void> {
  if (!model.connected || !model.canCallServerTools) return;
  try {
    const res = await app.callServerTool({
      name: 'inbox_zero_get_state',
      arguments: {},
    });
    if (res.isError) {
      throw new Error(extractTextFromToolResult(res) || 'Failed to read Inbox Zero state');
    }
    mergePayload(res.structuredContent as Record<string, unknown> | undefined);
    if (!silent) {
      showToast('State refreshed');
    }
  } catch (err) {
    if (!silent) {
      const msg = err instanceof Error ? err.message : String(err);
      showBanner(`Could not load Inbox Zero state: ${msg}`, true);
    }
  }
}

async function persistProfile(profileToSave: InboxProfile, showConfirmationToast: boolean): Promise<boolean> {
  model.profile = profileToSave;
  model.savingProfile = true;
  renderChromeAndBadges();

  if (!model.connected || !model.canCallServerTools) {
    model.savingProfile = false;
    renderChromeAndBadges();
    showBanner('Host tool bridge unavailable — preferences kept in current session only.', true);
    return false;
  }

  try {
    const res = await app.callServerTool({
      name: 'inbox_zero_save_profile',
      arguments: {
        emailAddress: profileToSave.emailAddress ?? '',
        aggressiveness: profileToSave.aggressiveness ?? 'balanced',
        vipSenders: profileToSave.vipSenders ?? [],
        vipDomains: profileToSave.vipDomains ?? [],
        keepCategories: profileToSave.keepCategories ?? [],
        unsubscribeTargets: profileToSave.unsubscribeTargets ?? DEFAULT_UNSUB_TARGETS,
        archiveBehavior: profileToSave.archiveBehavior ?? 'archive_after_confirm',
        whitelistDomains: profileToSave.whitelistDomains ?? [],
        completedAt: profileToSave.completedAt ?? new Date().toISOString(),
      },
    });
    if (res.isError) {
      throw new Error(extractTextFromToolResult(res) || 'Failed to save preferences');
    }
    const sc = res.structuredContent as Record<string, unknown> | undefined;
    if (sc?.profile && typeof sc.profile === 'object') {
      model.profile = { ...model.profile, ...(sc.profile as InboxProfile) };
      hydrateSetupForm();
    } else if (!model.profile.completedAt) {
      model.profile.completedAt = new Date().toISOString();
    }
    if (showConfirmationToast) {
      showToast('Preferences saved ✓');
    }
    hideBanner();
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    showBanner(`Save failed: ${msg}`, true);
    return false;
  } finally {
    model.savingProfile = false;
    renderChromeAndBadges();
  }
}

function scheduleEagerProfileSave(): void {
  if (hydratingForm) return;
  if (!model.profile.completedAt) return;
  if (autoSaveTimer !== null) window.clearTimeout(autoSaveTimer);
  autoSaveTimer = window.setTimeout(() => {
    const nextProfile = readSetupFormIntoProfile(true);
    void persistProfile(nextProfile, false);
  }, 260);
}

async function handleSaveAndScan(event: Event): Promise<void> {
  event.preventDefault();
  btnSaveScan.disabled = true;
  const originalLabel = btnSaveScan.textContent;
  btnSaveScan.textContent = 'Saving Preferences…';

  try {
    const profileToSave = readSetupFormIntoProfile(true);
    const saved = await persistProfile(profileToSave, true);
    if (!saved) return;

    if (getPendingUnsubscribes().length > 0) {
      setActiveTab('unsubscribes', true);
    }

    if (model.canSendMessage) {
      const vips = [...(profileToSave.vipSenders ?? []), ...(profileToSave.vipDomains ?? [])].join(', ') || 'none';
      const kept = (profileToSave.keepCategories ?? []).join(', ') || 'none';
      const promptText = [
        'Run an Inbox Zero scan using my saved preferences:',
        `- Email: ${profileToSave.emailAddress || '(default connected Gmail)'}`,
        `- Policy: ${profileToSave.aggressiveness}`,
        `- Protected VIPs/domains: ${vips}`,
        `- Always keep protected: ${kept}`,
        `- After-triage behavior: ${profileToSave.archiveBehavior}`,
        'Classify threads read-only first, execute approved RFC 8058 one-click unsubscribes, and call inbox_zero_sync_run so the Manual Unsubscribes queue and To-Dos update in the side pane.',
      ].join('\n');

      const sendRes = await app.sendMessage({
        role: 'user',
        content: [{ type: 'text', text: promptText }],
      });
      if (sendRes?.isError) {
        showBanner('Preferences saved, but host declined starting the scan message.', false);
      } else {
        showToast('Preferences saved — inbox scan requested');
      }
    } else {
      showToast('Preferences saved ✓ — ask your assistant to scan your inbox');
    }
  } finally {
    btnSaveScan.disabled = false;
    btnSaveScan.textContent = originalLabel || 'Save Preferences & Scan Inbox';
  }
}

async function handleOpenUnsubLink(item: ManualUnsubscribeItem, safeUrl: string | null): Promise<void> {
  if (!safeUrl) return;
  model.openedIds.add(item.id);
  renderManualUnsubscribes();

  if (!model.canOpenLinks) {
    showBanner(`Host link opening disabled — open manually: ${safeUrl}`, false);
    return;
  }

  try {
    const res = await app.openLink({ url: safeUrl });
    if (res?.isError) {
      showBanner(`Host blocked opening ${safeUrl}`, true);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    showBanner(`Could not open link: ${msg}`, true);
  }
}

async function updateUnsubscribeStatus(item: ManualUnsubscribeItem, status: UnsubStatus): Promise<void> {
  if (!model.connected || !model.canCallServerTools) {
    showBanner('Host tool bridge unavailable — cannot persist status update.', true);
    return;
  }

  model.busyActionIds.add(item.id);
  renderManualUnsubscribes();

  try {
    const res = await app.callServerTool({
      name: 'inbox_zero_update_unsubscribe',
      arguments: {
        id: item.id,
        status,
      },
    });
    if (res.isError) {
      throw new Error(extractTextFromToolResult(res) || 'Failed to update unsubscribe status');
    }

    if (res.structuredContent) {
      mergePayload(res.structuredContent as Record<string, unknown>);
    } else {
      item.status = status;
      if (status === 'whitelisted' && item.domain) {
        const list = new Set(model.profile.whitelistDomains ?? []);
        list.add(item.domain);
        model.profile.whitelistDomains = Array.from(list);
      }
      renderAll();
    }

    const displayLabel = item.sender || item.from || item.domain || 'sender';
    if (status === 'done') showToast(`Cleared ${displayLabel}`);
    else if (status === 'whitelisted') showToast(`Kept & whitelisted ${item.domain || displayLabel}`);
    else if (status === 'block_requested') showToast(`Flagged ${displayLabel} to block`);
    else showToast('Restored to queue');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    showBanner(`Update failed: ${msg}`, true);
  } finally {
    model.busyActionIds.delete(item.id);
    renderAll();
  }
}

async function toggleTodo(todo: TodoItem): Promise<void> {
  if (!model.connected || !model.canCallServerTools) {
    showBanner('Host tool bridge unavailable — cannot update To-Do.', true);
    return;
  }

  const nextStatus: TodoStatus = todo.status === 'done' ? 'open' : 'done';
  model.busyActionIds.add(todo.id);
  renderTodos();

  try {
    const res = await app.callServerTool({
      name: 'inbox_zero_toggle_todo',
      arguments: {
        id: todo.id,
        status: nextStatus,
      },
    });
    if (res.isError) {
      throw new Error(extractTextFromToolResult(res) || 'Failed to toggle To-Do');
    }

    if (res.structuredContent) {
      mergePayload(res.structuredContent as Record<string, unknown>);
    } else {
      todo.status = nextStatus;
      renderAll();
    }
    showToast(nextStatus === 'done' ? 'To-Do completed ✓' : 'To-Do reopened');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    showBanner(`To-Do update failed: ${msg}`, true);
  } finally {
    model.busyActionIds.delete(todo.id);
    renderAll();
  }
}

async function handleOpenGmailThread(url: string): Promise<void> {
  if (!model.canOpenLinks) {
    showBanner(`Host link opening disabled: ${url}`, false);
    return;
  }
  try {
    const res = await app.openLink({ url });
    if (res?.isError) {
      showBanner(`Host blocked opening ${url}`, true);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    showBanner(`Could not open Gmail thread: ${msg}`, true);
  }
}

async function handleDraftReply(todo: TodoItem): Promise<void> {
  if (!model.canSendMessage) {
    showBanner('Host does not support sending prompt messages from the side pane.', false);
    return;
  }
  const subject = todo.title || todo.subject || 'this thread';
  const todoSender = todo.sender || todo.from;
  const sender = todoSender ? ` to ${todoSender}` : '';
  const threadHint = todo.threadId ? ` (threadId: ${todo.threadId})` : '';
  try {
    const res = await app.sendMessage({
      role: 'user',
      content: [
        {
          type: 'text',
          text: `Draft a crisp, helpful reply${sender} for "${subject}"${threadHint}. Do not send it — show me the draft for approval.`,
        },
      ],
    });
    if (res?.isError) {
      showBanner('Host declined the draft reply message.', true);
    } else {
      showToast('Draft reply requested in chat');
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    showBanner(`Could not request draft: ${msg}`, true);
  }
}

async function handleExportTodos(): Promise<void> {
  if (!model.connected || !model.canCallServerTools) {
    showBanner('Host tool bridge unavailable — cannot export TODOS.md.', true);
    return;
  }

  btnExportTodos.disabled = true;
  const orig = btnExportTodos.textContent;
  btnExportTodos.textContent = 'Exporting…';

  try {
    const res = await app.callServerTool({
      name: 'inbox_zero_export_todos',
      arguments: {},
    });
    if (res.isError) {
      throw new Error(extractTextFromToolResult(res) || 'Export failed');
    }
    const sc = (res.structuredContent || {}) as { todosPath?: string; reportPath?: string };
    const summaryText = sc.todosPath
      ? `Exported ${sc.todosPath}${sc.reportPath ? ` + ${sc.reportPath}` : ''}`
      : extractTextFromToolResult(res) || 'Exported TODOS.md';
    showToast('Exported TODOS.md ✓');
    showBanner(summaryText, false);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    showBanner(`Export failed: ${msg}`, true);
  } finally {
    btnExportTodos.disabled = false;
    btnExportTodos.textContent = orig || 'Export TODOS.md';
  }
}

function applyHostContext(ctx: Record<string, unknown> | undefined): void {
  if (!ctx) return;
  if (ctx.theme === 'light' || ctx.theme === 'dark') {
    applyDocumentTheme(ctx.theme);
  }
  const styles = ctx.styles as { variables?: Record<string, string | undefined> } | undefined;
  if (styles?.variables) {
    applyHostStyleVariables(styles.variables);
  }
}

// Event Listeners
document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const tab = btn.dataset.tab as TabId | undefined;
    if (tab) setActiveTab(tab, true);
  });
});

btnRefresh.addEventListener('click', () => {
  void fetchLiveState(false);
});

btnBannerClose.addEventListener('click', () => {
  hideBanner();
});

elSetupForm.addEventListener('submit', (e) => {
  void handleSaveAndScan(e);
});

elSetupForm.addEventListener('change', () => {
  scheduleEagerProfileSave();
});

elInputEmail.addEventListener('blur', () => {
  scheduleEagerProfileSave();
});

elInputVips.addEventListener('blur', () => {
  scheduleEagerProfileSave();
});

btnExportTodos.addEventListener('click', () => {
  void handleExportTodos();
});

// Register MCP App handlers BEFORE connect() so no initial notification is missed.
app.ontoolinput = (params) => {
  const args = params?.arguments as Record<string, unknown> | undefined;
  if (args && (args.tab === 'setup' || args.tab === 'unsubscribes' || args.tab === 'todos')) {
    setActiveTab(args.tab, false);
  }
};

app.ontoolresult = (result) => {
  mergePayload(result?.structuredContent as Record<string, unknown> | undefined);
};

app.onhostcontextchanged = (ctx) => {
  applyHostContext(ctx as Record<string, unknown> | undefined);
};

async function init(): Promise<void> {
  hydrateSetupForm();
  setActiveTab(model.activeTab, false);
  renderAll();

  try {
    await app.connect();
    model.connected = true;
    applyHostContext(app.getHostContext() as Record<string, unknown> | undefined);

    const caps = app.getHostCapabilities();
    model.canOpenLinks = Boolean(caps?.openLinks);
    model.canSendMessage = Boolean(caps?.message);
    model.canCallServerTools = Boolean(caps?.serverTools ?? true);

    await fetchLiveState(true);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn('[neon-inbox-zero] Host bridge unavailable:', msg);
    renderAll();
  }
}

void init();
