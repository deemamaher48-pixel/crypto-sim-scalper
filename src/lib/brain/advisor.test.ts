import { describe, expect, it } from "vitest";
import { advisorPositions, hasConflict, netLots, stopReading } from "./advisor";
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
describe("advisor stop reading", () => {
  const base = { symbol: "XAUUSD", type: "BUY" as const, ticket: 3, volume: 0.02, price_open: 4000, price_current: 4004, sl: 3990, tp: 4040, profit: 8, comment: "brain scalp" };
  it("marks a stop at entry or better as secured", () => {
    expect(stopReading({ ...base, sl: 4000 })).toContain("مؤمّنة (شاندلير نشط)");
    expect(stopReading({ ...base, type: "SELL", sl: 3999, price_current: 3990, profit: 20 })).toContain("مؤمّنة (شاندلير نشط)");
  });
  it("shows what is left to +1R and the risk at the stop", () => {
    const t = stopReading(base);
    expect(t).toContain("باقي <code>6</code> (≈ <code>12.00$</code>)");
    expect(t).toContain("<code>4010</code>");
    expect(t).toContain("المخاطرة عند الستوب: <code>10</code> (≈ <code>20.00$</code>)");
  });
  it("flags a missing stop", () => {
    expect(stopReading({ ...base, sl: 0 })).toContain("بلا وقف خسارة");
  });
});
