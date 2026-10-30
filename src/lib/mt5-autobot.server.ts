import { spreadBlocked, inWeekendClose } from "@/lib/smart-scalp";
import { sniperLiteBracket, sniperLiteSignal } from "@/lib/sniper-lite";
import { asianRange, dailyPivot, engineTurbo, pivotBias, sessionAt } from "@/lib/session-engine";
import { aiReviewTrade } from "@/lib/ai-analyst.server";
import { loadGoldKlines } from "@/functions/gold.functions";
import { ptsTag } from "@/lib/mt5-points";
import { circuitBreaker } from "@/lib/circuit-breaker";
import { adaptTurbo, botBalances, outcomesFrom, type Adapt } from "@/lib/turbo-learn";
import { swingPivotOk, swingSignal, swingTimeBlock } from "@/lib/swing";
import { NEWS, newsPhase, scheduledPhase } from "@/lib/news-window";

const BLOCK_AR: Record<string, string> = {
  emergency_stop: "⛔ قاطع الطوارئ مفعّل — البوت ما رح يفتح صفقات لحتى تشغّليه",
  spread_wide: "📏 السبريد عند إينزو واسع هلق — البوت بيستنى لحتى يرجع طبيعي",
  rollover: "🌙 وقت التسوية اليومية (2-4 فجراً بالشام) — سبريد عالي، البوت بيرجع لحاله بعدها",
  weekend: "😴 السوق مسكّر عطلة الأسبوع — البوت نايم وبيرجع لحاله ليل الأحد",
  daily_limit: "📊 وصلنا الحد اليومي لعدد الصفقات",
  loss_streak_3: "🛡️ 3 خسائر حقيقية ورا بعض — صمام الأمان وقّف الدخول لحماية الحساب",
  daily_loss_limit: "🛡️ وصلت خسارة اليوم 20$ — توقف لحماية الحساب لبكرا",
};
/** Tell Telegram once whenever the bot's stop reason changes (and once when it resumes). */
async function reportState(db: any, reason: string | null) {
  try {
    // Last stop reason is kept as one mt5_rate_limits row "block:<reason>" (mt5_status only allows id=1).
    const { data } = await db.from("mt5_rate_limits").select("bucket").like("bucket", "block:%").limit(1);
    const last = data?.[0] ? String(data[0].bucket).slice(6) || null : null;
    if (last === reason) return;
    await db.from("mt5_rate_limits").delete().like("bucket", "block:%");
    const { error } = await db.from("mt5_rate_limits").insert({ bucket: `block:${reason ?? ""}`, hits: 0, window_start: new Date().toISOString() });
    if (error) { console.error("reportState save", error); return; } // never notify if state can't be saved (no spam)
    const { notifyOwners } = await import("@/lib/mt5-telegram.server");
    await notifyOwners(reason ? `⏸️ البوت وقّف الدخول التلقائي\n${BLOCK_AR[reason] ?? reason}` : "▶️ البوت رجع يدوّر على صفقات تلقائياً");
  } catch (e) { console.error("reportState", e); }
}

// Gold auto-bot for the MT5 bridge: strategy signal -> (AI veto for SNIPER) -> queue one BUY/SELL (0.01, SL+TP).
// MT5 holds SL/TP itself; the EA allows two positions (one swing + one turbo).
export const AUTO = { lot: 0.01, ttlSec: 30, minGapMin: 1, lossGapMin: 5, maxPerDay: 200, symbol: "XAUUSD", strategy: "TURBO_SCALP_1M" as "TURBO_SCALP_1M" | "SNIPER_1M" };

export async function mt5AutoTick() {
  const { supabaseAdmin: db } = await import("@/integrations/supabase/client.server");
  const r: any = await tick();
  if (r && (r.action === "idle" || r.action === "blocked")) await reportState(db, r.reason);
  else await reportState(db, null);
  await saveTick(db, r);
  return r;
}

/** Last tick action + reason, shown by the Telegram server-check button. Stored as one "tick:<json>" row. */
async function saveTick(db: any, r: any) {
  try {
    const txt = JSON.stringify({ a: String(r?.action ?? ""), r: typeof r?.reason === "string" ? r.reason.slice(0, 180) : "" , s: typeof r?.swing === "string" ? r.swing.slice(0, 120) : "" });
    await db.from("mt5_rate_limits").delete().like("bucket", "tick:%");
    await db.from("mt5_rate_limits").insert({ bucket: `tick:${txt}`, hits: 0, window_start: new Date().toISOString() });
  } catch (e) { console.error("saveTick", e); }
}

