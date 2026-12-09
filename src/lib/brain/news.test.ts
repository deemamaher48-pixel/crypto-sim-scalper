import { describe, expect, it } from "vitest";
import { activeEvent, decideNews, parseCalendar, newsSpreadAllowed, type NewsEvent } from "./news";
import type { Bar } from "./htf";

const AT = 1_800_000_000 - (1_800_000_000 % 60);
const ev: NewsEvent = { at: AT, title: "Non-Farm Employment Change" };
const pre: Bar[] = Array.from({ length: 30 }, (_, i) => ({ time: AT - (30 - i) * 60, open: 2000, high: 2001, low: 1999, close: 2000.2 }));
const burst: Bar = { time: AT, open: 2000.5, high: 2006, low: 2000.4, close: 2005.8 };
const pause: Bar = { time: AT + 60, open: 2005.8, high: 2006, low: 2003, close: 2004 };
const retest: Bar = { time: AT + 120, open: 2001.2, high: 2002.4, low: 2001, close: 2002.2 };
const base = (post: Bar[], extra: Partial<Parameters<typeof decideNews>[0]> = {}) => {
  const last = post.at(-1);
  if (!last) throw new Error("Missing post-news candle");
  return decideNews({ m1: [...pre, ...post], event: ev, nowSec: last.time + 70, balance: 500, traded: false, symbol: "XAUUSD", spread: 0.3, ...extra });
};

describe("news engine", () => {
  it("reads only USD high-impact releases, merged by time", () => {
    const e = parseCalendar([
      { country: "USD", impact: "High", date: "2026-12-04T08:30:00-05:00", title: "NFP" },
      { country: "USD", impact: "High", date: "2026-12-04T08:30:00-05:00", title: "Unemployment" },
      { country: "EUR", impact: "High", date: "2026-12-04T09:00:00-05:00", title: "x" },
      { country: "USD", impact: "Low", date: "2026-12-04T10:00:00-05:00", title: "y" },
    ]);
    expect(e).toEqual([{ at: Date.parse("2026-12-04T13:30:00Z") / 1000, title: "NFP + Unemployment" }]);
    const first = e[0];
    if (!first) throw new Error("Missing event");
    expect(activeEvent(e, first.at + 300)).not.toBeNull();
    expect(activeEvent(e, first.at + 700)).toBeNull();
  });
  it("blocks entry throughout the first 3 minutes", () => {
    expect(base([burst, pause, retest], { nowSec: AT + 179 }).signal).toBeNull();
    expect(base([burst, pause, retest], { nowSec: AT + 180 }).signal?.side).toBe("long");
  });
  it("ends news entries at minute 10", () => {
    expect(base([burst, pause, retest], { nowSec: AT + 600 }).signal).toBeNull();
  });
  it("requires a retest after a sweep reclaim, not the initial reversal alone", () => {
    const reclaim: Bar = { time: AT + 60, open: 2003.5, high: 2004.5, low: 2000.2, close: 2000.4 };
    const d = base([burst, reclaim, { time: AT + 120, open: 2000.8, high: 2001.1, low: 1999.9, close: 2000.1 }]);
    expect(d.signal?.side).toBe("short");
    const s = d.signal;
    if (!s) throw new Error(d.reason);
    expect(s.stop - s.entry).toBeCloseTo(10, 2);
    expect(s.entry - s.target).toBeGreaterThanOrEqual(20 - 1e-6);
    expect(base([burst, pause, { time: AT + 120, open: 2003.5, high: 2004.5, low: 2000.2, close: 2000.4 }]).signal).toBeNull();
  });
  it("does not chase a breakout; enters only after retest", () => {
    expect(base([burst, pause, { time: AT + 120, open: 2005.8, high: 2008, low: 2005.5, close: 2007.8 }]).signal).toBeNull();
    expect(base([burst, pause, retest]).signal?.side).toBe("long");
  });
  it("skips a sweep when its wick is beyond the fixed 10-point stop", () => {
    expect(base([
      { time: AT, open: 2000, high: 2015, low: 1999.8, close: 2012 },
      { time: AT + 60, open: 2012, high: 2013, low: 2000.2, close: 2000.5 },
      { time: AT + 120, open: 2000.8, high: 2001.1, low: 1999.9, close: 2000.1 },
    ]).signal).toBeNull();
  });
  it("one trade per event and metal", () => {
    expect(base([burst, pause, retest], { traded: true }).signal).toBeNull();
  });
  it("missing or abnormal spread blocks news entries", () => {
    for (const spread of [null, NaN, -1, 1.5]) expect(base([burst, pause, retest], { spread }).signal).toBeNull();
    expect(base([burst, pause, retest], { spread: 0.4 }).signal?.side).toBe("long");
    expect(base([burst, pause, retest], { spread: 0.401 }).signal).toBeNull();
  });
  it("targets 4R for a clean breakout", () => {
    const s = base([burst, pause, retest]).signal;
    if (!s) throw new Error("Missing breakout");
    expect((s.target - s.entry) / s.slPts).toBeCloseTo(4);
  });
  it("caps sweep targets at 2.5R", () => {
    const widePre = pre.map(b => ({ ...b, low: 1970 }));
    const reclaim = { time: AT + 60, open: 2000, high: 2004.5, low: 1999.9, close: 2000.4 };
    const d = base([burst, reclaim, { time: AT + 120, open: 2000.8, high: 2001.1, low: 1999.9, close: 2000.1 }], {
      m1: [...widePre, burst, reclaim, { time: AT + 120, open: 2000.8, high: 2001.1, low: 1999.9, close: 2000.1 }],
    });
    const s = d.signal;
    if (!s) throw new Error(d.reason);
    expect(s.kind).toBe("sweep");
    expect((s.entry - s.target) / s.slPts).toBeCloseTo(2.5);
  });
  it("rejects a breakout reclaimed by an intervening close", () => {
    expect(base([burst, { ...pause, close: 2000.5 }, retest]).signal).toBeNull();
  });
  it("uses the silver spread cap of 0.04", () => {
    const instrument = { tick_size: 0.001, tick_value_loss: 5, volume_min: 0.01, volume_step: 0.01, digits: 3 };
    const scaled = [...pre, burst, pause, retest].map(b => ({ time: b.time, open: b.open / 50, high: b.high / 50, low: b.low / 50, close: b.close / 50 }));
    expect(base([burst, pause, retest], { m1: scaled, symbol: "XAGUSD", instrument, spread: 0.04 }).signal?.side).toBe("long");
    expect(base([burst, pause, retest], { m1: scaled, symbol: "XAGUSD", instrument, spread: 0.041 }).signal).toBeNull();
  });
});
 describe("news publication spread policy", () => {
  it("accepts silver 0.015 and the 0.04 boundary, rejects 0.041", () => {
    expect(newsSpreadAllowed("XAGUSD", 0.015)).toBe(true);
    expect(newsSpreadAllowed("XAGUSD", 0.04)).toBe(true);
    expect(newsSpreadAllowed("XAGUSD", 0.041)).toBe(false);
  });
  it("retains gold 0.4 and rejects missing or invalid broker spread", () => {
    expect(newsSpreadAllowed("XAUUSD", 0.4)).toBe(true);
    expect(newsSpreadAllowed("XAUUSD", 0.401)).toBe(false);
    for (const spread of [undefined, null, NaN, -1]) expect(newsSpreadAllowed("XAGUSD", spread)).toBe(false);
  });
});
