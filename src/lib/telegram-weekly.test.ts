import { describe, expect, it } from "vitest";
import { telegramWeekly } from "./telegram-weekly";

describe("Telegram manual weekly adjustment", () => {
  it("adds the owner's separate $25 without changing confirmed bot profit", () => {
    expect(telegramWeekly(11.39, Date.parse("2026-11-30T22:06:00Z"))).toEqual({
      confirmed: 11.39,
      manual: 25,
      total: 36.39,
    });
  });

  it("applies only to the requested UTC week, not previous or following weeks", () => {
    expect(telegramWeekly(11.39, Date.parse("2026-11-29T23:59:59Z")).manual).toBe(0);
    expect(telegramWeekly(11.39, Date.parse("2026-11-30T00:00:00Z")).manual).toBe(25);
    expect(telegramWeekly(11.39, Date.parse("2026-12-06T23:59:59Z")).manual).toBe(25);
    expect(telegramWeekly(11.39, Date.parse("2026-12-07T00:00:00Z"))).toEqual({
      confirmed: 11.39,
      manual: 0,
      total: 11.39,
    });
  });
});