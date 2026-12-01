// Market regime classifier (pure, broker candles only). Shadow phase: it labels the day and
// reports what it WOULD block; runners never use it to place, block or size orders yet.
import { atrSeries, type Bar, type Side } from "./htf";
import { hourlyBias } from "./entry-policy";

export type RegimeKind = "trend" | "breakout" | "range" | "reversal" | "unclear";
export type Regime = { kind: RegimeKind; side: Side | null; why: string };

const DAY = 86400;

/** D1 bars built from closed H4 bars by UTC day (the EA sends no D1 frame). */
export function dailyFromH4(h4: Bar[]): Bar[] {
  const out: Bar[] = [];
  for (const b of h4) {
    const t = Math.floor(b.time / DAY) * DAY;
    const last = out.at(-1);
    if (last && last.time === t) {
      last.high = Math.max(last.high, b.high);
      last.low = Math.min(last.low, b.low);
      last.close = b.close;
    } else out.push({ time: t, open: b.open, high: b.high, low: b.low, close: b.close });
  }
  return out;
}

export function ema(values: number[], n: number): number[] {
  const k = 2 / (n + 1);
  const out: number[] = [];
  values.forEach((v, i) => out.push(i ? v * k + out[i - 1]! * (1 - k) : v));
  return out;
}

function trendOf(bars: Bar[], n: number, slopeBars: number): Side | null {
  if (bars.length < n + slopeBars) return null;
  const e = ema(bars.map((b) => b.close), n);
  const atr = atrSeries(bars).at(-1) ?? 0;
  const now = e.at(-1)!, before = e.at(-1 - slopeBars)!, px = bars.at(-1)!.close;
  const slope = now - before;
  if (!(atr > 0) || Math.abs(slope) < 0.3 * atr) return null;
  if (slope > 0 && px > now) return "long";
  if (slope < 0 && px < now) return "short";
  return null;
}

const ar = (s: Side) => (s === "long" ? "صاعد" : "هابط");

/** h4/h1 are CLOSED bars. Order: reversal of a daily trend > trend > breakout > range > unclear. */
export function classifyRegime(h4: Bar[], h1: Bar[]): Regime {
  const d1 = dailyFromH4(h4);
  const daily = trendOf(d1, 10, 3);
  const four = trendOf(h4, 20, 6);
  const bias = hourlyBias(h1)?.side ?? null;
  const last = h1.at(-1);
  if (!last || d1.length < 3) return { kind: "unclear", side: null, why: "شموع غير كافية" };

  if (daily && four === daily) {
    if (bias && bias !== daily)
      return { kind: "reversal", side: bias, why: `اليومي و4H ${ar(daily)} لكن 1H كسر عكسياً — انعكاس محتمل` };
    return { kind: "trend", side: daily, why: `ترند ${ar(daily)} قوي: اليومي و4H متفقين` };
  }

  const prevDay = d1.at(-2)!;
  const dayStart = Math.floor(last.time / DAY) * DAY;
  const asia = h1.filter((b) => b.time >= dayStart && b.time < dayStart + 7 * 3600 && b.time < last.time);
  const range = last.high - last.low;
  const firm = range > 0 && Math.abs(last.close - last.open) / range >= 0.6;
  const levels = [
    { hi: prevDay.high, lo: prevDay.low, name: "اليوم السابق" },
    ...(asia.length >= 3
      ? [{ hi: Math.max(...asia.map((b) => b.high)), lo: Math.min(...asia.map((b) => b.low)), name: "آسيا" }]
      : []),
  ];
  if (firm)
    for (const l of levels) {
      if (last.close > l.hi && last.open <= l.hi)
        return { kind: "breakout", side: "long", why: `انفجار صاعد: إغلاق 1H فوق قمة ${l.name}` };
      if (last.close < l.lo && last.open >= l.lo)
        return { kind: "breakout", side: "short", why: `انفجار هابط: إغلاق 1H تحت قاع ${l.name}` };
    }

  // Intraday thrust: today's move from the open is large versus daily ATR and price holds near the extreme.
  const today = d1.at(-1)!, dAtr = atrSeries(d1).at(-1) ?? 0, span = today.high - today.low;
  const move = today.close - today.open;
  if (dAtr > 0 && span > 0 && Math.abs(move) >= 0.4 * dAtr) {
    const pos = (today.close - today.low) / span;
    if (move > 0 && pos >= 0.7)
      return { kind: "breakout", side: "long", why: "اندفاع يومي صاعد قوي والسعر قرب قمة اليوم" };
    if (move < 0 && pos <= 0.3)
      return { kind: "breakout", side: "short", why: "اندفاع يومي هابط قوي والسعر قرب قاع اليوم" };
  }

  if (!daily && !four) return { kind: "range", side: null, why: "لا اتجاه يومي ولا 4H" };
  return { kind: "unclear", side: daily ?? four, why: "إشارات متضاربة بين اليومي و4H" };
}

export const REGIME_AR: Record<RegimeKind, string> = {
  trend: "ترند قوي", breakout: "انفجار", range: "نطاق عرضي", reversal: "انعكاس محتمل", unclear: "غير واضح",
};

/** What the scenario map WOULD do with an entry (shadow only). null = allowed. */
export function regimeVerdict(r: Regime, side: Side): string | null {
  if ((r.kind === "trend" || r.kind === "breakout") && r.side && r.side !== side)
    return `${REGIME_AR[r.kind]} ${ar(r.side)} — كان رح ينمنع الدخول العكسي`;
  if (r.kind === "unclear") return "غير واضح — كان رح يخفف الحجم أو ينتظر";
  return null;
}

export function regimeLine(r: Regime): string {
  return `🧭 ${REGIME_AR[r.kind]}${r.side ? ` ${ar(r.side)}` : ""}: ${r.why}`;
}
