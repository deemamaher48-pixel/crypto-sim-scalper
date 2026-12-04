import { describe, expect, it } from "vitest";
import { activeEvent, decideNews, parseCalendar, type NewsEvent } from "./news";
import type { Bar } from "./htf";

const AT = 1_800_000_000 - (1_800_000_000 % 60);
const ev: NewsEvent = { at: AT, title: "Non-Farm Employment Change" };
// 30 quiet pre-news minutes: range 1999–2001.
const pre: Bar[] = Array.from({ length: 30 }, (_, i) => ({ time: AT - (30 - i) * 60, open: 2000, high: 2001, low: 1999, close: 2000.2 }));
const base = (post: Bar[], extra: Partial<Parameters<typeof decideNews>[0]> = {}) =>
  decideNews({ m1: [...pre, ...post], event: ev, nowSec: post.at(-1)!.time + 70, balance: 500, traded: false, symbol: "XAUUSD", spread: 0.3, ...extra });

describe("news engine", () => {
  it("reads only USD high-impact releases, merged by time", () => {
    const e = parseCalendar([
      { country: "USD", impact: "High", date: "2026-12-04T08:30:00-05:00", title: "NFP" },
      { country: "USD", impact: "High", date: "2026-12-04T08:30:00-05:00", title: "Unemployment" },
      { country: "EUR", impact: "High", date: "2026-12-04T09:00:00-05:00", title: "x" },
      { country: "USD", impact: "Low", date: "2026-12-04T10:00:00-05:00", title: "y" },
    ]);
    expect(e).toEqual([{ at: Date.parse("2026-12-04T13:30:00Z") / 1000, title: "NFP + Unemployment" }]);
    expect(activeEvent(e, e[0]!.at + 300)).not.toBeNull();
    expect(activeEvent(e, e[0]!.at + 700)).toBeNull();
  });
  it("never trades the first minute", () => {
    const d = decideNews({ m1: pre, event: ev, nowSec: AT + 30, balance: 500, traded: false, symbol: "XAUUSD" });
    expect(d.signal).toBeNull();
  });
  it("sweep of the pre-news high that closes back inside → sell", () => {
    const d = base([
      { time: AT, open: 2000, high: 2004, low: 1999.8, close: 2003.5 },
      { time: AT + 60, open: 2003.5, high: 2004.5, low: 2000.2, close: 2000.4 },
    ]);
    expect(d.signal?.side).toBe("short");
    expect(d.signal!.stop - d.signal!.entry).toBeCloseTo(10, 2);
    expect(d.signal!.entry - d.signal!.target).toBeGreaterThanOrEqual(20 - 1e-6);
  });
  it("clean breakout is not chased; entry only on the retest", () => {
    const burst = { time: AT, open: 2000.5, high: 2006, low: 2000.4, close: 2005.8 };
    expect(base([burst, { time: AT + 60, open: 2005.8, high: 2008, low: 2005.5, close: 2007.8 }]).signal).toBeNull();
    const d = base([burst, { time: AT + 60, open: 2001.2, high: 2002.4, low: 2001, close: 2002.2 }]);
    expect(d.signal?.side).toBe("long");
  });
  it("skips when the news wick is wider than the fixed stop", () => {
    const d = base([
      { time: AT, open: 2000, high: 2015, low: 1999.8, close: 2012 },
      { time: AT + 60, open: 2012, high: 2013, low: 2000.2, close: 2000.5 },
    ]);
    expect(d.signal).toBeNull();
  });
  it("one trade per event; wide spread waits", () => {
    const post = [
      { time: AT, open: 2000, high: 2004, low: 1999.8, close: 2003.5 },
      { time: AT + 60, open: 2003.5, high: 2004.5, low: 2000.2, close: 2000.4 },
    ];
    expect(base(post, { traded: true }).signal).toBeNull();
    expect(base(post, { spread: 1.5 }).signal).toBeNull();
  });
});
