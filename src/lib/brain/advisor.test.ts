import { describe, expect, it } from "vitest";
import { advisorPositions, hasConflict, netLots } from "./advisor";
const sell = { symbol: "XAUUSD", type: "SELL", ticket: 1, volume: 0.01, price_open: 3708.84, price_current: 3693, sl: 3746.19, tp: 3634.14, profit: 15.84, comment: "brain fvg" };
const buy = { ...sell, ticket: 2, type: "BUY", volume: 0.02, comment: "brain scalp" };
describe("read-only advisor exposure", () => {
  it("reports net long 0.01 for sell 0.01 plus buy 0.02", () => {
    expect(netLots(advisorPositions([sell, buy]))).toEqual({ XAUUSD: 0.01 });
  });
  it("detects opposite bot exposure on the same metal", () => {
    expect(hasConflict(advisorPositions([sell]), "XAUUSD", "BUY")).toBe(true);
    expect(hasConflict(advisorPositions([sell]), "XAUUSD", "SELL")).toBe(false);
    expect(hasConflict(advisorPositions([sell]), "XAGUSD", "BUY")).toBe(false);
  });
  it("ignores manual and invalid positions", () => {
    expect(advisorPositions([{ ...sell, comment: "manual" }, { ...buy, volume: -1 }])).toEqual([]);
  });
});
