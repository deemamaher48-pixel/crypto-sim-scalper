# Current work
- [x] Add non-blocking rejection recording and owner alerts for valid candidates and EA replies
- [x] Add broker-confirmed 1R/2R/3R notifications with durable deduplication
- [x] Add owner /p8report and Friday 21:30 UTC schedule, holiday separation and confirmed-result statistics
- [x] Owner chose the current open ticket 12662527 as first counted P8 trade; boundary is its actual signal time
- [x] Monitoring/entry regressions passed (104 tests + 3 owner-command tests); real report delivered to owner Telegram; full suite 288/289 with pre-existing news-calendar fallback test mismatch
- [x] Published monitoring route on Lovable confirmed (unauthenticated POST correctly returns 401)
- [ ] GitHub synchronization/Cloudflare: main still 602efd1 and new worker route returns 404; waits for platform Git sync and the existing main-branch deploy action
- [x] Reconnect GitHub API and Cloudflare API after workspace move
- [x] P8 v18.1 identity pass: Telegram panels/alerts/advisor/reports and web dashboard texts, masculine wording, close confirmation (presentation only)
- [x] Reconnected GitHub API and Cloudflare API after the latest workspace move
- [ ] Identity pass b5c5b1c: confirm GitHub main sync and Cloudflare deploy after the platform push

- [x] Smart Sync: EA/relay/media timing upgraded; Python 36/36 and Vitest 293/293 passed; src and trading logic unchanged
- [ ] Smart Sync: published/VPS activation and GitHub delivery verification wait for platform sync and VPS installation
- [x] Reconnected Cloudflare API and GitHub API after workspace move during Smart Sync

- [x] Channel @FXDIAB phase 1: channel_signals/channel_signal_events tables and channel_broadcast_enabled (off)
- [x] Channel phase 2: captions, anti-spam stop rule, close kinds, once-only threaded publisher with text fallback, private preview; tests pass
- [ ] Channel watermark @FXDIAB: must be drawn by the VPS media program (v2.1 was installed by hand and is not in the project) — waits on the owner
- [ ] Channel phases 3–5 (execution hooks, news guard, panel switch + test button) wait for the owner's go-ahead

- [ ] Owner asked for a test chart snapshot (media v2.2 watermark check)
