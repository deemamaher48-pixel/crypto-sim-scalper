import { describe, expect, it } from "vitest";
import { riskLot, scoreSignal, shadowOutcome, MIN_SCORE, marketRegime, type Bar } from "./brain";

const flat = (n: number, p = 100, r = 0.1): Bar[] => Array.from({ length: n }, (_, i) => ({ time: i * 60, open: p, high: p + r, low: p - r, close: p }));

describe("brain", () => {
  it("risk lot keeps loss at 1% of balance (gold 500$, 2.5 pts -> 0.02)", () => {
    expect(riskLot(500, 2.5, "XAUUSD")).toBe(0.02);
    expect(riskLot(300, 6, "XAUUSD")).toBe(0.01);
  });
  it("needs 3 of 5 score points", () => {
    expect(MIN_SCORE).toBe(3);
    expect(scoreSignal({ side: "long", regime: "range", h1Side: "long", nearLevel: true, firmCandle: true, sessionOk: false, spreadOk: false }).score).toBe(3);
  });
  it("dead market when candles are tiny", () => {
    expect(marketRegime(flat(40), flat(40), "XAUUSD")).toBe("dead");
  });
  it("shadow outcome: stop wins ties, target counts as win", () => {
    const b = (h: number, l: number): Bar => ({ time: 0, open: 100, high: h, low: l, close: 100 });
    expect(shadowOutcome({ side: "long", stop: 98, target: 105 }, [b(106, 97)])).toBe("loss");
    expect(shadowOutcome({ side: "long", stop: 98, target: 105 }, [b(101, 99), b(106, 99)])).toBe("win");
    expect(shadowOutcome({ side: "short", stop: 102, target: 95 }, [b(101, 99)])).toBe(null);
  });
});

import { describe as d2, it as i2, expect as e2 } from "vitest";
import { riskLot as rl, BRAIN as B } from "./brain";
d2("index lots", () => {
  i2("NASDAQ and DAX always 1 lot, stop max 25 pts", () => {
    e2(rl(500, 20, "US100")).toBe(1); e2(rl(500, 10, "GER30")).toBe(1);
    e2(B.US100.maxSl).toBe(25); e2(B.GER30.minSl).toBe(8);
  });
});

import { brainRunnerSl } from "./brain";
d2("v2 staged profit lock", () => {
  i2("nothing before +1.0R, then stop to entry", () => {
    e2(brainRunnerSl({ side: "long", entry: 100, slPts: 4, price: 103.9, curSl: 96 })).toBe(null);
    e2(brainRunnerSl({ side: "long", entry: 100, slPts: 4, price: 104.1, curSl: 96 })).toBe(100.2);
  });
  i2("from +1.5R locks at least +0.8R", () => {
    e2(brainRunnerSl({ side: "long", entry: 100, slPts: 4, price: 106.0, curSl: 100.2 })).toBe(103.2);
  });
  i2("trails 0.8R after, never loosens", () => {
    e2(brainRunnerSl({ side: "long", entry: 100, slPts: 4, price: 106.4, curSl: 100.2 })).toBe(103.2);
    e2(brainRunnerSl({ side: "short", entry: 20000, slPts: 20, price: 19960, curSl: 20020 })).toBe(19976);
    e2(brainRunnerSl({ side: "short", entry: 20000, slPts: 20, price: 19970, curSl: 19976 })).toBe(null);
  });
});

import { signalConfirm, sessionScenario } from "./brain";
describe("background confirmation (never blocks)", () => {
  const bars = (c: number) => Array.from({ length: 20 }, (_, i) => ({ time: 86400 + i * 60, open: 100, high: 101, low: 99, close: i === 19 ? c : 100 }));
  it("buy above VWAP in its session scenario with momentum = strong 3/3", () => {
    const r = signalConfirm({ sym: "XAUUSD", side: "long", type: "trend", m1: bars(105), nowSec: 86400 + 1200, phase: "overlap", phaseLabel: "تداخل", firm: true });
    expect(r.count).toBe(3); expect(r.level).toBe("قوية");
  });
  it("buy below VWAP counts less but still returns a level", () => {
    const r = signalConfirm({ sym: "XAUUSD", side: "long", type: "trend", m1: bars(95), nowSec: 86400 + 1200, phase: "asia", phaseLabel: "آسيا", firm: false });
    expect(r.count).toBe(0); expect(r.level).toBe("عادية");
  });
  it("gold scenarios: Asia ranges, London open sweeps", () => {
    expect(sessionScenario("XAUUSD", "asia", "")).toEqual(["range", "sweep"]);
    expect(sessionScenario("XAUUSD", "open", "افتتاح لندن")[0]).toBe("sweep");
  });
});
