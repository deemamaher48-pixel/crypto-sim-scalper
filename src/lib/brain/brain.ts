// New decision brain (pure): liquidity map -> market regime -> 3 entry types -> 5-point score -> structure stop + risk lot.
// Bars use UTC seconds. No server code here so every rule stays testable.
export type Bar = { time: number; open: number; high: number; low: number; close: number; volume?: number };
export type Side = "long" | "short";
export type Regime = "trend_up" | "trend_down" | "range" | "explosion" | "dead";
export type Level = { price: number; kind: string };
import { marketPhase } from "./market-clock";
export type BrainConfirm = { count: number; level: "قوية" | "جيدة" | "عادية"; notes: string[] };
export type BrainSignal = { side: Side; type: "trend" | "range" | "sweep" | "breakout" | "opening"; entry: number; stop: number; target: number; slPts: number; score: number; why: string[]; regime: Regime; confirm?: BrainConfirm };

/** Per-symbol scales (price units). */
export const BRAIN = {
  XAUUSD: { minRange: 0.6, nearPts: 1.2, stopBuf: 0.3, minSl: 2.0, maxSl: 6.0, valuePerLotPt: 100, maxSpread: 0.4, fixedLot: 0 },
  US100: { minRange: 6, nearPts: 10, stopBuf: 2, minSl: 8, maxSl: 25, valuePerLotPt: 1, maxSpread: 3, fixedLot: 1 },
  GER30: { minRange: 6, nearPts: 10, stopBuf: 2, minSl: 8, maxSl: 25, valuePerLotPt: 1, maxSpread: 3, fixedLot: 1 },
} as const;
export type BrainSym = keyof typeof BRAIN;
export const MIN_SCORE = 3;
export const RISK_PCT = 0.01;

const avgRange = (b: Bar[], n = 14) => { const s = b.slice(-n); return s.reduce((a, k) => a + (k.high - k.low), 0) / Math.max(1, s.length); };

/** 1) Liquidity map: previous UTC day high/low, Asia (00-07 UTC) high/low, recent 15m swing points. */
export function liquidityMap(m15: Bar[], nowSec: number): Level[] {
  const day = Math.floor(nowSec / 86400) * 86400, out: Level[] = [];
  const prev = m15.filter((k) => k.time >= day - 86400 && k.time < day);
  if (prev.length) { out.push({ price: Math.max(...prev.map((k) => k.high)), kind: "قمة أمس" }, { price: Math.min(...prev.map((k) => k.low)), kind: "قاع أمس" }); }
  const asia = m15.filter((k) => k.time >= day && k.time < day + 7 * 3600);
  if (asia.length) { out.push({ price: Math.max(...asia.map((k) => k.high)), kind: "قمة آسيا" }, { price: Math.min(...asia.map((k) => k.low)), kind: "قاع آسيا" }); }
  const s = m15.slice(-40);
  for (let i = 2; i < s.length - 2; i++) {
    const k = s[i]!;
    if (k.high > s[i - 1]!.high && k.high > s[i - 2]!.high && k.high >= s[i + 1]!.high && k.high >= s[i + 2]!.high) out.push({ price: k.high, kind: "قمة 15د" });
    if (k.low < s[i - 1]!.low && k.low < s[i - 2]!.low && k.low <= s[i + 1]!.low && k.low <= s[i + 2]!.low) out.push({ price: k.low, kind: "قاع 15د" });
  }
  return out;
}

/** Swing highs/lows (fractal of 2) on a frame. */
function swings(b: Bar[]) {
  const hi: number[] = [], lo: number[] = [];
  for (let i = 2; i < b.length - 2; i++) {
    const k = b[i]!;
    if (k.high >= Math.max(b[i - 1]!.high, b[i - 2]!.high, b[i + 1]!.high, b[i + 2]!.high)) hi.push(k.high);
    if (k.low <= Math.min(b[i - 1]!.low, b[i - 2]!.low, b[i + 1]!.low, b[i + 2]!.low)) lo.push(k.low);
  }
  return { hi, lo };
}

