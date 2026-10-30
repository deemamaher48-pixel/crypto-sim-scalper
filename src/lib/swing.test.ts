import { describe, it, expect } from "vitest";
import { swingManage, swingPivotOk, swingTimeBlock } from "./swing";

const utc = (s: string) => Date.parse(s);

describe("swing runner v2", () => {
  it("banks half at max(6.5, 1×SL)", () => {
    const p = { type: "BUY" as const, price_open: 100, sl: 94, volume: 0.02 };
    expect(swingManage(p, 106.4, false, 6).action).toBe("hold");
    expect(swingManage(p, 106.6, false, 6)).toMatchObject({ action: "CLOSE_PARTIAL", lot: 0.01 });
  });
  it("uses the stop when it is bigger than 6.5", () => {
    const p = { type: "BUY" as const, price_open: 100, sl: 92, volume: 0.02 };
    expect(swingManage(p, 107, false, 8).action).toBe("hold");
    expect(swingManage(p, 108.1, false, 8).action).toBe("CLOSE_PARTIAL");
  });
  it("locks the runner at entry +0.5 after the partial (sell: -0.5)", () => {
    expect(swingManage({ type: "BUY", price_open: 100, sl: 94, volume: 0.01 }, 106, true, 6)).toMatchObject({ action: "BREAKEVEN", sl: 100.5 });
    expect(swingManage({ type: "SELL", price_open: 100, sl: 106, volume: 0.01 }, 94, true, 6)).toMatchObject({ action: "BREAKEVEN", sl: 99.5 });
  });
});

describe("swing filters", () => {
  it("pivot: against the pivot only on a fresh turn with ≥ 6 points room", () => {
    expect(swingPivotOk("short", "long", false, 110, 100)).toBe(false);
    expect(swingPivotOk("short", "long", true, 105, 100)).toBe(false);
    expect(swingPivotOk("short", "long", true, 106, 100)).toBe(true);
    expect(swingPivotOk("long", "long", false, 110, 100)).toBe(true);
  });
  it("time: blocks 90 min before 20:00 UTC rollover and Friday after 18:00", () => {
    expect(swingTimeBlock(utc("2026-10-28T18:29:00Z"))).toBeNull();
    expect(swingTimeBlock(utc("2026-10-28T18:30:00Z"))).not.toBeNull();
    expect(swingTimeBlock(utc("2026-10-30T17:59:00Z"))).toBeNull();
    expect(swingTimeBlock(utc("2026-10-30T18:00:00Z"))).not.toBeNull();
  });
});
