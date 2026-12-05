---
name: inbox-zero
description: >-
  Guided Inbox Zero workflow powered by the Neon Inbox Zero side pane and
  full-screen Command Center: learns your rules once, scans 10,000+ emails into
  4 grouping modes with calibrated gemini-decision-1 enrichment, executes safe
  bulk unsubscribes, and generates a prioritized To-Do list.
---

# Neon Inbox Zero

Use this skill whenever the user wants to get their Gmail inbox to zero, inspect all 10,000+ emails in the **Inbox Zero** Command Center, unsubscribe from sales and marketing senders in bulk, review manual unsubscribe links, or extract a prioritized To-Do list from their inbox.

## Workflow

1. **Open the Full-Screen (`global`) Command Center or Right-Hand Side Pane (`aux_pane`):**
   - Call `open_inbox_zero` (accepts `{}` or `{ tab: "groups" }`) to launch **Inbox Zero**.
   - Users can open **Inbox Zero** either from the **left-sidebar full-screen (`global`)** entrypoint (wide Command Center to see ALL 10,000+ emails at once) or the **right-hand side pane (`aux_pane`)** alongside chat.
   - If `profile.completedAt` is missing, let the user complete the one-time onboarding questionnaire in the **Setup** tab and click **Save Preferences & Scan Inbox**.
2. **Full-Inbox Read-Only Scan, Calibrated `gemini-decision-1` Enrichment & Grouping:**
   - When the user clicks **Scan All** / **Scan All Inbox Emails** (or asks to scan & group all their emails), run the bundled checkpoint-resumable scanner:
     ```bash
     node <plugin-root>/scripts/scan-all-gmail.mjs --resume --use-decisions
     ```
     - **Stage 1 (Deterministic):** Paginates via `gmail readonly search` (`before:<epoch>`) + `gmail readonly stream get --format metadata`, handles Gmail's 6,000 units/min quota with 62s cooldowns, enforces `profile.vipSenders`, `profile.vipDomains`, `profile.whitelistDomains`, and `profile.keepCategories`, and parses RFC 2369 / RFC 8058 headers.
     - **Stage 2 (Calibrated `gemini-decision-1` on `v1beta`, 0 output tokens):** Enabled by default (`--use-decisions`; pass `--no-decisions` for deterministic-only). Evaluates deduplicated ambiguous (`needs_review`) and low-signal senders while skipping protected VIP/receipt/banking items:
       - Requires calibrated `safeUnsubProbability >= 0.92` and `catConfidence >= 0.85` to promote sales senders into `sales_promo` / `cold_sales` (`< 0.85` stays held in `needs_review` and is blocked from bulk auto-unsubscribe/archive).
       - Surfaces hidden `noreply@` attendee or customer inquiries (e.g., Luma) as `actionable_todo` items with calibrated `P0` / `P1` / `P2` priorities.
     - Syncs live progress, `emailGroups`, `autoUnsubscribeQueue`, `manualUnsubscribeQueue`, and `todos` to `state.json` after every batch.
   - For quick targeted lookups, keep each `gmail readonly read ... --json` call to **`--max 45`** to stay under Gmail's per-minute query quota.
3. **All-Emails Command Center (`Groups` Tab) & Sticky Bulk Decision Bar:**
   - In the **Groups** tab (`global` or `aux_pane`), users view all scanned emails across **4 grouping modes**:
     - **By Category** (`category`): Actionable To-Dos, Sales & Promos, Cold Sales Outreach, Receipts & Finance, Travel & Events, Security & Accounts, Automated Updates & FYI, Needs Review.
     - **Top Volume** (`volume`): Top Offenders (20+ msgs), High Volume (5–19 msgs), Low Volume (1–4 msgs).
     - **Unsub Method** (`unsub_method`): One-Click Auto-Unsub (RFC 8058), Manual Click / Mailto Needed, Protected / Keep, No Unsub Header.
     - **AI Confidence** (`confidence`): High Confidence (>=85%), Needs Review (<85%), Deterministic Rules.
   - Filter by sender/domain/subject or minimum message count (`All`, `5+`, `20+`), use quick-select presets (**Select All Sales**, **Select 5+ Msgs**), and act via the sticky **Bulk Decision Bar**:
     - **Unsubscribe Selected** (`inbox_zero_bulk_group_action` with `action: "unsubscribe_selected"` — server enforces protected & `<0.85` confidence gating, executes RFC 8058 POSTs, and routes 403/CAPTCHA/forms to `manualUnsubscribeQueue` preserving `mailtoUrl` & `gmailUrl`)
     - **Archive All** (runs `node <plugin-root>/scripts/archive-gmail.mjs --senders "<list>" --approved` to reversibly remove `INBOX` in 200-ID chunks)
     - **Keep / Whitelist** (`action: "whitelist_selected"` — persists domains to `profile.whitelistDomains`)
     - **Make To-Do** (`action: "promote_todo"` — creates `P1` To-Dos with direct `threadUrl` links)
4. **5-Tier Multi-Tool Unsubscribe Ladder (`Unsubs` Tab):**
   - **Tier 1 — Direct RFC 8058 One-Click POST:** Executed natively (`inbox_zero_execute_auto_unsubscribes` or bulk `unsubscribe_selected`). Any 403/WAF, CAPTCHA, login wall, or HTML form automatically moves to `manualUnsubscribeQueue[]`.
   - **Tier 2 — RFC 2369 `mailto:` Unsubscribe:** When `mailtoUrl` exists, use the connected Gmail plugin (`gmail mutate create-draft` / approved `gmail mutate send`) — zero browser needed.
   - **Tier 3 — Live Chrome Assist (`antigravity-chrome`):** For standard HTML confirmation forms, open the URL in live Chrome and click Unsubscribe/Confirm; **STOP immediately and hand off to the user (`chrome_request_handoff`) if any CAPTCHA, bot gate, or login wall appears** (never bypass CAPTCHAs).
   - **Tier 4 — One-Click Direct Browser Link (`Open Link ↗`):** User clicks through remaining links in the **Unsubs** tab and taps `Done ✓` or `Keep`.
   - **Tier 5 — Guaranteed Fallback (`Block & Sweep` / `archive-gmail.mjs`):** Run `node <plugin-root>/scripts/archive-gmail.mjs --sender "<email>" --approved` (or `--senders "<a,b>" --approved` / `--category <group> --approved`) to reversibly remove `INBOX` and record to `ledger.jsonl`.
5. **Deliver Final To-Do List:**
   - Present the final prioritized To-Do list cleanly and offer `inbox_zero_export_todos` to write `TODOS.md` and `REPORT.html`.
