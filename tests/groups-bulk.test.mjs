import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildEmailGroups,
  groupSendersByMode,
  getVolumeTier,
} from '../src/classifier/groups.mjs';
import { classifyInbox } from '../src/classifier/index.mjs';
import {
  parseArgs,
  enrichClassifiedWithDecisions,
} from '../scripts/scan-all-gmail.mjs';

function makeSyntheticClassifiedItem({
  index,
  senderIndex,
  category = 'sales_promo',
  protectionReason = null,
  unsubscribeMethod = 'rfc8058',
  httpsUrl = null,
  mailtoUrl = null,
  decisionConfidence = undefined,
  decisionSource = undefined,
  date = '2026-12-04T12:00:00Z',
}) {
  const senderDomain = `sender-${senderIndex}.example`;
  const senderEmail = `alerts@sender-${senderIndex}.example`;
  const msgId = `msg_${index}`;
  const threadId = `thr_${index}`;

  return {
    id: msgId,
    threadId,
    from: `Sender ${senderIndex} <${senderEmail}>`,
    senderDisplay: `Sender ${senderIndex}`,
    senderEmail,
    senderDomain,
    subject: `Subject ${index} from Sender ${senderIndex}`,
    date,
    category,
    unsubscribeMethod,
    canAutoUnsubscribe: unsubscribeMethod === 'rfc8058',
    todo: category === 'actionable_todo',
    priority: category === 'actionable_todo' ? 'P1' : null,
    nextAction: category === 'actionable_todo' ? `Reply to Sender ${senderIndex}` : null,
    protected: Boolean(protectionReason),
    protectionReason,
    headersParsed: {
      method: unsubscribeMethod,
      preferredHttpsUrl: httpsUrl,
      preferredMailtoUrl: mailtoUrl,
    },
    isBulk: unsubscribeMethod !== 'none',
    reason: 'synthetic',
    ...(decisionConfidence !== undefined ? { decisionConfidence } : {}),
    ...(decisionSource !== undefined ? { decisionSource } : {}),
  };
}

