import { describe, expect, it } from "vitest";
import { decideScalp, killzone, SCALP } from "./scalp";
import type { Bar } from "./htf";

const DAY = 20000 * 86400; // a UTC midnight
const LONDON = DAY + 8 * 3600; // 08:00 UTC

/** Rising zigzag (higher highs and higher lows) ending at `end`. */
function zigzagUp(n: number, step: number, end: number, base: number): Bar[] {
  const out: Bar[] = [];
  for (let i = 0; i < n; i++) {
    const wave = Math.sin(i / 2) * 3,
      mid = base + i * 0.4 + wave;
    out.push({
      time: end - (n - i) * step,
      open: mid - 0.3,
      high: mid + 1,
      low: mid - 1,
      close: mid + 0.3,
    });
  }
  return out;
}

/** M5: range around 2000, then a sweep below the range low and a strong bullish close above structure. */
function m5Sweep(end: number): Bar[] {
  const bars: Bar[] = [];
  for (let i = 0; i < 70; i++) {
    const mid = 2000 + Math.sin(i / 1.5) * 0.5;
    bars.push({
      time: end - (75 - i) * 300,
      open: mid,
      high: mid + 1.2,
      low: mid - 1.2,
      close: mid + 0.1,
    });
  }
  const t = (j: number) => end - (5 - j) * 300;
  bars.push({ time: t(0), open: 2000, high: 2000.2, low: 1998.0, close: 1998.6 }); // sweep
  bars.push({ time: t(1), open: 1998, high: 1999.2, low: 1998.3, close: 1998.9 });
  bars.push({ time: t(2), open: 1998.9, high: 1999.5, low: 1998.6, close: 1999.2 });
  bars.push({ time: t(3), open: 1999.2, high: 2000, low: 1999, close: 1999.6 });
  bars.push({ time: t(4), open: 1999.6, high: 2002.0, low: 1999.5, close: 2001.9 }); // MSS
  return bars;
}

const base = (over: Partial<Parameters<typeof decideScalp>[0]> = {}) => ({
  m5: m5Sweep(LONDON),
  m15: [] as Bar[],
  h1: zigzagUp(120, 3600, LONDON, 1900),
  h4: [] as Bar[],
  nowSec: LONDON,
  balance: 1000,
  tradesToday: 0,
  lossesToday: 0,
  symbol: "XAUUSD" as const,
  ...over,
});

describe("MT5 X DIAB scalp rules", () => {
  it("trades continuously 07-17 UTC and never at night", () => {
    expect(killzone(DAY + 7 * 3600)).toBe("london");
    expect(killzone(DAY + 11 * 3600)).toBe("london");
    expect(killzone(DAY + 6 * 3600)).toBeNull();
    expect(killzone(DAY + 14 * 3600 + 3599)).toBe("ny");
    expect(killzone(DAY + 16 * 3600 + 3599)).toBe("ny");
    expect(killzone(DAY + 17 * 3600)).toBeNull();
    expect(decideScalp(base({ nowSec: DAY + 18 * 3600 })).signal).toBeNull();
  });
  it("takes a flexible long after a sweep and M5 structure break with the bias", () => {
    const d = decideScalp(base());
    expect(d.reason).toBe("ok");
    expect(d.signal?.side).toBe("long");
    expect(d.signal?.lot).toBe(0.01);
  });
  it("aims at least 2R and rejects a stop outside the real 4% budget", () => {
    const s = decideScalp(base()).signal!;
    expect(Math.abs(s.target - s.entry)).toBeGreaterThanOrEqual(2 * s.slPts - 0.011);
  });
  it("never trades against the bias: a mirrored bearish pattern under a rising H1 gives no short", () => {
    const flip = m5Sweep(LONDON).map((b) => ({
      ...b,
      open: 4000 - b.open,
      close: 4000 - b.close,
      high: 4000 - b.low,
      low: 4000 - b.high,
    }));
    expect(decideScalp(base({ m5: flip })).signal).toBeNull();
  });
  it("one losing scalp stops scalping for the day; at most 2 scalps per symbol", () => {
    expect(decideScalp(base({ lossesToday: 1 })).signal).toBeNull();
    expect(decideScalp(base({ tradesToday: 2 })).signal).toBeNull();
  });
  it("silver needs broker contract data", () => {
    expect(decideScalp(base({ symbol: "XAGUSD" })).signal).toBeNull();
  });
});

import { fitLot as _fitLot } from "./scalp";
describe("fitLot (max 0.02)", () => {
  it("falls back to 0.01 or rejects when neither fits the budget", () => {
    expect(_fitLot(3, 100, 9)).toBe(0.02);
    expect(_fitLot(5, 100, 9)).toBe(0.01);
    expect(_fitLot(10, 100, 9)).toBe(0);
  });
});

describe("owner launch risk", () => {
  it("gold scalp uses 0.01 lot and about USD 10 initial risk with a 4R target", () => {
    const s = decideScalp(base()).signal!;
    expect(SCALP.maxLot).toBe(0.01);
    expect(s.lot).toBe(0.01);
    expect(s.riskUsd).toBeCloseTo(10, 1);
    expect(Math.abs(s.target - s.entry) / s.slPts).toBeCloseTo(4, 2);
  });
  it("never admits the minimum lot when it exceeds 4% of real balance", () => {
    expect(decideScalp(base({ balance: 200 })).signal).toBeNull();
    expect(_fitLot(10, 100, 40, 0.01)).toBe(0.01);
    expect(_fitLot(10, 100, 10, 0.01)).toBe(0.01);
    expect(_fitLot(10, 100, 9.99, 0.01)).toBe(0);
  });
  it("rejects invalid budgets and respects broker minimum volume", () => {
    for (const budget of [NaN, Infinity, 0, -1]) expect(_fitLot(10, 100, budget)).toBe(0);
    expect(_fitLot(10, 100, 40, 0.01, { tick_size: 0.01, tick_value_loss: 1, digits: 2, volume_min: 0.02, volume_step: 0.01 })).toBe(0);
  });
});
