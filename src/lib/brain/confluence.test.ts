import { describe, expect, it } from "vitest";
import { session, decideConfluence, CONF, keyLevels } from "./confluence";
import { HTF } from "./htf";
describe("SMC+ICT confluence rules", () => {
  it("Monday uses Friday UTC and excludes Sunday", () => {
    const time = (s: string) => Date.parse(s) / 1000;
    const bars = [
      { time: time("2026-12-04T12:00:00Z"), open: 100, high: 110, low: 90, close: 100 },
      { time: time("2026-12-06T23:00:00Z"), open: 100, high: 999, low: 1, close: 100 },
    ];
    expect(keyLevels(bars, time("2026-12-07T08:00:00Z")).prev).toEqual({ hi: 110, lo: 90 });
  });
  it("Tuesday still uses Monday UTC", () => {
    const time = Date.parse("2026-12-07T12:00:00Z") / 1000;
    expect(keyLevels([{ time, open: 100, high: 120, low: 80, close: 100 }], Date.parse("2026-12-08T08:00:00Z") / 1000).prev).toEqual({ hi: 120, lo: 80 });
  });
  it("London 07-11 and New York 12-17 UTC", () => {
    expect(session(8 * 3600)).toBe("london");
    expect(session(13 * 3600)).toBe("ny");
    expect(session(3 * 3600)).toBeNull();
  });
  it("up to 3 trades per day", () => {
    expect(HTF.maxPerDay).toBe(3);
    expect(
      decideConfluence({
        h4: [],
        h1: [],
        m15: [],
        nowSec: 0,
        balance: 1000,
        tradesToday: 3,
        stopped: [],
      }).signal,
    ).toBeNull();
  });
  it("needs score 5 and 2R", () => {
    expect(CONF.minScore).toBe(5);
    expect(HTF.minRR).toBe(2);
  });
});
