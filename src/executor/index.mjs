/**
 * Neon Inbox Zero — Safe Unsubscribe Executor
 * Builds pure dry-run manifests from classified inbox results and executes
 * RFC 8058 one-click POST unsubscribes ONLY behind an explicit approval gate.
 * Every failure or non-automatable sender routes to `manualUnsubscribeQueue[]`.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const DEFAULT_TIMEOUT_MS = 10_000;
const PROTECTED_CATEGORIES = new Set([
  'fyi_automated',
  'actionable_todo',
  'protected_keep',
  'needs_review',
]);
const PROTECTED_METHODS = new Set(['protected_keep', 'vip_protected', 'never']);

/**
 * Extracts an email address from a From header like `"Deals <offers@shop.example>"`.
 * @param {unknown} rawFrom
 * @returns {string}
 */
function extractEmailAddress(rawFrom) {
  const text = String(rawFrom ?? '').trim();
  const angleMatch = text.match(/<([^>]+)>/);
  const candidate = angleMatch ? angleMatch[1] : text;
  const emailMatch = candidate.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  return emailMatch ? emailMatch[0].toLowerCase() : '';
}

/**
 * Extracts a lowercase domain from an email address, sender string, or URL.
 * @param {unknown} value
 * @returns {string}
 */
function extractDomain(value) {
  const str = String(value ?? '').trim();
  if (!str) return '';
  const email = extractEmailAddress(str);
  if (email && email.includes('@')) {
    return email.split('@')[1].toLowerCase();
  }
  try {
    const parsed = new URL(str);
    return parsed.hostname.toLowerCase();
  } catch {
    return str.toLowerCase().replace(/^@/, '');
  }
}

function normalizeGuardProfile(profile = {}) {
  const safe = profile && typeof profile === 'object' ? profile : {};
  const vipSenders = new Set();
  if (Array.isArray(safe.vipSenders)) {
    for (let i = 0; i < safe.vipSenders.length; i += 1) {
      const v = String(safe.vipSenders[i] ?? '').trim().toLowerCase();
      if (v) vipSenders.add(v);
    }
  }
  const vipDomains = [];
  if (Array.isArray(safe.vipDomains)) {
    for (let i = 0; i < safe.vipDomains.length; i += 1) {
      const v = String(safe.vipDomains[i] ?? '').trim().toLowerCase().replace(/^@/, '');
      if (v) vipDomains.push(v);
    }
  }
  const whitelistDomains = [];
  if (Array.isArray(safe.whitelistDomains)) {
    for (let i = 0; i < safe.whitelistDomains.length; i += 1) {
      const v = String(safe.whitelistDomains[i] ?? '').trim().toLowerCase().replace(/^@/, '');
      if (v) whitelistDomains.push(v);
    }
  }
  const keepCategories = new Set();
  if (Array.isArray(safe.keepCategories)) {
    for (let i = 0; i < safe.keepCategories.length; i += 1) {
      const v = String(safe.keepCategories[i] ?? '').trim().toLowerCase();
      if (v) keepCategories.add(v);
    }
  }
  return { vipSenders, vipDomains, whitelistDomains, keepCategories };
}

function domainMatchesNormalized(domain, list) {
  if (!domain || list.length === 0) return false;
  for (let i = 0; i < list.length; i += 1) {
    const target = list[i];
    if (domain === target || domain.endsWith(`.${target}`)) return true;
  }
  return false;
}

