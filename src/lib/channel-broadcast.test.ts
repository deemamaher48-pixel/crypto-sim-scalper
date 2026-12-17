import { describe, it, expect } from "vitest";
import {
  channelPlan,
  closeCaption,
  closeKind,
  inferClose,
  openCaption,
  rAt,
  readPositions,
  stopCaption,
  stopUpdate,
  type TrackedSignal,
} from "./channel-broadcast";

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

describe("channel plan from broker snapshots", () => {
  const pos = (over: Record<string, unknown> = {}) => ({
    ticket: 12662527, symbol: "XAUUSD.INZO", type: "SELL", volume: 0.01, price_open: 3705.46,
    price_current: 3656.9, sl: 3730.86, tp: 3603.86, profit: 48.5, comment: "brain fvg", ...over,
  });
  const tracked: TrackedSignal = {
    ticket: 12662527, symbol: "XAUUSD", side: "SELL", strategy: "swing", entry: 3705.46, sl: 3730.86,
    tp: 3603.86, lot: 0.01, currentSl: 3730.86, secured: false, lastBroadcastR: 0, posted: true,
  };

  it("announces only bot-commented metals positions that are not tracked yet", () => {
    const next = readPositions([pos(), pos({ ticket: 7, comment: "" }), pos({ ticket: 8, symbol: "EURUSD" })]);
    expect(channelPlan([], [], next, []).opens.map((p) => p.ticket)).toEqual([12662527]);
    expect(channelPlan([tracked], [], next, []).opens).toEqual([]);
    expect(channelPlan([{ ...tracked, posted: false }], [], next, []).opens.map((p) => p.ticket)).toEqual([12662527]);
  });

  it("reports a stop only when it passes the break-even / half-R rule and the entry was posted", () => {
    const at = (sl: number) => readPositions([pos({ sl })]);
    expect(channelPlan([tracked], [], at(3730.86), []).stops).toEqual([]);
    expect(channelPlan([tracked], [], at(3705.46), []).stops).toEqual([{ ticket: 12662527, sl: 3705.46 }]);
    const secured = { ...tracked, secured: true, currentSl: 3705.46 };
    expect(channelPlan([secured], [], at(3700), []).stops).toEqual([]);
    expect(channelPlan([secured], [], at(3671.55), []).stops).toHaveLength(1);
    expect(channelPlan([{ ...tracked, posted: false }], [], at(3705.46), []).stops).toEqual([]);
  });

  it("closes a ticket only after the broker lists its closed deal", () => {
    const prev = readPositions([pos({ sl: 3671.55 })]);
    expect(channelPlan([tracked], prev, [], []).closes).toEqual([]);
    const [c] = channelPlan([tracked], prev, [], [{ ticket: 12662527, profit: 33.91 }]).closes;
    expect(c).toEqual({ ticket: 12662527, pnl: 33.91, price: 3671.55, reason: 4 });
  });

  it("rebuilds the exit from the confirmed result: target, real loss, or an early close", () => {
    const last = { sl: 3730.86, tp: 3603.86 };
    expect(inferClose(tracked, last, 101.6)).toEqual({ price: 3603.86, reason: 5 });
    expect(inferClose(tracked, last, -25.4)).toEqual({ price: 3730.86, reason: 4 });
    const early = inferClose(tracked, last, 40);
    expect(early.reason).toBeNull();
    expect(early.price).toBeCloseTo(3665.46, 2);
    expect(inferClose({ ...tracked, lot: null }, last, 40)).toEqual({ price: null, reason: null });
  });
});
