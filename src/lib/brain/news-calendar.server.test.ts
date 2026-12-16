import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("@/integrations/supabase/client.server", () => { throw new Error("no db in tests"); });
const NOW = Date.parse("2026-12-04T14:57:00Z");
const feed = [{ country: "USD", impact: "High", date: "2026-12-04T13:30:00Z", title: "NFP" }];
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
describe("news calendar freshness", () => {
  it("reuses a successful same-week calendar during a brief refresh failure", async () => {
    vi.resetModules();
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(feed))).mockRejectedValueOnce(new Error("offline"));
    vi.stubGlobal("fetch", fetcher);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { newsCalendar } = await import("./news-calendar.server");
    expect(await newsCalendar(NOW)).toHaveLength(1);
    expect(await newsCalendar(NOW + 10_000)).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await newsCalendar(NOW + 30 * 60_000)).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("reuses a same-week snapshot six hours old during a feed outage", async () => {
    vi.resetModules();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(feed))).mockRejectedValue(new Error("offline")));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { newsCalendar } = await import("./news-calendar.server");
    expect(await newsCalendar(NOW)).toHaveLength(1);
    expect(await newsCalendar(NOW + 6 * 60 * 60_000)).toHaveLength(1);
  });
  it("does not fetch during Saturday or Sunday before 20 UTC, and resumes at 20 UTC", async () => {
    vi.resetModules();
    const fetcher = vi.fn().mockRejectedValue(new Error("offline"));
    vi.stubGlobal("fetch", fetcher);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { newsCalendar } = await import("./news-calendar.server");
    expect(await newsCalendar(Date.parse("2026-12-05T12:00:00Z"))).toBeNull();
    expect(await newsCalendar(Date.parse("2026-12-06T19:59:59Z"))).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
    expect(await newsCalendar(Date.parse("2026-12-06T20:00:00Z"))).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("never falls back to a previous-week snapshot at the Sunday boundary", async () => {
    vi.resetModules();
    const saturday = Date.parse("2026-12-05T23:00:00Z");
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(feed))).mockRejectedValue(new Error("offline"));
    vi.stubGlobal("fetch", fetcher);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { newsCalendar } = await import("./news-calendar.server");
    expect(await newsCalendar(NOW)).toHaveLength(1);
    expect(await newsCalendar(saturday)).toBeNull();
    expect(await newsCalendar(Date.parse("2026-12-06T20:00:00Z"))).toBeNull();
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