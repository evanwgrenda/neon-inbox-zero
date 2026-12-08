import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

type TabId = 'setup' | 'groups' | 'unsubscribes' | 'todos';
type ScanScope = 'inbox' | 'unread' | 'promotions' | 'all';
type BatchMode = 'wave_500' | 'all';
type GroupByMode = 'category' | 'volume' | 'unsub_method' | 'confidence';
type MinMessagesFilter = 1 | 5 | 20;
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
  mailtoUrl?: string | null;
  url?: string;
  gmailUrl?: string;
  method?: string;
  failureReason?: string;
  reason?: string;
  status?: UnsubStatus;
  sampleSubject?: string;
}

interface AutoUnsubscribeItem {
  id: string;
  sender?: string;
  domain?: string;
  messageCount?: number;
  unsubscribeUrl?: string;
  mailtoUrl?: string | null;
  gmailUrl?: string | null;
  sampleSubject?: string;
}

interface EmailGroupSender {
  id?: string;
  sender?: string;
  senderEmail?: string;
  domain?: string;
  messageCount?: number;
  volumeTier?: 'top_20plus' | 'medium_5_to_19' | 'low_1_to_4';
  category?: string;
  unsubscribeMethod?: string;
  unsubscribeUrl?: string | null;
  mailtoUrl?: string | null;
  gmailSearchUrl?: string | null;
  latestThreadUrl?: string | null;
  sampleSubject?: string;
  latestDate?: string | null;
  decisionConfidence?: number | null;
  decisionSource?: 'gemini-decision-1' | 'deterministic' | string;
  sampleMessageIds?: string[];
}

interface EmailGroup {
  id: string;
  label: string;
  category?: string;
  messageCount: number;
  senderCount: number;
  gmailSearchUrl?: string | null;
  senders?: EmailGroupSender[];
}

interface ScanProgress {
  status?: 'idle' | 'scanning' | 'paused_rate_limit' | 'complete';
  scope?: ScanScope;
  batchMode?: BatchMode;
  scannedMessages?: number;
  totalInboxMessages?: number;
  oldestDate?: string | null;
  updatedAt?: string | null;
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
  autoUnsubscribeQueue?: AutoUnsubscribeItem[];
  manualUnsubscribeQueue?: ManualUnsubscribeItem[];
  todos?: TodoItem[];
  emailGroups?: EmailGroup[];
  scanProgress?: ScanProgress | null;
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
  groupsFilter: string;
  groupBy: GroupByMode;
  minMessages: MinMessagesFilter;
  scanScope: ScanScope;
  batchMode: BatchMode;
  selectedAutoIds: Set<string>;
  autoSelectionInitialized: boolean;
  runningAutoUnsub: boolean;
  selectedGroupSenderIds: Set<string>;
  senderBySelectionId: Map<string, EmailGroupSender>;
  visibleGroupSenders: EmailGroupSender[];
  openGroupIds: Set<string>;
  groupsOpenInitialized: boolean;
  expandedGroupSenders: Set<string>;
  bulkActionRunning: boolean;
  queryGroupsSupported: boolean;
  queriedGroupsCache: { key: string; groups: EmailGroup[] } | null;
  querySeq: number;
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
    autoUnsubscribeQueue: [],
    manualUnsubscribeQueue: [],
    todos: [],
    emailGroups: [],
    scanProgress: null,
    archiveManifest: [],
    stats: {},
    lastSyncedAt: null,
  },
  groupsFilter: '',
  groupBy: 'category',
  minMessages: 1,
  scanScope: 'inbox',
  batchMode: 'all',
  selectedAutoIds: new Set<string>(),
  autoSelectionInitialized: false,
  runningAutoUnsub: false,
  selectedGroupSenderIds: new Set<string>(),
  senderBySelectionId: new Map<string, EmailGroupSender>(),
  visibleGroupSenders: [],
  openGroupIds: new Set<string>(),
  groupsOpenInitialized: false,
  expandedGroupSenders: new Set<string>(),
  bulkActionRunning: false,
  queryGroupsSupported: true,
  queriedGroupsCache: null,
  querySeq: 0,
  openedIds: new Set<string>(),
  busyActionIds: new Set<string>(),
  savingProfile: false,
};

// DOM References
const elStatusPill = document.getElementById('status-pill') as HTMLElement;
const btnScanAll = document.getElementById('btn-scan-all') as HTMLButtonElement;
const btnRefresh = document.getElementById('btn-refresh') as HTMLButtonElement;
const elSetupCheck = document.getElementById('setup-check') as HTMLElement;
const elGroupsCount = document.getElementById('groups-count') as HTMLElement;
const elUnsubCount = document.getElementById('unsub-count') as HTMLElement;
const elTodoCount = document.getElementById('todo-count') as HTMLElement;

const elScanProgressLabel = document.getElementById('scan-progress-label') as HTMLElement;
const elScanProgressBar = document.getElementById('scan-progressbar') as HTMLElement;
const elScanProgressFill = document.getElementById('scan-progress-fill') as HTMLElement;
const btnScanAllPanel = document.getElementById('btn-scan-all-panel') as HTMLButtonElement;
const btnPauseScan = document.getElementById('btn-pause-scan') as HTMLButtonElement;
const elGroupsFilter = document.getElementById('groups-filter') as HTMLInputElement;
const elGroupsList = document.getElementById('groups-list') as HTMLElement;
const elGroupsEmpty = document.getElementById('groups-empty') as HTMLElement;

const elKpiScannedVal = document.getElementById('kpi-scanned-val') as HTMLElement;
const elKpiSendersVal = document.getElementById('kpi-senders-val') as HTMLElement;
const elKpiOneClickVal = document.getElementById('kpi-oneclick-val') as HTMLElement;
const elKpiManualVal = document.getElementById('kpi-manual-val') as HTMLElement;
const elKpiTodosVal = document.getElementById('kpi-todos-val') as HTMLElement;

const btnSelectSales = document.getElementById('btn-select-sales') as HTMLButtonElement;
const btnSelect5Plus = document.getElementById('btn-select-5plus') as HTMLButtonElement;
const btnSelectClear = document.getElementById('btn-select-clear') as HTMLButtonElement;

const elBulkDecisionBar = document.getElementById('bulk-decision-bar') as HTMLElement;
const elBulkSummary = document.getElementById('bulk-selection-summary') as HTMLElement;
const btnBulkUnsubscribe = document.getElementById('btn-bulk-unsubscribe') as HTMLButtonElement;
const btnBulkArchive = document.getElementById('btn-bulk-archive') as HTMLButtonElement;
const btnBulkWhitelist = document.getElementById('btn-bulk-whitelist') as HTMLButtonElement;
const btnBulkTodo = document.getElementById('btn-bulk-todo') as HTMLButtonElement;

