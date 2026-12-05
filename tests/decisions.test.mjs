import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { classifyMessage } from "../src/classifier/index.mjs";
import {
  classifyWithDecisions,
  resolveGeminiApiKey,
  DECISIONS_MODEL,
  MAX_BATCH_SIZE,
} from "../src/classifier/decisions.mjs";

const TEST_PROFILE = {
  aggressiveness: "ruthless",
  vipSenders: ["ceo@partner.example"],
  vipDomains: ["grenda.ai"],
  keepCategories: ["receipts", "travel", "security", "banking"],
  whitelistDomains: ["trusted-org.example"],
};

function makeMockClient(resolver) {
  const calls = [];
  return {
    calls,
    decisions: {
      async create(payload) {
        calls.push(payload);
        return resolver(payload, calls.length - 1);
      },
    },
  };
}

describe("resolveGeminiApiKey", () => {
  it("returns trimmed process.env.GEMINI_API_KEY when present", () => {
    const prev = process.env.GEMINI_API_KEY;
    try {
      process.env.GEMINI_API_KEY = "  test-env-key-123  ";
      const key = resolveGeminiApiKey({
        execFileSync() {
          throw new Error("should not call gcloud when env key exists");
        },
      });
      assert.equal(key, "test-env-key-123");
    } finally {
      if (prev === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prev;
    }
  });

  it("falls back to newest enabled gcloud secret version if latest fails and returns null when unavailable", () => {
    const prevKey = process.env.GEMINI_API_KEY;
    const prevFlag = process.env.GCP_SECRET_MANAGER_ENABLED;
    try {
      delete process.env.GEMINI_API_KEY;
      process.env.GCP_SECRET_MANAGER_ENABLED = "true";

      const key = resolveGeminiApiKey({
        execFileSync(_cmd, args) {
          if (args.includes("latest")) {
            throw new Error("DISABLED");
          }
          if (args.includes("list")) {
            return "1\n";
          }
          if (args.includes("access") && args.includes("1")) {
            return "gcloud-enabled-key\n";
          }
          return "";
        },
      });
      assert.equal(key, "gcloud-enabled-key");

      const missing = resolveGeminiApiKey({
        execFileSync() {
          throw new Error("gcloud missing");
        },
      });
      assert.equal(missing, null);
    } finally {
      if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevKey;
      if (prevFlag === undefined) delete process.env.GCP_SECRET_MANAGER_ENABLED;
      else process.env.GCP_SECRET_MANAGER_ENABLED = prevFlag;
    }
  });
});

describe("classifyWithDecisions", () => {
  it("deduplicates by sender, batches up to batchSize (clamped to 150), and tracks 0 output tokens", async () => {
    const items = [
      {
        id: "m1",
        from: "Brand A <promo@brand-a.example>",
        subject: "Spring lineup is live",
        category: "needs_review",
        snippet: "Check out our new collection.",
        headers: {
          "List-Unsubscribe": "<https://brand-a.example/unsub>",
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        },
      },
      {
        id: "m2",
        from: "Brand A <promo@brand-a.example>",
        subject: "Another note from Brand A",
        category: "needs_review",
        snippet: "New arrivals inside.",
        headers: {
          "List-Unsubscribe": "<https://brand-a.example/unsub>",
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        },
      },
      {
        id: "m3",
        from: "Brand B <hi@brand-b.example>",
        subject: "Quarterly update",
        category: "needs_review",
        snippet: "See what shipped.",
      },
      {
        id: "m4",
        from: "Brand C <hi@brand-c.example>",
        subject: "Update from Brand C",
        category: "needs_review",
        snippet: "Limited offer inside.",
      },
    ];

    const client = makeMockClient((payload) => {
      assert.equal(payload.model, DECISIONS_MODEL);
      assert.equal(typeof payload.input, "string");
      const answers = {};
      for (const [qKey, qDef] of Object.entries(payload.questions)) {
        if (qDef.type === "choice") {
          answers[qKey] = { type: "choice", choice: "sales_selling", confidence: 0.93 };
        } else if (qDef.type === "noul") {
          answers[qKey] = { type: "noul", noul: 0.95, confidence: 0.95 };
        } else if (qDef.type === "score") {
          assert.equal(qDef.criteria.length, 4);
          answers[qKey] = {
            type: "score",
            score: 0.05,
            probabilities: { 0: 0.95, 1: 0.05, 2: 0, 3: 0 },
            confidence: 0.95,
          };
        }
      }
      return {
        answers,
        usage: { total_input_tokens: 210, total_output_tokens: 0 },
      };
    });

    // 3 unique senders with batchSize=2 -> 2 forward-pass calls (2 + 1 items)
    const result = await classifyWithDecisions(items, TEST_PROFILE, {
      client,
      batchSize: 2,
    });

    assert.equal(result.enabled, true);
    assert.equal(result.evaluatedCount, 3);
    assert.equal(result.usage.calls, 2);
    assert.equal(result.usage.inputTokens, 420);
    assert.equal(result.usage.outputTokens, 0);

    // First call had 2 items * 3 questions = 6 questions; second had 1 item * 3 = 3 questions
    assert.equal(Object.keys(client.calls[0].questions).length, 6);
    assert.equal(Object.keys(client.calls[1].questions).length, 3);

    // Both deduplicated Brand A items received the sales_promo promotion + rfc8058 auto-unsub
    assert.equal(result.enrichedItems[0].category, "sales_promo");
    assert.equal(result.enrichedItems[0].canAutoUnsubscribe, true);
    assert.equal(result.enrichedItems[0].decisionSource, DECISIONS_MODEL);
    assert.equal(result.enrichedItems[0].decisionConfidence, 0.93);
    assert.equal(result.enrichedItems[1].category, "sales_promo");
    assert.equal(result.enrichedItems[1].canAutoUnsubscribe, true);

    // Verify batchSize clamps at MAX_BATCH_SIZE (150)
    const manyItems = Array.from({ length: 160 }, (_, idx) => ({
      id: `bulk_${idx}`,
      from: `sender${idx}@bulk.example`,
      subject: `Note ${idx}`,
      category: "needs_review",
      snippet: "Promo blast",
    }));
    const largeClient = makeMockClient((payload) => {
      const answers = {};
      for (const [qKey, qDef] of Object.entries(payload.questions)) {
        if (qDef.type === "choice") answers[qKey] = { type: "choice", choice: "automated_fyi", confidence: 0.9 };
        else if (qDef.type === "noul") answers[qKey] = { type: "noul", noul: 0.1, confidence: 0.9 };
        else answers[qKey] = { type: "score", score: 0.1, probabilities: { 0: 0.9, 1: 0.1, 2: 0, 3: 0 }, confidence: 0.9 };
      }
      return { answers, usage: { total_input_tokens: 1000, total_output_tokens: 0 } };
    });
    const largeRes = await classifyWithDecisions(manyItems, TEST_PROFILE, {
      client: largeClient,
      batchSize: 500,
    });
    assert.equal(largeRes.usage.calls, 2);
    assert.equal(Object.keys(largeClient.calls[0].questions).length, MAX_BATCH_SIZE * 3);
    assert.equal(Object.keys(largeClient.calls[1].questions).length, 10 * 3);
  });

  it("enforces calibrated gating (>= 0.92 P(safe_unsub) & >= 0.85 confidence) and keeps < 0.85 in needs_review", async () => {
    const items = [
      {
        id: "promote_ok",
        from: "deals@promo-ok.example",
        subject: "Special member offer",
        category: "needs_review",
        snippet: "Save on annual subscription.",
        headers: {
          "List-Unsubscribe": "<https://promo-ok.example/u>",
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        },
      },
      {
        id: "low_noul",
        from: "updates@low-noul.example",
        subject: "Account offer",
        category: "needs_review",
        snippet: "Your membership perk is ready.",
      },
      {
        id: "low_conf",
        from: "ambig@low-conf.example",
        subject: "Quick note",
        category: "needs_review",
        snippet: "Thought you might want to see this.",
      },
      {
        id: "receipt_safe",
        from: "billing@vendor.example",
        subject: "Statement ready",
        category: "needs_review",
        snippet: "Your monthly billing statement is available.",
      },
    ];

    const client = makeMockClient(() => ({
      answers: {
        i0_cat: { type: "choice", choice: "sales_selling", confidence: 0.86 },
        i0_safe_unsub: { type: "noul", noul: 0.93, confidence: 0.93 },
        i0_urgency: { type: "score", score: 0.1, probabilities: { 0: 0.9, 1: 0.1, 2: 0, 3: 0 }, confidence: 0.9 },

        // P(safe_unsub) = 0.91 (< 0.92) -> MUST stay needs_review
        i1_cat: { type: "choice", choice: "sales_selling", confidence: 0.92 },
        i1_safe_unsub: { type: "noul", noul: 0.91, confidence: 0.91 },
        i1_urgency: { type: "score", score: 0.1, probabilities: { 0: 0.9, 1: 0.1, 2: 0, 3: 0 }, confidence: 0.9 },

        // confidence = 0.84 (< 0.85) -> MUST stay needs_review
        i2_cat: { type: "choice", choice: "sales_selling", confidence: 0.84 },
        i2_safe_unsub: { type: "noul", noul: 0.96, confidence: 0.96 },
        i2_urgency: { type: "score", score: 0.2, probabilities: { 0: 0.8, 1: 0.2, 2: 0, 3: 0 }, confidence: 0.8 },

        // receipt_finance >= 0.85 -> protected_keep
        i3_cat: { type: "choice", choice: "receipt_finance", confidence: 0.95 },
        i3_safe_unsub: { type: "noul", noul: 0.02, confidence: 0.98 },
        i3_urgency: { type: "score", score: 0.1, probabilities: { 0: 0.9, 1: 0.1, 2: 0, 3: 0 }, confidence: 0.9 },
      },
      usage: { total_input_tokens: 300, total_output_tokens: 0 },
    }));

    const result = await classifyWithDecisions(items, TEST_PROFILE, { client });

    assert.equal(result.enrichedItems[0].category, "sales_promo");
    assert.equal(result.enrichedItems[0].canAutoUnsubscribe, true);

    assert.equal(result.enrichedItems[1].category, "needs_review");
    assert.equal(result.enrichedItems[1].canAutoUnsubscribe, false);
    assert.equal(result.enrichedItems[1].unsubscribeMethod, "never");

    assert.equal(result.enrichedItems[2].category, "needs_review");
    assert.equal(result.enrichedItems[2].canAutoUnsubscribe, false);
    assert.equal(result.enrichedItems[2].unsubscribeMethod, "never");

    assert.equal(result.enrichedItems[3].category, "fyi_automated");
    assert.equal(result.enrichedItems[3].protected, true);
    assert.equal(result.enrichedItems[3].unsubscribeMethod, "protected_keep");
    assert.equal(result.enrichedItems[3].canAutoUnsubscribe, false);
  });

  it("never overrides VIP or protected receipt/security/banking items", async () => {
    const vipClassified = classifyMessage(
      {
        id: "vip_1",
        from: "VIP Family <mom@grenda.ai>",
        subject: "Check this holiday deal",
        snippet: "40% off flash sale — should we book?",
        headers: {
          "List-Unsubscribe": "<https://grenda.ai/unsub>",
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        },
      },
      TEST_PROFILE
    );
    const receiptClassified = classifyMessage(
      {
        id: "rcpt_1",
        from: "Stripe <receipts@stripe.example>",
        subject: "Your receipt from Acme (#4421)",
        snippet: "Amount paid: $49.00. No action needed.",
      },
      TEST_PROFILE
    );
    const rawVip = {
      id: "vip_raw",
      from: "CEO <ceo@partner.example>",
      subject: "Quick update",
      category: "needs_review",
      snippet: "Wanted to share this link.",
    };
    const nonProtected = {
      id: "other_1",
      from: "promo@shop.example",
      subject: "Big promo",
      category: "needs_review",
      snippet: "Shop now",
    };

    const client = makeMockClient((payload) => {
      // Only 1 non-protected item should be evaluated
      assert.equal(Object.keys(payload.questions).length, 3);
      assert.ok(payload.input.includes("promo@shop.example"));
      assert.ok(!payload.input.includes("mom@grenda.ai"));
      assert.ok(!payload.input.includes("receipts@stripe.example"));
      assert.ok(!payload.input.includes("ceo@partner.example"));
      return {
        answers: {
          i0_cat: { type: "choice", choice: "sales_selling", confidence: 0.99 },
          i0_safe_unsub: { type: "noul", noul: 0.99, confidence: 0.99 },
          i0_urgency: { type: "score", score: 0.0, probabilities: { 0: 1, 1: 0, 2: 0, 3: 0 }, confidence: 1 },
        },
        usage: { total_input_tokens: 90, total_output_tokens: 0 },
      };
    });

    const result = await classifyWithDecisions(
      [vipClassified, receiptClassified, rawVip, nonProtected],
      TEST_PROFILE,
      { client }
    );

    assert.equal(result.evaluatedCount, 1);
    assert.equal(result.enrichedItems[0].protected, true);
    assert.equal(result.enrichedItems[0].unsubscribeMethod, "vip_protected");
    assert.equal(result.enrichedItems[1].protected, true);
    assert.equal(result.enrichedItems[1].unsubscribeMethod, "protected_keep");
    assert.equal(result.enrichedItems[2].category, "needs_review");
    assert.equal(Boolean(result.enrichedItems[2].canAutoUnsubscribe), false);
    assert.equal(result.enrichedItems[3].category, "sales_promo");
  });

  it("promotes noreply@ event attendee inquiries to actionable_todo with calibrated P0/P1/P2 priority", async () => {
    const lumaRaw = {
      id: "luma_1",
      from: "Luma <noreply@lu.ma>",
      subject: "New message from guest Maya on Neon Builders Night",
      labels: ["INBOX", "CATEGORY_UPDATES"],
      headers: { "Auto-Submitted": "auto-generated" },
      snippet: "Maya asked: Hey! Is there bike parking at the venue or should we arrive earlier?",
    };
    const lumaP1 = classifyMessage(lumaRaw, TEST_PROFILE);
    const lumaP0 = {
      id: "luma_2",
      from: "Eventbrite <noreply@eventbrite.example>",
      subject: "Urgent speaker question for tonight's event",
      category: "fyi_automated",
      snippet: "Speaker needs the door code before 5pm today.",
    };
    const lumaP2 = {
      id: "luma_3",
      from: "GitHub <noreply@github.example>",
      subject: "Review requested when you get a chance",
      category: "needs_review",
      snippet: "No rush — take a look next week.",
    };

    // Confirm deterministic pass placed luma_1 into fyi_automated because of noreply@
    assert.equal(lumaP1.category, "fyi_automated");

    const client = makeMockClient((payload) => {
      assert.ok(payload.input.includes("bike parking"));
      return {
      answers: {
        // Even if choice leaned automated_fyi, score >= 2 promotes to actionable_todo (P1)
        i0_cat: { type: "choice", choice: "automated_fyi", confidence: 0.6 },
        i0_safe_unsub: { type: "noul", noul: 0.02, confidence: 0.98 },
        i0_urgency: {
          type: "score",
          score: 2.05,
          probabilities: { 0: 0.02, 1: 0.08, 2: 0.73, 3: 0.17 },
          confidence: 0.73,
        },

        // choice=actionable_todo + score >= 2.5 -> P0
        i1_cat: { type: "choice", choice: "actionable_todo", confidence: 0.94 },
        i1_safe_unsub: { type: "noul", noul: 0.01, confidence: 0.99 },
        i1_urgency: {
          type: "score",
          score: 2.88,
          probabilities: { 0: 0, 1: 0.01, 2: 0.10, 3: 0.89 },
          confidence: 0.89,
        },

        // choice=actionable_todo + low urgency score -> P2
        i2_cat: { type: "choice", choice: "actionable_todo", confidence: 0.89 },
        i2_safe_unsub: { type: "noul", noul: 0.01, confidence: 0.99 },
        i2_urgency: {
          type: "score",
          score: 1.05,
          probabilities: { 0: 0.05, 1: 0.85, 2: 0.10, 3: 0 },
          confidence: 0.85,
        },
      },
      usage: { total_input_tokens: 280, total_output_tokens: 0 },
      };
    });

    const result = await classifyWithDecisions([lumaP1, lumaP0, lumaP2], TEST_PROFILE, {
      client,
      messagesById: new Map([[lumaRaw.id, lumaRaw]]),
    });

    assert.equal(result.enrichedItems[0].category, "actionable_todo");
    assert.equal(result.enrichedItems[0].todo, true);
    assert.equal(result.enrichedItems[0].priority, "P1");
    assert.equal(result.enrichedItems[0].unsubscribeMethod, "never");
    assert.equal(result.enrichedItems[0].canAutoUnsubscribe, false);

    assert.equal(result.enrichedItems[1].category, "actionable_todo");
    assert.equal(result.enrichedItems[1].todo, true);
    assert.equal(result.enrichedItems[1].priority, "P0");

    assert.equal(result.enrichedItems[2].category, "actionable_todo");
    assert.equal(result.enrichedItems[2].todo, true);
    assert.equal(result.enrichedItems[2].priority, "P2");
  });

  it("gracefully returns deterministic passthrough when no API key is available or API call errors", async () => {
    const items = [
      { id: "x1", from: "a@b.example", subject: "Hello", category: "needs_review" },
    ];

    const noKeyRes = await classifyWithDecisions(items, TEST_PROFILE, { apiKey: null });
    assert.equal(noKeyRes.enabled, false);
    assert.equal(noKeyRes.evaluatedCount, 0);
    assert.deepEqual(noKeyRes.usage, { inputTokens: 0, outputTokens: 0, calls: 0 });
    assert.deepEqual(noKeyRes.decisionsByKey, {});
    assert.equal(noKeyRes.enrichedItems.length, 1);
    assert.equal(noKeyRes.enrichedItems[0].category, "needs_review");

    const errorClient = makeMockClient(async () => {
      throw new Error("Simulated transient 503");
    });
    const errRes = await classifyWithDecisions(items, TEST_PROFILE, { client: errorClient });
    assert.equal(errRes.enabled, true);
    assert.equal(errRes.evaluatedCount, 0);
    assert.equal(errRes.enrichedItems[0].category, "needs_review");
  });
});
