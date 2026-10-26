import { expect, test } from "vitest";
import { pullbackGate } from "./pullback";
import { confirmed } from "./reversal";

const flat = (n: number, c = 100) => Array.from({ length: n }, () => ({ open: c, high: c + 0.5, low: c - 0.5, close: c }));

test("waits when buy price is stretched above 1m EMA9", () => {
  expect(pullbackGate(flat(20), 102, "long")).not.toBeNull();
});
test("allows buy near EMA9", () => {
  expect(pullbackGate(flat(20), 100.3, "long")).toBeNull();
});
test("single firm 5m candle is not a reversal without a second-candle confirmation", () => {
  expect(confirmed([...flat(3), { open: 100, high: 103, low: 99.8, close: 102.8 }])).toBeNull();
});
test("second candle holding above the signal midpoint confirms", () => {
  const sig = { open: 100, high: 103, low: 99.8, close: 102.8 };
  expect(confirmed([...flat(3), sig, { open: 102.8, high: 103.2, low: 102, close: 102.5 }])).toBe("long");
});
