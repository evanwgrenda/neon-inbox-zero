---
name: inbox-zero
description: >-
  Guided Inbox Zero workflow powered by the Neon Inbox Zero right-hand side pane:
  learns your rules once, safely auto-unsubscribes from sales emails, queues
  non-automatable unsubscribes into one-click buttons, and generates a prioritized
  To-Do list.
---

# Neon Inbox Zero

Use this skill whenever the user wants to get their Gmail inbox to zero, unsubscribe from sales and marketing senders, review manual unsubscribe links, or extract a prioritized To-Do list from their inbox.

## Workflow

1. **Open the Right-Hand Side Pane First:**
   - Call `open_inbox_zero` (accepts `{}`) so the user sees the **Inbox Zero** side pane.
   - If `profile.completedAt` is missing, let the user complete the one-time onboarding questionnaire in the side pane (`Setup` tab) and click **Save Preferences & Scan Inbox**.
2. **Full-Inbox Read-Only Scan & Grouping (Zero Live Mutations First):**
   - When the user clicks **Scan All** / **Scan All Inbox Emails** in the right-hand side pane (or asks to scan & group all their emails), run the bundled checkpoint-resumable scanner:
     ```bash
     node <plugin-root>/scripts/scan-all-gmail.mjs --resume
     ```
     *(Uses `gmail readonly search` with `before:<epoch>` pagination + `gmail readonly stream get --format metadata`, handles Gmail's 6,000 units/min quota automatically with 62s cooldowns, groups every sender by category with direct clickable Gmail links, and syncs live progress to `state.json` after every batch.)*
   - For quick targeted lookups, keep each `gmail readonly read ... --json` call to **`--max 45`** to stay under Gmail's per-minute query quota.
   - Always enforce `profile.vipSenders`, `profile.vipDomains`, `profile.whitelistDomains`, and `profile.keepCategories`.
3. **5-Tier Multi-Tool Unsubscribe Ladder & On-Screen Control Deck:**
   - **Tier 1 — Direct RFC 8058 One-Click POST:** Executed natively from the side pane (`inbox_zero_execute_auto_unsubscribes`) for user-selected senders. Any blocked (403/WAF), CAPTCHA, login-wall, or HTML form response automatically moves to `manualUnsubscribeQueue[]`.
   - **Tier 2 — RFC 2369 `mailto:` Unsubscribe:** When a web page blocks HTTP or fails and `mailtoUrl` exists, use the connected Gmail plugin (`gmail mutate create-draft` / approved `gmail mutate send`) — zero web browser needed.
   - **Tier 3 — Live Chrome Assist (`antigravity-chrome`):** For standard HTML confirmation forms, open the URL in the user's real live Chrome browser and click standard Unsubscribe/Confirm controls; **STOP immediately and hand off to the user (`chrome_request_handoff`) if any CAPTCHA, bot gate, or login wall appears** (never bypass CAPTCHAs).
   - **Tier 4 — One-Click Direct Browser Link (`Open Link ↗`):** User clicks through remaining links right inside the side pane and taps `Done ✓` or `Keep`.
   - **Tier 5 — Guaranteed Fallback (`Block & Sweep` / `archive-gmail.mjs`):** For broken unsubscribe links or cold sales with no header, run `node <plugin-root>/scripts/archive-gmail.mjs --sender "<email>" --approved` (or `--category <group> --approved`) to reversibly remove `INBOX` in chunks of 200 and record to `ledger.jsonl`.
4. **Deliver Final To-Do List:**
   - Present the final prioritized To-Do list cleanly and offer `inbox_zero_export_todos` to write `TODOS.md` and `REPORT.html`.
