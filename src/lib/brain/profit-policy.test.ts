import { describe, expect, it } from "vitest";
import { boundedTarget, chandelierBars, chandelierParams, chandelierStop, PROFIT, protectedStop } from "./profit-policy";
import { fitLot } from "./scalp";

describe("budget-aware lot selection", () => {
  it("chooses 0.02 only when its planned risk fits the budget", () => {
    expect(fitLot(9, 100, 20)).toBe(0.02);
    expect(fitLot(14, 100, 10)).toBe(0);
    expect(fitLot(0.41, 5000, 1)).toBe(0);
    expect(fitLot(14, 100, 20)).toBe(0.01);
  });
  it("falls back to 0.01 only when the strategy caps the lot there", () => { expect(fitLot(10, 100, 20, 0.01)).toBe(0.01); });
  it("rejects volume sizes the broker cannot execute", () => {
    expect(fitLot(12, 100, 20, 0.02, { tick_size: 0.01, tick_value_loss: 1, volume_min: 0.03, volume_step: 0.03, digits: 2 })).toBe(0);
  });
});

describe("profit policy", () => {
  const base = { side: "long" as const, entry: 100, target: 120, slPts: 10, curSl: 90, volume: 0.02, digits: 2 };
  it("90% of the target locks 85% while leaving the target untouched", () => {
    expect(protectedStop({ ...base, price: 118 })).toEqual({ sl: 117, harvesting: true });
    expect(base.target).toBe(120);
  });
  it("does not harvest at 89%", () => { expect(protectedStop({ ...base, price: 117.8 }).harvesting).toBe(false); });
  it("mirrors the harvest rule for shorts", () => { expect(protectedStop({ ...base, side: "short", target: 80, curSl: 110, price: 82 }).sl).toBe(83); });
  it("never loosens a manually secured stop", () => { expect(protectedStop({ ...base, price: 119, curSl: 118 }).sl).toBeNull(); });
  it("0.01 locks 1R at 2R without requiring a partial", () => { expect(protectedStop({ ...base, target: 150, volume: 0.01, price: 120 }).sl).toBe(110); });
  it("0.01 locks 2R at 3R", () => { expect(protectedStop({ ...base, target: 150, volume: 0.01, price: 130 }).sl).toBe(120); });
  it("chooses tighter structure over the harvest floor", () => { expect(protectedStop({ ...base, price: 119, structure: 118 }).sl).toBe(118); });
  it("scalp caps at 3.5R after tick rounding", () => { expect(boundedTarget(6, 48, 0.01, 2, 3.5)).toBe(21); });
  it("swing caps a distant liquidity target at 4R", () => { expect(boundedTarget(10, 80, 0.01, 2, 4)).toBe(40); });
  it("target never violates minimum 2R", () => { expect(boundedTarget(10, 15, 0.01, 2, 4)).toBe(20); });
});
import { fixedStopPts } from "./profit-policy";
describe("fixed scalp/momentum stop (owner: 10$ per 0.01)", () => {
  it("gold stop is 10 points", () => {
    expect(fixedStopPts("XAUUSD")).toBeCloseTo(10, 6);
  });
  it("silver converts by broker tick value: 5000$/lot per 1.00 → 0.20", () => {
    const inst = { digits: 3, tick_size: 0.001, tick_value_loss: 5, tick_value: 5, volume_min: 0.01, volume_step: 0.01, volume_max: 100, contract_size: 5000 };
    expect(fixedStopPts("XAGUSD", inst)).toBeCloseTo(0.2, 6);
  });
  it("silver without broker data has no stop", () => {
    expect(fixedStopPts("XAGUSD")).toBe(0);
  });
});

