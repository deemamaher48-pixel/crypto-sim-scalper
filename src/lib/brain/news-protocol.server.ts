import { symbolOf } from "@/lib/symbol-config";
import { newsCalendar, newsCalendarQuiet } from "./news-calendar.server";
import { brokerSecured, isNewsEntry, newsBlock, newsState, type NewsState } from "./news-protocol";

export async function currentNewsState(now = Date.now()): Promise<NewsState> {
  return newsState(await newsCalendar(now), Math.floor(now / 1000));
}

export async function newsEntryBlock(news = false): Promise<string | null> {
  return newsBlock(await currentNewsState(), news);
}

/** Delivery-time gate also covers an order queued just before the freeze boundary. */
export function deliverableInNews(c: { action: string; comment?: unknown }, state: NewsState): boolean {
  return c.action !== "BUY" && c.action !== "SELL" || newsBlock(state, isNewsEntry(c.comment)) == null;
}

export async function botPositions(db: any, positions: any[], allowNewsSince?: number): Promise<any[]> {
  const metals = positions.filter((p: any) => symbolOf(p.symbol) && Number(p.ticket) > 0);
  if (!metals.length) return [];
  const owned = new Set<number>();
  const since14d = new Date(Date.now() - 14 * 86400 * 1000).toISOString();
  for (let offset = 0; ; offset += 500) {
    const { data: rows, error } = await db.from("mt5_commands").select("ticket,result,comment,created_at")
      .eq("status", "executed").in("action", ["BUY", "SELL"]).like("comment", "brain%").gte("created_at", since14d)
      .order("created_at", { ascending: true }).order("id", { ascending: true }).range(offset, offset + 499);
    if (error) throw error;
    for (const row of rows ?? []) {
      if (allowNewsSince != null && isNewsEntry(row.comment) && Date.parse(row.created_at) >= allowNewsSince * 1000) continue;
      owned.add(Number(row.result?.ticket ?? row.ticket));
    }
    if (!rows || rows.length < 500) break;
  }
  return metals.filter((p) => owned.has(Number(p.ticket)));
}

/** Broker tickets closed since `since` by an executed pre-news safety CLOSE. A read failure returns
 * an empty set, which only keeps the stricter (old) quota — it never opens an extra slot. */
export async function newsSafetyTickets(db: any, since: string): Promise<Set<number>> {
  const out = new Set<number>();
  try {
    const { data, error } = await db.from("mt5_commands").select("ticket")
      .eq("action", "CLOSE").eq("status", "executed").like("comment", "news safety%").gte("created_at", since);
    if (error) throw error;
    for (const row of data ?? []) if (Number(row.ticket) > 0) out.add(Number(row.ticket));
  } catch (e) { console.error("news safety ticket read failed", e); return new Set<number>(); }
  return out;
}