describe('bulk email grouping engine (10,000+ messages across 600 senders)', () => {
  it('groups 10,320 synthetic messages across 600 senders without dropping top senders and preserves all metadata', () => {
    const classified = [];
    let msgCounter = 0;

    // 220 top_20plus senders * 38 msgs = 8,360
    // 200 medium_5_to_19 senders * 8 msgs = 1,600
    // 180 low_1_to_4 senders * 2 msgs = 360
    // Total: 600 senders, 10,320 messages
    for (let s = 0; s < 600; s += 1) {
      const count = s < 220 ? 38 : s < 420 ? 8 : 2;
      let category = 'sales_promo';
      let protectionReason = null;
      let unsubscribeMethod = 'rfc8058';
      let httpsUrl = `https://sender-${s}.example/unsub`;
      let mailtoUrl = `mailto:unsub@sender-${s}.example`;
      let decisionConfidence;
      let decisionSource;

      if (s % 12 === 1) {
        category = 'cold_sales';
        unsubscribeMethod = 'none';
        httpsUrl = null;
        mailtoUrl = null;
      } else if (s % 12 === 2) {
        category = 'sales_promo';
        unsubscribeMethod = 'mailto';
        httpsUrl = null;
      } else if (s % 12 === 3) {
        category = 'sales_promo';
        unsubscribeMethod = 'web_form';
        mailtoUrl = null;
      } else if (s % 12 === 4) {
        category = 'actionable_todo';
        unsubscribeMethod = 'never';
        httpsUrl = null;
        mailtoUrl = null;
      } else if (s % 12 === 5) {
        category = 'fyi_automated';
        protectionReason = 'keep_category:receipts';
        unsubscribeMethod = 'protected_keep';
        httpsUrl = null;
        mailtoUrl = null;
      } else if (s % 12 === 6) {
        category = 'fyi_automated';
        protectionReason = 'keep_category:travel';
        unsubscribeMethod = 'protected_keep';
        httpsUrl = null;
        mailtoUrl = null;
      } else if (s % 12 === 7) {
        category = 'fyi_automated';
        protectionReason = 'keep_category:security';
        unsubscribeMethod = 'protected_keep';
        httpsUrl = null;
        mailtoUrl = null;
      } else if (s % 12 === 8) {
        category = 'fyi_automated';
        unsubscribeMethod = 'never';
        httpsUrl = null;
        mailtoUrl = null;
      } else if (s % 12 === 9) {
        category = 'needs_review';
        unsubscribeMethod = 'never';
        httpsUrl = null;
        mailtoUrl = null;
        decisionSource = 'gemini-decision-1';
        decisionConfidence = 0.72;
      } else if (s % 12 === 10) {
        category = 'sales_promo';
        decisionSource = 'gemini-decision-1';
        decisionConfidence = 0.95;
      }

      for (let m = 0; m < count; m += 1) {
        msgCounter += 1;
        const day = String(1 + (m % 28)).padStart(2, '0');
        classified.push(
          makeSyntheticClassifiedItem({
            index: msgCounter,
            senderIndex: s,
            category,
            protectionReason,
            unsubscribeMethod,
            httpsUrl,
            mailtoUrl,
            decisionConfidence,
            decisionSource,
            date: `2026-11-${day}T10:00:00Z`,
          }),
        );
      }
    }

    assert.equal(classified.length, 10320);

    const groups = buildEmailGroups(classified);
    assert.equal(groups.length, 8);

    const totalMessages = groups.reduce((acc, g) => acc + g.messageCount, 0);
    const totalSenders = groups.reduce((acc, g) => acc + g.senders.length, 0);
    assert.equal(totalMessages, 10320);
    assert.equal(totalSenders, 600);

    // Verify all 220 top_20plus senders are present with zero drops
    const allSenders = groups.flatMap((g) => g.senders);
    const topSenders = allSenders.filter((s) => s.volumeTier === 'top_20plus');
    const mediumSenders = allSenders.filter((s) => s.volumeTier === 'medium_5_to_19');
    const lowSenders = allSenders.filter((s) => s.volumeTier === 'low_1_to_4');
    assert.equal(topSenders.length, 220);
    assert.equal(mediumSenders.length, 200);
    assert.equal(lowSenders.length, 180);

    // Verify required fields on every sender entry
    for (const s of allSenders) {
      assert.ok(s.id);
      assert.ok(s.sender);
      assert.ok(s.senderEmail);
      assert.ok(s.domain);
      assert.equal(s.volumeTier, getVolumeTier(s.messageCount));
      assert.ok(s.category);
      assert.ok(s.unsubscribeMethod);
      assert.ok(s.gmailSearchUrl.startsWith('https://mail.google.com/mail/u/0/#search/'));
      assert.ok(s.latestThreadUrl.startsWith('https://mail.google.com/mail/u/0/#inbox/thr_'));
      assert.ok(Array.isArray(s.sampleMessageIds));
      assert.ok(s.sampleMessageIds.length >= 1 && s.sampleMessageIds.length <= 10);
      assert.ok(s.decisionSource === 'gemini-decision-1' || s.decisionSource === 'deterministic');
      assert.ok(s.decisionConfidence === null || (typeof s.decisionConfidence === 'number' && s.decisionConfidence >= 0 && s.decisionConfidence <= 1));
    }

    // Verify mailtoUrl, gmailSearchUrl, latestThreadUrl, and decisionConfidence propagation
    const rfcSender = allSenders.find((s) => s.senderEmail === 'alerts@sender-0.example');
    assert.equal(rfcSender.unsubscribeUrl, 'https://sender-0.example/unsub');
    assert.equal(rfcSender.mailtoUrl, 'mailto:unsub@sender-0.example');
    assert.equal(rfcSender.sampleMessageIds.length, 10);
    assert.equal(rfcSender.decisionSource, 'deterministic');
    assert.equal(rfcSender.decisionConfidence, null);

    const mailtoOnlySender = allSenders.find((s) => s.senderEmail === 'alerts@sender-2.example');
    assert.equal(mailtoOnlySender.unsubscribeUrl, 'mailto:unsub@sender-2.example');
    assert.equal(mailtoOnlySender.mailtoUrl, 'mailto:unsub@sender-2.example');

    const aiHighSender = allSenders.find((s) => s.senderEmail === 'alerts@sender-10.example');
    assert.equal(aiHighSender.decisionSource, 'gemini-decision-1');
    assert.equal(aiHighSender.decisionConfidence, 0.95);

    const aiLowSender = allSenders.find((s) => s.senderEmail === 'alerts@sender-9.example');
    assert.equal(aiLowSender.decisionSource, 'gemini-decision-1');
    assert.equal(aiLowSender.decisionConfidence, 0.72);
  });

  it('keeps all top senders even when all 600 senders (10,500 msgs) fall into a single group with default maxSendersPerGroup=500', () => {
    const singleGroupItems = [];
    let idx = 0;
    for (let s = 0; s < 600; s += 1) {
      const count = s < 100 ? 95 : 2; // 9,500 + 1,000 = 10,500 msgs in sales_promo
      for (let m = 0; m < count; m += 1) {
        idx += 1;
        singleGroupItems.push(
          makeSyntheticClassifiedItem({
            index: idx,
            senderIndex: s,
            category: 'sales_promo',
            unsubscribeMethod: 'rfc8058',
            httpsUrl: `https://sender-${s}.example/unsub`,
          }),
        );
      }
    }

    const groups = buildEmailGroups(singleGroupItems);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].senderCount, 600);
    assert.equal(groups[0].senders.length, 500);
    assert.equal(groups[0].messageCount, 10500);

    const preservedTopCount = groups[0].senders.filter((s) => s.volumeTier === 'top_20plus').length;
    assert.equal(preservedTopCount, 100);
  });

  it('supports all 4 groupSendersByMode views: category, volume, unsub_method, and confidence', () => {
    const items = [];
    // 25 msgs: top_20plus + rfc8058 + high confidence
    for (let i = 0; i < 25; i += 1) {
      items.push(
        makeSyntheticClassifiedItem({
          index: i + 1,
          senderIndex: 1,
          category: 'sales_promo',
          unsubscribeMethod: 'rfc8058',
          httpsUrl: 'https://sender-1.example/u',
          mailtoUrl: 'mailto:u@sender-1.example',
          decisionConfidence: 0.96,
          decisionSource: 'gemini-decision-1',
        }),
      );
    }
    // 7 msgs: medium_5_to_19 + mailto + low confidence (<85%)
    for (let i = 0; i < 7; i += 1) {
      items.push(
        makeSyntheticClassifiedItem({
          index: 100 + i,
          senderIndex: 2,
          category: 'needs_review',
          unsubscribeMethod: 'mailto',
          mailtoUrl: 'mailto:leave@sender-2.example',
          decisionConfidence: 0.68,
          decisionSource: 'gemini-decision-1',
        }),
      );
    }
    // 2 msgs: low_1_to_4 + protected_keep + deterministic
    for (let i = 0; i < 2; i += 1) {
      items.push(
        makeSyntheticClassifiedItem({
          index: 200 + i,
          senderIndex: 3,
          category: 'fyi_automated',
          protectionReason: 'keep_category:receipts',
          unsubscribeMethod: 'protected_keep',
        }),
      );
    }
    // 3 msgs: low_1_to_4 + none (No Unsub Header) + deterministic
    for (let i = 0; i < 3; i += 1) {
      items.push(
        makeSyntheticClassifiedItem({
          index: 300 + i,
          senderIndex: 4,
          category: 'cold_sales',
          unsubscribeMethod: 'none',
        }),
      );
    }

    const baseGroups = buildEmailGroups(items);

    const catView = groupSendersByMode(baseGroups, 'category');
    assert.deepEqual(
      catView.map((g) => g.label),
      ['Sales & Promos', 'Cold Sales Outreach', 'Receipts & Finance', 'Needs Review'],
    );
    for (const bucket of catView) {
      assert.deepEqual(Object.keys(bucket).sort(), [
        'category',
        'gmailSearchUrl',
        'id',
        'label',
        'messageCount',
        'senderCount',
        'senders',
      ]);
    }

    const volView = groupSendersByMode(baseGroups, 'volume');
    assert.deepEqual(
      volView.map((g) => [g.label, g.senderCount, g.messageCount]),
      [
        ['Top Offenders (20+ msgs)', 1, 25],
        ['High Volume (5–19 msgs)', 1, 7],
        ['Low Volume (1–4 msgs)', 2, 5],
      ],
    );

    const unsubView = groupSendersByMode(baseGroups, 'unsub_method');
    assert.deepEqual(
      unsubView.map((g) => [g.label, g.senderCount, g.messageCount]),
      [
        ['One-Click Auto-Unsub (RFC 8058)', 1, 25],
        ['Manual Click / Mailto Needed', 1, 7],
        ['Protected / Keep', 1, 2],
        ['No Unsub Header', 1, 3],
      ],
    );

    const confView = groupSendersByMode(baseGroups, 'confidence');
    assert.deepEqual(
      confView.map((g) => [g.label, g.senderCount, g.messageCount]),
      [
        ['High Confidence (>=85%)', 1, 25],
        ['Needs Review (<85%)', 1, 7],
        ['Deterministic Rules', 2, 5],
      ],
    );
  });
});

