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

/** Secured = the LIVE broker stop already sits at entry or better (BUY: sl >= entry, SELL: sl <= entry).
 * A missing stop, a missing entry or an unknown side is never secured, so it still gets the forced close. */
export function brokerSecured(pos: { type?: unknown; price_open?: unknown; sl?: unknown }): boolean {
  const entry = Number(pos.price_open), sl = Number(pos.sl);
  if (!(entry > 0) || !(sl > 0)) return false;
  if (pos.type === "BUY") return sl >= entry;
  if (pos.type === "SELL") return sl <= entry;
  return false;
}

/** A pre-news safety close counts as "small" down to this net result; a deeper loss stays a real loss. */
export const NEWS_SAFETY_SMALL_LOSS_USD = 5;

type QuotaRow = { symbol?: unknown; outcome?: unknown; broker_ticket?: unknown; realized_pnl?: unknown };

/** Daily quota for scalp/momentum. A trade the news protocol closed (executed "news safety" CLOSE on its
 * broker ticket) with a small net result is not a strategy loss and hands back ONE slot at most per day. */
export function newsSafetyQuota(rows: QuotaRow[], symbol: string, newsTickets: ReadonlySet<number>) {
  const mine = rows.filter((x) => x.symbol === symbol && x.outcome !== "rejected" && x.outcome !== "closed");
  const excused = (x: QuotaRow) => {
    const ticket = Number(x.broker_ticket), pnl = Number(x.realized_pnl);
    return ticket > 0 && newsTickets.has(ticket) && x.realized_pnl != null && Number.isFinite(pnl) &&
      pnl >= -NEWS_SAFETY_SMALL_LOSS_USD;
  };
  return {
    tradesToday: mine.length - (mine.some(excused) ? 1 : 0),
    lossesToday: mine.filter((x) => x.outcome === "loss" && !excused(x)).length,
  };
}
