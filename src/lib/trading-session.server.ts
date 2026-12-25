import { strategyOfComment } from "@/lib/mt5-telegram-controls";
import { BOT_SYMBOLS, SYMBOL_LABEL, enabledField, type BotSymbol } from "./symbol-config";
import { validInstrument } from "./silver-risk";
import { botPnl, confirmedDeals, sessionBrake, BRAKE_TEXT } from "./trading-session";
import { entryDataBlock } from "./mt5-entry-safety";
import { parseBrokerCandles } from "./broker-candles";

/** Only MT5-confirmed tickets opened after the reset can contribute to this session. */
export async function recordSessionDeals(db: any, payload: any) {
  const { data: c, error } = await db
    .from("mt5_control")
    .select("trading_started_at")
    .eq("id", 1)
    .single();
  if (error) throw error;
  if (!c.trading_started_at) return;
  const { data: cmds, error: ce } = await db
    .from("mt5_commands")
    .select("result,ticket,comment")
    .in("symbol", [...BOT_SYMBOLS])
    .eq("status", "executed")
    .in("action", ["BUY", "SELL"])
    .like("comment", "brain%")
    .gte("created_at", c.trading_started_at);
  if (ce) throw ce;
  // Scalp/momentum tickets carry "brain scalp"/"brain mom" comments; their P&L stays out of the swing brakes.
  const strategyOf = new Map<number, "swing" | "scalp" | "momentum">();
  for (const x of cmds ?? []) {
    const t = Number(x.result?.ticket ?? x.ticket);
    if (t > 0 && String(x.comment ?? "").startsWith("brain"))
      strategyOf.set(t, strategyOfComment(String(x.comment)));
  }
  const tickets = [...strategyOf.keys()];
  const { data: prior, error: priorError } = await db
    .from("mt5_trade_pnl")
    .select("ticket,day")
    .eq("session_started_at", c.trading_started_at);
  if (priorError) throw priorError;
  const days = new Map<number, string>(
    (prior ?? []).map((x: any) => [Number(x.ticket), String(x.day)]),
  );
  // EA reports closed positions. Replayed snapshots across midnight must not count a ticket twice.
  const rows = confirmedDeals(payload.deals, tickets).map((x) => ({
    ...x,
    strategy: strategyOf.get(x.ticket) ?? "swing",
    session_started_at: c.trading_started_at,
    day: days.get(x.ticket) ?? new Date().toISOString().slice(0, 10),
    updated_at: new Date().toISOString(),
  }));
  if (rows.length) {
    const { error: pe } = await db
      .from("mt5_trade_pnl")
      .upsert(rows, { onConflict: "session_started_at,ticket,day" });
    if (pe) throw pe;
  }
}

export async function tradingState(db: any, symbol: BotSymbol = "XAUUSD") {
  const [{ data: c, error: ce }, { data: st, error: se }] = await Promise.all([
    db.from("mt5_control").select("*").eq("id", 1).single(),
    db.from("mt5_status").select("payload,updated_at").eq("id", 1).maybeSingle(),
  ]);
  if (ce || se || !c) throw new Error("تعذّر قراءة حالة التداول");
  const started = c.trading_started_at,
    p = st?.payload ?? {},
    now = Date.now();
  const [{ data: rows, error: re }, { data: done, error: de }] = started
    ? await Promise.all([
        db
          .from("mt5_trade_pnl")
          .select("day,profit")
          .eq("session_started_at", started)
          .eq("strategy", "swing"),
        db
          .from("brain_signals")
          .select("realized_pnl,resolved_at")
          .eq("symbol", symbol)
          .eq("execution_mode", "live")
          .eq("strategy", "swing")
          .gte("created_at", started)
          .not("resolved_at", "is", null)
          .not("realized_pnl", "is", null)
          .order("resolved_at", { ascending: false })
          .limit(2),
      ])
    : [
        { data: [], error: null },
        { data: [], error: null },
      ];
  if (re || de) throw new Error("تعذّر التحقق من نتائج MT5");
  const lastTwoLossAt =
    done?.length === 2 && done.every((x: any) => Number(x.realized_pnl) < 0)
      ? Math.floor(Date.parse(done[0].resolved_at) / 1000)
      : null;
  const { data: allRows, error: ae } = started
    ? await db.from("mt5_trade_pnl").select("day,profit,strategy").eq("session_started_at", started)
    : { data: [], error: null };
  if (ae) throw new Error("تعذّر قراءة أرباح البوت");
  const bot = botPnl(allRows ?? [], now);
  const balance = Number(p.balance);
  const risk = sessionBrake(balance, rows ?? [], lastTwoLossAt, now);
  const blockers: string[] = [];
  if (c.resume_pending) blockers.push("استئناف التداول ينتظر وصول النسخة المصححة المنشورة");
  if (!started) blockers.push("بداية التداول الجديدة غير مثبتة");
  if (c.emergency_stop) blockers.push("إيقاف الطوارئ مفعّل");
  if (c.brain_mode !== "live")
    blockers.push(c.brain_mode === "off" ? "التداول مطفي" : "وضع مراقبة — لا أوامر فعلية");
  if (!c[enabledField(symbol)]) blockers.push(`دخول ${SYMBOL_LABEL[symbol]} مطفي`);
  if (!Number.isFinite(balance) || balance <= 0) blockers.push("رصيد MT5 غير صالح");
  const block = entryDataBlock(st, now);
  if (block)
    blockers.push(
      block === "mt5_disconnected"
        ? "MT5 غير متصل"
        : block === "mt5_candles_stale"
          ? "الشموع قديمة أو غير واصلة"
          : "بيانات الحساب قديمة",
    );
  for (const f of ["15m", "1h", "4h"]) {
    const bars = parseBrokerCandles(p, f, now, 60_000, symbol);
    if (!bars || (f === "1h" && bars.length < 121) || (f === "4h" && bars.length < 31))
      blockers.push(`شموع ${f === "4h" ? "4H" : f === "1h" ? "1H" : "15M"} ناقصة أو قديمة`);
  }
  if (symbol === "XAGUSD" && !validInstrument(p.instruments?.XAGUSD))
    blockers.push("مواصفات عقد الفضة غير واصلة — حدّث الإكسبرت");
  if (risk.brake) blockers.push(BRAKE_TEXT[risk.brake] ?? risk.brake);
  const analysisAt = symbol === "XAGUSD" ? c.silver_analysis_at : c.analysis_at;
  const analysisStatus = symbol === "XAGUSD" ? c.silver_analysis_status : c.analysis_status;
  const recent = analysisAt && now - Date.parse(analysisAt) < 180_000;
  if (!recent) blockers.push("آخر فحص للعقل غير حديث — يلزم التحقق من التشغيل الدوري");
  return {
    c,
    st,
    p,
    started,
    risk,
    bot,
    blockers,
    lastTwoLossAt,
    statusText: blockers.length
      ? blockers.join("\n")
      : (analysisStatus ?? "جاهز — بانتظار إشارة SMC + ICT"),
    analysisAt: analysisAt as string | null,
  };
}
