// SWING_15M (user spec, simple): 1H price vs EMA50 sets the side; 15m ADX14 ≥ 20, RSI14 band, and either an EMA21
// bounce with a candle in trend direction or a 10-bar high/low break. Stop behind 5 bars (4.5–7.5, wider skipped).
import { adx, ema, rsi, type Side } from "@/lib/trading";
import type { Bar } from "@/lib/smart-scalp";

export const SWING = {
  minAdx: 20, look: 10, rsi: { long: [42, 68], short: [32, 58] }, slBars: 5, slPad: 0.3, minSl: 4.5, maxSl: 7.5, halfAbove: 6, rr: 2.5,
  firstPts: 5.5, beLock: 0.5, trailRr: 1.8, trailBars: 3, posMinSl: 4.2,
} as const;

export type SwingSignal =
  | { side: Side; stop: number; target: number; slDist: number; half: boolean; fresh: boolean; path: "PB" | "BOS"; reason: string }
  | { side: null; reason: string };

/** 1H trend (user spec): last close above EMA50 → long, below → short. */
export function h1TrendInfo(h1: Bar[]): { side: Side; fresh: boolean; gap: number } | null {
  const c = h1.map((k) => k.close), n = c.length - 1;
  if (n < 50) return null;
  const e50 = ema(c, 50)[n]!, px = c[n]!;
  if (!Number.isFinite(e50) || px === e50) return null;
  return { side: px > e50 ? "long" : "short", fresh: false, gap: Math.abs(px - e50) };
}

export function h1Trend(h1: Bar[]): Side | null {
  return h1TrendInfo(h1)?.side ?? null;
}

/** No new swings 90 min before the 20:00 UTC rollover, on Friday after 18:00 UTC, or on the weekend. */
export function swingTimeBlock(ms: number): string | null {
  const d = new Date(ms), day = d.getUTCDay(), m = d.getUTCHours() * 60 + d.getUTCMinutes();
  if (day === 0 || day === 6) return "سوينغ: عطلة";
  if (day === 5 && m >= 18 * 60) return "سوينغ: الجمعة بعد 18:00 — ما في صفقات جديدة";
  if (m >= 18 * 60 + 30) return "سوينغ: قبل الرول أوفر بـ 90 دقيقة";
  return null;
}

/** Per-symbol stop limits (NASDAQ uses its own points; gold keeps the SWING defaults). */
export type SwingLimits = { minSl: number; maxSl: number; slPad: number; halfAbove: number };
const GOLD_LIM: SwingLimits = { minSl: SWING.minSl, maxSl: SWING.maxSl, slPad: SWING.slPad, halfAbove: SWING.halfAbove };

export function swingSignal(m15: Bar[], h1: Bar[], price: number, lim: SwingLimits = GOLD_LIM): SwingSignal {
  const t = h1TrendInfo(h1);
  if (!t) return { side: null, reason: "سوينغ: لا ترند واضح على الساعة" };
  const n = m15.length - 1;
  if (n < 30) return { side: null, reason: "سوينغ: بيانات غير كافية" };
  const c = m15.map((k) => k.close);
  const e21 = ema(c, 21)[n]!, r = rsi(c, 14)[n]!, a = adx(m15, 14).adx[n]!;
  if (![e21, r, a].every(Number.isFinite)) return { side: null, reason: "سوينغ: مؤشرات غير جاهزة" };
  if (a < SWING.minAdx) return { side: null, reason: `سوينغ: زخم ضعيف ADX ${a.toFixed(0)}` };
  const long = t.side === "long", bar = m15[n]!;
  const [lo, hi] = long ? SWING.rsi.long : SWING.rsi.short;
  if (r < lo || r > hi) return { side: null, reason: `سوينغ: RSI ${r.toFixed(0)} خارج ${lo}–${hi}` };
  const withDir = long ? bar.close > bar.open : bar.close < bar.open;
  // Path 1: bar touched EMA21 and closed back on the trend side with a trend-colored candle.
  const pb = withDir && (long ? bar.low <= e21 && bar.close > e21 : bar.high >= e21 && bar.close < e21);
  // Path 2: close beyond the prior 10-bar high/low.
  const prior = m15.slice(n - SWING.look, n);
  const bos = long ? bar.close > Math.max(...prior.map((k) => k.high)) : bar.close < Math.min(...prior.map((k) => k.low));
  const path = pb ? "PB" : bos ? "BOS" : null;
  if (!path) return { side: null, reason: "سوينغ: بانتظار ارتداد EMA21 أو كسر 10 شموع" };
  const w = m15.slice(n - SWING.slBars + 1, n + 1);
  const ext = long ? Math.min(...w.map((k) => k.low)) : Math.max(...w.map((k) => k.high));
  const raw = Math.abs(price - ext) + lim.slPad;
  if (raw > lim.maxSl) return { side: null, reason: `سوينغ: الستوب ${raw.toFixed(2)} أكبر من ${lim.maxSl} — تخطي` };
  const slDist = +Math.max(lim.minSl, raw).toFixed(2);
  const tpDist = +(slDist * SWING.rr).toFixed(2);
  return {
    side: t.side, slDist, half: slDist > lim.halfAbove, fresh: false, path,
    stop: long ? price - slDist : price + slDist,
    target: long ? price + tpDist : price - tpDist,
    reason: `سعر الساعة ${long ? "فوق" : "تحت"} EMA50 + ${path === "PB" ? "ارتداد EMA21" : "كسر 10 شموع"} | RSI ${r.toFixed(0)} ADX ${a.toFixed(0)} | ستوب ${slDist} هدف ${tpDist}`,
  };
}

