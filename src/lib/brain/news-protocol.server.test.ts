import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newsProtectionTick, botPositions, newsSafetyTickets } from "./news-protocol.server";
import { newsState } from "./news-protocol";
import { notifyOwners } from "@/lib/mt5-telegram.server";
vi.mock("@/lib/mt5-telegram.server", () => ({ notifyOwners: vi.fn(async () => {}) }));

const AT = Date.parse("2026-12-04T13:30:00Z") / 1000;
const NOW = (AT - 300) * 1000;
const state = newsState([{ at: AT, title: "NFP" }], AT - 300);
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(NOW); });
afterEach(() => { vi.clearAllMocks(); vi.useRealTimers(); });

function database() {
  const tables: Record<string, any[]> = {
    mt5_status: [{ id: 1, updated_at: new Date(NOW).toISOString(), payload: { connected: true, positions: [
      { ticket: 100, symbol: "XAUUSD.INZO", profit: 25 },
      { ticket: 200, symbol: "XAGUSD.INZO", profit: -15 },
      { ticket: 999, symbol: "XAUUSD.INZO", profit: -5 },
    ] } }],
    mt5_commands: [
      { id: "old-session", action: "BUY", status: "executed", comment: "brain fvg", result: { ticket: 100 }, created_at: "2026-12-01T10:00:00Z" },
      { id: "silver", action: "SELL", status: "executed", comment: "brain scalp", ticket: 200, created_at: "2026-12-04T10:00:00Z" },
      { id: "manual", action: "BUY", status: "executed", comment: "owner", ticket: 999, created_at: "2026-12-04T10:00:00Z" },
      { id: "waiting", action: "BUY", status: "pending", comment: "brain mom", created_at: "2026-12-04T13:24:00Z" },
      { id: "stop", action: "BREAKEVEN", status: "pending", ticket: 100, comment: "brain protection", created_at: "2026-12-04T13:24:00Z" },
    ], mt5_rate_limits: [],
  };
  const rows = (name: string) => {
    const r = tables[name];
    if (!r) throw new Error(`Missing table ${name}`);
    return r;
  };
  const db = { from(name: string) {
    let op = "select", value: any, single = false, lo = 0, hi = Infinity;
    const filters: ((r: any) => boolean)[] = [], orders: { key: string; asc: boolean }[] = [];
    const q: any = {
      select() { return q; },
      eq(k: string, v: unknown) { filters.push((r) => r[k] === v); return q; },
      in(k: string, v: unknown[]) { filters.push((r) => v.includes(r[k])); return q; },
      like(k: string, v: string) { filters.push((r) => typeof r[k] === "string" && r[k].startsWith(v.replace(/%$/, ""))); return q; },
      lt(k: string, v: string) { filters.push((r) => r[k] < v); return q; },
      gte(k: string, v: string) { filters.push((r) => r[k] >= v); return q; },
      order(key: string, opts: { ascending: boolean }) { orders.push({ key, asc: opts.ascending }); return q; },
      range(from: number, to: number) { lo = from; hi = to + 1; return q; },
      limit(n: number) { hi = n; return q; },
      maybeSingle() { single = true; return q; },
      update(v: any) { op = "update"; value = v; return q; },
      insert(v: any) { op = "insert"; value = v; return q; },
      delete() { op = "delete"; return q; },
      then(resolve: (v: any) => unknown, reject: (e: unknown) => unknown) {
        return Promise.resolve().then(() => {
          const all = rows(name);
          if (op === "insert") {
            const key = name === "mt5_rate_limits" ? "bucket" : "id";
            if (all.some((r) => r[key] === value[key])) return { data: null, error: { code: "23505" } };
            all.push({ created_at: new Date(NOW).toISOString(), ...value });
            return { data: null, error: null };
          }
          let found = all.filter((r) => filters.every((f) => f(r)));
          if (op === "update") found.forEach((r) => Object.assign(r, value));
          if (op === "delete") tables[name] = all.filter((r) => !found.includes(r));
          if (orders.length) found.sort((a, b) => {
            for (const o of orders) {
              const c = a[o.key] < b[o.key] ? -1 : a[o.key] > b[o.key] ? 1 : 0;
              if (c) return o.asc ? c : -c;
            }
            return 0;
          });
          found = found.slice(lo, hi);
          return { data: single ? found[0] ?? null : found, error: null };
        }).then(resolve, reject);
      },
    };
    return q;
  } };
  const closes = () => rows("mt5_commands").filter((c) => c.action === "CLOSE");
  const snapshot = rows("mt5_status")[0];
  if (!snapshot) throw new Error("Missing snapshot");
  return { db, rows, closes, snapshot };
}

