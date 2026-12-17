import type { NewsEvent } from "./brain/news";
import { NEWS_PROTOCOL, newsState } from "./brain/news-protocol";
import { CHANNEL_BRAND } from "./channel-broadcast";
import { LINE, html } from "./brand";

/** Presentation only: the existing news protocol remains the sole trading authority. */
export type ChannelNewsNotice = { key: string; warningKey: string | null; text: string; event?: NewsEvent };

export function channelNewsPlan(events: NewsEvent[] | null, nowSec: number): ChannelNewsNotice[] {
  if (!events) return [];
  const ordinaryAllowed = newsState(events, nowSec).ordinaryAllowed;
  return events.flatMap<ChannelNewsNotice>((event) => {
    if (!Number.isFinite(event.at)) return [];
    const dt = nowSec - event.at;
    const id = `${event.at}_${encodeURIComponent(event.title)}`;
    if (dt >= -NEWS_PROTOCOL.freezeSec && dt < 0) return [{
      key: `NEWS_${id}_WARN`, warningKey: null, event,
      text: `${CHANNEL_BRAND} · 📰 <b>حماية الأخبار</b>\n${LINE}\n${html(event.title)}\nموعد الخبر: <code>${new Date(event.at * 1000).toISOString().slice(11, 16)}</code> UTC\nالدخول العادي مجمّد من 20 دقيقة قبل الخبر. الحماية تبقى نشطة؛ الإغلاق يحتاج تأكيد الوسيط.`,
    }];
    if (dt >= NEWS_PROTOCOL.endSec && dt < NEWS_PROTOCOL.endSec + 300 && ordinaryAllowed) return [{
      key: `NEWS_${id}_END`, warningKey: `NEWS_${id}_WARN`, event,
      text: `${CHANNEL_BRAND} · ✅ <b>انتهت نافذة حماية الخبر</b>\n${LINE}\n${html(event.title)}\nانتهى تجميد الأخبار. الدخول يبقى مشروطاً بإشارة صالحة واتصال الوسيط وباقي الفحوصات؛ مو وعد بصفقة.`,
    }];
    return [];
  });
}

export function channelNewsTradeAdvisory(
  event: NewsEvent,
  signal: { ticket: number; symbol: string; side: "BUY" | "SELL"; status: "open" | "secured" },
): string {
  const isSecured = signal.status === "secured";
  const advice = isSecured
    ? "الصفقة <b>مؤمّنة بوقف عند الدخول أو أفضل</b>. يُنصح بحجز جزء من الربح وترك الوقف دون تعديل لتفادي الانزلاق السعري أثناء تقلبات الخبر."
    : "الصفقة <b>ما زالت تحت المخاطرة</b>. التزم بوقف الخسارة المحدّد بدقة، لا تُضف عقوداً جديدة، وفكّر بتخفيف المخاطرة قبل تقلبات الخبر.";
  return `${CHANNEL_BRAND} · ⚠️ <b>تنبيه خبر على الصفقة #${signal.ticket}</b>\n${LINE}\nالحدث: <b>${html(event.title)}</b>\nموعد الخبر: <code>${new Date(event.at * 1000).toISOString().slice(11, 16)}</code> UTC\n${advice}`;
}
