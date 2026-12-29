import { REJECTION_AR } from "@/lib/p8-monitor";
import { recordRejection, observeCandidate } from "@/lib/p8-monitor.server";
import { chandelierBars, chandelierParams, chandelierStop } from "./profit-policy";
import { sendManagedStop } from "./stop-manager.server";
import { parseBrokerCandles } from "@/lib/broker-candles";
import { quotaStart } from "@/lib/trading-session";
import { outcomeOfPnl } from "./htf";
// MT5 X DIAB SMC runner (metals): 4H trend + 1H BOS/retest. brain_mode "live" sends MT5 orders, "shadow" only logs, "off" stops.
import { decideConfluence } from "@/lib/brain/confluence";
import { crossMetalStillFresh, freshMetalCandles } from "./cross-metal";
import { shadowOutcome, HTF } from "@/lib/brain/htf";
import { entryDataBlock } from "@/lib/mt5-entry-safety";
import { ptsTag } from "@/lib/mt5-points";
import { BOT_SYMBOLS, enabledField, symbolOf } from "@/lib/symbol-config";
import { recordSessionDeals, tradingState } from "@/lib/trading-session.server";
import { smartEntryBlock, withCoordinatedEntry } from "./entry-policy.server";
import { newsEntryBlock } from "./news-protocol.server";

const SYMS = BOT_SYMBOLS;
const AR: Record<string, string> = { XAUUSD: "🥇 ذهب", XAGUSD: "🥈 فضة" };
const TYPE_AR: Record<string, string> = { fvg: "🧠 SMC+ICT (FVG)", ob: "🧠 SMC+ICT (Order Block)" };
const BRAKE_AR: Record<string, string> = {
  weekly_loss: "وصلنا حد الخسارة الأسبوعي 6%",
  two_losses_wait_4h: "خسارتين ورا بعض — منستنى شمعة 4H جديدة",
};
const t = (x: string) => TYPE_AR[x] ?? x;

/** Hypothetical USD for shadow-mode messages only; never used by live risk brakes. */
function pnlOf(s: any, instruments: any) {
  const spec = instruments?.[s.symbol];
  const v =
      s.symbol === "XAGUSD"
        ? Number(spec?.tick_value_loss) / Number(spec?.tick_size)
        : HTF.valuePerLotPt,
    lot = Number(s.lot) || 0;
  if (!Number.isFinite(v) || v <= 0) return 0;
  if (s.outcome === "win") return Math.abs(Number(s.target) - Number(s.entry)) * lot * v;
  if (s.outcome === "loss") return -Math.abs(Number(s.entry) - Number(s.stop)) * lot * v;
  return 0;
}

