// Fibonacci trade plan (pure): advises stop and runner target only — never blocks an entry by itself.
import type { Bar, Side } from "./htf";

export const FIB = { legBars: 12, stopLevel: 0.786, extLevel: 1.618, maxRR: 4 };

/** Stop: beyond the 78.6% retracement of the last impulse leg when that is wider than the structure
 * stop and still inside the ATR cap (protects against liquidity wicks); otherwise the structure stop.
 * Runner target: the 161.8% extension, never below minRR and never above FIB.maxRR. */
export function fibPlan(a: {
  side: Side;
  entry: number;
  bars: Bar[];
  atr: number;
  structSl: number;
  maxSl: number;
  minRR: number;
}): { slPts: number; targetPts: number; why: string } {
  const leg = a.bars.slice(-FIB.legBars);
  const lo = Math.min(...leg.map((b) => b.low)),
    hi = Math.max(...leg.map((b) => b.high)),
    range = hi - lo,
    d = a.side === "long" ? 1 : -1;
  let slPts = a.structSl;
  let src = "هيكل";
  if (range > 0 && Number.isFinite(range)) {
    const lvl = a.side === "long" ? hi - FIB.stopLevel * range : lo + FIB.stopLevel * range;
    const fibSl = (a.entry - lvl) * d + 0.1 * a.atr;
    if (fibSl > slPts && fibSl <= a.maxSl) {
      slPts = fibSl;
      src = "فيبو 78.6%";
    }
  }
  let targetPts = a.minRR * slPts;
  let tsrc = `${a.minRR}R`;
  if (range > 0) {
    const ext = a.side === "long" ? lo + FIB.extLevel * range : hi - FIB.extLevel * range;
    const extPts = (ext - a.entry) * d;
    if (extPts > targetPts) {
      targetPts = Math.min(extPts, FIB.maxRR * slPts);
      tsrc = "امتداد فيبو 161.8%";
    }
  }
  return { slPts, targetPts, why: `📐 ستوب ${src} · هدف ${tsrc}` };
}

/** Per-minute live adjustment for an open scalp/momentum trade (pure).
 * TP: follows the 161.8% extension and only grows (≤4R); past +1R it is pushed ≥1 ATR beyond price
 * with a hard 4R ceiling; scalp passes extendTp=false to keep its entry target.
 * SL (structure, tighten only, ≥0.5 ATR from price, moves < 0.25 ATR ignored):
 *  - from trailStartR (default +0.5R): behind the last 3-bar swing low/high; scalp starts at +1R;
 *  - from +1R: same structure trail but never before entry, riding the wave for the runner;
 *  - from +2R: also locks ≥ +1R and trails 1.5 ATR behind price (whichever is tighter). */
export function fibAdjust(a: {
  side: Side;
  entry: number;
  price: number;
  slPts: number; // original risk (1R)
  curSl: number;
  curTp: number;
  bars: Bar[];
  atr: number;
  digits: number;
  maxTpRR?: number;
  extendTp?: boolean;
  trailStartR?: number;
}): { tp: number | null; sl: number | null } {
  const out = { tp: null as number | null, sl: null as number | null };
  const leg = a.bars.slice(-FIB.legBars);
  if (!leg.length || !(a.atr > 0) || !(a.slPts > 0)) return out;
  const lo = Math.min(...leg.map((b) => b.low)),
    hi = Math.max(...leg.map((b) => b.high)),
    range = hi - lo,
    d = a.side === "long" ? 1 : -1,
    r = (x: number) => +x.toFixed(a.digits),
    profit = (a.price - a.entry) * d;
  if (!(range > 0)) return out;
  const ext = a.side === "long" ? lo + FIB.extLevel * range : hi - FIB.extLevel * range;
  let tpPts = Math.min((ext - a.entry) * d, FIB.maxRR * a.slPts);
  if (profit >= a.slPts) tpPts = Math.min(Math.max(tpPts, profit + a.atr), FIB.maxRR * a.slPts);
  if (a.maxTpRR != null) tpPts = Math.min(tpPts, a.maxTpRR * a.slPts);
  const tp = r(a.entry + d * tpPts);
  if (a.extendTp !== false && a.curTp > 0 && (tp - a.curTp) * d >= 0.25 * a.atr && (tp - a.price) * d >= 0.3 * a.atr) out.tp = tp;
  if (profit >= (a.trailStartR ?? 0.5) * a.slPts) {
    const last = a.bars.slice(-3);
    const swing = a.side === "long" ? Math.min(...last.map((b) => b.low)) : Math.max(...last.map((b) => b.high));
    let sl = r(swing - d * 0.1 * a.atr);
    if (profit >= a.slPts && (sl - a.entry) * d < 0) sl = r(a.entry);
    // From +2R: lock at least +1R and trail 1.5 ATR behind price so a one-candle spike is not given back.
    if (profit >= 2 * a.slPts) {
      const lock = a.entry + d * a.slPts,
        atrTrail = a.price - d * 1.5 * a.atr;
      for (const c of [lock, atrTrail]) if ((c - sl) * d > 0) sl = r(c);
    }
    const orig = a.entry - d * a.slPts;
    const tighter = (sl - orig) * d > 0 && (!(a.curSl > 0) || (sl - a.curSl) * d >= 0.25 * a.atr);
    if (tighter && (a.price - sl) * d >= 0.5 * a.atr) out.sl = sl;
  }
  return out;
}
