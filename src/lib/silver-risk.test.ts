import { describe, expect, it } from "vitest";
import { SILVER_LOT, silverSizing } from "./silver-risk";
import { symbolOf } from "./symbol-config";
const spec = {
  tick_size: 0.001,
  tick_value_loss: 5,
  volume_min: 0.01,
  volume_step: 0.01,
  digits: 3,
};
describe("silver broker risk", () => {
  it("uses exactly the agreed 0.01 lot, not 0.04", () => {
    expect(SILVER_LOT).toBe(0.01);
    expect(silverSizing(1000, 0.2, spec)).toEqual({ lot: 0.01, riskUsd: 10 });
  });
  it("balance never blocks silver; risk from broker tick value", () => {
    expect(silverSizing(100, 0.301, spec)?.lot).toBe(0.01);
    expect(silverSizing(1000, 0.3, spec)?.riskUsd).toBe(15);
  });
  it("never guesses a missing contract or rounds volume up", () => {
    expect(silverSizing(1000, 0.1, null)).toBeNull();
    expect(silverSizing(1000, 0.1, { ...spec, volume_min: 0.1 })).toBeNull();
    expect(silverSizing(1000, 0.1, { ...spec, tick_value_loss: 0 })).toBeNull();
  });
  it("recognizes the owner's broker symbol and rejects indices", () => {
    expect(symbolOf("XAGUSD.INZO")).toBe("XAGUSD");
    expect(symbolOf("XAUUSD.INZO")).toBe("XAUUSD");
    expect(symbolOf("US100.INZO")).toBeNull();
  });
});
