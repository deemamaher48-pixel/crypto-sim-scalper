// Closed-candle direction checks and cross-strategy exposure coordination. No sizing or stop ownership.
import { swingPts, swings, type Bar, type Side } from "./htf";
import { symbolOf } from "@/lib/symbol-config";

/** A recent hourly close outside the preceding three-bar range overrides lagging fractals.
 * Persist the latest break for three closed hours; otherwise use confirmed HH/HL or LH/LL. */
export function hourlyBias(h1: Bar[]): { side: Side; closeAt: number } | null {
  for (let i = h1.length - 1; i >= Math.max(3, h1.length - 3); i--) {
    const k = h1[i];
    if (!k) continue;
    const prior = h1.slice(i - 3, i);
    if (k.close > Math.max(...prior.map((b) => b.high)))
      return { side: "long", closeAt: k.time + 3600 };
    if (k.close < Math.min(...prior.map((b) => b.low)))
      return { side: "short", closeAt: k.time + 3600 };
  }
  const { hi, lo } = swings(h1.slice(-60));
  const a = hi.at(-2), b = hi.at(-1), c = lo.at(-2), d = lo.at(-1);
  if (a == null || b == null || c == null || d == null) return null;
  const side = b > a && d > c ? "long" : b < a && d < c ? "short" : null;
  const points = swingPts(h1.slice(-60));
  // Evidence becomes known two bars AFTER the newest fractal, not at every subsequent H1 close.
  const newest = Math.max(points.hi.at(-1)?.i ?? 0, points.lo.at(-1)?.i ?? 0);
  const evidence = h1.slice(-60)[newest + 2];
  return side && evidence ? { side, closeAt: evidence.time + 3600 } : null;
}

/** Counter-hourly entries require a NEW closed M15 crossing of a confirmed opposite swing,
 * after the hourly evidence. A wick or a previously broken level is not an MSS. */
export function hourlyEntryBlock(h1: Bar[], m15: Bar[], side: Side): string | null {
  const bias = hourlyBias(h1);
  if (!bias || bias.side === side) return null;
  const d = side === "long" ? 1 : -1;
  for (let i = m15.length - 1; i >= 3; i--) {
    const k = m15[i], prev = m15[i - 1];
    if (!k || !prev || k.time < bias.closeAt) continue;
    const sp = swingPts(m15.slice(Math.max(0, i - 40), i));
    const ref = (side === "long" ? sp.hi : sp.lo).at(-1);
    if (ref && (k.close - ref.p) * d > 0 && (prev.close - ref.p) * d <= 0 &&
        (k.close - k.open) * d > 0 &&
        m15.slice(i + 1).every((b) => (b.close - ref.p) * d > 0)) return null;
  }
  return `اتجاه 1H ${bias.side === "long" ? "صاعد" : "هابط"} — انتظار MSS مغلق على 15د قبل الدخول العكسي`;
}

export type CoordinatedPosition = {
  symbol: string; side: Side; entry: number; sl: number; strategy?: string;
};

/** Secured means the BROKER stop is at entry or better, not merely a queued BE request. */
export function unprotectedSameSide(positions: CoordinatedPosition[], symbol: string, side: Side): boolean {
  const d = side === "long" ? 1 : -1;
  return positions.some((p) => symbolOf(p.symbol) === symbolOf(symbol) && p.side === side &&
    (!(p.entry > 0) || !(p.sl > 0) || (p.sl - p.entry) * d < 0));
}
/** Only scalp/momentum yield to an opposite swing until its actual broker stop is secured. */
export function unprotectedOppositeSwing(positions: CoordinatedPosition[], symbol: string, side: Side): boolean {
  return positions.some((p) => p.strategy === "swing" && symbolOf(p.symbol) === symbolOf(symbol) &&
    p.side !== side && (!(p.entry > 0) || !(p.sl > 0) || (p.sl - p.entry) * (p.side === "long" ? 1 : -1) < 0));
}
/** Smart entry guards (owner): reject suicidal stops, buying a climax top / selling a
 * capitulation low, and re-riding a wave that just paid its target without a real pullback. */
export const SMART = {
  maxStop: { XAUUSD: 15 } as Record<string, number>,
  extAtr: 2.5, // price farther than this × ATR from EMA20 = overextended
  pullbackAtr: 1, // after a win, need a ≥1 ATR pullback before same-side re-entry
  cooldownSec: 6 * 3600,
};

export function stopCapBlock(symbol: string, slPts: number): string | null {
  const cap = SMART.maxStop[symbolOf(symbol) ?? ""];
  return cap != null && slPts > cap ? `ستوب ${slPts.toFixed(2)} أكبر من السقف ${cap} — مخاطرة غير مقبولة` : null;
}

function atrOf(bars: Bar[], n = 14): number {
  const tr = bars.slice(-n - 1).map((b, i, a) => i === 0 ? b.high - b.low
    : Math.max(b.high - b.low, Math.abs(b.high - a[i - 1]!.close), Math.abs(b.low - a[i - 1]!.close))).slice(1);
  return tr.length ? tr.reduce((s, x) => s + x, 0) / tr.length : 0;
}

export function overextendedBlock(bars: Bar[], side: Side): string | null {
  if (bars.length < 25) return null;
  const k = 2 / 21;
  let ema = bars[0]!.close;
  for (const b of bars) ema = b.close * k + ema * (1 - k);
  const atr = atrOf(bars), last = bars.at(-1)!.close, d = side === "long" ? 1 : -1;
  if (!(atr > 0)) return null;
  const dist = ((last - ema) * d) / atr;
  return dist > SMART.extAtr ? `السعر ممتد ${dist.toFixed(1)}× ATR عن EMA20 — انتظار تصحيح/إعادة اختبار` : null;
}

export function postTargetBlock(bars: Bar[], side: Side, winCloseSec: number | null, nowSec: number): string | null {
  if (winCloseSec == null || nowSec - winCloseSec > SMART.cooldownSec) return null;
  const since = bars.filter((b) => b.time >= winCloseSec);
  const atr = atrOf(bars);
  let ext = side === "long" ? -Infinity : Infinity;
  for (const b of since) {
    // Measure against the extreme of EARLIER bars: one bar's own wick is not a pullback.
    const pulled = side === "long" ? ext - b.low : b.high - ext;
    if (atr > 0 && Number.isFinite(pulled) && pulled >= SMART.pullbackAtr * atr) return null;
    ext = side === "long" ? Math.max(ext, b.high) : Math.min(ext, b.low);
  }
  return "الموجة حققت هدفها — انتظار تصحيح حقيقي قبل دخول جديد بنفس الاتجاه";
}
