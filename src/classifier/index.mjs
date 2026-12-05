import { parseListUnsubscribeHeaders } from "./headers.mjs";
import { buildEmailGroups, buildGmailSenderSearchUrl, buildGmailThreadUrl } from "./groups.mjs";

export { parseListUnsubscribeHeaders, buildEmailGroups, buildGmailSenderSearchUrl, buildGmailThreadUrl };

export const DEFAULT_KEEP_CATEGORIES = ["receipts", "travel", "security", "banking"];

const PRIORITY_RANK = { P0: 0, P1: 1, P2: 2 };

// --- Regex patterns for deterministic classification ---

const EXPLICIT_NO_ACTION_RE =
  /\b(no action (?:is )?(?:needed|required)|no reply (?:is )?(?:needed|required)|for your records(?: only)?|do not reply to this email|this is an automated (?:message|notification))\b/i;

const DIRECT_REQUEST_RE =
  /\b(can you|could you|would you|will you|please (?:review|confirm|approve|sign|check|send|reply|share|update|complete|verify|let me know)|need your (?:sign-off|approval|review|feedback|input|confirmation|signature)|sign-?off|let me know|waiting on you|blocked on you|action required|action needed|rsvp|take a look|check itinerary|your feedback|confirm (?:the|your|if|whether|timing|launch))\b/i;

const DEADLINE_URGENT_RE =
  /\b(today|tonight|asap|urgent(?:ly)?|immediately|right away|by \d{1,2}(?::\d{2})?\s?(?:am|pm)|before \d{1,2}(?::\d{2})?\s?(?:am|pm)|by eod|end of day|overdue|expires today|sign-?off\b.*\bby\b|production down|outage|suspicious sign-?in|unauthorized login)\b/i;

const DEADLINE_NEAR_TERM_RE =
  /\b(this week|tomorrow|this afternoon|next week|monday|tuesday|wednesday|thursday|friday|saturday|sunday|by (?:mon|tue|wed|thu|fri)|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)\s+\d{1,2})\b/i;

const LOW_URGENCY_RE =
  /\b(no rush|whenever you have a chance|when you get a chance|not urgent|low priority|next month|next quarter|eventually)\b/i;

const PROMO_COPY_RE =
  /(\b\d+%\s*off\b|\bflash sale\b|\bends tonight\b|\bpromo code\b|\bdiscount code\b|\bwith code\s+[a-z0-9_-]+\b|\blimited[- ]time\b|\bshop now\b|\bmember deals?\b|\bseasonal markdowns?\b|\bclearance\b|\bfree shipping\b|\bspecial offer\b|\bexclusive offer\b|\bblack friday\b|\bcyber monday\b|\bunlock \d+x\b|\benterprise plan\b|\bupgrade your\b|\bbook a (?:\d+[- ]min(?:ute)? )?demo\b|\bstart (?:your )?free trial\b|\bswitch to \w+\b|\bsave \$\d+\b|\bweekly deals?\b|\bbuy now\b|\bclaim your discount\b)/i;

const MARKETING_LOCALPART_RE =
  /^(offers|deals|marketing|promo|promotions|newsletter|newsletters|digest|sales|growth|campaign|campaigns|store|shop|events|webinars)$/i;

const AUTOMATED_LOCALPART_RE =
  /^(noreply|no-reply|donotreply|do-not-reply|notifications?|alerts?|receipts?|billing|invoice|invoices|shipping|tracking|updates?|mailer-daemon|system|security|accounts?)$/i;