describe('scan-all-gmail CLI flags and Decisions API integration', () => {
  it('defaults --use-decisions to true and supports --no-decisions', () => {
    assert.equal(parseArgs([]).useDecisions, true);
    assert.equal(parseArgs(['--use-decisions']).useDecisions, true);
    assert.equal(parseArgs(['--no-decisions']).useDecisions, false);
    assert.equal(parseArgs(['--use-decisions=false']).useDecisions, false);
  });

  it('gracefully falls back to deterministic-only when decisions.mjs or GEMINI_API_KEY is unavailable', async () => {
    const sampleMsgs = [
      {
        id: 'm1',
        threadId: 't1',
        from: 'Unknown <pat@mystery.example>',
        subject: 'Checking in',
        date: '2026-12-04T10:00:00Z',
        labels: ['INBOX'],
        headers: {},
        snippet: 'Wanted to share this.',
      },
    ];
    const classified = classifyInbox(sampleMsgs, {});

    const missingMod = await enrichClassifiedWithDecisions(classified, {}, {
      useDecisions: true,
      decisionsLoader: async () => null,
    });
    assert.equal(missingMod.decisionSummary.enabled, false);
    assert.equal(missingMod.classified.classified[0].category, 'needs_review');

    const disabledKey = await enrichClassifiedWithDecisions(classified, {}, {
      useDecisions: true,
      decisionsLoader: async () => ({
        classifyWithDecisions: async (items) => ({
          enabled: false,
          evaluatedCount: 0,
          enrichedItems: items,
        }),
      }),
    });
    assert.equal(disabledKey.decisionSummary.enabled, false);
    assert.equal(disabledKey.classified.classified[0].category, 'needs_review');
  });

  it('enriches needs_review items via classifyWithDecisions before building emailGroups & todos', async () => {
    const sampleMsgs = [
      {
        id: 'm_promo',
        threadId: 't_promo',
        from: 'Luma <events@luma-promo.example>',
        subject: 'Weekend AI Mixer RSVP',
        date: '2026-12-04T11:00:00Z',
        labels: ['INBOX'],
        headers: {
          'List-Unsubscribe': '<https://luma-promo.example/unsub>, <mailto:unsub@luma-promo.example>',
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        },
        snippet: 'Join our event!',
      },
      {
        id: 'm_todo',
        threadId: 't_todo',
        from: 'Luma Host <noreply@lu.ma>',
        subject: 'Attendee question about your workshop',
        date: '2026-12-04T12:00:00Z',
        labels: ['INBOX'],
        headers: {},
        snippet: 'An attendee asked if slides will be shared before 5pm.',
      },
    ];
    const classified = classifyInbox(sampleMsgs, {});
    const enriched = await enrichClassifiedWithDecisions(classified, {}, {
      useDecisions: true,
      decisionsLoader: async () => ({
        classifyWithDecisions: async (items) => ({
          enabled: true,
          evaluatedCount: 2,
          enrichedItems: items.map((item) => {
            if (item.id === 'm_promo') {
              return {
                ...item,
                category: 'sales_promo',
                unsubscribeMethod: 'rfc8058',
                canAutoUnsubscribe: true,
                decisionConfidence: 0.94,
                decisionSource: 'gemini-decision-1',
              };
            }
            if (item.id === 'm_todo') {
              return {
                ...item,
                category: 'actionable_todo',
                todo: true,
                priority: 'P1',
                nextAction: 'Reply to attendee about slides',
                unsubscribeMethod: 'never',
                canAutoUnsubscribe: false,
                decisionConfidence: 0.91,
                decisionSource: 'gemini-decision-1',
              };
            }
            return item;
          }),
        }),
      }),
    });

    assert.equal(enriched.decisionSummary.enabled, true);
    assert.equal(enriched.decisionSummary.evaluatedCount, 2);
    assert.equal(enriched.classified.autoCandidates.length, 1);
    assert.equal(enriched.classified.todos.length, 1);
    assert.equal(enriched.classified.todos[0].priority, 'P1');

    const groups = buildEmailGroups(enriched.classified.classified, { maxSendersPerGroup: 500 });
    const promoGroup = groups.find((g) => g.id === 'sales_promo');
    const todoGroup = groups.find((g) => g.id === 'actionable_todo');
    assert.equal(promoGroup.senders[0].decisionConfidence, 0.94);
    assert.equal(promoGroup.senders[0].decisionSource, 'gemini-decision-1');
    assert.equal(promoGroup.senders[0].mailtoUrl, 'mailto:unsub@luma-promo.example');
    assert.equal(todoGroup.senders[0].decisionConfidence, 0.91);
    assert.equal(todoGroup.senders[0].decisionSource, 'gemini-decision-1');
  });

  it('blocks low-confidence (<0.85) AI promotions and review_first profiles from autoCandidates', async () => {
    const sampleMsgs = [
      {
        id: 'm_low_conf',
        threadId: 't_low_conf',
        from: 'Maybe Promo <news@uncertain.example>',
        subject: 'Weekly roundup and sponsors',
        date: '2026-12-04T11:00:00Z',
        labels: ['INBOX'],
        headers: {
          'List-Unsubscribe': '<https://uncertain.example/unsub>',
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        },
        snippet: 'Checking in with community notes.',
      },
    ];
    const classified = classifyInbox(sampleMsgs, {});

    const lowConfResult = await enrichClassifiedWithDecisions(classified, {}, {
      useDecisions: true,
      decisionsLoader: async () => ({
        classifyWithDecisions: async (items) => ({
          enabled: true,
          evaluatedCount: 1,
          enrichedItems: items.map((item) => ({
            ...item,
            category: 'sales_promo',
            unsubscribeMethod: 'rfc8058',
            canAutoUnsubscribe: true,
            decisionConfidence: 0.7,
            decisionSource: 'gemini-decision-1',
          })),
        }),
      }),
    });

    assert.equal(lowConfResult.classified.autoCandidates.length, 0);
    assert.equal(lowConfResult.classified.manualCandidates.length, 0);
    assert.equal(lowConfResult.classified.classified[0].category, 'needs_review');
    assert.equal(lowConfResult.classified.classified[0].canAutoUnsubscribe, false);

    // High confidence under review_first ("review" alias) must route to manualCandidates, never autoCandidates
    const reviewFirstResult = await enrichClassifiedWithDecisions(
      classified,
      { aggressiveness: 'review' },
      {
        useDecisions: true,
        decisionsLoader: async () => ({
          classifyWithDecisions: async (items) => ({
            enabled: true,
            evaluatedCount: 1,
            enrichedItems: items.map((item) => ({
              ...item,
              category: 'sales_promo',
              unsubscribeMethod: 'rfc8058',
              canAutoUnsubscribe: true,
              decisionConfidence: 0.96,
              decisionSource: 'gemini-decision-1',
            })),
          }),
        }),
      },
    );

    assert.equal(reviewFirstResult.classified.autoCandidates.length, 0);
    assert.equal(reviewFirstResult.classified.manualCandidates.length, 1);
  });
});
