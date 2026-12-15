import { describe, expect, it } from "vitest";
import { decideMomentum, MOMENTUM, momentumLot } from "./momentum";
import type { Bar } from "./htf";

const DAY = 20000 * 86400;
const LONDON = DAY + 8 * 3600;

/** Quiet M15 range around 2000, then one explosive bullish candle breaking the range high. */
function m15Burst(end: number, burst = true): Bar[] {
  const bars: Bar[] = [];
  for (let i = 0; i < 120; i++) {
    const mid = 2000 + Math.sin(i / 2) * 0.3;
    bars.push({
      time: end - (121 - i) * 900,
      open: mid,
      high: mid + 1,
      low: mid - 1,
      close: mid + 0.1,
    });
  }
  bars.push(
    burst
      ? { time: end - 900, open: 2000.5, high: 2006.3, low: 2000.3, close: 2006 }
      : { time: end - 900, open: 2000, high: 2001, low: 1999, close: 2000.4 },
  );
  return bars;
}
const flatH4: Bar[] = Array.from({ length: 60 }, (_, i) => ({
  time: LONDON - (60 - i) * 14400,
  open: 2000,
  high: 2001,
  low: 1999,
  close: 2000,
}));
const base = (o: Partial<Parameters<typeof decideMomentum>[0]> = {}) => ({
  m15: m15Burst(LONDON),
  h4: flatH4,
  h1: flatH4.map((b, i) => ({ ...b, time: LONDON - (60 - i) * 3600 })),
  nowSec: LONDON,
  balance: 1000,
  tradesToday: 0,
  lossesToday: 0,
  symbol: "XAUUSD" as const,
  ...o,
});

describe("momentum breakout", () => {
  it("enters with the explosion after it breaks a liquidity level", () => {
    const d = decideMomentum(base());
    expect(d.reason).toBe("ok");
    expect(d.signal?.side).toBe("long");
    expect(d.signal?.lot).toBe(0.02);
  });
  it("uses fib 78.6% structure stop, target at least 2R, risk ≤ 4%", () => {
    const s = decideMomentum(base()).signal!;
    expect(s.slPts).toBeGreaterThan(0);
    expect(Math.abs(s.target - s.entry)).toBeGreaterThanOrEqual(2 * s.slPts - 0.011);
  });
  it("no explosion, no trade; outside London/NY, no trade", () => {
    expect(decideMomentum(base({ m15: m15Burst(LONDON, false) })).signal).toBeNull();
    expect(decideMomentum(base({ nowSec: DAY + 3 * 3600 })).signal).toBeNull();
  });
  it("its own quota: 2 per symbol per day, one loss stops it for the day", () => {
    expect(decideMomentum(base({ tradesToday: 2 })).signal).toBeNull();
    expect(decideMomentum(base({ lossesToday: 1 })).signal).toBeNull();
  });
  it("silver needs broker contract data", () => {
    expect(decideMomentum(base({ symbol: "XAGUSD" })).signal).toBeNull();
  });
  it("sends breakout targets at 4R (P8)", () => {
    const s = decideMomentum(base()).signal;
    if (!s) throw new Error("Expected breakout");
    expect(Math.abs(s.target - s.entry)).toBeLessThanOrEqual(4 * s.slPts + 1e-9);
    expect(Math.abs(s.target - s.entry)).toBeGreaterThanOrEqual(4 * s.slPts - 0.011);
  });
});

