/**
 * Deterministic Email Grouping & Gmail Deep-Link Builder.
 * Groups all classified emails by category and sender/domain, generating
 * direct clickable Gmail URLs (per-thread and per-sender search) for every item.
 */

const GROUP_META = {
  actionable_todo: {
    id: 'actionable_todo',
    label: 'Actionable To-Dos',
    order: 0,
    gmailSearchUrl: 'https://mail.google.com/mail/u/0/#search/in%3Ainbox+category%3Aprimary',
  },
  sales_promo: {
    id: 'sales_promo',
    label: 'Sales & Promos',
    order: 1,
    gmailSearchUrl: 'https://mail.google.com/mail/u/0/#search/in%3Ainbox+category%3Apromotions',
  },
  cold_sales: {
    id: 'cold_sales',
    label: 'Cold Sales Outreach',
    order: 2,
    gmailSearchUrl: 'https://mail.google.com/mail/u/0/#search/in%3Ainbox+category%3Aprimary',
  },
  receipts_finance: {
    id: 'receipts_finance',
    label: 'Receipts & Finance',
    order: 3,
    gmailSearchUrl: 'https://mail.google.com/mail/u/0/#search/in%3Ainbox+(receipt+OR+invoice+OR+statement)',
  },
  travel_events: {
    id: 'travel_events',
    label: 'Travel & Events',
    order: 4,
    gmailSearchUrl: 'https://mail.google.com/mail/u/0/#search/in%3Ainbox+(flight+OR+itinerary+OR+ticket+OR+reservation)',
  },
  security_accounts: {
    id: 'security_accounts',
    label: 'Security & Accounts',
    order: 5,
    gmailSearchUrl: 'https://mail.google.com/mail/u/0/#search/in%3Ainbox+(security+OR+verification+OR+login)',
  },
  fyi_automated: {
    id: 'fyi_automated',
    label: 'Automated Updates & FYI',
    order: 6,
    gmailSearchUrl: 'https://mail.google.com/mail/u/0/#search/in%3Ainbox+category%3Aupdates',
  },
  needs_review: {
    id: 'needs_review',
    label: 'Needs Review',
    order: 7,
    gmailSearchUrl: 'https://mail.google.com/mail/u/0/#inbox',
  },
};

const VOLUME_META = {
  top_20plus: {
    id: 'top_20plus',
    label: 'Top Offenders (20+ msgs)',
    order: 0,
    gmailSearchUrl: 'https://mail.google.com/mail/u/0/#search/in%3Ainbox',
  },
  medium_5_to_19: {
    id: 'medium_5_to_19',
    label: 'High Volume (5–19 msgs)',
    order: 1,
    gmailSearchUrl: 'https://mail.google.com/mail/u/0/#search/in%3Ainbox',
  },
  low_1_to_4: {
    id: 'low_1_to_4',
    label: 'Low Volume (1–4 msgs)',
    order: 2,
    gmailSearchUrl: 'https://mail.google.com/mail/u/0/#search/in%3Ainbox',
  },
};

const UNSUB_METHOD_META = {
  rfc8058: {
    id: 'rfc8058',
    label: 'One-Click Auto-Unsub (RFC 8058)',
    order: 0,
    gmailSearchUrl: 'https://mail.google.com/mail/u/0/#search/in%3Ainbox+category%3Apromotions',
  },
  manual_unsub: {
    id: 'manual_unsub',
    label: 'Manual Click / Mailto Needed',
    order: 1,
    gmailSearchUrl: 'https://mail.google.com/mail/u/0/#search/in%3Ainbox+category%3Apromotions',
  },
  protected_keep: {
    id: 'protected_keep',
    label: 'Protected / Keep',
    order: 2,
    gmailSearchUrl: 'https://mail.google.com/mail/u/0/#search/in%3Ainbox',
  },
  no_unsub_header: {
    id: 'no_unsub_header',
    label: 'No Unsub Header',
    order: 3,
    gmailSearchUrl: 'https://mail.google.com/mail/u/0/#search/in%3Ainbox',
  },
};

const CONFIDENCE_META = {
  high_confidence: {
    id: 'high_confidence',
    label: 'High Confidence (>=85%)',
    order: 0,
    gmailSearchUrl: 'https://mail.google.com/mail/u/0/#inbox',
  },
  low_confidence: {
    id: 'low_confidence',
    label: 'Needs Review (<85%)',
    order: 1,
    gmailSearchUrl: 'https://mail.google.com/mail/u/0/#inbox',
  },
  deterministic: {
    id: 'deterministic',
    label: 'Deterministic Rules',
    order: 2,
    gmailSearchUrl: 'https://mail.google.com/mail/u/0/#inbox',
  },
};