const elAutoUnsubDeck = document.getElementById('auto-unsub-deck') as HTMLElement;
const elAutoDeckCount = document.getElementById('auto-deck-count') as HTMLElement;
const btnAutoSelectAll = document.getElementById('btn-auto-select-all') as HTMLButtonElement;
const btnAutoSelectNone = document.getElementById('btn-auto-select-none') as HTMLButtonElement;
const btnRunAutoUnsub = document.getElementById('btn-run-auto-unsub') as HTMLButtonElement;
const elAutoUnsubList = document.getElementById('auto-unsub-list') as HTMLElement;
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
  if (
    payload.tab === 'setup' ||
    payload.tab === 'groups' ||
    payload.tab === 'unsubscribes' ||
    payload.tab === 'todos'
  ) {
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
    Array.isArray(stateSource.autoUnsubscribeQueue) ||
    Array.isArray(stateSource.todos) ||
    Array.isArray(stateSource.emailGroups) ||
    Array.isArray(stateSource.autoUnsubscribed) ||
    typeof stateSource.lastSyncedAt === 'string' ||
    (stateSource.stats && typeof stateSource.stats === 'object');

  if (hasStateArrays) {
    out.state = {
      autoUnsubscribed: Array.isArray(stateSource.autoUnsubscribed) ? stateSource.autoUnsubscribed : [],
      autoUnsubscribeQueue: Array.isArray(stateSource.autoUnsubscribeQueue)
        ? (stateSource.autoUnsubscribeQueue as AutoUnsubscribeItem[])
        : [],
      manualUnsubscribeQueue: Array.isArray(stateSource.manualUnsubscribeQueue)
        ? (stateSource.manualUnsubscribeQueue as ManualUnsubscribeItem[])
        : [],
      todos: Array.isArray(stateSource.todos) ? (stateSource.todos as TodoItem[]) : [],
      emailGroups: Array.isArray(stateSource.emailGroups) ? (stateSource.emailGroups as EmailGroup[]) : [],
      scanProgress:
        stateSource.scanProgress && typeof stateSource.scanProgress === 'object'
          ? (stateSource.scanProgress as ScanProgress)
          : null,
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
    model.queriedGroupsCache = null;
    rebuildSenderIndex();
    const autoQueue = getAutoUnsubscribeQueue();
    if (!model.autoSelectionInitialized && autoQueue.length > 0) {
      model.selectedAutoIds = new Set(autoQueue.map((item) => item.id));
      model.autoSelectionInitialized = true;
    } else {
      const validIds = new Set(autoQueue.map((item) => item.id));
      for (const id of Array.from(model.selectedAutoIds)) {
        if (!validIds.has(id)) model.selectedAutoIds.delete(id);
      }
    }
    if (parsed.state.scanProgress?.scope) {
      model.scanScope = parsed.state.scanProgress.scope;
    }
    if (parsed.state.scanProgress?.batchMode) {
      model.batchMode = parsed.state.scanProgress.batchMode;
    }
  }
  syncLivePolling();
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
  if (getEmailGroups().length > 0) {
    setActiveTab('groups', false);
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

  const tabs: TabId[] = ['setup', 'groups', 'unsubscribes', 'todos'];
  for (const id of tabs) {
    const btn = document.getElementById(`tab-${id}`) as HTMLButtonElement | null;
    const panel = document.getElementById(`panel-${id}`) as HTMLElement | null;
    const selected = id === tab;
    if (btn) btn.setAttribute('aria-selected', selected ? 'true' : 'false');
    if (panel) panel.hidden = !selected;
  }
}

function getEmailGroups(): EmailGroup[] {
  return Array.isArray(model.state.emailGroups) ? model.state.emailGroups : [];
}

function getAutoUnsubscribeQueue(): AutoUnsubscribeItem[] {
  return Array.isArray(model.state.autoUnsubscribeQueue) ? model.state.autoUnsubscribeQueue : [];
}

let livePollTimer: number | null = null;
function syncLivePolling(): void {
  const status = model.state.scanProgress?.status;
  const shouldPoll = status === 'scanning' || status === 'paused_rate_limit';
  if (shouldPoll && livePollTimer === null) {
    livePollTimer = window.setInterval(() => {
      void fetchLiveState(true);
    }, 2800);
  } else if (!shouldPoll && livePollTimer !== null) {
    window.clearInterval(livePollTimer);
    livePollTimer = null;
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

  const groups = getEmailGroups();
  elGroupsCount.textContent = String(groups.length);

  const pendingCount = getPendingUnsubscribes().length + getAutoUnsubscribeQueue().length;
  elUnsubCount.textContent = String(pendingCount);
  elUnsubCount.classList.toggle('amber', pendingCount > 0);

  const openTodoCount = getOpenTodosCount();
  elTodoCount.textContent = String(openTodoCount);

  const prog = model.state.scanProgress;
  const scanned = Number(prog?.scannedMessages ?? model.state.stats?.scannedCount ?? 0);
  const totalInbox = Number(prog?.totalInboxMessages ?? 0);
  if (totalInbox > 0 && scanned < totalInbox) {
    btnScanAll.textContent = 'Scan More';
    btnScanAll.title = `Continue scanning (${scanned.toLocaleString()} of ${totalInbox.toLocaleString()} scanned)`;
  } else {
    btnScanAll.textContent = 'Scan All';
    btnScanAll.title = 'Scan and group all emails in Gmail';
  }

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

function renderAutoUnsubDeck(): void {
  const queue = getAutoUnsubscribeQueue();
  if (queue.length === 0) {
    elAutoUnsubDeck.hidden = true;
    return;
  }

  elAutoUnsubDeck.hidden = false;
  const selectedCount = queue.filter((item) => model.selectedAutoIds.has(item.id)).length;
  const totalMsgs = queue.reduce((acc, item) => acc + (item.messageCount || 1), 0);
  elAutoDeckCount.textContent = `${queue.length} senders · ${totalMsgs} msgs`;

  btnRunAutoUnsub.disabled = model.runningAutoUnsub || selectedCount === 0 || !model.connected;
  btnRunAutoUnsub.textContent = model.runningAutoUnsub
    ? `Unsubscribing ${selectedCount}…`
    : `Unsubscribe Selected (${selectedCount})`;

  elAutoUnsubList.innerHTML = '';
  for (const item of queue.slice(0, 80)) {
    const row = document.createElement('label');
    row.className = 'auto-check-row';

    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = model.selectedAutoIds.has(item.id);
    box.disabled = model.runningAutoUnsub;
    box.addEventListener('change', () => {
      if (box.checked) model.selectedAutoIds.add(item.id);
      else model.selectedAutoIds.delete(item.id);
      renderAutoUnsubDeck();
    });

    const info = document.createElement('div');
    info.className = 'auto-check-info';
    const nameEl = document.createElement('span');
    nameEl.className = 'auto-check-name';
    nameEl.textContent = item.sender || item.domain || item.id;
    const subEl = document.createElement('span');
    subEl.className = 'auto-check-sub';
    subEl.textContent = `${item.domain || ''}${item.sampleSubject ? ` · ${item.sampleSubject}` : ''}`;
    info.appendChild(nameEl);
    info.appendChild(subEl);

    const right = document.createElement('div');
    right.className = 'auto-check-right';
    const cnt = document.createElement('span');
    cnt.className = 'count-pill';
    cnt.textContent = `${item.messageCount || 1}×`;
    right.appendChild(cnt);

    const gmailUrl = getSafeWebUrl(item.gmailUrl);
    if (gmailUrl) {
      const btnG = document.createElement('button');
      btnG.type = 'button';
      btnG.className = 'btn-action btn-tiny';
      btnG.textContent = 'Gmail ↗';
      btnG.disabled = !model.canOpenLinks;
      btnG.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        void handleOpenGmailThread(gmailUrl);
      });
      right.appendChild(btnG);
    }

    row.appendChild(box);
    row.appendChild(info);
    row.appendChild(right);
    elAutoUnsubList.appendChild(row);
  }
  if (queue.length > 80) {
    const more = document.createElement('div');
    more.className = 'progress-sub';
    more.textContent = `Showing top 80 of ${queue.length} senders (all ${selectedCount} selected will run).`;
    elAutoUnsubList.appendChild(more);
  }
}

function renderManualUnsubscribes(): void {
  renderAutoUnsubDeck();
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

  // Primary fastest-model AGY action: let AGY unsubscribe automatically
  if (model.canSendMessage && (safeUrl || safeMailto || item.domain)) {
    const btnAgy = document.createElement('button');
    btnAgy.type = 'button';
    btnAgy.className = 'btn-action open-link';
    btnAgy.textContent = 'AGY Unsub ⚡';
    btnAgy.disabled = busy;
    btnAgy.title = 'Have AGY unsubscribe for you using the fastest model possible';
    btnAgy.addEventListener('click', () => {
      void handleAgyUnsubscribeItem(item, safeUrl, safeMailto);
    });
    actions.appendChild(btnAgy);
  }

  const btnOpen = document.createElement('button');
  btnOpen.type = 'button';
  btnOpen.className = 'btn-action';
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

  // Multi-tool fallback: Mailto unsubscribe (zero web/WAF blocking!)
  const safeMailto = sanitizeSafeUrl(item.mailtoUrl);
  if (safeMailto && safeMailto.startsWith('mailto:') && model.canSendMessage) {
    const btnMailto = document.createElement('button');
    btnMailto.type = 'button';
    btnMailto.className = 'btn-action';
    btnMailto.textContent = 'Mailto Unsub';
    btnMailto.disabled = busy;
    btnMailto.title = 'Unsubscribe via RFC 2369 mailto: using Gmail (avoids blocked web pages)';
    btnMailto.addEventListener('click', () => {
      void handleMailtoUnsubscribe(item, safeMailto);
    });
    actions.appendChild(btnMailto);
  }

  // Multi-tool fallback: Live Chrome Assist (for standard confirmation forms; hands off cleanly on CAPTCHAs)
  if (safeUrl && safeUrl.startsWith('http') && model.canSendMessage) {
    const btnChrome = document.createElement('button');
    btnChrome.type = 'button';
    btnChrome.className = 'btn-action';
    btnChrome.textContent = 'Chrome Assist';
    btnChrome.disabled = busy;
    btnChrome.title = 'Open in live Chrome via antigravity-chrome to click standard unsubscribe confirmation (hands off if CAPTCHA appears)';
    btnChrome.addEventListener('click', () => {
      void handleChromeAssistUnsub(item, safeUrl);
    });
    actions.appendChild(btnChrome);
  }

  const senderGmailUrl =
    getSafeWebUrl(item.gmailUrl) ||
    (item.domain
      ? `https://mail.google.com/mail/u/0/#search/${encodeURIComponent(`in:inbox from:@${item.domain}`)}`
      : null);
  if (senderGmailUrl) {
    const btnGmail = document.createElement('button');
    btnGmail.type = 'button';
    btnGmail.className = 'btn-action';
    btnGmail.textContent = 'Gmail ↗';
    btnGmail.disabled = busy || !model.canOpenLinks;
    btnGmail.title = 'Open emails from this sender in Gmail';
    btnGmail.addEventListener('click', () => {
      void handleOpenGmailThread(senderGmailUrl);
    });
    actions.appendChild(btnGmail);
  }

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

  const synthesizedThreadUrl = todo.threadId
    ? `https://mail.google.com/mail/u/0/#inbox/${encodeURIComponent(todo.threadId)}`
    : null;
  const threadWebUrl = getSafeWebUrl(todo.threadUrl ?? todo.gmailUrl ?? todo.url ?? synthesizedThreadUrl);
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

function getSenderSelectionId(s: EmailGroupSender): string {
  return (s.id || s.senderEmail || s.domain || s.sender || '').trim();
}

function rebuildSenderIndex(): void {
  const nextMap = new Map<string, EmailGroupSender>();
  for (const grp of getEmailGroups()) {
    const grpCat = grp.category || grp.id;
    for (const s of grp.senders ?? []) {
      const sid = getSenderSelectionId(s);
      if (!sid) continue;
      if (!nextMap.has(sid)) {
        nextMap.set(sid, s.category ? s : { ...s, category: grpCat });
      }
    }
  }
  model.senderBySelectionId = nextMap;
  for (const sid of Array.from(model.selectedGroupSenderIds)) {
    if (!nextMap.has(sid)) {
      model.selectedGroupSenderIds.delete(sid);
    }
  }
}

function getQueryCacheKey(): string {
  return `${model.groupBy}|${model.minMessages}|${model.groupsFilter.trim().toLowerCase()}`;
}

function groupSendersLocally(
  rawGroups: EmailGroup[],
  mode: GroupByMode,
  minMessages: MinMessagesFilter,
  query: string
): EmailGroup[] {
  const q = query.trim().toLowerCase();
  const matchesFilter = (s: EmailGroupSender, groupLabel = ''): boolean => {
    if ((s.messageCount || 1) < minMessages) return false;
    if (!q) return true;
    const hay = `${s.sender || ''} ${s.senderEmail || ''} ${s.domain || ''} ${s.sampleSubject || ''} ${groupLabel}`.toLowerCase();
    return hay.includes(q);
  };

  if (mode === 'category') {
    const out: EmailGroup[] = [];
    for (const grp of rawGroups) {
      const grpCat = grp.category || grp.id;
      const allSenders = Array.isArray(grp.senders) ? grp.senders : [];
      const filtered = allSenders
        .map((s) => (s.category ? s : { ...s, category: grpCat }))
        .filter((s) => matchesFilter(s, grp.label || grp.id));
      if ((q || minMessages > 1) && filtered.length === 0) continue;
      const msgCount = q || minMessages > 1
        ? filtered.reduce((acc, s) => acc + (s.messageCount || 1), 0)
        : grp.messageCount;
      const sndCount = q || minMessages > 1 ? filtered.length : grp.senderCount;
      out.push({
        ...grp,
        messageCount: msgCount,
        senderCount: sndCount,
        senders: filtered,
      });
    }
    return out;
  }

  // Deduplicate senders across groups before re-bucketing by volume / unsub_method / confidence
  const uniqueSenders: EmailGroupSender[] = [];
  const seen = new Set<string>();
  for (const grp of rawGroups) {
    const grpCat = grp.category || grp.id;
    for (const s of grp.senders ?? []) {
      const sid = getSenderSelectionId(s);
      if (!sid || seen.has(sid)) continue;
      seen.add(sid);
      const normalized = s.category ? s : { ...s, category: grpCat };
      if (matchesFilter(normalized, grp.label || grp.id)) {
        uniqueSenders.push(normalized);
      }
    }
  }

  type BucketSpec = { id: string; label: string; category: string; gmailSearchUrl?: string | null };
  const specsByMode: Record<Exclude<GroupByMode, 'category'>, BucketSpec[]> = {
    volume: [
      { id: 'volume_20plus', label: 'Top Offenders (20+ msgs)', category: 'volume_20plus' },
      { id: 'volume_5_to_19', label: 'High Volume (5–19 msgs)', category: 'volume_5_to_19' },
      { id: 'volume_1_to_4', label: 'Low Volume (1–4 msgs)', category: 'volume_1_to_4' },
    ],
    unsub_method: [
      { id: 'rfc8058', label: 'One-Click Auto-Unsub (RFC 8058)', category: 'rfc8058' },
      { id: 'manual', label: 'Manual Click / Mailto Needed', category: 'manual' },
      { id: 'protected', label: 'Protected / Keep', category: 'protected' },
      { id: 'none', label: 'No Unsub Header', category: 'none' },
    ],
    confidence: [
      { id: 'high_confidence', label: 'High Confidence (>=85%)', category: 'high_confidence' },
      { id: 'low_confidence', label: 'Needs Review (<85%)', category: 'low_confidence' },
      { id: 'deterministic', label: 'Deterministic Rules', category: 'deterministic' },
    ],
  };

  const buckets = new Map<string, { spec: BucketSpec; senders: EmailGroupSender[]; messageCount: number }>();
  for (const spec of specsByMode[mode]) {
    buckets.set(spec.id, { spec, senders: [], messageCount: 0 });
  }

  for (const s of uniqueSenders) {
    const count = s.messageCount || 1;
    let bucketId: string;
    if (mode === 'volume') {
      bucketId = count >= 20 ? 'volume_20plus' : count >= 5 ? 'volume_5_to_19' : 'volume_1_to_4';
    } else if (mode === 'unsub_method') {
      if (s.unsubscribeMethod === 'rfc8058') bucketId = 'rfc8058';
      else if (s.unsubscribeMethod === 'protected_keep' || s.unsubscribeMethod === 'vip_protected') bucketId = 'protected';
      else if (
        s.unsubscribeMethod === 'web_form' ||
        s.unsubscribeMethod === 'mailto' ||
        Boolean(s.unsubscribeUrl || s.mailtoUrl)
      ) {
        bucketId = 'manual';
      } else {
        bucketId = 'none';
      }
    } else {
      if (s.decisionSource === 'gemini-decision-1') {
        bucketId = typeof s.decisionConfidence === 'number' && s.decisionConfidence >= 0.85
          ? 'high_confidence'
          : 'low_confidence';
      } else {
        bucketId = 'deterministic';
      }
    }
    const target = buckets.get(bucketId)!;
    target.senders.push(s);
    target.messageCount += count;
  }

  const out: EmailGroup[] = [];
  for (const entry of buckets.values()) {
    if (entry.senders.length === 0) continue;
    entry.senders.sort((a, b) => (b.messageCount || 1) - (a.messageCount || 1));
    out.push({
      id: entry.spec.id,
      label: entry.spec.label,
      category: entry.spec.category,
      messageCount: entry.messageCount,
      senderCount: entry.senders.length,
      gmailSearchUrl: entry.spec.gmailSearchUrl ?? null,
      senders: entry.senders,
    });
  }
  return out;
}

function renderGroupsKpis(rawGroups: EmailGroup[], scanned: number, totalInbox: number): void {
  elKpiScannedVal.textContent =
    totalInbox > 0 ? `${scanned.toLocaleString()} / ${totalInbox.toLocaleString()}` : scanned.toLocaleString();

  const seenSenders = new Set<string>();
  let rfc8058Count = 0;
  let manualCount = 0;
  let fallbackSenderSum = 0;

  for (const grp of rawGroups) {
    const senders = grp.senders ?? [];
    fallbackSenderSum += Math.max(grp.senderCount || 0, senders.length);
    for (const s of senders) {
      const sid = getSenderSelectionId(s);
      if (!sid || seenSenders.has(sid)) continue;
      seenSenders.add(sid);
      if (s.unsubscribeMethod === 'rfc8058') {
        rfc8058Count += 1;
      } else if (
        s.unsubscribeMethod === 'web_form' ||
        s.unsubscribeMethod === 'mailto' ||
        ((s.unsubscribeUrl || s.mailtoUrl) &&
          s.unsubscribeMethod !== 'protected_keep' &&
          s.unsubscribeMethod !== 'vip_protected')
      ) {
        manualCount += 1;
      }
    }
  }

  const uniqueSendersTotal = seenSenders.size > 0 ? Math.max(seenSenders.size, fallbackSenderSum) : 0;
  const autoReady = getAutoUnsubscribeQueue().length || rfc8058Count;
  const manualNeeded = getPendingUnsubscribes().length || manualCount;
  const openTodos = getOpenTodosCount();

  elKpiSendersVal.textContent = uniqueSendersTotal.toLocaleString();
  elKpiOneClickVal.textContent = autoReady.toLocaleString();
  elKpiManualVal.textContent = manualNeeded.toLocaleString();
  elKpiTodosVal.textContent = openTodos.toLocaleString();
}

function renderBulkBar(): void {
  const selectedSenders: EmailGroupSender[] = [];
  for (const sid of model.selectedGroupSenderIds) {
    const sender = model.senderBySelectionId.get(sid);
    if (sender) selectedSenders.push(sender);
  }

  const count = selectedSenders.length;
  if (count === 0) {
    elBulkDecisionBar.hidden = true;
    return;
  }

  const totalEmails = selectedSenders.reduce((sum, s) => sum + (s.messageCount || 1), 0);
  elBulkDecisionBar.hidden = false;
  elBulkSummary.textContent = `Selected: ${count} sender${count === 1 ? '' : 's'} · ${totalEmails.toLocaleString()} email${totalEmails === 1 ? '' : 's'}`;
  btnBulkUnsubscribe.textContent = model.bulkActionRunning
    ? `Unsubscribing (${count})…`
    : `Unsubscribe Selected (${count})`;
  btnBulkArchive.textContent = `Archive All (${totalEmails.toLocaleString()})`;

  btnBulkUnsubscribe.disabled = model.bulkActionRunning || !model.connected || !model.canCallServerTools;
  btnBulkArchive.disabled = model.bulkActionRunning || !model.canSendMessage;
  btnBulkWhitelist.disabled = model.bulkActionRunning || !model.connected || !model.canCallServerTools;
  btnBulkTodo.disabled = model.bulkActionRunning || !model.connected || !model.canCallServerTools;
}

function renderGroups(): void {
  const rawGroups = getEmailGroups();
  if (model.senderBySelectionId.size === 0 && rawGroups.length > 0) {
    rebuildSenderIndex();
  }

  const prog = model.state.scanProgress;
  const scanned = Number(prog?.scannedMessages ?? model.state.stats?.scannedCount ?? 0);
  const totalInbox = Number(prog?.totalInboxMessages ?? 0);
  const pct = totalInbox > 0 ? Math.min(100, Math.round((scanned / totalInbox) * 100)) : scanned > 0 ? 100 : 0;

  renderGroupsKpis(rawGroups, scanned, totalInbox);

  const isRunning = prog?.status === 'scanning' || prog?.status === 'paused_rate_limit';
  btnPauseScan.hidden = !isRunning;

  document.querySelectorAll<HTMLButtonElement>('[data-scope]').forEach((b) => {
    b.classList.toggle('is-active', b.dataset.scope === model.scanScope);
  });
  document.querySelectorAll<HTMLButtonElement>('[data-batch]').forEach((b) => {
    b.classList.toggle('is-active', b.dataset.batch === model.batchMode);
  });
  document.querySelectorAll<HTMLButtonElement>('[data-groupby]').forEach((b) => {
    b.classList.toggle('is-active', b.dataset.groupby === model.groupBy);
  });
  document.querySelectorAll<HTMLButtonElement>('[data-minmsgs]').forEach((b) => {
    b.classList.toggle('is-active', Number(b.dataset.minmsgs) === model.minMessages);
  });

  if (totalInbox > 0) {
    const statusSuffix =
      prog?.status === 'complete'
        ? ' · Complete'
        : prog?.status === 'paused_rate_limit'
          ? ' · Quota cooldown…'
          : prog?.status === 'scanning'
            ? ' · Scanning live…'
            : '';
    elScanProgressLabel.textContent = `${scanned.toLocaleString()} of ${totalInbox.toLocaleString()} (${pct}%)${statusSuffix}`;
    btnScanAllPanel.textContent = isRunning
      ? 'Scanning in Progress…'
      : scanned < totalInbox
        ? model.batchMode === 'wave_500'
          ? `Scan Next +500 (${scanned.toLocaleString()} / ${totalInbox.toLocaleString()})`
          : `Scan All Remaining (${(totalInbox - scanned).toLocaleString()} left)`
        : 'Rescan All Inbox Emails';
    btnScanAllPanel.disabled = isRunning;
  } else {
    elScanProgressLabel.textContent =
      scanned > 0 ? `${scanned.toLocaleString()} emails scanned` : 'Not scanned yet';
    btnScanAllPanel.textContent = model.batchMode === 'wave_500' ? 'Scan First +500 Emails' : 'Scan All Inbox Emails';
    btnScanAllPanel.disabled = isRunning;
  }
  elScanProgressBar.setAttribute('aria-valuenow', String(pct));
  elScanProgressFill.style.width = `${pct}%`;

  const query = model.groupsFilter.trim().toLowerCase();
  elGroupsList.innerHTML = '';
  model.visibleGroupSenders = [];

  if (rawGroups.length === 0) {
    elGroupsEmpty.hidden = false;
    renderBulkBar();
    return;
  }

  const cacheKey = getQueryCacheKey();
  const displayGroups =
    model.queriedGroupsCache && model.queriedGroupsCache.key === cacheKey
      ? model.queriedGroupsCache.groups
      : groupSendersLocally(rawGroups, model.groupBy, model.minMessages, query);

  if (!model.groupsOpenInitialized && displayGroups.length > 0) {
    for (let i = 0; i < Math.min(2, displayGroups.length); i += 1) {
      model.openGroupIds.add(displayGroups[i].id);
    }
    model.groupsOpenInitialized = true;
  }

  let renderedGroups = 0;
  for (let gi = 0; gi < displayGroups.length; gi += 1) {
    const grp = displayGroups[gi];
    const grpCat = grp.category || grp.id;
    const filteredSenders = (Array.isArray(grp.senders) ? grp.senders : []).map((s) =>
      s.category ? s : { ...s, category: grpCat }
    );

    for (const s of filteredSenders) {
      const sid = getSenderSelectionId(s);
      if (sid && !model.senderBySelectionId.has(sid)) {
        model.senderBySelectionId.set(sid, s);
      }
      model.visibleGroupSenders.push(s);
    }

    renderedGroups += 1;

    const details = document.createElement('details');
    details.className = 'group-card';
    const isExpanded =
      Boolean(query) ||
      model.groupBy !== 'category' ||
      model.openGroupIds.has(grp.id);
    if (isExpanded) details.open = true;
    details.addEventListener('toggle', () => {
      if (details.open) model.openGroupIds.add(grp.id);
      else model.openGroupIds.delete(grp.id);
    });

    const summary = document.createElement('summary');
    summary.className = 'group-summary';

    const visibleIds = filteredSenders.map((s) => getSenderSelectionId(s)).filter(Boolean);
    const selectedInGroup = visibleIds.filter((id) => model.selectedGroupSenderIds.has(id)).length;

    const grpCheckbox = document.createElement('input');
    grpCheckbox.type = 'checkbox';
    grpCheckbox.className = 'group-select-checkbox';
    grpCheckbox.setAttribute('aria-label', `Select all senders in ${grp.label || grp.id}`);
    grpCheckbox.checked = visibleIds.length > 0 && selectedInGroup === visibleIds.length;
    grpCheckbox.indeterminate = selectedInGroup > 0 && selectedInGroup < visibleIds.length;
    grpCheckbox.disabled = visibleIds.length === 0;
    grpCheckbox.addEventListener('click', (e) => {
      e.stopPropagation();
    });
    grpCheckbox.addEventListener('change', () => {
      if (grpCheckbox.checked) {
        for (const id of visibleIds) model.selectedGroupSenderIds.add(id);
      } else {
        for (const id of visibleIds) model.selectedGroupSenderIds.delete(id);
      }
      renderGroups();
    });

    const left = document.createElement('div');
    left.className = 'group-summary-left';
    const titleSpan = document.createElement('span');
    titleSpan.className = 'group-title';
    titleSpan.textContent = grp.label || grp.id;
    const metaSpan = document.createElement('span');
    metaSpan.className = 'group-meta';
    metaSpan.textContent = `${grp.messageCount.toLocaleString()} msg${grp.messageCount === 1 ? '' : 's'} · ${grp.senderCount} sender${grp.senderCount === 1 ? '' : 's'}`;
    left.appendChild(titleSpan);
    left.appendChild(metaSpan);

    const right = document.createElement('div');
    right.className = 'group-summary-right';
    if (model.canSendMessage && grp.id !== 'actionable_todo' && grp.id !== 'receipts_finance' && grp.id !== 'security_accounts' && model.groupBy === 'category') {
      const btnArchiveGrp = document.createElement('button');
      btnArchiveGrp.type = 'button';
      btnArchiveGrp.className = 'btn-action btn-tiny';
      btnArchiveGrp.textContent = `Archive (${grp.messageCount})`;
      btnArchiveGrp.title = `Reversibly archive all ${grp.messageCount} emails in ${grp.label}`;
      btnArchiveGrp.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        void handleArchiveGroup(grp);
      });
      right.appendChild(btnArchiveGrp);
    }
    const grpGmailUrl = getSafeWebUrl(grp.gmailSearchUrl);
    if (grpGmailUrl) {
      const btnGrpGmail = document.createElement('button');
      btnGrpGmail.type = 'button';
      btnGrpGmail.className = 'btn-action open-link btn-tiny';
      btnGrpGmail.textContent = 'Gmail ↗';
      btnGrpGmail.disabled = !model.canOpenLinks;
      btnGrpGmail.title = `Open ${grp.label} in Gmail`;
      btnGrpGmail.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        void handleOpenGmailThread(grpGmailUrl);
      });
      right.appendChild(btnGrpGmail);
    }

    summary.appendChild(grpCheckbox);
    summary.appendChild(left);
    summary.appendChild(right);
    details.appendChild(summary);

    const listEl = document.createElement('div');
    listEl.className = 'group-sender-list';

    const showAllSenders = model.expandedGroupSenders.has(grp.id);
    const renderLimit = showAllSenders ? filteredSenders.length : 80;

    for (const s of filteredSenders.slice(0, renderLimit)) {
      const sid = getSenderSelectionId(s);
      const isSelected = Boolean(sid) && model.selectedGroupSenderIds.has(sid);

      const row = document.createElement('div');
      row.className = `sender-row${isSelected ? ' is-selected' : ''}`;

      const top = document.createElement('div');
      top.className = 'sender-row-top';

      const senderCheck = document.createElement('input');
      senderCheck.type = 'checkbox';
      senderCheck.className = 'sender-select-checkbox';
      senderCheck.checked = isSelected;
      senderCheck.disabled = !sid;
      senderCheck.setAttribute('aria-label', `Select ${s.sender || s.senderEmail || s.domain || 'sender'}`);
      senderCheck.addEventListener('change', () => {
        if (!sid) return;
        if (senderCheck.checked) model.selectedGroupSenderIds.add(sid);
        else model.selectedGroupSenderIds.delete(sid);
        renderGroups();
      });

      const ident = document.createElement('div');
      ident.className = 'sender-ident';
      const nameEl = document.createElement('span');
      nameEl.className = 'sender-name';
      nameEl.textContent = s.sender || s.senderEmail || s.domain || 'Unknown';
      const domEl = document.createElement('span');
      domEl.className = 'sender-domain';
      domEl.textContent = s.domain || s.senderEmail || '';
      ident.appendChild(nameEl);
      if (domEl.textContent) ident.appendChild(domEl);

      const pills = document.createElement('div');
      pills.className = 'sender-pills';
      const cnt = document.createElement('span');
      cnt.className = 'count-pill';
      cnt.textContent = `${s.messageCount || 1}×`;
      pills.appendChild(cnt);

      if (s.decisionSource === 'gemini-decision-1' && typeof s.decisionConfidence === 'number') {
        const confPill = document.createElement('span');
        confPill.className = `confidence-pill${s.decisionConfidence >= 0.85 ? ' is-high' : ''}`;
        confPill.textContent = `${Math.round(s.decisionConfidence * 100)}% AI`;
        pills.appendChild(confPill);
      }

      if (s.unsubscribeMethod === 'rfc8058') {
        const tag = document.createElement('span');
        tag.className = 'method-pill amber';
        tag.textContent = '1-Click';
        pills.appendChild(tag);
      } else if (s.unsubscribeMethod === 'web_form' || s.unsubscribeMethod === 'mailto') {
        const tag = document.createElement('span');
        tag.className = 'method-pill';
        tag.textContent = 'Manual';
        pills.appendChild(tag);
      }

      top.appendChild(senderCheck);
      top.appendChild(ident);
      top.appendChild(pills);
      row.appendChild(top);

      if (s.sampleSubject) {
        const subj = document.createElement('div');
        subj.className = 'sender-subject';
        subj.textContent = s.sampleSubject;
        subj.title = s.sampleSubject;
        row.appendChild(subj);
      }

      const rowActions = document.createElement('div');
      rowActions.className = 'sender-actions';

      const latestUrl = getSafeWebUrl(s.latestThreadUrl);
      if (latestUrl) {
        const btnLatest = document.createElement('button');
        btnLatest.type = 'button';
        btnLatest.className = 'btn-action open-link';
        btnLatest.textContent = 'Open in Gmail ↗';
        btnLatest.disabled = !model.canOpenLinks;
        btnLatest.addEventListener('click', () => {
          void handleOpenGmailThread(latestUrl);
        });
        rowActions.appendChild(btnLatest);
      }

      const searchUrl = getSafeWebUrl(s.gmailSearchUrl);
      if (searchUrl) {
        const btnAll = document.createElement('button');
        btnAll.type = 'button';
        btnAll.className = 'btn-action';
        btnAll.textContent = `All (${s.messageCount || 1}) ↗`;
        btnAll.disabled = !model.canOpenLinks;
        btnAll.title = 'Open all inbox emails from this sender in Gmail';
        btnAll.addEventListener('click', () => {
          void handleOpenGmailThread(searchUrl);
        });
        rowActions.appendChild(btnAll);
      }

      const unsubUrl = getSafeWebUrl(s.unsubscribeUrl);
      if (unsubUrl && s.unsubscribeMethod !== 'protected_keep' && s.unsubscribeMethod !== 'vip_protected') {
        const btnUnsub = document.createElement('button');
        btnUnsub.type = 'button';
        btnUnsub.className = 'btn-action open-link';
        btnUnsub.textContent = model.canSendMessage ? 'Unsub ⚡' : 'Unsub ↗';
        btnUnsub.title = model.canSendMessage
          ? 'Have AGY unsubscribe from this sender using the fastest model'
          : 'Open unsubscribe link';
        btnUnsub.disabled = !model.canSendMessage && !model.canOpenLinks;
        btnUnsub.addEventListener('click', () => {
          if (model.canSendMessage) {
            void handleAgyUnsubscribeSender(s, unsubUrl);
          } else {
            void handleOpenGmailThread(unsubUrl);
          }
        });
        rowActions.appendChild(btnUnsub);
      }

      if (model.canSendMessage && (s.senderEmail || s.domain)) {
        const btnArchSender = document.createElement('button');
        btnArchSender.type = 'button';
        btnArchSender.className = 'btn-action';
        btnArchSender.textContent = `Archive ${s.messageCount || 1}`;
        btnArchSender.title = 'Reversibly remove INBOX label from all emails from this sender';
        btnArchSender.addEventListener('click', () => {
          void handleArchiveSender(s);
        });
        rowActions.appendChild(btnArchSender);
      }

      row.appendChild(rowActions);
      listEl.appendChild(row);
    }

    if (filteredSenders.length > renderLimit) {
      const btnMore = document.createElement('button');
      btnMore.type = 'button';
      btnMore.className = 'btn-show-more';
      btnMore.textContent = `Show all ${filteredSenders.length} senders`;
      btnMore.addEventListener('click', () => {
        model.expandedGroupSenders.add(grp.id);
        renderGroups();
      });
      listEl.appendChild(btnMore);
    }

    details.appendChild(listEl);
    elGroupsList.appendChild(details);
  }

  elGroupsEmpty.hidden = renderedGroups > 0;
  renderBulkBar();
}

