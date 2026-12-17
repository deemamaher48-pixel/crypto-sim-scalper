import { beforeEach, describe, expect, it, vi } from "vitest";
import { publishAnnouncement, channelNewsTick } from "./channel-news.server";
import { sendChannelPost } from "./channel-broadcast.server";
import { newsCalendar } from "./brain/news-calendar.server";
vi.mock("./channel-broadcast.server", () => ({ channelChat: () => "@FXDIAB", sendChannelPost: vi.fn() }));
vi.mock("./brain/news-calendar.server", () => ({ newsCalendar: vi.fn() }));
function fake(enabled = true) {
  const rows: any[] = [];
  const db = { from(table: string) {
    let insert: any, patch: any;
    const filters: ((r: any) => boolean)[] = [];
    const q: any = {
      insert(v: any) { insert = v; return q; },
      update(v: any) { patch = v; return q; },
      select() { return q; }, single() { return q; },
      eq(k: string, v: unknown) { filters.push((r) => r[k] === v); return q; },
      then(resolve: (v: any) => unknown) {
        if (table === "mt5_control") return Promise.resolve({ data: { channel_broadcast_enabled: enabled } }).then(resolve);
        if (insert) {
          if (rows.some((r) => r.event_key === insert.event_key)) return Promise.resolve({ error: { code: "23505" } }).then(resolve);
          rows.push(insert);
        }
        const found = rows.filter((r) => filters.every((f) => f(r)));
        if (patch) found.forEach((r) => Object.assign(r, patch));
        return Promise.resolve({ data: patch ? found : found[0], error: null }).then(resolve);
      },
    };
    return q;
  } };
  return { db, rows };
}
beforeEach(() => { vi.clearAllMocks(); vi.mocked(sendChannelPost).mockResolvedValue({ ok: true, messageId: 500 }); });
describe("durable channel announcements", () => {
  it("deduplicates concurrent notices", async () => {
    const { db } = fake();
    const sent = await Promise.all([publishAnnouncement(db, "NEWS_1_WARN", "notice"), publishAnnouncement(db, "NEWS_1_WARN", "notice")]);
    expect(sent.filter(Boolean)).toHaveLength(1);
    expect(sendChannelPost).toHaveBeenCalledTimes(1);
  });
  it("retries only definite refusal, not unknown sends", async () => {
    const { db, rows } = fake();
    vi.mocked(sendChannelPost).mockResolvedValueOnce({ ok: false, error: "refused" });
    expect(await publishAnnouncement(db, "a", "notice")).toBe(false);
    expect(await publishAnnouncement(db, "a", "notice")).toBe(true);
    vi.mocked(sendChannelPost).mockRejectedValueOnce(new Error("timeout"));
    expect(await publishAnnouncement(db, "b", "notice")).toBe(false);
    expect(await publishAnnouncement(db, "b", "notice")).toBe(false);
    expect(rows.find((r) => r.event_key === "b")?.status).toBe("sending");
    expect(sendChannelPost).toHaveBeenCalledTimes(3);
  });
  it("off skips both calendar reads and messages", async () => {
    await channelNewsTick(fake(false).db);
    expect(newsCalendar).not.toHaveBeenCalled();
    expect(sendChannelPost).not.toHaveBeenCalled();
  });
  it("never sends completion without a sent warning", async () => {
    const at = 1800000000;
    vi.mocked(newsCalendar).mockResolvedValue([{ at, title: "CPI" }]);
    await channelNewsTick(fake().db, (at + 600) * 1000);
    expect(sendChannelPost).not.toHaveBeenCalled();
  });
});