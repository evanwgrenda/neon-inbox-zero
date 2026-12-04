# Neon Inbox Zero

> A native Antigravity right-hand side-pane plugin that learns your inbox rules **once**, unsubscribes from everything trying to sell you something, queues anything that requires a human click into a fast button list, and distills the rest into a prioritized To-Do list.

## Features

- **Answer Once (`Setup` tab):** Persistent preferences saved to `${PLUGIN_DATA}/profile.json` (VIPs, protected categories, aggressiveness, archive policy).
- **Safe Unsubscribe Engine:** Handles RFC 8058 one-click unsubscribes on approved manifests with an append-only audit ledger (`ledger.jsonl`).
- **Click-Through Fallback Queue (`Manual Unsubscribes` tab):** Anything that can't be unsubscribed automatically (web forms, preference centers, CAPTCHAs) becomes a clean list with `Open Link ↗`, `Done ✓`, and `Keep` buttons.
- **Final Output (`To-Dos` tab + `TODOS.md`):** Prioritized `P0` / `P1` / `P2` action list extracted from real human & actionable threads.

## Quick Verification

```bash
npm install
bash scripts/verify.sh
```

---

*Personal creative sprint built on my own time. Code, opinions, and neon choices are my own.*
