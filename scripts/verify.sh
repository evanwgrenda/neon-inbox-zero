#!/usr/bin/env bash
# Full verification gate — run before requesting review and immediately after push to main.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "=== verify: plugin validator ==="
node scripts/validate-plugin.mjs .

echo "=== verify: JSON syntax checks ==="
node -e '
  const fs = require("node:fs");
  for (const f of ["plugin.json", "mcp_config.json", "package.json", ".agents/skills.json", "fixtures/anonymized-inbox.json"]) {
    if (fs.existsSync(f)) JSON.parse(fs.readFileSync(f, "utf8"));
  }
  console.log("All core JSON files parse cleanly.");
'

if [ -f scripts/build-ui.mjs ]; then
  echo "=== verify: build UI bundle & size check (<10 MiB) ==="
  node scripts/build-ui.mjs
  if [ -f dist/app.html ]; then
    SIZE="$(wc -c < dist/app.html | tr -d ' ')"
    echo "dist/app.html size: ${SIZE} bytes"
    if [ "$SIZE" -le 0 ] || [ "$SIZE" -ge 10485760 ]; then
      echo "ERROR: dist/app.html out of bounds (must be >0 and <10 MiB)" >&2
      exit 1
    fi
  fi
fi

if ls tests/*.test.mjs >/dev/null 2>&1; then
  echo "=== verify: full test suite ==="
  node --test tests/*.test.mjs
else
  echo "=== verify: no tests/*.test.mjs yet (scaffold phase) ==="
fi

echo "✓ verify passed"
