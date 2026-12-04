---
name: setup-inbox-zero
description: >-
  Fork-ready onboarding interviewer for Neon Inbox Zero: asks 4–5 crisp questions
  to customize your default inbox email, VIP senders/domains, unsubscribe
  aggressiveness, and export folder before running your first inbox triage.
---

# Setup Neon Inbox Zero

Use this skill whenever someone clones, forks, or freshly installs `neon-inbox-zero` and wants to configure their personal inbox rules once before triaging.

## Interview Questions (Ask Together, 4–5 Questions Max)

Keep the interview fast and conversational — ask these concisely in one turn (or use `ask_question` for multiple-choice options) and never re-ask once saved:

1. **Default Inbox Email:** Which Gmail / email address should Inbox Zero protect and track by default? (e.g., `you@gmail.com`)
2. **VIP People & Domains (Never Touch):** Which people or domains must **never** be unsubscribed or auto-archived? (e.g., `family@example.com`, `company.com`)
3. **Unsubscribe Aggressiveness:** Which policy do you prefer?
   - `ruthless` — Auto-unsubscribe from anything trying to sell you something (RFC 8058 one-click) and queue all others for manual click-through
   - `balanced` — Auto-unsubscribe promos and cold sales, hold non-selling newsletters for review
   - `review_first` — Dry-run and queue everything for manual confirmation first
4. **Always-Keep Categories & Archive Behavior:** Confirm which categories stay protected (`receipts`, `travel`, `security`, `banking`, optionally `personal_newsletters`) and whether cleared threads should `archive_after_confirm` or stay `label_only`.
5. **Export Folder (`TODOS.md` & `REPORT.html`):** Where should `inbox_zero_export_todos` write your To-Do checklist and Neon report? (Default: `${PLUGIN_DATA}/exports/`, or a custom folder like `~/Documents/inbox-zero`).

## Apply & Verify Configuration

1. Open the side pane with `open_inbox_zero({ tab: "setup" })` so the user can review or tweak their saved preferences in the **Setup** tab (or persist them directly into `${PLUGIN_DATA}/profile.json`).
2. Keep personal emails, VIP domains, and local export paths in `${PLUGIN_DATA}/profile.json` (never hardcode personal addresses into tracked repo files if publishing a fork).
3. Run a quick verification check (`bash scripts/verify-fast.sh`) if the user cloned the repo locally, then offer to start their first read-only inbox triage using the `inbox-zero` skill.
