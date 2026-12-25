import { beforeEach, describe, expect, it, vi } from "vitest";
import { broadcastClose, broadcastOpen, broadcastStop, deliverChannelChart, prepareChannelOpen, prepareChannelClose, observeChannel } from "./channel-broadcast.server";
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
    mt5_commands: [],
    mt5_media_jobs: [],
    mt5_media_settings: [{ id: 1, capabilities: { renderer: true }, heartbeat_at: new Date().toISOString() }],
  };
  const unique: Record<string, string[]> = {
    channel_signals: ["ticket"],
    channel_signal_events: ["ticket", "event_key"],
    mt5_media_jobs: ["event_key"],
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
        neq(k: string, v: unknown) { filters.push(r => r[k] !== v); return q; },
        in(k: string, v: unknown[]) { filters.push(r => v.includes(r[k])); return q; },
        is(k: string, v: unknown) { filters.push(r => (r[k] ?? null) === v); return q; },
        like(k: string, v: string) { const re = new RegExp("^" + v.replaceAll("%", ".*") + "$"); filters.push(r => re.test(String(r[k]))); return q; },
        order() { return q; }, limit() { return q; },
        or() { return q; },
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
            rows.push({ status: table === "channel_signals" ? "open" : table === "mt5_media_jobs" ? "pending" : "sending", last_broadcast_r: 0, ...insert });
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
  it("publishes a primary photo with the full entry caption and saves its id for replies", async () => {
    const { db, records } = fakeDb();
    records["channel_signals"]?.push({ ...sell, message_id: null });
    expect((await deliverChannelChart(db, sell.ticket, new Blob(["png"]))).sent).toBe(true);
    const form = vi.mocked(tgMultipart).mock.calls[0]?.[1];
    expect(form?.get("caption")).toContain("إشارة جديدة");
    expect(form?.get("caption")).toContain("3705.46");
    expect(form?.get("reply_parameters")).toBeNull();
    expect(records["channel_signals"]?.[0]?.message_id).toBe(500);
    expect(records["channel_signal_events"]?.[0]?.event_key).toBe("OPEN");
    expect((await deliverChannelChart(db, sell.ticket, new Blob(["png"]))).reason).toBe("duplicate");
    expect(tgMultipart).toHaveBeenCalledTimes(1);
    expect(tg).not.toHaveBeenCalled();
    await broadcastStop(db, sell.ticket, sell.entry);
    expect(bodyOf(0)["reply_parameters"].message_id).toBe(500);
  });
  it("does not bypass disabled broadcasting or publish an unknown ticket", async () => {
    const { db, records } = fakeDb();
    expect((await deliverChannelChart(db, sell.ticket, new Blob(["png"]))).reason).toBe("unknown_ticket");
    records["channel_signals"]?.push({ ...sell, message_id: null });
    records["mt5_control"]![0].channel_broadcast_enabled = false;
    expect((await deliverChannelChart(db, sell.ticket, new Blob(["png"]))).reason).toBe("disabled");
    expect(tgMultipart).not.toHaveBeenCalled();
  });
  it("queues one chart without publishing text, then falls back on the first snapshot after 15 seconds", async () => {
    const { db, records } = fakeDb();
    const now = Date.now();
    expect((await prepareChannelOpen(db, { ...sell, lot: 0.01 }, now)).reason).toBe("waiting_chart");
    expect((await prepareChannelOpen(db, sell, now + 14_999)).reason).toBe("waiting_chart");
    expect(tg).not.toHaveBeenCalled();
    expect(records["mt5_media_jobs"]).toHaveLength(1);
    expect(records["mt5_media_jobs"]?.[0]?.context).toMatchObject({ strategy: "swing", entry: sell.entry, channel_ticket: sell.ticket });
    expect((await prepareChannelOpen(db, sell, now + 15_000)).sent).toBe(true);
    expect((await prepareChannelOpen(db, sell, now + 20_000)).reason).toBe("duplicate");
    expect(tg).toHaveBeenCalledTimes(1);
  });
  it("publishes text immediately if the renderer is unavailable", async () => {
    const { db, records } = fakeDb();
    records["mt5_media_settings"] = [];
    expect((await prepareChannelOpen(db, sell)).sent).toBe(true);
    expect(records["mt5_media_jobs"]).toHaveLength(0);
  });
  it("a ready primary chart wins against timeout text with the same OPEN claim", async () => {
    const { db, records } = fakeDb();
    const now = Date.now();
    await prepareChannelOpen(db, sell, now);
    await deliverChannelChart(db, sell.ticket, new Blob(["png"]));
    expect((await prepareChannelOpen(db, sell, now + 20_000)).reason).toBe("duplicate");
    expect(records["channel_signal_events"]?.filter((e) => e.event_key === "OPEN")).toHaveLength(1);
    expect(tg).not.toHaveBeenCalled();
  });
});

