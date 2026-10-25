import { afterEach, describe, expect, it, vi } from "vitest";
import { manageOpenPositions } from "./mt5-manager.server";

vi.mock("@/functions/gold.functions", () => ({ loadGoldKlines: vi.fn() }));

function database(control: { data: unknown; error: unknown }) {
  const maybeSingle = vi.fn().mockResolvedValue(control);
  const controlQuery = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), maybeSingle };
  const commandsQuery = {
    select: vi.fn().mockReturnThis(), in: vi.fn().mockReturnThis(),
    like: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
    gte: vi.fn().mockReturnThis(), limit: vi.fn().mockResolvedValue({ data: [] }),
  };
  const from = vi.fn((table: string) => table === "mt5_control" ? controlQuery : commandsQuery);
  return { from, controlQuery };
}

const positions = [{ ticket: 123, type: "BUY" as const, volume: 0.02, price_open: 4000, sl: 3997, tp: 4005, profit: 10 }];

afterEach(() => vi.restoreAllMocks());

describe("MT5 auto-management switch", () => {
  it("does not access commands when auto_manage is false, even for a profitable open position", async () => {
    const db = database({ data: { auto_manage: false }, error: null });
    expect(await manageOpenPositions(db, positions)).toEqual([{ action: "hold", reason: "auto_manage_off" }]);
    expect(db.from.mock.calls).toEqual([["mt5_control"]]);
    expect(db.controlQuery.select).toHaveBeenCalledWith("auto_manage");
    expect(db.controlQuery.eq).toHaveBeenCalledWith("id", 1);
  });

  it("fails closed when the setting query returns a database error", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const db = database({ data: null, error: { code: "42703" } });
    expect(await manageOpenPositions(db, positions)).toEqual([{ action: "hold", reason: "auto_manage_unavailable" }]);
    expect(db.from.mock.calls).toEqual([["mt5_control"]]);
  });

  it.each([null, {}, { auto_manage: null }])("fails closed when the setting is missing: %j", async (data) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const db = database({ data, error: null });
    expect(await manageOpenPositions(db, positions)).toEqual([{ action: "hold", reason: "auto_manage_unavailable" }]);
    expect(db.from.mock.calls).toEqual([["mt5_control"]]);
  });

  it("continues to bot-position discovery when auto_manage is true", async () => {
    const db = database({ data: { auto_manage: true }, error: null });
    expect(await manageOpenPositions(db, positions)).toEqual([]);
    expect(db.from.mock.calls).toEqual([["mt5_control"], ["mt5_commands"]]);
  });
});