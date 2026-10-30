// Session-aware gold engine (X-DIAB): UTC sessions, daily pivot compass, Asia range, and a flexible TURBO signal.
// Pure functions only — the server feeds Twelve Data bars; broker fill re-anchors SL/TP.
import { adx, atr, ema, rsi, type Side } from "@/lib/trading";
import type { Bar } from "@/lib/smart-scalp";

export type Session = "ASIA" | "LONDON_OPEN" | "LONDON_MID" | "NY_OVERLAP" | "NY_LATE" | "ROLLOVER";
export type TimedBar = Bar & { time: number };
export type Pivot = { P: number; R1: number; S1: number; R2: number; S2: number };

// TURBO 1M rules (user spec): EMA8 + EMA21/55 trend (gap ≥ 0.35), RSI9, ADX10 ≥ 22 rising, ATR10 between 0.8 and 4.5,
// SL behind the 5-bar extreme + 0.40, clamped to ≥ 2.2; 4.0–5.5 enters at half lot, above 5.5 skipped.
export const TURBO = { fast: 8, mid: 21, slow: 55, minGap: 0.35, rsiP: 9, buyRsi: [45, 62], sellRsi: [38, 55], flipBuyMax: 68, flipSellMin: 32, adxP: 10, minAdx: 22, atrP: 10, minAtr: 0.8, maxAtr: 4.5, body: 0.55, wick: 0.25, wickMinRange: 0.35, waveBars: 15, waveRange: 5.0, waveEdge: 0.2, slBars: 5, slPad: 0.4, slMin: 2.2, slMax: 4.0, slHard: 5.5, strongAdx: 28, momAdx: 30, momBuyRsiMax: 80, momSellRsiMin: 20, wideSlCap: 4.5, hvAtr: 1.8, hvPadAtr: 0.8, hvSlMin: 4.2, hvSlMax: 7.0 } as const;

/** High-volatility (wick-proof) mode: 1m ATR10 ≥ hvAtr — 3.5–5 pt wicks would hit a normal stop. */
export function isTurboHighVol(bars: Bar[]): boolean {
  if (bars.length <= TURBO.atrP) return false;
  const a = atr(bars, TURBO.atrP).at(-1)!;
  return Number.isFinite(a) && a >= TURBO.hvAtr;
}

/** Stop distance behind the last 5 closed bars' extreme + pad; null when it would exceed TURBO.slHard. */
export function turboSlRaw(bars: Bar[], side: Side, entry: number): number | null {
  const w = bars.slice(-TURBO.slBars);
  if (!w.length) return null;
  return side === "long" ? entry - Math.min(...w.map((k) => k.low)) + TURBO.slPad : Math.max(...w.map((k) => k.high)) - entry + TURBO.slPad;
}

/** Momentum override (user rule): a 5-bar stop wider than slHard does not skip the trade — the stop goes behind
 *  the previous bar [1] only, capped at wideSlCap (entry then runs at 0.01, see turboSlWide).
 *  High-vol mode: pad 0.8×ATR10 behind the 5-bar extreme, clamped 4.2–7.0 (lot 0.01 via lotForSl). */
export function turboSl(bars: Bar[], side: Side, entry: number): number | null {
  if (isTurboHighVol(bars)) {
    const w = bars.slice(-TURBO.slBars), pad = TURBO.hvPadAtr * atr(bars, TURBO.atrP).at(-1)!;
    const ext = side === "long" ? entry - Math.min(...w.map((k) => k.low)) : Math.max(...w.map((k) => k.high)) - entry;
    return +Math.min(TURBO.hvSlMax, Math.max(TURBO.hvSlMin, ext + pad)).toFixed(2);
  }
  const raw = turboSlRaw(bars, side, entry);
  if (raw == null) return null;
  if (raw > TURBO.slHard) {
    const p = bars.at(-2) ?? bars.at(-1)!;
    const alt = side === "long" ? entry - p.low + TURBO.slPad : p.high - entry + TURBO.slPad;
    return +Math.min(TURBO.wideSlCap, Math.max(TURBO.slMin, alt)).toFixed(2);
  }
  return +Math.max(TURBO.slMin, raw).toFixed(2);
}

