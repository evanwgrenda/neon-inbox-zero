import { execFileSync as defaultExecFileSync } from "node:child_process";
import { GoogleGenAI } from "@google/genai";
import { extractSenderInfo, parseListUnsubscribeHeaders } from "./index.mjs";

export const DECISIONS_MODEL = "gemini-decision-1";
export const DEFAULT_BATCH_SIZE = 100;
export const MAX_BATCH_SIZE = 150;
export const SAFE_UNSUB_MIN_PROBABILITY = 0.92;
export const CONFIDENCE_MIN_THRESHOLD = 0.85;
export const URGENCY_SCORE_PROMOTE_THRESHOLD = 2;

const DEFAULT_GCP_PROJECT = "neon-christmas-2026";
const DEFAULT_SECRET_NAME = "GEMINI_API_KEY";
const GCLOUD_TIMEOUT_MS = 5000;
const PROJECT_ID_RE = /^[a-z][a-z0-9-]{3,62}$/;
const SECRET_NAME_RE = /^[a-zA-Z0-9_-]{1,255}$/;
const DEFAULT_CANDIDATE_CATEGORIES = new Set(["needs_review", "fyi_automated", ""]);

const CATEGORY_CRITERIA = Object.freeze({
  sales_selling:
    "Commercial promotional blast, discount offer, product marketing, SaaS upsell, or sales newsletter trying to sell a product or service.",
  cold_sales:
    "Outbound 1:1 cold sales pitch, SDR/BDR prospecting, demo request, follow-up bump, or unsolicited vendor outreach.",
  wanted_newsletter:
    "Editorial newsletter, curated digest, or subscribed informational publication with no direct sales pitch or promo code.",
  actionable_todo:
    "Requires a reply, approval, decision, or action from the recipient, including human requests, direct questions, deadlines, or customer/event attendee inquiries forwarded via a platform notification (even from noreply@).",
  receipt_finance:
    "Transactional receipt, invoice, billing statement, banking or tax notice, security/2FA alert, legal notice, or confirmed travel/event booking.",
  automated_fyi:
    "Automated system notification, status alert, shipping update, or informational notice where no reply or action is needed.",
});

const SAFE_UNSUB_CRITERIA = Object.freeze({
  true_description:
    "Commercial promotion, marketing blast, or unsolicited cold sales outreach that is completely safe to unsubscribe from without losing billing, receipts, travel, legal, security, or personal/work threads.",
  false_description:
    "Personal or work conversation, actionable inquiry, receipt, invoice, banking, travel confirmation, security alert, legal notice, wanted editorial newsletter, or uncertain email.",
});

const URGENCY_CRITERIA = Object.freeze([
  "none: No reply, decision, or follow-up action is needed (promotional, automated FYI, or pure receipt).",
  "p2_waiting: Low-urgency item or waiting follow-up with no near-term deadline.",
  "p1_this_week: Needs a reply, review, or action this week (direct question, event attendee inquiry, or near-term request).",
  "p0_today: Urgent action required today (explicit today/EOD deadline, immediate sign-off, outage, or time-sensitive traveler/security issue).",
]);

/**
 * Resolves GEMINI_API_KEY from process.env or GCP Secret Manager without logging or leaking secrets.
 * @param {{ execFileSync?: typeof defaultExecFileSync, projectId?: string, secretName?: string }} [options]
 * @returns {string | null}
 */
