import { describe, expect, it } from "vitest";
import {
  shadowOutcome,
  goldLot,
  riskBrake,
  trend4h,
  fvgZones,
  htfTrail,
  htfBreakEven,
  htfPartialLot,
  findBos,
  decide1h,
  HTF,
  type Bar,
} from "./htf";

const bar = (t: number, o: number, h: number, l: number, c: number): Bar => ({
  time: t,
  open: o,
  high: h,
  low: l,
  close: c,
  volume: 1,
});

describe("MT5 X DIAB v2 rules", () => {
  it("gold risks 1.5% (1000$, 5 pts -> 0.03)", () => {
    expect(HTF.riskPct).toBe(0.015);
    expect(goldLot(1000, 5)).toBe(0.03);
  });
  it("small balance still gets the minimum 0.01 lot", () => {
    expect(goldLot(300, 40)).toBe(0.01);
  });
  it("550.21 with 10 pts stop uses minimum lot", () => {
    expect(goldLot(550.21, 10)).toBe(0.01);
  });
  it("daily losses at and above the former 3% threshold do not stop entries", () => {
    const base = { balance: 353.26, lastTwoLossAt: null, nowSec: 0 };
    expect(riskBrake({ ...base, todayPnl: -353.26 * 0.03, weekPnl: -10.60 })).toBeNull();
    expect(riskBrake({ ...base, todayPnl: -23.85, weekPnl: -13.82 })).toBeNull();
  });
  it("weekly loss brake remains at 6%", () => {
    const base = { balance: 1000, lastTwoLossAt: null, nowSec: 0 };
    expect(riskBrake({ ...base, todayPnl: -29, weekPnl: -60 })).toBe("weekly_loss");
    expect(riskBrake({ ...base, todayPnl: -29, weekPnl: -59 })).toBeNull();
  });
  it("two losses wait for the next 4H candle", () => {
    const b = { balance: 1000, todayPnl: 0, weekPnl: 0, lastTwoLossAt: 14400 + 100 };
    expect(riskBrake({ ...b, nowSec: 14400 + 3000 })).toBe("two_losses_wait_4h");
    expect(riskBrake({ ...b, nowSec: 28800 })).toBeNull();
  });
  it("min reward 2R", () => {
    expect(HTF.minRR).toBe(2);
  });
  it("no 4H trend on flat market", () => {
    expect(trend4h(Array.from({ length: 60 }, (_, i) => bar(i, 100, 101, 99, 100)))).toBeNull();
  });
  it("finds an unfilled bullish FVG", () => {
    const b = [
      bar(0, 100, 101, 99, 100.5),
      bar(1, 100.5, 104, 100.4, 103.8),
      bar(2, 103.8, 105, 102, 104.5),
      bar(3, 104.5, 105, 103, 104),
    ];
    expect(fvgZones(b, "long")).toEqual([{ bottom: 101, top: 102 }]);
  });
  it("no trailing before +1.5R", () => {
    const h1 = [bar(0, 0, 0, 104, 0), bar(1, 0, 0, 105, 0), bar(2, 0, 0, 106, 0)];
    expect(htfTrail({ side: "long", entry: 100, slPts: 5, price: 107, curSl: 95, h1 })).toBeNull();
    expect(htfTrail({ side: "long", entry: 100, slPts: 5, price: 108, curSl: 95, h1 })).toBe(104);
  });

  it("no entry when there is no 4H trend (never trades against or without trend)", () => {
    const flat = Array.from({ length: 150 }, (_, i) => bar(i, 100, 101, 99, 100));
    expect(decide1h({ h4: flat, h1: flat, balance: 1000, spread: null }).signal).toBeNull();
  });
  it("detects a bearish break of structure below the last swing low", () => {
    const p = [100, 99, 97, 99, 100, 101, 100, 99, 98, 96];
    const h1 = p.map((c, i) => bar(i, c + 0.5, c + 1, c - 0.5, c));
    expect(findBos(h1.concat([bar(10, 96, 96.5, 95, 95.5)]), "short")).toMatchObject({
      i: 9,
      level: 96.5,
    });
  });
  it("stop moves to break-even at +1R, only once", () => {
    expect(htfBreakEven({ side: "short", entry: 100, slPts: 5, price: 96, curSl: 105 })).toBeNull();
    expect(htfBreakEven({ side: "short", entry: 100, slPts: 5, price: 95, curSl: 105 })).toBe(100);
    expect(htfBreakEven({ side: "short", entry: 100, slPts: 5, price: 94, curSl: 100 })).toBeNull();
  });
  it("closes half at +1R, never before it", () => {
    expect(
      htfPartialLot({ side: "long", entry: 100, slPts: 5, price: 104.99, volume: 0.04 }),
    ).toBeNull();
    expect(htfPartialLot({ side: "long", entry: 100, slPts: 5, price: 105, volume: 0.04 })).toBe(
      0.02,
    );
    expect(htfPartialLot({ side: "short", entry: 100, slPts: 5, price: 95, volume: 0.03 })).toBe(
      0.01,
    );
  });
  it("keeps at least 0.01 lot running after the partial", () => {
    expect(
      htfPartialLot({ side: "long", entry: 100, slPts: 5, price: 105, volume: 0.01 }),
    ).toBeNull();
    expect(htfPartialLot({ side: "long", entry: 100, slPts: 5, price: 105, volume: 0.02 })).toBe(
      0.01,
    );
  });
  it("watch result: stop wins ties, target counts as win", () => {
    expect(
      shadowOutcome({ side: "long", stop: 98, target: 105 }, [bar(0, 100, 106, 97, 100)]),
    ).toBe("loss");
    expect(
      shadowOutcome({ side: "long", stop: 98, target: 105 }, [
        bar(0, 100, 101, 99, 100),
        bar(1, 100, 106, 99, 100),
      ]),
    ).toBe("win");
  });
});

import { outcomeOfPnl as oop } from "./htf";
describe("secured trades", () => {
  it("treats the reported scalp stop and broker total as secured within 2 dollars", () => {
    expect(oop(-1.08)).toBe("closed");
    expect(oop(-1.24)).toBe("closed");
    expect(oop(-2)).toBe("closed");
    expect(oop(2)).toBe("closed");
    expect(oop(-2.01)).toBe("loss");
    expect(oop(2.01)).toBe("win");
  });
  it("a breakeven close is neither a loss nor a win", () => {
    expect(oop(-0.4)).toBe("closed");
    expect(oop(0.6)).toBe("closed");
    expect(oop(-6.45)).toBe("loss");
    expect(oop(9)).toBe("win");
  });
});
