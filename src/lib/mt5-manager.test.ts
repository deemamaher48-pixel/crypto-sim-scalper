import { describe, it, expect } from "vitest";
import { manageDecision, runnerExhausted, type MgrBar } from "@/lib/mt5-manager";

const rising = (n: number): MgrBar[] => Array.from({ length: n }, (_, i) => ({ open: 4000 + i * 0.5, high: 4000 + i * 0.5 + 0.6, low: 4000 + i * 0.5 - 0.1, close: 4000 + i * 0.5 + 0.5 }));
const pos = (profit: number, sl: number, volume = 0.02) => ({ ticket: 1, type: "BUY" as const, volume, price_open: 4000, sl, tp: 4015, profit });

describe("smart runner", () => {
  it("banks half of 0.02 at 1:1 of a 3-pt stop ($6 = +3 points)", () => {
    const d = manageDecision(pos(6, 3997), rising(30), false, 120);
    expect(d).toMatchObject({ action: "CLOSE_PARTIAL", reason: "runner_first_tp", lot: 0.01 });
  });
  it("partial at 1:1 with a 2.2-pt stop (+2.2 pts on 0.02 = $4.4)", () => {
    expect(manageDecision(pos(4.3, 3997.8), rising(30), false, 120).action).toBe("hold");
    expect(manageDecision(pos(4.4, 3997.8), rising(30), false, 120).action).toBe("CLOSE_PARTIAL");
  });
  it("does not take the first target below 1:1 of the stop", () => {
    expect(manageDecision(pos(5.99, 3997), rising(30), false, 120).action).toBe("hold");
  });
  it("never moves the stop to entry before the partial on a 0.02 trade", () => {
    expect(manageDecision(pos(2.4, 3997), rising(30), false, 120).action).toBe("hold");
    expect(manageDecision(pos(4.6, 3997), rising(30), false, 120).action).toBe("hold");
  });
  it("does not delay the partial during the first minute", () => {
    expect(manageDecision(pos(6, 3997), rising(30), false, 10).action).toBe("CLOSE_PARTIAL");
  });
  it("protects sells using the same broker-profit thresholds", () => {
    expect(manageDecision({ ...pos(2.4, 4003), type: "SELL", tp: 3985 }, [], false, 10).action).toBe("hold");
    expect(manageDecision({ ...pos(6, 4003), type: "SELL", tp: 3985 }, [], false, 10)).toMatchObject({ action: "CLOSE_PARTIAL", lot: 0.01 });
  });
  it("leaves losing trades to the broker stop", () => {
    expect(manageDecision(pos(-6, 3997), rising(30), false, 120).action).toBe("hold");
  });
  it("secures the runner at entry +0.3 once the partial level (1×SL, 3 pts) is reached", () => {
    expect(manageDecision(pos(2.9, 3997, 0.01), rising(30), true, 120).action).toBe("hold");
    expect(manageDecision(pos(3.0, 3997, 0.01), rising(30), true, 120)).toMatchObject({ action: "BREAKEVEN", sl: 4000.3 });
  });
  it("closes the runner at 2.5× the original stop", () => {
    // tp 4007.5 = 2.5 × 3-pt stop → runner closes at +7.5 pts
    expect(manageDecision({ ...pos(7.5, 4001, 0.01), tp: 4007.5 }, rising(30), true, 120).reason).toBe("runner_target");
  });
  it("keeps riding while momentum holds", () => {
    expect(manageDecision(pos(8, 4001, 0.01), rising(30), true, 120)).toMatchObject({ action: "hold", reason: "runner_ride" });
  });
  it("runner ignores a red bar that stays above EMA21", () => {
    const b = rising(30); const top = b.at(-1)?.close ?? 0;
    b.push({ open: top, high: top + 0.1, low: top - 2, close: top - 1.8 });
    expect(runnerExhausted(true, b)).toBe(false);
  });
  it("exits the runner when a closed bar finishes below EMA21", () => {
    const b = rising(30); const top = b.at(-1)?.close ?? 0;
    b.push({ open: top, high: top + 0.1, low: top - 8, close: top - 7.8 });
    expect(runnerExhausted(true, b)).toBe(true);
    expect(manageDecision(pos(8, 4001, 0.01), b, true, 120).reason).toBe("runner_exhausted");
  });
});
