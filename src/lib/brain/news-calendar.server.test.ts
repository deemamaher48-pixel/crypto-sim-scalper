// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
const NOW = Date.parse("2026-12-05T14:57:00Z");
const feed = [{ country: "USD", impact: "High", date: "2026-12-04T13:30:00Z", title: "NFP" }];
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
describe("news calendar freshness", () => {
  it("expired cached events are not reused when the refresh fails", async () => {
    vi.resetModules();
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(feed))).mockRejectedValueOnce(new Error("offline"));
    vi.stubGlobal("fetch", fetcher);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { newsCalendar } = await import("./news-calendar.server");
    expect(await newsCalendar(NOW)).toHaveLength(1);
    expect(await newsCalendar(NOW + 10_000)).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await newsCalendar(NOW + 30 * 60_000)).toBeNull();
  });
  it("rejects a previous-week feed even if the HTTP response succeeded", async () => {
    vi.resetModules();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify([{ ...feed[0], date: "2026-11-27T13:30:00Z" }]))));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { newsCalendar } = await import("./news-calendar.server");
    expect(await newsCalendar(NOW)).toBeNull();
  });
  it("a valid week with no USD high-impact releases returns an empty calendar", async () => {
    vi.resetModules();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify([{ ...feed[0], country: "EUR" }]))));
    const { newsCalendar } = await import("./news-calendar.server");
    expect(await newsCalendar(NOW)).toEqual([]);
  });
});