function isProtectedItemNormalized(item, guards) {
  if (!item || typeof item !== 'object') return false;
  if (item.protected === true) return true;
  const rawCat = item.category;
  const category = typeof rawCat === 'string' ? rawCat.toLowerCase() : '';
  const rawMethod = item.method || item.unsubscribeMethod || item.unsubscribe?.method || '';
  const method = typeof rawMethod === 'string' ? rawMethod.toLowerCase() : '';
  if (PROTECTED_CATEGORIES.has(category) || PROTECTED_METHODS.has(method)) {
    return true;
  }

  const rawEmail = item.senderEmail || item.email;
  const email =
    typeof rawEmail === 'string' && rawEmail.includes('@')
      ? rawEmail.trim().toLowerCase()
      : extractEmailAddress(item.sender || item.from || rawEmail);
  const rawDomain = item.domain || item.senderDomain;
  const domain =
    typeof rawDomain === 'string' && rawDomain
      ? rawDomain.toLowerCase()
      : email
        ? email.slice(email.indexOf('@') + 1)
        : '';

  if (email && guards.vipSenders.size > 0 && guards.vipSenders.has(email)) return true;
  if (domainMatchesNormalized(domain, guards.vipDomains) || domainMatchesNormalized(domain, guards.whitelistDomains)) {
    return true;
  }

  if (item.keepCategory && guards.keepCategories.size > 0) {
    if (guards.keepCategories.has(String(item.keepCategory).toLowerCase())) return true;
  }

  return false;
}

function isProtectedItem(item, profile = {}) {
  return isProtectedItemNormalized(item, normalizeGuardProfile(profile));
}

const SAFE_URL_CACHE = new Map();
const MAX_SAFE_URL_CACHE = 4096;

/**
 * Validates an unsubscribe target URL.
 * Permits `https:`, `mailto:`, and loopback `http://` (`127.0.0.1`, `localhost`, `[::1]`).
 * Rejects `javascript:`, `data:`, external `http://`, and malformed URLs.
 * @param {unknown} rawUrl
 * @returns {{ valid: boolean, url: string | null, protocol: string | null, isLoopback?: boolean, reason?: string }}
 */
export function parseSafeUnsubscribeUrl(rawUrl) {
  if (typeof rawUrl !== 'string') {
    return { valid: false, url: null, protocol: null, reason: 'Missing unsubscribe URL' };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: false, url: null, protocol: null, reason: 'Missing unsubscribe URL' };
  }
  const cached = SAFE_URL_CACHE.get(trimmed);
  if (cached !== undefined) return cached;

  let res;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    res = { valid: false, url: null, protocol: null, reason: 'Malformed unsubscribe URL' };
    if (SAFE_URL_CACHE.size < MAX_SAFE_URL_CACHE) SAFE_URL_CACHE.set(trimmed, res);
    return res;
  }

  if (parsed.protocol === 'https:') {
    res = { valid: true, url: parsed.href, protocol: 'https:', isLoopback: false };
  } else if (parsed.protocol === 'http:') {
    const host = parsed.hostname.toLowerCase();
    if (host === '127.0.0.1' || host === 'localhost' || host === '[::1]') {
      res = { valid: true, url: parsed.href, protocol: 'http:', isLoopback: true };
    } else {
      res = {
        valid: false,
        url: null,
        protocol: 'http:',
        reason: 'Insecure http:// unsubscribe URL rejected (HTTPS required)',
      };
    }
  } else if (parsed.protocol === 'mailto:') {
    res = { valid: true, url: parsed.href, protocol: 'mailto:', isLoopback: false };
  } else {
    res = {
      valid: false,
      url: null,
      protocol: parsed.protocol,
      reason: `Unsafe URL scheme "${parsed.protocol}" rejected`,
    };
  }

  if (SAFE_URL_CACHE.size >= MAX_SAFE_URL_CACHE) SAFE_URL_CACHE.clear();
  SAFE_URL_CACHE.set(trimmed, res);
  return res;
}