/** 2) Market regime from 5m structure + 1m ranges. */
export function marketRegime(m1: Bar[], m5: Bar[], sym: BrainSym): Regime {
  const cfg = BRAIN[sym];
  const r1 = avgRange(m1, 14), last = m1.at(-1);
  if (!last || m5.length < 20) return "dead";
  if (r1 < cfg.minRange) return "dead";
  if (last.high - last.low >= 2.5 * avgRange(m1.slice(0, -1), 30)) return "explosion";
  const { hi, lo } = swings(m5.slice(-40));
  if (hi.length >= 2 && lo.length >= 2) {
    const up = hi.at(-1)! > hi.at(-2)! && lo.at(-1)! > lo.at(-2)!;
    const dn = hi.at(-1)! < hi.at(-2)! && lo.at(-1)! < lo.at(-2)!;
    if (up) return "trend_up";
    if (dn) return "trend_down";
  }
  return "range";
}

const nearest = (levels: Level[], p: number) => levels.reduce<Level | null>((a, l) => (!a || Math.abs(l.price - p) < Math.abs(a.price - p) ? l : a), null);
const body = (k: Bar) => Math.abs(k.close - k.open) / Math.max(1e-9, k.high - k.low);

/** 4) Five-point score. */
export function scoreSignal(p: { side: Side; regime: Regime; h1Side: Side | null; nearLevel: boolean; firmCandle: boolean; sessionOk: boolean; spreadOk: boolean }) {
  const why: string[] = []; let s = 0;
  if (p.h1Side === p.side) { s++; why.push("✅ مع اتجاه الساعة"); } else why.push("❌ ضد/بلا اتجاه الساعة");
  if (p.nearLevel) { s++; why.push("✅ عند منطقة سيولة"); } else why.push("❌ بعيد عن السيولة");
  if (p.firmCandle) { s++; why.push("✅ شمعة دخول قوية"); } else why.push("❌ شمعة ضعيفة");
  if (p.sessionOk) { s++; why.push("✅ جلسة مناسبة"); } else why.push("❌ جلسة ضعيفة");
  if (p.spreadOk) { s++; why.push("✅ سبريد طبيعي"); } else why.push("❌ سبريد عالي");
  return { score: s, why };
}

/** 5) Lot so the stop loses at most RISK_PCT of balance (min 0.01, rounded down). */
export function riskLot(balance: number, slPts: number, sym: BrainSym, maxLot = 0.05) {
  if (BRAIN[sym].fixedLot) return BRAIN[sym].fixedLot; // broker minimum 1 lot on indices: stop width carries the risk
  const risk = balance * RISK_PCT, perLot = slPts * BRAIN[sym].valuePerLotPt;
  if (!(perLot > 0)) return 0.01;
  return Math.min(maxLot, Math.max(0.01, Math.floor((risk / perLot) * 100) / 100));
}

export function h1Side(h1: Bar[]): Side | null {
  if (h1.length < 50) return null;
  const s = h1.slice(-50), avg = s.reduce((a, k) => a + k.close, 0) / s.length, c = s.at(-1)!.close;
  return c > avg ? "long" : c < avg ? "short" : null;
}

/** Session point: any live phase except quiet gold Asia. */
export function sessionOk(sym: BrainSym, nowSec: number) {
  const p = marketPhase(sym, nowSec).phase;
  return p === "open" || p === "overlap" || p === "session";
}

/** Opening range = first 15 one-minute bars after the open. */
export function openingRange(m1: Bar[], openSec: number) {
  const r = m1.filter((k) => k.time >= openSec && k.time < openSec + 15 * 60);
  return r.length >= 10 ? { hi: Math.max(...r.map((k) => k.high)), lo: Math.min(...r.map((k) => k.low)) } : null;
}