/** True when the stop came from the wide-stop fallback or high-vol mode → lot 0.01. */
export function turboSlWide(bars: Bar[], side: Side, entry: number): boolean {
  return isTurboHighVol(bars) || (turboSlRaw(bars, side, entry) ?? 0) > TURBO.slHard;
}

/** Momentum mode: 1m ADX10 ≥ momAdx (violent move / crash). */
export function momentumMode(adxNow: number): boolean {
  return Number.isFinite(adxNow) && adxNow >= TURBO.momAdx;
}

/** Dynamic lot scaling: stop above 4.0 enters at 0.01 to keep dollar risk. */
export function lotForSl(base: number, slPts: number): number {
  return slPts > TURBO.slMax ? 0.01 : base;
}

/** Rejection wick: BUY upper wick / SELL lower wick must stay ≤ 25% of the bar (bars < 0.35 pts pass). */
export function wickRejected(c: Bar, side: Side): boolean {
  const size = c.high - c.low;
  if (size < TURBO.wickMinRange) return false;
  const w = side === "long" ? c.high - Math.max(c.open, c.close) : Math.min(c.open, c.close) - c.low;
  return w / size > TURBO.wick;
}

/** Wave exhaustion: 15-bar range > 5 pts and price in the top (BUY) / bottom (SELL) 20% of it. */
export function waveExhausted(bars: Bar[], side: Side, price: number): boolean {
  const w = bars.slice(-TURBO.waveBars);
  if (w.length < TURBO.waveBars) return false;
  const hi = Math.max(...w.map((k) => k.high)), lo = Math.min(...w.map((k) => k.low)), rg = hi - lo;
  if (rg <= TURBO.waveRange) return false;
  return side === "long" ? price >= hi - TURBO.waveEdge * rg : price <= lo + TURBO.waveEdge * rg;
}

export const ENGINE = { chaseAtr: 2.8, pullAtr: 0.35, minAdx: 15, minBody: 0.5, slMin: 1.2, slMax: 3.0, slPad: 0.3, tpAsia: 1.2, tpMain: 1.8, beNy: 2.5, beMain: 2.5, asiaBoxAtr: 2, asiaEdge: 0.2 } as const;

export function sessionAt(ms: number): Session {
  const h = new Date(ms).getUTCHours();
  if (h < 7) return "ASIA";
  if (h < 10) return "LONDON_OPEN";
  if (h < 13) return "LONDON_MID";
  if (h < 16) return "NY_OVERLAP";
  if (h < 20) return "NY_LATE";
  // Friday exception (user choice): stay active until 20:45 UTC, right before the weekly close.
  const d = new Date(ms);
  if (d.getUTCDay() === 5 && h === 20 && d.getUTCMinutes() < 45) return "NY_LATE";
  return "ROLLOVER";
}

export const SESSION_AR: Record<Session, string> = {
  ASIA: "آسيا", LONDON_OPEN: "افتتاح لندن", LONDON_MID: "لندن", NY_OVERLAP: "تداخل نيويورك", NY_LATE: "نيويورك المتأخرة", ROLLOVER: "قبل الإغلاق",
};

/** Classic daily pivot from the previous UTC day, built from hourly bars (time in ms). */
export function dailyPivot(h1: TimedBar[], nowMs: number): Pivot | null {
  const today = new Date(nowMs); today.setUTCHours(0, 0, 0, 0);
  const start = today.getTime() - 86_400_000, end = today.getTime();
  let prev = h1.filter((k) => k.time >= start && k.time < end);
  // Weekend/holiday: fall back to the last full day that has bars.
  if (prev.length < 6) {
    const before = h1.filter((k) => k.time < end);
    if (!before.length) return null;
    const d = new Date(before[before.length - 1]!.time); d.setUTCHours(0, 0, 0, 0);
    prev = before.filter((k) => k.time >= d.getTime());
    if (prev.length < 6) return null;
  }
  const h = Math.max(...prev.map((k) => k.high)), l = Math.min(...prev.map((k) => k.low)), c = prev[prev.length - 1]!.close;
  const P = (h + l + c) / 3;
  return { P, R1: 2 * P - l, S1: 2 * P - h, R2: P + (h - l), S2: P - (h - l) };
}

