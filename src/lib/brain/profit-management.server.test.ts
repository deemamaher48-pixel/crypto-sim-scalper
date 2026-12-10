import { describe, expect, it, vi } from "vitest";
import { fibManage } from "./fib-live.server";
import { sendManagedStop } from "./stop-manager.server";

function database(pending = false) {
  const inserted: Record<string, unknown>[] = [];
  const chain: any = {};
  for (const method of ["select", "eq", "in", "gt"]) chain[method] = vi.fn(() => chain);
  chain.limit = vi.fn(async () => ({ data: pending ? [{ id: "queued" }] : [], error: null }));
  chain.insert = vi.fn(async (row: Record<string, unknown>) => { inserted.push(row); return { error: null }; });
  return { db: { from: vi.fn(() => chain) }, inserted };
}
describe("strategy management publication", () => {
  const a = { tag: "scalp" as const, sym: "XAUUSD", pos: { ticket: 123, sl: 90, tp: 120, volume: 0.02 }, side: "long" as const,
    entry: 100, slPts: 10, price: 118, bars: [{ time: 0, open: 100, low: 100, high: 118, close: 118 }], digits: 2 };
  it("scalp publishes one harvest stop at 117 without moving target 120", async () => {
    const { db, inserted } = database(); await fibManage(db, a);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({ action: "BREAKEVEN", ticket: 123, sl: 117 });
  });
  it("momentum does not extend the finish line once harvest triggers", async () => {
    const { db, inserted } = database(); await fibManage(db, { ...a, tag: "mom" });
    expect(inserted).toHaveLength(1);
    expect(inserted[0]?.['action']).toBe("BREAKEVEN");
  });
  it("does not duplicate a pending stop", async () => {
    const { db, inserted } = database(true); await sendManagedStop(db, { ticket: 123, symbol: "XAUUSD", sl: 117, comment: "brain protect" });
    expect(inserted).toHaveLength(0);
  });
  it("0.01 still secures entry at 1R", async () => {
    const { db, inserted } = database(); await fibManage(db, { ...a, price: 110, pos: { ...a.pos, volume: 0.01 } });
    expect(inserted[0]).toMatchObject({ action: "BREAKEVEN", sl: 100 });
  });
  const trailBars = Array.from({ length: 20 }, (_, time) => ({ time, open: 100, low: 95, high: 106, close: 105 }));
  it("scalp publishes no structure stop at +0.5R", async () => {
    const { db, inserted } = database();
    await fibManage(db, { ...a, price: 105, bars: trailBars });
    expect(inserted).toHaveLength(0);
  });
  it("momentum still publishes its structure stop at +0.5R", async () => {
    const { db, inserted } = database();
    await fibManage(db, { ...a, tag: "mom", price: 105, bars: trailBars });
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({ action: "BREAKEVEN", sl: 93.9 });
  });
  it("scalp publishes entry protection at exactly +1R", async () => {
    const { db, inserted } = database();
    await fibManage(db, { ...a, price: 110, bars: trailBars });
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({ action: "BREAKEVEN", sl: 100 });
  });
});
describe("news M1 trailing override", () => {
  const a = { tag: "mom" as const, trailStartR: 1, sym: "XAUUSD", pos: { ticket: 456, sl: 90, tp: 130, volume: 0.02 }, side: "long" as const,
    entry: 100, slPts: 10, bars: Array.from({ length: 20 }, (_, time) => ({ time, open: 100, low: 95, high: 106, close: 105 })), digits: 2 };
  it("publishes no news structure stop at +0.5R", async () => {
    const { db, inserted } = database(); await fibManage(db, { ...a, price: 105 });
    expect(inserted.filter(row => row['action'] === "BREAKEVEN")).toHaveLength(0);
  });
  it("publishes entry protection at +1R", async () => {
    const { db, inserted } = database(); await fibManage(db, { ...a, price: 110 });
    expect(inserted).toContainEqual(expect.objectContaining({ action: "BREAKEVEN", sl: 100 }));
  });
});
