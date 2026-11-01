import { describe, expect, it } from "vitest";
import { entryDataBlock, lossCooldown, strategyOf, type TicketOutcome } from "@/lib/mt5-entry-safety";
import { readTicketOutcomes } from "@/lib/mt5-outcomes.server";

const now = Date.UTC(2026, 10, 1, 22);
const snapshot = (age = 0, candleAge = 0) => ({ updated_at: new Date(now - age).toISOString(), payload: { connected: true, positions: [], candles_at: now - candleAge, candles: {} } });

describe("entry data protection", () => {
  it("blocks missing or disconnected MT5 even with fresh candles", () => {
    expect(entryDataBlock(null, now)).toBe("mt5_disconnected");
    const st = snapshot(); st.payload.connected = false;
    expect(entryDataBlock(st, now)).toBe("mt5_disconnected");
  });
  it("blocks account snapshots older than one minute", () => {
    expect(entryDataBlock(snapshot(60_001), now)).toBe("mt5_snapshot_stale");
    expect(entryDataBlock(snapshot(60_000), now)).toBeNull();
  });
  it("blocks candles older than one minute separately from heartbeat", () => {
    expect(entryDataBlock(snapshot(0, 60_001), now)).toBe("mt5_candles_stale");
    expect(entryDataBlock(snapshot(0, 60_000), now)).toBeNull();
  });
  it("never interprets missing positions as an empty account", () => {
    expect(entryDataBlock({ ...snapshot(), payload: { connected: true, candles_at: now, candles: {} } }, now)).toBe("mt5_snapshot_stale");
  });
  it("automatically allows entries when both data sources recover", () => {
    expect(entryDataBlock(snapshot(120_000, 120_000), now)).not.toBeNull();
    expect(entryDataBlock(snapshot(), now)).toBeNull();
  });
});

describe("ticket strategy isolation", () => {
  const loss: TicketOutcome = { ticket: 10, strategy: "TURBO", side: "long", pnl: -5, observedAt: now };
  it("keeps the 10-minute same-direction TURBO cooldown without freezing SWING", () => {
    expect(lossCooldown([loss], "TURBO", "long", now + 599_999)).toBe(true);
    expect(lossCooldown([loss], "TURBO", "long", now + 600_000)).toBe(false);
    expect(lossCooldown([loss], "TURBO", "short", now)).toBe(false);
    expect(lossCooldown([loss], "SWING", "long", now)).toBe(false);
    expect(lossCooldown([{ ...loss, strategy: "SWING" }], "TURBO", "long", now)).toBe(false);
  });
  it("a later win cannot erase an unexpired losing ticket", () => {
    expect(lossCooldown([loss, { ...loss, ticket: 11, pnl: 5, observedAt: now + 60_000 }], "TURBO", "long", now + 60_000)).toBe(true);
  });
  it("classifies auto SW separately and excludes manual entries", () => {
    expect(strategyOf("auto SW ai80")).toBe("SWING");
    expect(strategyOf("auto aiFLIP")).toBe("TURBO");
    expect(strategyOf("telegram BUY")).toBeNull();
  });
  it("uses closed broker profit, ignores open partials/manual deals and preserves first observation across replay", async () => {
    const entries = [
      { id: "a", action: "BUY", comment: "auto aiTA bal:1000", result: { ticket: 10 } },
      { id: "b", action: "SELL", comment: "auto SW ai80 bal:1000", result: { ticket: 20 } },
      { id: "c", action: "BUY", comment: "auto aiTA", result: { ticket: 30 } },
    ];
    const saved: { bucket: string; window_start: string }[] = [];
    const db = { from(table: string) {
      const q: any = {
        select() { return q; }, in() { return q; }, eq() { return q; }, like() { return q; }, gte() { return q; }, order() { return q; }, range() { return q; },
        async upsert(row: { bucket: string; window_start: string }) { if (!saved.some(x => x.bucket === row.bucket)) saved.push(row); return { error: null }; },
        then(resolve: (r: unknown) => unknown) { return Promise.resolve({ data: table === "mt5_commands" ? entries : saved, error: null }).then(resolve); },
      }; return q;
    } };
    const payload = { balance: 5000, positions: [{ ticket: 30 }], deals: [{ ticket: 10, profit: -5.14 }, { ticket: 20, profit: 8.93 }, { ticket: 30, profit: 3 }, { ticket: 99, profit: -100 }] };
    expect(await readTicketOutcomes(db, payload, now)).toEqual([
      { ticket: 10, strategy: "TURBO", side: "long", pnl: -5.14, observedAt: now, symbol: "XAUUSD" },
      { ticket: 20, strategy: "SWING", side: "short", pnl: 8.93, observedAt: now, symbol: "XAUUSD" },
    ]);
    const replay = await readTicketOutcomes(db, { ...payload, balance: 1 }, now + 60_000);
    expect(saved).toHaveLength(2);
    expect(replay[0]?.observedAt).toBe(now);
    expect(replay[0]?.pnl).toBe(-5.14);
  });
});