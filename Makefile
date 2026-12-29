# city-driver — common tasks. Run `make` (or `make help`) to list them.
# Tabs matter in Makefiles; recipes are tab-indented.

.DEFAULT_GOAL := help

# Install deps only when package.json is newer than the install marker.
node_modules: package.json
	npm install
	@touch node_modules

.PHONY: local
local: node_modules ## Run the game locally (Vite dev server, hot reload)
	npm run dev

.PHONY: install
install: node_modules ## Install dependencies

.PHONY: build
build: node_modules ## Build the static production bundle into dist/
	npm run build

.PHONY: preview
preview: build ## Serve the production build locally
	npm run preview

.PHONY: share
share: build ## Deploy the static build to Cloudflare Pages (npx wrangler; first run prompts a browser login)
	npx wrangler pages deploy dist

.PHONY: server
server: ## Run the multiplayer WebRTC server (Go, listens on :8080)
	cd server && go run .

wheel-helper/node_modules: wheel-helper/package.json
	cd wheel-helper && npm install
	@touch wheel-helper/node_modules

.PHONY: wheel-helper
wheel-helper: wheel-helper/node_modules ## Run the G29 wheel helper (node-hid bridge, ws://127.0.0.1:8129)
	cd wheel-helper && npm start

PHYSICS_TESTS := tools/replay.mjs $(wildcard tools/*-oracle.mjs tools/*-test.mjs)
.PHONY: test
test: ## Run every replay, physics oracle and regression suite, then report failures
	@failed=""; for suite in $(PHYSICS_TESTS); do \
		echo "node $$suite"; \
		node "$$suite" || failed="$$failed $$suite"; \
	done; \
	if [ -n "$$failed" ]; then echo "Failed suites:$$failed" >&2; exit 1; fi

.PHONY: check
check: ## Physics invariants + preset lint on every scenario
	node tools/replay.mjs --check

.PHONY: baseline
baseline: ## Re-write the golden traces (only after an intended physics change)
	node tools/replay.mjs --write

.PHONY: help
help: ## List the available targets
	@grep -hE '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) \
		| awk 'BEGIN{FS=":.*?## "}{printf "  \033[36m%-12s\033[0m %s\n", $$1, $$2}'
