import { describe, it, expect } from "vitest";
import { swingManage } from "./swing";
describe("swing runner", () => {
  it("banks all but 0.01 at +5 points", () => {
    expect(swingManage({ type: "BUY", price_open: 100, sl: 96, volume: 0.02 }, 105.1)).toMatchObject({ action: "CLOSE_PARTIAL", lot: 0.01 });
  });
  it("holds below +4", () => {
    expect(swingManage({ type: "BUY", price_open: 100, sl: 96, volume: 0.02 }, 103).action).toBe("hold");
  });
  it("secures runner after partial", () => {
    expect(swingManage({ type: "SELL", price_open: 100, sl: 104, volume: 0.01 }, 99, true).action).toBe("BREAKEVEN");
  });
});
