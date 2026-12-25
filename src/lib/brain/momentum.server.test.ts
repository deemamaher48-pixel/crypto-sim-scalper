import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("@/lib/trading-session.server", () => ({ recordSessionDeals: vi.fn() }));
vi.mock("@/lib/mt5-entry-safety", () => ({ entryDataBlock: () => null }));
vi.mock("@/lib/mt5-telegram.server", () => ({ notifyOwners: vi.fn() }));
vi.mock("./stop-manager.server", () => ({ sendManagedStop: vi.fn() }));
vi.mock("./regime", () => ({ classifyRegime: () => null }));
vi.mock("./momentum", async (original) => ({ ...await original<object>(), decideMomentum: vi.fn(() => ({ signal: null, reason: "no setup", score: 0 })) }));
vi.mock("@/lib/broker-candles", () => ({ parseBrokerCandles: (_p: unknown, frame: string) => {
  const duration = ({ "1m": 60, "15m": 900, "1h": 3600, "4h": 14400 } as Record<string, number>)[frame] ?? 60;
  const now = Date.now() / 1000;
  return Array.from({ length: 80 }, (_, i) => ({ time: now - (79 - i) * duration, open: 100, high: 110, low: 99, close: 105 }));
} }));
import { momentumTick } from "./momentum.server";
import { decideMomentum } from "./momentum";
import { sendManagedStop } from "./stop-manager.server";

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-22T08:00:00Z")); vi.clearAllMocks(); });
afterEach(() => vi.useRealTimers());
function fake(open = false) {
  const signal = { id: "silver", strategy: "momentum", type: "breakout", execution_mode: "live", symbol: "XAGUSD", side: "long", entry: 100, stop: 99, sl_pts: 1, command_id: "entry", outcome: null, created_at: "2026-12-22T07:30:00Z" };
  const records: Record<string, any[]> = {
    mt5_control: [{ id: 1, momentum_enabled: true, brain_mode: "live", trading_started_at: "2026-12-15T00:00:00Z", gold_enabled: true, silver_enabled: true }],
    mt5_status: [{ id: 1, updated_at: new Date().toISOString(), payload: { connected: true, balance: 1000, positions: open ? [{ ticket: 123, symbol: "XAGUSD", price_open: 100, price_current: 105, sl: 99, type: "BUY" }] : [] } }],
    brain_signals: open ? [signal] : [],
    mt5_commands: open ? [{ id: "entry", status: "executed", result: { ticket: 123 } }] : [],
  };
  const inserts: any[] = [];
  const db = { from(table: string) {
    let single = false, patch: any;
    const filters: ((r: any) => boolean)[] = [];
    const q: any = {
      select: () => q, limit: () => q,
      single: () => { single = true; return q; }, maybeSingle: () => { single = true; return q; },
      eq: (k: string, v: unknown) => { filters.push(r => r[k] === v); return q; },
      neq: (k: string, v: unknown) => { filters.push(r => r[k] !== v); return q; },
      is: (k: string, v: unknown) => { filters.push(r => (r[k] ?? null) === v); return q; },
      gte: (k: string, v: string) => { filters.push(r => r[k] >= v); return q; },
      like: () => q,
      update: (v: unknown) => { patch = v; return q; },
      insert: (v: unknown) => { inserts.push(v); return q; },
      then: (resolve: (v: unknown) => unknown) => {
        const rows = (records[table] ?? []).filter(r => filters.every(f => f(r)));
        if (patch) rows.forEach(r => Object.assign(r, patch));
        return Promise.resolve({ data: single ? rows[0] ?? null : rows, error: null }).then(resolve);
      },
    };
    return q;
  } };
  return { db, records, inserts };
}
it("blocks new silver momentum before analysis or publication, leaving gold eligible", async () => {
  const { db, records, inserts } = fake();
  await momentumTick(db);
  expect(vi.mocked(decideMomentum).mock.calls.map(c => c[0].symbol)).toEqual(["XAUUSD"]);
  expect(inserts).toEqual([]);
  expect(records['mt5_control']?.[0].momentum_analysis_status).toContain("مومنتوم الفضة متوقف");
});
it("still manages an existing broker-confirmed silver momentum ticket", async () => {
  const { db, inserts } = fake(true);
  await momentumTick(db);
  expect(sendManagedStop).toHaveBeenCalledWith(db, expect.objectContaining({ ticket: 123, symbol: "XAGUSD", sl: expect.any(Number) }));
  expect(inserts).toEqual([]);
  expect(vi.mocked(decideMomentum).mock.calls.every(c => c[0].symbol !== "XAGUSD")).toBe(true);
});