// Cold sales (1:1 SDR outreach) signal groups
const COLD_BUMP_RE =
  /\b(bumping this|bubbling this up|top of your inbox|circling back|just following up|following up on my (?:last|previous)|permission to close|closing the loop|did you get a chance to (?:see|read)|wanted to float this|last time i(?:'ll| will) reach out)\b/i;

const COLD_MEETING_RE =
  /\b(quick (?:\d+[- ]min(?:ute)? )?(?:chat|call|sync)|(?:\d+[- ]min(?:ute)? )(?:chat|call|intro call)|book a demo|schedule a demo|worth a quick|worth a chat|open to a quick|hop on a quick|grab \d+ min|calendly\.com\/|cal\.com\/|hubspot\.com\/meetings|chilipiper)\b/i;

const COLD_OPENER_RE =
  /\b(quick question about|reaching out because|noticed your team|saw you'?re|we help (?:teams|companies)|i help (?:teams|companies)|wanted to introduce|right person to (?:talk|speak) to|who handles)\b/i;

const COLD_SDR_PROP_RE =
  /\b(sdr|bdr|outbound|pipeline|roi|lead gen|conversion rate|cutting .* costs|cut costs|save \d+%|boost revenue|q[1-4] roadmap|case study|competitors|scale your|automated outreach|quota|prospecting)\b/i;

const COLD_INFORMAL_OPTOUT_RE =
  /\b(reply ["']?stop["']?|opt[- ]out|prefer i stop|not interested\? let me know|stop emailing)\b/i;

// Newsletter (informational vs selling)
const NEWSLETTER_RE =
  /\b(newsletter|digest|weekly roundup|issue #\d+|edition #\d+|substack|dispatch|morning brief)\b/i;

// Keep-category detectors (with anti-promo guards)
const RECEIPT_RE =
  /\b(your receipt|receipt from|receipt #|invoice #|tax invoice|payment receipt|payment received|payment confirmation|order confirmation|order #\d+|amount paid|billing statement|refund processed|subscription renewed|charged \$\d+)\b/i;

const TRAVEL_CONFIRMED_RE =
  /\b(itinerary|boarding pass|flight confirmation|booking confirmation|confirmation code|e-?ticket|pnr|check-?in is open|hotel reservation|rental car confirmation|flights? booked|departure gate|terminal \d+)\b/i;

const TRAVEL_PROMO_GUARD_RE =
  /\b(flight deals?|hotel deals?|save \d+%|% off|book now|vacation package|flash sale)\b/i;

const SECURITY_RE =
  /\b(verification code|one-time password|\botp\b|\b2fa\b|two-factor|security alert|new sign-?in|new login|password reset|reset your password|suspicious sign-?in|login attempt|magic link|passkey|\bmfa\b|recovery code|confirm your email)\b/i;

const BANKING_RE =
  /\b(bank statement|account statement|direct deposit|wire transfer|ach transfer|credit card statement|\b1099\b|\bw-?2\b|tax document|tax return|balance alert|fraud alert|transaction alert|autopay|checking account|savings account|payment due)\b/i;

const FYI_COPY_RE =
  /\b(receipt|invoice|amount paid|order confirmation|has shipped|out for delivery|delivered|tracking number|statement ready|build (?:passed|succeeded|failed)|deployment complete|automated report|weekly summary|no action (?:needed|required)|for your records)\b/i;

const SENDER_INFO_CACHE = new Map();
const MAX_SENDER_CACHE_SIZE = 4096;
const EMPTY_SENDER = Object.freeze({ raw: "", displayName: "", email: "", localPart: "", domain: "" });

/**
 * Extracts normalized display name, email, local-part, and domain from a From header string.
 * @param {string} fromRaw
 * @returns {{ raw: string, displayName: string, email: string, localPart: string, domain: string }}
 */
export function extractSenderInfo(fromRaw) {
  if (typeof fromRaw !== "string") return EMPTY_SENDER;
  const raw = fromRaw.trim();
  if (!raw) return EMPTY_SENDER;

  const cached = SENDER_INFO_CACHE.get(raw);
  if (cached !== undefined) return cached;

  let displayName = "";
  let email = "";

  const ltIdx = raw.indexOf("<");
  const gtIdx = ltIdx !== -1 ? raw.indexOf(">", ltIdx + 1) : -1;
  if (ltIdx !== -1 && gtIdx > ltIdx + 2) {
    const inside = raw.slice(ltIdx + 1, gtIdx).trim();
    if (inside.indexOf("@") > 0 && !/\s/.test(inside)) {
      email = inside.toLowerCase();
      displayName = raw.slice(0, ltIdx).replace(/^["'\s]+|["'\s]+$/g, "").trim();
    }
  }

  if (!email) {
    const bareMatch = raw.match(/([^\s<>@,;:"']+@[^\s<>@,;:"']+)/);
    if (bareMatch) {
      email = bareMatch[1].trim().toLowerCase();
      displayName = raw.replace(bareMatch[0], "").replace(/^["'\s]+|["'\s]+$/g, "").trim();
    }
  }

  const atIdx = email.indexOf("@");
  const localPart = atIdx > 0 ? email.slice(0, atIdx) : "";
  const domain = atIdx > 0 ? email.slice(atIdx + 1) : "";

  const result = { raw, displayName, email, localPart, domain };
  if (SENDER_INFO_CACHE.size >= MAX_SENDER_CACHE_SIZE) {
    SENDER_INFO_CACHE.clear();
  }
  SENDER_INFO_CACHE.set(raw, result);
  return result;
}

function normalizeDomain(d) {
  return String(d || "").trim().toLowerCase().replace(/^@+/, "");
}

function domainMatches(senderDomain, allowedSet) {
  if (!senderDomain || allowedSet.size === 0) return false;
  if (allowedSet.has(senderDomain)) return true;
  for (const allowed of allowedSet) {
    if (allowed && senderDomain.endsWith(`.${allowed}`)) return true;
  }
  return false;
}

function normalizeProfile(profile = {}) {
  const vipSenders = new Set(
    (Array.isArray(profile?.vipSenders) ? profile.vipSenders : [])
      .map((s) => String(s || "").trim().toLowerCase())
      .filter(Boolean)
  );
  const vipDomains = new Set(
    (Array.isArray(profile?.vipDomains) ? profile.vipDomains : [])
      .map(normalizeDomain)
      .filter(Boolean)
  );
  const whitelistDomains = new Set(
    (Array.isArray(profile?.whitelistDomains) ? profile.whitelistDomains : [])
      .map(normalizeDomain)
      .filter(Boolean)
  );
  const keepCategories = new Set(
    (profile?.keepCategories !== undefined && Array.isArray(profile.keepCategories)
      ? profile.keepCategories
      : DEFAULT_KEEP_CATEGORIES
    )
      .map((c) => String(c || "").trim().toLowerCase())
      .filter(Boolean)
  );
  const rawAgg = String(profile?.aggressiveness || "ruthless").trim().toLowerCase();
  const aggressiveness =
    rawAgg === "balanced" || rawAgg === "review_first" || rawAgg === "review"
      ? rawAgg === "review"
        ? "review_first"
        : rawAgg
      : "ruthless";

  return { vipSenders, vipDomains, whitelistDomains, keepCategories, aggressiveness };
}

const RECEIPT_LOCALPART_RE = /^(receipts?|billing|invoices?)$/i;
const URL_STRIP_RE = /https?:\/\/\S+/gi;

function detectKeepCategory(combinedText, sender, keepCategories, looksLikePromo) {
  if (keepCategories.size === 0) return null;

  if (!looksLikePromo && keepCategories.has("security") && SECURITY_RE.test(combinedText)) {
    return "security";
  }
  if (
    keepCategories.has("receipts") &&
    (RECEIPT_RE.test(combinedText) ||
      (!looksLikePromo && RECEIPT_LOCALPART_RE.test(sender.localPart)))
  ) {
    return "receipts";
  }
  if (
    keepCategories.has("travel") &&
    TRAVEL_CONFIRMED_RE.test(combinedText) &&
    !TRAVEL_PROMO_GUARD_RE.test(combinedText)
  ) {
    return "travel";
  }
  if (!looksLikePromo && keepCategories.has("banking") && BANKING_RE.test(combinedText)) {
    return "banking";
  }
  if (
    !looksLikePromo &&
    keepCategories.has("personal_newsletters") &&
    NEWSLETTER_RE.test(combinedText)
  ) {
    return "personal_newsletters";
  }

  return null;
}

function hasDirectQuestion(text) {
  if (text.indexOf("?") === -1) return false;
  if (text.indexOf("://") === -1) return true;
  return text.replace(URL_STRIP_RE, "").indexOf("?") !== -1;
}

function derivePriority(combinedText, isVip) {
  if (DEADLINE_URGENT_RE.test(combinedText)) return "P0";
  if (LOW_URGENCY_RE.test(combinedText)) return "P2";
  if (DEADLINE_NEAR_TERM_RE.test(combinedText) || isVip || DIRECT_REQUEST_RE.test(combinedText)) {
    return "P1";
  }
  return "P2";
}

const GREETING_PREFIX_RE = /^(?:hi|hey|hello)[^,]*,\s*/i;
const POLITE_PREFIX_RE = /^(?:can you|could you|would you|please)\s+/i;
const TRAILING_PUNCT_RE = /[?.!]+$/;
const MULTI_WS_RE = /\s+/g;

function deriveNextAction(subject, bodyText) {
  const cleanSnippet = bodyText.indexOf("\n") !== -1 || bodyText.indexOf("  ") !== -1
    ? bodyText.replace(MULTI_WS_RE, " ").trim()
    : bodyText.trim();

  const len = cleanSnippet.length;
  let start = 0;
  for (let i = 0; i <= len; i += 1) {
    const isEnd = i === len;
    const ch = isEnd ? "" : cleanSnippet[i];
    if (isEnd || ((ch === "." || ch === "!" || ch === "?") && (i + 1 === len || cleanSnippet[i + 1] === " "))) {
      const s = cleanSnippet.slice(start, isEnd ? len : i + 1).trim();
      start = i + 1;
      if (!s) continue;
      if (DIRECT_REQUEST_RE.test(s) || hasDirectQuestion(s)) {
        const trimmed = s
          .replace(GREETING_PREFIX_RE, "")
          .replace(POLITE_PREFIX_RE, "")
          .replace(TRAILING_PUNCT_RE, "")
          .trim();
        if (trimmed.length >= 8) {
          return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
        }
      }
    }
  }

  const cleanSubj = subject.trim();
  return cleanSubj ? `Follow up: ${cleanSubj}` : "Review and reply";
}

function buildManualFailureReason(method, category, aggressiveness) {
  if (aggressiveness === "review_first" && method === "rfc8058") {
    return "Review First policy requires manual approval before one-click unsubscribe";
  }
  if (category === "cold_sales" && method === "none") {
    return "No List-Unsubscribe header (1:1 cold sales outreach — block or reply stop)";
  }
  switch (method) {
    case "web_form":
      return "Web preference center / confirmation form requires manual click";
    case "mailto":
      return "Mailto-only List-Unsubscribe (no RFC 8058 one-click POST endpoint)";
    case "none":
      return "Missing or unsafe List-Unsubscribe header";
    default:
      return "Manual verification required";
  }
}

/**
 * Classifies a single email message according to user profile safety rules and RFC headers.
 *
 * @param {Record<string, any>} msg
 * @param {Record<string, any>} [profile]
 */
export function classifyMessage(msg, profile = {}) {
  return classifyMessageWithProfile(msg, normalizeProfile(profile));
}

function classifyMessageWithProfile(msg, normProfile) {
  const safeMsg = msg && typeof msg === "object" ? msg : {};

  const sender = extractSenderInfo(safeMsg.from || "");
  const subject = typeof safeMsg.subject === "string" ? safeMsg.subject.trim() : String(safeMsg.subject || "").trim();
  const rawBody = safeMsg.snippet || safeMsg.bodyText || safeMsg.body || safeMsg.text || "";
  const bodyText = typeof rawBody === "string" ? rawBody.trim() : String(rawBody).trim();
  const combinedText = `${subject}\n${bodyText}`;

  let hasPromoLabel = false;
  let hasPersonalLabel = false;
  let hasUpdatesLabel = false;
  if (Array.isArray(safeMsg.labels)) {
    for (let i = 0; i < safeMsg.labels.length; i += 1) {
      const rawLabel = safeMsg.labels[i];
      if (!rawLabel) continue;
      const upper = typeof rawLabel === "string" ? rawLabel.toUpperCase() : String(rawLabel).toUpperCase();
      if (upper === "CATEGORY_PROMOTIONS") hasPromoLabel = true;
      else if (upper === "CATEGORY_PERSONAL") hasPersonalLabel = true;
      else if (upper === "CATEGORY_UPDATES") hasUpdatesLabel = true;
    }
  }

  const headersParsed = parseListUnsubscribeHeaders(safeMsg.headers);
  const hasPromoCopy = PROMO_COPY_RE.test(combinedText);

  // 1. HARD SAFETY OVERRIDES FIRST (VIP / Whitelist / Keep Categories)
  const isVipSender = Boolean(sender.email && normProfile.vipSenders.has(sender.email));
  const isVipDomain = !isVipSender && domainMatches(sender.domain, normProfile.vipDomains);
  const isWhitelisted =
    !isVipSender &&
    !isVipDomain &&
    ((sender.email && normProfile.whitelistDomains.has(sender.email)) ||
      domainMatches(sender.domain, normProfile.whitelistDomains));
  const matchedKeepCategory =
    !isVipSender && !isVipDomain && !isWhitelisted
      ? detectKeepCategory(combinedText, sender, normProfile.keepCategories, hasPromoCopy)
      : null;

  let isProtected = false;
  let protectionReason = null;
  let protectedMethod = null;

  if (isVipSender) {
    isProtected = true;
    protectionReason = "vip_sender";
    protectedMethod = "vip_protected";
  } else if (isVipDomain) {
    isProtected = true;
    protectionReason = "vip_domain";
    protectedMethod = "vip_protected";
  } else if (isWhitelisted) {
    isProtected = true;
    protectionReason = "whitelisted_domain";
    protectedMethod = "protected_keep";
  } else if (matchedKeepCategory) {
    isProtected = true;
    protectionReason = `keep_category:${matchedKeepCategory}`;
    protectedMethod = "protected_keep";
  }

  // 2. SIGNAL EXTRACTION
  const hasMarketingSender = MARKETING_LOCALPART_RE.test(sender.localPart);
  const hasAutoSender = AUTOMATED_LOCALPART_RE.test(sender.localPart);
  const isAutoOrBulk = headersParsed.isBulk || hasAutoSender || hasUpdatesLabel;

  const explicitNoAction = EXPLICIT_NO_ACTION_RE.test(combinedText);
  const directRequest = DIRECT_REQUEST_RE.test(combinedText);
  const questionPresent = hasDirectQuestion(combinedText);

  // 3. CONTENT CLASSIFICATION
  let category = "needs_review";
  let todo = false;
  let priority = null;
  let nextAction = null;
  let reason = "";

  if (isProtected) {
    // Protected messages are never unsubscribed, but may still be actionable todos (e.g., VIP flight pickup, urgent security alert).
    const actionCue =
      !explicitNoAction &&
      (directRequest || (questionPresent && (isVipSender || isVipDomain || isWhitelisted || hasPersonalLabel)));
    if (actionCue) {
      category = "actionable_todo";
      todo = true;
      priority = derivePriority(combinedText, isVipSender || isVipDomain);
      nextAction = deriveNextAction(subject, bodyText);
      reason = `Protected (${protectionReason}) with actionable request`;
    } else if (matchedKeepCategory || isAutoOrBulk || explicitNoAction || FYI_COPY_RE.test(combinedText)) {
      category = "fyi_automated";
      reason = `Protected (${protectionReason}) informational/automated`;
    } else {
      category = "needs_review";
      reason = `Protected (${protectionReason}) without clear action`;
    }
  } else {
    const hasUnsubTarget = headersParsed.method !== "none";

    // Conflicting signals: bulk/unsubscribe header + direct personal question/request without promo blast copy
    const conflictingHumanSignal =
      (hasUnsubTarget || headersParsed.isBulk) && directRequest && !hasPromoCopy && !hasPromoLabel;

    if (conflictingHumanSignal) {
      category = "needs_review";
      reason = "Ambiguous: bulk/unsubscribe header paired with direct request";
    } else if (
      (hasPromoLabel && (hasUnsubTarget || headersParsed.isBulk || hasPromoCopy)) ||
      (hasUnsubTarget && (hasPromoCopy || hasMarketingSender || headersParsed.isBulk))
    ) {
      const looksLikePureNewsletter =
        normProfile.aggressiveness === "balanced" &&
        !hasPromoCopy &&
        !hasPromoLabel &&
        NEWSLETTER_RE.test(combinedText);
      if (looksLikePureNewsletter) {
        category = "needs_review";
        reason = "Balanced policy: non-selling newsletter held for review";
      } else {
        category = "sales_promo";
        reason = `Commercial/promotional message (${headersParsed.method})`;
      }
    } else {
      // Evaluate 1:1 cold-sales signals only when message was not already classified as protected/bulk promo
      let coldScore = 0;
      let hasColdMeeting = false;
      let hasColdSdr = false;
      let hasColdOptout = false;
      if (!hasPromoLabel) {
        if (COLD_BUMP_RE.test(combinedText)) coldScore += 1;
        hasColdMeeting = COLD_MEETING_RE.test(combinedText);
        if (hasColdMeeting) coldScore += 1;
        if (COLD_OPENER_RE.test(combinedText)) coldScore += 1;
        hasColdSdr = COLD_SDR_PROP_RE.test(combinedText);
        if (hasColdSdr) coldScore += 1;
        hasColdOptout = COLD_INFORMAL_OPTOUT_RE.test(combinedText);
        if (hasColdOptout) coldScore += 1;
      }

      if (
        !hasPromoLabel &&
        (coldScore >= 2 ||
          (hasColdOptout && (hasMarketingSender || hasColdMeeting || hasColdSdr)) ||
          (hasColdMeeting && hasColdSdr))
      ) {
        category = "cold_sales";
        reason = `Outbound 1:1 cold sales pitch (${coldScore} outreach signals)`;
      } else if (
        !explicitNoAction &&
        (directRequest || (!isAutoOrBulk && !hasPromoCopy && questionPresent && coldScore === 0))
      ) {
        category = "actionable_todo";
        todo = true;
        priority = derivePriority(combinedText, false);
        nextAction = deriveNextAction(subject, bodyText);
        reason = "Actionable human request or deadline";
      } else if (isAutoOrBulk || FYI_COPY_RE.test(combinedText) || explicitNoAction) {
        if (hasPromoCopy) {
          category = "sales_promo";
          reason = "Promotional copy without List-Unsubscribe header";
        } else {
          category = "fyi_automated";
          reason = "Automated informational update (no action required)";
        }
      } else if (hasPromoCopy) {
        category = "sales_promo";
        reason = "Commercial sales/promotional content";
      } else {
        category = "needs_review";
        reason = "Ambiguous message — held for manual review";
      }
    }
  }

  // 4. UNSUBSCRIBE METHOD RESOLUTION (never unsubscribe protected, actionable_todo, fyi_automated, or needs_review)
  let unsubscribeMethod;
  if (isProtected) {
    unsubscribeMethod = protectedMethod;
  } else if (category === "actionable_todo" || category === "needs_review" || category === "fyi_automated") {
    unsubscribeMethod = "never";
  } else {
    unsubscribeMethod = headersParsed.method;
  }

  const canAutoUnsubscribe =
    !isProtected &&
    (category === "sales_promo" || category === "cold_sales") &&
    unsubscribeMethod === "rfc8058" &&
    normProfile.aggressiveness !== "review_first";

  return {
    id: safeMsg.id || null,
    threadId: safeMsg.threadId || null,
    from: safeMsg.from || "",
    senderDisplay: sender.displayName || sender.email || safeMsg.from || "Unknown",
    senderEmail: sender.email,
    senderDomain: sender.domain,
    subject,
    date: safeMsg.date || null,
    category,
    unsubscribeMethod,
    canAutoUnsubscribe,
    todo,
    priority,
    nextAction,
    protected: isProtected,
    protectionReason,
    headersParsed,
    isBulk: headersParsed.isBulk,
    reason,
  };
}

/**
 * Classifies a full inbox batch, grouping and deduplicating unsubscribe candidates by sender.
 *
 * @param {Array<Record<string, any>>} messages
 * @param {Record<string, any>} [profile]
 */
export function classifyInbox(messages, profile = {}) {
  const list = Array.isArray(messages) ? messages : [];
  const normProfile = normalizeProfile(profile);
  const len = list.length;
  const classified = new Array(len);
  const safeSenderBlocklist = new Set();

  for (let i = 0; i < len; i += 1) {
    const item = classifyMessageWithProfile(list[i], normProfile);
    classified[i] = item;
    if (item.senderEmail && (item.protected || item.category === "actionable_todo")) {
      safeSenderBlocklist.add(item.senderEmail);
    }
  }

  const autoMap = new Map();
  const manualMap = new Map();
  const autoThreadSets = new Map();
  const manualThreadSets = new Map();
  const todos = [];
  const protectedItems = [];
  const uniqueSenders = new Set();
  const byCategory = {
    sales_promo: 0,
    cold_sales: 0,
    fyi_automated: 0,
    actionable_todo: 0,
    needs_review: 0,
  };

  for (let i = 0; i < len; i += 1) {
    const item = classified[i];
    if (item.senderEmail) uniqueSenders.add(item.senderEmail);
    if (Object.hasOwn(byCategory, item.category)) {
      byCategory[item.category] += 1;
    }

    if (item.protected) {
      protectedItems.push(item);
    }

    if (item.todo) {
      todos.push({
        id: `todo_${item.id || todos.length + 1}`,
        messageId: item.id,
        threadId: item.threadId,
        sender: item.senderDisplay,
        senderEmail: item.senderEmail,
        domain: item.senderDomain,
        subject: item.subject,
        date: item.date,
        priority: item.priority || "P2",
        bucket:
          item.priority === "P0"
            ? "P0 Today"
            : item.priority === "P1"
              ? "P1 This Week"
              : "P2 Waiting",
        nextAction: item.nextAction || item.subject,
        threadUrl: buildGmailThreadUrl(item.threadId, item.id) || undefined,
        status: "open",
        protected: item.protected,
      });
    }

    const isUnsubCategory = item.category === "sales_promo" || item.category === "cold_sales";
    if (!isUnsubCategory || item.protected) continue;
    if (item.senderEmail && safeSenderBlocklist.has(item.senderEmail)) continue;

    const senderKey = item.senderEmail || `msg_${item.id || Math.random()}`;

    if (item.canAutoUnsubscribe && item.headersParsed.preferredHttpsUrl) {
      // If sender was previously queued manually from an earlier message in the same inbox, upgrade to auto.
      const prev = manualMap.get(senderKey);
      if (prev) {
        const tSet = manualThreadSets.get(senderKey) || new Set(prev.threadIds);
        if (item.threadId && !tSet.has(item.threadId)) {
          tSet.add(item.threadId);
          prev.threadIds.push(item.threadId);
        }
        if (item.id) prev.messageIds.push(item.id);
        autoMap.set(senderKey, {
          id: `auto_${senderKey}`,
          sender: item.senderDisplay,
          senderEmail: item.senderEmail,
          domain: item.senderDomain,
          messageIds: prev.messageIds,
          threadIds: prev.threadIds,
          messageCount: prev.messageCount + 1,
          category: item.category,
          method: "rfc8058",
          unsubscribeUrl: item.headersParsed.preferredHttpsUrl,
          mailtoUrl: item.headersParsed.preferredMailtoUrl,
          gmailUrl: buildGmailSenderSearchUrl(item.senderEmail, item.senderDomain),
          sampleSubject: item.subject,
          latestDate: item.date,
        });
        autoThreadSets.set(senderKey, tSet);
        manualMap.delete(senderKey);
        manualThreadSets.delete(senderKey);
      } else {
        const existing = autoMap.get(senderKey);
        if (existing) {
          if (item.id) existing.messageIds.push(item.id);
          if (item.threadId) {
            const tSet = autoThreadSets.get(senderKey);
            if (!tSet.has(item.threadId)) {
              tSet.add(item.threadId);
              existing.threadIds.push(item.threadId);
            }
          }
          existing.messageCount += 1;
          if (item.date && (!existing.latestDate || item.date > existing.latestDate)) {
            existing.latestDate = item.date;
            existing.sampleSubject = item.subject;
          }
        } else {
          const tSet = new Set();
          const threadIds = [];
          if (item.threadId) {
            tSet.add(item.threadId);
            threadIds.push(item.threadId);
          }
          autoThreadSets.set(senderKey, tSet);
          autoMap.set(senderKey, {
            id: `auto_${senderKey}`,
            sender: item.senderDisplay,
            senderEmail: item.senderEmail,
            domain: item.senderDomain,
            messageIds: item.id ? [item.id] : [],
            threadIds,
            messageCount: 1,
            category: item.category,
            method: "rfc8058",
            unsubscribeUrl: item.headersParsed.preferredHttpsUrl,
            mailtoUrl: item.headersParsed.preferredMailtoUrl,
            sampleSubject: item.subject,
            latestDate: item.date,
          });
        }
      }
    } else {
      const existingAuto = autoMap.get(senderKey);
      if (existingAuto) {
        if (item.id) existingAuto.messageIds.push(item.id);
        if (item.threadId) {
          const tSet = autoThreadSets.get(senderKey);
          if (!tSet.has(item.threadId)) {
            tSet.add(item.threadId);
            existingAuto.threadIds.push(item.threadId);
          }
        }
        existingAuto.messageCount += 1;
      } else {
        const existingManual = manualMap.get(senderKey);
        if (existingManual) {
          if (item.id) existingManual.messageIds.push(item.id);
          if (item.threadId) {
            const tSet = manualThreadSets.get(senderKey);
            if (!tSet.has(item.threadId)) {
              tSet.add(item.threadId);
              existingManual.threadIds.push(item.threadId);
            }
          }
          existingManual.messageCount += 1;
          if (!existingManual.unsubscribeUrl && (item.headersParsed.preferredHttpsUrl || item.headersParsed.preferredMailtoUrl)) {
            existingManual.unsubscribeUrl =
              item.headersParsed.preferredHttpsUrl || item.headersParsed.preferredMailtoUrl;
          }
          if (item.date && (!existingManual.latestDate || item.date > existingManual.latestDate)) {
            existingManual.latestDate = item.date;
            existingManual.sampleSubject = item.subject;
          }
        } else {
          const method = item.unsubscribeMethod;
          const unsubscribeUrl =
            item.headersParsed.preferredHttpsUrl || item.headersParsed.preferredMailtoUrl || null;
          const tSet = new Set();
          const threadIds = [];
          if (item.threadId) {
            tSet.add(item.threadId);
            threadIds.push(item.threadId);
          }
          manualThreadSets.set(senderKey, tSet);
          manualMap.set(senderKey, {
            id: `manual_${senderKey}`,
            sender: item.senderDisplay,
            senderEmail: item.senderEmail,
            domain: item.senderDomain,
            messageIds: item.id ? [item.id] : [],
            threadIds,
            messageCount: 1,
            category: item.category,
            method,
            unsubscribeUrl,
            mailtoUrl: item.headersParsed.preferredMailtoUrl,
            gmailUrl: buildGmailSenderSearchUrl(item.senderEmail, item.senderDomain),
            failureReason: buildManualFailureReason(method, item.category, normProfile.aggressiveness),
            status: "pending",
            sampleSubject: item.subject,
            latestDate: item.date,
          });
        }
      }
    }
  }

  todos.sort((a, b) => {
    const rankDiff = (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9);
    if (rankDiff !== 0) return rankDiff;
    const da = a.date ? String(a.date) : "";
    const db = b.date ? String(b.date) : "";
    return db < da ? -1 : db > da ? 1 : 0;
  });

  const autoCandidates = [...autoMap.values()];
  const manualCandidates = [...manualMap.values()];

  return {
    classified,
    autoCandidates,
    manualCandidates,
    todos,
    protectedItems,
    stats: {
      totalMessages: classified.length,
      uniqueSenders: uniqueSenders.size,
      byCategory,
      autoCandidateSenders: autoCandidates.length,
      manualCandidateSenders: manualCandidates.length,
      todoCount: todos.length,
      protectedCount: protectedItems.length,
      needsReviewCount: byCategory.needs_review,
    },
  };
}
