// NASDAQ (US100) auto-bot: same EA/relay as gold, fully isolated slots, cooldowns, settings and stops.
// Runs every bot tick after gold; open NASDAQ positions are managed by the shared manager (per-symbol scale).
import { loadGoldKlines } from "@/functions/gold.functions";
import { aiReviewTrade } from "@/lib/ai-analyst.server";
import { entryDataBlock, ENTRY_MAX_AGE_MS, lossCooldown } from "@/lib/mt5-entry-safety";
import { readTicketOutcomes } from "@/lib/mt5-outcomes.server";
import { ptsTag } from "@/lib/mt5-points";
import { fridayCutoff } from "@/lib/session-engine";
import { inWeekendClose } from "@/lib/smart-scalp";
import { swingSignal } from "@/lib/swing";
import { daxTimeBlock, getSymbolConfig, MAX_RISK_POSITIONS, nasTimeBlock, riskPositions, symbolOf, symbolTurbo } from "@/lib/symbol-config";
import { scheduledPhase } from "@/lib/news-window";

type IndexSym = "US100" | "GER30";
const META = {
  US100: { name: "الناسداك", broker: "US100.INZO", on: "nas_enabled", lot: "nas_lot", spread: "spread_nas", bucket: "nasblock:", time: nasTimeBlock },
  GER30: { name: "الداكس", broker: "GER30.INZO", on: "dax_enabled", lot: "dax_lot", spread: "spread_dax", bucket: "daxblock:", time: daxTimeBlock },
} as const;
type R = { action: string; reason?: string; [k: string]: unknown };

/** Telegram once per changed NASDAQ stop reason (data/connection problems only — never spam waits). */
async function alertOnce(db: any, SYM: IndexSym, reason: string | null) {
  const M = META[SYM];
  try {
    const { data } = await db.from("mt5_rate_limits").select("bucket").like("bucket", `${M.bucket}%`).limit(1);
    const last = data?.[0] ? String(data[0].bucket).slice(M.bucket.length) || null : null;
    if (last === reason) return;
    await db.from("mt5_rate_limits").delete().like("bucket", `${M.bucket}%`);
    const { error } = await db.from("mt5_rate_limits").insert({ bucket: `${M.bucket}${reason ?? ""}`, hits: 0, window_start: new Date().toISOString() });
    if (error) return;
    const { notifyOwners } = await import("@/lib/mt5-telegram.server");
    await notifyOwners(reason ? `⏸️ ${M.name} وقّف الدخول\n${reason}` : `▶️ ${M.name} رجع يدوّر على صفقات`);
  } catch (e) { console.error("nas alert", e); }
}

export const nasdaqTick = (db: any) => indexTick(db, "US100");
export const daxTick = (db: any) => indexTick(db, "GER30");

