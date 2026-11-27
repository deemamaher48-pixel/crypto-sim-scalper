import { describe, expect, it } from "vitest";
import { fibPlan } from "./fib";

const bar = (low: number, high: number, time = 0) => ({ time, open: low, high, low, close: high, volume: 1 });

describe("fibPlan", () => {
  const bars = [bar(100, 102), bar(102, 110)]; // leg 100→110
  it("uses the 78.6% stop when wider than structure and within the cap", () => {
    const p = fibPlan({ side: "long", entry: 110, bars, atr: 1, structSl: 5, maxSl: 10, minRR: 2 });
    expect(p.slPts).toBeCloseTo(7.96, 2); // 110 - 102.14 + 0.1
  });
  it("keeps the structure stop when the fib stop breaks the cap", () => {
    const p = fibPlan({ side: "long", entry: 110, bars, atr: 1, structSl: 5, maxSl: 6, minRR: 2 });
    expect(p.slPts).toBe(5);
  });
  it("runner target is at least minRR and at most 4R", () => {
    const p = fibPlan({ side: "long", entry: 110, bars, atr: 1, structSl: 1, maxSl: 1, minRR: 2 });
    expect(p.targetPts).toBe(4); // 161.8% ext = 116.18 → 6.18 pts, capped at 4R
    const q = fibPlan({ side: "short", entry: 100, bars, atr: 1, structSl: 5, maxSl: 5, minRR: 2 });
    expect(q.targetPts).toBeGreaterThanOrEqual(10);
  });
});
