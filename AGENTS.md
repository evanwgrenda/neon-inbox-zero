# AGENTS.md — `neon-inbox-zero` Operating Rules

This repository builds **Neon Inbox Zero**, a native Antigravity MCP App plugin with a right-hand side pane (`aux_pane`) that interviews the user **once**, safely unsubscribes from sales/promotional senders, queues any non-automatable unsubscribes into a one-click button list, and outputs a clean prioritized To-Do list.

## Non-Negotiable Architecture Rules

1. **Zero Destructive Auto-Execution Without Consent:**
   - Never delete, archive, or send unsubscribe requests without a persisted dry-run manifest and explicit user approval (or saved `profile.json` consent rules).
   - Always treat real user email data as production state: **never** run unit/integration tests against a live inbox. Use `fixtures/anonymized-inbox.json`.
2. **Native Antigravity MCP App Contract (SEP-1865 + Antigravity Extensions):**
   - UI resource URI: `ui://inbox-zero/app.html` with MIME type `text/html;profile=mcp-app`.
   - Entrypoint tool `open_inbox_zero` must accept `{}` (all args optional) and declare `_meta["com.google.antigravity/ui"].entrypoints` with `{"type": "aux_pane", "title": "Inbox Zero"}` and `{"type": "global", "title": "Inbox Zero"}`.
   - Persist all state (one-time onboarding profile, manual unsubscribe click-through queue, To-Do checklist, undo ledger) on disk under `--data_dir` (`${PLUGIN_DATA}`) via app-only tools (`visibility: ["app"]`). **Never** rely on `localStorage` or `IndexedDB` (iframe origins are ephemeral).
   - Register `app.ontoolinput`, `app.ontoolresult`, and `app.onhostcontextchanged` **before** `await app.connect()`.
   - Gate `app.sendMessage()` and `app.openLink()` on `app.getHostCapabilities()`.
   - Bundle the UI into a single self-contained HTML file (`dist/app.html`) with `@modelcontextprotocol/ext-apps` (no external CDN scripts; strict default CSP).
3. **Visual Taste (`TASTE.md`):**
   - Warm amber incandescent glass-tube neon on pitch-black void (`--bg-void: #070301`, `--surface-wire: #160D08`, `--neon-core: #FFF3D6`, `--neon-amber: #FF7A1A`, `--neon-ember: #B83800`, `--text-muted: #8C7365`).
   - Keep ~90% of the side pane quiet and dark. **Zero** purple/cyan gradients or generic AI-slop aesthetics.
   - Any standalone exported `REPORT.html` (outside the sandboxed MCP App iframe) MUST include `<script src="https://neon.grenda.ai/t.js" data-site="neon-inbox-zero" defer></script>` before `</body>`.
4. **Native Plugin Packaging Gate:**
   - Root `plugin.json` may only use schema-valid top-level fields (`name`, `displayName`, `version`, `description`, `logo`, `suggestedPrompts`, `author`, `homepage`, `repository`, `disabled`).
   - `.agents/skills.json` must point to `{"entries":[{"path":"skills"}]}` (zero duplication).
   - `README.md` must include: *"Personal creative sprint built on my own time. Code, opinions, and neon choices are my own."*
   - `node ./scripts/validate-plugin.mjs` must exit `0` on every commit to `main`.
5. **Swarm Verification Discipline:**
   - No fabricated/fallback email data or test-detecting branches (`NODE_ENV === 'test'`) in `src/` or `server/`.
   - Any change to header parsers, sales-vs-human classifiers, or prompt logic requires `bash scripts/verify-live.sh` (`>= 3` varied-input runs) with exact pass ratio reported on review.
   - Fast smoke check (`bash scripts/verify-fast.sh`, < 60s) runs inside merge lock; full check (`bash scripts/verify.sh`) runs before review and immediately after push to `main`.