/** Fallback only when the entry comment is unknown: swing stops sit ≥ posMinSl points away. */
export function isSwingPos(p: { price_open: number; sl: number }, entrySlDist?: number): boolean {
  const d = entrySlDist ?? (p.sl > 0 ? Math.abs(p.price_open - p.sl) : 0);
  return d >= SWING.posMinSl;
}

export type SwingDecision = { action: "hold" | "BREAKEVEN" | "CLOSE_PARTIAL" | "CLOSE"; reason: string; lot?: number; sl?: number };

/**
 * Swing runner (user spec): at +5.5 pts bank half and lock the rest at entry ±0.5 (next tick);
 * from 1.8×SL trail behind the last 3 closed 15m bars, or exit on a 15m close beyond EMA21.
 */
export function swingManage(
  p: { type: "BUY" | "SELL"; price_open: number; sl: number; volume?: number },
  price: number, partialDone = false, entrySl?: number, m15: Bar[] = [], opt: { firstPts: number; beLock: number } = { firstPts: SWING.firstPts, beLock: SWING.beLock },
): SwingDecision {
  const long = p.type === "BUY", o = p.price_open;
  const move = long ? price - o : o - price;
  const R = entrySl && entrySl > 0 ? entrySl : p.sl > 0 ? Math.abs(o - p.sl) : SWING.minSl;
  const first = opt.firstPts, vol = p.volume ?? 0.01;
  if (!partialDone && vol >= 0.02 && move >= first) {
    return { action: "CLOSE_PARTIAL", reason: "swing_first_tp", lot: Math.max(0.01, Math.floor((vol / 2) * 100 + 1e-6) / 100) };
  }
  const lock = +(long ? o + opt.beLock : o - opt.beLock).toFixed(2);
  const locked = p.sl > 0 && (long ? p.sl >= lock - 1e-6 : p.sl <= lock + 1e-6);
  if (!locked && (partialDone || move >= first)) return { action: "BREAKEVEN", reason: "swing_secure", sl: lock };
  if (locked && move >= SWING.trailRr * R && m15.length > 25) {
    const n = m15.length - 1, e21 = ema(m15.map((k) => k.close), 21)[n]!, last = m15[n]!;
    if (long ? last.close < e21 : last.close > e21) return { action: "CLOSE", reason: "swing_ema21_exit" };
    const w = m15.slice(n - SWING.trailBars + 1, n + 1);
    const trail = +(long ? Math.min(...w.map((k) => k.low)) : Math.max(...w.map((k) => k.high))).toFixed(2);
    const better = long ? trail > p.sl + 0.05 && trail < price : trail < p.sl - 0.05 && trail > price;
    if (better) return { action: "BREAKEVEN", reason: "swing_trail", sl: trail };
  }
  return { action: "hold", reason: "swing_ride" };
}
