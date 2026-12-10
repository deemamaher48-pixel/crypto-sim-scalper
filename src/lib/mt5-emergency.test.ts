import { describe, expect, it } from "vitest";
import { deliverableInEmergency } from "./mt5-emergency";

describe("emergency stop delivery", () => {
  it("blocks entries during emergency stop", () => {
    expect(deliverableInEmergency("BUY", true)).toBe(false);
    expect(deliverableInEmergency("SELL", true)).toBe(false);
  });
  it("keeps protective actions during emergency stop", () => {
    for (const a of ["CLOSE", "CLOSE_PARTIAL", "BREAKEVEN", "SET_TP"]) expect(deliverableInEmergency(a, true)).toBe(true);
  });
  it("delivers everything when not stopped", () => {
    expect(deliverableInEmergency("BUY", false)).toBe(true);
  });
});
