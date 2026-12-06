import { describe, expect, it } from "vitest";
import { candleWatchdogState } from "./candle-watchdog";

const check = (date: string, age = 240_000, connected = true) => {
  const now = Date.parse(date);
  return candleWatchdogState({ connected, candles_at: now - age }, now);
};

describe("candle outage alerts, without changing entry safety", () => {
  it("silences stale candles on Saturday", () => {
    expect(check("2026-12-05T12:00:00Z")).toBeNull();
  });
  it("silences Sunday before winter reopening", () => {
    expect(check("2026-12-06T21:59:59Z")).toBeNull();
  });
  it("resumes winter Sunday monitoring at 22 UTC", () => {
    expect(check("2026-12-06T22:00:00Z")).toBe(true);
  });
  it("resumes summer Sunday monitoring at 21 UTC", () => {
    expect(check("2026-07-05T20:59:59Z")).toBeNull();
    expect(check("2026-07-05T21:00:00Z")).toBe(true);
  });
  it("silences Friday only after the New York close", () => {
    expect(check("2026-12-04T21:59:59Z")).toBe(true);
    expect(check("2026-12-04T22:00:00Z")).toBeNull();
  });
  it("still detects stale candles while the market is open", () => {
    expect(check("2026-12-07T10:00:00Z")).toBe(true);
  });
  it("requires fresh connected candles for recovery", () => {
    expect(check("2026-12-07T10:00:00Z", 1_000)).toBe(false);
    expect(check("2026-12-07T10:00:00Z", 1_000, false)).toBeNull();
    expect(candleWatchdogState({}, Date.parse("2026-12-07T10:00:00Z"))).toBeNull();
  });
  it("does not announce a recovery merely because the weekend began", () => {
    expect(check("2026-12-05T12:00:00Z", 1_000)).toBeNull();
  });
  it("treats missing or future candle timestamps as stale when connected", () => {
    const now = Date.parse("2026-12-07T10:00:00Z");
    expect(candleWatchdogState({ connected: true }, now)).toBe(true);
    expect(candleWatchdogState({ connected: true, candles_at: now + 1_000 }, now)).toBe(true);
  });
});