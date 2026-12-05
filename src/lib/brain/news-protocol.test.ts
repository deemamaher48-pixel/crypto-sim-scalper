import { describe, expect, it } from "vitest";
import { newsBlock, newsState } from "./news-protocol";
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