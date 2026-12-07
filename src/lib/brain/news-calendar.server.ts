import { parseCalendar, type NewsEvent } from "./news";

const FEED = "https://nfs.faireconomy.media/ff_calendar_thisweek.json";
const TTL = 30 * 60_000;
const FALLBACK_TTL = 7 * 24 * 60 * 60_000;
/** Workers lose memory between runs, so the snapshot and the last attempt persist in the database:
 * one feed request per 30 min across all runs, avoiding the feed's 429 rate limit. */
const RETRY_GAP = 30 * 60_000;
let cache: { at: number; events: NewsEvent[] } | null = null;

/** End the quiet window before Sunday metals reopening; never bypass entry protection. */
export function newsCalendarQuiet(now: number): boolean {
  const d = new Date(now);
  return d.getUTCDay() === 6 || d.getUTCDay() === 0 && d.getUTCHours() < 20;
}

function week(ms: number): number {
  const d = new Date(ms);
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - d.getUTCDay());
  return d.getTime();
}

const usable = (c: { at: number } | null, now: number, ttl: number) =>
  !!c && week(c.at) === week(now) && now >= c.at && now - c.at < ttl;

async function store() {
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    return supabaseAdmin as any;
  } catch { return null; }
}

async function readStored(db: any): Promise<{ snap: { at: number; events: NewsEvent[] } | null; tried: number }> {
  try {
    const { data } = await db.from("news_calendar_cache").select("events,fetched_at,tried_at").eq("id", 1).maybeSingle();
    const at = Date.parse(data?.fetched_at ?? "");
    const snap = Array.isArray(data?.events) && Number.isFinite(at) ? { at, events: data.events as NewsEvent[] } : null;
    return { snap, tried: Date.parse(data?.tried_at ?? "") || 0 };
  } catch { return { snap: null, tried: 0 }; }
}

async function write(db: any, row: Record<string, unknown>) {
  try { await db.from("news_calendar_cache").upsert({ id: 1, ...row }); } catch { /* best effort */ }
}

/** Retry after 30 minutes; a same-week successful snapshot survives brief outages only. */
export async function newsCalendar(now = Date.now()): Promise<NewsEvent[] | null> {
  if (newsCalendarQuiet(now)) return null;
  if (usable(cache, now, TTL)) return cache!.events;
  const db = await store();
  const stored = db ? await readStored(db) : { snap: null, tried: 0 };
  if (stored.snap && (!cache || stored.snap.at > cache.at)) cache = stored.snap;
  if (usable(cache, now, TTL)) return cache!.events;
  // Another run tried recently: do not hit the feed again; use a still-valid snapshot or fail closed.
  if (stored.tried && now >= stored.tried && now - stored.tried < RETRY_GAP) {
    return usable(cache, now, FALLBACK_TTL) ? cache!.events : null;
  }
  if (db) await write(db, { tried_at: new Date(now).toISOString() });
  try {
    const r = await fetch(FEED, { headers: { "User-Agent": "Mozilla/5.0 MT5-X-DIAB" }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(String(r.status));
    const raw: unknown = await r.json();
    if (!Array.isArray(raw) || !raw.length) throw new Error("Empty calendar");
    const current = raw.some((e) => e && typeof e === "object" && week(Date.parse(String(e.date))) === week(now));
    if (!current) throw new Error("Calendar is not for the current UTC week");
    cache = { at: now, events: parseCalendar(raw) };
    if (db) await write(db, { events: cache.events, fetched_at: new Date(now).toISOString() });
    return cache.events;
  } catch (e) {
    if (usable(cache, now, FALLBACK_TTL)) return cache!.events;
    console.error("news calendar unavailable", e);
    return null;
  }
}
