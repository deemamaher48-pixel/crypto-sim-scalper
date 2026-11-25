import { describe, expect, it } from "vitest";
import { goldLot, riskBrake, trend4h, fvgZones, htfTrail, HTF, type Bar } from "./htf";

const bar = (t: number, o: number, h: number, l: number, c: number): Bar => ({ time: t, open: o, high: h, low: l, close: c, volume: 1 });

describe("MT5 X DIAB v2 rules", () => {
  it("gold risks 1% (1000$, 5 pts -> 0.02)", () => { expect(goldLot(1000, 5)).toBe(0.02); });
  it("gold skips when even 0.01 risks over 1.5%", () => { expect(goldLot(300, 40)).toBe(0); });
  it("daily loss brake at 3%, weekly at 6%", () => {
    const base = { balance: 1000, lastTwoLossAt: null, nowSec: 0 };
    expect(riskBrake({ ...base, todayPnl: -30, weekPnl: -30 })).toBe("daily_loss");
    expect(riskBrake({ ...base, todayPnl: -29, weekPnl: -60 })).toBe("weekly_loss");
    expect(riskBrake({ ...base, todayPnl: -29, weekPnl: -59 })).toBeNull();
  });
  it("two losses wait for the next 4H candle", () => {
    const b = { balance: 1000, todayPnl: 0, weekPnl: 0, lastTwoLossAt: 14400 + 100 };
    expect(riskBrake({ ...b, nowSec: 14400 + 3000 })).toBe("two_losses_wait_4h");
    expect(riskBrake({ ...b, nowSec: 28800 })).toBeNull();
  });
  it("NASDAQ max risk 2% and min reward 2R", () => { expect(HTF.nasMaxRiskPct).toBe(0.02); expect(HTF.minRR).toBe(2); });
  it("no 4H trend on flat market", () => {
    expect(trend4h(Array.from({ length: 60 }, (_, i) => bar(i, 100, 101, 99, 100)))).toBeNull();
  });
  it("finds an unfilled bullish FVG", () => {
    const b = [bar(0, 100, 101, 99, 100.5), bar(1, 100.5, 104, 100.4, 103.8), bar(2, 103.8, 105, 102, 104.5), bar(3, 104.5, 105, 103, 104)];
    expect(fvgZones(b, "long")).toEqual([{ bottom: 101, top: 102 }]);
  });
  it("no trailing before +1.5R", () => {
    const h1 = [bar(0, 0, 0, 104, 0), bar(1, 0, 0, 105, 0), bar(2, 0, 0, 106, 0)];
    expect(htfTrail({ side: "long", entry: 100, slPts: 5, price: 107, curSl: 95, h1 })).toBeNull();
    expect(htfTrail({ side: "long", entry: 100, slPts: 5, price: 108, curSl: 95, h1 })).toBe(104);
  });
});
