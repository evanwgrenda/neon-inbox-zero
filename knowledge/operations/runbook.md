# Operations Runbook — Neon Inbox Zero

## Build & Test
```bash
npm install
npm run build
npm test
node ../neon-christmas/scripts/validate-plugin.mjs .
```

## Gmail Scan
```bash
# Default calibrated gemini-decision-1 enrichment
node scripts/scan-all-gmail.mjs --resume --use-decisions

# Deterministic-only scan
node scripts/scan-all-gmail.mjs --resume --no-decisions
```

## Safety & Privacy Boundaries
- `data/`, `exports/`, `.env`, and `.neon-optimize/` are strictly gitignored — never commit personal inbox exports or credentials.
- Bulk archive removes only the `INBOX` label (reversible; never permanently deletes).
