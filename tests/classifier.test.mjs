import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  parseListUnsubscribeHeaders,
  classifyMessage,
  classifyInbox,
} from "../src/classifier/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_PATH = path.resolve(__dirname, "../fixtures/anonymized-inbox.json");
const fixtures = JSON.parse(fs.readFileSync(FIXTURES_PATH, "utf8"));

const SPEC_PROFILE = {
  version: 1,
  completedAt: "2026-12-04T19:00:00Z",
  emailAddress: "evangrenda@gmail.com",
  aggressiveness: "ruthless",
  vipSenders: ["family@example.com"],
  vipDomains: ["grenda.ai"],
  keepCategories: ["receipts", "travel", "security", "banking"],
  unsubscribeTargets: [
    "promos",
    "newsletters_selling",
    "cold_sales_outreach",
    "saas_marketing",
  ],
  archiveBehavior: "archive_after_confirm",
  todoBuckets: ["P0 Today", "P1 This Week", "P2 Waiting"],
  whitelistDomains: [],
};

describe("parseListUnsubscribeHeaders (RFC 2369 / RFC 8058)", () => {
  it("parses case-insensitive headers and multi-URI List-Unsubscribe with One-Click", () => {
    const parsed = parseListUnsubscribeHeaders({
      "list-unsubscribe":
        "<mailto:unsub@shop.example?subject=unsubscribe>, <https://shop.example/u/1?t=abc>, <https://backup.shop.example/optout>",
      "LIST-UNSUBSCRIBE-POST": "List-Unsubscribe=One-Click",
      precedence: "bulk",
    });

    assert.deepEqual(parsed.httpsUrls, [
      "https://shop.example/u/1?t=abc",
      "https://backup.shop.example/optout",
    ]);
    assert.deepEqual(parsed.mailtoUrls, [
      "mailto:unsub@shop.example?subject=unsubscribe",
    ]);
    assert.equal(parsed.hasOneClickPost, true);
    assert.equal(parsed.method, "rfc8058");
    assert.equal(parsed.preferredHttpsUrl, "https://shop.example/u/1?t=abc");
    assert.equal(
      parsed.preferredMailtoUrl,
      "mailto:unsub@shop.example?subject=unsubscribe"
    );
    assert.equal(parsed.isBulk, true);
  });

  it("supports Gmail-style [{ name, value }] header arrays and folded RFC 5322 values", () => {
    const parsed = parseListUnsubscribeHeaders([
      {
        name: "List-Unsubscribe",
        value:
          "<mailto:leave@lists.example>,\r\n <https://lists.example/unsub?id=99&lang=en>",
      },
      { name: "List-Id", value: "<weekly.lists.example>" },
    ]);

    assert.deepEqual(parsed.httpsUrls, [
      "https://lists.example/unsub?id=99&lang=en",
    ]);
    assert.deepEqual(parsed.mailtoUrls, ["mailto:leave@lists.example"]);
    assert.equal(parsed.hasOneClickPost, false);
    assert.equal(parsed.method, "web_form");
    assert.equal(parsed.isBulk, true);
  });

  it("strictly rejects javascript:, data:, vbscript:, http: (default), and malformed URLs", () => {
    const parsed = parseListUnsubscribeHeaders({
      "List-Unsubscribe": [
        "<javascript:alert(1)>",
        "<data:text/html,<script>alert(1)</script>>",
        "<http://insecure.example/unsub>",
        "<vbscript:msgbox(1)>",
        "<https://>",
        "<mailto:not-an-email>",
        "<https://valid.example/unsub>",
      ].join(", "),
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });

    assert.deepEqual(parsed.httpsUrls, ["https://valid.example/unsub"]);
    assert.deepEqual(parsed.mailtoUrls, []);
    assert.equal(parsed.method, "rfc8058");
    assert.ok(parsed.unsafeUrls.some((u) => u.url.startsWith("javascript:")));
    assert.ok(parsed.unsafeUrls.some((u) => u.url.startsWith("http://")));
  });

  it("never marks hasOneClickPost true when only javascript: or mailto: is present", () => {
    const jsOnly = parseListUnsubscribeHeaders({
      "List-Unsubscribe": "<javascript:fetch('https://evil.example')>",
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
    assert.equal(jsOnly.hasOneClickPost, false);
    assert.equal(jsOnly.method, "none");
    assert.deepEqual(jsOnly.httpsUrls, []);

    const mailtoOnly = parseListUnsubscribeHeaders({
      "List-Unsubscribe": "<mailto:unsub@legacy.example>",
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
    assert.equal(mailtoOnly.hasOneClickPost, false);
    assert.equal(mailtoOnly.method, "mailto");
  });

  it("rejects insecure http: by default and flags it only if allowUnsafeHttp is true", () => {
    const strictParsed = parseListUnsubscribeHeaders({
      "List-Unsubscribe": "<http://plain.example/unsub>",
    });
    assert.equal(strictParsed.method, "none");
    assert.deepEqual(strictParsed.httpsUrls, []);
    assert.equal(strictParsed.unsafeUrls.length, 1);

    const flaggedParsed = parseListUnsubscribeHeaders(
      { "List-Unsubscribe": "<http://plain.example/unsub>" },
      { allowUnsafeHttp: true }
    );
    assert.deepEqual(flaggedParsed.httpsUrls, []);
    assert.deepEqual(flaggedParsed.httpUnsafeUrls, ["http://plain.example/unsub"]);
    assert.equal(flaggedParsed.method, "web_form");
  });
});

describe("fixtures/anonymized-inbox.json classification", () => {
  it("matches expected category, unsubscribeMethod, todo, and priority for all 7 fixtures", () => {
    assert.equal(fixtures.length, 7);

    for (const msg of fixtures) {
      const actual = classifyMessage(msg, SPEC_PROFILE);
      assert.equal(
        actual.category,
        msg.expected.category,
        `${msg.id}: expected category ${msg.expected.category}, got ${actual.category}`
      );
      assert.equal(
        actual.unsubscribeMethod,
        msg.expected.unsubscribeMethod,
        `${msg.id}: expected unsubscribeMethod ${msg.expected.unsubscribeMethod}, got ${actual.unsubscribeMethod}`
      );
      assert.equal(
        actual.todo,
        msg.expected.todo,
        `${msg.id}: expected todo ${msg.expected.todo}, got ${actual.todo}`
      );
      if (msg.expected.priority !== undefined) {
        assert.equal(
          actual.priority,
          msg.expected.priority,
          `${msg.id}: expected priority ${msg.expected.priority}, got ${actual.priority}`
        );
      }
      if (actual.todo) {
        assert.ok(
          typeof actual.nextAction === "string" && actual.nextAction.length > 0,
          `${msg.id}: expected non-empty nextAction`
        );
      }
    }
  });
});

describe("Safety overrides, cold sales, and ambiguous needs_review", () => {
  it("enforces VIP sender, VIP domain (including subdomains), and whitelistDomains overrides", () => {
    const promoWithVipSender = {
      id: "vip_1",
      from: "Family Member <family@example.com>",
      subject: "40% OFF Flash Sale link I mentioned",
      labels: ["INBOX", "CATEGORY_PROMOTIONS"],
      headers: {
        "List-Unsubscribe": "<https://shop.example/oneclick>",
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
      snippet: "Use code FLASH40 tonight!",
    };
    const res1 = classifyMessage(promoWithVipSender, SPEC_PROFILE);
    assert.equal(res1.protected, true);
    assert.equal(res1.unsubscribeMethod, "vip_protected");
    assert.equal(res1.canAutoUnsubscribe, false);

    const vipSubdomain = {
      id: "vip_2",
      from: "Alerts <ops@alerts.grenda.ai>",
      subject: "Weekly digest",
      headers: {
        "List-Unsubscribe": "<https://alerts.grenda.ai/unsub>",
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
      snippet: "Summary of this week's runs.",
    };
    const res2 = classifyMessage(vipSubdomain, SPEC_PROFILE);
    assert.equal(res2.protected, true);
    assert.equal(res2.unsubscribeMethod, "vip_protected");
    assert.equal(res2.canAutoUnsubscribe, false);

    const whitelisted = {
      id: "wl_1",
      from: "Partner Digest <news@trusted-partner.example>",
      subject: "50% off partner seats",
      labels: ["INBOX", "CATEGORY_PROMOTIONS"],
      headers: {
        "List-Unsubscribe": "<https://trusted-partner.example/unsub>",
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
      snippet: "Limited time offer for partners.",
    };
    const res3 = classifyMessage(whitelisted, {
      ...SPEC_PROFILE,
      whitelistDomains: ["trusted-partner.example"],
    });
    assert.equal(res3.protected, true);
    assert.equal(res3.unsubscribeMethod, "protected_keep");
    assert.equal(res3.canAutoUnsubscribe, false);
  });

  it("protects security, banking, and travel confirmations even with bulk headers", () => {
    const securityAlert = {
      id: "sec_1",
      from: "GitHub Security <noreply@github.example>",
      subject: "Your 2FA verification code",
      labels: ["INBOX", "CATEGORY_UPDATES"],
      headers: {
        "Auto-Submitted": "auto-generated",
        "List-Unsubscribe": "<https://github.example/unsub>",
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
      snippet: "Use verification code 948201. Do not share it.",
    };
    const res = classifyMessage(securityAlert, SPEC_PROFILE);
    assert.equal(res.protected, true);
    assert.equal(res.unsubscribeMethod, "protected_keep");
    assert.equal(res.canAutoUnsubscribe, false);
  });

  it("routes ambiguous emails and conflicting-signal emails to needs_review without auto-unsubscribe", () => {
    const ambiguous = {
      id: "amb_1",
      from: "Pat Morgan <pat@unknown-org.example>",
      subject: "Checking in",
      labels: ["INBOX", "CATEGORY_PERSONAL"],
      headers: {},
      snippet: "Hope your week is going well. Wanted to share this link from yesterday.",
    };
    const res1 = classifyMessage(ambiguous, SPEC_PROFILE);
    assert.equal(res1.category, "needs_review");
    assert.equal(res1.unsubscribeMethod, "never");
    assert.equal(res1.canAutoUnsubscribe, false);

    const conflicting = {
      id: "amb_2",
      from: "Founder <sam@community.example>",
      subject: "Can you review our workshop notes?",
      headers: {
        "List-Unsubscribe": "<https://community.example/unsub>",
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
      snippet: "Please review the draft agenda before tomorrow.",
    };
    const res2 = classifyMessage(conflicting, SPEC_PROFILE);
    assert.equal(res2.category, "needs_review");
    assert.equal(res2.unsubscribeMethod, "never");
    assert.equal(res2.canAutoUnsubscribe, false);
  });
});

describe("classifyInbox deduplication and aggregation", () => {
  it("deduplicates senders cleanly and populates todos, protectedItems, and stats", () => {
    const duplicatedInbox = [
      ...fixtures,
      {
        id: "msg_001b",
        threadId: "thr_001b",
        from: "Megagear Deals <offers@megagear-shop.example>",
        subject: "Last chance: 40% OFF Flash Sale!",
        date: "2026-12-04T10:00:00Z",
        labels: ["INBOX", "CATEGORY_PROMOTIONS"],
        headers: {
          "List-Unsubscribe": "<https://megagear-shop.example/u/oneclick?t=abc123>",
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          Precedence: "bulk",
        },
        snippet: "Shop now before code FLASH40 expires.",
      },
    ];

    const result = classifyInbox(duplicatedInbox, SPEC_PROFILE);

    assert.equal(result.classified.length, 8);
    assert.equal(result.autoCandidates.length, 1);
    assert.equal(result.autoCandidates[0].senderEmail, "offers@megagear-shop.example");
    assert.equal(result.autoCandidates[0].messageCount, 2);
    assert.deepEqual(result.autoCandidates[0].messageIds, ["msg_001", "msg_001b"]);

    // msg_002 (web_form), msg_003 (cold_sales), msg_007 (mailto)
    assert.equal(result.manualCandidates.length, 3);
    assert.equal(result.todos.length, 2);
    assert.equal(result.todos[0].priority, "P0");
    assert.equal(result.todos[1].priority, "P1");

    // msg_004 (receipts) + msg_006 (vipDomains)
    assert.equal(result.protectedItems.length, 2);
    assert.equal(result.stats.totalMessages, 8);
    assert.equal(result.stats.autoCandidateSenders, 1);
    assert.equal(result.stats.manualCandidateSenders, 3);
    assert.equal(result.stats.todoCount, 2);
    assert.equal(result.stats.protectedCount, 2);
  });

  it("holds RFC 8058 candidates in manualCandidates when aggressiveness is review_first", () => {
    const result = classifyInbox(fixtures, {
      ...SPEC_PROFILE,
      aggressiveness: "review_first",
    });
    assert.equal(result.autoCandidates.length, 0);
    assert.equal(result.manualCandidates.length, 4);
  });
});