const UNSUB_METHOD_RANK = {
  none: 0,
  never: 1,
  mailto: 2,
  web_form: 3,
  manual: 3,
  rfc8058: 4,
  protected_keep: 5,
  vip_protected: 6,
};

export function getVolumeTier(messageCount) {
  const n = Number(messageCount) || 0;
  if (n >= 20) return 'top_20plus';
  if (n >= 5) return 'medium_5_to_19';
  return 'low_1_to_4';
}

function normalizeDecisionConfidence(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

function normalizeDecisionSource(item) {
  return item?.decisionSource === 'gemini-decision-1' ? 'gemini-decision-1' : 'deterministic';
}

function compareSendersDesc(a, b) {
  if (b.messageCount !== a.messageCount) return b.messageCount - a.messageCount;
  const da = a.latestDate ? String(a.latestDate) : '';
  const db = b.latestDate ? String(b.latestDate) : '';
  return db < da ? -1 : db > da ? 1 : 0;
}

export function buildGmailThreadUrl(threadId, messageId) {
  const id = threadId || messageId;
  if (!id || typeof id !== 'string') return null;
  return `https://mail.google.com/mail/u/0/#inbox/${encodeURIComponent(id.trim())}`;
}

export function buildGmailSenderSearchUrl(senderEmail, domain) {
  const queryTarget = senderEmail || (domain ? `@${domain}` : '');
  if (!queryTarget) return 'https://mail.google.com/mail/u/0/#inbox';
  const query = `in:inbox from:${queryTarget}`;
  return `https://mail.google.com/mail/u/0/#search/${encodeURIComponent(query)}`;
}

function resolveGroupKey(item) {
  if (item.category === 'actionable_todo') return 'actionable_todo';
  if (item.category === 'sales_promo') return 'sales_promo';
  if (item.category === 'cold_sales') return 'cold_sales';

  const pr = String(item.protectionReason || '');
  if (pr === 'keep_category:receipts' || pr === 'keep_category:banking') return 'receipts_finance';
  if (pr === 'keep_category:travel') return 'travel_events';
  if (pr === 'keep_category:security') return 'security_accounts';

  if (item.category === 'fyi_automated') return 'fyi_automated';
  return 'needs_review';
}

/**
 * Groups all classified messages by category and sender/domain with direct Gmail links.
 * @param {Array<Record<string, any>>} classifiedList
 * @param {{ maxSendersPerGroup?: number }} [options]
 */
export function buildEmailGroups(classifiedList, options = {}) {
  const list = Array.isArray(classifiedList) ? classifiedList : [];
  const maxSendersPerGroup = Number.isInteger(options.maxSendersPerGroup) && options.maxSendersPerGroup > 0
    ? options.maxSendersPerGroup
    : 500;

  const groupBuckets = new Map();

  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    if (!item || typeof item !== 'object') continue;

    const groupKey = resolveGroupKey(item);
    let bucket = groupBuckets.get(groupKey);
    if (!bucket) {
      const meta = GROUP_META[groupKey] || GROUP_META.needs_review;
      bucket = {
        id: meta.id,
        label: meta.label,
        category: groupKey,
        order: meta.order,
        gmailSearchUrl: meta.gmailSearchUrl,
        messageCount: 0,
        senderMap: new Map(),
      };
      groupBuckets.set(groupKey, bucket);
    }

    bucket.messageCount += 1;

    const senderEmail = (item.senderEmail || '').toLowerCase();
    const domain = (item.senderDomain || item.domain || '').toLowerCase();
    const senderKey = senderEmail || domain || item.senderDisplay || `unknown_${i}`;
    const threadUrl = buildGmailThreadUrl(item.threadId, item.id);
    const mailtoUrl =
      item.headersParsed?.preferredMailtoUrl ||
      item.mailtoUrl ||
      (typeof item.unsubscribeUrl === 'string' && item.unsubscribeUrl.toLowerCase().startsWith('mailto:')
        ? item.unsubscribeUrl
        : null);
    const httpsUnsubUrl =
      item.headersParsed?.preferredHttpsUrl ||
      (typeof item.unsubscribeUrl === 'string' && !item.unsubscribeUrl.toLowerCase().startsWith('mailto:')
        ? item.unsubscribeUrl
        : null);
    const unsubUrl = httpsUnsubUrl || mailtoUrl || null;
    const itemMethod = item.unsubscribeMethod || 'none';
    const itemConfidence = normalizeDecisionConfidence(item.decisionConfidence ?? item.confidence);
    const itemSource = normalizeDecisionSource(item);
    const msgId = item.id ? String(item.id) : null;

    let entry = bucket.senderMap.get(senderKey);
    if (!entry) {
      entry = {
        id: `${groupKey}:${senderKey}`,
        sender: item.senderDisplay || senderEmail || domain || 'Unknown',
        senderEmail: senderEmail || undefined,
        domain: domain || undefined,
        messageCount: 1,
        volumeTier: 'low_1_to_4',
        category: groupKey,
        unsubscribeMethod: itemMethod,
        unsubscribeUrl: unsubUrl,
        mailtoUrl: mailtoUrl || null,
        gmailSearchUrl: buildGmailSenderSearchUrl(senderEmail, domain),
        latestThreadUrl: threadUrl,
        sampleSubject: item.subject || '',
        latestDate: item.date || null,
        decisionConfidence: itemConfidence,
        decisionSource: itemSource,
        sampleMessageIds: msgId ? [msgId] : [],
      };
      bucket.senderMap.set(senderKey, entry);
    } else {
      entry.messageCount += 1;
      if (!entry.mailtoUrl && mailtoUrl) {
        entry.mailtoUrl = mailtoUrl;
      }
      if (httpsUnsubUrl && (!entry.unsubscribeUrl || entry.unsubscribeUrl.toLowerCase().startsWith('mailto:'))) {
        entry.unsubscribeUrl = httpsUnsubUrl;
      } else if (!entry.unsubscribeUrl && unsubUrl) {
        entry.unsubscribeUrl = unsubUrl;
      }
      if ((UNSUB_METHOD_RANK[itemMethod] ?? 0) > (UNSUB_METHOD_RANK[entry.unsubscribeMethod] ?? 0)) {
        entry.unsubscribeMethod = itemMethod;
      }
      const isNewer = Boolean(item.date && (!entry.latestDate || String(item.date) > String(entry.latestDate)));
      if (isNewer) {
        entry.latestDate = item.date;
        entry.sampleSubject = item.subject || entry.sampleSubject;
        if (threadUrl) entry.latestThreadUrl = threadUrl;
      } else if (!entry.latestThreadUrl && threadUrl) {
        entry.latestThreadUrl = threadUrl;
      }
      if (itemSource === 'gemini-decision-1') {
        entry.decisionSource = 'gemini-decision-1';
        if (itemConfidence !== null && (entry.decisionConfidence === null || isNewer)) {
          entry.decisionConfidence = itemConfidence;
        }
      } else if (entry.decisionConfidence === null && itemConfidence !== null) {
        entry.decisionConfidence = itemConfidence;
      }
      if (msgId && entry.sampleMessageIds.length < 10 && !entry.sampleMessageIds.includes(msgId)) {
        entry.sampleMessageIds.push(msgId);
      }
    }
  }

  const groups = [];
  for (const bucket of groupBuckets.values()) {
    const allSenders = Array.from(bucket.senderMap.values());
    for (let i = 0; i < allSenders.length; i += 1) {
      allSenders[i].volumeTier = getVolumeTier(allSenders[i].messageCount);
    }
    allSenders.sort(compareSendersDesc);

    groups.push({
      id: bucket.id,
      label: bucket.label,
      category: bucket.category,
      messageCount: bucket.messageCount,
      senderCount: allSenders.length,
      gmailSearchUrl: bucket.gmailSearchUrl,
      senders: allSenders.slice(0, maxSendersPerGroup),
    });
  }

  groups.sort((a, b) => {
    const oa = GROUP_META[a.id]?.order ?? 99;
    const ob = GROUP_META[b.id]?.order ?? 99;
    return oa - ob;
  });

  return groups;
}

