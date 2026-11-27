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

/** Per-minute live adjustment for an open scalp/momentum trade (pure). TP follows the 161.8% extension
 * of the current leg and only ever grows (up to 4R, ≥0.3 ATR beyond price). SL only ever tightens and
 * only after +1R, to the 78.6% retracement of the current leg (≥0.5 ATR from price). Moves < 0.25 ATR are ignored. */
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
}): { tp: number | null; sl: number | null } {
  const out = { tp: null as number | null, sl: null as number | null };
  const leg = a.bars.slice(-FIB.legBars);
  if (!leg.length || !(a.atr > 0) || !(a.slPts > 0)) return out;
  const lo = Math.min(...leg.map((b) => b.low)),
    hi = Math.max(...leg.map((b) => b.high)),
    range = hi - lo,
    d = a.side === "long" ? 1 : -1,
    r = (x: number) => +x.toFixed(a.digits);
  if (!(range > 0)) return out;
  const ext = a.side === "long" ? lo + FIB.extLevel * range : hi - FIB.extLevel * range;
  const tpPts = Math.min((ext - a.entry) * d, FIB.maxRR * a.slPts);
  const tp = r(a.entry + d * tpPts);
  if (a.curTp > 0 && (tp - a.curTp) * d >= 0.25 * a.atr && (tp - a.price) * d >= 0.3 * a.atr) out.tp = tp;
  if ((a.price - a.entry) * d >= a.slPts) {
    const lvl = a.side === "long" ? hi - FIB.stopLevel * range : lo + FIB.stopLevel * range;
    const sl = r(lvl - d * 0.1 * a.atr);
    const tighter = !(a.curSl > 0) || (sl - a.curSl) * d >= 0.25 * a.atr;
    if (tighter && (a.price - sl) * d >= 0.5 * a.atr) out.sl = sl;
  }
  return out;
}
