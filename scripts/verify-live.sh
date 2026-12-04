#!/usr/bin/env bash
# Multi-case real-format verification for classifier & List-Unsubscribe parsers (>= 3 varied runs).
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if [ -f tests/live-classifier.verify.mjs ]; then
  node tests/live-classifier.verify.mjs
else
  echo "Pending implementation: add tests/live-classifier.verify.mjs (>= 3 varied real-format email trials) in task-2-classifier-engine."
  exit 1
fi
