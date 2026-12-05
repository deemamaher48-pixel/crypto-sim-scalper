import type { NewsEvent } from "./news";

export const NEWS_PROTOCOL = { freezeSec: 20 * 60, closeSec: 5 * 60, stormSec: 3 * 60, endSec: 10 * 60 };
export type NewsPhase = "normal" | "freeze" | "close" | "storm" | "news" | "unavailable";
export type NewsState = { phase: NewsPhase; event: NewsEvent | null; ordinaryAllowed: boolean; newsAllowed: boolean; forceClose: boolean };

/** Overlapping releases use the most restrictive phase, not the first calendar row. */
export function newsState(events: NewsEvent[] | null, nowSec: number): NewsState {
  if (!events) return { phase: "unavailable", event: null, ordinaryAllowed: false, newsAllowed: false, forceClose: false };
  const rank: Record<NewsPhase, number> = { normal: 0, news: 1, freeze: 2, storm: 3, close: 4, unavailable: 5 };
  let state: NewsState = { phase: "normal", event: null, ordinaryAllowed: true, newsAllowed: false, forceClose: false };
  for (const event of events) {
    const dt = nowSec - event.at;
    if (dt < -NEWS_PROTOCOL.freezeSec || dt >= NEWS_PROTOCOL.endSec) continue;
    const phase: NewsPhase = dt < -NEWS_PROTOCOL.closeSec ? "freeze" : dt < 0 ? "close" : dt < NEWS_PROTOCOL.stormSec ? "storm" : "news";
    if (rank[phase] <= rank[state.phase]) continue;
    state = { phase, event, ordinaryAllowed: false, newsAllowed: phase === "news", forceClose: phase === "close" || phase === "storm" };
  }
  return state;
}

export function newsBlock(state: NewsState, news = false): string | null {
  if (news ? state.newsAllowed : state.ordinaryAllowed) return null;
  return state.phase === "unavailable" ? "أجندة الأخبار غير حديثة — الدخول موقّف احتياطياً" : `حماية الأخبار: ${state.phase} — ${state.event?.title ?? "خارج نافذة دخول الأخبار"}`;
}

export function isNewsEntry(comment: unknown): boolean {
  return typeof comment === "string" && comment.startsWith("brain mom news ");
}