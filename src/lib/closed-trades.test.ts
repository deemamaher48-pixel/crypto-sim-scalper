import { describe, it, expect } from "vitest";
import { realizedProfit, closedTrades } from "./closed-trades";
describe("realizedProfit", () => {
  it("ignores a deposit/account switch (+526 jump on a ~-1$ trade)", () => {
    expect(realizedProfit(-1.2, 526.45, true)).toBe(-1.2);
  });
  it("uses balance delta when it matches the trade", () => {
    expect(realizedProfit(-4.5, -4.62, true)).toBe(-4.62);
  });
  it("message shows real result, not the jump", () => {
    const [m] = closedTrades(
      { balance: 473.55, positions: [{ ticket: 1, type: "SELL", volume: 0.01, profit: 2 }] },
      { balance: 1000, positions: [] },
    );
    expect(m).toContain("+2.00$");
  });
});