function pickRawUrlForItem(item, preferredProtocol = 'any') {
  const unsub = item.unsubscribe && typeof item.unsubscribe === 'object' ? item.unsubscribe : {};
  const httpsCandidate =
    item.unsubscribeUrl ||
    item.preferredHttpsUrl ||
    item.httpsUrl ||
    unsub.preferredHttpsUrl ||
    (Array.isArray(unsub.httpsUrls) ? unsub.httpsUrls[0] : null) ||
    item.url ||
    null;
  const mailtoCandidate =
    item.preferredMailtoUrl ||
    item.mailtoUrl ||
    unsub.preferredMailtoUrl ||
    (Array.isArray(unsub.mailtoUrls) ? unsub.mailtoUrls[0] : null) ||
    null;

  if (preferredProtocol === 'https') return httpsCandidate;
  if (preferredProtocol === 'mailto') return mailtoCandidate || httpsCandidate;
  return httpsCandidate || mailtoCandidate;
}

function defaultFailureReason(method, urlCheck) {
  if (urlCheck && !urlCheck.valid && urlCheck.reason && urlCheck.reason !== 'Missing unsubscribe URL') {
    return urlCheck.reason;
  }
  if (method === 'web_form') return 'Requires web preference form confirmation';
  if (method === 'mailto') return 'Mailto unsubscribe requires manual email send';
  if (method === 'none') return 'No List-Unsubscribe header found (manual block or filter recommended)';
  return 'Missing RFC 8058 one-click unsubscribe header';
}

function normalizeCandidateBase(item, idx, fallbackPrefix = 'item') {
  const sender = String(item.sender || item.from || item.email || item.senderEmail || 'Unknown sender');
  const domain = String(item.domain || extractDomain(sender) || extractDomain(pickRawUrlForItem(item)) || 'unknown');
  const messageIds = Array.isArray(item.messageIds)
    ? item.messageIds.map(String)
    : item.messageId
      ? [String(item.messageId)]
      : item.id && String(item.id).startsWith('msg_')
        ? [String(item.id)]
        : [];
  const messageCount = Number.isFinite(item.messageCount)
    ? item.messageCount
    : Number.isFinite(item.count)
      ? item.count
      : messageIds.length > 0
        ? messageIds.length
        : 1;
  const sampleSubject = String(
    item.sampleSubject ||
      item.subject ||
      (Array.isArray(item.subjects) ? item.subjects[0] : '') ||
      ''
  );
  const method = String(item.method || item.unsubscribeMethod || item.unsubscribe?.method || 'none').toLowerCase();
  const id = String(item.id || item.senderKey || `${fallbackPrefix}_${domain}_${idx + 1}`);

  const mailtoUrl = pickRawUrlForItem(item, 'mailto');
  const safeMailto = mailtoUrl && String(mailtoUrl).toLowerCase().startsWith('mailto:') ? String(mailtoUrl) : null;

  return {
    id,
    sender,
    domain,
    messageCount,
    messageIds,
    method,
    category: String(item.category || 'sales_promo'),
    sampleSubject,
    mailtoUrl: safeMailto,
    gmailUrl:
      typeof item.gmailUrl === 'string' && item.gmailUrl
        ? item.gmailUrl
        : domain && domain !== 'unknown'
          ? `https://mail.google.com/mail/u/0/#search/${encodeURIComponent(`in:inbox from:@${domain}`)}`
          : null,
  };
}

function toManualQueueEntry(base, unsubscribeUrl, failureReason, status = 'pending') {
  const safeStatus = ['pending', 'done', 'whitelisted', 'block_requested'].includes(status)
    ? status
    : 'pending';
  return {
    id: base.id,
    sender: base.sender,
    domain: base.domain,
    messageCount: base.messageCount,
    unsubscribeUrl: unsubscribeUrl ?? null,
    mailtoUrl: base.mailtoUrl ?? null,
    gmailUrl: base.gmailUrl ?? null,
    method: base.method,
    failureReason: String(failureReason || 'Requires manual confirmation'),
    status: safeStatus,
    sampleSubject: base.sampleSubject,
  };
}

