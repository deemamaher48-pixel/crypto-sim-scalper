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
  symbol: string; side: Side; entry: number; sl: number;
};

/** Secured means the BROKER stop is at entry or better, not merely a queued BE request. */
export function unprotectedSameSide(positions: CoordinatedPosition[], symbol: string, side: Side): boolean {
  const d = side === "long" ? 1 : -1;
  return positions.some((p) => symbolOf(p.symbol) === symbolOf(symbol) && p.side === side &&
    (!(p.entry > 0) || !(p.sl > 0) || (p.sl - p.entry) * d < 0));
}