describe("close chart pipeline", () => {
  const close = { price: 3671.55, reason: 4, pnl: 33.91 };
  it("sends a single full close photo threaded under the entry and no duplicate text", async () => {
    const { db, records } = fakeDb();
    await broadcastOpen(db, sell);
    const now = Date.now();
    expect((await prepareChannelClose(db, sell.ticket, close, now)).reason).toBe("waiting_chart");
    expect(records["mt5_media_jobs"]?.[0]?.context).toMatchObject({ channel_event: "CLOSE", channel_ticket: sell.ticket, price: close.price });
    expect((await deliverChannelChart(db, sell.ticket, new Blob(["png"]), "CLOSE")).sent).toBe(true);
    expect((await prepareChannelClose(db, sell.ticket, close, now + 15_000)).reason).toBe("duplicate");
    expect((await deliverChannelChart(db, sell.ticket, new Blob(["png"]), "CLOSE")).reason).toBe("duplicate");
    expect(tg).toHaveBeenCalledTimes(1);
    expect(tgMultipart).toHaveBeenCalledTimes(1);
    expect(vi.mocked(tgMultipart).mock.calls[0]?.[1].get("reply_parameters")).toBe(JSON.stringify({ message_id: 500, allow_sending_without_reply: true }));
  });
  it("falls back at 15 seconds even after the ticket leaves the open plan; a late chart replies once", async () => {
    const { db, records } = fakeDb();
    await broadcastOpen(db, sell);
    const now = Date.now();
    await prepareChannelClose(db, sell.ticket, close, now - 15_000);
    await observeChannel(db, { positions: [] }, { positions: [], connected: true, deals: [] });
    expect(records["channel_signal_events"]?.filter(e => e.event_key === "CLOSE")).toHaveLength(1);
    expect((await deliverChannelChart(db, sell.ticket, new Blob(["png"]), "CLOSE")).sent).toBe(true);
    expect((await deliverChannelChart(db, sell.ticket, new Blob(["png"]), "CLOSE")).reason).toBe("duplicate");
    expect(records["channel_signal_events"]?.map(e => e.event_key)).toEqual(["OPEN", "CLOSE", "CHART_CLOSE"]);
  });
  it("falls back immediately without a renderer and queues nothing without an entry or while disabled", async () => {
    const { db, records } = fakeDb();
    await broadcastOpen(db, sell);
    records["mt5_media_settings"] = [];
    expect((await prepareChannelClose(db, sell.ticket, close)).sent).toBe(true);
    expect(records["mt5_media_jobs"]).toHaveLength(0);
    records["mt5_control"]![0].channel_broadcast_enabled = false;
    expect((await prepareChannelClose(db, sell.ticket, close)).reason).toBe("disabled");
    const other = fakeDb(); other.records["channel_signals"]?.push({ ...sell });
    expect((await prepareChannelClose(other.db, sell.ticket, close)).reason).toBe("no_entry_post");
    expect(other.records["mt5_media_jobs"]).toHaveLength(0);
  });
  it("a failed close render falls back on the next snapshot even when it has a failure result", async () => {
    const { db, records } = fakeDb(); await broadcastOpen(db, sell);
    await prepareChannelClose(db, sell.ticket, close);
    Object.assign(records["mt5_media_jobs"]![0], { status: "failed", result: "renderer failed" });
    await observeChannel(db, null, { connected: true, positions: [] });
    expect(records["channel_signal_events"]?.some(e => e.event_key === "CLOSE" && e.status === "sent")).toBe(true);
  });
  it("never labels an open or unknown ticket chart as a confirmed close", async () => {
    const { db } = fakeDb(); await broadcastOpen(db, sell);
    expect((await deliverChannelChart(db, sell.ticket, new Blob(["png"]), "CLOSE")).reason).toBe("unconfirmed_close");
    expect(tgMultipart).not.toHaveBeenCalled();
  });
  it("takes price_current before legacy price when preparing the entry chart", async () => {
    const { db, records } = fakeDb();
    records["mt5_commands"]?.push({ status: "executed", action: "SELL", comment: "brain", result: { ticket: sell.ticket } });
    await observeChannel(db, null, { connected: true, positions: [{ ticket: sell.ticket, symbol: sell.symbol, type: sell.side, price_open: sell.entry, sl: sell.sl, tp: sell.tp, comment: "brain", volume: 0.01, price_current: 3700, price: 9999 }] });
    expect(records["mt5_media_jobs"]?.[0]?.context.price).toBe(3700);
  });
});

it("never sends a second close chart while the original close send remains unknown", async () => {
  const { db, records } = fakeDb(); await broadcastOpen(db, sell);
  await prepareChannelClose(db, sell.ticket, { price: 3671.55, reason: 4 });
  records["channel_signal_events"]?.push({ ticket: sell.ticket, event_key: "CLOSE", status: "sending" });
  expect((await deliverChannelChart(db, sell.ticket, new Blob(["png"]), "CLOSE")).reason).toBe("duplicate");
  expect(tgMultipart).not.toHaveBeenCalled();
});

it("reserves the photo marker before sending so concurrent close uploads yield one chart", async () => {
  const { db, records } = fakeDb(); await broadcastOpen(db, sell);
  await prepareChannelClose(db, sell.ticket, { price: 3671.55, reason: 4 });
  const results = await Promise.all([1, 2].map(() => deliverChannelChart(db, sell.ticket, new Blob(["png"]), "CLOSE")));
  expect(results.filter(r => r.sent)).toHaveLength(1);
  expect(tgMultipart).toHaveBeenCalledTimes(1);
  expect(records["channel_signal_events"]?.filter(r => r.event_key === "CHART_CLOSE")).toHaveLength(1);
});