function renderAll(): void {
  renderChromeAndBadges();
  renderGroups();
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

async function handleRunSelectedAutoUnsubscribes(): Promise<void> {
  const ids = Array.from(model.selectedAutoIds);
  if (ids.length === 0 || !model.connected || !model.canCallServerTools) return;
  model.runningAutoUnsub = true;
  renderAutoUnsubDeck();

  try {
    const res = await app.callServerTool({
      name: 'inbox_zero_execute_auto_unsubscribes',
      arguments: { ids },
    });
    if (res.isError) {
      throw new Error(extractTextFromToolResult(res) || 'Auto-unsubscribe failed');
    }
    const sc = (res.structuredContent || {}) as {
      succeededCount?: number;
      fallbackCount?: number;
    };
    mergePayload(res.structuredContent as Record<string, unknown> | undefined);
    const ok = sc.succeededCount ?? 0;
    const fb = sc.fallbackCount ?? 0;
    showToast(`Unsubscribed ${ok}${fb > 0 ? ` · ${fb} moved to manual queue` : ' ✓'}`);
    if (fb > 0) {
      showBanner(`${ok} auto-unsubscribed via RFC 8058; ${fb} blocked/interactive senders moved to Manual Unsubscribes below with Mailto / Chrome Assist / Block fallbacks.`, false);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    showBanner(`Auto-unsubscribe error: ${msg}`, true);
  } finally {
    model.runningAutoUnsub = false;
    renderAll();
  }
}

async function handleMailtoUnsubscribe(item: ManualUnsubscribeItem, mailtoUrl: string): Promise<void> {
  if (!model.canSendMessage) return;
  const senderLabel = item.sender || item.domain || item.id;
  try {
    const res = await app.sendMessage({
      role: 'user',
      content: [
        {
          type: 'text',
          text: `Use the Gmail plugin to unsubscribe from "${senderLabel}" via its RFC 2369 mailto target (${mailtoUrl}) — create/send the unsubscribe email (confirming if required), then mark "${item.id}" done via inbox_zero_update_unsubscribe.`,
        },
      ],
    });
    if (!res?.isError) showToast(`Mailto unsubscribe requested for ${senderLabel}`);
  } catch (err) {
    showBanner(`Could not request mailto unsubscribe: ${err instanceof Error ? err.message : String(err)}`, true);
  }
}

async function handleChromeAssistUnsub(item: ManualUnsubscribeItem, webUrl: string): Promise<void> {
  if (!model.canSendMessage) return;
  const senderLabel = item.sender || item.domain || item.id;
  try {
    const res = await app.sendMessage({
      role: 'user',
      content: [
        {
          type: 'text',
          text: `Unsubscribe from "${senderLabel}" at ${webUrl} using the fastest model possible (use the browser subagent with Model "flash" or antigravity-chrome). Click the Unsubscribe/Confirm button; if any CAPTCHA, bot check, or login wall appears, STOP immediately and hand off to me. Once done, update state.json via inbox_zero_sync_run to mark "${item.id}" done.`,
        },
      ],
    });
    if (!res?.isError) showToast(`AGY fast unsubscribe launched for ${senderLabel}`);
  } catch (err) {
    showBanner(`Could not start Chrome Assist: ${err instanceof Error ? err.message : String(err)}`, true);
  }
}

async function handleAgyUnsubscribeItem(
  item: ManualUnsubscribeItem,
  webUrl: string | null,
  mailtoUrl: string | null,
): Promise<void> {
  if (!model.canSendMessage) return;
  const senderLabel = item.sender || item.domain || item.id;
  const targetParts = [
    webUrl ? `URL: ${webUrl}` : '',
    mailtoUrl ? `mailto: ${mailtoUrl}` : '',
    item.domain ? `domain: ${item.domain}` : '',
  ]
    .filter(Boolean)
    .join(' | ');
  try {
    const res = await app.sendMessage({
      role: 'user',
      content: [
        {
          type: 'text',
          text: `Unsubscribe me from "${senderLabel}" (${targetParts}) as fast as possible using the fastest model (Model "flash_lite" for RFC 8058 POST / mailto, or "flash" browser subagent if a web confirmation click is needed). Stop and hand off immediately if a CAPTCHA or login wall appears. Once unsubscribed, mark "${item.id}" done in state.json via inbox_zero_sync_run.`,
        },
      ],
    });
    if (!res?.isError) showToast(`AGY unsubscribing from ${senderLabel}…`);
  } catch (err) {
    showBanner(`Could not request AGY unsubscribe: ${err instanceof Error ? err.message : String(err)}`, true);
  }
}

async function handleAgyUnsubscribeSender(s: EmailGroupSender, unsubUrl: string): Promise<void> {
  if (!model.canSendMessage) return;
  const senderLabel = s.sender || s.senderEmail || s.domain || 'sender';
  try {
    const res = await app.sendMessage({
      role: 'user',
      content: [
        {
          type: 'text',
          text: `Unsubscribe me from "${senderLabel}" (${s.senderEmail || s.domain || ''}) at ${unsubUrl} (method: ${s.unsubscribeMethod || 'unknown'}) using the fastest model possible ("flash_lite" for RFC 8058 POST / mailto, or "flash" browser subagent if a web click is needed). Stop and hand off if a CAPTCHA or login wall appears.`,
        },
      ],
    });
    if (!res?.isError) showToast(`AGY unsubscribing from ${senderLabel}…`);
  } catch (err) {
    showBanner(`Could not request AGY unsubscribe: ${err instanceof Error ? err.message : String(err)}`, true);
  }
}

async function handleArchiveGroup(grp: EmailGroup): Promise<void> {
  if (!model.canSendMessage) return;
  try {
    const res = await app.sendMessage({
      role: 'user',
      content: [
        {
          type: 'text',
          text: `Reversibly archive all inbox emails in group "${grp.label}" (category: ${grp.id}, ~${grp.messageCount} messages) by running \`node /Users/volpicel/AGY/drops/neon-inbox-zero/scripts/archive-gmail.mjs --category ${grp.id} --approved\` (removes INBOX label only, never deletes).`,
        },
      ],
    });
    if (!res?.isError) showToast(`Archive requested for ${grp.label}`);
  } catch (err) {
    showBanner(`Could not request group archive: ${err instanceof Error ? err.message : String(err)}`, true);
  }
}

async function handleArchiveSender(s: EmailGroupSender): Promise<void> {
  if (!model.canSendMessage) return;
  const target = s.senderEmail || (s.domain ? `@${s.domain}` : '');
  if (!target) return;
  try {
    const res = await app.sendMessage({
      role: 'user',
      content: [
        {
          type: 'text',
          text: `Reversibly archive all inbox emails from "${s.sender || target}" (${target}) by running \`node /Users/volpicel/AGY/drops/neon-inbox-zero/scripts/archive-gmail.mjs --sender "${target}" --approved\` (removes INBOX label only, never deletes).`,
        },
      ],
    });
    if (!res?.isError) showToast(`Archive requested for ${s.sender || target}`);
  } catch (err) {
    showBanner(`Could not request sender archive: ${err instanceof Error ? err.message : String(err)}`, true);
  }
}

async function handlePauseScan(): Promise<void> {
  if (!model.connected || !model.canCallServerTools) return;
  try {
    const res = await app.callServerTool({
      name: 'inbox_zero_scan_control',
      arguments: { action: 'pause', scope: model.scanScope, batchMode: model.batchMode },
    });
    if (!res.isError) {
      mergePayload(res.structuredContent as Record<string, unknown> | undefined);
      showToast('Scan pause requested — saving checkpoint');
    }
  } catch (err) {
    showBanner(`Pause failed: ${err instanceof Error ? err.message : String(err)}`, true);
  }
}

async function handleScanAllEmails(): Promise<void> {
  if (model.connected && model.canCallServerTools) {
    try {
      const ctrl = await app.callServerTool({
        name: 'inbox_zero_scan_control',
        arguments: { action: 'start', scope: model.scanScope, batchMode: model.batchMode },
      });
      if (!ctrl.isError) mergePayload(ctrl.structuredContent as Record<string, unknown> | undefined);
    } catch {
      // continue to sendMessage
    }
  }

  if (!model.canSendMessage) {
    showBanner('Host does not support triggering chat commands from this view — ask your assistant to run scripts/scan-all-gmail.mjs.', false);
    return;
  }
  const email = model.profile.emailAddress || 'my connected Gmail';
  const prog = model.state.scanProgress;
  const scanned = Number(prog?.scannedMessages || 0);
  const waveTarget = model.batchMode === 'wave_500' ? scanned + 500 : 0;
  const maxFlag = waveTarget > 0 ? ` --max-messages ${waveTarget}` : '';
  const cmd = `node /Users/volpicel/AGY/drops/neon-inbox-zero/scripts/scan-all-gmail.mjs --scope ${model.scanScope} --resume${maxFlag}`;
  const promptText = [
    `Run the Neon Inbox Zero full-inbox scanner for ${email} (scope: ${model.scanScope}, mode: ${model.batchMode === 'wave_500' ? '+500 wave' : 'ALL 10,000+ emails'}):`,
    `Execute \`${cmd}\` in the background so my side pane updates live with progress, grouped senders, direct Gmail links, one-click unsubscribes, and To-Dos.`,
  ].join('\n');

  try {
    const res = await app.sendMessage({
      role: 'user',
      content: [{ type: 'text', text: promptText }],
    });
    if (res?.isError) {
      showBanner('Host declined starting the full inbox scan.', true);
    } else {
      setActiveTab('groups', true);
      showToast('Live inbox scan started — updating on screen');
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    showBanner(`Could not trigger scan: ${msg}`, true);
  }
}

btnScanAll.addEventListener('click', () => {
  void handleScanAllEmails();
});

btnScanAllPanel.addEventListener('click', () => {
  void handleScanAllEmails();
});

btnPauseScan.addEventListener('click', () => {
  void handlePauseScan();
});

document.querySelectorAll<HTMLButtonElement>('[data-scope]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const s = btn.dataset.scope as ScanScope | undefined;
    if (s) {
      model.scanScope = s;
      renderGroups();
    }
  });
});

