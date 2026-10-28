import { describe, it, expect, vi } from "vitest";

vi.mock("@/functions/gold.functions", () => ({ loadGoldKlines: vi.fn(async () => ({ rows: [] })) }));
vi.mock("@/lib/mt5-telegram.server", () => ({ notifyOwners: vi.fn(async () => {}) }));

import { manageOpenPositions } from "@/lib/mt5-manager.server";

function brokerFixture() {
  const commands: Record<string, unknown>[] = [];
  const db = {
    from(table: string) {
      let selection = "";
      let comment = "";
      const query: any = {
        select(value: string) { selection = value; return query; },
        eq() { return query; }, in() { return query; }, gte() { return query; },
        order() { return query; }, limit() { return query; }, contains() { return query; },
        like(_column: string, value: string) { comment = value; return query; },
        async maybeSingle() { return { data: { auto_manage: true }, error: null }; },
        async insert(command: Record<string, unknown>) { commands.push(command); return { error: null }; },
        then(resolve: (value: unknown) => unknown) {
          const data = table === "mt5_commands" && selection === "result"
            ? [{ result: { ticket: 1 } }]
            : selection === "created_at" ? [{ created_at: new Date(Date.now() - 10_000).toISOString() }]
            : [];
          void comment;
          return Promise.resolve({ data }).then(resolve);
        },
      };
      return query;
    },
  };
  return { db, commands };
}

const position = (profit: number, sl = 3997) => ({ ticket: 1, type: "BUY" as const, volume: 0.02, price_open: 4000, sl, tp: 4006, profit });

describe("TURBO broker snapshot to protective command", () => {
  it("queues BE at $2.4 on a ten-second-old 0.02 trade in every session", async () => {
    const clock = vi.spyOn(Date, "now");
    try {
      for (const hour of [3, 8, 11, 14, 18]) {
        clock.mockReturnValue(Date.UTC(2026, 9, 28, hour));
        const { db, commands } = brokerFixture();
        await manageOpenPositions(db, [position(2.4)]);
        expect(commands).toHaveLength(1);
        expect(commands[0]).toMatchObject({ action: "BREAKEVEN", ticket: 1 });
      }
    } finally { clock.mockRestore(); }
  });

  it("queues a 0.01 partial at $4 while retaining the remaining contract", async () => {
    const { db, commands } = brokerFixture();
    await manageOpenPositions(db, [position(4, 4000.5)]);
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({ action: "CLOSE_PARTIAL", ticket: 1, lot: 0.01 });
  });
});