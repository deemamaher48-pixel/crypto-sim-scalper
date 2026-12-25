import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  control: {} as any,
  writes: [] as any[],
  commands: [] as any[],
  fail: false,
  previewAdmin: false,
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from(table: string) {
      let patch: any;
      const q: any = {
        select() {
          return q;
        },
        eq() {
          return q;
        },
        in() {
          return q;
        },
        like() {
          return q;
        },
        not() {
          return q;
        },
        gte() {
          return q;
        },
        order() {
          return q;
        },
        limit() {
          return q;
        },
        update(value: any) {
          patch = value;
          state.writes.push(value);
          return q;
        },
        insert(value: any) {
          state.commands.push(...(Array.isArray(value) ? value : [value]));
          return q;
        },
        async single() {
          if (patch && !state.fail) Object.assign(state.control, patch);
          return { data: state.control, error: state.fail ? { message: "write failed" } : null };
        },
        async maybeSingle() {
          return {
            data:
              table === "telegram_admins" ? state.previewAdmin ? { chat_id: 123 } : null : table === "mt5_status"
                ? { payload: { positions: [], balance: 500 }, updated_at: new Date().toISOString() }
                : null,
          };
        },
        then(resolve: (value: unknown) => unknown) {
          if (patch && !state.fail) Object.assign(state.control, patch);
          return Promise.resolve({
            data: [],
            count: 0,
            error: state.fail ? { message: "write failed" } : null,
          }).then(resolve);
        },
      };
      return q;
    },
  },
}));
vi.mock("./channel-broadcast.server", () => ({ channelPreview: vi.fn(async () => true) }));
import { channelPreview } from "./channel-broadcast.server";
import { mt5Action } from "@/lib/mt5-telegram.server";
import { parseGoldSwitch } from "@/lib/mt5-telegram-controls";

