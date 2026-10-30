import { describe, expect, it } from "vitest";
import { isTurboHighVol, lotForSl, turboSl, turboSlWide } from "./session-engine";
import { manageDecision } from "./mt5-manager";
import { isSwingTsunami } from "./swing";

const bar = (o: number, h: number, l: number, c: number) => ({ open: o, high: h, low: l, close: c });
const calm = Array.from({ length: 40 }, (_, i) => bar(100 + i * 0.05, 100.4 + i * 0.05, 99.8 + i * 0.05, 100.1 + i * 0.05));
const wild = Array.from({ length: 40 }, (_, i) => bar(200 - i, 201 - i, 197 - i, 198 - i)); // ~4 pt ranges

describe("TURBO wick-proof stop", () => {
  it("high-vol only when 1m ATR10 ≥ 1.80", () => {
    expect(isTurboHighVol(calm)).toBe(false);
    expect(isTurboHighVol(wild)).toBe(true);
  });
  it("high-vol stop is clamped between 4.20 and 7.00 and forces 0.01", () => {
    const sl = turboSl(wild, "short", wild.at(-1)!.close)!;
    expect(sl).toBeGreaterThanOrEqual(4.2);
    expect(sl).toBeLessThanOrEqual(7.0);
    expect(turboSlWide(wild, "short", wild.at(-1)!.close)).toBe(true);
    expect(lotForSl(0.02, 4.2)).toBe(0.01);
  });
  it("wide stop moves to BE only at 1×SL, not at +2.5", () => {
    const p = { ticket: 1, type: "SELL" as const, volume: 0.01, price_open: 100, sl: 105, tp: 0, profit: 0 };
    expect(manageDecision({ ...p, profit: 3 }, [], false).action).toBe("hold");
    expect(manageDecision({ ...p, profit: 5 }, [], false).action).toBe("BREAKEVEN");
  });
});

describe("SWING tsunami", () => {
  it("calm market is not a tsunami; a steady crash is", () => {
    expect(isSwingTsunami(calm)).toBe(false);
    const crash = Array.from({ length: 60 }, (_, i) => bar(4000 - i * 6, 4001 - i * 6, 3992 - i * 6, 3993 - i * 6));
    expect(isSwingTsunami(crash)).toBe(true);
  });
});