/** 3) Entry types + structure stop. Returns null with a reason when nothing qualifies. */
export function brainDecide(a: { sym: BrainSym; m1: Bar[]; m5: Bar[]; m15: Bar[]; h1: Bar[]; spread: number | null; nowSec: number; blockedSides?: Side[] }): { signal: BrainSignal | null; regime: Regime; reason: string } {
  const cfg = BRAIN[a.sym], regime = marketRegime(a.m1, a.m5, a.sym), mp = marketPhase(a.sym, a.nowSec);
  if (mp.phase === "closed") return { signal: null, regime, reason: mp.label };
  const spreadOk = a.spread == null || a.spread <= cfg.maxSpread;
  if (mp.phase === "open" && (mp.minutesSinceOpen ?? 99) < 2 && !spreadOk) return { signal: null, regime, reason: "سبريد الافتتاح عالي" };
  if (regime === "dead") return { signal: null, regime, reason: "سوق ميت" };
  const levels = liquidityMap(a.m15, a.nowSec), k = a.m1.at(-1)!, prev = a.m1.slice(-6, -1);
  let side: Side | null = null, type: BrainSignal["type"] | null = null;
  // v2 opening discipline: first 15 min only map the range, then only trade its breakout until the open phase ends.
  const isOpen = mp.phase === "open" && mp.openSec != null;
  if (isOpen && (mp.minutesSinceOpen ?? 0) < 15) return { signal: null, regime, reason: "مراقبة أول 15 دقيقة من الافتتاح" };
  const or = isOpen ? openingRange(a.m1, mp.openSec!) : null;
  if (or) {
    levels.push({ price: or.hi, kind: "قمة الافتتاح" }, { price: or.lo, kind: "قاع الافتتاح" });
    if (body(k) >= 0.6 && k.close > or.hi && k.open <= or.hi) { side = "long"; type = "opening"; }
    else if (body(k) >= 0.6 && k.close < or.lo && k.open >= or.lo) { side = "short"; type = "opening"; }
  }
  if (isOpen && !side) return { signal: null, regime, reason: "وقت الافتتاح: ناطر كسر نطاق الافتتاح" };
  const lvl = nearest(levels, k.close), near = !!lvl && Math.abs(lvl.price - k.close) <= cfg.nearPts;
  const vw = dayVwap(a.m1, a.nowSec);
  const vwapOk = (s: Side) => vw == null || (s === "long" ? k.close > vw : k.close < vw);
  // v2 sweep: clear rejection wick (≥40% of the bar) and never against the 5m trend.
  const rng = Math.max(1e-9, k.high - k.low);
  for (const l of side ? [] : levels) {
    if (regime !== "trend_up" && k.high > l.price && k.close < l.price && k.close < k.open && (k.high - Math.max(k.open, k.close)) / rng >= 0.4) { side = "short"; type = "sweep"; break; }
    if (regime !== "trend_down" && k.low < l.price && k.close > l.price && k.close > k.open && (Math.min(k.open, k.close) - k.low) / rng >= 0.4) { side = "long"; type = "sweep"; break; }
  }
  if (!side && regime === "explosion" && body(k) >= 0.6) { const s: Side = k.close > k.open ? "long" : "short"; if (vwapOk(s)) { side = s; type = "breakout"; } }
  if (!side && (regime === "trend_up" || regime === "trend_down")) {
    const up = regime === "trend_up", pulled = up ? prev.some((p) => p.close < p.open) : prev.some((p) => p.close > p.open);
    if (pulled && vwapOk(up ? "long" : "short") && (up ? k.close > k.open && k.close > prev.at(-1)!.high : k.close < k.open && k.close < prev.at(-1)!.low)) { side = up ? "long" : "short"; type = "trend"; }
  }
  if (!side && regime === "range" && near && lvl) {
    if (lvl.kind.includes("قاع") && k.close > k.open) { side = "long"; type = "range"; }
    if (lvl.kind.includes("قمة") && k.close < k.open) { side = "short"; type = "range"; }
  }
  if (!side || !type) return { signal: null, regime, reason: `ما في نموذج دخول (${regime})` };
  if (a.blockedSides?.includes(side)) return { signal: null, regime, reason: "تبريد 15 دقيقة بعد ستوب بنفس الاتجاه" };
  const win = a.m1.slice(-6);
  const ext = side === "long" ? Math.min(...win.map((x) => x.low)) - cfg.stopBuf : Math.max(...win.map((x) => x.high)) + cfg.stopBuf;
  let slPts = Math.abs(k.close - ext);
  if (slPts > cfg.maxSl) return { signal: null, regime, reason: `الستوب ${slPts.toFixed(2)} أوسع من المسموح` };
  slPts = Math.max(slPts, cfg.minSl);
  const rr = type === "range" ? 1.5 : 2.0, d = side === "long" ? 1 : -1;
  const sc = scoreSignal({ side, regime, h1Side: h1Side(a.h1), nearLevel: near, firmCandle: body(k) >= 0.55, sessionOk: mp.phase !== "asia", spreadOk });
  if (sc.score < MIN_SCORE) return { signal: null, regime, reason: `علامة ${sc.score}/5 أقل من ${MIN_SCORE}` };
  const why = [`🕘 المرحلة: ${mp.label}`, ...sc.why.filter((w) => !w.includes("جلسة"))];
  const confirm = signalConfirm({ sym: a.sym, side, type, m1: a.m1, nowSec: a.nowSec, phaseLabel: mp.label, phase: mp.phase, firm: body(k) >= 0.6 });
  return { regime, reason: "ok", signal: { side, type, entry: k.close, stop: +(k.close - d * slPts).toFixed(2), target: +(k.close + d * slPts * rr).toFixed(2), slPts: +slPts.toFixed(2), score: sc.score, why, regime, confirm } };
}

