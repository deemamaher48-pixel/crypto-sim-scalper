import { describe, expect, it } from "vitest";
import { lotForSl, wickRejected, waveExhausted } from "./session-engine";
import { sideLocked } from "./scalp-guard";
import { manageDecision } from "./mt5-manager";
const bar = (o: number, h: number, l: number, c: number) => ({ time: 0, open: o, high: h, low: l, close: c, volume: 1 });
describe("turbo v3 rules", () => {
  it("stop 4.0-5.5 enters at 0.01", () => { expect(lotForSl(0.02, 4.5)).toBe(0.01); expect(lotForSl(0.02, 3.9)).toBe(0.02); });
  it("buy upper wick > 25% rejected", () => { expect(wickRejected(bar(100, 101, 99.9, 100.6), "long")).toBe(true); expect(wickRejected(bar(100, 100.85, 99.9, 100.8), "long")).toBe(false); });
  it("buy in top 20% of a 6-pt wave is exhausted", () => {
    const b = Array.from({ length: 15 }, (_, i) => bar(4000 + i * 0.4, 4000 + i * 0.4 + 0.3, 4000 + i * 0.4 - 0.3, 4000 + i * 0.4));
    expect(waveExhausted(b, "long", 4005.6)).toBe(true); expect(waveExhausted(b, "long", 4002)).toBe(false);
  });
  it("side lock lifts after 15 min when VWAP agrees", () => {
    const m1 = Array.from({ length: 50 }, (_, i) => bar(4000, 4000.2, 3999.8, i < 45 ? 4000 : 4001.5));
    const m5 = Array.from({ length: 5 }, () => bar(4000, 4001, 3999, 4000));
    expect(sideLocked({ side: "long", pnl: -5 }, m5, "long", 0, 14 * 60_000, m1)).toBe(true);
    expect(sideLocked({ side: "long", pnl: -5 }, m5, "long", 0, 15 * 60_000, m1)).toBe(false);
  });
  it("20 min open with +0.8 pts keeps the original stop (time-decay removed)", () => {
    const p = { ticket: 1, type: "BUY" as const, volume: 0.02, price_open: 4000, sl: 3997, tp: 4010.5, profit: 1.7 };
    expect(manageDecision(p, [], false, 1200).action).toBe("hold");
    expect(manageDecision(p, [], false, 1100).action).toBe("hold");
  });
});
