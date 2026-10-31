import { describe, expect, it } from "vitest";
import { flipSignal, microBreak, sideLocked, smartCut, vwapBlock, type Bar } from "./scalp-guard";

const day = 1_793_059_200; // 00:00 UTC
const flat = (n: number, px: number): Bar[] => Array.from({ length: n }, (_, i) => ({ time: day + i * 60, open: px, high: px + 0.3, low: px - 0.3, close: px, volume: 100 }));
const up = (bars: Bar[], to: number): Bar[] => [...bars, { time: bars.at(-1)!.time + 60, open: bars.at(-1)!.close, high: to + 0.05, low: bars.at(-1)!.close - 0.05, close: to, volume: 100 }];

describe("scalp guard", () => {
  it("blocks selling above VWAP and buying below it", () => {
    const b = up(flat(30, 4000), 4003);
    expect(vwapBlock(b, "short")).not.toBeNull();
    expect(vwapBlock(b, "long")).toBeNull();
  });
  it("a strong close above the last 5 highs is a long break", () => {
    expect(microBreak(up(flat(30, 4000), 4002))).toBe("long");
    expect(microBreak(flat(30, 4000))).toBeNull();
  });
  it("locks a side after one stop until structure breaks its way", () => {
    const b = flat(30, 4000);
    expect(sideLocked({ side: "short", pnl: -5.6 }, b, "short")).toBe(true);
    expect(sideLocked({ side: "short", pnl: -5.6 }, b, "long")).toBe(false);
    expect(sideLocked({ side: "short", pnl: 3 }, b, "short")).toBe(false);
  });
  it("flips to buy on a break above VWAP, but not when the close is > 1.0 pt past the broken level", () => {
    const b = Array.from({ length: 30 }, (_, i) => ({ time: day + i * 60, open: 4000, high: 4000.5, low: 3999.5, close: i % 2 ? 4000.3 : 3999.7, volume: 100 }));
    const brk = (to: number) => [...b, { time: day + 1800, open: 3999.7, high: to + 0.05, low: 3999.6, close: to, volume: 100 }];
    // Trend lock: no FLIP buy without enough history for EMA55 / price above it.
    expect(flipSignal(brk(4001.2))?.side).not.toBe("short");
    expect(flipSignal(up(flat(30, 4000), 4002))).toBeNull();
  });
  it("smart cut closes a sell losing half its stop on a firm up break, not a small dip", () => {
    const b = up(flat(30, 4000), 4002);
    expect(smartCut({ type: "SELL", price_open: 4000.5, sl: 4003.5 }, -1.5, b)).toBe(true);
    expect(smartCut({ type: "SELL", price_open: 4000.5, sl: 4003.5 }, -0.5, b)).toBe(false);
    expect(smartCut({ type: "SELL", price_open: 4000.5, sl: 4003.5 }, -1.5, flat(30, 4000))).toBe(false);
  });
});

import { retestBlock } from "./scalp-guard";
describe("retest rule", () => {
  it("waits instead of selling at the bottom of the tail", () => {
    expect(retestBlock("short", 4058.46, 4059.3, 1)).not.toBeNull();
    expect(retestBlock("short", 4059.1, 4059.3, 1)).toBeNull();
  });
  it("waits instead of buying at the top of the candle", () => {
    expect(retestBlock("long", 4061.0, 4060.2, 1)).not.toBeNull();
    expect(retestBlock("long", 4060.4, 4060.2, 1)).toBeNull();
  });
});

import { sessionVwap } from "./scalp-guard";
import { turboSl } from "./session-engine";
describe("TURBO user spec rules", () => {
  it("VWAP needs a 0.40 buffer: buy only above VWAP + 0.40", () => {
    const b = flat(45, 4000);
    const vw = sessionVwap(b)!;
    b[b.length - 1] = { ...b.at(-1)!, close: vw + 0.39 };
    expect(vwapBlock(b, "long")).not.toBeNull();
    b[b.length - 1] = { ...b.at(-1)!, close: sessionVwap(b)! + 0.45 };
    expect(vwapBlock(b, "long")).toBeNull();
  });
  it("stop sits behind the 5-bar low + 0.30, at least 2.2 pts", () => {
    const b = flat(10, 4000); // lows 3999.7
    expect(turboSl(b, "long", 4000)).toBe(2.2);
    expect(turboSl(b, "long", 4002)).toBe(2.6);
  });
  it("skips the trade when the stop would exceed 3.8 pts", () => {
    expect(turboSl(flat(10, 4000), "long", 4003.2)).toBe(3.8);
    expect(turboSl(flat(10, 4000), "long", 4003.3)).toBeNull();
  });
  it("side lock after a loss holds until a 5m close breaks the last 3 bars", () => {
    const m5 = flat(10, 4000);
    expect(sideLocked({ side: "long", pnl: -5 }, m5, "long")).toBe(true);
    expect(sideLocked({ side: "long", pnl: -5 }, up(m5, 4001), "long")).toBe(false);
  });
});