export function resolveGeminiApiKey(options = {}) {
  const envKey = typeof process.env.GEMINI_API_KEY === "string" ? process.env.GEMINI_API_KEY.trim() : "";
  if (envKey) return envKey;

  const secretMgrFlag = String(process.env.GCP_SECRET_MANAGER_ENABLED ?? "true").trim().toLowerCase();
  if (secretMgrFlag === "false" || secretMgrFlag === "0" || secretMgrFlag === "off") {
    return null;
  }

  const projectId = String(options.projectId || process.env.GCP_PROJECT_ID || DEFAULT_GCP_PROJECT).trim();
  const secretName = String(options.secretName || process.env.GEMINI_API_KEY_SECRET || DEFAULT_SECRET_NAME).trim();
  if (!PROJECT_ID_RE.test(projectId) || !SECRET_NAME_RE.test(secretName)) {
    return null;
  }

  const runExec = typeof options.execFileSync === "function" ? options.execFileSync : defaultExecFileSync;
  const execOpts = {
    encoding: "utf8",
    timeout: GCLOUD_TIMEOUT_MS,
    maxBuffer: 64 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
  };

  try {
    const out = runExec(
      "gcloud",
      ["secrets", "versions", "access", "latest", `--secret=${secretName}`, `--project=${projectId}`],
      execOpts
    );
    const key = typeof out === "string" ? out.trim() : "";
    if (key) return key;
  } catch {
    // Fall through to check the newest enabled version in case `latest` is disabled.
  }

  try {
    const versionOut = runExec(
      "gcloud",
      [
        "secrets",
        "versions",
        "list",
        secretName,
        `--project=${projectId}`,
        "--filter=state=ENABLED",
        "--sort-by=~createTime",
        "--limit=1",
        "--format=value(name)",
      ],
      execOpts
    );
    const enabledVersion = typeof versionOut === "string" ? versionOut.trim().split(/\s+/)[0] : "";
    if (!enabledVersion || !/^\d+$/.test(enabledVersion)) return null;

    const out = runExec(
      "gcloud",
      ["secrets", "versions", "access", enabledVersion, `--secret=${secretName}`, `--project=${projectId}`],
      execOpts
    );
    const key = typeof out === "string" ? out.trim() : "";
    return key || null;
  } catch {
    return null;
  }
}

function normalizeDomain(domain) {
  return String(domain || "").trim().toLowerCase().replace(/^@+/, "");
}

function domainMatches(senderDomain, allowedSet) {
  if (!senderDomain || allowedSet.size === 0) return false;
  if (allowedSet.has(senderDomain)) return true;
  for (const allowed of allowedSet) {
    if (allowed && senderDomain.endsWith(`.${allowed}`)) return true;
  }
  return false;
}

function normalizeProfileSets(profile = {}) {
  const vipSenders = new Set(
    (Array.isArray(profile?.vipSenders) ? profile.vipSenders : [])
      .map((s) => String(s || "").trim().toLowerCase())
      .filter(Boolean)
  );
  const vipDomains = new Set(
    (Array.isArray(profile?.vipDomains) ? profile.vipDomains : []).map(normalizeDomain).filter(Boolean)
  );
  const whitelistDomains = new Set(
    (Array.isArray(profile?.whitelistDomains) ? profile.whitelistDomains : []).map(normalizeDomain).filter(Boolean)
  );
  const rawAgg = String(profile?.aggressiveness || "ruthless").trim().toLowerCase();
  const aggressiveness =
    rawAgg === "balanced" || rawAgg === "review_first" || rawAgg === "review"
      ? rawAgg === "review"
        ? "review_first"
        : rawAgg
      : "ruthless";
  return { vipSenders, vipDomains, whitelistDomains, aggressiveness };
}

function resolveSender(item) {
  if (item?.senderEmail || item?.senderDomain || item?.senderDisplay) {
    const email = String(item.senderEmail || "").trim().toLowerCase();
    const atIdx = email.indexOf("@");
    return {
      raw: String(item.from || email || ""),
      displayName: String(item.senderDisplay || ""),
      email,
      localPart: atIdx > 0 ? email.slice(0, atIdx) : "",
      domain: String(item.senderDomain || (atIdx > 0 ? email.slice(atIdx + 1) : "")).toLowerCase(),
    };
  }
  return extractSenderInfo(item?.from || "");
}

function isProtectedItem(item, sender, normProfile) {
  if (item?.protected === true) return true;
  if (item?.protectionReason) return true;
  if (sender.email && normProfile.vipSenders.has(sender.email)) return true;
  if (domainMatches(sender.domain, normProfile.vipDomains)) return true;
  if (sender.email && normProfile.whitelistDomains.has(sender.email)) return true;
  if (domainMatches(sender.domain, normProfile.whitelistDomains)) return true;
  return false;
}

