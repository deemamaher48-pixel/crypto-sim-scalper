import { describe, expect, it } from "vitest";
import { classifyRegime, dailyFromH4, regimeVerdict } from "./regime";
import type { Bar } from "./htf";

const H = 3600;
function series(n: number, step: number, start: number, tf: number, t0 = 0): Bar[] {
  return Array.from({ length: n }, (_, i) => {
    const o = start + i * step;
    const c = o + step;
    return { time: t0 + i * tf, open: o, high: Math.max(o, c) + 0.5, low: Math.min(o, c) - 0.5, close: c };
  });
}

describe("regime", () => {
  it("builds daily bars from H4 by UTC day", () => {
    const d = dailyFromH4(series(12, 1, 100, 4 * H));
    expect(d).toHaveLength(2);
    expect(d[0]!.open).toBe(100);
    expect(d[0]!.close).toBe(106);
  });

  it("a strong rising day is trend up and would block counter sells", () => {
    const h4 = series(200, 2, 3000, 4 * H);
    const h1 = series(60, 0.5, 3398, H, h4.at(-1)!.time - 59 * H);
    const r = classifyRegime(h4, h1);
    expect(r).toMatchObject({ kind: "trend", side: "long" });
    expect(regimeVerdict(r, "short")).not.toBeNull();
    expect(regimeVerdict(r, "long")).toBeNull();
  });

  it("flat market is a range that allows both sides", () => {
    const h4: Bar[] = Array.from({ length: 200 }, (_, i) => {
      const o = 3000 + (i % 2 ? 3 : -3), c = 3000 + (i % 2 ? -3 : 3);
      return { time: i * 4 * H, open: o, high: 3005, low: 2995, close: c };
    });
    const h1: Bar[] = Array.from({ length: 60 }, (_, i) => ({
      time: h4.at(-1)!.time - (59 - i) * H, open: 3000, high: 3002, low: 2998, close: 3000 + (i % 2 ? 1 : -1),
    }));
    const r = classifyRegime(h4, h1);
    expect(r.kind).toBe("range");
    expect(regimeVerdict(r, "short")).toBeNull();
    expect(regimeVerdict(r, "long")).toBeNull();
  });

  it("a strong intraday rally inside a flat daily market is an upward breakout that flags sells", () => {
    const flat: Bar[] = Array.from({ length: 198 }, (_, i) => {
      const o = 3000 + (i % 2 ? 3 : -3), c = 3000 + (i % 2 ? -3 : 3);
      return { time: i * 4 * H, open: o, high: 3005, low: 2995, close: c };
    });
    const t = 198 * 4 * H;
    const h4 = [...flat, { time: t, open: 3000, high: 3006, low: 2999, close: 3005 }, { time: t + 4 * H, open: 3005, high: 3011, low: 3004, close: 3010 }];
    const h1: Bar[] = Array.from({ length: 60 }, (_, i) => ({ time: t + 8 * H - (59 - i) * H, open: 3005, high: 3006, low: 3004, close: 3005 }));
    const r = classifyRegime(h4, h1);
    expect(r).toMatchObject({ kind: "breakout", side: "long" });
    expect(regimeVerdict(r, "short")).not.toBeNull();
  });
});