describe("P8 chandelier stop (Mode E)", () => {
  // 20 flat bars with a range of 2 → ATR 2, so the trail sits 3.00 behind the best price.
  const atrBars = Array.from({ length: 20 }, (_, i) => ({ time: i * 900, open: 100, high: 101, low: 99, close: 100 }));
  const base = { side: "long" as const, entry: 100, slPts: 10, curSl: 90, barsSinceEntry: [], atrBars, digits: 2, ...chandelierParams("XAUUSD") };
  it("never moves the stop before +1R", () => {
    expect(chandelierStop({ ...base, price: 109.99 })).toBeNull();
    expect(chandelierStop({ ...base, side: "short", curSl: 110, price: 90.01 })).toBeNull();
  });
  it("secures entry plus the lock at +1R when the trail is still looser", () => {
    const wide = atrBars.map((b) => ({ ...b, high: 105, low: 95 })); // ATR 10 → trail at 95
    expect(chandelierStop({ ...base, atrBars: wide, price: 110 })).toBe(100.2);
    expect(chandelierStop({ ...base, side: "short", curSl: 110, atrBars: wide, price: 90 })).toBe(99.8);
  });
  it("trails 1.5 ATR behind the best price since entry", () => {
    expect(chandelierStop({ ...base, price: 120 })).toBe(117);
    const peak = [{ time: 1, open: 120, high: 122, low: 119, close: 121 }];
    expect(chandelierStop({ ...base, price: 121, barsSinceEntry: peak })).toBe(119);
    const low = [{ time: 1, open: 80, high: 81, low: 78, close: 79 }];
    expect(chandelierStop({ ...base, side: "short", curSl: 110, price: 79, barsSinceEntry: low })).toBe(81);
  });
  it("keeps trailing from the peak after a pullback below +1R once secured", () => {
    const peak = [{ time: 1, open: 110, high: 112, low: 108, close: 109 }];
    expect(chandelierStop({ ...base, curSl: 100.2, price: 109.5, barsSinceEntry: peak })).toBe(109);
  });
  it("never loosens and ignores moves smaller than the minimum step", () => {
    expect(chandelierStop({ ...base, price: 120, curSl: 118 })).toBeNull();
    expect(chandelierStop({ ...base, price: 120, curSl: 116.95 })).toBeNull(); // 0.05 < 0.05×ATR(2)=0.10
    expect(chandelierStop({ ...base, price: 120, curSl: 116.5 })).toBe(117);
  });
  it("uses silver cents for the lock and still waits for +1R", () => {
    const s = { ...base, entry: 43, slPts: 0.4, curSl: 42.6, digits: 3, atrBars: atrBars.map((b) => ({ ...b, open: 43, high: 43.5, low: 42.5, close: 43 })), ...chandelierParams("XAGUSD") };
    expect(chandelierStop({ ...s, price: 43.39 })).toBeNull();
    expect(chandelierStop({ ...s, price: 43.4 })).toBe(43.02);
  });
  it("scalp and swing share the 4R ceiling", () => {
    expect(PROFIT.scalpMaxRR).toBe(4);
    expect(boundedTarget(10, 40, 0.01, 2, PROFIT.scalpMaxRR)).toBe(40);
  });
});

describe("safe post-entry chandelier candles", () => {
  const bar = (time: number, high = 122, low = 78) => ({ time, open: 100, high, low, close: 100 });
  it("uses closed M1 after a mid-M15 entry, never the earlier M15 or entry-minute extreme", () => {
    const bars = chandelierBars([bar(660, 140, 60), bar(720), bar(780, 150, 50)], [bar(0, 160, 40)], 667, 800);
    expect(bars).toEqual([bar(720)]);
    const atrBars = Array.from({ length: 20 }, (_, i) => ({ time: i * 900, open: 100, high: 101, low: 99, close: 100 }));
    const base = { entry: 100, slPts: 10, atrBars, barsSinceEntry: bars, digits: 2, ...chandelierParams("XAUUSD") };
    expect(chandelierStop({ ...base, side: "long", price: 121, curSl: 90 })).toBe(119);
    expect(chandelierStop({ ...base, side: "short", price: 79, curSl: 110 })).toBe(81);
  });
  it("keeps closed M15 history after M1 rolls off and excludes forming candles", () => {
    expect(chandelierBars([], [bar(900), bar(1800)], 667, 2000)).toEqual([bar(900)]);
  });
  it("retains older swing H1 history without including the pre-entry H1 candle", () => {
    expect(chandelierBars([], [bar(7200)], 667, 9000, [bar(0), bar(3600), bar(7200)])).toEqual([bar(3600), bar(7200)]);
  });
  it("fails safely on an invalid entry timestamp", () => {
    expect(chandelierBars([bar(720)], [], NaN, 800)).toEqual([]);
  });
});
