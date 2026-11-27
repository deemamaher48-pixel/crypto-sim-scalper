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
