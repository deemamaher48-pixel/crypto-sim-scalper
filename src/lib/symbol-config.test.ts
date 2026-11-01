import { describe, expect, it } from "vitest";
import { getSymbolConfig, nasTimeBlock, symbolOf, symbolSl } from "@/lib/symbol-config";
import { lossCooldown } from "@/lib/mt5-entry-safety";
import { manageDecision } from "@/lib/mt5-manager";
import { parseBrokerCandles } from "@/lib/broker-candles";

const at = (h: number, m: number) => Date.UTC(2026, 10, 2, h, m);

describe("multi-symbol isolation", () => {
  it("maps broker names", () => {
    expect(symbolOf("US100.INZO")).toBe("US100");
    expect(symbolOf("XAUUSD.INZO")).toBe("XAUUSD");
  });
  it("NASDAQ trades only 12:00–20:00 UTC", () => {
    expect(nasTimeBlock(at(11, 59))).not.toBeNull();
    expect(nasTimeBlock(at(12, 0))).toBeNull();
    expect(nasTimeBlock(at(20, 0))).not.toBeNull();
  });
  it("NASDAQ skips the first 5 minutes after 13:30 UTC", () => {
    expect(nasTimeBlock(at(13, 32))).not.toBeNull();
    expect(nasTimeBlock(at(13, 35))).toBeNull();
  });
  it("NASDAQ stop is at least 25 points and skipped above 45", () => {
    const cfg = getSymbolConfig("US100");
    const bars = (low: number) => Array.from({ length: 5 }, () => ({ open: 20000, high: 20005, low, close: 20000 }));
    expect(symbolSl(bars(19995), "long", 20000, cfg)).toBe(25);
    expect(symbolSl(bars(19950), "long", 20000, cfg)).toBeNull();
  });
  it("gold stop stays 2.2–3.8", () => {
    const cfg = getSymbolConfig("XAUUSD");
    expect(cfg.turboSlMin).toBe(2.2);
    expect(cfg.turboSlMax).toBe(3.8);
  });
  it("a NASDAQ loss never cools down gold", () => {
    const o = [{ ticket: 1, strategy: "TURBO" as const, side: "long" as const, pnl: -4, observedAt: at(14, 0), symbol: "US100" as const }];
    expect(lossCooldown(o, "TURBO", "long", at(14, 5), "US100")).toBe(true);
    expect(lossCooldown(o, "TURBO", "long", at(14, 5), "XAUUSD")).toBe(false);
  });
  it("NASDAQ 0.01 secures at +32 points with entry +4", () => {
    const p = { ticket: 1, type: "BUY" as const, volume: 0.01, price_open: 20000, sl: 19960, tp: 20100, profit: 3 };
    const flat = Array.from({ length: 30 }, () => ({ open: 20000, high: 20001, low: 19999, close: 20000 }));
    expect(manageDecision(p, flat, false, 600, 32, { move: 31, cap: 32, beLock: 4, exitMin: 15 }).action).toBe("hold");
    expect(manageDecision(p, flat, false, 600, 32, { move: 32, cap: 32, beLock: 4, exitMin: 15 })).toMatchObject({ action: "BREAKEVEN", sl: 20004 });
  });
  it("NASDAQ candles are read from candles.nas only", () => {
    const rows = Array.from({ length: 25 }, (_, i) => [i, 1, 2, 0.5, 1.5, 1]);
    const payload = { candles_at: 1000, candles: { m1: rows, nas: { m1: rows.map((r) => [r[0], 20000, 20010, 19990, 20005, 1]) } } };
    expect(parseBrokerCandles(payload, "1m", 1000, 60_000, "US100")?.[0]?.close).toBe(20005);
    expect(parseBrokerCandles({ candles_at: 1000, candles: { m1: rows } }, "1m", 1000, 60_000, "US100")).toBeNull();
  });
});

import { daxTimeBlock, riskPositions } from "@/lib/symbol-config";
describe("DAX GER30", () => {
  const t = (h: number, m: number) => Date.UTC(2026, 10, 2, h, m);
  it("maps GER30 names and uses DAX stops", () => {
    expect(symbolOf("GER30.INZO")).toBe("GER30");
    const c = getSymbolConfig("GER30");
    expect([c.turboSlMin, c.turboSlMax, c.turboBeTrigger, c.turboTpMin, c.turboTpMax]).toEqual([20, 38, 28, 50, 95]);
  });
  it("trades 06:30–14:30 UTC except 07:00–07:05", () => {
    expect(daxTimeBlock(t(6, 29))).not.toBeNull();
    expect(daxTimeBlock(t(6, 30))).toBeNull();
    expect(daxTimeBlock(t(7, 2))).not.toBeNull();
    expect(daxTimeBlock(t(7, 5))).toBeNull();
    expect(daxTimeBlock(t(14, 30))).not.toBeNull();
  });
  it("account guard ignores break-even positions", () => {
    expect(riskPositions([{ type: "BUY", price_open: 100, sl: 98 }, { type: "SELL", price_open: 100, sl: 100 }, { type: "BUY", price_open: 100, sl: 101 }])).toBe(1);
  });
  it("reads DAX candles from candles.dax", () => {
    const rows = Array.from({ length: 25 }, (_, i) => [i, 19000, 19010, 18990, 19005, 1]);
    expect(parseBrokerCandles({ candles_at: 1000, candles: { m1: [], dax: { m1: rows } } }, "1m", 1000, 60_000, "GER30")?.[0]?.close).toBe(19005);
  });
});