function truncateText(value, maxLen) {
  const clean = String(value || "").replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(0, maxLen - 1)).trimEnd()}…`;
}

function getItemText(item, rawMsg) {
  return String(
    item?.snippet ||
      item?.bodyText ||
      item?.body ||
      item?.text ||
      rawMsg?.snippet ||
      rawMsg?.bodyText ||
      rawMsg?.body ||
      rawMsg?.text ||
      ""
  );
}

function formatItemForInput(prefix, entry) {
  const { item, sender, rawMsg } = entry;
  const headersParsed = item.headersParsed || parseListUnsubscribeHeaders(item.headers || rawMsg?.headers);
  const labels = Array.isArray(item.labels || rawMsg?.labels) ? (item.labels || rawMsg.labels).join(", ") : "";
  const snippet = truncateText(getItemText(item, rawMsg), 600);
  const lines = [
    `[Item ${prefix}]`,
    `from: ${truncateText(item.from || sender.raw || sender.email || "unknown", 140)}`,
    `sender_email: ${sender.email || "unknown"}`,
    `subject: ${truncateText(item.subject || "(no subject)", 200)}`,
  ];
  if (labels) lines.push(`labels: ${labels}`);
  lines.push(
    `list_unsubscribe_method: ${headersParsed.method || "none"}`,
    `is_bulk: ${Boolean(item.isBulk || headersParsed.isBulk)}`,
    `current_category: ${item.category || "unclassified"}`,
    `snippet: ${snippet || "(empty)"}`
  );
  return lines.join("\n");
}

function buildBatchPayload(batchEntries) {
  const inputSections = [
    "Evaluate each indexed email item independently using only its own fields.",
    "",
  ];
  const questions = {};

  for (let k = 0; k < batchEntries.length; k += 1) {
    const prefix = `i${k}`;
    const entry = batchEntries[k];
    const senderLabel = truncateText(entry.sender.email || entry.item.from || "unknown", 80);
    const subjectLabel = truncateText(entry.item.subject || "(no subject)", 80);

    inputSections.push(formatItemForInput(prefix, entry), "");

    questions[`${prefix}_cat`] = {
      type: "choice",
      instructions: `Classify [Item ${prefix}] (from "${senderLabel}", subject "${subjectLabel}") into the single best category.`,
      criteria: CATEGORY_CRITERIA,
    };
    questions[`${prefix}_safe_unsub`] = {
      type: "noul",
      instructions: `For [Item ${prefix}], is this a selling/promotional or cold sales email that is safe to unsubscribe from without losing billing, receipts, travel, legal, security, or personal/work threads?`,
      criteria: SAFE_UNSUB_CRITERIA,
    };
    questions[`${prefix}_urgency`] = {
      type: "score",
      instructions: `Rate how urgently [Item ${prefix}] requires a reply or action from the recipient (0=none, 1=p2_waiting, 2=p1_this_week, 3=p0_today).`,
      criteria: URGENCY_CRITERIA,
    };
  }

  return { input: inputSections.join("\n").trim(), questions };
}

function calibratePriority(urgAns) {
  const score = typeof urgAns?.score === "number" ? urgAns.score : 0;
  const probs = urgAns?.probabilities && typeof urgAns.probabilities === "object" ? urgAns.probabilities : {};
  const p3 = Number(probs["3"] ?? 0);
  const p2 = Number(probs["2"] ?? 0);
  if (score >= 2.5 || p3 >= 0.5) return "P0";
  if (score >= 1.5 || p2 >= 0.4) return "P1";
  return "P2";
}

function deriveActionText(item, rawMsg) {
  if (item?.nextAction) return item.nextAction;
  const body = getItemText(item, rawMsg).replace(/\s+/g, " ").trim();
  const questionMatch = body.match(/[^.!?]*\?/);
  if (questionMatch && questionMatch[0].trim().length >= 8) {
    const clean = questionMatch[0].trim().replace(/[?.!]+$/, "");
    return clean.charAt(0).toUpperCase() + clean.slice(1);
  }
  const subject = String(item?.subject || "").trim();
  return subject ? `Follow up: ${subject}` : "Review and reply";
}

function applyDecisionToItem(entry, answers, prefix, normProfile, senderBlocklist) {
  const { item, sender, rawMsg } = entry;
  const catAns = answers?.[`${prefix}_cat`];
  const unsubAns = answers?.[`${prefix}_safe_unsub`];
  const urgAns = answers?.[`${prefix}_urgency`];

  const choice = catAns?.choice || null;
  const catConfidence = typeof catAns?.confidence === "number" ? catAns.confidence : 0;
  const pSafeUnsub = typeof unsubAns?.noul === "number" ? unsubAns.noul : 0;
  const unsubConfidence = typeof unsubAns?.confidence === "number" ? unsubAns.confidence : 0;
  const urgencyScore = typeof urgAns?.score === "number" ? urgAns.score : 0;
  const urgencyConfidence = typeof urgAns?.confidence === "number" ? urgAns.confidence : 0;

  const decisionSummary = {
    questionPrefix: prefix,
    choice,
    catConfidence,
    safeUnsubProbability: pSafeUnsub,
    unsubConfidence,
    urgencyScore,
    urgencyConfidence,
  };

  if (isProtectedItem(item, sender, normProfile)) {
    return {
      updatedItem: {
        ...item,
        decisionSource: DECISIONS_MODEL,
        decisionConfidence: catConfidence,
        decisionMeta: decisionSummary,
      },
      decisionSummary,
    };
  }

  const headersParsed = item.headersParsed || parseListUnsubscribeHeaders(item.headers || rawMsg?.headers);
  const senderBlocked = Boolean(sender.email && senderBlocklist.has(sender.email));

  let category = "needs_review";
  let todo = false;
  let priority = null;
  let nextAction = item.nextAction || null;
  let isProtected = false;
  let protectionReason = item.protectionReason || null;
  let unsubscribeMethod = "never";
  let canAutoUnsubscribe = false;
  let reason = item.reason || "Held in needs_review by Decisions API confidence gate";

  const isSellingChoice = choice === "sales_selling" || choice === "cold_sales";
  const highConfSales = isSellingChoice && catConfidence >= CONFIDENCE_MIN_THRESHOLD;
  const passesUnsubGate =
    highConfSales &&
    pSafeUnsub >= SAFE_UNSUB_MIN_PROBABILITY &&
    !senderBlocked;

  if (choice === "receipt_finance" && catConfidence >= CONFIDENCE_MIN_THRESHOLD) {
    isProtected = true;
    protectionReason = protectionReason || "decisions_receipt_finance";
    unsubscribeMethod = "protected_keep";
    canAutoUnsubscribe = false;
    if (urgencyScore >= URGENCY_SCORE_PROMOTE_THRESHOLD) {
      category = "actionable_todo";
      todo = true;
      priority = calibratePriority(urgAns);
      nextAction = deriveActionText(item, rawMsg);
      reason = `Decisions API: protected receipt/finance (${priority}) requiring action`;
    } else {
      category = "fyi_automated";
      reason = "Decisions API: protected receipt/finance";
    }
  } else if (
    (choice === "actionable_todo" && catConfidence >= CONFIDENCE_MIN_THRESHOLD) ||
    (urgencyScore >= URGENCY_SCORE_PROMOTE_THRESHOLD && !highConfSales)
  ) {
    category = "actionable_todo";
    todo = true;
    priority = calibratePriority(urgAns);
    nextAction = deriveActionText(item, rawMsg);
    unsubscribeMethod = "never";
    canAutoUnsubscribe = false;
    reason = `Decisions API: actionable_todo (${priority}, score=${urgencyScore.toFixed(2)})`;
  } else if (passesUnsubGate) {
    category = choice === "cold_sales" ? "cold_sales" : "sales_promo";
    unsubscribeMethod = headersParsed.method || "none";
    canAutoUnsubscribe =
      unsubscribeMethod === "rfc8058" && normProfile.aggressiveness !== "review_first";
    reason = `Decisions API: ${category} (P(safe_unsub)=${pSafeUnsub.toFixed(2)}, conf=${catConfidence.toFixed(2)})`;
  } else if (catConfidence < CONFIDENCE_MIN_THRESHOLD) {
    category = "needs_review";
    unsubscribeMethod = "never";
    canAutoUnsubscribe = false;
    reason = `Decisions API: low confidence (${catConfidence.toFixed(2)} < ${CONFIDENCE_MIN_THRESHOLD}) held in needs_review`;
  } else if (choice === "wanted_newsletter" || choice === "automated_fyi") {
    category = "fyi_automated";
    unsubscribeMethod = "never";
    canAutoUnsubscribe = false;
    reason = `Decisions API: ${choice} (never unsubscribe)`;
  } else {
    category = "needs_review";
    unsubscribeMethod = "never";
    canAutoUnsubscribe = false;
    reason = `Decisions API: ${choice || "ambiguous"} held in needs_review (P(safe_unsub)=${pSafeUnsub.toFixed(2)})`;
  }

  return {
    updatedItem: {
      ...item,
      senderDisplay: item.senderDisplay || sender.displayName || sender.email || item.from || "Unknown",
      senderEmail: item.senderEmail || sender.email,
      senderDomain: item.senderDomain || sender.domain,
      headersParsed,
      category,
      todo,
      priority,
      nextAction,
      protected: isProtected,
      protectionReason,
      unsubscribeMethod,
      canAutoUnsubscribe,
      reason,
      decisionSource: DECISIONS_MODEL,
      decisionConfidence: catConfidence,
      decisionMeta: decisionSummary,
    },
    decisionSummary,
  };
}

function buildPassthroughResult(list, enabled) {
  return {
    enabled,
    evaluatedCount: 0,
    enrichedItems: list.map((item) => (item && typeof item === "object" ? { ...item } : item)),
    decisionsByKey: {},
    usage: { inputTokens: 0, outputTokens: 0, calls: 0 },
  };
}

function pickBetterRepresentative(currentIdx, candidateIdx, entryByIndex) {
  const curr = entryByIndex.get(currentIdx);
  const next = entryByIndex.get(candidateIdx);
  const currText = getItemText(curr.item, curr.rawMsg);
  const nextText = getItemText(next.item, next.rawMsg);
  const currHasQ = currText.includes("?") || String(curr.item.subject || "").includes("?");
  const nextHasQ = nextText.includes("?") || String(next.item.subject || "").includes("?");
  if (nextHasQ && !currHasQ) return candidateIdx;
  if (currHasQ && !nextHasQ) return currentIdx;
  const currDate = curr.item.date ? String(curr.item.date) : "";
  const nextDate = next.item.date ? String(next.item.date) : "";
  if (nextDate && currDate && nextDate > currDate) return candidateIdx;
  if (nextText.length > currText.length && nextDate >= currDate) return candidateIdx;
  return currentIdx;
}

/**
 * Evaluates ambiguous / needs_review / low-signal inbox items using Gemini Decisions API (`gemini-decision-1`).
 * Deduplicates by sender, skips protected items, and enforces calibrated confidence thresholds.
 *
 * @param {Array<Record<string, any>>} items
 * @param {Record<string, any>} [profile]
 * @param {{
 *   client?: { decisions: { create: Function } },
 *   apiKey?: string | null,
 *   resolveApiKey?: () => string | null,
 *   batchSize?: number,
 *   messagesById?: Map<string, any> | Record<string, any>,
 *   includeCategories?: Array<string> | Set<string>,
 *   evaluateAllNonProtected?: boolean,
 * }} [options]
 */
export async function classifyWithDecisions(items, profile = {}, options = {}) {
  const list = Array.isArray(items) ? items : [];

  let client = options.client || null;
  if (!client) {
    let apiKey = null;
    if (options.apiKey !== undefined) {
      apiKey = typeof options.apiKey === "string" ? options.apiKey.trim() || null : null;
    } else if (typeof options.resolveApiKey === "function") {
      apiKey = options.resolveApiKey() || null;
    } else {
      apiKey = resolveGeminiApiKey();
    }
    if (!apiKey) {
      return buildPassthroughResult(list, false);
    }
    client = new GoogleGenAI({ apiKey, apiVersion: "v1beta" });
  }

  if (list.length === 0) {
    return buildPassthroughResult(list, true);
  }

  const normProfile = normalizeProfileSets(profile);
  const includeCategories = options.includeCategories
    ? new Set(options.includeCategories)
    : DEFAULT_CANDIDATE_CATEGORIES;
  const evaluateAllNonProtected = Boolean(options.evaluateAllNonProtected);
  const rawLookup = options.messagesById;

  const getRawMsg = (item) => {
    if (!rawLookup || !item?.id) return null;
    if (rawLookup instanceof Map) return rawLookup.get(item.id) || null;
    return rawLookup[item.id] || null;
  };

  const enrichedItems = list.map((item) => (item && typeof item === "object" ? { ...item } : item));
  const safeSenderBlocklist = new Set();
  const entryByIndex = new Map();
  const senderGroups = new Map();

  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    if (!item || typeof item !== "object") continue;

    const sender = resolveSender(item);
    const itemProtected = isProtectedItem(item, sender, normProfile);
    if (sender.email && (itemProtected || item.category === "actionable_todo")) {
      safeSenderBlocklist.add(sender.email);
    }
    if (itemProtected) continue;

    const category = String(item.category || "");
    const isCandidate =
      evaluateAllNonProtected ||
      includeCategories.has(category) ||
      item.ambiguous === true ||
      item.lowSignal === true;
    if (!isCandidate) continue;

    const entry = { index: i, item, sender, rawMsg: getRawMsg(item) };
    entryByIndex.set(i, entry);

    const senderKey =
      sender.email ||
      (sender.raw ? sender.raw.toLowerCase() : "") ||
      `__item_${item.id || i}`;

    const existing = senderGroups.get(senderKey);
    if (existing) {
      existing.indices.push(i);
      existing.repIndex = pickBetterRepresentative(existing.repIndex, i, entryByIndex);
    } else {
      senderGroups.set(senderKey, {
        senderKey,
        repIndex: i,
        indices: [i],
      });
    }
  }

  const dedupedGroups = [...senderGroups.values()];
  if (dedupedGroups.length === 0) {
    return {
      enabled: true,
      evaluatedCount: 0,
      enrichedItems,
      decisionsByKey: {},
      usage: { inputTokens: 0, outputTokens: 0, calls: 0 },
    };
  }

  const requestedBatch = Number(options.batchSize);
  const batchSize = Math.min(
    Math.max(1, Number.isFinite(requestedBatch) && requestedBatch > 0 ? Math.floor(requestedBatch) : DEFAULT_BATCH_SIZE),
    MAX_BATCH_SIZE
  );

  const decisionsByKey = {};
  const usage = { inputTokens: 0, outputTokens: 0, calls: 0 };
  let evaluatedCount = 0;

  for (let offset = 0; offset < dedupedGroups.length; offset += batchSize) {
    const batchGroups = dedupedGroups.slice(offset, offset + batchSize);
    const batchEntries = batchGroups.map((g) => entryByIndex.get(g.repIndex));
    const { input, questions } = buildBatchPayload(batchEntries);

    let response;
    try {
      response = await client.decisions.create({
        model: DECISIONS_MODEL,
        input,
        questions,
      });
    } catch {
      // Preserve deterministic passthrough for this batch on transient/API errors.
      continue;
    }

    usage.calls += 1;
    usage.inputTokens += Number(response?.usage?.total_input_tokens ?? response?.usage?.totalInputTokens ?? 0);
    usage.outputTokens += Number(response?.usage?.total_output_tokens ?? response?.usage?.totalOutputTokens ?? 0);

    const answers = response?.answers || {};
    evaluatedCount += batchGroups.length;

    for (let k = 0; k < batchGroups.length; k += 1) {
      const group = batchGroups[k];
      const prefix = `i${k}`;
      const repEntry = batchEntries[k];
      const repResult = applyDecisionToItem(repEntry, answers, prefix, normProfile, safeSenderBlocklist);
      const recordKey = repEntry.item.id || group.senderKey || prefix;

      decisionsByKey[recordKey] = {
        key: recordKey,
        senderKey: group.senderKey,
        itemIds: group.indices.map((idx) => list[idx]?.id).filter(Boolean),
        ...repResult.decisionSummary,
        appliedCategory: repResult.updatedItem.category,
        priority: repResult.updatedItem.priority,
        protected: repResult.updatedItem.protected,
        answers: {
          cat: answers[`${prefix}_cat`] || null,
          safeUnsub: answers[`${prefix}_safe_unsub`] || null,
          urgency: answers[`${prefix}_urgency`] || null,
        },
      };

      for (const idx of group.indices) {
        const entry = entryByIndex.get(idx);
        const { updatedItem } = applyDecisionToItem(entry, answers, prefix, normProfile, safeSenderBlocklist);
        enrichedItems[idx] = updatedItem;
      }
    }
  }

  return {
    enabled: true,
    evaluatedCount,
    enrichedItems,
    decisionsByKey,
    usage,
  };
}
