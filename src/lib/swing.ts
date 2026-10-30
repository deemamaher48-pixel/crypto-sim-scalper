// SWING_15M (user spec v2): 1H trend (EMA50/200 or fresh turn, EMA21/50 gap > 1.2) + one of two 15m paths:
// Pullback to EMA21 with a firm confirmation candle, or a 12-bar break of structure without chasing.
import { adx, atr, ema, rsi, type Side } from "@/lib/trading";
import type { Bar } from "@/lib/smart-scalp";

export const SWING = {
  h1Gap: 1.2, minAdx: 20, look: 12, pullAtr: 0.35, body: 0.5, wick: 0.3, bosChaseAtr: 1.8,
  pullRsi: { long: [48, 66], short: [34, 52] }, bosRsi: { long: [48, 72], short: [28, 52] },
  momAdx: 25, momRsi: { long: [48, 78], short: [22, 52] }, wideAtr: 1.8, wideCap: 10, slBars: 6, slPadAtr: 0.3, minSl: 5.5, maxSl: 8.5, hardSl: 11, rr: 2.5, minTp: 12, maxTp: 28,
  pivotRoom: 6, firstPts: 6.5, beLock: 0.5, trailRr: 1.8, trailBars: 3, posMinSl: 5.5,
  tsuAdx: 36, tsuAtr: 7.0, tsuGap: 8.0, tsuBody: 0.65, tsuWick: 0.2, tsuRsi: { long: [48, 92], short: [8, 52] }, tsuSlBars: 2, tsuMaxSl: 14,
} as const;

/** Tsunami / crash mode on 15m: ADX14 ≥ 36 and (ATR14 ≥ 7 or |EMA9−EMA21| > 8). */
export function isSwingTsunami(m15: Bar[]): boolean {
  const n = m15.length - 1;
  if (n < 30) return false;
  const c = m15.map((k) => k.close);
  const a = adx(m15, 14).adx[n]!, at = atr(m15, 14)[n]!, gap = Math.abs(ema(c, 9)[n]! - ema(c, 21)[n]!);
  return Number.isFinite(a) && a >= SWING.tsuAdx && (at >= SWING.tsuAtr || gap > SWING.tsuGap);
}

export type SwingSignal =
  | { side: Side; stop: number; target: number; slDist: number; half: boolean; fresh: boolean; path: "PB" | "BOS"; reason: string }
  | { side: null; reason: string };

/** 1H trend: mature (EMA50/200 aligned) or fresh turn; `fresh` tells the pivot gate which case fired. */
export function h1TrendInfo(h1: Bar[]): { side: Side; fresh: boolean; gap: number } | null {
  const c = h1.map((k) => k.close), n = c.length - 1;
  if (n < 60) return null;
  const e21s = ema(c, 21), e21 = e21s[n]!, e50 = ema(c, 50)[n]!, px = c[n]!;
  const e200 = n >= 200 ? ema(c, 200)[n]! : NaN;
  const gap = Math.abs(e21 - e50);
  if (px > e50 && e50 > e200) return { side: "long", fresh: false, gap };
  if (px < e50 && e50 < e200) return { side: "short", fresh: false, gap };
  if (px > Math.max(e21, e50) && e21 > e21s[n - 3]!) return { side: "long", fresh: true, gap };
  if (px < Math.min(e21, e50) && e21 < e21s[n - 3]!) return { side: "short", fresh: true, gap };
  return null;
}

export function h1Trend(h1: Bar[]): Side | null {
  return h1TrendInfo(h1)?.side ?? null;
}

/** Daily pivot rule: trade with the pivot; against it only on a fresh turn with ≥ pivotRoom points to the pivot. */
export function swingPivotOk(side: Side, bias: Side | null, fresh: boolean, price: number, pivotP: number | null): boolean {
  if (!bias || side === bias) return true;
  return fresh && pivotP != null && Math.abs(price - pivotP) >= SWING.pivotRoom;
}