function normalizeSenderEntry(sender, fallbackCategory) {
  const messageCount = Number(sender.messageCount) || 1;
  const mailtoUrl =
    sender.mailtoUrl ??
    (typeof sender.unsubscribeUrl === 'string' && sender.unsubscribeUrl.toLowerCase().startsWith('mailto:')
      ? sender.unsubscribeUrl
      : null);
  return {
    ...sender,
    messageCount,
    volumeTier: sender.volumeTier || getVolumeTier(messageCount),
    category: sender.category || fallbackCategory || 'needs_review',
    unsubscribeMethod: sender.unsubscribeMethod || 'none',
    unsubscribeUrl: sender.unsubscribeUrl ?? mailtoUrl ?? null,
    mailtoUrl,
    gmailSearchUrl: sender.gmailSearchUrl || buildGmailSenderSearchUrl(sender.senderEmail, sender.domain),
    latestThreadUrl: sender.latestThreadUrl ?? null,
    decisionConfidence: normalizeDecisionConfidence(sender.decisionConfidence),
    decisionSource: normalizeDecisionSource(sender),
    sampleMessageIds: Array.isArray(sender.sampleMessageIds) ? sender.sampleMessageIds.slice(0, 10) : [],
  };
}

function resolveUnsubMethodBucket(sender) {
  const method = String(sender.unsubscribeMethod || 'none').toLowerCase();
  if (method === 'rfc8058') return 'rfc8058';
  if (method === 'web_form' || method === 'mailto' || method === 'manual') return 'manual_unsub';
  if (method === 'protected_keep' || method === 'vip_protected' || method === 'never') return 'protected_keep';
  return 'no_unsub_header';
}

