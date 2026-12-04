.PHONY: verify verify-fast verify-live build test validate

build:
	npm run build

test:
	npm test

validate:
	node scripts/validate-plugin.mjs .

verify-fast:
	bash scripts/verify-fast.sh

verify:
	bash scripts/verify.sh

verify-live:
	bash scripts/verify-live.sh