function normalizeTodoItem(todo, idx) {
  const item = todo && typeof todo === 'object' ? todo : {};
  const rawUrl = item.threadUrl || item.url;
  const safeUrl = rawUrl ? parseSafeUnsubscribeUrl(rawUrl) : null;
  const rawStatus = typeof item.status === 'string' ? item.status.toLowerCase() : '';
  const status = rawStatus === 'done' || rawStatus === 'snoozed' ? rawStatus : 'open';
  const from = typeof item.from === 'string' ? item.from : typeof item.sender === 'string' ? item.sender : String(item.from || item.sender || '');
  const domain = typeof item.domain === 'string' && item.domain ? item.domain : extractDomain(from);
  return {
    id: item.id ? String(item.id) : item.threadId ? String(item.threadId) : `todo_${idx + 1}`,
    threadId: item.threadId ? String(item.threadId) : undefined,
    subject: typeof item.subject === 'string' && item.subject ? item.subject : String(item.title || 'Action required'),
    from,
    domain,
    priority: typeof item.priority === 'string' && item.priority ? item.priority : 'P2',
    action: String(item.action || item.nextAction || item.snippet || ''),
    status,
    date: item.date ? String(item.date) : undefined,
    threadUrl: safeUrl && safeUrl.valid && (safeUrl.protocol === 'https:' || safeUrl.isLoopback) ? safeUrl.url : undefined,
  };
}

/**
 * Pure dry-run manifest builder. Never mutates inputs, makes zero network calls,
 * and emits `approved: false` so nothing executes without explicit consent.
 * @param {object} [classifiedResult]
 * @param {object} [profile]
 * @returns {object}
 */
