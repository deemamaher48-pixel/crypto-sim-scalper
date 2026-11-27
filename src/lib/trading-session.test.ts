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
  it("retains the weekly six percent protection for new real losses", () => {
    expect(sessionBrake(550.21, [{ day: "2026-11-25", profit: -33.02 }], null, now).brake).toBe(
      "weekly_loss",
    );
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
    ).toEqual({ todayPnl: 1.24, weekPnl: -8.76, totalPnl: -8.76 });
  });
});
