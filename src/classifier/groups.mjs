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
    : 120;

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
    const unsubUrl =
      item.headersParsed?.preferredHttpsUrl ||
      item.headersParsed?.preferredMailtoUrl ||
      item.unsubscribeUrl ||
      null;

    let entry = bucket.senderMap.get(senderKey);
    if (!entry) {
      entry = {
        id: `${groupKey}:${senderKey}`,
        sender: item.senderDisplay || senderEmail || domain || 'Unknown',
        senderEmail: senderEmail || undefined,
        domain: domain || undefined,
        messageCount: 1,
        unsubscribeMethod: item.unsubscribeMethod || 'none',
        unsubscribeUrl: unsubUrl,
        gmailSearchUrl: buildGmailSenderSearchUrl(senderEmail, domain),
        latestThreadUrl: threadUrl,
        sampleSubject: item.subject || '',
        latestDate: item.date || null,
      };
      bucket.senderMap.set(senderKey, entry);
    } else {
      entry.messageCount += 1;
      if (!entry.unsubscribeUrl && unsubUrl) {
        entry.unsubscribeUrl = unsubUrl;
      }
      if (item.unsubscribeMethod === 'rfc8058') {
        entry.unsubscribeMethod = 'rfc8058';
      }
      if (item.date && (!entry.latestDate || String(item.date) > String(entry.latestDate))) {
        entry.latestDate = item.date;
        entry.sampleSubject = item.subject || entry.sampleSubject;
        if (threadUrl) entry.latestThreadUrl = threadUrl;
      } else if (!entry.latestThreadUrl && threadUrl) {
        entry.latestThreadUrl = threadUrl;
      }
    }
  }

  const groups = [];
  for (const bucket of groupBuckets.values()) {
    const allSenders = Array.from(bucket.senderMap.values());
    allSenders.sort((a, b) => {
      if (b.messageCount !== a.messageCount) return b.messageCount - a.messageCount;
      const da = a.latestDate ? String(a.latestDate) : '';
      const db = b.latestDate ? String(b.latestDate) : '';
      return db < da ? -1 : db > da ? 1 : 0;
    });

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
