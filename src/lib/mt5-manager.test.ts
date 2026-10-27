import { describe, it, expect } from "vitest";
import { manageDecision, runnerExhausted, type MgrBar } from "@/lib/mt5-manager";

const rising = (n: number): MgrBar[] => Array.from({ length: n }, (_, i) => ({ open: 4000 + i * 0.5, high: 4000 + i * 0.5 + 0.6, low: 4000 + i * 0.5 - 0.1, close: 4000 + i * 0.5 + 0.5 }));
const pos = (profit: number, sl: number, volume = 0.02) => ({ ticket: 1, type: "BUY" as const, volume, price_open: 4000, sl, tp: 4015, profit });

describe("smart runner", () => {
  it("banks all but 0.01 at +3.5 points", () => {
    const d = manageDecision(pos(7, 3997), rising(30), false, 120);
    expect(d).toMatchObject({ action: "CLOSE_PARTIAL", reason: "runner_first_tp", lot: 0.01 });
  });
  it("does not take the first target at +3 points", () => {
    expect(manageDecision(pos(6, 4000.5), rising(30), false, 120).reason).not.toBe("runner_first_tp");
  });
  it("secures the runner at entry after the partial", () => {
    expect(manageDecision(pos(3, 3997, 0.01), rising(30), true, 120).action).toBe("BREAKEVEN");
  });
  it("keeps riding while momentum holds", () => {
    expect(manageDecision(pos(8, 4001, 0.01), rising(30), true, 120)).toMatchObject({ action: "hold", reason: "runner_ride" });
  });
  it("exits the runner when a firm opposite bar breaks EMA9 and the prior low", () => {
    const b = rising(30); const top = b[29]!.close;
    b.push({ open: top, high: top + 0.1, low: top - 4, close: top - 3.8 });
    expect(runnerExhausted(true, b)).toBe(true);
    expect(manageDecision(pos(8, 4001, 0.01), b, true, 120).reason).toBe("runner_exhausted");
  });
});