async function tick() {
  const { supabaseAdmin: db } = await import("@/integrations/supabase/client.server");
  const { data: ctl } = await (db as any).from("mt5_control").select("emergency_stop,strategy,lot,tp_points,sl_points,max_per_day").eq("id", 1).maybeSingle();
  if (!ctl || ctl.emergency_stop) return { action: "idle", reason: "emergency_stop" };
  const strategy = (ctl as { strategy?: string }).strategy ?? AUTO.strategy;
  if (inWeekendClose(Date.now())) return { action: "idle", reason: "weekend" };

  const since = new Date(Date.now() - AUTO.minGapMin * 60_000).toISOString();
  const day = new Date(); day.setUTCHours(0, 0, 0, 0);
  const [{ data: recent }, { count }] = await Promise.all([
    db.from("mt5_commands").select("id").in("action", ["BUY", "SELL"]).like("comment", "auto%").neq("status", "cancelled").gte("created_at", since).limit(1),
    db.from("mt5_commands").select("id", { count: "exact", head: true }).in("action", ["BUY", "SELL"]).like("comment", "auto%").gte("created_at", day.toISOString()),
  ]);
  if (recent?.length) return { action: "wait", reason: "recent_entry" };
  // Never stack entries: wait while any entry (auto or manual) is still queued and unexpired.
  const { data: queued } = await db.from("mt5_commands").select("id").in("action", ["BUY", "SELL"]).in("status", ["pending", "leased"]).gt("expires_at", new Date().toISOString()).limit(1);
  if (queued?.length) return { action: "wait", reason: "entry_in_queue" };
  // Live MT5 snapshot (relay posts every ~20s): don't spam entries while a position is open.
  const { data: st } = await (db as any).from("mt5_status").select("payload,updated_at").eq("id", 1).maybeSingle();
  const fresh = st?.updated_at && Date.now() - Date.parse(st.updated_at) < 120_000;
  const liveSpread = fresh ? Number(st.payload?.spread) : NaN;
  if (spreadBlocked(Number.isFinite(liveSpread) ? liveSpread : null, Date.now())) return { action: "idle", reason: Number.isFinite(liveSpread) ? "spread_wide" : "rollover" };
  const allPositions: any[] = fresh && Array.isArray(st.payload?.positions) ? st.payload.positions : [];
  // Manual trades never occupy bot slots or get managed (user rule).
  const { botPositions, manageOpenPositions } = await import("@/lib/mt5-manager.server");
  const positions: any[] = await botPositions(db, allPositions);
  let managed: unknown = undefined;
  if (positions.length > 0) {
    managed = await manageOpenPositions(db, positions, typeof st.payload?.balance === "number" ? st.payload.balance : undefined);
  }
  // Two slots: one swing + one turbo. SNIPER keeps the old one-position rule.
  const { swingTickets } = await import("@/lib/mt5-manager.server");
  const swingSet = await swingTickets(db);
  const isSw = (p: { ticket: number }) => swingSet.has(Number(p.ticket));
  const swingOpen = positions.some((p) => isSw(p));
  const turboOpen = positions.some((p) => !isSw(p));
  if (positions.length >= 2 || (strategy !== "TURBO_SCALP_1M" && positions.length > 0)) return { action: "manage", results: managed };
  if ((count ?? 0) >= (ctl.max_per_day ?? AUTO.maxPerDay)) return { action: "blocked", reason: "daily_limit" };
  const bal = typeof st?.payload?.balance === "number" ? st.payload.balance : undefined;
  // Daily circuit breaker: balance at each executed auto entry (bal: tag) gives each trade's real P/L.
  let adapt: Adapt = { blockSide: null, minStrength: 0, note: "" };
  let lastPnl: number | undefined;
  let lastOut: { side: "long" | "short"; pnl: number } | undefined;
  let outCount = 0;
  if (bal !== undefined) {
    // All executed entries today; manual/Telegram test trades are marked so learning and the breaker ignore them.
    // Manual breaker reset (user choice): only entries after the stored reset time count.
    const { data: rst } = await db.from("mt5_rate_limits").select("window_start").eq("bucket", "breaker_reset").maybeSingle();
    const since = rst?.window_start && new Date(rst.window_start) > day ? new Date(rst.window_start) : day;
    const { data: done } = await db.from("mt5_commands").select("action,comment").in("action", ["BUY", "SELL"]).eq("status", "executed").gte("created_at", since.toISOString()).order("created_at", { ascending: true });
    const entries = (done ?? []).map((r: any) => {
      const manual = !String(r.comment ?? "").startsWith("auto");
      return { side: (r.action === "BUY" ? "long" : "short") as "long" | "short", bal: manual ? 0 : Number(/bal:(-?[\d.]+)/.exec(r.comment ?? "")?.[1]), manual };
    }).filter((e: any) => e.manual || Number.isFinite(e.bal));
    const outs = outcomesFrom(entries, bal);
    // Loss-streak circuit breaker disabled (user choice): bot keeps trading normally.
    void circuitBreaker; void botBalances;
    adapt = adaptTurbo(outs);
    lastPnl = outs.at(-1)?.pnl;
    lastOut = outs.at(-1);
    outCount = outs.length;
  }

  // Smart cooldown (user spec): 1 min after a win (AUTO.minGapMin), 5 min after a losing bot trade.
  let lossAt: number | undefined;
  if (lastOut && lastOut.pnl < 0) {
    // Remember when this loss was first seen (keyed by outcome count) so the 5 min run from the close, not the entry.
    const key = `loss_cool`, seen = outCount;
    const { data: cool } = await (db as any).from("mt5_rate_limits").select("window_start,hits").eq("bucket", key).maybeSingle();
    let at = cool && Number(cool.hits) === seen ? Date.parse(cool.window_start) : NaN;
    if (!Number.isFinite(at)) { at = Date.now(); await (db as any).from("mt5_rate_limits").upsert({ bucket: key, window_start: new Date(at).toISOString(), hits: seen }, { onConflict: "bucket" }); }
    lossAt = at;
    if (Date.now() - at < AUTO.lossGapMin * 60_000) return { action: "wait", reason: `⏸️ تبريد ${AUTO.lossGapMin} دقائق بعد خسارة` };
  }
  const k1 = await loadGoldKlines({ interval: "1m" });
  const c1 = k1.rows.slice(0, -1);
  const price = k1.rows[k1.rows.length - 1]!.close;
  let side!: "long" | "short", b!: { stop: number; target: number }, ai!: { confidence: number | string }, smartWhy = "", lot = Number(ctl.lot ?? AUTO.lot);
  let swingTag = "";
  let swingWait = "";
  // Session + daily pivot compass (TURBO strategy only): buy only above P, sell only below, on the last closed 5m bar.
  const now = Date.now(), session = sessionAt(now);
  const ms = (rows: { time: number }[]) => rows.map((k: any) => ({ ...k, time: k.time * 1000 }));
  let h1: any[] = [], m15: any[] = [], m5rows: any[] = [], bias: "long" | "short" | null = null, pivot: ReturnType<typeof dailyPivot> = null;
  if (strategy === "TURBO_SCALP_1M") {
    const [k15, kh, k5] = await Promise.all([loadGoldKlines({ interval: "15m" }), loadGoldKlines({ interval: "1h" }), loadGoldKlines({ interval: "5m" })]);
    m15 = k15.rows.slice(0, -1); h1 = kh.rows.slice(0, -1);
    pivot = dailyPivot(ms(kh.rows), now);
    const m5 = k5.rows.slice(0, -1);
    m5rows = m5;
    if (pivot && m5.length) bias = pivotBias(m5[m5.length - 1]!.close, pivot);
  }
  if (strategy === "TURBO_SCALP_1M" && !swingOpen && (ctl.swing_enabled ?? true) && session !== "ROLLOVER") {
    const tb = swingTimeBlock(now);
    const sw = tb ? { side: null, reason: tb } as const : swingSignal(m15, h1, price);
    swingWait = sw.reason;
    if (sw.side && !swingPivotOk(sw.side, bias, sw.fresh, price, pivot?.P ?? null)) swingWait = "سوينغ: البيفوت اليومي عكس الاتجاه";
    else if (sw.side) {
      const r = await aiReviewTrade({ symbol: "XAUUSD", side: sw.side, price, stop: sw.stop, target: sw.target, signalReason: `SWING 15m/1H: ${sw.reason}`, bars: m15, filter: h1, frame: "15m" });
      if (r.approve) {
        side = sw.side; b = sw; ai = r; swingTag = "SW "; lot = Number(ctl.lot ?? AUTO.lot);
        if (sw.half) lot = Math.max(0.01, Math.floor((lot / 2) * 100 + 1e-6) / 100); // stop 8.5–11 → half lot
        smartWhy = `🌊 سوينغ: ${sw.reason} | AI ${r.confidence}% — ${r.reason}`;
      } else swingWait = `سوينغ رُفض AI: ${r.reason}`;
    }
  }
  if (swingTag) { /* swing chosen */ }
  else if (turboOpen) return { action: "manage", results: managed, swing: swingWait };
  else if (strategy === "TURBO_SCALP_1M") {
    // News shock filter (user choice): only the first 3 min after a scheduled high-impact release block entries; then trade freely.
    const shock = scheduledPhase(Date.now());
    if (shock?.phase === "shock") return { action: "wait", reason: `📰 صدمة الخبر — ${shock.why} (أول 3 دقائق بس)` };
    const news = null as ReturnType<typeof newsPhase>;
    void NEWS;
    // Turbo direction follows the 1m trend (EMA21 vs EMA50), not the daily pivot — user choice.
    const { ema } = await import("@/lib/trading");
    const cls = c1.map((k) => k.close);
    const t21 = ema(cls, 21).at(-1)!, t50 = ema(cls, 55).at(-1)!;
    const turboBias: "long" | "short" = t21 > t50 ? "long" : "short";
    // Session engine: Asia bounce / London Asia-range breakout / flexible trend pullback or micro-breakout.
    const swingPos = positions.find((p) => isSw(p));
    let sig: any = engineTurbo(c1, session, turboBias, asianRange(ms(m15), now), null);
    const { m5Gate } = await import("@/lib/m5-structure");
    const { htfGate, counterTrendGuard } = await import("@/lib/htf-gate");
    const { needsHeavyGate } = await import("@/lib/heavy-gate");
    const { firm } = await import("@/lib/reversal");
    const { rsi } = await import("@/lib/trading");
    const heavy = sig.side ? needsHeavyGate(lastPnl, m5rows, sig.side) : false;
    let blocked = sig.side ? (heavy ? (m5Gate(m5rows, sig.side) ?? htfGate(h1, sig.side)) : null) : sig.reason;
    let counter: string | null = null;
    if (!blocked && sig.side && m5rows.length > 20) {
      const r5arr = rsi(m5rows.map((k: any) => k.close), 14);
      const r5 = r5arr.at(-1) ?? 50;
      blocked = counterTrendGuard(h1, m5rows, sig.side, r5, firm(m5rows), r5arr);
      const { isCounterTrend, bottomConfirmed } = await import("@/lib/htf-gate");
      if (!blocked && isCounterTrend(h1, sig.side)) counter = bottomConfirmed(m5rows, r5arr, sig.side) ?? "عكس ترند الساعة";
    }
    // Counter-trend trades (user spec): half lot (min 0.01), need 1m ADX10 > 25; normal stop (2.2–4.0), no tight cap.
    if (counter && !blocked) {
      const { adx: adxFn } = await import("@/lib/trading");
      const ax = adxFn(c1, 10).adx.at(-1) ?? NaN;
      if (!(ax > 25)) blocked = `↩️ عكس ترند الساعة و ADX ${Number.isFinite(ax) ? ax.toFixed(0) : "-"} ≤ 25`;
    }
    if (counter && !blocked) {
      lot = Math.max(0.01, +(Number(ctl.lot ?? AUTO.lot) / 2).toFixed(2));
      sig = { ...sig, reason: `${sig.reason} | ↩️ ${counter} (لوت مخفف)` };
    }
    // Fast-scalp guards (user rule): buy only above VWAP / sell only below, and a side that just hit a stop is
    // locked until structure breaks its way again; a blocked or wrong-side signal flips on a fresh 5-bar break.
    const { vwapBlock, sideLocked, flipSignal } = await import("@/lib/scalp-guard");
    if (!blocked && sig.side) blocked = vwapBlock(c1, sig.side) ?? (sideLocked(lastOut, m5rows, sig.side, lossAt, Date.now(), c1) ? "🔒 هالاتجاه أكل ستوب — ما منعيده لحتى يكسر الهيكل لصالحه" : null);
    if (blocked) {
      const fl = flipSignal(c1);
      if (fl && !sideLocked(lastOut, m5rows, fl.side, lossAt, Date.now(), c1)) { sig = { ...fl, score: 2, tag: "FLIP" }; blocked = null; }
    }
    // Reversal entries (aiREV) removed (user choice): they caused counter-trend trades.
    if (blocked) return { action: "wait", reason: blocked };
    // Anti-chase (user rule): only blocks truly stretched tips (ATR-aware), never normal trend momentum.
    const { chaseBlock } = await import("@/lib/mt5-manager");
    const { atr: atrFn, adx: adxNowFn } = await import("@/lib/trading");
    // FLIP has its own anti-chase (≤ 1.0 pt past the broken level) inside flipSignal.
    const chase = sig.tag === "FLIP" ? null : chaseBlock(sig.side, price, ema(cls, 8).at(-1)!, atrFn(c1, 10).at(-1) ?? 0, adxNowFn(c1, 10).adx.at(-1) ?? NaN);
    if (chase) return { action: "wait", reason: chase };
    // Retest wait removed (user choice): it contradicted the ATR-aware anti-chase and choked entries.
    side = sig.side;
    if (adapt.blockSide === side && sig.score < 3) return { action: "wait", reason: `learn: ${adapt.note}` };
    // AI roadmap (background plan, zero latency): skip turbo entries against a fresh confident AI direction.
    const { readRoadmap } = await import("@/lib/ai-roadmap.server");
    const { roadmapGate } = await import("@/lib/ai-roadmap");
    const rmBlock = roadmapGate(await readRoadmap(db).catch(() => null), side!, Date.now());
    if (rmBlock) return { action: "wait", reason: rmBlock };
    // User SL/TP points stay maximums — except in high-vol (wick-proof) mode, where the 4.2–7.0 stop runs at 0.01.
    const { lotForSl, turboSlWide, isTurboHighVol } = await import("@/lib/session-engine");
    const hv = isTurboHighVol(c1);
    const slPts = hv ? sig.slPts : Math.min(sig.slPts, Number(ctl.sl_points ?? sig.slPts));
    const tpPts = hv ? sig.tpPts : Math.min(sig.tpPts, Number(ctl.tp_points ?? sig.tpPts));
    // Dynamic lot scaling (user spec): stop > 4.0 → 0.01 to keep dollar risk.
    lot = lotForSl(lot, slPts);
    if (turboSlWide(c1, side!, price)) lot = 0.01; // wide-stop fallback or high-vol → 0.01
    const d = side === "long" ? 1 : -1;
    b = { stop: price - d * slPts, target: price + d * tpPts };
    smartWhy = `${sig.reason} | ستوب ${slPts} هدف ${tpPts}`; ai = { confidence: sig.tag };
    const unsecured = positions.some((p) => !(p.sl > 0 && (p.type === "BUY" ? p.sl >= p.price_open : p.sl <= p.price_open)));
    void unsecured; // Lot fixed at control lot (user choice: no score-based size-up).
    if (sig.score >= 2) smartWhy += ` | 💪 قوة ${sig.score}/3`;
    if (adapt.note) smartWhy += ` | 🧠 ${adapt.note}`;
    if (news) {
      const k5 = await loadGoldKlines({ interval: "5m" });
      const r = await aiReviewTrade({ symbol: "XAUUSD", side, price, stop: b.stop, target: b.target, signalReason: `NEWS TURBO after ${news.why}: ${sig.reason}. Confirm the post-news direction is real, not a fakeout.`, bars: c1, filter: k5.rows.slice(0, -1), frame: "1m" });
      if (!r.approve) return { action: "vetoed", reason: `📰 AI رفض صفقة الخبر: ${r.reason}` };
      ai = r; swingTag = "NW "; lot = Number(ctl.lot ?? AUTO.lot);
      smartWhy = `📰 تيربو خبر (${news.why}) | AI ${r.confidence}% — ${r.reason}`;
    }
  } else {
    const k5 = await loadGoldKlines({ interval: "5m" });
    const sig = sniperLiteSignal(c1);
    if (!sig?.side) return { action: "wait", reason: sig?.reason ?? "no_data" };
    side = sig.side; b = sniperLiteBracket(side, price, sig.atr);
    const r = await aiReviewTrade({ symbol: "XAUUSD", side, price, stop: b.stop, target: b.target, signalReason: sig.reason, bars: c1, filter: k5.rows.slice(0, -1), frame: "1m" });
    if (!r.approve) return { action: "vetoed", reason: r.reason };
    ai = r;
  }
  const sig = { side };

  const { data, error } = await db.from("mt5_commands").insert({
    action: sig.side === "long" ? "BUY" : "SELL", symbol: AUTO.symbol, lot,
    sl: +b.stop.toFixed(2), tp: +b.target.toFixed(2), status: "pending",
    comment: `auto ${swingTag}ai${ai.confidence} ${ptsTag(price, b)}${bal !== undefined ? ` bal:${bal}` : ""}`, expires_at: new Date(Date.now() + AUTO.ttlSec * 1000).toISOString(),
  }).select("id").single();
  if (error) throw error;
  // Owner "trade opened" alert is sent only after MT5 confirms the fill (see /api/public/mt5/result).
  void smartWhy;
  return { action: "queued", id: data.id, side: sig.side, sl: b.stop, tp: b.target };
}

