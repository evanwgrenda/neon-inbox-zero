# SPEC — Neon Inbox Zero (`neon-inbox-zero`)

## 1. Product Vision

A native Antigravity plugin that opens a **right-hand side pane (`aux_pane`)** to take any user's Gmail inbox down to zero:

1. **Answer Once (Onboarding Panel):** A concise right-hand questionnaire saved permanently to `${PLUGIN_DATA}/profile.json` so the user configures their inbox rules **only once**.
2. **Automatic Sales Unsubscribe Engine:** Parses RFC 8058 `List-Unsubscribe-Post: List-Unsubscribe=One-Click` and `List-Unsubscribe` (`https:` / `mailto:`) headers, separates commercial/sales pitches from real humans, executes safe one-click unsubscribes on approved manifests, and records an undoable ledger.
3. **Click-Through Fallback Queue ("Needs Your Click"):** Every sales/marketing sender that **could not** be automatically unsubscribed (web confirmation form, login/preference center, CAPTCHA, HTTP error, or missing header) appears in a clean, one-click button queue in the right-hand side pane:
   - `Open Unsubscribe ↗` (`app.openLink` to the verified `https://` unsubscribe URL)
   - `Mark Done ✓` (persists completion, updates progress bar, removes from queue)
   - `Keep / Whitelist` (adds sender/domain to `profile.json` allowlist)
   - `Flag to Block` (queues Gmail filter rule)
4. **Final Output — Prioritized To-Do List:** Actionable threads distilled into `P0 Today`, `P1 This Week`, and `P2 Waiting / Delegate` items inside both the side pane and an exportable `TODOS.md` (+ Neon-styled `REPORT.html`).

---

## 2. MCP Server & Tools (`server/mcp-server.mjs`)

- **Transport:** stdio JSON-RPC (`@modelcontextprotocol/sdk` or lightweight zero-bloat JSON-RPC stdio matching `neon-html-viewer`).
- **Storage:** `--data_dir=<path>` (defaults to `${PLUGIN_DATA}` via `mcp_config.json` or `~/.neon-inbox-zero/`).
  - `profile.json` — one-time user preferences (schema below)
  - `state.json` — active run summary, `manualUnsubscribeQueue[]`, `todos[]`, `stats`
  - `ledger.jsonl` — append-only audit log of every dry-run plan, auto-unsubscribe attempt, manual completion, and archive batch

### Tools

| Tool Name | Visibility | Purpose |
| :--- | :--- | :--- |
| `open_inbox_zero` | `model`, `app` | Entrypoint (`aux_pane` + `global`, title `"Inbox Zero"`). Accepts `{}` (optional `tab`: `"setup" \| "unsubscribes" \| "todos"`). Returns current `profile`, `stats`, `manualUnsubscribeQueue`, and `todos` in `structuredContent`. |
| `inbox_zero_sync_run` | `model` | Called by the agent after scanning/executing a triage pass. Accepts a validated JSON triage payload (`autoUnsubscribed[]`, `manualUnsubscribeQueue[]`, `todos[]`, `archiveManifest[]`, `stats`), persists to `state.json`, and updates the open side pane. |
| `inbox_zero_get_state` | `app`, `model` | Returns current persisted `profile.json` + `state.json` (used on UI boot/refresh so large queues avoid the 1 MiB trajectory cap). |
| `inbox_zero_save_profile` | `app` | Persists the one-time onboarding questionnaire (`profile.json`) eagerly as answers are submitted or edited. |
| `inbox_zero_update_unsubscribe` | `app` | Updates a manual queue item (`status`: `"done" \| "whitelisted" \| "block_requested" \| "pending"`). Automatically adds sender domain to `profile.whitelistDomains` when `"whitelisted"`. |
| `inbox_zero_toggle_todo` | `app` | Marks a To-Do item `"open" \| "done" \| "snoozed"` and persists immediately. |
| `inbox_zero_export_todos` | `app`, `model` | Writes clean `TODOS.md` and standalone Neon-styled `REPORT.html` to a requested directory (or `${PLUGIN_DATA}/exports/`). |

### UI Resource
- URI: `ui://inbox-zero/app.html`
- MIME type: `text/html;profile=mcp-app`
- `_meta`: `{"ui": {"prefersBorder": false}}`
- Supports env override `INBOX_ZERO_APP_HTML` for instant local UI iteration.

---

## 3. One-Time Onboarding Questionnaire (`profile.json`)

The right-hand pane shows this panel by default until `completedAt` is set (and remains editable via a compact `Preferences` tab afterward):

