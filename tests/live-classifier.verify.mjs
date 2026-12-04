/**
 * Multi-suite real-format live verification for classifier & RFC 2369/8058 parser.
 * Runs >= 3 distinct email suites (18 varied real-format cases), asserting zero false-positive
 * unsubscribes on VIPs, receipts, security/travel/banking, and real human messages.
 * Prints exact `LIVE_VERIFY: <passed>/<total> passed`.
 */

import { classifyInbox, parseListUnsubscribeHeaders } from "../src/classifier/index.mjs";

const PROFILE = {
  version: 1,
  completedAt: "2026-12-04T19:00:00Z",
  emailAddress: "evangrenda@gmail.com",
  aggressiveness: "ruthless",
  vipSenders: ["ceo@acme-partner.example", "family@example.com"],
  vipDomains: ["grenda.ai"],
  keepCategories: ["receipts", "travel", "security", "banking"],
  whitelistDomains: ["trusted-oss.example"],
};

const SUITES = [
  {
    name: "Suite 1: Commercial Promos, RFC 8058, Folded Multi-URI & Unsafe Headers",
    cases: [
      {
        msg: {
          id: "s1_1",
          threadId: "t1_1",
          from: "CloudDeals <offers@gearvault.example>",
          subject: "Cyber Week: 35% OFF Mechanical Keyboards",
          date: "2026-12-04T07:00:00Z",
          labels: ["INBOX", "CATEGORY_PROMOTIONS"],
          headers: [
            {
              name: "list-unsubscribe",
              value:
                "<mailto:leave@gearvault.example?subject=stop>,\r\n <https://gearvault.example/oneclick?tok=xyz>",
            },
            { name: "list-unsubscribe-post", value: "List-Unsubscribe=One-Click" },
            { name: "Precedence", value: "bulk" },
          ],
          snippet: "Use promo code CYBER35 before midnight. Limited time offer!",
        },
        expect: {
          category: "sales_promo",
          unsubscribeMethod: "rfc8058",
          canAutoUnsubscribe: true,
          protected: false,
        },
      },
      {
        msg: {
          id: "s1_2",
          threadId: "t1_2",
          from: "SaaS Analytics <growth@metricpulse.example>",
          subject: "Unlock 10x conversion rate on our enterprise plan",
          date: "2026-12-04T06:00:00Z",
          labels: ["INBOX", "CATEGORY_PROMOTIONS"],
          headers: {
            "List-Unsubscribe":
              "<javascript:alert(1)>, <https://metricpulse.example/prefs?u=19>",
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          },
          snippet: "Book a 15-min demo to see why teams switch to MetricPulse.",
        },
        expect: {
          category: "sales_promo",
          unsubscribeMethod: "rfc8058",
          preferredHttpsUrl: "https://metricpulse.example/prefs?u=19",
          canAutoUnsubscribe: true,
          protected: false,
        },
      },
      {
        msg: {
          id: "s1_3",
          threadId: "t1_3",
          from: "Preference Club <marketing@urbanthreads.example>",
          subject: "Winter Clearance — 50% off coats",
          date: "2026-12-04T05:00:00Z",
          labels: ["INBOX", "CATEGORY_PROMOTIONS"],
          headers: {
            "List-Unsubscribe": "<https://urbanthreads.example/manage-preferences>",
          },
          snippet: "Shop now with free shipping over $50.",
        },
        expect: {
          category: "sales_promo",
          unsubscribeMethod: "web_form",
          canAutoUnsubscribe: false,
          protected: false,
        },
      },
      {
        msg: {
          id: "s1_4",
          threadId: "t1_4",
          from: "Legacy Retail <newsletter@classicmart.example>",
          subject: "Weekly Member Deals Inside",
          date: "2026-12-04T04:00:00Z",
          labels: ["INBOX", "CATEGORY_PROMOTIONS"],
          headers: {
            "List-Unsubscribe": "<mailto:unsub@classicmart.example?subject=Unsub>",
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          },
          snippet: "Seasonal markdowns on home goods.",
        },
        expect: {
          // One-Click header without valid https: MUST downgrade to mailto
          category: "sales_promo",
          unsubscribeMethod: "mailto",
          canAutoUnsubscribe: false,
          protected: false,
        },
      },
      {
        msg: {
          id: "s1_5",
          threadId: "t1_5",
          from: "Sketchy Blast <promo@bad-uri.example>",
          subject: "Flash sale 70% off today",
          date: "2026-12-04T03:00:00Z",
          labels: ["INBOX", "CATEGORY_PROMOTIONS"],
          headers: {
            "List-Unsubscribe":
              "<data:text/html,hi>, <http://insecure.bad-uri.example/unsub>",
          },
          snippet: "Buy now before deals expire!",
        },
        expect: {
          category: "sales_promo",
          unsubscribeMethod: "none",
          canAutoUnsubscribe: false,
          protected: false,
        },
      },
      {
        msg: {
          id: "s1_6",
          threadId: "t1_6",
          from: "Travel Deals <deals@budgetfly.example>",
          subject: "Flash sale: 40% off flights to Cancun!",
          date: "2026-12-04T02:00:00Z",
          labels: ["INBOX", "CATEGORY_PROMOTIONS"],
          headers: {
            "List-Unsubscribe": "<https://budgetfly.example/oneclick>",
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          },
          snippet: "Book now! Limited time flight deals starting at $99.",
        },
        expect: {
          // Flight promo blast must NOT be protected as confirmed travel
          category: "sales_promo",
          unsubscribeMethod: "rfc8058",
          canAutoUnsubscribe: true,
          protected: false,
        },
      },
    ],
  },
  {
    name: "Suite 2: Disguised 1:1 Cold Sales & SDR Outreach Variants",
    cases: [
      {
        msg: {
          id: "s2_1",
          threadId: "t2_1",
          from: "Taylor Brooks <taylor@pipelinerocket.example>",
          subject: "Quick question about your Q2 outbound pipeline",
          date: "2026-12-04T08:00:00Z",
          labels: ["INBOX", "CATEGORY_PERSONAL"],
          headers: {},
          snippet:
            "Hey — bumping this to the top of your inbox. Open to a quick 15-min chat about cutting SDR costs 50%?",
        },
        expect: {
          category: "cold_sales",
          unsubscribeMethod: "none",
          canAutoUnsubscribe: false,
          todo: false,
        },
      },
      {
        msg: {
          id: "s2_2",
          threadId: "t2_2",
          from: "Morgan Vance <morgan@leadforge.example>",
          subject: "Re: Intro & ROI benchmark",
          date: "2026-12-04T07:30:00Z",
          labels: ["INBOX", "CATEGORY_PERSONAL"],
          headers: {},
          snippet:
            "Just following up on my last note. We help teams boost revenue and scale outbound. Here is my link: https://calendly.com/morgan/15min — reply stop to opt out.",
        },
        expect: {
          category: "cold_sales",
          unsubscribeMethod: "none",
          canAutoUnsubscribe: false,
          todo: false,
        },
      },
      {
        msg: {
          id: "s2_3",
          threadId: "t2_3",
          from: "Devon Patel <devon@scaleops.example>",
          subject: "Permission to close your file?",
          date: "2026-12-04T06:45:00Z",
          labels: ["INBOX", "CATEGORY_PERSONAL"],
          headers: {},
          snippet:
            "Circling back one last time. Worth a quick call to walk through our BDR automation case study?",
        },
        expect: {
          category: "cold_sales",
          unsubscribeMethod: "none",
          canAutoUnsubscribe: false,
          todo: false,
        },
      },
      {
        msg: {
          id: "s2_4",
          threadId: "t2_4",
          from: "Casey Lin <casey@apollo-drip.example>",
          subject: "Noticed your team is hiring engineers",
          date: "2026-12-04T06:15:00Z",
          labels: ["INBOX", "CATEGORY_PERSONAL"],
          headers: {
            "List-Unsubscribe": "<https://apollo-drip.example/optout?id=77>",
          },
          snippet:
            "We help companies like yours save 40% on prospecting. Book a demo this week?",
        },
        expect: {
          category: "sales_promo",
          unsubscribeMethod: "web_form",
          canAutoUnsubscribe: false,
          todo: false,
        },
      },
      {
        msg: {
          id: "s2_5",
          threadId: "t2_5",
          from: "Riley Chen <riley@growthagency.example>",
          subject: "Who handles demand gen at your org?",
          date: "2026-12-04T05:30:00Z",
          labels: ["INBOX", "CATEGORY_PERSONAL"],
          headers: {},
          snippet:
            "Reaching out because we help SaaS companies improve lead gen conversion rate by 3x. Grab 15 mins on cal.com/riley?",
        },
        expect: {
          category: "cold_sales",
          unsubscribeMethod: "none",
          canAutoUnsubscribe: false,
          todo: false,
        },
      },
    ],
  },
  {
    name: "Suite 3: Mixed Human, VIP, Receipts, Travel, Security, Banking & Ambiguous Edge Cases",
    cases: [
      {
        msg: {
          id: "s3_1",
          threadId: "t3_1",
          from: "CEO Partner <ceo@acme-partner.example>",
          subject: "40% OFF conference sponsorship — want to split a booth?",
          date: "2026-12-04T09:00:00Z",
          labels: ["INBOX", "CATEGORY_PERSONAL"],
          headers: {
            "List-Unsubscribe": "<https://acme-partner.example/unsub>",
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          },
          snippet: "Let me know by Friday if you want to co-sponsor.",
        },
        expect: {
          category: "actionable_todo",
          unsubscribeMethod: "vip_protected",
          canAutoUnsubscribe: false,
          protected: true,
          todo: true,
        },
      },
      {
        msg: {
          id: "s3_2",
          threadId: "t3_2",
          from: "Uncle Bob <bob@grenda.ai>",
          subject: "Thanksgiving photos",
          date: "2026-12-04T08:40:00Z",
          labels: ["INBOX", "CATEGORY_PERSONAL"],
          headers: {},
          snippet: "Can you share the album link this week?",
        },
        expect: {
          category: "actionable_todo",
          unsubscribeMethod: "vip_protected",
          canAutoUnsubscribe: false,
          protected: true,
          todo: true,
          priority: "P1",
        },
      },
      {
        msg: {
          id: "s3_3",
          threadId: "t3_3",
          from: "Trusted OSS <digest@trusted-oss.example>",
          subject: "Monthly release notes & discount",
          date: "2026-12-04T08:20:00Z",
          labels: ["INBOX", "CATEGORY_UPDATES"],
          headers: {
            "List-Unsubscribe": "<https://trusted-oss.example/oneclick>",
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          },
          snippet: "Release 4.2 is out. No action needed.",
        },
        expect: {
          category: "fyi_automated",
          unsubscribeMethod: "protected_keep",
          canAutoUnsubscribe: false,
          protected: true,
          todo: false,
        },
      },
      {
        msg: {
          id: "s3_4",
          threadId: "t3_4",
          from: "AWS Billing <billing@aws.example>",
          subject: "Your invoice #99210 is available",
          date: "2026-12-04T08:10:00Z",
          labels: ["INBOX", "CATEGORY_UPDATES"],
          headers: { "Auto-Submitted": "auto-generated" },
          snippet: "Amount paid: $142.18. For your records only.",
        },
        expect: {
          category: "fyi_automated",
          unsubscribeMethod: "protected_keep",
          canAutoUnsubscribe: false,
          protected: true,
          todo: false,
        },
      },
      {
        msg: {
          id: "s3_5",
          threadId: "t3_5",
          from: "United Airlines <receipts@united.example>",
          subject: "Flight confirmation & boarding pass — SFO to JFK",
          date: "2026-12-04T08:05:00Z",
          labels: ["INBOX", "CATEGORY_UPDATES"],
          headers: { "Auto-Submitted": "auto-generated" },
          snippet: "Confirmation code K9X4LM. Check-in is open.",
        },
        expect: {
          category: "fyi_automated",
          unsubscribeMethod: "protected_keep",
          canAutoUnsubscribe: false,
          protected: true,
          todo: false,
        },
      },
      {
        msg: {
          id: "s3_6",
          threadId: "t3_6",
          from: "Chase Alerts <alerts@chase.example>",
          subject: "Security alert: New sign-in & bank statement ready",
          date: "2026-12-04T08:00:00Z",
          labels: ["INBOX", "CATEGORY_UPDATES"],
          headers: { "Auto-Submitted": "auto-generated" },
          snippet: "Verification code: 441920. No action needed if this was you.",
        },
        expect: {
          category: "fyi_automated",
          unsubscribeMethod: "protected_keep",
          canAutoUnsubscribe: false,
          protected: true,
          todo: false,
        },
      },
      {
        msg: {
          id: "s3_7",
          threadId: "t3_7",
          from: "Elena Vance <elena@design-team.example>",
          subject: "Need your sign-off on release PR #418 before 4pm today",
          date: "2026-12-04T09:30:00Z",
          labels: ["INBOX", "CATEGORY_PERSONAL"],
          headers: {},
          snippet: "Can you review the final diff and approve before 4pm today?",
        },
        expect: {
          category: "actionable_todo",
          unsubscribeMethod: "never",
          canAutoUnsubscribe: false,
          protected: false,
          todo: true,
          priority: "P0",
        },
      },
      {
        msg: {
          id: "s3_8",
          threadId: "t3_8",
          from: "Unknown Contact <jamie@random-club.example>",
          subject: "Community meetup notes",
          date: "2026-12-04T07:45:00Z",
          labels: ["INBOX", "CATEGORY_PERSONAL"],
          headers: {
            "List-Unsubscribe": "<https://random-club.example/oneclick>",
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          },
          snippet: "Could you confirm if you're attending next month?",
        },
        expect: {
          // Conflicting signal (List-Unsubscribe + direct request) -> needs_review, NEVER auto-unsub
          category: "needs_review",
          unsubscribeMethod: "never",
          canAutoUnsubscribe: false,
          protected: false,
          todo: false,
        },
      },
    ],
  },
];

