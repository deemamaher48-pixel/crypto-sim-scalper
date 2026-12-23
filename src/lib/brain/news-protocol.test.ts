import { describe, expect, it } from "vitest";
import { brokerSecured, newsBlock, newsSafetyQuota, newsState } from "./news-protocol";
import { deliverableInNews } from "./news-protocol.server";

const AT = 1_800_000_000;
const events = [{ at: AT, title: "NFP" }];
describe("news safety timeline", () => {
  it("freezes ordinary entries exactly 20 minutes before release", () => {
    expect(newsState(events, AT - 1201).ordinaryAllowed).toBe(true);
    expect(newsState(events, AT - 1200).ordinaryAllowed).toBe(false);
    expect(newsState(events, AT - 1200).phase).toBe("freeze");
  });
  it("requests mandatory closes starting exactly 5 minutes before release", () => {
    expect(newsState(events, AT - 301).forceClose).toBe(false);
    expect(newsState(events, AT - 300).forceClose).toBe(true);
    expect(newsState(events, AT - 300).phase).toBe("close");
  });
  it("blocks all entries and catches late-opened tickets through the first 3 minutes", () => {
    expect(newsState(events, AT).phase).toBe("storm");
    const s = newsState(events, AT + 179);
    expect(s.forceClose).toBe(true);
    expect(newsBlock(s, true)).not.toBeNull();
    expect(newsBlock(s)).not.toBeNull();
  });
  it("permits only news between minute 3 and minute 10", () => {
    for (const second of [180, 599]) {
      const s = newsState(events, AT + second);
      expect(s.newsAllowed).toBe(true);
      expect(s.ordinaryAllowed).toBe(false);
      expect(s.forceClose).toBe(false);
    }
    expect(newsState(events, AT + 600).ordinaryAllowed).toBe(true);
    expect(newsState(events, AT + 600).newsAllowed).toBe(false);
  });
  it("a second imminent release overrides the first release's news window", () => {
    const s = newsState([...events, { at: AT + 420, title: "Second release" }], AT + 200);
    expect(s.phase).toBe("close");
    expect(s.event?.title).toBe("Second release");
    expect(s.newsAllowed).toBe(false);
  });
  it("an unavailable calendar blocks entry but never stops/closes", () => {
    const s = newsState(null, AT);
    expect(deliverableInNews({ action: "BUY", comment: "brain scalp" }, s)).toBe(false);
    for (const action of ["CLOSE", "CLOSE_PARTIAL", "BREAKEVEN", "MODIFY_SL"])
      expect(deliverableInNews({ action }, s)).toBe(true);
  });
  it("delivery rejects ordinary queued orders even during the news-only window", () => {
    const s = newsState(events, AT + 180);
    expect(deliverableInNews({ action: "SELL", comment: "brain mom pts:10/20" }, s)).toBe(false);
    expect(deliverableInNews({ action: "SELL", comment: "brain mom news pts:10/20" }, s)).toBe(true);
    expect(deliverableInNews({ action: "SELL", comment: "brain mom news pts:10/20" }, newsState(events, AT + 179))).toBe(false);
  });
  it("a valid calendar with no high-impact USD events doesn't freeze ordinary trading", () => {
    expect(newsState([], AT).ordinaryAllowed).toBe(true);
  });
});
describe("pre-news safety closes and the daily quota", () => {
  const news = new Set([501, 502]);
  it("a small news-safety loss is not a strategy loss and returns its slot", () => {
    const rows = [{ symbol: "XAUUSD", outcome: "loss", broker_ticket: 501, realized_pnl: -2.5 }];
    expect(newsSafetyQuota(rows, "XAUUSD", news)).toEqual({ tradesToday: 0, lossesToday: 0 });
  });
  it("a news-safety win also returns one slot", () => {
    const rows = [{ symbol: "XAUUSD", outcome: "win", broker_ticket: 501, realized_pnl: 8.66 }];
    expect(newsSafetyQuota(rows, "XAUUSD", news)).toEqual({ tradesToday: 0, lossesToday: 0 });
  });
  it("two news-safety closes return one slot only", () => {
    const rows = [
      { symbol: "XAUUSD", outcome: "win", broker_ticket: 501, realized_pnl: 8.66 },
      { symbol: "XAUUSD", outcome: "loss", broker_ticket: 502, realized_pnl: -3 },
    ];
    expect(newsSafetyQuota(rows, "XAUUSD", news)).toEqual({ tradesToday: 1, lossesToday: 0 });
  });
  it("a deep loss stays a loss and keeps its slot even when the news close ended it", () => {
    const rows = [{ symbol: "XAUUSD", outcome: "loss", broker_ticket: 501, realized_pnl: -5.01 }];
    expect(newsSafetyQuota(rows, "XAUUSD", news)).toEqual({ tradesToday: 1, lossesToday: 1 });
    const edge = [{ symbol: "XAUUSD", outcome: "loss", broker_ticket: 501, realized_pnl: -5 }];
    expect(newsSafetyQuota(edge, "XAUUSD", news)).toEqual({ tradesToday: 0, lossesToday: 0 });
  });
  it("an ordinary stop-out is untouched: one loss still stops the symbol", () => {
    const rows = [{ symbol: "XAUUSD", outcome: "loss", broker_ticket: 700, realized_pnl: -3 }];
    expect(newsSafetyQuota(rows, "XAUUSD", news)).toEqual({ tradesToday: 1, lossesToday: 1 });
  });
  it("unconfirmed P&L, missing ticket, other metals and rejected/closed rows get no refund", () => {
    const rows = [
      { symbol: "XAUUSD", outcome: null, broker_ticket: 501, realized_pnl: null },
      { symbol: "XAUUSD", outcome: "loss", broker_ticket: null, realized_pnl: -1 },
      { symbol: "XAGUSD", outcome: "win", broker_ticket: 502, realized_pnl: 4 },
      { symbol: "XAUUSD", outcome: "rejected", broker_ticket: null, realized_pnl: null },
      { symbol: "XAUUSD", outcome: "closed", broker_ticket: 502, realized_pnl: 1 },
    ];
    expect(newsSafetyQuota(rows, "XAUUSD", news)).toEqual({ tradesToday: 2, lossesToday: 1 });
    expect(newsSafetyQuota(rows, "XAUUSD", new Set())).toEqual({ tradesToday: 2, lossesToday: 1 });
  });
});

describe("broker-secured stop", () => {
  it("needs the live broker stop at entry or better for the position's own side", () => {
    expect(brokerSecured({ type: "BUY", price_open: 3600, sl: 3600 })).toBe(true);
    expect(brokerSecured({ type: "BUY", price_open: 3600, sl: 3599.99 })).toBe(false);
    expect(brokerSecured({ type: "SELL", price_open: 3600, sl: 3600 })).toBe(true);
    expect(brokerSecured({ type: "SELL", price_open: 3600, sl: 3600.01 })).toBe(false);
    expect(brokerSecured({ type: "SELL", price_open: 3600, sl: 0 })).toBe(false);
    expect(brokerSecured({ type: "BUY", price_open: 0, sl: 3600 })).toBe(false);
    expect(brokerSecured({ price_open: 3600, sl: 3600 })).toBe(false);
  });
});
