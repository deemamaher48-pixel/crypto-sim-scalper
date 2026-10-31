// Pure fast-scalp guards (broker 1m bars, time in UTC seconds): session VWAP side, 5-bar micro-structure break,
// one-stop side lock with instant flip, and smart early cut of a trade whose idea clearly broke.
import { atr, ema, rsi } from "@/lib/trading";
import { TURBO, turboSl, turboTp } from "@/lib/session-engine";

export type Bar = { time: number; open: number; high: number; low: number; close: number; volume: number };
export type Side = "long" | "short";
export const SG = { breakN: 5, flipN: 7, flipAtr: 1.1, vwapBuf: 0.4, firmBody: 0.6, cutMinFrac: 0.35, cutMaxFrac: 0.85, flipMinSl: 1.0, flipMaxSl: 2.5, flipRR: 1.6 } as const;

/** Rolling VWAP of the last 45 bars (live wave, not stuck at the morning level). */
export const VWAP_BARS = 45;
export function sessionVwap(bars: Bar[]): number | null {
  const last = bars.at(-1);
  if (!last) return null;
  let pv = 0, v = 0;
  for (const b of bars.slice(-VWAP_BARS)) {
    const w = b.volume > 0 ? b.volume : 1;
    pv += ((b.high + b.low + b.close) / 3) * w; v += w;
  }
  return v > 0 ? pv / v : null;
}

/** Buy only above VWAP, sell only below (user rule). Returns a block reason or null. */
export function vwapBlock(bars: Bar[], side: Side): string | null {
  const vw = sessionVwap(bars), c = bars.at(-1)?.close;
  if (vw == null || c == null) return null;
  if (side === "short" && c >= vw - SG.vwapBuf) return `VWAP: السعر مو تحت ${(vw - SG.vwapBuf).toFixed(2)} — ممنوع بيع`;
  if (side === "long" && c <= vw + SG.vwapBuf) return `VWAP: السعر تحت ${vw.toFixed(2)} — ممنوع شراء (لازم فوق VWAP+0.40)`;
  return null;
}

/** Last closed bar closes beyond the high/low of the previous N bars with a firm body → that side. */
export function microBreak(bars: Bar[], n: number = SG.breakN): Side | null {
  if (bars.length < n + 1) return null;
  const last = bars.at(-1)!, prev = bars.slice(-n - 1, -1);
  const hi = Math.max(...prev.map((b) => b.high)), lo = Math.min(...prev.map((b) => b.low));
  const range = last.high - last.low, body = Math.abs(last.close - last.open);
  if (range <= 0 || body / range < 0.5) return null;
  if (last.close > hi && last.close > last.open) return "long";
  if (last.close < lo && last.close < last.open) return "short";
  return null;
}

/** After a bot stop loss on a side, that side stays locked until (whichever first):
 *  a) a closed 5m bar breaks the loss zone its way (beyond the previous 3 closed 5m bars), or
 *  b) 15 min passed since the loss and price is back on that side of VWAP ± 0.40 (needs m1 + times). */
export const LOCK_TIMEOUT_MIN = 15;
export function sideLocked(last: { side: Side; pnl: number } | undefined, m5: Bar[], side: Side, lossAtMs?: number, nowMs?: number, m1?: Bar[]): boolean {
  if (!last || last.pnl >= 0 || last.side !== side) return false;
  if (lossAtMs != null && nowMs != null && m1?.length && nowMs - lossAtMs >= LOCK_TIMEOUT_MIN * 60_000 && !vwapBlock(m1, side)) return false;
  if (m5.length < 4) return true;
  const bar = m5.at(-1)!, prev = m5.slice(-4, -1);
  return side === "long" ? !(bar.close > Math.max(...prev.map((b) => b.high))) : !(bar.close < Math.min(...prev.map((b) => b.low)));
}

