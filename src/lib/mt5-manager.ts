import { ema, rsi } from "@/lib/trading";

// Pure open-position manager for MT5 gold (broker snapshot is the truth).
// Move in points is derived from broker profit: XAUUSD 1.00 lot = $100 per point.
export type MgrPos = { ticket: number; type: "BUY" | "SELL"; volume: number; price_open: number; sl: number; tp: number; profit: number };
export type MgrBar = { open: number; high: number; low: number; close: number };
export type MgrDecision = { action: "hold" | "BREAKEVEN" | "CLOSE_PARTIAL" | "CLOSE"; reason: string; lot?: number; sl?: number };
// Runner first (user rule): bank 0.01 at +2.5 pts before touching the stop; no early BE that noise can hit.
export const MGR = { bePts: 2.5, runnerPts: 2.5, graceSec: 60, stallFrac: 0.35, stallMaxPts: 0.4, partialPts: 2.5, exitMinPts: 1.5, lossCutFrac: 0.7, pointValuePerLot: 100, chaseAtr: 1.2, partialCapPts: 3.0, beLock: 0.3, runnerMaxMult: 2.5, decaySec: 1200, decayPts: 0.8 };

/** Anti-chase (user rule): block when the close is more than 1.2 × ATR10 from EMA8. */
export function chaseBlock(side: "long" | "short", price: number, ema8: number, atr = 0): string | null {
  const ext = side === "long" ? price - ema8 : ema8 - price;
  const a = Number.isFinite(atr) && atr > 0 ? atr : Infinity;
  const limit = MGR.chaseAtr * a;
  return ext > limit ? `🏔️ السعر ممتد ${ext.toFixed(2)} عن EMA8 — ننتظر يهدأ وما منلحق القمة` : null;
}

/** Real turn: firm opposite bar (body ≥ 60%) closing through EMA9 and beyond the previous bar's low/high. */
export function profitTurn(long: boolean, bars: MgrBar[]): boolean {
  const n = bars.length - 1;
  if (n < 22) return false;
  const last = bars[n]!, prev = bars[n - 1]!, e9 = ema(bars.map(b => b.close), 9)[n]!;
  const range = last.high - last.low;
  if (range <= 0 || Math.abs(last.close - last.open) / range < 0.6) return false;
  return long ? last.close < last.open && last.close < e9 && last.close < prev.low
              : last.close > last.open && last.close > e9 && last.close > prev.high;
}

export function movePts(p: MgrPos) {
  return p.volume > 0 ? p.profit / (p.volume * MGR.pointValuePerLot) : 0;
}

/** Per-symbol scale (NASDAQ): move from broker candles, first target/lock and min exit profit in its own points. */
export type MgrOpts = { move?: number; cap?: number; beLock?: number; exitMin?: number };

