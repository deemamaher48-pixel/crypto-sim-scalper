# Roadmap
- [x] Correct EA slippage to Bid-to-Bid and add safe closed M1 chandelier history for all three P8 runners
- [x] Run focused regressions: 89 Vitest tests, 3 Python/actual-EA-function tests, and build OK
- [ ] Owner: publish corrected cloud code and compile corrected EA on VPS; requires deployment and VPS access
- [x] Connect Cloudflare API (new workspace)
- [x] Connect GitHub API (new workspace)
- [ ] Owner: copy SimpleBridge.mq5, relay_simple.py, media_worker.py to VPS and compile
- [x] Connect Cloudflare API (new workspace)
- [x] Connect GitHub API (new workspace)

- [x] Reconnect Cloudflare API in the newly moved workspace
- [x] Reconnect GitHub API in the newly moved workspace
- [x] Apply execution audit fixes and run focused regressions (no strategy or session changes)

- [x] Keep this pass limited to requested fixes and focused checks under the owner’s remaining-credit constraint
- [ ] Owner: deploy and compile the updated EA and restart the updated relay on VPS (requires VPS access)

- [x] Add isolated owner Telegram advisor and conflict notice; seven focused tests, live panel and live AI analysis passed
- [x] Verify AI responds before buying additional usage; current live call succeeded

- [x] Implement and test opposite-unsecured-swing filter for scalp/momentum only and adverse entry slippage transport/EA guard
- [ ] Owner: update relay and compile updated SimpleBridge on VPS; confirm live guard after publishing

- [x] Link Cloudflare API and GitHub API in the workspace moved during this request

- [x] P8 upgrade: chandelier stop for swing/scalp/momentum, 4R targets, no partials, gold-only scalp, one momentum ticket across metals, EA v18 guards, tests
- [x] Owner: EA v18.1 (SimpleBridge.mq5) copied into MQL5\Experts on the VPS and compiled there (0 errors, owner screenshot 2026-12-15)
