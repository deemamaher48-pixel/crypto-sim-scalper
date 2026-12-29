import { beforeEach, describe, expect, it, vi } from "vitest";
import { withCoordinatedEntry } from "./entry-policy.server";
import { newsEntryBlock } from "./news-protocol.server";
vi.mock("./news-protocol.server", () => ({ newsEntryBlock: vi.fn(async () => null) }));
beforeEach(() => vi.mocked(newsEntryBlock).mockResolvedValue(null));

const START = "2026-12-01T00:00:00Z";
function database() {
  const now = Date.now();
  const rows: Record<string, any[]> = {
    mt5_status: [{ id: 1, updated_at: new Date(now).toISOString(), payload: {
      connected: true, candles_at: now, candles: {}, positions: [],
    } }],
    brain_signals: [], mt5_commands: [], mt5_trade_pnl: [], mt5_rate_limits: [],
  };
  const db = { from(table: string) {
    const filters: ((r: any) => boolean)[] = [];
    let op = "select", single = false, values: any;
    const run = () => {
      const list = rows[table];
      if (!list) throw new Error(`Unexpected table ${table}`);
      if (op === "insert") {
        if (table === "mt5_rate_limits" && list.some((r) => r.bucket === values.bucket))
          return { data: null, error: { code: "23505" } };
        list.push(values);
        return { data: null, error: null };
      }
      const result = list.filter((r) => filters.every((f) => f(r)));
      if (op === "delete") rows[table] = list.filter((r) => !result.includes(r));
      return { data: single ? result[0] ?? null : result, error: null };
    };
    const q: any = {
      select() { return q; }, limit() { return q; },
      eq(k: string, v: unknown) { filters.push((r) => r[k] === v); return q; },
      is(k: string, v: unknown) { filters.push((r) => r[k] === v); return q; },
      gte(k: string, v: string) { filters.push((r) => r[k] >= v); return q; },
      lt(k: string, v: string) { filters.push((r) => r[k] < v); return q; },
      in(k: string, vs: unknown[]) { filters.push((r) => vs.includes(r[k])); return q; },
      maybeSingle() { single = true; return q; },
      insert(v: any) { op = "insert"; values = v; return q; },
      delete() { op = "delete"; return q; },
      then(resolve: (v: any) => unknown, reject: (e: unknown) => unknown) { return Promise.resolve().then(run).then(resolve, reject); },
    };
    return q;
  } };
  const position = (sl: number) => {
    rows['brain_signals']?.push({ symbol: "XAUUSD", side: "short", execution_mode: "live", created_at: START, outcome: null, command_id: "first" });
    rows['mt5_commands']?.push({ id: "first", status: "executed", result: { ticket: 1 } });
    const status = rows['mt5_status']?.[0];
    if (!status) throw new Error("Missing snapshot");
    status.payload.positions.push({ ticket: 1, symbol: "XAUUSD.INZO", price_open: 100, sl });
  };
  return { db, rows, position };
}

describe("durable cross-strategy admission", () => {
  it("rechecks the news gate inside the lease before publication", async () => {
    const { db, rows } = database();
    vi.mocked(newsEntryBlock).mockResolvedValue("حماية الأخبار");
    const publish = vi.fn(async () => {});
    await expect(withCoordinatedEntry(db, "XAUUSD", "long", START, publish)).rejects.toThrow("حماية الأخبار");
    expect(publish).not.toHaveBeenCalled();
    expect(rows['mt5_rate_limits']).toHaveLength(0);
  });
  it("concurrent strategies cannot both publish an unprotected same-side entry", async () => {
    const { db, rows } = database();
    let published = 0;
    const publish = async () => {
      published++;
      rows['brain_signals']?.push({ symbol: "XAUUSD", side: "short", execution_mode: "live", created_at: START, outcome: null, command_id: "new" });
      rows['mt5_commands']?.push({ id: "new", status: "pending" });
    };
    await Promise.all([withCoordinatedEntry(db, "XAUUSD", "short", START, publish), withCoordinatedEntry(db, "XAUUSD", "short", START, publish)]);
    expect(published).toBe(1);
    expect(await withCoordinatedEntry(db, "XAUUSD", "short", START, publish)).toBe(false);
    expect(rows['mt5_rate_limits']).toHaveLength(0);
  });
  it("a broker-secured first trade permits immediate admission without a 120-second choke", async () => {
    const { db, position } = database(); position(100);
    let published = 0;
    const publish = async () => { published++; };
    expect(await withCoordinatedEntry(db, "XAUUSD", "short", START, publish)).toBe(true);
    expect(await withCoordinatedEntry(db, "XAUUSD", "short", START, publish)).toBe(true);
    expect(published).toBe(2);
  });
  it("queued BE is not enough: the broker stop must actually be at entry", async () => {
    const { db, position } = database(); position(101);
    let published = false;
    expect(await withCoordinatedEntry(db, "XAUUSD", "short", START, async () => { published = true; })).toBe(false);
    expect(published).toBe(false);
  });
  it("ignores a manual ticket that has no bot entry command", async () => {
    const { db, rows } = database();
    const status = rows['mt5_status']?.[0];
    if (!status) throw new Error("Missing snapshot");
    status.payload.positions.push({ ticket: 999, symbol: "XAUUSD.INZO", price_open: 100, sl: 101 });
    expect(await withCoordinatedEntry(db, "XAUUSD", "short", START, async () => {})).toBe(true);
  });
  it("releases its lease even when publication fails", async () => {
    const { db, rows } = database();
    await expect(withCoordinatedEntry(db, "XAUUSD", "short", START, async () => { throw new Error("Queue unavailable"); })).rejects.toThrow("Queue unavailable");
    expect(rows['mt5_rate_limits']).toHaveLength(0);
  });
});