export function buildDryRunManifest(classifiedResult = {}, profile = {}) {
  const result = classifiedResult && typeof classifiedResult === 'object' ? classifiedResult : {};
  const safeProfile = profile && typeof profile === 'object' ? profile : {};
  const aggressiveness = String(safeProfile.aggressiveness || 'ruthless').toLowerCase();

  let rawAuto = Array.isArray(result.autoCandidates)
    ? result.autoCandidates
    : Array.isArray(result.autoUnsubscribe)
      ? result.autoUnsubscribe
      : [];
  let rawManual = Array.isArray(result.manualCandidates)
    ? result.manualCandidates
    : Array.isArray(result.manualUnsubscribeQueue)
      ? result.manualUnsubscribeQueue
      : [];
  let rawTodos = Array.isArray(result.todos) ? result.todos : [];

  if (rawAuto.length === 0 && rawManual.length === 0 && Array.isArray(result.classified)) {
    rawAuto = [];
    rawManual = [];
    for (const entry of result.classified) {
      if (!entry || typeof entry !== 'object') continue;
      const cat = String(entry.category || '').toLowerCase();
      const meth = String(entry.method || entry.unsubscribeMethod || entry.unsubscribe?.method || 'none').toLowerCase();
      if (cat === 'actionable_todo' || entry.todo === true) {
        if (rawTodos.length === 0) rawTodos = [...rawTodos, entry];
        continue;
      }
      if (cat === 'sales_promo' || cat === 'cold_sales' || cat === 'newsletter') {
        if (meth === 'rfc8058') rawAuto.push(entry);
        else rawManual.push(entry);
      }
    }
  }

  const guards = normalizeGuardProfile(safeProfile);
  const autoUnsubscribe = [];
  const manualMap = new Map();
  let protectedSkipped = 0;

  for (let idx = 0; idx < rawAuto.length; idx += 1) {
    const raw = rawAuto[idx];
    if (!raw || typeof raw !== 'object') continue;
    if (isProtectedItemNormalized(raw, guards)) {
      protectedSkipped += 1;
      continue;
    }

    const base = normalizeCandidateBase(raw, idx, 'auto');
    const rawUrl = pickRawUrlForItem(raw, base.method === 'mailto' ? 'mailto' : 'https');
    const urlCheck = parseSafeUnsubscribeUrl(rawUrl);
    const safeClickUrl = urlCheck.valid ? urlCheck.url : null;

    if (aggressiveness === 'review_first') {
      manualMap.set(
        base.id,
        toManualQueueEntry(base, safeClickUrl, 'Review-first policy requires manual approval')
      );
      continue;
    }

    const isNewsletter =
      raw.isNewsletter === true ||
      String(raw.category || '').toLowerCase() === 'newsletter' ||
      String(raw.subcategory || '').toLowerCase() === 'newsletter';
    if (aggressiveness === 'balanced' && isNewsletter) {
      manualMap.set(
        base.id,
        toManualQueueEntry(base, safeClickUrl, 'Balanced policy holds newsletters for manual approval')
      );
      continue;
    }

    if (base.method !== 'rfc8058') {
      manualMap.set(base.id, toManualQueueEntry(base, safeClickUrl, defaultFailureReason(base.method, urlCheck)));
      continue;
    }

    if (!urlCheck.valid || (urlCheck.protocol !== 'https:' && !urlCheck.isLoopback)) {
      manualMap.set(
        base.id,
        toManualQueueEntry(base, null, urlCheck.reason || 'Missing valid HTTPS List-Unsubscribe URL')
      );
      continue;
    }

    autoUnsubscribe.push({
      id: base.id,
      sender: base.sender,
      domain: base.domain,
      messageCount: base.messageCount,
      messageIds: [...base.messageIds],
      unsubscribeUrl: urlCheck.url,
      mailtoUrl: base.mailtoUrl ?? null,
      gmailUrl: base.gmailUrl ?? null,
      method: 'rfc8058',
      category: base.category,
      sampleSubject: base.sampleSubject,
    });
  }

  for (let idx = 0; idx < rawManual.length; idx += 1) {
    const raw = rawManual[idx];
    if (!raw || typeof raw !== 'object') continue;
    if (isProtectedItemNormalized(raw, guards)) {
      protectedSkipped += 1;
      continue;
    }

    const base = normalizeCandidateBase(raw, idx, 'manual');
    if (manualMap.has(base.id)) continue;

    const rawUrl = pickRawUrlForItem(raw, base.method === 'mailto' ? 'mailto' : 'any');
    const urlCheck = parseSafeUnsubscribeUrl(rawUrl);
    const safeUrl = urlCheck.valid ? urlCheck.url : null;
    const reason = raw.failureReason || raw.reason || defaultFailureReason(base.method, urlCheck);
    manualMap.set(base.id, toManualQueueEntry(base, safeUrl, reason, raw.status || 'pending'));
  }

  const manualUnsubscribeQueue = Array.from(manualMap.values());
  const todos = rawTodos.map(normalizeTodoItem);

  let archiveIds = [];
  if (String(safeProfile.archiveBehavior || 'archive_after_confirm').toLowerCase() !== 'label_only') {
    if (Array.isArray(result.archiveIds)) {
      archiveIds = [...new Set(result.archiveIds.map(String).filter(Boolean))];
    } else {
      const idSet = new Set();
      for (let i = 0; i < autoUnsubscribe.length; i += 1) {
        const mids = autoUnsubscribe[i].messageIds;
        for (let j = 0; j < mids.length; j += 1) idSet.add(mids[j]);
      }
      if (Array.isArray(result.classified)) {
        const classifiedList = result.classified;
        for (let i = 0; i < classifiedList.length; i += 1) {
          const msg = classifiedList[i];
          if (msg && msg.category === 'fyi_automated' && !msg.protected && !isProtectedItemNormalized(msg, guards) && msg.id) {
            idSet.add(String(msg.id));
          }
        }
      }
      archiveIds = Array.from(idSet);
    }
  }

  const baseStats = result.stats && typeof result.stats === 'object' ? { ...result.stats } : {};
  const protectedCount =
    (Number.isFinite(baseStats.protectedCount)
      ? baseStats.protectedCount
      : Array.isArray(result.protectedItems)
        ? result.protectedItems.length
        : 0) + protectedSkipped;

  const stats = {
    ...baseStats,
    totalScanned: Number.isFinite(baseStats.totalScanned)
      ? baseStats.totalScanned
      : Array.isArray(result.classified)
        ? result.classified.length
        : autoUnsubscribe.length + manualUnsubscribeQueue.length + todos.length + protectedCount,
    autoEligibleCount: autoUnsubscribe.length,
    manualQueueCount: manualUnsubscribeQueue.length,
    protectedCount,
    todoCount: todos.length,
    archiveCount: archiveIds.length,
  };

  const manifest = {
    manifestId: `manifest_${crypto.randomUUID()}`,
    createdAt: new Date().toISOString(),
    approved: false,
    autoUnsubscribe,
    manualUnsubscribeQueue,
    archiveIds,
    todos,
    stats,
  };

  if (safeProfile.dryRunOnly === true || result.dryRunOnly === true) {
    manifest.dryRunOnly = true;
  }

  return manifest;
}

