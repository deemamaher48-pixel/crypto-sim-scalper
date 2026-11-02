import { describe, it, expect } from "vitest";
import { marketPhase } from "./market-clock";
import { openingRange, type Bar } from "./brain";

const t = (iso: string) => Date.parse(iso) / 1000;

describe("market clock", () => {
  it("NASDAQ opens 13:30 UTC in summer, 14:30 UTC in winter", () => {
    expect(marketPhase("US100", t("2026-07-15T13:40:00Z")).phase).toBe("open");
    expect(marketPhase("US100", t("2026-11-03T13:40:00Z")).phase).toBe("closed");
    expect(marketPhase("US100", t("2026-11-03T14:40:00Z")).phase).toBe("open");
    expect(marketPhase("US100", t("2026-11-03T15:30:00Z")).phase).toBe("session");
    expect(marketPhase("US100", t("2026-11-03T21:10:00Z")).phase).toBe("closed");
  });
  it("DAX opens 08:00 UTC in winter, closes 16:30 UTC", () => {
    expect(marketPhase("GER30", t("2026-11-03T08:10:00Z")).phase).toBe("open");
    expect(marketPhase("GER30", t("2026-11-03T07:50:00Z")).phase).toBe("closed");
    expect(marketPhase("GER30", t("2026-11-03T16:40:00Z")).phase).toBe("closed");
  });
  it("gold: Asia quiet, London open, overlap, daily break, weekend", () => {
    expect(marketPhase("XAUUSD", t("2026-11-03T03:00:00Z")).phase).toBe("asia");
    expect(marketPhase("XAUUSD", t("2026-11-03T08:20:00Z")).phase).toBe("open");
    expect(marketPhase("XAUUSD", t("2026-11-03T14:00:00Z")).phase).toBe("overlap");
    expect(marketPhase("XAUUSD", t("2026-11-03T22:30:00Z")).phase).toBe("closed");
    expect(marketPhase("XAUUSD", t("2026-11-07T12:00:00Z")).phase).toBe("closed");
  });
  it("open phase reports minutes since open and open time", () => {
    const p = marketPhase("US100", t("2026-11-03T14:50:30Z"));
    expect(p.minutesSinceOpen).toBe(20);
    expect(p.openSec).toBe(t("2026-11-03T14:30:00Z"));
  });
  it("opening range uses the first 15 bars", () => {
    const o = t("2026-11-03T14:30:00Z");
    const bars: Bar[] = Array.from({ length: 20 }, (_, i) => ({ time: o + i * 60, open: 100, high: i < 15 ? 101 + i * 0.1 : 200, low: 99, close: 100 }));
    expect(openingRange(bars, o)).toEqual({ hi: 102.4, lo: 99 });
  });
});
