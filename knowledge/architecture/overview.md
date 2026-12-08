# Architecture Overview — Neon Inbox Zero

## Surface
- **Antigravity MCP App (`server/mcp-server.mjs` + `ui/`):** Registers both a left-sidebar full-screen (`global`) Command Center and a right-hand side pane (`aux_pane`).
- **4 Tabs:** `Setup` (one-time preferences persisted in `${PLUGIN_DATA}/profile.json`), `Groups` (4 grouping modes across 10,000+ emails + sticky Bulk Decision Bar), `Unsubs` (Step 1 RFC 8058 one-click auto-unsubscribe + Step 2 manual fallback with `AGY Unsub ⚡` and `ledger.jsonl`), and `To-Dos` (prioritized `P0`/`P1`/`P2` actions exportable to `TODOS.md` & `REPORT.html`).

## Two-Stage Classification Pipeline
1. **Deterministic Stage 1 (`src/`):** RFC 2369 / RFC 8058 header extraction, sender grouping, and VIP/protected-category enforcement.
2. **Calibrated Stage 2 (`gemini-decision-1`, `v1beta`, 0 output tokens):** Sender-deduplicated classification enforcing `>= 0.92` safe-unsubscribe probability and `>= 0.85` confidence before any bulk auto-unsubscribe/archive action.
