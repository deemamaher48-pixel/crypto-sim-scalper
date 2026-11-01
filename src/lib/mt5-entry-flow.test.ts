import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ snapshots: [] as any[], queued: [] as any[], outcomes: [] as any[] }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { from(table: string) {
  let selection = "";
  const q: any = {
    select(s: string) { selection = s; return q; }, eq() { return q; }, in() { return q; }, like() { return q; }, neq() { return q; }, gte() { return q; }, gt() { return q; }, limit() { return q; },
    delete() { return q; },
    insert(row: any) { if (table === "mt5_commands") state.queued.push(row); return q; },
    async single() { return { data: { id: "entry-1" }, error: null }; },
    async maybeSingle() {
      if (table === "mt5_control") return { data: { emergency_stop: false, strategy: "TURBO_SCALP_1M", lot: 0.02 }, error: null };
      if (table === "mt5_status") return { data: state.snapshots.length > 1 ? state.snapshots.shift() : state.snapshots[0], error: null };
      return { data: null, error: null };
    },
    then(resolve: (r: unknown) => unknown) { return Promise.resolve({ data: [], error: null, count: 0 }).then(resolve); },
  }; void selection; return q;
} } }));
vi.mock("@/lib/mt5-outcomes.server", () => ({ readTicketOutcomes: vi.fn(async () => state.outcomes) }));
vi.mock("@/lib/mt5-manager.server", () => ({ botPositions: vi.fn(async (_db, p) => p), manageOpenPositions: vi.fn(), swingTickets: vi.fn(async () => new Map()) }));
vi.mock("@/functions/gold.functions", () => ({ loadGoldKlines: vi.fn(async () => ({ rows: Array.from({ length: 80 }, (_, i) => ({ time: i, open: 3999, high: 4001, low: 3998, close: 4000, volume: 1 })) })) }));
vi.mock("@/lib/swing", () => ({ swingTimeBlock: () => null, swingSignal: () => ({ side: "long", stop: 3995, target: 4012.5, half: false, reason: "signal" }) }));
vi.mock("@/lib/ai-analyst.server", () => ({ aiReviewTrade: vi.fn(async () => ({ approve: true, confidence: 80, reason: "approved" })) }));
vi.mock("@/lib/mt5-telegram.server", () => ({ notifyOwners: vi.fn(async () => {}) }));

import { mt5AutoTick } from "@/lib/mt5-autobot.server";
import { loadGoldKlines } from "@/functions/gold.functions";

describe("automatic entry safety flow", () => {
  const now = Date.UTC(2026, 10, 2, 10);
  const fresh = () => ({ updated_at: new Date(now).toISOString(), payload: { connected: true, positions: [], candles_at: now, candles: {}, spread: 0.12, balance: 500 } });
  beforeEach(() => { vi.spyOn(Date, "now").mockReturnValue(now); state.snapshots = [fresh()]; state.queued = []; state.outcomes = []; vi.mocked(loadGoldKlines).mockClear(); });
  it("blocks both strategies before reading signals when account data are stale", async () => {
    state.snapshots[0].updated_at = new Date(now - 60_001).toISOString();
    expect(await mt5AutoTick()).toMatchObject({ action: "blocked", reason: "mt5_snapshot_stale" });
    expect(state.queued).toHaveLength(0);
    expect(loadGoldKlines).not.toHaveBeenCalled();
  });
  it("a recovered account queues SWING despite a recent TURBO loss", async () => {
    state.outcomes = [{ ticket: 10, strategy: "TURBO", side: "long", pnl: -5, observedAt: now }];
    expect(await mt5AutoTick()).toMatchObject({ action: "queued", side: "long" });
    expect(state.queued).toHaveLength(1);
    expect(state.queued[0]).toMatchObject({ action: "BUY", lot: 0.02, sl: 3995, tp: 4012.5 });
    expect(state.queued[0].comment).toContain("auto SW");
    expect(loadGoldKlines).toHaveBeenCalledWith({ interval: "1m", maxAgeMs: 60_000 });
  });
  it("rechecks disconnect after AI approval and never queues the entry", async () => {
    const disconnected = fresh(); disconnected.payload.connected = false;
    state.snapshots = [fresh(), disconnected];
    expect(await mt5AutoTick()).toMatchObject({ action: "blocked", reason: "mt5_disconnected" });
    expect(state.queued).toHaveLength(0);
  });
});