/** No new swings 90 min before the 20:00 UTC rollover, on Friday after 18:00 UTC, or on the weekend. */
export function swingTimeBlock(ms: number): string | null {
  const d = new Date(ms), day = d.getUTCDay(), m = d.getUTCHours() * 60 + d.getUTCMinutes();
  if (day === 0 || day === 6) return "سوينغ: عطلة";
  if (day === 5 && m >= 18 * 60) return "سوينغ: الجمعة بعد 18:00 — ما في صفقات جديدة";
  if (m >= 18 * 60 + 30) return "سوينغ: قبل الرول أوفر بـ 90 دقيقة";
  return null;
}

export function swingSignal(m15: Bar[], h1: Bar[], price: number): SwingSignal {
  const t = h1TrendInfo(h1);
  if (!t) return { side: null, reason: "سوينغ: لا ترند واضح على الساعة" };
  if (t.gap <= SWING.h1Gap) return { side: null, reason: `سوينغ: متوسطات الساعة لازقة (${t.gap.toFixed(2)})` };
  const n = m15.length - 1;
  if (n < 60) return { side: null, reason: "سوينغ: بيانات غير كافية" };
  const c = m15.map((k) => k.close);
  const e9 = ema(c, 9)[n]!, e21 = ema(c, 21)[n]!, r = rsi(c, 14)[n]!, a = adx(m15, 14).adx[n]!, at = atr(m15, 14)[n]!;
  if (![e21, r, a, at].every(Number.isFinite)) return { side: null, reason: "سوينغ: مؤشرات غير جاهزة" };
  if (a < SWING.minAdx) return { side: null, reason: `سوينغ: زخم ضعيف ADX ${a.toFixed(0)}` };
  const long = t.side === "long", bar = m15[n]!;
  const rng = bar.high - bar.low, body = Math.abs(bar.close - bar.open);
  const withDir = long ? bar.close > bar.open : bar.close < bar.open;
  const oppWick = rng > 0 ? (long ? bar.high - Math.max(bar.open, bar.close) : Math.min(bar.open, bar.close) - bar.low) / rng : 1;
  // Path 1: pullback to EMA21 + firm confirmation candle.
  // Momentum (ADX ≥ 25): an EMA9 touch is enough — in sharp moves price never returns to EMA21.
  const mom = a >= SWING.momAdx, eRef = mom ? e9 : e21;
  const touched = m15.slice(n - 2, n + 1).some((k) => (long ? k.low <= eRef + at * SWING.pullAtr : k.high >= eRef - at * SWING.pullAtr));
  const pb = touched && withDir && rng > 0 && body / rng >= SWING.body && oppWick <= SWING.wick && (long ? bar.close > eRef : bar.close < eRef);
  // Path 2: close beyond the prior 12-bar high/low, not stretched from EMA21.
  const prior = m15.slice(n - SWING.look, n);
  const broke = long ? bar.close > Math.max(...prior.map((k) => k.high)) : bar.close < Math.min(...prior.map((k) => k.low));
  // Tsunami (crash/explosion): EMA21 distance replaced by "near EMA5 or firm body ≥ 65%".
  const tsu = isSwingTsunami(m15);
  const e5 = ema(c, 5)[n]!;
  const tsuOk = tsu && withDir && rng > 0 && (Math.abs(bar.close - e5) <= SWING.pullAtr * at || body / rng >= SWING.tsuBody);
  const bos = broke && (Math.abs(bar.close - e21) <= SWING.bosChaseAtr * at || tsuOk);
  const inRange = (z: { long: readonly number[]; short: readonly number[] }) => { const [lo, hi] = long ? z.long : z.short; return r >= lo! && r <= hi!; };
  // Tsunami RSI 8/92 only when the opposite wick is tiny (bar closed at its extreme, no rejection).
  const tsuRsi = tsu && oppWick <= SWING.tsuWick && inRange(SWING.tsuRsi);
  // RSI widened to 22/78 on BOS or in momentum.
  const path = pb && inRange(mom ? SWING.momRsi : SWING.pullRsi) ? "PB" : bos && (inRange(SWING.momRsi) || tsuRsi) ? "BOS" : null;
  if (!path) return { side: null, reason: pb || bos ? `سوينغ: RSI ${r.toFixed(0)} خارج النطاق` : "سوينغ: بانتظار ارتداد EMA21 أو كسر 12 شمعة" };
  const tsuEntry = path === "BOS" && tsu;
  const w = m15.slice(n - (tsuEntry ? SWING.tsuSlBars : SWING.slBars) + 1, n + 1);
  const ext = long ? Math.min(...w.map((k) => k.low)) : Math.max(...w.map((k) => k.high));
  const raw = Math.abs(price - ext) + SWING.slPadAtr * at;
  // Wide stop (long crash candles): no skip — 1.8 × ATR14 capped at 10, half lot. Tsunami: last 2 bars, ≤ 14, half lot.
  const wide = !tsuEntry && raw > SWING.hardSl;
  const slDist = tsuEntry ? +Math.min(SWING.tsuMaxSl, Math.max(SWING.minSl, raw)).toFixed(2)
    : wide ? +Math.min(SWING.wideCap, Math.max(SWING.minSl, SWING.wideAtr * at)).toFixed(2) : +Math.max(SWING.minSl, raw).toFixed(2);
  const tpDist = +Math.min(SWING.maxTp, Math.max(SWING.minTp, slDist * SWING.rr)).toFixed(2);
  return {
    side: t.side, slDist, half: tsuEntry || wide || slDist > SWING.maxSl, fresh: t.fresh, path,
    stop: long ? price - slDist : price + slDist,
    target: long ? price + tpDist : price - tpDist,
    reason: `ترند الساعة ${long ? "صاعد" : "هابط"}${t.fresh ? " (انعطاف جديد)" : ""} + ${path === "PB" ? (mom ? "🚀 لمس EMA9 بزخم" : "ارتداد EMA21") : tsuEntry ? "🌊 تسونامي كسر مستمر" : "كسر هيكل 12 شمعة"} | RSI ${r.toFixed(0)} ADX ${a.toFixed(0)} | ستوب ${slDist} هدف ${tpDist}`,
  };
}

