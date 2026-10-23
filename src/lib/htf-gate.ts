// Higher-timeframe gate for TURBO: 1H and 4H (built from 1H bars) must not oppose the trade.
import { ema } from "@/lib/trading";

type Bar = { open?: number; high: number; low: number; close: number };

export function toH4(h1: Bar[]): Bar[] {
  const out: Bar[] = [];
  for (let i = h1.length % 4; i + 4 <= h1.length; i += 4) {
    const g = h1.slice(i, i + 4);
    out.push({ high: Math.max(...g.map((k) => k.high)), low: Math.min(...g.map((k) => k.low)), close: g[3]!.close });
  }
  return out;
}

function trend(bars: Bar[], fast: number, slow: number): "long" | "short" | null {
  const n = bars.length - 1;
  if (n < slow) return null;
  const cl = bars.map((k) => k.close);
  const f = ema(cl, fast)[n]!, s = ema(cl, slow)[n]!, c = cl[n]!;
  if (f > s && c > s) return "long";
  if (f < s && c < s) return "short";
  return null;
}

/** Blocks when both 1H and 4H oppose the side, or when 1H opposes and 4H is not supportive. */
export function htfGate(h1: Bar[], side: "long" | "short"): string | null {
  const t1 = trend(h1, 21, 50);
  const t4 = trend(toH4(h1), 9, 21);
  const opp = side === "long" ? "short" : "long";
  if (t1 === opp && t4 !== side) return side === "long" ? "فريم 1س/4س هابط — ممنوع الشراء" : "فريم 1س/4س صاعد — ممنوع البيع";
  if (t4 === opp && t1 !== side) return side === "long" ? "فريم 4س هابط — ممنوع الشراء" : "فريم 4س صاعد — ممنوع البيع";
  return null;
}

/** True when the trade is against the 1H trend (used to shrink lot/stop on allowed counter trades). */
export function isCounterTrend(h1: Bar[], side: "long" | "short"): boolean {
  const t1 = trend(h1, 21, 50);
  return !!t1 && t1 !== side;
}

/** Smart floor/ceiling check on 5m: re-test (double bottom/top holding the prior extreme) or RSI divergence.
 *  Looks at the last 20 bars split into an older and a recent half. */
export function bottomConfirmed(m5: Bar[], rsiArr: number[], side: "long" | "short"): string | null {
  const n = m5.length;
  if (n < 22 || rsiArr.length < n) return null;
  const a = m5.slice(n - 20, n - 8), b = m5.slice(n - 8);
  const ra = rsiArr.slice(n - 20, n - 8), rb = rsiArr.slice(n - 8);
  const last = m5[n - 1]!;
  const avgRange = m5.slice(n - 14).reduce((s, k) => s + (k.high - k.low), 0) / 14;
  if (side === "long") {
    const lowA = Math.min(...a.map((k) => k.low)), lowB = Math.min(...b.map((k) => k.low));
    const iA = a.findIndex((k) => k.low === lowA), iB = b.findIndex((k) => k.low === lowB);
    const turning = last.close > (last.open ?? last.close) && last.close > lowB + avgRange * 0.5;
    if (!turning) return null;
    if (lowB < lowA && rb[iB]! > ra[iA]! + 2) return "دايفرجنس صاعد 5د";
    if (Math.abs(lowB - lowA) <= avgRange * 0.6) return "قاع مزدوج 5د صمد";
  } else {
    const hiA = Math.max(...a.map((k) => k.high)), hiB = Math.max(...b.map((k) => k.high));
    const iA = a.findIndex((k) => k.high === hiA), iB = b.findIndex((k) => k.high === hiB);
    const turning = last.close < (last.open ?? last.close) && last.close < hiB - avgRange * 0.5;
    if (!turning) return null;
    if (hiB > hiA && rb[iB]! < ra[iA]! - 2) return "دايفرجنس هابط 5د";
    if (Math.abs(hiB - hiA) <= avgRange * 0.6) return "قمة مزدوجة 5د صمدت";
  }
  return null;
}

/** Always-on light guard: a turbo trade against the 1H trend needs an extreme 5m RSI (<30 buy / >70 sell),
 *  a firm 5m candle in its own direction, or a confirmed 5m floor/ceiling (re-test or divergence). */
export function counterTrendGuard(h1: Bar[], m5: { open: number; high: number; low: number; close: number }[], side: "long" | "short", m5Rsi: number, firmSide: "long" | "short" | null, rsiArr: number[] = []): string | null {
  const t1 = trend(h1, 21, 50);
  if (!t1 || t1 === side) return null;
  if (side === "long" ? m5Rsi < 30 : m5Rsi > 70) return null;
  if (firmSide === side) return null;
  if (bottomConfirmed(m5, rsiArr, side)) return null;
  return side === "long" ? "ترند الساعة هابط — ما منشتري على ارتداد دقيقة" : "ترند الساعة صاعد — ما منبيع على تصحيح دقيقة";
}
