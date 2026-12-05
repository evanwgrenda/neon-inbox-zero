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
3. **Approval-Gated Unsubscribe & Sync to Side Pane:**
   - Execute automatic RFC 8058 one-click unsubscribes only when approved by the user's saved policy/confirmation.
   - Route every sender that could **not** be automatically unsubscribed (web preference forms, login-gated pages, CAPTCHAs, HTTP errors, missing one-click headers) into `manualUnsubscribeQueue[]`.
   - Call `inbox_zero_sync_run` so the right-hand side pane immediately updates with:
     - **Manual Unsubscribes** click-through button list (`Open Link ↗`, `Done ✓`, `Keep`, `Block`)
     - **Prioritized To-Dos** (`P0 Today`, `P1 This Week`, `P2 Waiting`)
4. **Deliver Final To-Do List:**
   - Present the final prioritized To-Do list cleanly and offer `inbox_zero_export_todos` to write `TODOS.md` and `REPORT.html`.
