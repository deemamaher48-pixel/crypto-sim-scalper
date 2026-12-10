import { afterEach, describe, expect, it, vi } from "vitest";
import { newsTick } from "./news.server";
import { newsState } from "./news-protocol";

const fixture = vi.hoisted(() => {
  const at = Date.parse("2026-12-04T13:30:00Z") / 1000;
  const event = { at, title: "NFP" };
  return { at, event, now: (at + 190) * 1000 };
});
vi.mock("./news-calendar.server", () => ({ newsCalendar: async () => [fixture.event] }));
vi.mock("./news-protocol.server", () => ({
  currentNewsState: async () => newsState([fixture.event], fixture.now / 1000),
  newsEntryBlock: async () => null,
  botPositions: async () => [],
}));
vi.mock("./entry-policy.server", () => ({ withCoordinatedEntry: async (_db: unknown, _sym: unknown, _side: unknown, _started: unknown, publish: () => Promise<void>) => { await publish(); return true; } }));
vi.mock("@/lib/trading-session.server", () => ({ recordSessionDeals: async () => {} }));
vi.mock("@/lib/mt5-telegram.server", () => ({ notifyOwners: async () => {} }));
vi.mock("@/lib/broker-candles", () => ({ parseBrokerCandles: () => [
  ...Array.from({ length: 30 }, (_, i) => ({ time: fixture.at - (30 - i) * 60, open: 40, high: 40.02, low: 39.98, close: 40.004 })),
  { time: fixture.at, open: 40.01, high: 40.12, low: 40.008, close: 40.116 },
  { time: fixture.at + 60, open: 40.116, high: 40.12, low: 40.06, close: 40.08 },
  { time: fixture.at + 120, open: 40.024, high: 40.048, low: 40.02, close: 40.044 },
  { time: fixture.at + 180, open: 40.044, high: 40.05, low: 40.04, close: 40.045 },
] }));
afterEach(() => vi.useRealTimers());

function database(latestSpread: number) {
  const inserted: { table: string; row: Record<string, unknown> }[] = [];
  let statusReads = 0;
  const control = { nas_enabled: true, brain_mode: "live", trading_started_at: "2026-12-01T00:00:00Z", emergency_stop: false, gold_enabled: false, silver_enabled: true };
  const db = { from(table: string) {
    const q: any = {};
    for (const method of ["select", "eq", "gte", "is", "limit"]) q[method] = () => q;
    q.single = q.maybeSingle = () => q;
    q.insert = async (row: Record<string, unknown>) => { inserted.push({ table, row }); return { error: null }; };
    q.then = (resolve: (v: unknown) => unknown) => {
      let data: unknown = [];
      if (table === "mt5_control") data = control;
      if (table === "mt5_status") {
        statusReads++;
        data = { updated_at: new Date(fixture.now).toISOString(), payload: { connected: true, balance: 500, positions: [], candles_at: fixture.now, candles: {}, instruments: {
          XAGUSD: { tick_size: 0.001, tick_value_loss: 5, volume_min: 0.01, volume_step: 0.01, digits: 3, spread: statusReads === 1 ? 0.015 : latestSpread },
        } } };
      }
      return Promise.resolve({ data, error: null }).then(resolve);
    };
    return q;
  } };
  return { db, inserted };
}

describe("news fresh spread publication", () => {
  it.each([0.015, 0.04])("queues a silver news entry at broker spread %s", async spread => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(fixture.now);
    const { db, inserted } = database(spread);
    await newsTick(db);
    const command = inserted.find(x => x.table === "mt5_commands")?.row;
    expect(command).toMatchObject({ action: "BUY", symbol: "XAGUSD", lot: 0.02, status: "pending" });
    expect(command?.['comment']).toContain("brain mom news pts:");
  });
  it("blocks publication when fresh silver spread rises to 0.041", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(fixture.now);
    const { db, inserted } = database(0.041);
    await newsTick(db);
    expect(inserted).toHaveLength(0);
  });
});