describe("Telegram controls (gold only)", () => {
  beforeEach(() => {
    state.control = {
      gold_enabled: true,
      emergency_stop: false,
      brain_mode: "shadow",
      lot: 0.02,
      tp_points: 6,
      sl_points: 3,
      max_per_day: 10,
    };
    state.writes = [];
    state.commands = [];
    state.fail = false;
    state.previewAdmin = false;
    vi.mocked(channelPreview).mockClear();
  });
  it("private preview sends only to a verified admin without writes or trading orders", async () => {
    await mt5Action("channelpreview");
    await mt5Action("channelpreview", -123);
    await mt5Action("channelpreview", 123);
    expect(channelPreview).not.toHaveBeenCalled();
    state.previewAdmin = true;
    await mt5Action("channelpreview", 123);
    expect(channelPreview).toHaveBeenCalledExactlyOnceWith(123);
    expect(state.writes).toHaveLength(0);
    expect(state.commands).toHaveLength(0);
  });
  it("gold switch sets the desired state and replay keeps it", async () => {
    await mt5Action("gold:0");
    await mt5Action("gold:0");
    expect(state.control.gold_enabled).toBe(false);
    expect(Object.keys(state.writes[0]).sort()).toEqual(["gold_enabled", "updated_at"]);
    await mt5Action("gold:1");
    expect(state.control.gold_enabled).toBe(true);
    expect(state.commands).toHaveLength(0);
  });
  it("channel switch is explicit, idempotent and changes no trading fields", async () => {
    await mt5Action("channelset:1");
    await mt5Action("channelset:1");
    expect(state.control.channel_broadcast_enabled).toBe(true);
    expect(state.control.gold_enabled).toBe(true);
    expect(state.control.brain_mode).toBe("shadow");
    expect(Object.keys(state.writes[0])).toEqual(["channel_broadcast_enabled"]);
    await mt5Action("channelset:0");
    expect(state.control.channel_broadcast_enabled).toBe(false);
    expect(state.commands).toHaveLength(0);
  });
  it("channel tests require confirmation and invalid switches never write", async () => {
    const panel = await mt5Action("channeltestask");
    expect(panel.kb[0]?.[0]?.callback_data).toBe("mt5:channeltest");
    await mt5Action("channelset:yes");
    expect(state.writes).toHaveLength(0);
    expect(state.commands).toHaveLength(0);
  });
  it("channel switch failure is never reported as saved", async () => {
    state.fail = true;
    await expect(mt5Action("channelset:1")).rejects.toThrow("ما انحفظ");
  });
  it("silver desired state is independent of gold and never opens a trade", async () => {
    await mt5Action("silver:0");
    await mt5Action("silver:0");
    expect(state.control.silver_enabled).toBe(false);
    expect(state.control.gold_enabled).toBe(true);
    await mt5Action("silver:1");
    expect(state.control.silver_enabled).toBe(true);
    expect(state.commands).toHaveLength(0);
  });
  it("silver close targets only silver", async () => {
    await mt5Action("silverclose");
    expect(state.commands.map((c) => c.symbol)).toEqual(["XAGUSD"]);
    expect(state.commands[0]?.action).toBe("CLOSE");
  });
  it("close buttons ask for confirmation first and queue nothing", async () => {
    const gold = await mt5Action("askclose:XAUUSD");
    const silver = await mt5Action("askclose:XAGUSD");
    expect(state.commands).toHaveLength(0);
    expect(gold.kb[0]?.[0]?.callback_data).toBe("mt5:closeall");
    expect(silver.kb[0]?.[0]?.callback_data).toBe("mt5:silverclose");
    expect(gold.kb[0]?.[1]?.callback_data).toBe("mt5:positions");
    await mt5Action("askclose:EURUSD");
    expect(state.commands).toHaveLength(0);
  });
  it("retired manual entry buttons never queue trades", async () => {
    await mt5Action("buy");
    await mt5Action("sell");
    expect(state.commands).toHaveLength(0);
  });
  it("relay update confirmation does not queue until owner confirms", async () => {
    await mt5Action("vpsask:UPDATE_RELAY");
    expect(state.commands).toHaveLength(0);
    await mt5Action("vpsrun:UPDATE_RELAY");
    expect(state.commands).toHaveLength(1);
    expect(state.commands[0].task).toBe("UPDATE_RELAY");
  });
  it.each(["details", "positions", "settings"])(
    "opening %s never queues trades or changes control",
    async (view) => {
      await mt5Action(view);
      expect(state.commands).toHaveLength(0);
      expect(state.writes).toHaveLength(0);
    },
  );
  it("rejects invalid switch values without writes", async () => {
    expect(parseGoldSwitch("gold:yes")).toBeNull();
    await mt5Action("gold:yes");
    expect(state.writes).toHaveLength(0);
  });
  it("does not report a failed switch as saved", async () => {
    state.fail = true;
    await expect(mt5Action("gold:0")).rejects.toThrow("ما انحفظ");
  });
  it("explicit global stop is idempotent and leaves gold setting alone", async () => {
    state.control.resume_pending = true;
    await mt5Action("stop:1");
    await mt5Action("stop:1");
    expect(state.control.emergency_stop).toBe(true);
    expect(state.control.gold_enabled).toBe(true);
    expect(state.control.resume_pending).toBe(false);
  });
  it.each([
    ["closeall", "CLOSE"],
    ["be", "BREAKEVEN"],
  ])("%s queues exactly one gold request", async (button, action) => {
    await mt5Action(button);
    expect(state.commands.map((c) => c.symbol)).toEqual(["XAUUSD"]);
    expect(
      state.commands.every((c) => c.action === action && c.ticket === 0 && c.status === "pending"),
    ).toBe(true);
  });
});

import { parseScalpSwitch } from "./mt5-telegram-controls";
describe("scalp switch", () => {
  it("accepts only explicit scalp on/off states", () => {
    expect(parseScalpSwitch("scalp:1")).toBe(true);
    expect(parseScalpSwitch("scalp:0")).toBe(false);
    expect(parseScalpSwitch("scalp")).toBeNull();
    expect(parseScalpSwitch("gold:1")).toBeNull();
  });
});
import { parseMomentumSwitch, strategyOfComment } from "./mt5-telegram-controls";
describe("momentum silo", () => {
  it("accepts only explicit momentum on/off states", () => {
    expect(parseMomentumSwitch("mom:1")).toBe(true);
    expect(parseMomentumSwitch("mom:0")).toBe(false);
    expect(parseMomentumSwitch("scalp:1")).toBeNull();
  });
  it("attributes each bot comment to its own strategy", () => {
    expect(strategyOfComment("brain mom 2.75:5.5")).toBe("momentum");
    expect(strategyOfComment("brain scalp 1:2")).toBe("scalp");
    expect(strategyOfComment("brain 10:20")).toBe("swing");
  });
});
