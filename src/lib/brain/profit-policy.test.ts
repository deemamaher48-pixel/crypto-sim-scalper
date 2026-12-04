import { describe, expect, it } from "vitest";
import { boundedTarget, protectedStop } from "./profit-policy";
import { fitLot } from "./scalp";

describe("adaptive risk", () => {
  it("500 dollars allows 0.02 at a 9-point gold stop", () => { expect(fitLot(9, 100, 500 * 0.04)).toBe(0.02); });
  it("12 and 14-point gold stops fall back to 0.01 within 20 dollars", () => {
    expect(fitLot(12, 100, 500 * 0.04)).toBe(0.01);
    expect(fitLot(14, 100, 500 * 0.04)).toBe(0.01);
  });
  it("20 dollars is a hard monetary ceiling even on larger accounts", () => { expect(fitLot(21, 100, 1000)).toBe(0); });
  it("real 4% budget can reject even the smallest lot", () => { expect(fitLot(14, 100, 250 * 0.04)).toBe(0); });
  it("silver uses broker contract value, not gold assumptions", () => {
    expect(fitLot(0.3, 5000, 20)).toBe(0.01);
    expect(fitLot(0.41, 5000, 20)).toBe(0);
  });
  it("rejects volume sizes the broker cannot execute", () => {
    expect(fitLot(12, 100, 20, 0.02, { tick_size: 0.01, tick_value_loss: 1, volume_min: 0.02, volume_step: 0.02, digits: 2 })).toBe(0);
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