async function indexTick(db: any, SYM: IndexSym): Promise<R> {
  const M = META[SYM];
  const { data: ctl } = await db.from("mt5_control").select(`emergency_stop,max_per_day,${M.on},${M.lot}`).eq("id", 1).maybeSingle();
  if (!ctl || ctl.emergency_stop) return { action: "idle", reason: "emergency_stop" };
  if (ctl[M.on] !== true) return { action: "idle", reason: `${SYM}_off` };
  const now = Date.now();
  if (inWeekendClose(now)) return { action: "idle", reason: "weekend" };
  if (fridayCutoff(now)) return { action: "wait", reason: "🛑 الجمعة بعد 19:30 UTC — ما في صفقات جديدة" };
  const tb = M.time(now);
  if (tb) return { action: "wait", reason: tb };
  const cfg = getSymbolConfig(SYM);

  const since = new Date(now - 60_000).toISOString();
  const [{ data: recent }, { data: queued }] = await Promise.all([
    db.from("mt5_commands").select("id").in("action", ["BUY", "SELL"]).eq("symbol", SYM).like("comment", "auto%").neq("status", "cancelled").gte("created_at", since).limit(1),
    db.from("mt5_commands").select("id").in("action", ["BUY", "SELL"]).eq("symbol", SYM).in("status", ["pending", "leased"]).gt("expires_at", new Date(now).toISOString()).limit(1),
  ]);
  if (recent?.length) return { action: "wait", reason: "recent_entry" };
  if (queued?.length) return { action: "wait", reason: "entry_in_queue" };

  const { data: st, error: stErr } = await db.from("mt5_status").select("payload,updated_at").eq("id", 1).maybeSingle();
  const dataBlock = stErr ? "mt5_snapshot_stale" : entryDataBlock(st, now);
  if (dataBlock) return { action: "blocked", reason: dataBlock };
  const spread = Number(st.payload?.[M.spread]);
  if (!Number.isFinite(spread)) { await alertOnce(db, SYM, `📏 سبريد ${M.name} مو واصل من MT5 — حدّثي الإكسبيرت`); return { action: "blocked", reason: `${SYM}_spread_unknown` }; }
  if (spread > cfg.maxSpread) return { action: "wait", reason: `📏 سبريد ${M.name} ${spread.toFixed(2)} > ${cfg.maxSpread}` };
  const shock = scheduledPhase(now);
  if (shock?.phase === "shock") return { action: "wait", reason: `📰 صدمة الخبر — ${shock.why}` };

  let c1: any[], m15: any[], h1: any[], price: number;
  try {
    const [k1, k15, kh] = await Promise.all(["1m", "15m", "1h"].map((interval) => loadGoldKlines({ interval, maxAgeMs: ENTRY_MAX_AGE_MS, symbol: SYM })));
    c1 = k1!.rows.slice(0, -1); m15 = k15!.rows.slice(0, -1); h1 = kh!.rows.slice(0, -1); price = k1!.rows.at(-1)!.close;
  } catch {
    await alertOnce(db, SYM, `⏳ شموع ${M.name} (${M.broker}) ناقصة أو قديمة — تأكدي إن الرمز مفتوح والإكسبيرت محدّث`);
    return { action: "blocked", reason: `${SYM}_candles_stale` };
  }
  await alertOnce(db, SYM, null);

  const { botPositions, swingTickets } = await import("@/lib/mt5-manager.server");
  if (riskPositions((st.payload.positions as any[]) ?? []) >= MAX_RISK_POSITIONS) return { action: "wait", reason: `🛡️ صمام الحساب: ${MAX_RISK_POSITIONS} صفقات مفتوحة بمخاطرة` };
  const mine = (await botPositions(db, st.payload.positions as any[])).filter((p: any) => symbolOf(p.symbol) === SYM);
  const swings = await swingTickets(db);
  const swingOpen = mine.some((p: any) => swings.has(Number(p.ticket)));
  const turboOpen = mine.some((p: any) => !swings.has(Number(p.ticket)));
  const day = new Date(now); day.setUTCHours(0, 0, 0, 0);
  const { count } = await db.from("mt5_commands").select("id", { count: "exact", head: true }).in("action", ["BUY", "SELL"]).eq("symbol", SYM).like("comment", "auto%").gte("created_at", day.toISOString());
  if ((count ?? 0) >= (ctl.max_per_day ?? 200)) return { action: "blocked", reason: "daily_limit" };
  const outcomes = (await readTicketOutcomes(db, st.payload, now)).filter((o) => o.symbol === SYM);
  const lot = Math.min(0.01, Number(ctl[M.lot] ?? cfg.turboLot)) || 0.01;

  let side: "long" | "short" | null = null, slPts = 0, tpPts = 0, tag = "", why = "";
  let swingWait = "";
  if (!swingOpen) {
    const sw = swingSignal(m15, h1, price, { minSl: cfg.swingSlMin, maxSl: cfg.swingSlMax, slPad: cfg.swingSlBuffer, halfAbove: Infinity });
    swingWait = sw.reason;
    if (sw.side && !lossCooldown(outcomes, "SWING", sw.side, now, SYM)) {
      const r = await aiReviewTrade({ symbol: SYM, side: sw.side, price, stop: sw.stop, target: sw.target, signalReason: `${SYM} SWING 15m/1H: ${sw.reason}`, bars: m15, filter: h1, frame: "15m" });
      if (r.approve) { side = sw.side; slPts = sw.slDist; tpPts = +(sw.slDist * 2.5).toFixed(2); tag = `SW ai${r.confidence}`; why = sw.reason; }
      else swingWait = `سوينغ رُفض AI: ${r.reason}`;
    }
  }
  if (!side) {
    if (turboOpen) return { action: "manage", reason: "turbo_open", swing: swingWait };
    const sig = symbolTurbo(c1, cfg);
    if (!sig.side) return { action: "wait", reason: sig.reason, swing: swingWait };
    if (lossCooldown(outcomes, "TURBO", sig.side, now, SYM)) return { action: "wait", reason: `⏸️ تبريد 10 دقائق لـ${M.name} بعد خسارة بنفس الاتجاه` };
    side = sig.side; slPts = sig.slPts; tpPts = sig.tpPts; tag = `ai${sig.tag}`; why = sig.reason;
  }

  // Recheck the account right before queuing (fail closed).
  const { data: latest, error: lErr } = await db.from("mt5_status").select("payload,updated_at").eq("id", 1).maybeSingle();
  const finalBlock = lErr ? "mt5_snapshot_stale" : entryDataBlock(latest, Date.now());
  if (finalBlock) return { action: "blocked", reason: finalBlock };
  const d = side === "long" ? 1 : -1;
  const b = { stop: price - d * slPts, target: price + d * tpPts };
  const bal = typeof st.payload?.balance === "number" ? st.payload.balance : undefined;
  const { data, error } = await db.from("mt5_commands").insert({
    action: side === "long" ? "BUY" : "SELL", symbol: SYM, lot, sl: +b.stop.toFixed(2), tp: +b.target.toFixed(2), status: "pending",
    comment: `auto ${tag} ${ptsTag(price, b)}${bal !== undefined ? ` bal:${bal}` : ""}`, expires_at: new Date(Date.now() + 30_000).toISOString(),
  }).select("id").single();
  if (error) throw error;
  return { action: "queued", id: data.id, side, sl: b.stop, tp: b.target, reason: why };
}
