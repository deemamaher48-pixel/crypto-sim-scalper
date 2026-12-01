import { describe, expect, it } from "vitest";
import { basketTake, type BasketPos } from "./basket";

const p = (o: Partial<BasketPos>): BasketPos => ({
  ticket: 1, symbol: "XAUUSD", side: "short", volume: 0.02, profit: 16, entry: 3644.6, strategy: "scalp", ...o,
});

describe("basketTake", () => {
  it("fires when scalp + momentum on the same side reach +30$ together", () => {
    const g = basketTake([p({ ticket: 1 }), p({ ticket: 2, strategy: "momentum", profit: 14 })]);
    expect(g).toHaveLength(1);
  });
  it("does not fire below +30$", () => {
    expect(basketTake([p({}), p({ ticket: 2, strategy: "momentum", profit: 13.9 })])).toEqual([]);
  });
  it("never touches a single trade, even with big profit", () => {
    expect(basketTake([p({ profit: 80 })])).toEqual([]);
  });
  it("ignores opposite sides, other metals and already-halved lots", () => {
    expect(basketTake([p({}), p({ ticket: 2, strategy: "momentum", side: "long", profit: 20 })])).toEqual([]);
    expect(basketTake([p({}), p({ ticket: 2, strategy: "momentum", symbol: "XAGUSD", profit: 20 })])).toEqual([]);
    expect(basketTake([p({ volume: 0.01 }), p({ ticket: 2, strategy: "momentum", profit: 20 })])).toEqual([]);
  });
});
