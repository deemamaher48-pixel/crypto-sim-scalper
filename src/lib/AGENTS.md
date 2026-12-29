# MT5 bot rules

- Strategy rules (scalp, momentum, news, Fibonacci, cross-metal sizing) live in src/lib/brain/AGENTS.md — read it before changing files there.
- Metals only (XAUUSD/XAGUSD): symbol-config.ts maps explicit broker aliases; unrelated instruments are ignored. Silver swing uses fixed 0.01 lot (scalp/momentum may use 0.02; EA accepts 0.01–0.02) within the existing risk budget, using broker tick values rather than assumed gold contract values.
- MT5 VPS bridge: VPS polls /api/public/mt5/poll, posts /report (bearer key); commands queue in server-only mt5_commands — no inbound port.
- MT5 entries carry SL/TP distances ("pts:SL/TP" in comment, parsed by /pending) and the EA re-anchors them on the broker fill; broker price is the only truth for execution.
- Candles come only from the broker: SimpleBridge writes per-symbol metals M1/M15/H1/H4 to candles.json, relay posts it in /status; stale candles stop entries and the bot-tick watchdog alerts once per outage.
- Swing entries come only from MT5 X DIAB SMC+ICT confluence (pure src/lib/brain/confluence.ts, helpers in htf.ts): evidence scoring (4H/1H trend, 1H BOS, FVG/OB retest, ICT Asia/prev-day sweep + M15 MSS, firm candle, London/NY session) with a minimum score (5); never against a clear 4H trend, never re-enter a zone stopped today, ≥ minRR, up to HTF.maxPerDay per UTC day; reasons logged in brain_signals.why; run once per closed 1H bar.
- Risk brakes live in htf.ts (riskBrake/goldLot): daily and weekly percentage loss brakes are removed by owner; P&L still uses the session-scoped mt5_trade_pnl broker ledger, and two-loss pauses use confirmed live outcomes; shadow/legacy signals never block live entries, and lot rounding never exceeds the risk budget.
- The EA never trails; the cloud brain closes 50% at +1R when lot steps allow (htfPartialLot), moves the stop to entry at +1R (htfBreakEven), and trails behind 1H lows/highs from +1.5R (htfTrail), tighten only — one stop manager avoids conflicts.
- brain_mode in mt5_control: "live" sends orders, "shadow" only logs signals, "off" stops.
- Nightly Telegram report (pure daily-report.ts) takes per-trade P&L from EA deals; "auto"/"brain" comments count as bot trades.
- MT5 failures and VPS/MT5 disconnects alert owners on Telegram once per state change or rate-limited window — never fail silently, never flood.
- Entry coordination uses a unique database lease through exposure re-read and order publication, released immediately afterward; EA v15 checks broker stops at entry or better on same-metal/same-side bot tickets — avoids simultaneous exposure without a timed trading cooldown.
- Market regime (pure src/lib/brain/regime.ts, D1 built from H4) runs in shadow: runners log the label and would-be verdict in notes/brain_signals.why only; enforcement waits for owner approval after a review week.
- Structural stops decide risk; scalp/momentum now use real-balance risk with 0.01 fallback; swing ≥0.01 remains sized from max(balance, 1000); EA silver budget check disabled. Loss brakes still use real balance.
- Smart entry guards (entry-policy.ts SMART, smartEntryBlock): scalp/momentum use adaptive monetary sizing; gold retains a 15-point hard ceiling, silver uses broker contract value instead of a fixed price-distance cap; all three systems skip entries >2.5 ATR beyond EMA20 on their entry frame and, after a live same-symbol/same-side win, wait for a ≥1 ATR pullback (6h window) — prevents chasing climaxes; swing keeps its structural stop.

- Shared profit-policy locks 85% of the current broker target distance when current fresh broker price reaches 90%; 0.01 volume locks 1R at 2R and 2R at 3R. Stops tighten only, pending/leased/unknown stop requests block duplicate publication; broker acceptance is required, never promise guaranteed fills. Swing new targets cap at 4R without violating 2R; existing broker targets remain unchanged.

- Profit policy is pure in brain/profit-policy.ts; all strategies merge structure, entry protection and harvest into one tighten-only stop published by stop-manager.server.ts, preventing competing stop commands.
- New scalp targets are fixed and swing targets are tick-bounded relative to original risk; existing broker targets are not retroactively shortened, preserving open-trade execution.

- Bridge v17: relay sends canonical XAUUSD/XAGUSD and the EA resolves the broker symbol (plain, .INZO, or Market Watch match); one relay (Windows mutex) and one EA (GlobalVariable heartbeat), atomic cmd→work claim and .tmp→res reply, same-id replay cache — prevents duplicate delivery producing false already_open; already_open is never treated as success.

- Bridge result accepts authenticated late successes after expiry and restores only rejected entry signals; executed replies remain idempotent so broker executions are not orphaned.
- Status close-alert lookup matches previous broker tickets in both command and result fields rather than arbitrary date/row limits; long-lived trades remain visible.
- Relay outbox retries delivery at five-second per-item intervals without bypassing polling cadence; EA unread claims recover without overwriting commands and only the owner touches heartbeat/media.

- Telegram advisor is local, owner-only and rate-limited; explain broker context in plain Syrian Arabic, label estimates and uncertainty, and never change execution or imply guaranteed protection.

- P8: the three runners manage stops only with chandelierStop (no partial closes, 4R targets) — see src/lib/brain/AGENTS.md. EA v18 adds final guards: stop-relative adverse slippage cap (25% of the stop, 2.50–6.00 gold / 0.05–0.15 silver), momentum_other_metal_open, and opposite_position_open for every bot entry (v18.3); the cloud checks stay the first line, the EA the last.

- P8 observation hooks never alter trading; server-only reports use owner-confirmed activation, ticket-matched ledger aggregates and separate holidays. Durable per-owner event claims suppress duplicate alerts; missing risk is excluded from R only.
- Telegram identity (brand.ts: logo, divider, html escape): messages built with it are HTML and callers pass parse_mode; /p8report text stays tag-free, the panel button formats it — one escape path.
- Telegram bulk-close buttons open an askclose confirmation; only closeall/silverclose queue, and push notifications carry no close button — prevents accidental closes.

- Public channel broadcast (pure channel-broadcast.ts, sender channel-broadcast.server.ts) only reports broker-confirmed tickets: unique (ticket, event_key) claim before sending, replies threaded on the stored entry message_id, text fallback when the chart fails, off unless mt5_control.channel_broadcast_enabled; it never throws into bridge/trading paths and never changes orders.
- Channel posts are driven only by observeChannel after each /status snapshot (pure channelPlan): opens need an executed brain command with the same broker ticket, closes need the EA closed-deal record, exit price is rebuilt from confirmed P&L (display only), and updates are skipped when the entry was never posted — one broker-truth path for both bridges.
