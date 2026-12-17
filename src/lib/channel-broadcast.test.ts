import { describe, it, expect } from "vitest";
import { closeCaption, closeKind, openCaption, rAt, stopCaption, stopUpdate } from "./channel-broadcast";

// Real swing ticket: SELL gold, entry 3705.46, 4R target 3603.86 → initial stop 3730.86.
const sell = {
  ticket: 12662527,
  symbol: "XAUUSD",
  side: "SELL" as const,
  strategy: "swing",
  entry: 3705.46,
  sl: 3730.86,
  tp: 3603.86,
};

describe("channel stop updates are not spammy", () => {
  it("stays silent while the stop still carries risk", () => {
    expect(stopUpdate(sell, { secured: false, lastBroadcastR: 0 }, 3720)).toBeNull();
  });
  it("announces break-even once when the stop reaches entry", () => {
    expect(stopUpdate(sell, { secured: false, lastBroadcastR: 0 }, 3705.46)?.key).toBe("BE");
  });
  it("after securing, replies only when the lock grows by at least 0.5R", () => {
    const state = { secured: true, lastBroadcastR: 0 };
    expect(stopUpdate(sell, state, 3705.46 - 0.4 * 25.4)).toBeNull();
    expect(stopUpdate(sell, state, 3705.46 - 0.5 * 25.4)?.key).toBe("TRAIL_1");
    expect(stopUpdate(sell, { secured: true, lastBroadcastR: 1 }, 3705.46 - 1.3 * 25.4)).toBeNull();
    expect(stopUpdate(sell, { secured: true, lastBroadcastR: 0.5 }, 3671.55)?.key).toBe("TRAIL_2");
  });
});

describe("channel close classification", () => {
  it("target reason is a target hit", () => expect(closeKind(5, 4)).toBe("tp"));
  it("a stop at entry is a secured close, not a loss", () => {
    expect(closeKind(4, 0.03)).toBe("be");
    expect(closeKind(4, -0.1)).toBe("be");
  });
  it("a stop in profit is the trailing stop", () => expect(closeKind(4, 1.3)).toBe("trail"));
  it("a stop at full risk is a real loss", () => expect(closeKind(4, -1)).toBe("sl"));
  it("any other close is manual", () => expect(closeKind(0, 0.8)).toBe("manual"));
});

describe("channel captions", () => {
  it("entry shows broker prices and the 4R target", () => {
    const t = openCaption(sell);
    expect(t).toContain("<code>3705.46</code>");
    expect(t).toContain("<code>3730.86</code>");
    expect(t).toContain("(4.0R)");
    expect(t).toContain("P8 — Swing");
    expect(t).toContain("#12662527");
  });
  it("close reports R and points from the real exit", () => {
    expect(rAt(sell, 3671.55)).toBeCloseTo(1.335, 2);
    const t = closeCaption(sell, 3671.55, "trail");
    expect(t).toContain("+1.34R");
    expect(t).toContain("+33.91 pts");
    expect(t).not.toContain("وقف الخسارة");
  });
  it("break-even close is neutral and a loss is labelled as a loss", () => {
    expect(closeCaption(sell, 3705.4, "be")).toContain("إغلاق مؤمَّن على نقطة الدخول");
    expect(closeCaption(sell, 3730.86, "sl")).toContain("−1.00R");
  });
  it("stop reply names the locked R", () => {
    expect(stopCaption(sell, 3671.55, "TRAIL_2", rAt(sell, 3671.55) ?? 0)).toContain("+1.34R");
    expect(stopCaption(sell, 3705.46, "BE", 0)).toContain("بلا مخاطرة");
  });
  it("escapes unexpected strategy text", () => {
    expect(openCaption({ ...sell, strategy: "<x>" })).toContain("&lt;x&gt;");
  });
});
