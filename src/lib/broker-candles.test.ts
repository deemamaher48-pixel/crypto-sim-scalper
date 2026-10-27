import { describe, expect, it } from "vitest";
import { parseBrokerCandles } from "./broker-candles";

const bars = Array.from({ length: 30 }, (_, i) => [1000 + i * 60, 4000, 4001, 3999, 4000.5, 10]);
const now = 10_000_000;

describe("broker candles", () => {
  it("returns broker rows when fresh", () => {
    const r = parseBrokerCandles({ candles: { m1: bars }, candles_at: now - 30_000 }, "1m", now, 180_000);
    expect(r?.length).toBe(30);
    expect(r?.[0]?.close).toBe(4000.5);
  });
  it("refuses candles older than 3 minutes", () => {
    expect(parseBrokerCandles({ candles: { m1: bars }, candles_at: now - 200_000 }, "1m", now, 180_000)).toBeNull();
  });
  it("refuses when broker candles are missing", () => {
    expect(parseBrokerCandles({ balance: 600 }, "1m", now, 180_000)).toBeNull();
  });
});