function resolveConfidenceBucket(sender) {
  const conf = normalizeDecisionConfidence(sender.decisionConfidence);
  if (sender.decisionSource === 'gemini-decision-1' || conf !== null) {
    if (conf !== null && conf >= 0.85) return 'high_confidence';
    return 'low_confidence';
  }
  return 'deterministic';
}

function isCategoryGroupList(groups) {
  if (groups.length === 0) return false;
  const seen = new Set();
  for (let i = 0; i < groups.length; i += 1) {
    const g = groups[i];
    if (!g || typeof g !== 'object') return false;
    const key = g.id || g.category;
    if (!GROUP_META[key] || seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

/**
 * Re-groups `buildEmailGroups()` output by the requested UI/query view mode.
 * @param {Array<Record<string, any>>} emailGroups
 * @param {'category'|'volume'|'unsub_method'|'confidence'} [mode]
 */
export function groupSendersByMode(emailGroups, mode = 'category') {
  const groups = Array.isArray(emailGroups) ? emailGroups : [];
  if (groups.length === 0) return [];

  const normalizedMode =
    mode === 'volume' || mode === 'unsub_method' || mode === 'confidence' ? mode : 'category';

  if (normalizedMode === 'category' && isCategoryGroupList(groups)) {
    const normalized = groups.map((g) => {
      const key = g.id || g.category;
      const meta = GROUP_META[key];
      const senders = (Array.isArray(g.senders) ? g.senders : []).map((s) =>
        normalizeSenderEntry(s, meta.id),
      );
      senders.sort(compareSendersDesc);
      const computedMsgs = senders.reduce((sum, s) => sum + s.messageCount, 0);
      return {
        id: meta.id,
        label: g.label || meta.label,
        category: meta.id,
        messageCount: Number.isFinite(g.messageCount) ? g.messageCount : computedMsgs,
        senderCount: Number.isFinite(g.senderCount) ? g.senderCount : senders.length,
        gmailSearchUrl: g.gmailSearchUrl || meta.gmailSearchUrl,
        senders,
      };
    });
    normalized.sort((a, b) => (GROUP_META[a.id]?.order ?? 99) - (GROUP_META[b.id]?.order ?? 99));
    return normalized;
  }

  const metaTable =
    normalizedMode === 'volume'
      ? VOLUME_META
      : normalizedMode === 'unsub_method'
        ? UNSUB_METHOD_META
        : normalizedMode === 'confidence'
          ? CONFIDENCE_META
          : GROUP_META;

  const buckets = new Map();

  for (let i = 0; i < groups.length; i += 1) {
    const group = groups[i];
    if (!group || !Array.isArray(group.senders)) continue;
    const fallbackCategory = group.category || group.id || 'needs_review';

    for (let j = 0; j < group.senders.length; j += 1) {
      const rawSender = group.senders[j];
      if (!rawSender || typeof rawSender !== 'object') continue;
      const sender = normalizeSenderEntry(rawSender, fallbackCategory);

      let bucketKey;
      if (normalizedMode === 'volume') {
        bucketKey = getVolumeTier(sender.messageCount);
      } else if (normalizedMode === 'unsub_method') {
        bucketKey = resolveUnsubMethodBucket(sender);
      } else if (normalizedMode === 'confidence') {
        bucketKey = resolveConfidenceBucket(sender);
      } else {
        bucketKey = GROUP_META[sender.category] ? sender.category : 'needs_review';
      }

      const meta = metaTable[bucketKey] || Object.values(metaTable)[0];
      let bucket = buckets.get(meta.id);
      if (!bucket) {
        bucket = {
          id: meta.id,
          label: meta.label,
          category: meta.id,
          order: meta.order,
          gmailSearchUrl: meta.gmailSearchUrl,
          messageCount: 0,
          senders: [],
        };
        buckets.set(meta.id, bucket);
      }

      bucket.messageCount += sender.messageCount;
      bucket.senders.push(sender);
    }
  }

  const result = [];
  for (const bucket of buckets.values()) {
    bucket.senders.sort(compareSendersDesc);
    result.push({
      id: bucket.id,
      label: bucket.label,
      category: bucket.category,
      messageCount: bucket.messageCount,
      senderCount: bucket.senders.length,
      gmailSearchUrl: bucket.gmailSearchUrl,
      senders: bucket.senders,
    });
  }

  result.sort((a, b) => (metaTable[a.id]?.order ?? 99) - (metaTable[b.id]?.order ?? 99));
  return result;
}
