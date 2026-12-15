import { describe, expect, it } from "vitest";
import { hourlyBias, hourlyEntryBlock, unprotectedSameSide, unprotectedOppositeSwing } from "./entry-policy";
import { momentumTargetPts } from "./momentum";
import type { Bar } from "./htf";

const hourly: Bar[] = Array.from({ length: 6 }, (_, i) => ({
  time: i * 3600, open: 100, high: i === 5 ? 112 : 101, low: 99, close: i === 5 ? 111 : 100,
}));
const shift: Bar[] = Array.from({ length: 9 }, (_, i) => ({
  time: 18900 + i * 900, open: 96, high: 98, low: i === 3 ? 90 : 94, close: 96,
}));
shift[8] = { time: 26100, open: 96, high: 97, low: 88, close: 89 };

describe("closed hourly direction and M15 exception", () => {
  it("recognizes an hourly upside break without waiting for lagging fractals", () => {
    expect(hourlyBias(hourly)).toEqual({ side: "long", closeAt: 21600 });
    expect(hourlyEntryBlock(hourly, shift.slice(0, -1), "short")).not.toBeNull();
    expect(hourlyEntryBlock(hourly, shift, "long")).toBeNull();
  });
  it("a wick below a prior low does not permit a counter-hourly sell", () => {
    expect(hourlyEntryBlock(hourly, [...shift.slice(0, -1), { time: 26100, open: 96, high: 97, low: 88, close: 95 }], "short")).not.toBeNull();
  });
  it("permits a closed M15 MSS and retains it while the broken level stays unreclaimed", () => {
    expect(hourlyEntryBlock(hourly, shift, "short")).toBeNull();
    const next = { time: 27000, open: 89, high: 90, low: 87, close: 88 };
    expect(hourlyEntryBlock(hourly, [...shift, next], "short")).toBeNull();
    expect(hourlyEntryBlock(hourly, [...shift, { ...next, close: 96 }], "short")).not.toBeNull();
  });
  it("an MSS before the latest hourly break cannot override it", () => {
    const old = shift.map((b) => ({ ...b, time: b.time - 18000 }));
    expect(hourlyEntryBlock(hourly, old, "short")).not.toBeNull();
  });
  it("mirrors the same rules for buys against a descending hourly break", () => {
    const flip = (b: Bar): Bar => ({ ...b, open: 200 - b.open, high: 200 - b.low, low: 200 - b.high, close: 200 - b.close });
    expect(hourlyBias(hourly.map(flip))?.side).toBe("short");
    expect(hourlyEntryBlock(hourly.map(flip), shift.slice(0, -1).map(flip), "long")).not.toBeNull();
    expect(hourlyEntryBlock(hourly.map(flip), shift.map(flip), "long")).toBeNull();
  });
});

describe("same metal and side coordination", () => {
  const p = { symbol: "XAUUSD.INZO", side: "short" as const, entry: 3644.62, sl: 3652.8 };
  it("blocks a second sell until the first broker stop is secured", () => {
    expect(unprotectedSameSide([p], "XAUUSD", "short")).toBe(true);
    expect(unprotectedSameSide([{ ...p, sl: 3644.62 }], "XAUUSD", "short")).toBe(false);
    expect(unprotectedSameSide([{ ...p, sl: 3640 }], "XAUUSD", "short")).toBe(false);
  });
  it("does not block another metal or an opposite direction", () => {
    expect(unprotectedSameSide([p], "XAGUSD", "short")).toBe(false);
    expect(unprotectedSameSide([p], "XAUUSD", "long")).toBe(false);
  });
  it("a missing stop is not secured", () => {
    expect(unprotectedSameSide([{ ...p, sl: 0 }], "XAUUSD", "short")).toBe(true);
  });
});

describe("momentum target tick rounding", () => {
  it("turns the morning 55.04 distance into at most 4R, not a fixed dollar target", () => {
    expect(momentumTargetPts(8.18, 55.04, 0.01) * 0.01).toBeCloseTo(32.72, 8);
    expect(momentumTargetPts(8.18, 1, 0.01) * 0.01).toBeCloseTo(16.36, 8);
  });
  it("uses silver tick units and never rounds beyond 4R", () => {
    const pts = momentumTargetPts(0.111, 1, 0.001) * 0.001;
    expect(pts).toBeCloseTo(0.444, 8);
    expect(pts).toBeLessThanOrEqual(4 * 0.111 + 1e-9);
  });
});

describe("opposite unsecured swing", () => {
  const swing = { symbol: "XAUUSD.INZO", side: "short" as const, entry: 100, sl: 101, strategy: "swing" };
  it("blocks buying against an unsecured swing sell", () => {
    expect(unprotectedOppositeSwing([swing], "XAUUSD", "long")).toBe(true);
  });
  it("blocks selling against an unsecured swing buy", () => {
    expect(unprotectedOppositeSwing([{ ...swing, side: "long", sl: 99 }], "XAUUSD", "short")).toBe(true);
  });
  it("allows broker break-even and profit stops", () => {
    expect(unprotectedOppositeSwing([{ ...swing, sl: 100 }], "XAUUSD", "long")).toBe(false);
    expect(unprotectedOppositeSwing([{ ...swing, sl: 99 }], "XAUUSD", "long")).toBe(false);
  });
  it("does not block another metal, same side, or a non-swing position", () => {
    expect(unprotectedOppositeSwing([swing], "XAGUSD", "long")).toBe(false);
    expect(unprotectedOppositeSwing([swing], "XAUUSD", "short")).toBe(false);
    expect(unprotectedOppositeSwing([{ ...swing, strategy: "scalp" }], "XAUUSD", "long")).toBe(false);
  });
  it("a missing stop cannot secure a swing", () => {
    expect(unprotectedOppositeSwing([{ ...swing, sl: 0 }], "XAUUSD", "long")).toBe(true);
  });
});
