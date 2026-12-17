import { channelNewsPlan, channelNewsTradeAdvisory } from "./channel-news";
import { channelChat, sendChannelPost, publishChannelEvent } from "./channel-broadcast.server";
import { newsCalendar } from "./brain/news-calendar.server";

type Db = { from: (table: string) => any };

/** Unknown sends stay claimed; only a definite refusal can be retried. */
export async function publishAnnouncement(db: Db, key: string, text: string): Promise<boolean> {
  try {
    const { error } = await db.from("channel_announcements").insert({ event_key: key, status: "sending" });
    if (error) {
      if (error.code !== "23505") return false;
      const { data } = await db.from("channel_announcements").update({ status: "sending", error: null })
        .eq("event_key", key).eq("status", "failed").select("event_key");
      if (!data?.length) return false;
    }
    const result = await sendChannelPost(channelChat(), text);
    await db.from("channel_announcements").update({ status: result.ok ? "sent" : "failed",
      message_id: result.messageId ?? null, error: result.error ?? null }).eq("event_key", key);
    return result.ok;
  } catch (e) {
    console.error("channel announcement", String(e).slice(0, 200));
    return false;
  }
}

export async function channelNewsTick(db: Db, now = Date.now()): Promise<void> {
  try {
    const { data: control } = await db.from("mt5_control").select("channel_broadcast_enabled").eq("id", 1).single();
    if (!control?.channel_broadcast_enabled) return;
    const calendar = await newsCalendar(now);
    const notices = channelNewsPlan(calendar, Math.floor(now / 1000));
    for (const notice of notices) {
      if (notice.warningKey) {
        const { data } = await db.from("channel_announcements").select("status").eq("event_key", notice.warningKey).single();
        if (data?.status !== "sent") continue;
      }
      await publishAnnouncement(db, notice.key, notice.text);

      // Thread custom advisories onto active open/secured trades during the freeze warning
      if (notice.event && notice.key.endsWith("_WARN")) {
        try {
          const { data: openSignals } = await db.from("channel_signals")
            .select("ticket,symbol,side,status,message_id")
            .in("status", ["open", "secured"])
            .not("message_id", "is", null);
          if (Array.isArray(openSignals)) {
            const eventId = `${notice.event.at}_${encodeURIComponent(notice.event.title)}`;
            for (const sig of openSignals) {
              const advisoryText = channelNewsTradeAdvisory(notice.event, sig);
              await publishChannelEvent(db, {
                ticket: Number(sig.ticket),
                eventKey: `NEWS_${eventId}`,
                text: advisoryText,
              });
            }
          }
        } catch (e) {
          console.error("trade news advisory failed", String(e).slice(0, 200));
        }
      }
    }
  } catch (e) { console.error("channel news", String(e).slice(0, 200)); }
}