document.querySelectorAll<HTMLButtonElement>('[data-batch]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const b = btn.dataset.batch as BatchMode | undefined;
    if (b) {
      model.batchMode = b;
      renderGroups();
    }
  });
});

btnAutoSelectAll.addEventListener('click', () => {
  model.selectedAutoIds = new Set(getAutoUnsubscribeQueue().map((item) => item.id));
  renderAutoUnsubDeck();
});

btnAutoSelectNone.addEventListener('click', () => {
  model.selectedAutoIds.clear();
  renderAutoUnsubDeck();
});

btnRunAutoUnsub.addEventListener('click', () => {
  void handleRunSelectedAutoUnsubscribes();
});

let queryGroupsTimer: number | null = null;
function scheduleServerGroupQuery(immediate = false): void {
  if (queryGroupsTimer !== null) {
    window.clearTimeout(queryGroupsTimer);
    queryGroupsTimer = null;
  }
  if (!model.connected || !model.canCallServerTools || !model.queryGroupsSupported) return;
  if (getEmailGroups().length === 0) return;

  const run = async () => {
    const cacheKey = getQueryCacheKey();
    const reqSeq = ++model.querySeq;
    try {
      const args: Record<string, unknown> = {
        groupBy: model.groupBy,
        minMessages: model.minMessages,
        offset: 0,
        limit: 250,
      };
      const trimmed = model.groupsFilter.trim();
      if (trimmed) args.filter = trimmed;

      const res = await app.callServerTool({
        name: 'inbox_zero_query_groups',
        arguments: args,
      });
      if (res.isError) {
        const errMsg = extractTextFromToolResult(res).toLowerCase();
        if (errMsg.includes('unknown') || errMsg.includes('not found')) {
          model.queryGroupsSupported = false;
        }
        return;
      }
      const sc = res.structuredContent as { groups?: EmailGroup[] } | undefined;
      if (reqSeq === model.querySeq && Array.isArray(sc?.groups)) {
        model.queriedGroupsCache = { key: cacheKey, groups: sc.groups };
        renderGroups();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
      if (msg.includes('unknown') || msg.includes('not found')) {
        model.queryGroupsSupported = false;
      }
    }
  };

  if (immediate) {
    void run();
  } else {
    queryGroupsTimer = window.setTimeout(() => {
      void run();
    }, 180);
  }
}

const PROTECTED_OR_REVIEW_CATEGORIES = new Set([
  'actionable_todo',
  'receipts_finance',
  'security_accounts',
  'needs_review',
]);

function isEligibleForBulkUnsubOrArchive(s: EmailGroupSender): boolean {
  if (s.category && PROTECTED_OR_REVIEW_CATEGORIES.has(s.category)) {
    return false;
  }
  if (s.unsubscribeMethod === 'protected_keep' || s.unsubscribeMethod === 'vip_protected') {
    return false;
  }
  if (
    s.decisionSource === 'gemini-decision-1' &&
    (typeof s.decisionConfidence !== 'number' || s.decisionConfidence < 0.85)
  ) {
    return false;
  }
  return true;
}

function partitionSelectedSenders(requireBulkSafety: boolean): {
  eligibleIds: string[];
  eligibleSenders: EmailGroupSender[];
  skippedCount: number;
} {
  const eligibleIds: string[] = [];
  const eligibleSenders: EmailGroupSender[] = [];
  let skippedCount = 0;

  for (const sid of model.selectedGroupSenderIds) {
    const sender = model.senderBySelectionId.get(sid);
    if (requireBulkSafety && sender && !isEligibleForBulkUnsubOrArchive(sender)) {
      skippedCount += 1;
      continue;
    }
    eligibleIds.push(sid);
    if (sender) eligibleSenders.push(sender);
  }
  return { eligibleIds, eligibleSenders, skippedCount };
}

async function handleBulkGroupAction(
  action: 'unsubscribe_selected' | 'whitelist_selected' | 'promote_todo'
): Promise<void> {
  const rawIds = Array.from(model.selectedGroupSenderIds);
  if (rawIds.length === 0 || !model.connected || !model.canCallServerTools) return;

  const { eligibleIds: senderIds, skippedCount } = partitionSelectedSenders(
    action === 'unsubscribe_selected'
  );
  if (senderIds.length === 0) {
    showBanner(`0 eligible senders (${skippedCount} protected/low-confidence skipped).`, false);
    return;
  }

  model.bulkActionRunning = true;
  renderBulkBar();

  try {
    const res = await app.callServerTool({
      name: 'inbox_zero_bulk_group_action',
      arguments: { action, senderIds },
    });
    if (res.isError) {
      throw new Error(extractTextFromToolResult(res) || 'Bulk action failed');
    }
    const sc = (res.structuredContent || {}) as {
      processedCount?: number;
      succeededCount?: number;
      fallbackCount?: number;
    };
    model.selectedGroupSenderIds.clear();
    mergePayload(res.structuredContent as Record<string, unknown> | undefined);

    const skippedNote = skippedCount > 0 ? ` (${skippedCount} protected/low-confidence skipped)` : '';
    if (action === 'unsubscribe_selected') {
      const ok = sc.succeededCount ?? 0;
      const fb = sc.fallbackCount ?? 0;
      showToast(`Unsubscribed ${ok}${fb > 0 ? ` · ${fb} manual` : ' ✓'}${skippedNote}`);
      if (fb > 0 || skippedCount > 0) {
        const parts: string[] = [];
        if (ok > 0) parts.push(`${ok} auto-unsubscribed via RFC 8058`);
        if (fb > 0) parts.push(`${fb} senders need manual click/mailto — check the Unsubs tab`);
        if (skippedCount > 0) parts.push(`${skippedCount} protected/low-confidence skipped`);
        showBanner(`${parts.join('; ')}.`, false);
      }
    } else if (action === 'whitelist_selected') {
      showToast(`Whitelisted ${sc.processedCount ?? senderIds.length} sender(s) ✓`);
    } else {
      showToast(`Promoted ${sc.processedCount ?? senderIds.length} sender(s) to To-Dos ✓`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    showBanner(`Bulk action failed: ${msg}`, true);
  } finally {
    model.bulkActionRunning = false;
    renderBulkBar();
  }
}

async function handleBulkArchiveSelected(): Promise<void> {
  if (!model.canSendMessage) return;
  const { eligibleSenders, skippedCount } = partitionSelectedSenders(true);
  if (eligibleSenders.length === 0) {
    showBanner(`0 eligible senders to archive (${skippedCount} protected/low-confidence skipped).`, false);
    return;
  }

  const targets: string[] = [];
  const seen = new Set<string>();
  let totalEmails = 0;

  for (const s of eligibleSenders) {
    totalEmails += s.messageCount || 1;
    const target = s.senderEmail || (s.domain ? `@${s.domain}` : '');
    if (target && !seen.has(target)) {
      seen.add(target);
      targets.push(target);
    }
  }
  if (targets.length === 0) {
    showBanner('Selected eligible senders have no email/domain address to archive.', true);
    return;
  }

  const skippedNote = skippedCount > 0 ? ` · ${skippedCount} protected/low-confidence skipped` : '';
  try {
    const res = await app.sendMessage({
      role: 'user',
      content: [
        {
          type: 'text',
          text: `Reversibly archive all inbox emails from the ${targets.length} selected senders (~${totalEmails} messages) by running \`node /Users/volpicel/AGY/drops/neon-inbox-zero/scripts/archive-gmail.mjs --senders "${targets.join(',')}" --approved\` (removes INBOX label only, never deletes).`,
        },
      ],
    });
    if (res?.isError) {
      showBanner('Host declined the bulk archive request.', true);
    } else {
      showToast(`Archive requested for ${targets.length} senders (${totalEmails} emails)${skippedNote}`);
      if (skippedCount > 0) {
        showBanner(`${skippedCount} protected/low-confidence skipped from bulk archive.`, false);
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    showBanner(`Could not request bulk archive: ${msg}`, true);
  }
}

elGroupsFilter.addEventListener('input', () => {
  model.groupsFilter = elGroupsFilter.value;
  renderGroups();
  scheduleServerGroupQuery(false);
});

document.querySelectorAll<HTMLButtonElement>('[data-groupby]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.groupby as GroupByMode | undefined;
    if (mode && mode !== model.groupBy) {
      model.groupBy = mode;
      renderGroups();
      scheduleServerGroupQuery(true);
    }
  });
});

document.querySelectorAll<HTMLButtonElement>('[data-minmsgs]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const min = Number(btn.dataset.minmsgs) as MinMessagesFilter;
    if ((min === 1 || min === 5 || min === 20) && min !== model.minMessages) {
      model.minMessages = min;
      renderGroups();
      scheduleServerGroupQuery(true);
    }
  });
});

