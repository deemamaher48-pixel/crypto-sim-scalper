import { describe, expect, it } from "vitest";
import { decideMomentum, MOMENTUM } from "./momentum";
import type { Bar } from "./htf";

const DAY = 20000 * 86400;
const LONDON = DAY + 8 * 3600;

/** Quiet M15 range around 2000, then one explosive bullish candle breaking the range high. */
function m15Burst(end: number, burst = true): Bar[] {
  const bars: Bar[] = [];
  for (let i = 0; i < 120; i++) {
    const mid = 2000 + Math.sin(i / 2) * 0.3;
    bars.push({ time: end - (121 - i) * 900, open: mid, high: mid + 1, low: mid - 1, close: mid + 0.1 });
  }
  bars.push(
    burst
      ? { time: end - 900, open: 2000.5, high: 2006.3, low: 2000.3, close: 2006 }
      : { time: end - 900, open: 2000, high: 2001, low: 1999, close: 2000.4 },
  );
  return bars;
}
const flatH4: Bar[] = Array.from({ length: 60 }, (_, i) => ({
  time: LONDON - (60 - i) * 14400, open: 2000, high: 2001, low: 1999, close: 2000,
}));
const base = (o: Partial<Parameters<typeof decideMomentum>[0]> = {}) => ({
  m15: m15Burst(LONDON), h4: flatH4, nowSec: LONDON, balance: 1000,
  tradesToday: 0, lossesToday: 0, symbol: "XAUUSD" as const, ...o,
});

describe("momentum breakout", () => {
  it("enters with the explosion after it breaks a liquidity level", () => {
    const d = decideMomentum(base());
    expect(d.reason).toBe("ok");
    expect(d.signal?.side).toBe("long");
    expect(d.signal?.lot).toBe(0.01);
  });
  it("stop sits at the middle of the breakout body, target at least 2R, risk ≤ 1%", () => {
    const s = decideMomentum(base()).signal!;
    expect(s.stop).toBeCloseTo(2003.25, 1);
    expect(Math.abs(s.target - s.entry)).toBeGreaterThanOrEqual(2 * s.slPts - 0.011);
    expect(s.riskUsd).toBeLessThanOrEqual(1000 * MOMENTUM.riskPct);
    expect(decideMomentum(base({ balance: 200 })).signal).toBeNull();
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
});