/** Fallback only when the entry comment is unknown: swing stops sit ≥ posMinSl points away. */
export function isSwingPos(p: { price_open: number; sl: number }, entrySlDist?: number): boolean {
  const d = entrySlDist ?? (p.sl > 0 ? Math.abs(p.price_open - p.sl) : 0);
  return d >= SWING.posMinSl;
}

export type SwingDecision = { action: "hold" | "BREAKEVEN" | "CLOSE_PARTIAL" | "CLOSE"; reason: string; lot?: number; sl?: number };

/**
 * Swing runner (user spec v2): at max(6.5, 1×SL) bank half and lock the rest at entry ±0.5 (next tick);
 * from 1.8×SL trail behind the last 3 closed 15m bars, or exit on a 15m close beyond EMA21.
 */
export function swingManage(
  p: { type: "BUY" | "SELL"; price_open: number; sl: number; volume?: number },
  price: number, partialDone = false, entrySl?: number, m15: Bar[] = [],
): SwingDecision {
  const long = p.type === "BUY", o = p.price_open;
  const move = long ? price - o : o - price;
  const R = entrySl && entrySl > 0 ? entrySl : p.sl > 0 ? Math.abs(o - p.sl) : SWING.minSl;
  const first = Math.max(SWING.firstPts, R), vol = p.volume ?? 0.01;
  if (!partialDone && vol >= 0.02 && move >= first) {
    return { action: "CLOSE_PARTIAL", reason: "swing_first_tp", lot: Math.max(0.01, Math.floor((vol / 2) * 100 + 1e-6) / 100) };
  }
  const lock = +(long ? o + SWING.beLock : o - SWING.beLock).toFixed(2);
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