btnSelectSales.addEventListener('click', () => {
  let added = 0;
  for (const s of model.visibleGroupSenders) {
    if (
      (s.category === 'sales_promo' || s.category === 'cold_sales') &&
      isEligibleForBulkUnsubOrArchive(s)
    ) {
      const sid = getSenderSelectionId(s);
      if (sid && !model.selectedGroupSenderIds.has(sid)) {
        model.selectedGroupSenderIds.add(sid);
        added += 1;
      }
    }
  }
  renderGroups();
  showToast(added > 0 ? `Selected ${added} sales sender(s)` : 'No additional eligible sales senders visible');
});

btnSelect5Plus.addEventListener('click', () => {
  let added = 0;
  for (const s of model.visibleGroupSenders) {
    if ((s.messageCount || 1) >= 5 && isEligibleForBulkUnsubOrArchive(s)) {
      const sid = getSenderSelectionId(s);
      if (sid && !model.selectedGroupSenderIds.has(sid)) {
        model.selectedGroupSenderIds.add(sid);
        added += 1;
      }
    }
  }
  renderGroups();
  showToast(added > 0 ? `Selected ${added} high-volume sender(s)` : 'No additional eligible 5+ msg senders visible');
});

btnSelectClear.addEventListener('click', () => {
  model.selectedGroupSenderIds.clear();
  renderGroups();
});

btnBulkUnsubscribe.addEventListener('click', () => {
  void handleBulkGroupAction('unsubscribe_selected');
});

btnBulkArchive.addEventListener('click', () => {
  void handleBulkArchiveSelected();
});

btnBulkWhitelist.addEventListener('click', () => {
  void handleBulkGroupAction('whitelist_selected');
});

btnBulkTodo.addEventListener('click', () => {
  void handleBulkGroupAction('promote_todo');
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
  if (
    args &&
    (args.tab === 'setup' || args.tab === 'groups' || args.tab === 'unsubscribes' || args.tab === 'todos')
  ) {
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