export function manageDecision(p: MgrPos, bars: MgrBar[], partialDone: boolean, ageSec = Infinity, bePts: number = MGR.bePts, o: MgrOpts = {}): MgrDecision {
  const long = p.type === "BUY";
  const move = o.move ?? movePts(p);
  const cap = o.cap ?? MGR.partialCapPts, beLock = o.beLock ?? MGR.beLock, exitMin = o.exitMin ?? MGR.exitMinPts;
  if (o.cap != null) bePts = o.cap;
  // Grace protects fresh trades from noise, never delays securing scalp profits.
  if (ageSec < MGR.graceSec && move < bePts) {
    return { action: "hold", reason: "grace" };
  }
  const slDist = p.sl > 0 ? Math.abs(p.price_open - p.sl) : 0;
  const secured = p.sl > 0 && (long ? p.sl >= p.price_open : p.sl <= p.price_open);
  const closes = bars.map(b => b.close);
  const e9 = ema(closes, 9), e21 = ema(closes, 21), r = rsi(closes, 9);
  const n = closes.length - 1, last = bars[n];
  let reversal = false, against = false, flip = false, stall = false;
  if (n >= 22 && last) {
    const range = last.high - last.low, body = Math.abs(last.close - last.open);
    const strongOpp = range > 0 && body / range >= 0.6 && (long ? last.close < last.open : last.close > last.open);
    const exhausted = long ? r[n - 1]! >= 75 : r[n - 1]! <= 25;
    against = long ? e9[n]! < e21[n]! : e9[n]! > e21[n]!;
    reversal = strongOpp && (exhausted || against);
    // Momentum flip: strong opposite candle closing through EMA9 against us.
    flip = range > 0 && body / range >= 0.5 && (long ? last.close < last.open && last.close < e9[n]! : last.close > last.open && last.close > e9[n]!);
    // Stall: last 3 candles much smaller than the recent average — momentum died.
    const rng = (b: MgrBar) => b.high - b.low;
    const avg20 = bars.slice(-20).reduce((a, b) => a + rng(b), 0) / 20;
    const avg3 = bars.slice(-3).reduce((a, b) => a + rng(b), 0) / 3;
    stall = avg20 > 0 && avg3 < MGR.stallFrac * avg20;
  }
  // Profit guard only: losing trades are left to the broker stop loss (user rule).
  void slDist;
  // Smart runner (user rule): after the first 0.01 is banked and SL is at entry, the rest rides the wave;
  // the EA ratchets SL and extends TP on momentum, and we exit only when the burst is exhausted.
  // Runner stages (user spec): partial at min(3.0, 1×SL), BE(+0.3), exit on a close beyond EMA21 or at 2.5×SL.
  const sl0 = slDist > 0 && !secured ? slDist : 0;
  if (partialDone && secured) {
    const origSl = Math.abs(p.tp - p.price_open) / 2.5;
    if (origSl > 0 && move >= MGR.runnerMaxMult * origSl) return { action: "CLOSE", reason: "runner_target" };
    if (move >= exitMin && runnerExhausted(long, bars)) return { action: "CLOSE", reason: "runner_exhausted" };
    return { action: "hold", reason: "runner_ride" };
  }
  if (move >= exitMin && reversal) return { action: "CLOSE", reason: "reversal_lock_profit" };
  // Profit lock (user rule): in good profit and a firm opposite bar breaks the previous bar's extreme and EMA9 → bank it.
  if (move >= exitMin && profitTurn(long, bars)) return { action: "CLOSE", reason: "profit_turn" };
  if (o.move == null && stall && move > 0.3 && move <= MGR.stallMaxPts && secured) return { action: "CLOSE", reason: "stall_exit" };
  // Smart TP: close to target but momentum fading (stall, flip or RSI cooling) → take profit now.
  const tpDist = p.tp > 0 ? Math.abs(p.tp - p.price_open) : 0;
  // Scalp first target: bank all but 0.01 at +2 points, then keep the secured runner.
  // User spec: bank half at 1:1 SL or +3.0 pts (whichever comes first), then lock the rest at entry +0.3.
  const firstPts = sl0 > 0 ? Math.min(cap, sl0) : cap;
  const beAt = sl0 > 0 ? firstPts : bePts;
  if (!partialDone && p.volume >= 0.02 && move >= firstPts) return { action: "CLOSE_PARTIAL", reason: "runner_first_tp", lot: +(p.volume - 0.01).toFixed(2) };
  if (partialDone && !secured && move >= beAt) return { action: "BREAKEVEN", reason: "runner_secure", sl: +(long ? p.price_open + beLock : p.price_open - beLock).toFixed(2) };
  if (tpDist > 0 && n >= 22 && move >= 0.6 * tpDist) {
    const cooling = long ? r[n]! < r[n - 1]! && r[n]! < 60 : r[n]! > r[n - 1]! && r[n]! > 40;
    if (stall || flip || (cooling && against)) return { action: "CLOSE", reason: "tp_weak_take" };
  }
  // 0.02+ lots bank the partial first; single 0.01 lots secure at 1.2×SL.
  if (!secured && p.volume < 0.02 && move >= beAt) return { action: "BREAKEVEN", reason: "secure_entry", sl: +(long ? p.price_open + beLock : p.price_open - beLock).toFixed(2) };
  // Time-decay removed (user choice): gold consolidates 20–30 min before bursting; the real stop stays until profit is banked.
  return { action: "hold", reason: "ok" };
}

// Burst finished: firm opposite bar closing through EMA9 and the previous bar's extreme,
// or RSI was stretched (>=75 / <=25) and the last bar closed back against us.
export function runnerExhausted(long: boolean, bars: MgrBar[]): boolean {
  const n = bars.length - 1;
  if (n < 22) return false;
  const e21 = ema(bars.map(b => b.close), 21)[n]!, last = bars[n]!;
  // Whole closed minute on the wrong side of EMA21 (user spec: EMA21, not EMA9, to avoid early exits).
  return long ? last.high < e21 || (last.close < e21 && last.close < last.open) : last.low > e21 || (last.close > e21 && last.close > last.open);
}
