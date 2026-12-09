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

import { fibAdjust } from "./fib";
describe("fibAdjust", () => {
  // entry 105, 1R = 2 → original stop 103
  const bars = [bar(100, 102), bar(102, 110), bar(104, 110)]; // ext 116.18, 3-bar swing low 100
  const base = { side: "long" as const, entry: 105, slPts: 2, atr: 1, digits: 2 };
  it("grows TP with the wave, capped at 4R before +1R", () => {
    expect(fibAdjust({ ...base, bars, price: 105.5, curSl: 103, curTp: 109 }).tp).toBe(113);
  });
  it("never shrinks TP", () => {
    expect(fibAdjust({ ...base, bars, price: 105.5, curSl: 103, curTp: 114 }).tp).toBeNull();
  });
  it("scalp keeps its original target even when Fibonacci suggests a farther extension", () => {
    expect(fibAdjust({ ...base, bars, price: 109, curSl: 105, curTp: 109, extendTp: false }).tp).toBeNull();
  });
  it("does not push TP beyond 4R after +1R", () => {
    expect(fibAdjust({ ...base, bars, price: 113, curSl: 105, curTp: 113 }).tp).toBeNull();
  });
  it("momentum's live TP cannot exceed its 3R ceiling while scalp stays uncapped by it", () => {
    expect(fibAdjust({ ...base, bars, price: 109, curSl: 105, curTp: 109, maxTpRR: 3 }).tp).toBe(111);
    expect(fibAdjust({ ...base, bars, price: 111, curSl: 105, curTp: 111, maxTpRR: 3 }).tp).toBeNull();
    expect(fibAdjust({ ...base, bars, price: 111, curSl: 105, curTp: 111 }).tp).toBe(113);
  });
  it("no stop move before +0.5R", () => {
    const b = [bar(103.6, 104), bar(103.5, 106), bar(104, 106)];
    expect(fibAdjust({ ...base, bars: b, price: 105.8, curSl: 103, curTp: 113 }).sl).toBeNull();
  });
  it("from +0.5R trails structure even before entry (cuts loss if structure breaks)", () => {
    const b = [bar(103.6, 104), bar(103.5, 106), bar(104, 106)];
    expect(fibAdjust({ ...base, bars: b, price: 106, curSl: 103, curTp: 113 }).sl).toBe(103.4);
  });
  it.each(["long", "short"] as const)("scalp %s does not trail at +0.5R or just below +1R", (side) => {
    const b = side === "long"
      ? [bar(103.6, 104), bar(103.5, 106), bar(104, 106)]
      : [bar(106, 106.4), bar(104, 106.5), bar(104, 106)];
    const d = side === "long" ? 1 : -1;
    for (const profit of [1, 1.99]) {
      expect(fibAdjust({ ...base, side, bars: b, price: 105 + d * profit,
        curSl: 105 - d * 2, curTp: 105 + d * 8, trailStartR: 1, extendTp: false }).sl).toBeNull();
    }
  });
  it.each(["long", "short"] as const)("scalp %s starts trailing at exactly +1R without crossing behind entry", (side) => {
    const b = side === "long"
      ? [bar(103.6, 104), bar(103.5, 107), bar(104, 107)]
      : [bar(106, 106.4), bar(103, 106.5), bar(103, 106)];
    const d = side === "long" ? 1 : -1;
    expect(fibAdjust({ ...base, side, bars: b, price: 105 + d * 2,
      curSl: 105 - d * 2, curTp: 105 + d * 8, trailStartR: 1, extendTp: false }).sl).toBe(105);
  });
  it("after +1R the structure stop never sits before entry and never loosens", () => {
    const b = [bar(100, 102), bar(103.5, 108), bar(104, 108)];
    expect(fibAdjust({ ...base, bars: b, price: 108, curSl: 103.4, curTp: 113 }).sl).toBe(105);
    const up = [bar(106, 109), bar(106.5, 110), bar(107, 110)];
    expect(fibAdjust({ ...base, bars: up, price: 108.5, curSl: 105, curTp: 113 }).sl).toBe(105.9);
    expect(fibAdjust({ ...base, bars: up, price: 108.5, curSl: 106, curTp: 113 }).sl).toBeNull();
  });
  it("from +2R locks at least +1R even when structure lags a spike", () => {
    // entry 105, 1R=2, price 111 (+3R), 3-bar low 104 lags; atr 1 → trail 109.5 beats lock 107
    const b = [bar(104, 106), bar(105, 111), bar(110, 111)];
    expect(fibAdjust({ ...base, bars: b, price: 111, curSl: 105, curTp: 115 }).sl).toBe(109.5);
    const wide = { ...base, atr: 3 }; // trail 106.5 < lock 107
    expect(fibAdjust({ ...wide, bars: b, price: 111, curSl: 105, curTp: 115 }).sl).toBe(107);
  });
});