```json
{
  "version": 1,
  "completedAt": "2026-12-04T19:00:00Z",
  "emailAddress": "evangrenda@gmail.com",
  "aggressiveness": "ruthless",
  "vipSenders": ["family@example.com"],
  "vipDomains": ["grenda.ai"],
  "keepCategories": ["receipts", "travel", "security", "banking"],
  "unsubscribeTargets": ["promos", "newsletters_selling", "cold_sales_outreach", "saas_marketing"],
  "archiveBehavior": "archive_after_confirm",
  "todoBuckets": ["P0 Today", "P1 This Week", "P2 Waiting"],
  "whitelistDomains": []
}
```

Questions (designed to complete in < 45 seconds):
1. **Your Inbox Email** (text input)
2. **Unsubscribe Policy** (segmented cards):
   - *Ruthless* — Unsubscribe from anything trying to sell me something
   - *Balanced* — Unsubscribe promos/cold pitches, ask before newsletters
   - *Review First* — Queue everything for manual approval
3. **VIP People & Domains (Never Touch)** (comma-separated chips)
4. **Always Keep Protected** (multi-select toggles: `Receipts & Invoices`, `Travel & Flights`, `Banking & Tax`, `Security / 2FA`, `Personal Newsletters`)
5. **After Unsubscribing / Triaging** (`Archive after my approval` vs `Label only — keep in inbox`)
6. **Action Button:** `Save Preferences & Scan Inbox` — persists `profile.json` via `inbox_zero_save_profile`, switches pane to progress/queue view, and (if `message` capability exists) sends a structured instruction to the conversation to run the scan.

---

## 4. Classifier & Unsubscribe Engine (`src/classifier/`, `src/executor/`)

### Header & Content Classification (`src/classifier/`)
- Parses `List-Unsubscribe` (extracts all `https://` and `mailto:` targets safely; rejects `javascript:` / non-HTTP schemes).
- Detects RFC 8058 one-click capability (`List-Unsubscribe-Post` containing `List-Unsubscribe=One-Click`).
- Classifies each thread/sender into:
  - `sales_promo` (selling/marketing/commercial blast)
  - `cold_sales` (1:1 outbound pitch disguised as personal email)
  - `fyi_automated` (receipt, shipping, alert, zero user action)
  - `actionable_todo` (real human or deadline requiring user action)
  - `needs_review` (ambiguous — never auto-unsubscribed)
- Respects `profile.vipSenders`, `profile.vipDomains`, `profile.whitelistDomains`, and `profile.keepCategories` as hard safety overrides.

### Safe Unsubscribe Execution (`src/executor/`)
- **Auto-attempt only when approved & eligible:**
  - `rfc8058`: Sends `POST <https-url>` with `Content-Type: application/x-www-form-urlencoded` and body `List-Unsubscribe=One-Click` (timeout 10s, no blind credential leaks).
  - Success (`2xx`) → logs to `ledger.jsonl` under `autoUnsubscribed`.
  - Any non-`2xx`, network error, redirect-to-HTML-form, `mailto:` without send permission, or missing RFC 8058 header → **automatically routed into `manualUnsubscribeQueue[]`** with the exact clickable URL and human-readable `failureReason` so the user can click through in the side pane.

---

## 5. Side-Pane UI Design (`ui/`)

- Single bundled HTML (`dist/app.html`, built via `esbuild` from `ui/app.ts` + `ui/styles.css`).
- **3 compact tabs in top rail:**
  1. `Setup` (shows ✓ badge once `completedAt` exists)
  2. `Manual Unsubscribes (N)` (amber badge with remaining count — primary focus whenever `N > 0`)
  3. `To-Dos (M)` (final prioritized checklist + `Export TODOS.md` button)
- **Manual Unsubscribe Queue UX:**
  - Progress meter (`X of Y cleared`).
  - Fast keyboard-friendly cards: Sender, domain, thread count, reason auto-unsub failed, and 3 crisp buttons: **`Open Link ↗`** (amber primary), **`Done ✓`** (solid confirm), **`Keep`** (muted whitelist).
  - Clicking `Open Link ↗` calls `app.openLink({ url })` and visually highlights the card as `Opened — click Done ✓ when finished`.
- **Visual tokens (`TASTE.md`):**
  - `--bg-void: #070301`, `--surface-wire: #160D08`, `--neon-core: #FFF3D6`, `--neon-amber: #FF7A1A`, `--neon-ember: #B83800`, `--text-muted: #8C7365`.
  - Fallbacks honor `applyHostStyleVariables` while preserving legible high-contrast warm amber accents.

---

## 6. Verification Commands

- `bash scripts/verify-fast.sh` — < 60s smoke suite (build UI bundle, unit tests, MCP server stdio handshake + `open_inbox_zero({})` test, plugin validator).
- `bash scripts/verify.sh` — Full verification (clean build, all unit + integration tests, fixture end-to-end dry-run, `node ./scripts/validate-plugin.mjs`).
- `bash scripts/verify-live.sh` — Runs `>= 3` varied classification & header-extraction trials against diverse real-format edge-case emails and prints exact `passed/total` ratio.