describe("broker-confirmed pre-news safety", () => {
  it("silences unavailable-calendar alerts during the closed weekend without authorizing entries", async () => {
    const { db, closes, rows } = database();
    const unavailable = newsState(null, Date.parse("2026-12-06T12:30:00Z") / 1000);
    const result = await newsProtectionTick(db, Date.parse("2026-12-06T12:30:00Z"), unavailable);
    expect(result.ordinaryAllowed).toBe(false);
    expect(result.newsAllowed).toBe(false);
    expect(notifyOwners).not.toHaveBeenCalled();
    expect(rows("mt5_rate_limits")).toHaveLength(0);
    expect(closes()).toHaveLength(0);
  });
  it("restores calendar-failure alerts before Sunday market reopening", async () => {
    const { db, rows } = database();
    const now = Date.parse("2026-12-06T20:00:00Z");
    const result = await newsProtectionTick(db, now, newsState(null, now / 1000));
    expect(result.ordinaryAllowed).toBe(false);
    expect(rows("mt5_rate_limits").map((r) => r.bucket)).toEqual(["alert:news:calendar"]);
    expect(notifyOwners).toHaveBeenCalledTimes(1);
  });
  it("closes both profitable and losing bot metals across sessions, never manual tickets", async () => {
    const { db, closes, rows } = database();
    await newsProtectionTick(db, NOW, state);
    expect(closes().map((c) => c.ticket).sort()).toEqual([100, 200]);
    expect(closes().every((c) => c.ticket > 0 && c.status === "pending")).toBe(true);
    expect(rows("mt5_commands").find((c) => c.id === "waiting")?.status).toBe("cancelled");
    expect(rows("mt5_commands").find((c) => c.id === "stop")?.status).toBe("pending");
    expect(rows("mt5_commands").find((c) => c.id === "manual")?.status).toBe("executed");
  });
  it("concurrent ticks publish only one close per ticket", async () => {
    const { db, closes } = database();
    await Promise.all([newsProtectionTick(db, NOW, state), newsProtectionTick(db, NOW, state)]);
    expect(closes()).toHaveLength(2);
    await newsProtectionTick(db, NOW + 1000, state);
    expect(closes()).toHaveLength(2);
  });
  it("stale broker data never claims an account is flat and emits an alert", async () => {
    const { db, snapshot, closes } = database();
    snapshot.updated_at = new Date(NOW - 61_000).toISOString();
    await newsProtectionTick(db, NOW, state);
    expect(closes()).toHaveLength(0);
    expect(notifyOwners).toHaveBeenCalledWith(expect.stringContaining("ما قدرنا نأكد إغلاق"));
  });
  it("unknown close status is alerted, not blindly retried", async () => {
    const { db, closes, rows } = database();
    rows("mt5_commands").push({ id: "unknown", action: "CLOSE", ticket: 100, status: "unknown", created_at: new Date(NOW - 90_000).toISOString() });
    await newsProtectionTick(db, NOW, state);
    expect(closes().filter((c) => c.ticket === 100)).toHaveLength(1);
    expect(notifyOwners).toHaveBeenCalledWith(expect.stringContaining("100 غير مؤكّد"));
  });
  it("a confirmed failed close is retried while the fresh broker still shows the ticket", async () => {
    const { db, closes, rows } = database();
    rows("mt5_commands").push({ id: "failed", action: "CLOSE", ticket: 100, status: "failed", created_at: new Date(NOW - 90_000).toISOString() });
    await newsProtectionTick(db, NOW, state);
    expect(closes().filter((c) => c.ticket === 100 && c.status === "pending")).toHaveLength(1);
  });
  it("fresh broker absence stops close publication without inventing P&L", async () => {
    const { db, snapshot, closes } = database();
    await newsProtectionTick(db, NOW, state);
    snapshot.payload.positions = [];
    snapshot.updated_at = new Date(NOW + 60_000).toISOString();
    await newsProtectionTick(db, NOW + 60_000, state);
    expect(closes()).toHaveLength(2);
    expect(await botPositions(db, snapshot.payload.positions)).toEqual([]);
  });
  it("ownership reads beyond 500 executed orders", async () => {
    const { db, rows, snapshot } = database();
    rows("mt5_commands").unshift(...Array.from({ length: 510 }, (_, i) => ({ id: `history-${i}`, action: "BUY", status: "executed", comment: "brain fvg", ticket: i + 1000, created_at: "2026-11-25T00:00:00Z" })));
    expect((await botPositions(db, snapshot.payload.positions)).map((p) => p.ticket)).toEqual([100, 200]);
  });
  it("current event's news trade doesn't block the other metal, old ordinary tickets do", async () => {
    const { db, rows } = database();
    rows("mt5_commands").push({ id: "news", action: "BUY", status: "executed", comment: "brain mom news pts:10/20", ticket: 300, created_at: new Date((AT + 180) * 1000).toISOString() });
    expect(await botPositions(db, [{ ticket: 300, symbol: "XAUUSD" }], AT)).toEqual([]);
    expect((await botPositions(db, [{ ticket: 100, symbol: "XAUUSD" }, { ticket: 300, symbol: "XAUUSD" }], AT)).map((p) => p.ticket)).toEqual([100]);
  });
  it("leaves a broker-secured ticket open on its stop and warns once about slippage", async () => {
    const { db, closes, snapshot } = database();
    snapshot.payload.positions = [
      { ticket: 100, symbol: "XAUUSD.INZO", type: "BUY", price_open: 3600, sl: 3600, profit: 25 },
      { ticket: 200, symbol: "XAGUSD.INZO", type: "SELL", price_open: 41.35, sl: 41.2, profit: 8 },
    ];
    await newsProtectionTick(db, NOW, state);
    await newsProtectionTick(db, NOW + 1000, state);
    expect(closes()).toHaveLength(0);
    expect(notifyOwners).toHaveBeenCalledTimes(2);
    expect(notifyOwners).toHaveBeenCalledWith(expect.stringContaining("صفقة مؤمّنة"));
    expect(notifyOwners).toHaveBeenCalledWith(expect.stringContaining("انزلاق"));
  });
  it("still force-closes a ticket whose stop is on the losing side of entry, even in profit", async () => {
    const { db, closes, snapshot } = database();
    snapshot.payload.positions = [
      { ticket: 100, symbol: "XAUUSD.INZO", type: "BUY", price_open: 3600, sl: 3599.9, profit: 40 },
      { ticket: 200, symbol: "XAGUSD.INZO", type: "SELL", price_open: 3600, sl: 3610, profit: 12 },
    ];
    await newsProtectionTick(db, NOW, state);
    expect(closes().map((c) => c.ticket).sort()).toEqual([100, 200]);
  });
  it("a missing stop, missing entry or unknown side is never treated as secured", async () => {
    const { db, closes, snapshot } = database();
    snapshot.payload.positions = [
      { ticket: 100, symbol: "XAUUSD.INZO", type: "BUY", price_open: 3600, sl: 0, profit: 40 },
      { ticket: 200, symbol: "XAGUSD.INZO", price_open: 41, sl: 41, profit: 3 },
    ];
    await newsProtectionTick(db, NOW, state);
    expect(closes().map((c) => c.ticket).sort()).toEqual([100, 200]);
  });
  it("a queued break-even that the broker has not applied does not count as secured", async () => {
    const { db, closes, snapshot } = database();
    snapshot.payload.positions = [{ ticket: 100, symbol: "XAUUSD.INZO", type: "BUY", price_open: 3600, sl: 3590, profit: 20 }];
    await newsProtectionTick(db, NOW, state);
    expect(closes().map((c) => c.ticket)).toEqual([100]);
  });
  it("reads only executed pre-news safety closes inside the quota day", async () => {
    const { db, rows } = database();
    rows("mt5_commands").push(
      { id: "c1", action: "CLOSE", status: "executed", comment: `news safety ${AT}`, ticket: 100, created_at: "2026-12-04T13:25:00Z" },
      { id: "c2", action: "CLOSE", status: "failed", comment: `news safety ${AT}`, ticket: 200, created_at: "2026-12-04T13:25:00Z" },
      { id: "c3", action: "CLOSE", status: "executed", comment: "owner close", ticket: 300, created_at: "2026-12-04T13:25:00Z" },
      { id: "c4", action: "CLOSE", status: "executed", comment: "news safety 1", ticket: 400, created_at: "2026-12-03T13:25:00Z" },
    );
    expect([...await newsSafetyTickets(db, "2026-12-04T00:00:00.000Z")]).toEqual([100]);
  });
});
