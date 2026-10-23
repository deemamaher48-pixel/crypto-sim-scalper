import { test, expect } from "vitest";
import { htfGate } from "./htf-gate";

const bars = (dir: 1 | -1) => Array.from({ length: 240 }, (_, i) => { const c = 4000 + dir * i; return { high: c + 1, low: c - 1, close: c }; });

test("blocks buy when 1H and 4H are falling", () => {
  expect(htfGate(bars(-1), "long")).not.toBeNull();
  expect(htfGate(bars(-1), "short")).toBeNull();
});

test("blocks sell when 1H and 4H are rising", () => {
  expect(htfGate(bars(1), "short")).not.toBeNull();
  expect(htfGate(bars(1), "long")).toBeNull();
});

import { counterTrendGuard } from "./htf-gate";
test("blocks a counter-trend buy on falling 1H unless 5m RSI < 30 or firm 5m buy", () => {
  expect(counterTrendGuard(bars(-1), [], "long", 45, null)).not.toBeNull();
  expect(counterTrendGuard(bars(-1), [], "long", 28, null)).toBeNull();
  expect(counterTrendGuard(bars(-1), [], "long", 45, "long")).toBeNull();
});
test("never touches with-trend turbo trades", () => {
  expect(counterTrendGuard(bars(-1), [], "short", 20, null)).toBeNull();
});

import { bottomConfirmed } from "./htf-gate";
const m5 = (lows: number[], lastUp = true) => lows.map((l, i) => {
  const last = i === lows.length - 1;
  return { open: last ? l + 0.2 : l + 1, close: last ? (lastUp ? l + 2 : l + 0.1) : l + 0.5, high: l + 2.2, low: l };
});
test("double bottom that holds allows a counter-trend buy", () => {
  const lows = [...Array(10).fill(4010), 4000, 4010, ...Array(9).fill(4008), 4000.3];
  expect(bottomConfirmed(m5(lows), Array(22).fill(40), "long")).toBe("قاع مزدوج 5د صمد");
});
test("new low without divergence or turn is not a confirmed bottom", () => {
  const lows = [...Array(10).fill(4010), 4000, 4010, ...Array(9).fill(4008), 3995];
  expect(bottomConfirmed(m5(lows, false), Array(22).fill(40), "long")).toBeNull();
});
test("new low with higher RSI is a bullish divergence", () => {
  const lows = [...Array(10).fill(4010), 4000, 4010, ...Array(9).fill(4008), 3997];
  const r = Array(22).fill(40); r[10] = 25; r[21] = 35;
  expect(bottomConfirmed(m5(lows), r, "long")).toBe("دايفرجنس صاعد 5د");
});