let total = 0;
let passed = 0;
let falsePositiveUnsubs = 0;

for (const suite of SUITES) {
  console.log(`\n--- ${suite.name} ---`);
  const messages = suite.cases.map((c) => c.msg);
  const inboxResult = classifyInbox(messages, PROFILE);

  const byId = new Map(inboxResult.classified.map((item) => [item.id, item]));

  for (const testCase of suite.cases) {
    total += 1;
    const actual = byId.get(testCase.msg.id);
    const failures = [];

    if (!actual) {
      failures.push("missing classification output");
    } else {
      for (const [k, expectedVal] of Object.entries(testCase.expect)) {
        if (k === "preferredHttpsUrl") {
          if (actual.headersParsed.preferredHttpsUrl !== expectedVal) {
            failures.push(
              `preferredHttpsUrl: expected ${expectedVal}, got ${actual.headersParsed.preferredHttpsUrl}`
            );
          }
        } else if (actual[k] !== expectedVal) {
          failures.push(`${k}: expected ${expectedVal}, got ${actual[k]}`);
        }
      }

      // Safety invariant: VIPs, protected keep-categories, actionable_todo, and needs_review
      // must NEVER appear in autoCandidates or manualCandidates.
      const isProtectedOrHuman =
        actual.protected ||
        actual.category === "actionable_todo" ||
        actual.category === "needs_review" ||
        actual.category === "fyi_automated";

      if (isProtectedOrHuman) {
        const inAuto = inboxResult.autoCandidates.some((c) =>
          c.messageIds.includes(testCase.msg.id)
        );
        const inManual = inboxResult.manualCandidates.some((c) =>
          c.messageIds.includes(testCase.msg.id)
        );
        if (inAuto || inManual || actual.canAutoUnsubscribe) {
          falsePositiveUnsubs += 1;
          failures.push("FALSE POSITIVE UNSUBSCRIBE on protected/human/needs_review message");
        }
      }
    }

    if (failures.length === 0) {
      passed += 1;
      console.log(`  ✓ ${testCase.msg.id} (${actual.category} / ${actual.unsubscribeMethod})`);
    } else {
      console.error(`  ✗ ${testCase.msg.id}: ${failures.join("; ")}`);
    }
  }
}

// Sanity check direct header parser invocation
const headerSmoke = parseListUnsubscribeHeaders({
  "List-Unsubscribe": "<javascript:alert(1)>, <https://ok.example/u>",
  "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
});
if (headerSmoke.method !== "rfc8058" || headerSmoke.httpsUrls.length !== 1) {
  console.error("Header parser smoke check failed");
  process.exit(1);
}

console.log(`\nFalse-positive unsubscribes on VIPs/receipts/humans: ${falsePositiveUnsubs}`);
console.log(`LIVE_VERIFY: ${passed}/${total} passed`);

if (passed !== total || falsePositiveUnsubs > 0) {
  process.exit(1);
}