export async function brainShadowTick(db: any) {
  const state = await tradingState(db);
  const ctl = state.c;
  // Only this corrected runner consumes the explicitly requested deployment-time resume.
  if (
    ctl.resume_pending &&
    state.started &&
    ctl.brain_mode === "live" &&
    ctl.gold_enabled &&
    !entryDataBlock(state.st, Date.now())
  ) {
    const { data: resumed, error } = await db
      .from("mt5_control")
      .update({
        emergency_stop: false,
        resume_pending: false,
        updated_at: new Date().toISOString(),
      })
      .eq("id", 1)
      .eq("resume_pending", true)
      .eq("trading_started_at", state.started)
      .select("id");
    if (error) throw error;
    if (resumed?.length) ctl.emergency_stop = false;
  }
  let currentSymbol: "XAUUSD" | "XAGUSD" = "XAUUSD";
  const status = async (text: string) => {
    const { error } = await db
      .from("mt5_control")
      .update(
        currentSymbol === "XAGUSD"
          ? { silver_analysis_status: text, silver_analysis_at: new Date().toISOString() }
          : { analysis_status: text, analysis_at: new Date().toISOString() },
      )
      .eq("id", 1);
    if (error) throw error;
  };
  await status("جاهز — انتظار تحليل إغلاق الساعة");
  const mode = ctl?.brain_mode ?? "shadow";
  if (mode === "off") {
    await status("التداول مطفي");
    return;
  }
  if (!state.started) {
    await status("بداية التداول غير مثبتة");
    return;
  }
  const live = mode === "live";
  const { loadGoldKlines } = await import("@/functions/gold.functions");
  const { notifyOwners } = await import("@/lib/mt5-telegram.server");
  const { data: st } = await db
    .from("mt5_status")
    .select("payload,updated_at")
    .eq("id", 1)
    .maybeSingle();
  const p = st?.payload ?? {};
  const positions: any[] = Array.isArray(p.positions) ? p.positions : [];
  const balance = Number(p.balance);
  if (!Number.isFinite(balance) || balance <= 0) {
    await status("رصيد MT5 غير صالح");
    return;
  }
  if (live) {
    const block = entryDataBlock(st, Date.now());
    if (block) {
      await status(
        block === "mt5_candles_stale" ? "الشموع قديمة أو غير واصلة" : "بيانات MT5 غير جاهزة",
      );
      return;
    }
    await recordSessionDeals(db, p);
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const now = new Date();
  const dayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  for (const sym of SYMS) {
    currentSymbol = sym;
    let dataOk = false; // candle outages are reported once by the candles watchdog, not per tick
    try {
      const L = (interval: string) =>
        loadGoldKlines({ interval, symbol: sym, maxAgeMs: 60_000 }).then((r) => r.rows);
      const [m15, h1raw, h4raw] = await Promise.all([L("15m"), L("1h"), L("4h")]);
      dataOk = true;
      const h1 = h1raw.slice(0, -1),
        h4 = h4raw.slice(0, -1); // closed bars only
      const symPos = positions.filter((x) => symbolOf(x.symbol) === sym),
        brokerOpen = symPos.length > 0;
      // Live outcomes require ticket-confirmed broker P&L; only shadow outcomes use candles.
      const { data: open } = await db
        .from("brain_signals")
        .select("id,symbol,side,type,entry,stop,target,sl_pts,lot,created_at,command_id")
        .eq("symbol", sym)
        .eq("execution_mode", mode)
        .eq("strategy", "swing")
        .gte("created_at", state.started)
        .is("outcome", null);
      for (const s of open ?? []) {
        let o: string | null = null;
        if (live) {
          const { data: cmd } = await db
            .from("mt5_commands")
            .select("status,result,ticket")
            .eq("id", s.command_id)
            .maybeSingle();
          if (!cmd) {
            if (Date.now() - Date.parse(s.created_at) > 180_000)
              await db
                .from("brain_signals")
                .update({ outcome: "rejected", resolved_at: new Date().toISOString() })
                .eq("id", s.id);
            continue;
          }
          if (["pending", "leased", "unknown"].includes(cmd.status)) continue;
          if (cmd.status !== "executed") {
            await db
              .from("brain_signals")
              .update({ outcome: "rejected", resolved_at: new Date().toISOString() })
              .eq("id", s.id);
            continue;
          }
          const ticket = Number(cmd.result?.ticket ?? cmd.ticket);
          if (!ticket) continue;
          const { data: pnlRows } = await db
            .from("mt5_trade_pnl")
            .select("profit")
            .eq("session_started_at", state.started)
            .eq("ticket", ticket);
          if (positions.some((x) => Number(x.ticket) === ticket) || !pnlRows?.length) continue;
          const profit = +pnlRows.reduce((n: number, x: any) => n + Number(x.profit), 0).toFixed(2);
          await db
            .from("brain_signals")
            .update({ broker_ticket: ticket, realized_pnl: profit })
            .eq("id", s.id);
          o = outcomeOfPnl(profit);
        } else {
          const after = m15.filter((b) => b.time * 1000 > new Date(s.created_at).getTime());
          o = shadowOutcome(
            { side: s.side, stop: Number(s.stop), target: Number(s.target) },
            after,
          );
        }
        if (!o) continue;
        const { data: upd } = await db
          .from("brain_signals")
          .update({ outcome: o, resolved_at: new Date().toISOString() })
          .eq("id", s.id)
          .is("outcome", null)
          .select("id");
        if (!upd?.length || live) continue; // live closes are announced by the broker snapshot message
        const exit = o === "win" ? s.target : s.stop,
          usd = pnlOf({ ...s, outcome: o }, p.instruments);
        await notifyOwners(
          `◆ MT5 X DIAB ┃ 👁️ نتيجة مراقبة\n┈┈┈┈┈┈┈┈┈┈┈┈┈┈\n${AR[sym]} ${s.side === "long" ? "🟢 شراء" : "🔴 بيع"} ┃ ${t(s.type)}\n${o === "win" ? "✅ ضربت الهدف" : "❌ ضربت الستوب"} ┃ ${usd >= 0 ? "+" : ""}${usd.toFixed(2)}$ (افتراضي)\n🎯 ${s.entry} ← ${exit}`,
        );
      }
      // P8 Mode E: no partial close. Nothing moves before +1R; then lock entry and trail 1.5× 1H ATR. Tighten only.
      // Re-read after the resolution loop so a just-resolved signal is never managed in place of the open one.
      if (live && brokerOpen) {
        const { data: openNow, error: openErr } = await db
          .from("brain_signals")
          .select("id,side,entry,sl_pts,created_at,command_id")
          .eq("symbol", sym)
          .eq("execution_mode", mode)
          .eq("strategy", "swing")
          .gte("created_at", state.started)
          .is("outcome", null);
        if (openErr) throw openErr;
        // Fresh broker position price keeps swing protection alive when 1m candles lag.
        const livePx = Number(symPos.find((x: any) => Number(x.price_current) > 0)?.price_current) || 0;
        const m1 = parseBrokerCandles(p, "1m", Date.now(), 60_000, sym) ?? [];
        const px = m1.at(-1)?.close || livePx;
        const closed15 = m15.slice(0, -1);
        for (const sig of px ? (openNow ?? []) : []) {
          const { data: entryCmd } = await db
            .from("mt5_commands")
            .select("status,result,ticket")
            .eq("id", sig.command_id)
            .maybeSingle();
          const ownTicket =
            entryCmd?.status === "executed" ? Number(entryCmd.result?.ticket ?? entryCmd.ticket) : 0;
          const pos = symPos.find((x: any) => ownTicket && Number(x.ticket) === ownTicket);
          if (!pos) continue;
          const t0 = Math.floor(Date.parse(sig.created_at) / 1000);
          const nsl = chandelierStop({
            side: sig.side,
            entry: Number(pos.price_open) || Number(sig.entry),
            slPts: Number(sig.sl_pts),
            price: Number(pos.price_current) || px,
            curSl: Number(pos.sl) || 0,
            atrBars: h1,
            // M1 covers the entry gap; 1H preserves older history beyond the M15 window.
            barsSinceEntry: chandelierBars(m1, closed15, t0, Date.now() / 1000, h1),
            digits: sym === "XAGUSD" ? Number(p.instruments?.XAGUSD?.digits ?? 3) : 2,
            ...chandelierParams(sym),
          });
          await sendManagedStop(db, { ticket: Number(pos.ticket), symbol: sym, sl: nsl, comment: `brain protect ${pos.ticket}` });
        }
      }
      // New entries: one per symbol, at most 2 open overall, only right after an hourly close.
      const { data: still } = await db
        .from("brain_signals")
        .select("id,symbol")
        .eq("execution_mode", mode)
        .eq("strategy", "swing")
        .gte("created_at", state.started)
        .is("outcome", null);
      // Manual positions are ignored: only the bot's own unresolved signals block a new entry.
      if ((still ?? []).some((x: any) => x.symbol === sym)) {
        await status(
          brokerOpen
            ? "إدارة صفقة البوت المفتوحة — لا دخول إضافي"
            : "انتظار تأكيد أمر MT5 أو نتيجة إغلاقه",
        );
        continue;
      }
      if ((still?.length ?? 0) >= HTF.maxOpen) continue;
      const lastClose = (h1.at(-1)?.time ?? 0) + 3600;
      if (nowSec - lastClose > HTF.entryWindowSec || nowSec < lastClose) {
        await status("جاهز — انتظار إغلاق شمعة 1H التالية");
        continue;
      }
      const { data: dup } = await db
        .from("brain_signals")
        .select("id")
        .eq("symbol", sym)
        .eq("execution_mode", mode)
        .eq("strategy", "swing")
        .gte(
          "created_at",
          new Date(Math.max(lastClose * 1000, Date.parse(state.started))).toISOString(),
        )
        .limit(1);
      if (dup?.length) {
        await status("تم تحليل إغلاق الساعة الحالي — انتظار الساعة التالية");
        continue;
      }
      if (live && (ctl?.emergency_stop || !ctl[enabledField(sym)])) continue;
      // Real broker profit only; shadow/legacy outcomes never activate live brakes.
      const current = await tradingState(db, sym);
      const { todayPnl, weekPnl, brake } = current.risk;
      const { data: done, error: de } = await db
        .from("brain_signals")
        .select("symbol,outcome,entry,stop,target,lot,resolved_at")
        .eq("symbol", sym)
        .eq("execution_mode", mode)
        .eq("strategy", "swing")
        .gte("created_at", state.started)
        .not("outcome", "is", null);
      if (de) throw de;
      if (live && brake) {
        await status(current.statusText);
        const { data: ok } = await db.rpc("mt5_rate_hit", {
          p_bucket: `alert:brake:${state.started}:${sym}:${brake}`,
          p_max: 1,
          p_window_sec: 4 * 3600,
        });
        if (ok === true)
          await notifyOwners(
            `◆ MT5 X DIAB ┃ ⏸️ وقف حماية\n┈┈┈┈┈┈┈┈┈┈┈┈┈┈\n${AR[sym]} — ${BRAKE_AR[brake]}\n📉 اليوم ${todayPnl.toFixed(2)}$ ┃ الأسبوع ${weekPnl.toFixed(2)}$\n✅ نتائج MT5 المؤكدة منذ البداية الجديدة`,
          ).catch(() => {});
        continue;
      }
      const { count: tradesToday, error: te } = await db
        .from("brain_signals")
        .select("id", { count: "exact", head: true })
        .eq("symbol", sym)
        .eq("execution_mode", mode)
        .eq("strategy", "swing")
        .or("outcome.is.null,outcome.in.(win,loss)")
        .gte("created_at", quotaStart(state.c, dayStart, state.started));
      if (te) throw te;
      const stopped = (done ?? [])
        .filter((x: any) => x.outcome === "loss" && Date.parse(x.resolved_at) >= dayStart)
        .map((x: any) => ({
          side: (Number(x.target) > Number(x.entry) ? "long" : "short") as "long" | "short",
          entry: Number(x.entry),
          stop: Number(x.stop),
        }));
      const d = decideConfluence({
        h4,
        h1,
        peer: freshMetalCandles(p, sym === "XAUUSD" ? "XAGUSD" : "XAUUSD", "1h", Date.now()),
        m15: m15.slice(0, -1),
        nowSec,
        balance: Math.max(balance, HTF.riskBaseBalance),
        tradesToday: tradesToday ?? 0,
        stopped,
        symbol: sym,
        ...(p.instruments?.[sym] ? { instrument: p.instruments[sym] } : {}),
      });
      if (!d.signal) {
        await status(`انتظار فرصة: ${d.reason}`);
        console.log("htf", sym, d.reason);
        continue;
      }
      const s = d.signal;
      // Swing keeps its structural stop (no cap); overextension and post-target cooldown apply.
      const observed = { symbol: sym, strategy: "swing", side: s.side, entry: s.entry, slPts: s.slPts, barTime: h1.at(-1)?.time ?? 0 };
      let smartReason = "smart_entry_block";
      const smart = await smartEntryBlock(db, sym, s.side, h1, null, nowSec, false, (reason) => { smartReason = reason; });
      if (smart) {
        if (live) await observeCandidate(db, observed, smart, smartReason);
        await status(`انتظار فرصة: ${smart}`);
        continue;
      }
      const needsPeer = !decideConfluence({
        h4,
        h1,
        m15: m15.slice(0, -1),
        nowSec,
        balance: Math.max(balance, HTF.riskBaseBalance),
        tradesToday: tradesToday ?? 0,
        stopped,
        symbol: sym,
        ...(p.instruments?.[sym] ? { instrument: p.instruments[sym] } : {}),
      }).signal;
      const commandId = live ? crypto.randomUUID() : null;
      if (live) {
        const { data: latestCtl } = await db
          .from("mt5_control")
          .select("trading_started_at,emergency_stop,gold_enabled,silver_enabled,brain_mode")
          .eq("id", 1)
          .single();
        if (
          !latestCtl ||
          latestCtl.trading_started_at !== state.started ||
          latestCtl.emergency_stop ||
          !latestCtl[enabledField(sym)] ||
          latestCtl.brain_mode !== "live"
        )
          continue;
        const { data: latest, error: lErr } = await db
          .from("mt5_status")
          .select("payload,updated_at")
          .eq("id", 1)
          .maybeSingle();
        const block = lErr ? "mt5_snapshot_stale" : entryDataBlock(latest, Date.now());
        if (block) {
          await status("توقّف الإرسال: بيانات MT5 غير حديثة");
          continue;
        }
        const { parseBrokerCandles } = await import("@/lib/broker-candles");
        if (
          ["15m", "1h", "4h"].some(
            (f) => !parseBrokerCandles(latest.payload, f, Date.now(), 60_000, sym),
          )
        ) {
          await status("شموع الرمز غير حديثة — لا إرسال");
          continue;
        }
        if (sym === "XAGUSD") {
          const { silverSizing } = await import("@/lib/silver-risk");
          if (
            !silverSizing(
              Math.max(Number(latest.payload?.balance) || 0, HTF.riskBaseBalance),
              s.slPts,
              latest.payload?.instruments?.XAGUSD,
            )
          ) {
            await status("توقّف الإرسال: مخاطرة الفضة أعلى من 1.5% أو مواصفات غير صالحة");
            continue;
          }
        }
        if (
          needsPeer &&
          !crossMetalStillFresh(latest.payload, sym, s.side, 3600, h1.at(-1)?.time ?? 0, Date.now())
        ) {
          await status("توقّف الإرسال: تأكيد المعدن الآخر لم يعد حديثاً");
          continue;
        }
      }
      // Reserve the hourly signal before queuing. A unique index prevents concurrent ticks from sending duplicates.
      const publish = async () => {
        const news = await newsEntryBlock();
        if (news) {
          if (live) await recordRejection(db, observed, "news_freeze", { source: "cloud", message: news });
          throw new Error(news);
        }
        const signalId = crypto.randomUUID();
        const { error: signalError } = await db.from("brain_signals").insert({
          id: signalId,
          command_id: commandId,
          execution_mode: mode,
          symbol: sym,
          side: s.side,
          type: s.type,
          regime: s.side === "long" ? "trend_up" : "trend_down",
          entry: s.entry,
          stop: s.stop,
          target: s.target,
          sl_pts: s.slPts,
          planned_risk_usd: s.riskUsd,
          score: s.score,
          lot: s.lot,
          why: s.why.join(" | "),
        });
        if (signalError?.code === "23505") return;
        if (signalError) throw signalError;
        if (live) {
          const { error } = await db.from("mt5_commands").insert({
            id: commandId,
            action: s.side === "long" ? "BUY" : "SELL",
            symbol: sym,
            lot: s.lot,
            sl: s.stop,
            tp: s.target,
            status: "pending",
            comment: `brain ${s.type} ${ptsTag(s.entry, { stop: s.stop, target: s.target }, sym === "XAGUSD" ? Number(p.instruments?.XAGUSD?.digits ?? 3) : 2)}`,
            expires_at: new Date(Date.now() + 60_000).toISOString(),
          });
          if (error) {
            await db
              .from("brain_signals")
              .update({ outcome: "rejected", resolved_at: new Date().toISOString() })
              .eq("id", signalId);
            throw error;
          }
        }
      };
      if (live) {
        let blocked = "";
        if (!await withCoordinatedEntry(db, sym, s.side, state.started, publish, false, (reason) => { blocked = reason; }, (reason) => recordRejection(db, observed, reason, { source: "cloud" }))) {
          await status(REJECTION_AR[blocked] ?? "انتظار تأمين الصفقة بنفس الاتجاه أو تأكيد الأمر السابق");
          continue;
        }
      } else await publish();
      await status(
        live ? "إشارة معتمدة — بانتظار تأكيد التنفيذ من MT5" : "إشارة مراقبة مسجلة بلا تداول فعلي",
      );
      const rr = (Math.abs(s.target - s.entry) / s.slPts).toFixed(1);
      if (!live)
        await notifyOwners(
          `${live ? "◆ MT5 X DIAB ┃ ⚡ إشارة دخول" : "◆ MT5 X DIAB ┃ 👁️ إشارة مراقبة (بلا صفقة)"}\n┈┈┈┈┈┈┈┈┈┈┈┈┈┈\n${AR[sym]} ${s.side === "long" ? "🟢 شراء" : "🔴 بيع"} ┃ ${t(s.type)}\n\n🎯 دخول: ${s.entry}\n🛑 ستوب: ${s.stop}\n🏁 هدف: ${s.target} (${rr}R)\n📦 لوت ${s.lot} ┃ مخاطرة ${s.riskUsd}$\n\n${s.why.join("\n")}\n📅 صفقة اليوم ${(tradesToday ?? 0) + 1}/${HTF.maxPerDay}\n📉 اليوم: ${todayPnl.toFixed(2)}$ ┃ حد الخسارة اليومي ملغي${live ? "\n┈┈┈┈┈┈┈┈┈┈┈┈┈┈\n⏳ الأمر بالطريق لـ MT5…" : ""}`,
        );
    } catch (e) {
      console.error("brain", sym, e);
      await status("تعذّر التحليل أو التحقق من البيانات — لا دخول حتى تصحيح السبب");
      if (
        live &&
        dataOk &&
        (await db
          .rpc("mt5_rate_hit", { p_bucket: `alert:brain_err:${sym}`, p_max: 1, p_window_sec: 1800 })
          .then(
            (r: any) => r.data === true,
            () => false,
          ))
      ) {
        await notifyOwners(
          `◆ MT5 X DIAB ┃ 🚨 خطأ\n┈┈┈┈┈┈┈┈┈┈┈┈┈┈\n${AR[sym]} — ما انفتحت صفقة`,
        ).catch(() => {});
      }
    }
  }
}
