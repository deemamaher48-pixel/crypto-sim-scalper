import { describe, it, expect } from "vitest";
import { swingManage, swingTimeBlock } from "./swing";

const utc = (s: string) => Date.parse(s);

describe("swing runner v2", () => {
  it("banks half at +5.5 pts whatever the stop", () => {
    const p = { type: "BUY" as const, price_open: 100, sl: 93, volume: 0.02 };
    expect(swingManage(p, 105.4, false, 7).action).toBe("hold");
    expect(swingManage(p, 105.5, false, 7)).toMatchObject({ action: "CLOSE_PARTIAL", lot: 0.01 });
  });
  it("locks the runner at entry +0.5 after the partial (sell: -0.5)", () => {
    expect(swingManage({ type: "BUY", price_open: 100, sl: 94, volume: 0.01 }, 106, true, 6)).toMatchObject({ action: "BREAKEVEN", sl: 100.5 });
    expect(swingManage({ type: "SELL", price_open: 100, sl: 106, volume: 0.01 }, 94, true, 6)).toMatchObject({ action: "BREAKEVEN", sl: 99.5 });
  });
});

describe("swing filters", () => {
  it("time: blocks 90 min before 20:00 UTC rollover and Friday after 18:00", () => {
    expect(swingTimeBlock(utc("2026-10-28T18:29:00Z"))).toBeNull();
    expect(swingTimeBlock(utc("2026-10-28T18:30:00Z"))).not.toBeNull();
    expect(swingTimeBlock(utc("2026-10-30T17:59:00Z"))).toBeNull();
    expect(swingTimeBlock(utc("2026-10-30T18:00:00Z"))).not.toBeNull();
  });
});