/** Flip entry: close beyond the 7-bar high/low, break bar range > 1.1 × ATR10, agreeing with VWAP, price beyond EMA55, RSI9 45–64 buy / 36–55 sell,
 *  and close no more than 1.0 pt past the broken level (its own anti-chase); stop by TURBO rules. */
export const FLIP_CHASE = 1.0;
export function flipSignal(bars: Bar[]): { side: Side; slPts: number; tpPts: number; reason: string } | null {
  const side = microBreak(bars, SG.flipN);
  if (!side || vwapBlock(bars, side)) return null;
  const last = bars.at(-1)!, a = atr(bars, TURBO.atrP).at(-1) ?? NaN;
  if (!(Number.isFinite(a) && last.high - last.low > SG.flipAtr * a)) return null;
  // Trend lock (user rule): FLIP buy only above EMA55 (and VWAP), sell only below — no counter-trend flips.
  const cl = bars.map((b) => b.close), e55 = ema(cl, TURBO.slow).at(-1)!;
  if (side === "long" ? !(last.close > e55) : !(last.close < e55)) return null;
  const r = rsi(cl, TURBO.rsiP).at(-1) ?? 50;
  if (side === "long" ? r < TURBO.buyRsi[0] || r > TURBO.buyRsi[1] : r < TURBO.sellRsi[0] || r > TURBO.sellRsi[1]) return null;
  const prev = bars.slice(-SG.flipN - 1, -1);
  const level = side === "long" ? Math.max(...prev.map((b) => b.high)) : Math.min(...prev.map((b) => b.low));
  if (Math.abs(last.close - level) > FLIP_CHASE) return null;
  const slPts = turboSl(bars, side, last.close);
  if (slPts == null) return null;
  return { side, slPts, tpPts: turboTp(slPts), reason: side === "long" ? "🔄 كسر قمة 7 شموع فوق VWAP — قلب شراء" : "🔄 كسر قاع 7 شموع تحت VWAP — قلب بيع" };
}

/** Smart early cut: a losing trade whose idea broke (firm opposite bar through EMA9 and the 5-bar extreme,
 *  on the wrong side of VWAP) closes at a partial loss instead of waiting for the full stop. */
export function smartCut(p: { type: "BUY" | "SELL"; price_open: number; sl: number }, movePts: number, bars: Bar[]): boolean {
  const slDist = p.sl > 0 ? Math.abs(p.price_open - p.sl) : 0;
  if (slDist <= 0 || movePts >= 0) return false;
  const loss = -movePts;
  if (loss < SG.cutMinFrac * slDist || loss > SG.cutMaxFrac * slDist) return false;
  const opp: Side = p.type === "BUY" ? "short" : "long";
  if (microBreak(bars) !== opp) return false;
  const last = bars.at(-1)!, range = last.high - last.low;
  if (range <= 0 || Math.abs(last.close - last.open) / range < SG.firmBody) return false;
  const e9 = ema(bars.map((b) => b.close), 9).at(-1)!;
  const throughEma = opp === "long" ? last.close > e9 : last.close < e9;
  return throughEma && !vwapBlock(bars, opp);
}

/** Retest rule (user rule): never enter at the tail of a candle — wait until price is back near EMA9
 *  (within SG_RETEST × ATR on the trend side). One or two minutes of patience, never a freeze. */
export const SG_RETEST = 0.35;
export function retestBlock(side: Side, price: number, ema9: number, atr: number): string | null {
  const lim = Math.max(0.3, SG_RETEST * (atr > 0 ? atr : 1));
  if (side === "short" && price < ema9 - lim) return `⏳ ننتظر ارتداد لـ EMA9 (${ema9.toFixed(2)}) — ما منبيع من ذيل الشمعة`;
  if (side === "long" && price > ema9 + lim) return `⏳ ننتظر تصحيح لـ EMA9 (${ema9.toFixed(2)}) — ما منشتري من راس الشمعة`;
  return null;
}
