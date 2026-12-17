# Current work
- [x] Photo-first channel entries: one image+caption, durable 15-second fallback checked on broker snapshots, late-image replies; 333 tests pass
- [x] Channel phases 1–3: server-only state, deduplicated broker-confirmed opens/stops/closes and threaded text fallback
- [x] Phase 4: persistent news notices matching the existing 20-minute freeze and 10-minute end; no new trading decisions or schedules
- [x] Phase 5: verified desired-state switch, confirmation before a public test, independent chart replies after entry text
- [x] Reconnect Cloudflare API and GitHub API in the new workspace
- [x] Verify @XDIAB_BOT has channel posting permission and send the owner the new panel
- [x] Final regressions: 329/329 tests pass; latest build OK
- [ ] Live publication/activation verification (including prior identity and Smart Sync delivery checks) waits for publication/platform synchronization; broadcast remains off until the owner enables it
- [ ] Public test and a real entry→chart→stop→close thread wait for the owner's test confirmation and future broker events
- [ ] Current VPS media appearance/source reconciliation waits for the owner's full installed file or an actual current chart; project media_worker.py remains v1.0 and was not overwritten

- [x] Export latest source commit 3723d5f with live schema metadata, secret names, checks and deployment evidence as a verified ZIP; no trading edits
