import { describe, expect, it } from "vitest";
import { recordSessionDeals } from "./trading-session.server";

it("session ledger excludes manual/test commands and keeps bot strategies ticket-matched", async () => {
  const written: any[] = [];
  const records: Record<string, any[]> = {
    mt5_control: [{ id: 1, trading_started_at: "2026-12-15T00:00:00Z" }],
    mt5_commands: [
      { ticket: 1, result: { ticket: 1 }, symbol: "XAUUSD", status: "executed", action: "BUY", comment: "owner demo test", created_at: "2026-12-16T00:00:00Z" },
      { ticket: 2, result: { ticket: 2 }, symbol: "XAUUSD", status: "executed", action: "SELL", comment: "brain scalp pts:10/40", created_at: "2026-12-16T00:00:00Z" },
      { ticket: 3, symbol: "XAGUSD", status: "executed", action: "SELL", comment: "brain mom pts:1/4", created_at: "2026-12-16T00:00:00Z" },
      { ticket: 4, symbol: "XAUUSD", status: "executed", action: "SELL", comment: "brain pts:10/40", created_at: "2026-12-16T00:00:00Z" },
      { ticket: 5, symbol: "XAUUSD", status: "pending", action: "BUY", comment: "brain scalp", created_at: "2026-12-16T00:00:00Z" },
    ],
    mt5_trade_pnl: [],
  };
  const db = { from(table: string) {
    let single = false;
    const filters: ((r: any) => boolean)[] = [];
    const q: any = {
      select: () => q,
      eq: (k: string, v: unknown) => { filters.push(r => r[k] === v); return q; },
      in: (k: string, v: unknown[]) => { filters.push(r => v.includes(r[k])); return q; },
      like: (k: string, v: string) => { filters.push(r => String(r[k]).startsWith(v.slice(0, -1))); return q; },
      gte: (k: string, v: string) => { filters.push(r => r[k] >= v); return q; },
      single: () => { single = true; return q; },
      upsert: async (rows: any[]) => { written.push(...rows); return { error: null }; },
      then: (resolve: (v: unknown) => unknown) => {
        const data = (records[table] ?? []).filter(r => filters.every(f => f(r)));
        return Promise.resolve({ data: single ? data[0] : data, error: null }).then(resolve);
      },
    };
    return q;
  } };
  await recordSessionDeals(db, { deals: [1, 2, 3, 4, 5, 99].map(ticket => ({ ticket, profit: ticket })) });
  expect(written.map(r => [r.ticket, r.strategy, r.profit])).toEqual([[2, "scalp", 2], [3, "momentum", 3], [4, "swing", 4]]);
});
