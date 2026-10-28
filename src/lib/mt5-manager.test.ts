import { describe, it, expect } from "vitest";
import { manageDecision, runnerExhausted, type MgrBar } from "@/lib/mt5-manager";

const rising = (n: number): MgrBar[] => Array.from({ length: n }, (_, i) => ({ open: 4000 + i * 0.5, high: 4000 + i * 0.5 + 0.6, low: 4000 + i * 0.5 - 0.1, close: 4000 + i * 0.5 + 0.5 }));
const pos = (profit: number, sl: number, volume = 0.02) => ({ ticket: 1, type: "BUY" as const, volume, price_open: 4000, sl, tp: 4015, profit });

describe("smart runner", () => {
  it("banks half of 0.02 at $4 profit (+2 points)", () => {
    const d = manageDecision(pos(4, 4000.5), rising(30), false, 120);
    expect(d).toMatchObject({ action: "CLOSE_PARTIAL", reason: "runner_first_tp", lot: 0.01 });
  });
  it("does not take the first target below $4", () => {
    expect(manageDecision(pos(3.99, 4000.5), rising(30), false, 120).action).toBe("hold");
  });
  it("secures 0.02 at $2.4 profit (+1.2 points)", () => {
    expect(manageDecision(pos(2.4, 3997), rising(30), false, 120)).toMatchObject({ action: "BREAKEVEN", reason: "secure_entry" });
    expect(manageDecision(pos(2.39, 3997), rising(30), false, 120).action).toBe("hold");
  });
  it("does not delay securing profit during the first minute", () => {
    expect(manageDecision(pos(2.4, 3997), rising(30), false, 10).action).toBe("BREAKEVEN");
    expect(manageDecision(pos(4, 4000.5), rising(30), false, 10).action).toBe("CLOSE_PARTIAL");
  });
  it("protects sells using the same broker-profit thresholds", () => {
    expect(manageDecision({ ...pos(2.4, 4003), type: "SELL", tp: 3985 }, [], false, 10).action).toBe("BREAKEVEN");
    expect(manageDecision({ ...pos(4, 3999.5), type: "SELL", tp: 3985 }, [], false, 10)).toMatchObject({ action: "CLOSE_PARTIAL", lot: 0.01 });
  });
  it("leaves losing trades to the broker stop", () => {
    expect(manageDecision(pos(-6, 3997), rising(30), false, 120).action).toBe("hold");
  });
  it("secures the runner at entry after the partial", () => {
    expect(manageDecision(pos(3, 3997, 0.01), rising(30), true, 120).action).toBe("BREAKEVEN");
  });
  it("keeps riding while momentum holds", () => {
    expect(manageDecision(pos(8, 4001, 0.01), rising(30), true, 120)).toMatchObject({ action: "hold", reason: "runner_ride" });
  });
  it("exits the runner when a firm opposite bar breaks EMA9 and the prior low", () => {
    const b = rising(30); const top = b.at(-1)?.close ?? 0;
    b.push({ open: top, high: top + 0.1, low: top - 4, close: top - 3.8 });
    expect(runnerExhausted(true, b)).toBe(true);
    expect(manageDecision(pos(8, 4001, 0.01), b, true, 120).reason).toBe("runner_exhausted");
  });
});
