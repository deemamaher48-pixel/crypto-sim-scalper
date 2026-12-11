import { describe, expect, it } from "vitest";
import { confirmedDeals, sessionBrake, sessionPnl } from "./trading-session";

describe("fresh gold session", () => {
  const now = Date.parse("2026-11-26T00:05:00Z");
  it("starts at zero and does not trigger a loss brake on 550.21 dollars", () => {
    expect(sessionBrake(550.21, [], null, now)).toMatchObject({
      totalPnl: 0,
      todayPnl: 0,
      weekPnl: 0,
      brake: null,
    });
  });
  it("excludes old and non-session tickets even when the broker resends them", () => {
    expect(
      confirmedDeals(
        [
          { ticket: 1, profit: -70.35 },
          { ticket: 2, profit: 1.24 },
        ],
        [],
      ),
    ).toEqual([]);
  });
  it("takes actual broker profit once, never target distance or a balance deposit", () => {
    expect(
      confirmedDeals(
        [{ ticket: 2, profit: 1.24 }, { ticket: 2, profit: 1.24 }, { ticket: 3 }],
        [2, 3],
      ),
    ).toEqual([{ ticket: 2, profit: 1.24 }]);
  });
  it("weekly losses no longer stop entries", () => {
    expect(sessionBrake(550.21, [{ day: "2026-11-25", profit: -33.02 }], null, now).brake).toBeNull();
  });
  it("confirmed daily losses above 3% remain recorded without a daily brake", () => {
    const risk = sessionBrake(353.26, [{ day: "2026-11-26", profit: -13.82 }], null, now);
    expect(risk).toMatchObject({ todayPnl: -13.82, weekPnl: -13.82, totalPnl: -13.82, brake: null, dailyLimit: null });
  });
  it("keeps daily profit separate from previous days", () => {
    expect(
      sessionPnl(
        [
          { day: "2026-11-25", profit: -10 },
          { day: "2026-11-26", profit: 1.24 },
        ],
        now,
      ),
    ).toEqual({ monthPnl: -8.76, todayPnl: 1.24, weekPnl: -8.76, totalPnl: -8.76 });
  });
});

import { botPnl } from "./trading-session";
describe("bot P&L across strategies", () => {
  it("sums every bot strategy per day and week", () => {
    const now = Date.parse("2026-11-27T13:00:00Z");
    const r = botPnl(
      [
        { day: "2026-11-27", profit: -7.23, strategy: "scalp" },
        { day: "2026-11-27", profit: 12.27, strategy: "momentum" },
        { day: "2026-11-24", profit: 5, strategy: "swing" },
        { day: "2026-11-20", profit: 100, strategy: "swing" },
      ],
      now,
    );
    expect(r.all.todayPnl).toBe(5.04);
    expect(r.all.weekPnl).toBe(10.04);
    expect(r.scalp.todayPnl).toBe(-7.23);
    expect(r.swing.weekPnl).toBe(5);
    expect(r.all.monthPnl).toBe(110.04);
  });
});
