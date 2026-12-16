<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.
<!-- LOVABLE:END -->

# Agent rules
- Percentage loss-brake enforcement and its panel state come from the shared pure riskBrake/sessionBrake helpers; disabled limits use null, not zero, so reporting cannot accidentally stop entries.
- MT5 media runs in a sidecar to isolate trading failures.
- Recent MT5 commands are displayed on the authenticated operations page, not the dashboard; both reuse the existing overview query to keep execution behavior unchanged.
- Telegram recent commands live in the read-only history sub-panel with refresh/back callbacks, not the main owner panel, to keep controls concise without changing trade execution.
- Telegram's main panel shows operational status and confirmed executed-entry counts; strategy details, positions and settings use separate sub-panels to keep the owner view concise without changing entry logic.
- Telegram uses TELEGRAM_BOT_TOKEN directly (connector fallback); webhook secret derives from it — survives workspace moves.
- Telegram panel formatting travels with its view; HTML views escape dynamic text and the webhook preserves their parse mode so emphasis renders safely on sends and refreshes.
- Telegram symbol controls use explicit desired states in the same mt5_control fields as the website, with read-back verification; operational requests remain broker-confirmed, never reported as executed on queue insertion.
- Trade history is never truncated on insert; account reads paginate until exhausted, and src/lib/trade-history.ts shares outcome presentation.
- Pure trading logic (indicators, signals, risk) lives in src/lib/brain/ (htf.ts, scalp.ts, momentum.ts, news.ts) with tests; server code imports it.
- Bot execution runs in server code (src/routes/api/public/jobs/bot-tick.ts and src/lib/brain/*.server.ts; authenticated owner actions in src/functions/mt5-admin.functions.ts) — workers are stateless, no in-memory bot state.
- API credentials table has no client grants; only server functions read it via admin client — secrets never reach the browser.
- Background bot: a managed schedule calls /api/public/jobs/bot-tick every minute, running only the MT5 X DIAB brain and watchdogs — keeps the system light.
- src/lib has its own AGENTS.md (MT5 bot rules) — read it before changing files there.
- Automatic entries use fail-closed one-minute account/candle checks before analysis and again before queuing; ticket-based broker outcomes are persisted per strategy, never inferred from account balance — prevents disconnected entries and cross-strategy cooldown contamination.
- Trading resets use a durable mt5_control session boundary and starting balance; live risk and all panels share the server-only session ledger of broker-confirmed metals tickets, excluding legacy/shadow results and deposits.
- Reserve each hourly signal before queuing its command and enforce a unique execution-mode/hour index; this prevents concurrent ticks from opening duplicate entries.
- Persist analysis status and its timestamp in mt5_control; panels show fresh account/candle/control/risk blockers separately from normal signal waiting.
- A deployment-time resume request is consumed only by the corrected runner after fresh MT5 data; explicit owner emergency-stop actions clear it so deployment cannot override a later stop.
- VPS maintenance runs only whitelisted tasks (src/lib/vps-tasks.ts) via the relay polling /api/public/mt5/vps-tasks; restarts need confirmation and are refused while a bot ticket is open — no remote arbitrary shell, no inbound port.
- Relay public asset downloads use an explicit browser User-Agent without bridge credentials — hosting rejects Python's default agent and asset requests must not expose the bridge key.
- Relay cadence is adaptive: 1s status/0.25s polling with open positions or for 2 minutes after any command, 3s when idle, 15s status/5s polling on metals weekends — cuts idle requests within the 60s freshness and 60/min limits.
- Relay self-updates use fixed public assets, syntax validation and a detached rollback supervisor; success requires a fresh cloud status response, and MT5 itself is never restarted.

- Metals share account loss brakes but keep per-symbol candles, cooldowns, hourly reservations and controls; silver sizing requires broker tick metadata and a second EA-side risk check to prevent gold contract assumptions.
- Telegram close alerts come only from bot-opened tickets (executed "brain" commands); manual MT5 trades are ignored everywhere — owner trades them independently.
- Telegram P&L shows all bot strategies (daily/weekly, per-strategy) from mt5_trade_pnl; swing brakes still use swing rows only.
- Telegram manual weekly adjustments (presentation-only telegram-weekly helper, explicit UTC weeks) are folded into the displayed weekly total; never in the broker ledger, risk or quotas.
- Owner "reset trade counters" writes reset:<ISO> into mt5_control.strategy (retired column, no migration tool); quotaStart() makes daily quotas/per-day loss stops count from it while P&L and account loss brakes are untouched.
- Telegram "reset counters" also re-enables scalp and momentum and refreshes their status text; P&L, balance and loss brakes stay untouched.

- AI is advisory only (src/lib/ai.server.ts, OpenAI-compatible fetch, AI_BASE_URL/AI_API_KEY/AI_MODEL from env): it never opens, closes or modifies trades and every failure returns null so trading continues.
- Emergency stop blocks only BUY/SELL (/pending + relay); expired commands swept at /pending and bot-tick.
- Missed profits: display-only src/lib/telegram-missed.ts, never in the ledger/risk — keeps it truthful.

- Scalp/momentum admission checks opposite unresolved swing exposure against broker-confirmed stops under a per-metal publication lease; swing/news admission rules are unchanged.
- Entry planned price travels via ptsTag/parsePts and relay planned_entry as candle Bid; EA compares fresh Bid for both sides with its stop-relative cap, while BUY execution uses Ask and spread is guarded separately — avoids counting spread as adverse movement.

- P8 observation hooks never alter trading; server-only reports use owner-confirmed activation, ticket-matched ledger aggregates and separate holidays. Durable per-owner event claims suppress duplicate alerts; missing risk is excluded from R only.
- Telegram identity lives in src/lib/brand.ts (logo, divider, html escape): owner messages built with it are HTML and callers pass parse_mode; plain /p8report text stays tag-free and the panel button formats it — one escape path avoids broken messages.
- Telegram bulk-close buttons open an askclose confirmation; closeall/silverclose stay the only queuing callbacks and push notifications carry no close button — prevents accidental closes.