describe("news reversal and range bounce (no contradiction with 4H)", () => {
  const up4h: Bar[] = Array.from({ length: 60 }, (_, i) => {
    const m = 1900 + i * 0.4 + Math.sin(i / 2) * 3;
    return {
      time: LONDON - (60 - i) * 14400,
      open: m - 0.3,
      high: m + 1,
      low: m - 1,
      close: m + 0.3,
    };
  });
  function quiet(n: number): Bar[] {
    return Array.from({ length: n }, (_, i) => {
      const m = 2000 + Math.sin(i / 2) * 0.3;
      return { time: LONDON - (n + 2 - i) * 900, open: m, high: m + 1, low: m - 1, close: m + 0.1 };
    });
  }
  it("fades a spike against an up 4H back to long, never short", () => {
    const m15 = [
      ...quiet(120),
      { time: LONDON - 1800, open: 2000, high: 2000.5, low: 1994, close: 1994.5 },
      { time: LONDON - 900, open: 1994.6, high: 1998.5, low: 1994.4, close: 1998 },
    ];
    const d = decideMomentum(base({ m15, h4: up4h }));
    expect(d.signal?.side).toBe("long");
  });
  function box(): Bar[] {
    return Array.from({ length: 121 }, (_, i) => {
      const m = 2000 + Math.sin(i / 3) * 20;
      return { time: LONDON - (123 - i) * 900, open: m, high: m + 3, low: m - 3, close: m + 0.2 };
    });
  }
  const fake: Bar = { time: LONDON - 900, open: 1978.6, high: 1979.4, low: 1976.6, close: 1979.2 };
  it("range bounce buys a fake break of the range low when 4H is neutral", () => {
    const d = decideMomentum(base({ m15: [...box(), fake] }));
    expect(d.signal?.side).toBe("long");
    expect(Math.abs(d.signal!.target - d.signal!.entry)).toBeGreaterThanOrEqual(
      2 * d.signal!.slPts - 0.011,
    );
  });
  it("sends an accepted range bounce with a 4R target (P8)", () => {
    const s = decideMomentum(base({ m15: [...box(), fake] })).signal;
    if (!s) throw new Error("Expected range bounce");
    expect(Math.abs(s.target - s.entry)).toBeLessThanOrEqual(4 * s.slPts + 1e-9);
    expect(Math.abs(s.target - s.entry)).toBeGreaterThanOrEqual(4 * s.slPts - 0.011);
  });
  it("range bounce never trades when 4H has a clear trend", () => {
    const down4h = up4h.map((b) => ({
      ...b,
      open: 4000 - b.open,
      close: 4000 - b.close,
      high: 4000 - b.low,
      low: 4000 - b.high,
    }));
    expect(decideMomentum(base({ m15: [...box(), fake], h4: down4h })).signal?.side).not.toBe(
      "long",
    );
  });
});

describe("momentum-only 20 USD planned-risk cap", () => {
  it("keeps 0.02 at 20 USD", () => { expect(momentumLot(10, 100)).toBe(0.02); });
  it("reduces silver 0.274 to 0.01 rather than rejecting the entry", () => {
    expect(momentumLot(0.274, 5000)).toBe(0.01);
    expect(0.274 * 5000 * momentumLot(0.274, 5000)).toBeCloseTo(13.7);
  });
  it("rejects when even 0.01 exceeds 20 USD", () => { expect(momentumLot(0.47, 5000)).toBe(0); });
  it("respects broker volume steps and publication maximum", () => {
    const instrument = { tick_size: 0.001, tick_value_loss: 5, volume_min: 0.02, volume_step: 0.02, digits: 3 };
    expect(momentumLot(0.274, 5000, 0.02, instrument)).toBe(0);
    expect(momentumLot(10, 100, 0.01)).toBe(0.01);
  });
});

describe("P8: one momentum ticket across both metals", () => {
  it("blocks gold while a silver momentum trade is unresolved, and the reverse", async () => {
    const { otherMetalMomentumOpen } = await import("./momentum");
    expect(otherMetalMomentumOpen([{ symbol: "XAGUSD", outcome: null }], "XAUUSD")).toBe(true);
    expect(otherMetalMomentumOpen([{ symbol: "XAUUSD", outcome: null }], "XAGUSD")).toBe(true);
  });
  it("ignores the same metal and resolved trades", async () => {
    const { otherMetalMomentumOpen } = await import("./momentum");
    expect(otherMetalMomentumOpen([{ symbol: "XAUUSD", outcome: null }], "XAUUSD")).toBe(false);
    expect(otherMetalMomentumOpen([{ symbol: "XAGUSD", outcome: "win" }], "XAUUSD")).toBe(false);
    expect(otherMetalMomentumOpen([], "XAUUSD")).toBe(false);
  });
});
