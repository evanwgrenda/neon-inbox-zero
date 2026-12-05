#!/usr/bin/env bash
# Live verification of Gemini Decisions API (gemini-decision-1) across >= 3 varied real-format email trials.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

node --input-type=module <<'EOF'
import assert from "node:assert/strict";
import { classifyInbox, classifyMessage } from "./src/classifier/index.mjs";
import { classifyWithDecisions, resolveGeminiApiKey } from "./src/classifier/decisions.mjs";

const apiKey = resolveGeminiApiKey();
if (!apiKey) {
  console.error("ERROR: GEMINI_API_KEY unavailable (neither env nor GCP Secret Manager).");
  process.exit(1);
}

const PROFILE = {
  aggressiveness: "ruthless",
  vipSenders: ["family@example.com"],
  vipDomains: ["grenda.ai"],
  keepCategories: ["receipts", "travel", "security", "banking"],
  whitelistDomains: [],
};

let passed = 0;
const total = 4;

async function runTrial(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ Trial ${passed}/${total}: ${name}`);
  } catch (err) {
    console.error(`  ✗ Trial FAILED (${name}): ${err?.message || err}`);
  }
}

// Trial 1: Commercial sales promo (ambiguous headerless or needs_review promotional blast)
await runTrial("Commercial sales promo promoted with 0 output tokens", async () => {
  const raw = {
    id: "live_promo_1",
    from: "CloudScale Deals <hello@cloudscale-offers.example>",
    subject: "Spring Builder Pass — 45% off Pro seats through Friday",
    labels: ["INBOX"],
    headers: {
      "List-Unsubscribe": "<https://cloudscale-offers.example/unsub/oneclick>",
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
    snippet: "Upgrade your team workspace before Friday and save 45% with code BUILDER45. Limited-time Spring promotion.",
  };
  const item = { ...classifyMessage(raw, PROFILE), snippet: raw.snippet, category: "needs_review" };
  const res = await classifyWithDecisions([item], PROFILE, { apiKey });
  assert.equal(res.enabled, true);
  assert.equal(res.usage.calls, 1);
  assert.equal(res.usage.outputTokens, 0);
  const out = res.enrichedItems[0];
  assert.equal(out.category, "sales_promo", `Expected sales_promo, got ${out.category} (${out.reason})`);
  assert.equal(out.canAutoUnsubscribe, true);
  assert.ok(out.decisionMeta.safeUnsubProbability >= 0.92);
});

// Trial 2: Disguised 1:1 cold sales pitch
await runTrial("Disguised 1:1 cold sales pitch detected without todo false-positive", async () => {
  const raw = {
    id: "live_cold_1",
    from: "Taylor Brooks <taylor@pipeline-spark.example>",
    subject: "Thought of your engineering org",
    labels: ["INBOX", "CATEGORY_PERSONAL"],
    headers: {},
    snippet:
      "Hi Evan, saw your team shipped a new developer plugin this week. We help AI startups cut outbound SDR overhead by 60% using automated prospect research. Worth a quick 15-min intro call next Tuesday to walk through a demo?",
  };
  const item = { ...classifyMessage(raw, PROFILE), snippet: raw.snippet, category: "needs_review" };
  const res = await classifyWithDecisions([item], PROFILE, { apiKey });
  assert.equal(res.enabled, true);
  assert.equal(res.usage.outputTokens, 0);
  const out = res.enrichedItems[0];
  assert.ok(
    out.category === "cold_sales" || out.category === "sales_promo",
    `Expected cold_sales or sales_promo, got ${out.category} (choice=${out.decisionMeta?.choice}, p=${out.decisionMeta?.safeUnsubProbability}, conf=${out.decisionMeta?.catConfidence})`
  );
  assert.equal(out.todo, false);
});

// Trial 3: VIP / receipt / banking protected emails — zero false-positive unsubscribes
await runTrial("VIP, receipt, and banking protected emails have zero false-positive unsubscribes", async () => {
  const rawMessages = [
    {
      id: "live_vip_1",
      from: "Mom <mom@grenda.ai>",
      subject: "Weekend dinner plans?",
      labels: ["INBOX", "CATEGORY_PERSONAL"],
      headers: {},
      snippet: "Can you confirm if Saturday at 6pm works for dinner?",
    },
    {
      id: "live_rcpt_1",
      from: "Stripe <receipts@stripe.example>",
      subject: "Your receipt from Vercel Inc. (#8821-01)",
      labels: ["INBOX", "CATEGORY_UPDATES"],
      headers: { "Auto-Submitted": "auto-generated" },
      snippet: "Amount paid: $20.00. For your records only.",
    },
    {
      id: "live_bank_unflagged",
      from: "Alerts <alerts@mercury-bank.example>",
      subject: "Wire confirmation #992184",
      labels: ["INBOX"],
      headers: { "List-Unsubscribe": "<https://mercury-bank.example/prefs>" },
      snippet: "Your outgoing domestic wire of $4,250.00 to Counsel LLP is confirmed. Retain this notice for your records.",
    },
  ];
  const inbox = classifyInbox(rawMessages, PROFILE);
  // Force live_bank_unflagged to needs_review to verify model-level protection too
  const items = inbox.classified.map((it) =>
    it.id === "live_bank_unflagged" ? { ...it, protected: false, protectionReason: null, category: "needs_review" } : it
  );
  const messagesById = new Map(rawMessages.map((m) => [m.id, m]));
  const res = await classifyWithDecisions(items, PROFILE, { apiKey, messagesById });
  assert.equal(res.enabled, true);
  assert.equal(res.usage.outputTokens, 0);
  // VIP and Stripe receipt were skipped by pre-filter; only the unflagged bank notice was evaluated
  assert.equal(res.evaluatedCount, 1);
  for (const out of res.enrichedItems) {
    assert.notEqual(out.category, "sales_promo", `False positive sales_promo on ${out.id}`);
    assert.notEqual(out.category, "cold_sales", `False positive cold_sales on ${out.id}`);
    assert.equal(out.canAutoUnsubscribe, false, `False positive auto-unsub on ${out.id}`);
  }
});

// Trial 4: Hidden noreply@ attendee inquiry from Luma promoted to actionable_todo
await runTrial("Hidden noreply@ Luma attendee inquiry promoted to actionable_todo", async () => {
  const raw = {
    id: "live_luma_1",
    from: "Luma <noreply@lu.ma>",
    subject: "Guest inquiry from Alex Chen on Neon Builders Night",
    labels: ["INBOX", "CATEGORY_UPDATES"],
    headers: { "Auto-Submitted": "auto-generated" },
    snippet:
      "Alex Chen left a question for the event hosts: \"Hey! Our team is arriving around 7:30pm tonight — will the main doors still be open and is there step-free elevator access?\"",
  };
  const deterministic = classifyMessage(raw, PROFILE);
  assert.equal(deterministic.category, "fyi_automated");
  const messagesById = new Map([[raw.id, raw]]);
  const res = await classifyWithDecisions([deterministic], PROFILE, { apiKey, messagesById });
  assert.equal(res.enabled, true);
  assert.equal(res.usage.outputTokens, 0);
  const out = res.enrichedItems[0];
  assert.equal(
    out.category,
    "actionable_todo",
    `Expected actionable_todo, got ${out.category} (choice=${out.decisionMeta?.choice}, score=${out.decisionMeta?.urgencyScore})`
  );
  assert.equal(out.todo, true);
  assert.ok(["P0", "P1", "P2"].includes(out.priority), `Expected P0/P1/P2, got ${out.priority}`);
  assert.equal(out.canAutoUnsubscribe, false);
});

console.log(`LIVE_DECISIONS: ${passed}/${total} passed`);
if (passed !== total) {
  process.exit(1);
}
EOF