/** Background confirmation (user rule: confirmation only, never a filter — it never blocks or changes an entry).
 *  Checks: daily VWAP side, entry type matching the session scenario, momentum candle. */
export function dayVwap(m1: Bar[], nowSec: number): number | null {
  const day = Math.floor(nowSec / 86400) * 86400;
  const b = m1.filter((k) => k.time >= day);
  if (b.length < 5) return null;
  let pv = 0, v = 0;
  for (const k of b) { const w = Number((k as any).volume ?? (k as any).tick_volume) > 0 ? Number((k as any).volume ?? (k as any).tick_volume) : 1; pv += ((k.high + k.low + k.close) / 3) * w; v += w; }
  return pv / v;
}
export function sessionScenario(sym: BrainSym, phase: string, label: string): BrainSignal["type"][] {
  if (sym !== "XAUUSD") return phase === "open" ? ["opening", "sweep", "breakout"] : ["trend", "breakout", "sweep"];
  if (phase === "asia") return ["range", "sweep"];
  if (label.includes("لندن") && phase === "open") return ["sweep", "opening", "trend"];
  if (phase === "open" || phase === "overlap") return ["opening", "breakout", "trend"];
  return ["trend", "sweep", "breakout"];
}
export function signalConfirm(a: { sym: BrainSym; side: Side; type: BrainSignal["type"]; m1: Bar[]; nowSec: number; phase: string; phaseLabel: string; firm: boolean }): BrainConfirm {
  const notes: string[] = []; let n = 0;
  const vw = dayVwap(a.m1, a.nowSec), c = a.m1.at(-1)!.close;
  if (vw != null && (a.side === "long" ? c > vw : c < vw)) { n++; notes.push(`✅ ${a.side === "long" ? "فوق" : "تحت"} VWAP اليوم (${vw.toFixed(2)})`); }
  else notes.push(vw == null ? "➖ VWAP غير متوفر" : `➖ عكس VWAP اليوم (${vw.toFixed(2)})`);
  if (sessionScenario(a.sym, a.phase, a.phaseLabel).includes(a.type)) { n++; notes.push("✅ متوافق مع سيناريو الجلسة"); } else notes.push("➖ مو سيناريو الجلسة المعتاد");
  if (a.firm) { n++; notes.push("✅ زخم قوي"); } else notes.push("➖ زخم عادي");
  return { count: n, level: n === 3 ? "قوية" : n === 2 ? "جيدة" : "عادية", notes };
}

/** Virtual outcome of a shadow signal from later 1m bars: stop first if both touched in one bar. */
export function shadowOutcome(s: { side: Side; stop: number; target: number }, after: Bar[]): "win" | "loss" | null {
  for (const b of after) {
    const hitS = s.side === "long" ? b.low <= s.stop : b.high >= s.stop;
    const hitT = s.side === "long" ? b.high >= s.target : b.low <= s.target;
    if (hitS) return "loss";
    if (hitT) return "win";
  }
  return null;
}

/** v2 staged profit lock (user rule: a trade that showed clear profit never turns into a loss):
 *  +1.2R → stop to entry + 5% R; +1.6R → lock at least +0.8R, then trail 0.8R behind price. Only tightens. */
export function brainRunnerSl(a: { side: Side; entry: number; slPts: number; price: number; curSl: number }): number | null {
  const { side, entry, slPts, price, curSl } = a;
  if (!(slPts > 0)) return null;
  const dir = side === "long" ? 1 : -1, move = (price - entry) * dir;
  if (move < 1.2 * slPts) return null;
  const want = move >= 1.6 * slPts
    ? entry + dir * Math.max(0.8 * slPts, move - 0.8 * slPts)
    : entry + dir * 0.05 * slPts;
  const better = curSl > 0 ? (want - curSl) * dir > 0.05 * slPts : true;
  return better ? Math.round(want * 100) / 100 : null;
}