/**
 * Inspects a 2xx response body/content-type for HTML preference centers,
 * confirmation forms, login walls, or CAPTCHAs.
 * @param {string} contentType
 * @param {string} bodyText
 * @returns {string | null} Failure reason if interactive HTML wall detected, else null.
 */
function detectHtmlInteractiveFailure(contentType, bodyText) {
  const body = String(bodyText ?? '');
  const looksLikeHtml =
    contentType.includes('text/html') ||
    contentType.includes('application/xhtml+xml') ||
    /^\s*(?:<!doctype\s+html|<html\b)/i.test(body);

  if (!looksLikeHtml || !body.trim()) return null;

  if (/(?:g-recaptcha|hcaptcha|cf-turnstile|turnstile|captcha|verify you are human)/i.test(body)) {
    return 'HTML CAPTCHA / human verification detected in response';
  }
  if (/(?:sign[\s-]?in|log[\s-]?in|login required|authentication required|password)/i.test(body)) {
    return 'HTML login wall detected in response';
  }
  if (
    /<form\b|<input\b|preference[\s-]?center|manage (?:your )?(?:email )?(?:preferences|subscriptions)|email preferences|confirm(?:ation)? (?:required|form|unsubscribe)|click (?:here|below) to unsubscribe|please select/i.test(
      body
    )
  ) {
    return 'HTML preference center or confirmation form detected';
  }

  return null;
}

