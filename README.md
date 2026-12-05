# Neon Inbox Zero

> A native Antigravity MCP App plugin — available both as a **full-screen (`global`) Command Center** in the left sidebar and as a **right-hand side pane (`aux_pane`)** — that learns your inbox rules **once**, scans 10,000+ emails with calibrated `gemini-decision-1` enrichment, lets you act on large sender groups in bulk, queues anything needing a human click, and distills the rest into a prioritized To-Do list.

## Features

- **Full-Screen (`global`) & Side-Pane (`aux_pane`) Command Center (`Groups` tab):** Open **Inbox Zero** in the left-sidebar full-screen view (or side pane) to inspect ALL 10,000+ emails at once across **4 grouping modes** (`By Category`, `Top Volume`, `Unsub Method`, `AI Confidence`), filter by volume (`All`, `5+`, `20+`), quick-select top offenders, and act via the sticky **Bulk Decision Bar** (`Unsubscribe Selected`, `Archive All`, `Keep / Whitelist`, `Make To-Do`).
- **Calibrated `gemini-decision-1` Stage-2 Enrichment (`v1beta`, 0 output tokens):** `scripts/scan-all-gmail.mjs` pairs deterministic RFC 2369 / RFC 8058 header analysis with sender-deduplicated `gemini-decision-1` classification (`--use-decisions` default, or `--no-decisions` for deterministic-only). Enforces calibrated `>= 0.92` safe-unsubscribe probability and `>= 0.85` confidence gating (anything `< 0.85` stays in `needs_review` and is blocked from bulk auto-unsubscribe/archive) while promoting hidden `noreply@` inquiries into `actionable_todo`.
- **Answer Once (`Setup` tab):** Persistent preferences saved to `${PLUGIN_DATA}/profile.json` (VIPs, protected categories, aggressiveness, archive policy).
- **Safe Unsubscribe Engine & 5-Tier Fallback (`Unsubs` tab):** Handles concurrent RFC 8058 one-click POSTs on eligible senders with server-side protected/`<0.85` gating, routes 403/CAPTCHA/web-form blocks to `Manual Unsubscribes` (preserving `mailtoUrl` & `gmailUrl`) with `Open Link ↗`, `Done ✓`, `Keep`, and `Block`, and logs every mutation to `ledger.jsonl`.
- **Final Output (`To-Dos` tab + `TODOS.md` + `REPORT.html`):** Prioritized `P0` / `P1` / `P2` action list extracted from real human & actionable threads, exportable to Markdown and a standalone warm-amber Neon HTML report.

## Scanner & Verification

```bash
npm install

# Resumable full-inbox scan with calibrated gemini-decision-1 enrichment (default)
node scripts/scan-all-gmail.mjs --resume --use-decisions
# Deterministic-only scan (skip Stage-2 Decisions API)
node scripts/scan-all-gmail.mjs --resume --no-decisions

# Verification gates
bash scripts/verify.sh
bash scripts/verify-live.sh
bash scripts/verify-live-decisions.sh
```

---

*Personal creative sprint built on my own time. Code, opinions, and neon choices are my own.*