describe("one bot direction per metal", () => {
  const strategies = ["swing", "momentum", "scalp"];
  it.each(strategies)("an open %s blocks the opposite side, even secured in profit", async (strategy) => {
    for (const sl of [101, 100, 95]) {
      const { db, rows, position } = database(); position(sl);
      rows['brain_signals']![0].strategy = strategy;
      const publish = vi.fn(async () => {}), blocked = vi.fn();
      expect(await withCoordinatedEntry(db, "XAUUSD", "long", START, publish, false, blocked)).toBe(false);
      expect(publish).not.toHaveBeenCalled();
      expect(blocked).toHaveBeenCalledWith("opposite_position_open");
    }
  });
  it.each(["pending", "leased", "unknown"])("a %s opposite order blocks before MT5 confirms it", async (state) => {
    const { db, rows } = database();
    rows['brain_signals']!.push({ symbol: "XAUUSD", side: "short", strategy: "momentum", execution_mode: "live", created_at: START, outcome: null, command_id: "first" });
    rows['mt5_commands']!.push({ id: "first", status: state });
    const publish = vi.fn(async () => {});
    expect(await withCoordinatedEntry(db, "XAUUSD", "long", START, publish)).toBe(false);
    expect(publish).not.toHaveBeenCalled();
  });
  it("reopens the opposite side only after the broker ledger confirms the close", async () => {
    const { db, rows, position } = database(); position(95);
    rows['mt5_status']![0].payload.positions = [];
    expect(await withCoordinatedEntry(db, "XAUUSD", "long", START, async () => {})).toBe(false);
    rows['mt5_trade_pnl']!.push({ session_started_at: START, ticket: 1 });
    expect(await withCoordinatedEntry(db, "XAUUSD", "long", START, async () => {})).toBe(true);
  });
  it("ignores an opposite manual ticket, the other metal, and an open position for news", async () => {
    const manual = database();
    manual.rows['mt5_status']![0].payload.positions.push({ ticket: 999, symbol: "XAUUSD.INZO", type: "SELL", price_open: 100, sl: 101 });
    expect(await withCoordinatedEntry(manual.db, "XAUUSD", "long", START, async () => {})).toBe(true);
    const { db, position } = database(); position(101);
    expect(await withCoordinatedEntry(db, "XAGUSD", "long", START, async () => {})).toBe(true);
    expect(await withCoordinatedEntry(db, "XAUUSD", "long", START, async () => {}, true)).toBe(true);
  });
  it("serializes opposite-side publications on one metal without a timed cooldown", async () => {
    const { db } = database();
    const publish = vi.fn(async () => {});
    const results = await Promise.all([
      withCoordinatedEntry(db, "XAUUSD", "short", START, publish),
      withCoordinatedEntry(db, "XAUUSD", "long", START, publish),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(publish).toHaveBeenCalledTimes(1);
  });
});


describe("P8 observational entry hooks", () => {
  it("records only the exact same-side predicate, and failed observation cannot publish", async () => {
    const { db, position } = database(); position(101);
    const publish = vi.fn(async () => {});
    const observe = vi.fn(async () => { throw new Error("observation offline"); });
    expect(await withCoordinatedEntry(db, "XAUUSD", "short", START, publish, false, undefined, observe)).toBe(false);
    expect(observe).toHaveBeenCalledWith("same_side_unsecured");
    expect(publish).not.toHaveBeenCalled();
  });
  it("records the coordinated news gate without changing its original failure", async () => {
    const { db } = database(); const publish = vi.fn(async () => {}), observe = vi.fn(async () => {});
    vi.mocked(newsEntryBlock).mockResolvedValue("حماية الأخبار");
    await expect(withCoordinatedEntry(db, "XAUUSD", "long", START, publish, false, undefined, observe)).rejects.toThrow("حماية الأخبار");
    expect(observe).toHaveBeenCalledWith("news_freeze"); expect(publish).not.toHaveBeenCalled();
  });
  it("records the opposite position without misclassifying lease contention", async () => {
    const { db, rows, position } = database(); position(95); rows['brain_signals']![0].strategy = "momentum";
    const observe = vi.fn(async () => {});
    expect(await withCoordinatedEntry(db, "XAUUSD", "long", START, async () => {}, false, undefined, observe)).toBe(false);
    expect(observe).toHaveBeenCalledWith("opposite_position_open");
    rows['mt5_rate_limits']!.push({ bucket: `entry:coord:${START}:XAUUSD`, window_start: new Date().toISOString() });
    observe.mockClear();
    expect(await withCoordinatedEntry(db, "XAUUSD", "long", START, async () => {}, false, undefined, observe)).toBe(false);
    expect(observe).not.toHaveBeenCalled();
  });
});