function appendLedgerEntries(ledgerPath, entries) {
  if (!ledgerPath || entries.length === 0) return;
  const resolved = path.resolve(ledgerPath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const payload = entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n';
  fs.appendFileSync(resolved, payload, 'utf8');
}

/**
 * Executes an approved unsubscribe manifest.
 *
 * HARD SAFETY GATE:
 * - Throws unless `options.approved === true`.
 * - Throws if `manifest.dryRunOnly === true`.
 *
 * @param {object} manifest
 * @param {{
 *   approved?: boolean,
 *   fetchImpl?: typeof globalThis.fetch,
 *   ledgerPath?: string,
 *   timeoutMs?: number,
 *   allowMailto?: boolean,
 *   sendMailto?: (item: object) => Promise<void>
 * }} [options]
 * @returns {Promise<{
 *   autoUnsubscribed: object[],
 *   manualUnsubscribeQueue: object[],
 *   todos: object[],
 *   archiveManifest: string[],
 *   stats: object
 * }>}
 */
export async function executeApprovedManifest(manifest, options = {}) {
  if (!manifest || typeof manifest !== 'object') {
    throw new Error('executeApprovedManifest requires a valid manifest object.');
  }
  if (manifest.dryRunOnly === true) {
    throw new Error('Safety gate: manifest is marked dryRunOnly and cannot be executed.');
  }
  if (!options || options.approved !== true) {
    throw new Error(
      'Safety gate: explicit approval (options.approved === true) is required before executing unsubscribes.'
    );
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new Error('No fetch implementation available for RFC 8058 execution.');
  }

  const timeoutMs =
    Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_TIMEOUT_MS;

  const autoUnsubscribed = [];
  const manualQueueMap = new Map();
  const ledgerEntries = [];
  let autoFailedCount = 0;

  if (Array.isArray(manifest.manualUnsubscribeQueue)) {
    manifest.manualUnsubscribeQueue.forEach((raw, idx) => {
      if (!raw || typeof raw !== 'object') return;
      const base = normalizeCandidateBase(raw, idx, 'manual');
      const urlCheck = parseSafeUnsubscribeUrl(raw.unsubscribeUrl);
      const safeUrl = urlCheck.valid ? urlCheck.url : null;
      manualQueueMap.set(
        base.id,
        toManualQueueEntry(
          base,
          safeUrl,
          raw.failureReason || defaultFailureReason(base.method, urlCheck),
          raw.status || 'pending'
        )
      );
    });
  }

  const routeToManual = (base, rawUrl, failureReason) => {
    autoFailedCount += 1;
    const urlCheck = parseSafeUnsubscribeUrl(rawUrl);
    const safeUrl = urlCheck.valid ? urlCheck.url : null;
    const entry = toManualQueueEntry(base, safeUrl, failureReason, 'pending');
    manualQueueMap.set(base.id, entry);
    ledgerEntries.push({
      timestamp: new Date().toISOString(),
      type: 'manual_fallback',
      manifestId: manifest.manifestId || null,
      ...entry,
    });
  };

  const candidates = Array.isArray(manifest.autoUnsubscribe) ? manifest.autoUnsubscribe : [];

  for (let idx = 0; idx < candidates.length; idx += 1) {
    const raw = candidates[idx];
    if (!raw || typeof raw !== 'object') continue;

    const base = normalizeCandidateBase(raw, idx, 'auto');
    const rawTarget = pickRawUrlForItem(raw, base.method === 'mailto' ? 'mailto' : 'https');

    if (base.method === 'web_form') {
      routeToManual(base, rawTarget, 'Web preference form requires manual confirmation');
      continue;
    }

    if (base.method === 'mailto') {
      if (options.allowMailto === true && typeof options.sendMailto === 'function') {
        const mailtoCheck = parseSafeUnsubscribeUrl(rawTarget);
        if (!mailtoCheck.valid || mailtoCheck.protocol !== 'mailto:') {
          routeToManual(base, null, mailtoCheck.reason || 'Invalid mailto unsubscribe target');
          continue;
        }
        try {
          await options.sendMailto({ ...base, unsubscribeUrl: mailtoCheck.url });
          const executedAt = new Date().toISOString();
          const record = {
            id: base.id,
            sender: base.sender,
            domain: base.domain,
            messageCount: base.messageCount,
            unsubscribeUrl: mailtoCheck.url,
            method: 'mailto',
            status: 'unsubscribed',
            sampleSubject: base.sampleSubject,
            executedAt,
          };
          autoUnsubscribed.push(record);
          ledgerEntries.push({
            timestamp: executedAt,
            type: 'auto_unsubscribe',
            manifestId: manifest.manifestId || null,
            ...record,
          });
        } catch (err) {
          routeToManual(base, mailtoCheck.url, `Mailto send failed: ${err?.message || String(err)}`);
        }
      } else {
        routeToManual(base, rawTarget, 'Mailto unsubscribe requires manual email send permission');
      }
      continue;
    }

    if (base.method !== 'rfc8058') {
      routeToManual(base, rawTarget, 'Missing RFC 8058 one-click unsubscribe header');
      continue;
    }

    const urlCheck = parseSafeUnsubscribeUrl(rawTarget);
    if (!urlCheck.valid || (urlCheck.protocol !== 'https:' && !urlCheck.isLoopback)) {
      routeToManual(base, null, urlCheck.reason || 'Missing valid HTTPS unsubscribe URL');
      continue;
    }

    try {
      const response = await fetchImpl(urlCheck.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: 'List-Unsubscribe=One-Click',
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });

      if ((response.status >= 300 && response.status < 400) || response.type === 'opaqueredirect') {
        const location = response.headers?.get?.('location') || '';
        const redirectCheck = location ? parseSafeUnsubscribeUrl(location) : { valid: false };
        const fallbackUrl =
          redirectCheck.valid && (redirectCheck.protocol === 'https:' || redirectCheck.isLoopback)
            ? redirectCheck.url
            : urlCheck.url;
        const locNote = location ? ` to ${location}` : '';
        routeToManual(
          base,
          fallbackUrl,
          `HTTP ${response.status} redirect${locNote} requires manual confirmation`
        );
        continue;
      }

      if (response.status < 200 || response.status >= 300) {
        const statusText = response.statusText ? ` ${response.statusText}` : '';
        routeToManual(base, urlCheck.url, `HTTP ${response.status}${statusText} error`);
        continue;
      }

      const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase();
      let bodyText = '';
      if (typeof response.text === 'function') {
        try {
          bodyText = await response.text();
        } catch {
          bodyText = '';
        }
      }

      const htmlFailure = detectHtmlInteractiveFailure(contentType, bodyText);
      if (htmlFailure) {
        routeToManual(base, urlCheck.url, htmlFailure);
        continue;
      }

      const executedAt = new Date().toISOString();
      const record = {
        id: base.id,
        sender: base.sender,
        domain: base.domain,
        messageCount: base.messageCount,
        unsubscribeUrl: urlCheck.url,
        method: 'rfc8058',
        httpStatus: response.status,
        status: 'unsubscribed',
        sampleSubject: base.sampleSubject,
        executedAt,
      };
      autoUnsubscribed.push(record);
      ledgerEntries.push({
        timestamp: executedAt,
        type: 'auto_unsubscribe',
        manifestId: manifest.manifestId || null,
        ...record,
      });
    } catch (err) {
      const msg = err?.message || String(err);
      const isTimeout =
        err?.name === 'TimeoutError' ||
        err?.name === 'AbortError' ||
        /timed out|timeout|aborted/i.test(msg);
      const reason = isTimeout
        ? `Request timed out after ${timeoutMs}ms`
        : `Network error: ${msg}`;
      routeToManual(base, urlCheck.url, reason);
    }
  }

  const manualUnsubscribeQueue = Array.from(manualQueueMap.values());
  const todos = Array.isArray(manifest.todos) ? manifest.todos.map(normalizeTodoItem) : [];
  const archiveManifest = Array.isArray(manifest.archiveManifest)
    ? manifest.archiveManifest.map((item) => (typeof item === 'object' && item !== null ? { ...item } : String(item)))
    : Array.isArray(manifest.archiveIds)
      ? manifest.archiveIds.map(String)
      : [];

  const executedAt = new Date().toISOString();
  const baseStats = manifest.stats && typeof manifest.stats === 'object' ? { ...manifest.stats } : {};
  const stats = {
    ...baseStats,
    totalScanned: Number.isFinite(baseStats.totalScanned)
      ? baseStats.totalScanned
      : autoUnsubscribed.length + manualUnsubscribeQueue.length + todos.length,
    autoUnsubscribedCount: autoUnsubscribed.length,
    autoFailedCount,
    manualQueueCount: manualUnsubscribeQueue.filter((item) => item.status === 'pending').length,
    todoCount: todos.length,
    archiveCount: archiveManifest.length,
    executedAt,
  };

  ledgerEntries.push({
    timestamp: executedAt,
    type: 'sync_run',
    manifestId: manifest.manifestId || null,
    autoUnsubscribedCount: autoUnsubscribed.length,
    autoFailedCount,
    manualQueueCount: manualUnsubscribeQueue.length,
    todoCount: todos.length,
    archiveCount: archiveManifest.length,
  });

  appendLedgerEntries(options.ledgerPath, ledgerEntries);

  return {
    autoUnsubscribed,
    manualUnsubscribeQueue,
    todos,
    archiveManifest,
    stats,
  };
}
