import { beforeEach, describe, expect, it, vi } from "vitest";
import { broadcastClose, broadcastOpen, broadcastStop, deliverChannelChart } from "./channel-broadcast.server";
import { tg, tgMultipart } from "./telegram.server";

let nextId = 500;
vi.mock("./telegram.server", () => ({
  tg: vi.fn(async () => ({ ok: true, result: { message_id: nextId++ } })),
  tgMultipart: vi.fn(async () => ({ ok: true, result: { message_id: nextId++ } })),
}));
beforeEach(() => {
  vi.clearAllMocks();
  nextId = 500;
});

function fakeDb(enabled = true) {
  const records: Record<string, any[]> = {
    mt5_control: [{ id: 1, channel_broadcast_enabled: enabled }],
    channel_signals: [],
    channel_signal_events: [],
  };
  const unique: Record<string, string[]> = {
    channel_signals: ["ticket"],
    channel_signal_events: ["ticket", "event_key"],
  };
  const db: any = {
    from(table: string) {
      let insert: any, update: any, single = false;
      const filters: ((r: any) => boolean)[] = [];
      const q: any = {
        select: () => q,
        eq(k: string, v: unknown) {
          filters.push((r) => r[k] === v);
          return q;
        },
        single() {
          single = true;
          return q;
        },
        insert(v: any) {
          insert = v;
          return q;
        },
        update(v: any) {
          update = v;
          return q;
        },
        then(resolve: (v: any) => void) {
          const rows = records[table]!;
          if (insert) {
            const keys = unique[table] ?? [];
            if (rows.some((r) => keys.every((k) => r[k] === insert[k])))
              return Promise.resolve({ data: null, error: { code: "23505" } }).then(resolve);
            rows.push({ status: table === "channel_signals" ? "open" : "sending", last_broadcast_r: 0, ...insert });
          }
          const matched = rows.filter((r) => filters.every((f) => f(r)));
          if (update) matched.forEach((r) => Object.assign(r, update));
          return Promise.resolve({ data: single ? (matched[0] ?? null) : matched, error: null }).then(resolve);
        },
      };
      return q;
    },
  };
  return { db, records };
}

const sell = {
  ticket: 12662527,
  symbol: "XAUUSD",
  side: "SELL" as const,
  strategy: "swing",
  entry: 3705.46,
  sl: 3730.86,
  tp: 3603.86,
};
const bodyOf = (n: number) => vi.mocked(tg).mock.calls[n]?.[1] as Record<string, any>;

describe("channel broadcaster", () => {
  it("sends nothing while broadcasting is off but still records the ticket", async () => {
    const { db, records } = fakeDb(false);
    expect(await broadcastOpen(db, sell)).toEqual({ sent: false, reason: "disabled" });
    expect(tg).not.toHaveBeenCalled();
    expect(records["channel_signals"]).toHaveLength(1);
  });

  it("publishes the entry once and keeps its message id for replies", async () => {
    const { db, records } = fakeDb();
    expect((await broadcastOpen(db, sell)).sent).toBe(true);
    expect((await broadcastOpen(db, sell)).reason).toBe("duplicate");
    expect(tg).toHaveBeenCalledTimes(1);
    expect(bodyOf(0)["chat_id"]).toBe("@FXDIAB");
    expect(bodyOf(0)["reply_parameters"]).toBeUndefined();
    expect(records["channel_signals"]?.[0]?.message_id).toBe(500);
  });

  it("threads stop and close updates under the entry post and survives a deleted post", async () => {
    const { db, records } = fakeDb();
    await broadcastOpen(db, sell);
    expect((await broadcastStop(db, sell.ticket, 3705.46)).sent).toBe(true);
    expect(bodyOf(1)["reply_parameters"]).toEqual({ message_id: 500, allow_sending_without_reply: true });
    // Same stop again and a small improvement stay silent.
    expect((await broadcastStop(db, sell.ticket, 3705.46)).sent).toBe(false);
    expect((await broadcastStop(db, sell.ticket, 3700)).reason).toBe("below_step");
    expect((await broadcastStop(db, sell.ticket, 3671.55)).sent).toBe(true);
    expect((await broadcastClose(db, sell.ticket, { price: 3671.55, reason: 4, pnl: 33.91 })).sent).toBe(true);
    expect((await broadcastClose(db, sell.ticket, { price: 3671.55, reason: 4 })).reason).toBe("duplicate");
    expect(tg).toHaveBeenCalledTimes(4);
    expect(records["channel_signals"]?.[0]).toMatchObject({ status: "closed", close_kind: "trail" });
    expect(records["channel_signal_events"]?.map((e) => e.event_key)).toEqual(["OPEN", "BE", "TRAIL_2", "CLOSE"]);
  });

  it("falls back to text at once when the chart photo fails", async () => {
    const { db } = fakeDb();
    vi.mocked(tgMultipart).mockRejectedValueOnce(new Error("timeout"));
    expect((await broadcastOpen(db, sell, new Blob(["x"]))).sent).toBe(true);
    expect(tgMultipart).toHaveBeenCalledTimes(1);
    expect(vi.mocked(tg).mock.calls[0]?.[0]).toBe("sendMessage");
  });

  it("a Telegram refusal is recorded, never thrown, and can be retried later", async () => {
    const { db, records } = fakeDb();
    vi.mocked(tg).mockResolvedValueOnce({ ok: false, description: "chat not found" });
    expect(await broadcastOpen(db, sell)).toEqual({ sent: false, reason: "telegram_failed" });
    expect(records["channel_signal_events"]?.[0]?.status).toBe("failed");
    expect((await broadcastOpen(db, sell)).sent).toBe(true);
  });

  it("never throws into the trading path when storage is down", async () => {
    const db: any = { from: () => { throw new Error("offline"); } };
    await expect(broadcastClose(db, 1, { price: 10 })).resolves.toEqual({ sent: false, reason: "error" });
  });
  it("attaches a chart once as a reply, after the confirmed text entry", async () => {
    const { db } = fakeDb();
    await broadcastOpen(db, sell);
    expect((await deliverChannelChart(db, sell.ticket, new Blob(["png"]))).sent).toBe(true);
    expect((await deliverChannelChart(db, sell.ticket, new Blob(["png"]))).reason).toBe("duplicate");
    expect(tgMultipart).toHaveBeenCalledTimes(1);
    const form = vi.mocked(tgMultipart).mock.calls[0]?.[1];
    expect(form?.get("reply_parameters")).toBe(JSON.stringify({ message_id: 500, allow_sending_without_reply: true }));
  });
  it("a chart never publishes an orphan or bypasses a disabled broadcast", async () => {
    const { db, records } = fakeDb();
    records["channel_signals"]?.push({ ...sell, message_id: null });
    expect((await deliverChannelChart(db, sell.ticket, new Blob(["png"]))).reason).toBe("no_entry_post");
    records["mt5_control"]![0].channel_broadcast_enabled = false;
    expect((await deliverChannelChart(db, sell.ticket, new Blob(["png"]))).reason).toBe("disabled");
    expect(tgMultipart).not.toHaveBeenCalled();
  });
});
