import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ control: {} as any, writes: [] as any[], commands: [] as any[], fail: false }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { from(table: string) {
  let patch: any;
  const q: any = {
    select() { return q; }, eq() { return q; }, in() { return q; }, like() { return q; }, gte() { return q; }, order() { return q; }, limit() { return q; },
    update(value: any) { patch = value; state.writes.push(value); return q; },
    insert(value: any) { state.commands.push(...(Array.isArray(value) ? value : [value])); return q; },
    async single() { if (patch && !state.fail) Object.assign(state.control, patch); return { data: state.control, error: state.fail ? { message: "write failed" } : null }; },
    async maybeSingle() { return { data: table === "mt5_status" ? { payload: { positions: [], balance: 500 }, updated_at: new Date().toISOString() } : null }; },
    then(resolve: (value: unknown) => unknown) { if (patch && !state.fail) Object.assign(state.control, patch); return Promise.resolve({ data: [], count: 0, error: state.fail ? { message: "write failed" } : null }).then(resolve); },
  }; return q;
} } }));
import { mt5Action } from "@/lib/mt5-telegram.server";
import { parseSymbolSwitch } from "@/lib/mt5-telegram-controls";

describe("Telegram controls", () => {
  beforeEach(() => {
    state.control = { gold_enabled: true, nas_enabled: false, dax_enabled: false, emergency_stop: false, lot: 0.02, nas_lot: 0.01, dax_lot: 0.01, strategy: "TURBO_SCALP_1M", tp_points: 6, sl_points: 3, max_per_day: 200 };
    state.writes = []; state.commands = []; state.fail = false;
  });
  it.each([["XAUUSD", "gold_enabled"], ["US100", "nas_enabled"], ["GER30", "dax_enabled"]])("switch %s changes only its own setting and replay keeps the desired state", async (symbol, col) => {
    const original = { ...state.control };
    await mt5Action(`symbol:${symbol}:1`);
    await mt5Action(`symbol:${symbol}:1`);
    expect(state.control[col]).toBe(true);
    expect(Object.keys(state.writes[0]).sort()).toEqual([col, "updated_at"].sort());
    for (const other of ["gold_enabled", "nas_enabled", "dax_enabled"].filter((x) => x !== col)) expect(state.control[other]).toBe(original[other]);
    await mt5Action(`symbol:${symbol}:0`);
    expect(state.control[col]).toBe(false);
    expect(state.commands).toHaveLength(0);
  });
  it("rejects unsupported symbol or state without writes", async () => {
    expect(parseSymbolSwitch("symbol:BTC:1")).toBeNull();
    expect(parseSymbolSwitch("symbol:GER30:yes")).toBeNull();
    await mt5Action("symbol:BTC:1");
    expect(state.writes).toHaveLength(0);
  });
  it("does not report a failed switch as saved", async () => {
    state.fail = true;
    await expect(mt5Action("symbol:GER30:1")).rejects.toThrow("ما انحفظ");
    expect(state.control.dax_enabled).toBe(false);
  });
  it("explicit global stop is idempotent and leaves symbol settings alone", async () => {
    await mt5Action("stop:1"); await mt5Action("stop:1");
    expect(state.control.emergency_stop).toBe(true);
    expect(state.control.gold_enabled).toBe(true);
    expect(state.control.nas_enabled).toBe(false);
  });
  it.each([["closeall", "CLOSE"], ["be", "BREAKEVEN"]])("%s queues exactly one request for each of the three symbols", async (button, action) => {
    await mt5Action(button);
    expect(state.commands.map((c) => c.symbol)).toEqual(["XAUUSD", "US100", "GER30"]);
    expect(state.commands.every((c) => c.action === action && c.ticket === 0 && c.status === "pending")).toBe(true);
  });
});