async function commandId(key: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)));
  const hex = [...hash.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

async function alert(db: any, key: string, text: string, now: number): Promise<void> {
  const bucket = `alert:news:${key}`;
  const { error: prune } = await db.from("mt5_rate_limits").delete().eq("bucket", bucket)
    .lt("window_start", new Date(now - 4 * 60 * 60_000).toISOString());
  if (prune) throw prune;
  const { error } = await db.from("mt5_rate_limits").insert({ bucket, hits: 1, window_start: new Date(now).toISOString() });
  if (error?.code === "23505") return;
  if (error) throw error;
  const { notifyOwners } = await import("@/lib/mt5-telegram.server");
  try { await notifyOwners(text); }
  catch (e) { console.error("news Telegram notification failed", e); }
}

/** Independent of entry switches/emergency-stop: protection still runs for existing bot tickets.
 * Never use ticket=0: ownership comes from executed bot entry commands, across all sessions.
 * Unknown/leased closes are not blindly retried; only fresh broker absence confirms flatness. */
async function protect(db: any, now: number, s: NewsState): Promise<NewsState> {
  if (s.phase === "unavailable") {
    if (newsCalendarQuiet(now)) return s;
    await alert(db, "calendar", "◆ MT5 X DIAB ┃ ⚠️ حماية الأخبار · أجندة الأخبار غير متاحة\nالدخول الجديد موقّف احتياطياً؛ إدارة الصفقات القائمة مستمرة.", now);
    return s;
  }
  if (!s.forceClose || !s.event) return s;
  // Cancel only bot entry commands, never protective closes/stops or owner orders.
  const { error: cancelError } = await db.from("mt5_commands").update({ status: "cancelled" })
    .eq("status", "pending").in("action", ["BUY", "SELL"]).like("comment", "brain%");
  if (cancelError) throw cancelError;
  const { data: st, error } = await db.from("mt5_status").select("payload,updated_at").eq("id", 1).maybeSingle();
  if (error) throw error;
  const age = now - Date.parse(st?.updated_at ?? "");
  if (st?.payload?.connected !== true || !Array.isArray(st.payload.positions) || !Number.isFinite(age) || age < 0 || age > 60_000) {
    await alert(db, `stale:${s.event.at}`, "◆ MT5 X DIAB ┃ 🚨 حماية الأخبار · بيانات MT5 غير حديثة\nما قدرنا نأكد إغلاق صفقات البوت؛ الدخول محظور، راجع الاتصال فوراً.", now);
    return s;
  }
  const positions = await botPositions(db, st.payload.positions);
  for (const pos of positions) {
    const ticket = Number(pos.ticket), symbol = symbolOf(pos.symbol);
    if (!symbol) continue;
    // Owner rule: a ticket whose LIVE broker stop is at entry or better rides the release on that stop.
    if (brokerSecured(pos)) {
      await alert(db, `secured:${s.event.at}:${ticket}`, `◆ MT5 X DIAB ┃ 📰 حماية الأخبار · صفقة مؤمّنة\n🎫 ${ticket} (${symbol}) · ${s.event.title}\nالستوب عند الوسيط ${pos.sl} والدخول ${pos.price_open}: تُركت مفتوحة بستوبها بدون إغلاق.\n⚠️ وقت الخبر ممكن يصير انزلاق والتنفيذ يطلع أسوأ من سعر الستوب.`, now);
      continue;
    }
    const { data: closes, error: closeError } = await db.from("mt5_commands").select("status,created_at")
      .eq("action", "CLOSE").eq("ticket", ticket).order("created_at", { ascending: false }).limit(1);
    if (closeError) throw closeError;
    const previous = closes?.[0];
    if (previous && ["pending", "leased", "unknown"].includes(previous.status)) {
      if (now - Date.parse(previous.created_at) > 60_000)
        await alert(db, `unconfirmed:${ticket}`, `◆ MT5 X DIAB ┃ 🚨 حماية الأخبار · إغلاق التذكرة ${ticket} غير مؤكّد\nMT5 ما أكّد الإغلاق؛ راجع التذكرة. الدخول ما زال محظوراً.`, now);
      continue;
    }
    if (previous && now - Date.parse(previous.created_at) < 60_000) continue;
    const id = await commandId(`news-close:${s.event.at}:${ticket}:${Math.floor(now / 60_000)}`);
    const { error: queueError } = await db.from("mt5_commands").insert({
      id, action: "CLOSE", symbol, ticket, status: "pending", comment: `news safety ${s.event.at}`,
      expires_at: new Date(now + 120_000).toISOString(),
    });
    if (queueError?.code === "23505") continue;
    if (queueError) throw queueError;
    await alert(db, `close:${s.event.at}:${ticket}`, `◆ MT5 X DIAB ┃ 📰 حماية الأخبار · طلب إغلاق\n🎫 ${ticket} · ${s.event.title}\nقبل الخبر بـ5 دقائق: الستوب مو مؤمّن على الدخول. بانتظار تأكيد MT5، مو إغلاق مؤكّد بعد.`, now);
  }
  return s;
}

export async function newsProtectionTick(db: any, now = Date.now(), state?: NewsState): Promise<NewsState> {
  const s = state ?? await currentNewsState(now);
  try { return await protect(db, now, s); }
  catch (e) {
    console.error("news protection failed", e);
    try { await alert(db, "failure", "◆ MT5 X DIAB ┃ 🚨 حماية الأخبار · تعذّر إتمام طلب الإغلاق\nالدخول محظور وقت الخبر؛ راجع تذاكر البوت والاتصال. الإغلاق غير مؤكّد.", now); }
    catch (noticeError) { console.error("news protection alert failed", noticeError); }
    // A protection error must never prevent delivery of an already queued CLOSE or stop.
    return s;
  }
}