/** Today's Asia range (00:00–07:00 UTC) from 15m bars; needs ≥4 bars. */
export function asianRange(m15: TimedBar[], nowMs: number): { high: number; low: number } | null {
  const d = new Date(nowMs); d.setUTCHours(0, 0, 0, 0);
  const s = m15.filter((k) => k.time >= d.getTime() && k.time < d.getTime() + 7 * 3_600_000);
  if (s.length < 4) return null;
  return { high: Math.max(...s.map((k) => k.high)), low: Math.min(...s.map((k) => k.low)) };
}

/** Pivot bias from the last closed 5m bar: above P = long only, below = short only. */
export function pivotBias(m5Close: number, p: Pivot): Side {
  return m5Close > p.P ? "long" : "short";
}

export type EngineSignal = { side: Side; score: 1 | 2 | 3; slPts: number; tpPts: number; tag: string; reason: string } | { side: null; reason: string };

/**
 * Flexible TURBO: three paths so the bot does not freeze.
 * ASIA: pivot + EMA pullback (no ADX). LONDON_OPEN: Asia range breakout (score 3). Others: trend pullback or micro-breakout with ADX ≥ 18.
 */
export function engineTurbo(c1: Bar[], session: Session, bias: Side, asia: { high: number; low: number } | null, swingDir: Side | null = null): EngineSignal {
  if (session === "ROLLOVER") return { side: null, reason: "قبل الإغلاق — لا صفقات جديدة" };
  const n = c1.length - 1;
  if (n < 55) return { side: null, reason: "بيانات غير كافية" };
  if (swingDir && swingDir !== bias) return { side: null, reason: "البيفوت عكس صفقة السوينغ" };
  const cl = c1.map((k) => k.close);
  const c = c1[n]!, a = atr(c1, TURBO.atrP)[n]!, r = rsi(cl, TURBO.rsiP)[n]!, ax = adx(c1, TURBO.adxP).adx;
  const x = ax[n]!, xPrev = ax[n - 1]!;
  const e8 = ema(cl, TURBO.fast)[n]!, e21 = ema(cl, TURBO.mid)[n]!, e55 = ema(cl, TURBO.slow)[n]!;
  if (![a, r, e8, e21, e55].every(Number.isFinite) || a <= 0) return { side: null, reason: "مؤشرات غير جاهزة" };
  if (a < TURBO.minAtr) return { side: null, reason: `ATR ${a.toFixed(2)} — سوق ميت` };
  if (a > TURBO.maxAtr) return { side: null, reason: `ATR ${a.toFixed(2)} — تذبذب جنوني` };
  const size = c.high - c.low;
  const bull = size > 0 && c.close > c.open && c.close - c.open >= size * TURBO.body;
  const bear = size > 0 && c.close < c.open && c.open - c.close >= size * TURBO.body;
  const trend = Math.abs(e21 - e55) >= TURBO.minGap;
  const up = trend && e21 > e55, down = trend && e21 < e55;
  // Wave exhaustion: near the top/bottom of a big 15-bar wave, only an EMA21 touch counts (not EMA8).
  // Momentum mode (ADX ≥ 30): exhaustion filter off, EMA8 touches always count, RSI widened to 20/80.
  const mom = momentumMode(x);
  const exB = !mom && waveExhausted(c1, "long", c.close), exS = !mom && waveExhausted(c1, "short", c.close);
  const touchBuy = (!exB && c.low <= e8) || c.low <= e21, touchSell = (!exS && c.high >= e8) || c.high >= e21;
  const rsiBuy = r >= TURBO.buyRsi[0] && r <= (mom ? TURBO.momBuyRsiMax : TURBO.buyRsi[1]), rsiSell = r >= (mom ? TURBO.momSellRsiMin : TURBO.sellRsi[0]) && r <= TURBO.sellRsi[1];
  const pick = (side: Side, score: 1 | 2 | 3, tag: string, why: string): EngineSignal => {
    if (wickRejected(c, side)) return { side: null, reason: side === "long" ? "ذيل علوي طويل — رفض بيعي، ما منشتري" : "ذيل سفلي طويل — رفض شرائي، ما منبيع" };
    const slPts = turboSl(c1, side, c.close);
    if (slPts == null) return { side: null, reason: `الستوب أبعد من ${TURBO.slHard} نقاط — تخطي` };
    const tpPts = +(slPts * 3.5).toFixed(2);
    return { side, score, slPts, tpPts, tag, reason: `${why} | ${SESSION_AR[session]} | RSI ${r.toFixed(0)} ADX ${x.toFixed(0)}${mom ? " | 🚀 وضع الانفجار" : ""}${slPts > TURBO.slMax || turboSlWide(c1, side, c.close) ? " | ستوب كبير → لوت 0.01" : ""}` };
  };
  // User rule: momentum (ADX ≥ min and rising) and EMA21/55 gap gate every session, Asia included.
  // ADX ≥ 22 and rising, or already strong (≥ 28) even if it dipped slightly.
  if (!((x >= TURBO.minAdx && x > xPrev) || x >= TURBO.strongAdx)) return { side: null, reason: `ADX ${Number.isFinite(x) ? x.toFixed(0) : "-"} — لازم ≥${TURBO.minAdx} وصاعد أو ≥${TURBO.strongAdx}` };
  if (!trend) return { side: null, reason: `EMA21/55 متلاصقين (<${TURBO.minGap}) — سوق عرضي` };
  if (session === "ASIA") {
    // Asia: only a real EMA21 pullback counts (EMA8 touches are noise in the quiet session).
    if (bias === "long" && up && c.low <= e21 && c.close > e21 && bull && rsiBuy) return pick("long", 1, "TA", "ارتداد EMA21 مع الترند المؤكد بالزخم");
    if (bias === "short" && down && c.high >= e21 && c.close < e21 && bear && rsiSell) return pick("short", 1, "TA", "ارتداد EMA21 مع الترند المؤكد بالزخم");
    return { side: null, reason: `آسيا: ننتظر ارتداد EMA21 مع زخم` };
  }
  if (session === "LONDON_OPEN" && asia) {
    if (bias === "long" && up && c.close > asia.high && bull && rsiBuy) return pick("long", 3, "TL", "كسر قمة آسيا");
    if (bias === "short" && down && c.close < asia.low && bear && rsiSell) return pick("short", 3, "TL", "كسر قاع آسيا");
  }
  const strong = x > 25 && (session === "NY_OVERLAP" || session === "LONDON_OPEN") ? 3 : 2;
  if (bias === "long" && up && touchBuy && c.close > e21 && bull && rsiBuy) return pick("long", strong, "TT", "لمس EMA8/21 مع الترند");
  if (bias === "short" && down && touchSell && c.close < e21 && bear && rsiSell) return pick("short", strong, "TT", "لمس EMA8/21 مع الترند");
  if (bias === "long" ? !up : !down) return { side: null, reason: `الترند الدقيقة عكس ${bias === "long" ? "الشراء" : "البيع"}` };
  return { side: null, reason: "ننتظر لمس EMA8/21 بشمعة جسمها ≥55%" };
}

/** Lot by score: 1→0.01, 2→0.02, 3→0.03; base lot only while another position is unsecured. */
export function scoreLot(base: number, score: number, otherUnsecured: boolean): number {
  if (otherUnsecured) return base;
  const lot = score >= 3 ? 0.03 : score === 2 ? 0.02 : 0.01;
  return Math.max(base, lot);
}

/** Turbo break-even trigger in points: faster in the NY overlap. */
export function beTrigger(session: Session): number {
  return session === "NY_OVERLAP" ? ENGINE.beNy : ENGINE.beMain;
}
