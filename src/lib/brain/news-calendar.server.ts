import { parseCalendar, type NewsEvent } from "./news";

const FEED = "https://nfs.faireconomy.media/ff_calendar_thisweek.json";
const TTL = 30 * 60_000;
let cache: { at: number; events: NewsEvent[] } | null = null;

/** Cache is calendar data only. Expired/previous-week responses never authorize trading. */
export async function newsCalendar(now = Date.now()): Promise<NewsEvent[] | null> {
  if (cache && now >= cache.at && now - cache.at < TTL) return cache.events;
  try {
    const r = await fetch(FEED, { headers: { "User-Agent": "Mozilla/5.0 MT5-X-DIAB" }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(String(r.status));
    const raw: unknown = await r.json();
    if (!Array.isArray(raw) || !raw.length) throw new Error("Empty calendar");
    const week = (ms: number) => {
      const d = new Date(ms);
      d.setUTCHours(0, 0, 0, 0);
      d.setUTCDate(d.getUTCDate() - d.getUTCDay());
      return d.getTime();
    };
    const current = raw.some((e) => e && typeof e === "object" && week(Date.parse(String(e.date))) === week(now));
    if (!current) throw new Error("Calendar is not for the current UTC week");
    cache = { at: now, events: parseCalendar(raw) };
    return cache.events;
  } catch (e) {
    console.error("news calendar unavailable", e);
    return null;
  }
}