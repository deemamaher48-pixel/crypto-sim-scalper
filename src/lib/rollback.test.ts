import { describe, it, expect } from "vitest";
import { turboSl, turboTp, fridayCutoff, TURBO } from "./session-engine";
import { chaseBlock, manageDecision } from "./mt5-manager";
import { swingManage } from "./swing";

const bar = (low: number, high: number) => ({ time: 0, volume: 1, open: low, high, low, close: high });

describe("clean rollback rules", () => {
  it("turbo stop: 5-bar extreme + 0.30, min 2.2, above 3.8 skipped", () => {
    expect(turboSl([bar(99, 100)], "long", 100)).toBe(2.2);
    expect(turboSl([bar(97, 100)], "long", 100)).toBe(3.3);
    expect(turboSl([bar(96, 100)], "long", 100)).toBeNull(); // 4.3 > 3.8
  });
  it("turbo target 2.5×SL within 6–11", () => {
    expect(turboTp(2.2)).toBe(6);
    expect(turboTp(3.0)).toBe(7.5);
    expect(TURBO.buyRsi).toEqual([45, 64]);
    expect(TURBO.sellRsi).toEqual([36, 55]);
  });
  it("anti-chase 1.2×ATR from EMA8", () => {
    expect(chaseBlock("long", 102.3, 100, 2)).toBeNull();
    expect(chaseBlock("long", 102.5, 100, 2)).not.toBeNull();
  });
  it("Friday cutoff from 19:30 UTC", () => {
    expect(fridayCutoff(Date.UTC(2026, 9, 30, 19, 29))).toBe(false);
    expect(fridayCutoff(Date.UTC(2026, 9, 30, 19, 30))).toBe(true);
    expect(fridayCutoff(Date.UTC(2026, 9, 29, 20, 0))).toBe(false);
  });
  it("turbo partial at min(1×SL, 3.0) and lock at entry +0.3", () => {
    const p = { ticket: 1, type: "BUY" as const, volume: 0.02, price_open: 100, sl: 96.5, tp: 108.75, profit: 6.2 }; // +3.1 pts, SL 3.5
    expect(manageDecision(p, [], false).action).toBe("CLOSE_PARTIAL");
    const d = manageDecision({ ...p, volume: 0.01, profit: 3.1 }, [], true);
    expect(d).toMatchObject({ action: "BREAKEVEN", sl: 100.3 });
  });
  it("swing banks half at +5.5", () => {
    expect(swingManage({ type: "BUY", price_open: 100, sl: 94, volume: 0.02 }, 105.4).action).toBe("hold");
    expect(swingManage({ type: "BUY", price_open: 100, sl: 94, volume: 0.02 }, 105.5).action).toBe("CLOSE_PARTIAL");
  });
});
