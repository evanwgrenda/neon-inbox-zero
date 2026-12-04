#!/usr/bin/env bash
# Fast smoke gate (<60s) — run inside merge lock before pushing to main.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "=== verify-fast: plugin schema & hygiene ==="
node scripts/validate-plugin.mjs .

if [ -f scripts/build-ui.mjs ]; then
  echo "=== verify-fast: UI single-file bundle ==="
  node scripts/build-ui.mjs
fi

if ls tests/*.test.mjs >/dev/null 2>&1; then
  echo "=== verify-fast: unit & MCP smoke tests ==="
  node --test tests/*.test.mjs
else
  echo "=== verify-fast: no tests/*.test.mjs yet (scaffold phase) ==="
fi

echo "✓ verify-fast passed"
